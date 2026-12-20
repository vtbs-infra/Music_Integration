use super::{
    decoder::{Deck, Source},
    device::{self, Output, Watcher},
    dsp::{self, Dsp, Eq, Frame},
    smtc::{self, Event},
    Command,
};
use crate::{desktop, provider::Track, service::Service, Result};
use cpal::traits::DeviceTrait;
use ringbuf::traits::{Observer, Producer};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
#[derive(Default)]
struct Timer {
    until: u64,
    end: bool,
    exit: bool,
}
impl Timer {
    fn level(&self, clock: u64) -> f32 {
        // Only a wall-clock deadline fades. Let the decoder signal the real EOF.
        if self.end || self.until == 0 {
            return 1.;
        }
        dsp::ramp(self.until.saturating_sub(clock) as f32 / 10000.)
    }
    fn due(&self, clock: u64) -> bool {
        self.until > 0 && clock >= self.until
    }
}

struct Engine {
    app: AppHandle,
    svc: Arc<Service>,
    shell: mpsc::Sender<Event>,
    main: Option<Deck>,
    next: Option<Deck>,
    tail: Option<Deck>,
    sample: Option<Deck>,
    out: Option<Output>,
    device: String,
    rate: u32,
    eq: Eq,
    dsp: Dsp,
    volume: f32,
    master: f32,
    fade: f64,
    mixed: f64,
    playing: bool,
    finished: bool,
    timer: Timer,
    last: Instant,
    stalled: Instant,
    changed: bool,
    minutes: u64,
    loading: bool,
}
pub fn run(app: AppHandle, svc: Arc<Service>, rx: mpsc::Receiver<Command>) {
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
    let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
    let changes = Arc::new(AtomicBool::new(false));
    let watcher = Watcher::register(changes.clone());
    let shell = smtc::start(app.clone(), svc.clone());
    let mut e = Engine {
        app,
        svc,
        shell,
        main: None,
        next: None,
        tail: None,
        sample: None,
        out: None,
        device: String::new(),
        rate: 48000,
        eq: Eq::default(),
        dsp: Dsp::new(48000, &Eq::default()),
        volume: 0.6,
        master: 0.,
        fade: 0.,
        mixed: 0.,
        playing: false,
        finished: false,
        timer: Timer::default(),
        last: Instant::now(),
        stalled: Instant::now(),
        changed: false,
        minutes: 0,
        loading: false,
    };
    let mut idle = IdleAnalysis::default();
    loop {
        let wait = if e.playing || e.sample.is_some() {
            4
        } else {
            100
        };
        match rx.recv_timeout(Duration::from_millis(wait)) {
            Ok(cmd) => {
                e.handle(cmd);
                for cmd in rx.try_iter().take(24) {
                    e.handle(cmd)
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(_) => (),
        }
        if changes.swap(false, Ordering::AcqRel)
            || e.out
                .as_ref()
                .is_some_and(|o| o.lost.load(Ordering::Acquire))
        {
            e.hotplug()
        }
        e.update();
        idle.update(&e.svc, e.eq.lufs != 0 && !e.playing && e.sample.is_none());
    }
    drop(e);
    drop(watcher);
    if com {
        unsafe { CoUninitialize() }
    }
}
#[derive(Default)]
struct IdleAnalysis {
    since: Option<Instant>,
    job: Option<(Arc<AtomicBool>, thread::JoinHandle<()>)>,
}
impl IdleAnalysis {
    fn update(&mut self, svc: &Arc<Service>, enabled: bool) {
        if !enabled {
            self.since = None;
            if let Some((stop, _)) = &self.job {
                stop.store(true, Ordering::Relaxed)
            }
            return;
        }
        let elapsed = self
            .since
            .get_or_insert_with(Instant::now)
            .elapsed()
            .as_secs();
        if elapsed < 6 {
            return;
        }
        if let Some((stop, job)) = &self.job {
            if !job.is_finished() || (!stop.load(Ordering::Relaxed) && elapsed < 120) {
                return;
            }
        }
        self.since = Some(Instant::now());
        let svc = svc.clone();
        let flag = Arc::new(AtomicBool::new(false));
        let stop = flag.clone();
        let job = thread::spawn(move || {
            use windows_sys::Win32::System::Threading::{
                GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_IDLE,
            };
            unsafe {
                SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_IDLE);
            }
            super::decoder::analyze_library(&svc, stop)
        });
        self.job = Some((flag, job));
    }
}
fn number(v: &Value, high: f64) -> f64 {
    v.as_f64().unwrap_or(0.).clamp(0., high)
}
fn mix(a: Frame, b: Frame, progress: f64) -> Frame {
    let [x, y] = dsp::cross(progress as f32);
    [x * a[0] + y * b[0], x * a[1] + y * b[1]]
}
fn left(d: &Deck) -> f64 {
    if d.duration > 0. {
        (d.duration - d.pos).max(0.)
    } else {
        f64::INFINITY
    }
}
impl Engine {
    fn emit(&self, name: &str, v: Value) {
        let _ = self.app.emit_to("main", name, v);
    }
    fn ensure(&mut self) -> Result<()> {
        if self.out.is_some() {
            return Ok(());
        }
        let out = Output::open(&self.device)?;
        if self.rate != out.rate && !self.finished {
            if let Some(d) = &mut self.main {
                d.restart(&self.svc, out.rate, d.pos, false)
            }
        }
        self.rate = out.rate;
        self.dsp = Dsp::new(self.rate, &self.eq);
        self.out = Some(out);
        self.master = 0.;
        Ok(())
    }
    fn reset_mix(&mut self) {
        self.next = None;
        self.tail = None;
        self.mixed = 0.;
    }
    fn change_device(&mut self, id: &str) -> Result<()> {
        if self.out.is_none() {
            self.device = id.to_owned();
            return Ok(());
        }
        let out = Output::open(id)?;
        self.fade_out();
        // Let the old endpoint consume the fade before switching rates.
        let wait = Instant::now();
        while self
            .out
            .as_ref()
            .is_some_and(|o| !o.tx.is_empty() && !o.lost.load(Ordering::Acquire))
            && wait.elapsed().as_millis() < 70
        {
            thread::sleep(Duration::from_millis(2))
        }
        self.reset_mix();
        self.emit("audio:cancelled", Value::Null);
        self.device = id.to_owned();
        self.rate = out.rate;
        self.dsp = Dsp::new(out.rate, &self.eq);
        self.out = Some(out);
        if let Some(d) = &mut self.main {
            if !self.finished {
                d.restart(&self.svc, self.rate, d.pos, false)
            }
        }
        self.stop_sample("");
        self.stalled = Instant::now();
        Ok(())
    }
    fn hotplug(&mut self) {
        self.emit("audio:devices", Value::Null);
        let Some(out) = &self.out else {
            if !self.device.is_empty() && device::find(&self.device).is_none() {
                self.device.clear();
                self.emit("audio:device", json!(""));
            }
            return;
        };
        let lost = out.lost.load(Ordering::Acquire);
        let active = device::find(&self.device)
            .and_then(|d| d.id().ok())
            .map(|id| id.to_string());
        if !lost && active.as_deref() == Some(&out.id) {
            return;
        }
        if self.device.is_empty() && active.is_some() && self.change_device("").is_ok() {
            return;
        }
        self.out = None;
        self.device.clear();
        self.playing = false;
        self.master = 0.;
        self.stop_sample("");
        self.reset_mix();
        self.emit(
            "audio:disconnected",
            json!("音频设备已断开，已暂停播放。下次播放将使用系统默认设备"),
        );
        self.changed = true;
    }
    fn metadata(&self) {
        if let Some(d) = &self.main {
            let _ = self
                .shell
                .send(Event::Track(Box::new(d.source.track.clone())));
        }
    }
    fn handle(&mut self, cmd: Command) {
        let serial = cmd.args["serial"].as_u64().unwrap_or(0);
        let action = cmd.action.as_str();
        let args = &cmd.args;
        if matches!(action, "pause" | "resume" | "seek" | "preload")
            && self.main.as_ref().is_none_or(|d| d.serial != serial)
        {
            return;
        }
        if let Err(message) = self.command(action, args, serial) {
            match action {
                "preview" => self.emit("audio:preview", json!({"message":message})),
                "settings" => self.emit("audio:notice", json!(message)),
                "preload" => (),
                _ => {
                    self.playing = false;
                    self.emit("audio:error", json!({"serial":serial,"message":message}));
                }
            }
        }
        self.changed = true;
    }
    fn command(&mut self, action: &str, a: &Value, serial: u64) -> Result<()> {
        let at = number(&a["time"], 86400. * 30.);
        match action {
            "settings" => {
                let eq: Eq = serde_json::from_value(a.clone()).map_err(|_| "音效参数无效")?;
                if self.eq != eq {
                    self.dsp.set(&eq);
                    self.eq = eq
                }
                self.change_device_if_needed(a["device"].as_str().unwrap_or(""))?;
            }
            "volume" => self.volume = number(&a["value"], 1.) as f32,
            "open" | "preload" | "preview" => {
                let track: Track =
                    serde_json::from_value(a["track"].clone()).map_err(|_| "曲目信息无效")?;
                let source = Source::new(track, a["quality"].as_str().unwrap_or("high"));
                self.ensure()?;
                let fade = number(&a["fade"], 12.);
                if action == "preload" {
                    if self.timer.end || fade == 0. || self.tail.is_some() {
                        return Ok(());
                    }
                    self.next = Some(Deck::new(
                        self.svc.clone(),
                        source,
                        a["next"].as_u64().unwrap_or(0),
                        self.rate,
                        0.,
                    ));
                    self.fade = fade;
                    self.mixed = 0.;
                } else if action == "preview" {
                    self.fade_out();
                    self.sample = Some(Deck::new(self.svc.clone(), source, serial, self.rate, 0.));
                    self.stalled = Instant::now();
                } else {
                    let play = a["play"] == true;
                    self.reset_mix();
                    if fade > 0. && self.playing && play && self.sample.is_none() && at == 0. {
                        self.tail = self.main.take();
                        self.fade = fade;
                    } else {
                        self.fade_out();
                    }
                    self.stop_sample("");
                    self.main = Some(Deck::new(self.svc.clone(), source, serial, self.rate, at));
                    self.playing = play;
                    self.finished = false;
                    self.metadata();
                    self.stalled = Instant::now();
                }
            }
            "cancelPreload" => {
                self.next = None;
                if self.tail.is_none() {
                    self.mixed = 0.
                }
            }
            "previewStop" => {
                if self.sample.as_ref().is_some_and(|s| s.serial == serial) {
                    self.fade_out();
                    self.stop_sample("")
                }
            }
            "seek" => {
                self.fade_out();
                self.reset_mix();
                self.stop_sample("");
                if let Some(d) = &mut self.main {
                    d.restart(&self.svc, self.rate, at, false);
                    self.finished = false;
                    self.stalled = Instant::now();
                }
            }
            "pause" => {
                self.fade_out();
                self.stop_sample("");
                self.playing = false;
            }
            "resume" => {
                self.ensure()?;
                self.stop_sample("");
                if let Some(d) = &mut self.main {
                    if self.finished {
                        d.restart(&self.svc, self.rate, 0., false);
                        self.finished = false
                    }
                    self.playing = true;
                    self.stalled = Instant::now();
                }
            }
            "stop" => {
                self.fade_out();
                self.stop_sample("");
                self.reset_mix();
                self.main = None;
                self.playing = false;
                if self.timer.end {
                    self.timer = Timer::default();
                    self.timer_event()
                }
                let _ = self.shell.send(Event::Clear);
            }
            "timer" => {
                self.timer = Timer {
                    until: a["until"].as_u64().unwrap_or_default(),
                    end: a["end"] == true && self.main.is_some(),
                    exit: a["exit"] == true,
                };
                if self.timer.end {
                    self.timer.until = 0;
                    self.next = None;
                }
                self.timer_event();
            }
            _ => return Err("未知播放操作".into()),
        }
        Ok(())
    }
    fn change_device_if_needed(&mut self, id: &str) -> Result<()> {
        if self.device == id {
            return Ok(());
        }
        if !id.is_empty() && device::find(id).is_none() {
            self.emit("audio:device", json!(self.device));
            return Err("所选输出设备不可用，请重新选择".into());
        }
        if let Err(e) = self.change_device(id) {
            self.emit("audio:device", json!(self.device));
            return Err(e);
        }
        Ok(())
    }
    fn timer_event(&mut self) {
        let t = &self.timer;
        self.emit(
            "audio:timer",
            json!({"until":t.until,"end":t.end,"exit":t.exit}),
        );
        self.minutes = t.until.saturating_sub(now()).div_ceil(60000);
        desktop::timer(&self.app, self.minutes, t.end);
    }
    fn sleep(&mut self) {
        let quit = self.timer.exit;
        self.playing = false;
        self.stop_sample("");
        self.reset_mix();
        self.master = 0.;
        self.emit("audio:cancelled", Value::Null);
        self.timer = Timer::default();
        self.timer_event();
        self.changed = true;
        self.state();
        self.emit("audio:sleep", json!({"exit":quit}));
        if quit {
            desktop::request_exit(&self.app)
        }
    }
    fn stop_sample(&mut self, msg: &str) {
        if let Some(s) = self.sample.take() {
            self.emit("audio:preview", json!({"serial":s.serial,"message":msg}));
            self.stalled = Instant::now();
            self.changed = true;
        }
    }
    fn state(&mut self) {
        self.changed = false;
        self.last = Instant::now();
        if let Some(d) = &self.main {
            let playing = self.playing && self.sample.is_none();
            self.loading = !self.finished && d.done.is_none() && (d.info.is_null() || d.empty());
            self.emit("audio:state",json!({"serial":d.serial,"time":d.pos,"played":d.played,"duration":d.duration,"info":d.info,
                "rate":self.rate,"device":self.device,"paused":!playing,"loading":self.loading}));
            let _ = self.shell.send(Event::State(playing, d.pos, d.duration));
        }
    }
    fn update(&mut self) {
        let clock = now();
        if self.timer.due(clock) {
            self.sleep();
            return;
        }
        if self.timer.until.saturating_sub(clock).div_ceil(60000) != self.minutes {
            self.timer_event()
        }
        for d in [
            &mut self.main,
            &mut self.next,
            &mut self.tail,
            &mut self.sample,
        ]
        .into_iter()
        .flatten()
        {
            d.poll(self.eq.lufs)
        }
        if self
            .next
            .as_ref()
            .is_some_and(|d| matches!(d.done, Some(Err(_))))
        {
            self.next = None;
            self.mixed = 0.;
        }
        if let Some(sample) = &self.sample {
            if sample.pos >= 15. || sample.empty() && sample.done.is_some() {
                let error = sample
                    .done
                    .clone()
                    .and_then(|v| v.err())
                    .unwrap_or_default();
                self.stop_sample(&error)
            } else if self.stalled.elapsed().as_secs() > 22 {
                self.stop_sample("试听加载超时")
            }
        }
        if self.sample.is_none() && !self.finished {
            if let Some(d) = &mut self.main {
                if d.empty() {
                    let failure = if let Some(Err(msg)) = &d.done {
                        Some(msg.clone())
                    } else if self.playing && self.stalled.elapsed().as_secs() > 22 {
                        Some("缓冲超时，请检查网络或切换音质".into())
                    } else {
                        None
                    };
                    if let Some(message) = failure {
                        if d.retry(&self.svc) {
                            self.stalled = Instant::now();
                        } else {
                            let serial = d.serial;
                            let restart = d.cannot_seek;
                            if self.tail.is_some() {
                                self.fade_out();
                            }
                            self.playing = false;
                            self.finished = true;
                            self.reset_mix();
                            self.emit(
                                "audio:error",
                                json!({"serial":serial,"message":message,"restart":restart}),
                            );
                            self.changed = true;
                        }
                    } else if self.playing && d.done.is_some() {
                        self.ended();
                    }
                }
            }
        }
        if self.playing || self.sample.is_some() {
            self.pump(false)
        }
        if self.changed
            || self.last.elapsed().as_millis() >= 250
                && (self.playing || self.sample.is_some() || self.loading)
        {
            self.state()
        }
    }
    fn ended(&mut self) {
        let serial = self.main.as_ref().unwrap().serial;
        if self.timer.end {
            self.finished = true;
            self.sleep();
            return;
        }
        if self
            .next
            .as_ref()
            .is_some_and(|n| promote(self.mixed, n.ready(), matches!(n.done, Some(Err(_)))))
        {
            self.main = self.next.take();
            self.stalled = Instant::now();
            self.mixed = 0.;
            let next = self.main.as_ref().unwrap().serial;
            self.emit("audio:transition", json!({"serial":serial,"next":next}));
            self.metadata();
        } else {
            self.next = None;
            self.playing = false;
            self.finished = true;
            self.master = 0.;
            self.emit("audio:ended", json!({"serial":serial}));
        }
        self.changed = true;
    }
    fn fade_out(&mut self) {
        if self.master > 0. && self.out.is_some() {
            let start = Instant::now();
            while self.master > 0. && start.elapsed().as_millis() < 85 {
                self.pump(true);
                thread::sleep(Duration::from_millis(2))
            }
        }
        self.master = 0.;
    }
    fn pump(&mut self, down: bool) {
        let Some(out) = &mut self.out else { return };
        let frames = out.tx.vacant_len();
        let delta = 1. / self.rate as f64;
        let clock = now();
        let sleep = self.timer.level(clock);
        let target = self.eq.lufs;
        let mut wrote = false;
        for _ in 0..frames {
            let mut level = sleep;
            let frame = if let Some(sample) = &mut self.sample {
                if sample.pos >= 15. {
                    break;
                }
                level *= dsp::ramp(((15. - sample.pos) / 0.015) as f32);
                sample.pop(target)
            } else if let Some(d) = &mut self.main {
                if let Some(old) = &mut self.tail {
                    match (old.pop(target), d.pop(target)) {
                        (Some(prev), Some(new)) => {
                            self.mixed += delta;
                            let v = mix(prev, new, self.mixed / self.fade);
                            if self.mixed >= self.fade {
                                self.tail = None;
                                self.mixed = 0.
                            }
                            Some(v)
                        }
                        (None, new) => {
                            self.tail = None;
                            self.mixed = 0.;
                            new
                        }
                        (prev, None) => prev,
                    }
                } else if let Some(mut a) = d.pop(target) {
                    let remaining = left(d);
                    if let Some(n) = &mut self.next {
                        if remaining <= self.fade && (self.mixed > 0. || n.ready()) {
                            if let Some(b) = n.pop(target) {
                                self.mixed += delta;
                                a = mix(a, b, self.mixed / (remaining + self.mixed));
                            }
                        }
                    }
                    Some(a)
                } else {
                    None
                }
            } else {
                None
            };
            let Some(frame) = frame else {
                if down {
                    self.master = 0.
                }
                break;
            };
            let step = 1. / (0.015 * self.rate as f32);
            self.master = (self.master + if down { -step } else { step }).clamp(0., 1.);
            let amp = dsp::ramp(self.master) * level * self.volume;
            let processed = self.dsp.run(frame);
            let _ = out.tx.try_push([processed[0] * amp, processed[1] * amp]);
            wrote = true;
            if down && self.master <= 0. {
                break;
            }
        }
        if wrote {
            self.stalled = Instant::now()
        }
    }
}
fn promote(mixed: f64, ready: bool, failed: bool) -> bool {
    !failed && (mixed > 0. || ready)
}
#[test]
fn promote_started_deck_even_when_the_buffer_is_empty() {
    assert!(promote(0.15, false, false));
    assert!(!promote(0., false, false));
    assert!(promote(0., true, false));
    assert!(!promote(1., true, true));
}
#[test]
fn timer_uses_wall_clock_and_track_end() {
    let mut t = Timer {
        until: 20000,
        end: false,
        exit: false,
    };
    assert_eq!(t.level(9000), 1.);
    assert!((t.level(15000) - 0.5).abs() < 1e-5);
    assert!(t.due(20200));
    t.until += 600000;
    assert!(!t.due(20200));
    let t = Timer {
        end: true,
        ..Default::default()
    };
    assert_eq!(t.level(20000), 1.);
    assert_eq!(t.level(u64::MAX), 1.);
    assert!(!t.due(u64::MAX));
}
