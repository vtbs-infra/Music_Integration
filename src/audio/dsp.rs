use serde::{Deserialize, Serialize};
use std::f32::consts::{FRAC_PI_2, PI};
pub type Frame = [f32; 2];
const BANDS: [f32; 10] = [
    31., 62., 125., 250., 500., 1000., 2000., 4000., 8000., 16000.,
];
pub fn gain(db: f32) -> f32 {
    10f32.powf(db / 20.)
}
pub fn cross(t: f32) -> Frame {
    let x = t.clamp(0., 1.) * FRAC_PI_2;
    [x.cos(), x.sin()]
}
pub fn ramp(t: f32) -> f32 {
    0.5 - 0.5 * (PI * t.clamp(0., 1.)).cos()
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct Eq {
    pub enabled: bool,
    pub preamp: f32,
    pub auto: bool,
    pub bands: [f32; 10],
    pub lufs: i32,
}
impl Default for Eq {
    fn default() -> Self {
        Self {
            enabled: false,
            preamp: 0.,
            auto: true,
            bands: [0.; 10],
            lufs: 0,
        }
    }
}
#[derive(Clone, Copy, Default)]
struct Biquad {
    coeff: [f32; 5],
    delay: [Frame; 2],
}
impl Biquad {
    fn peak(rate: f32, hz: f32, db: f32) -> Self {
        let a = gain(db * 0.5);
        let w = 2. * PI * hz.min(rate * 0.47) / rate;
        let alpha = w.sin() / (2. * 1.41);
        let den = 1. + alpha / a;
        let b1 = -2. * w.cos() / den;
        Self {
            coeff: [
                (1. + alpha * a) / den,
                b1,
                (1. - alpha * a) / den,
                b1,
                (1. - alpha / a) / den,
            ],
            ..Self::default()
        }
    }
    fn process(&mut self, s: &mut Frame) {
        let [b0, b1, b2, a1, a2] = self.coeff;
        for (i, x) in s.iter_mut().enumerate() {
            let y = b0 * *x + self.delay[0][i];
            self.delay[0][i] = b1 * *x - a1 * y + self.delay[1][i];
            self.delay[1][i] = b2 * *x - a2 * y;
            *x = y;
        }
    }
}
#[derive(Clone)]
struct Bank {
    filters: [Biquad; 10],
    scale: f32,
    enabled: bool,
}
impl Bank {
    fn new(rate: f32, eq: &Eq) -> Self {
        let levels = eq.bands.map(|v| v.clamp(-12., 12.));
        let trim = if eq.auto {
            levels.into_iter().fold(0., f32::max)
        } else {
            0.
        };
        Self {
            filters: std::array::from_fn(|i| Biquad::peak(rate, BANDS[i], levels[i])),
            scale: gain(eq.preamp.clamp(-12., 12.) - trim),
            enabled: eq.enabled,
        }
    }
    fn run(&mut self, mut frame: Frame) -> Frame {
        if self.enabled {
            for f in &mut self.filters {
                f.process(&mut frame)
            }
            frame = frame.map(|x| x * self.scale)
        }
        frame
    }
}

// Four-phase peak estimate. Delay the output long enough to attenuate both
// samples around an inter-sample peak before it reaches the audio endpoint.
struct Limiter {
    taps: [[f32; 12]; 3],
    history: [Frame; 12],
    level: f32,
    release: f32,
}
impl Limiter {
    fn new(rate: f32) -> Self {
        let taps = std::array::from_fn(|phase| {
            let mut row: [f32; 12] = std::array::from_fn(|n| {
                let x = PI * (n as f32 - 5. - (phase + 1) as f32 / 4.);
                x.sin() / x * (0.5 + 0.5 * (x / 6.).cos())
            });
            let norm = row.iter().sum::<f32>();
            for v in &mut row {
                *v /= norm
            }
            row
        });
        Self {
            taps,
            history: [[0.; 2]; 12],
            level: 1.,
            release: 1. - (-1. / (rate * 0.085)).exp(),
        }
    }
    fn run(&mut self, s: Frame) -> Frame {
        self.history.rotate_left(1);
        self.history[11] = s;
        let mut peak = s[0].abs().max(s[1].abs());
        for row in &self.taps {
            let mut v = [0.; 2];
            for (k, frame) in row.iter().zip(self.history.iter()) {
                v[0] += k * frame[0];
                v[1] += k * frame[1];
            }
            peak = peak.max(v[0].abs()).max(v[1].abs())
        }
        const CEIL: f32 = 0.89125094;
        let over = 20. * (peak.max(0.000001) / CEIL).log10();
        let reduction = if over <= -1. {
            0.
        } else if over >= 1. {
            over
        } else {
            (over + 1.).powi(2) / 4.
        };
        self.level = (self.level + (1. - self.level) * self.release).min(gain(-reduction));
        self.history[0].map(|v| (v * self.level).clamp(-CEIL, CEIL))
    }
}
pub struct Dsp {
    rate: f32,
    bank: Bank,
    previous: Option<Bank>,
    blend: f32,
    limiter: Limiter,
}
impl Dsp {
    pub fn new(rate: u32, eq: &Eq) -> Self {
        Self {
            rate: rate as f32,
            bank: Bank::new(rate as f32, eq),
            previous: None,
            blend: 1.,
            limiter: Limiter::new(rate as f32),
        }
    }
    pub fn set(&mut self, eq: &Eq) {
        self.previous = Some(std::mem::replace(&mut self.bank, Bank::new(self.rate, eq)));
        self.blend = 0.;
    }
    pub fn run(&mut self, s: Frame) -> Frame {
        let mut out = self.bank.run(s);
        if let Some(old) = self.previous.as_mut() {
            let a = old.run(s);
            for i in 0..2 {
                out[i] = a[i] + (out[i] - a[i]) * self.blend
            }
            self.blend += 100. / self.rate;
            if self.blend >= 1. {
                self.previous = None
            }
        }
        self.limiter
            .run(out.map(|v| if v.is_finite() { v } else { 0. }))
    }
}
#[test]
fn power_eq_and_ceiling() {
    for i in 0..=100 {
        let [a, b] = cross(i as f32 / 100.);
        assert!((a * a + b * b - 1.).abs() < 0.00001)
    }
    let mut f = Biquad::peak(48000., 1000., 6.);
    let mut high = 0f32;
    for i in 0..4800 {
        let mut v = [(i as f32 * PI / 24.).sin(); 2];
        f.process(&mut v);
        if i > 1000 {
            high = high.max(v[0])
        }
    }
    assert!((high - gain(6.)).abs() < 0.01);
    let mut dsp = Dsp::new(48000, &Eq::default());
    dsp.set(&Eq {
        enabled: true,
        bands: [12.; 10],
        ..Eq::default()
    });
    for _ in 0..2000 {
        assert!(dsp.run([4., -2.])[0].abs() <= 0.89126)
    }
    assert!(dsp.previous.is_none());
}
