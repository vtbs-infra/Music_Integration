use crate::service::Service;
use ebur128::{EbuR128, Mode};
use rusqlite::params;
#[derive(Clone, Copy)]
pub struct Level {
    pub lufs: f32,
    pub peak: f32,
}
impl Level {
    pub fn adjustment(self, target: i32) -> f32 {
        if !matches!(target, -14 | -16) {
            return 0.;
        }
        (target as f32 - self.lufs)
            .min(-1. - self.peak)
            .clamp(-36., 18.)
    }
    pub fn load(s: &Service, key: &str) -> Option<Self> {
        s.c.lock()
            .query_row(
                "SELECT lufs,peak FROM loudness_cache WHERE key=?",
                [key],
                |r| {
                    Ok(Self {
                        lufs: r.get(0)?,
                        peak: r.get(1)?,
                    })
                },
            )
            .ok()
    }
    pub fn save(self, s: &Service, key: &str) {
        let _ = s.c.lock().execute(
            "INSERT OR REPLACE INTO loudness_cache VALUES(?,?,?,unixepoch())",
            params![key, self.lufs, self.peak],
        );
    }
}
pub struct Meter {
    inner: EbuR128,
    frames: usize,
    rate: usize,
}
impl Meter {
    pub fn new(rate: u32) -> Option<Self> {
        Some(Self {
            inner: EbuR128::new(2, rate, Mode::I | Mode::S | Mode::TRUE_PEAK).ok()?,
            frames: 0,
            rate: rate as usize,
        })
    }
    pub fn add(&mut self, stereo: &[f32]) -> Option<Level> {
        let before = self.frames / self.rate;
        self.inner.add_frames_f32(stereo).ok()?;
        self.frames += stereo.len() / 2;
        if self.frames / self.rate > before && self.frames >= self.rate * 2 {
            self.level(false)
        } else {
            None
        }
    }
    pub fn level(&self, full: bool) -> Option<Level> {
        let v = if full {
            self.inner.loudness_global()
        } else if self.frames >= self.rate * 3 {
            self.inner.loudness_shortterm()
        } else {
            self.inner.loudness_momentary()
        }
        .ok()?;
        let peak = self
            .inner
            .true_peak(0)
            .ok()?
            .max(self.inner.true_peak(1).ok()?);
        (v.is_finite() && peak > 0. && v > -70.).then_some(Level {
            lufs: v as f32,
            peak: 20. * (peak as f32).log10(),
        })
    }
}
#[test]
fn tone_and_gain() {
    let mut m = Meter::new(48000).unwrap();
    let tone = (0..144000)
        .flat_map(|i| [(i as f32 * std::f32::consts::PI / 24.).sin() * 0.1; 2])
        .collect::<Vec<_>>();
    let l = m.add(&tone).unwrap();
    assert!((l.lufs + 20.).abs() < 1.);
    assert!(l.adjustment(-14) > 5.);
    assert_eq!(
        Level {
            lufs: -32.,
            peak: -2.
        }
        .adjustment(-14),
        1.
    );
    assert_eq!(l.adjustment(0), 0.);
}
