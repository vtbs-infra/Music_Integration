use super::{
    dsp::{gain, Frame},
    loudness::{Level, Meter},
    stream::{Cache, RangeReader},
};
use crate::{
    local_media,
    provider::Track,
    service::{public_error, Service},
    Result,
};
use parking_lot::Mutex;
use ringbuf::{
    traits::{Consumer, Observer, Producer, Split},
    HeapCons, HeapProd, HeapRb,
};
use rubato::{FftFixedInOut, Resampler};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::ErrorKind,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread,
    time::Duration,
};
use symphonia::core::{
    audio::SampleBuffer,
    errors::Error,
    formats::{SeekMode, SeekTo},
    io::{MediaSource, MediaSourceStream},
    probe::Hint,
    units::Time,
};

const FORMAT: &str = "无法解码此音频格式，请尝试其他音质或版本";
const READ: &str = "音频读取中断，请检查网络或切换音质";
#[derive(Clone)]
struct Resolved {
    url: String,
    info: Value,
    cache: Arc<Mutex<Cache>>,
}
#[derive(Clone)]
pub struct Source {
    pub track: Track,
    quality: String,
    resolved: Arc<Mutex<Option<Resolved>>>,
}
impl Source {
    pub fn new(t: Track, quality: &str) -> Self {
        Self {
            track: t,
            quality: quality.into(),
            resolved: Default::default(),
        }
    }
    fn open(
        &self,
        svc: &Service,
        cancel: Arc<AtomicBool>,
    ) -> Result<(Box<dyn MediaSource>, Value, String)> {
        let t = &self.track;
        if t.source == "local" {
            let key = local_media::fingerprint(svc, &t.id)?;
            let file =
                File::open(local_media::path(svc, &t.id)?).map_err(|_| "无法打开本地音频文件")?;
            let info=svc.c.lock().query_row("SELECT format,kbps FROM local_tracks WHERE id=?",[&t.id],|r|Ok(json!({"format":r.get::<_,String>(0)?,"kbps":r.get::<_,u32>(1)?,"actual":"local"}))).map_err(|_|"请重新扫描本地曲库")?;
            return Ok((Box::new(file), info, key));
        }
        let cached = self.resolved.lock().clone();
        let r = if let Some(r) = cached {
            r
        } else {
            let mut info = svc
                .execute(
                    &t.source,
                    "stream",
                    json!({"track":t,"quality":self.quality}),
                )
                .map_err(public_error)?;
            let url = info
                .as_object_mut()
                .and_then(|o| o.remove("url"))
                .and_then(|v| v.as_str().map(str::to_owned))
                .ok_or(READ)?;
            let r = Resolved {
                url,
                info,
                cache: Default::default(),
            };
            if !cancel.load(Ordering::Acquire) {
                *self.resolved.lock() = Some(r.clone())
            }
            r
        };
        let stream = RangeReader::new(&r.url, r.cache, cancel).map_err(|_| READ)?;
        let key = format!("{}:{}:{}", t.source, t.id, r.info["actual"]);
        Ok((Box::new(stream), r.info, key))
    }
}

enum Notice {
    Ready(f64, Value, Option<Level>),
    Level(Level),
    CannotSeek,
    Done(Result<()>),
}
pub struct Deck {
    pub source: Source,
    pub serial: u64,
    pub pos: f64,
    pub duration: f64,
    pub played: f64,
    pub info: Value,
    pub done: Option<Result<()>>,
    pub retried: bool,
    pub cannot_seek: bool,
    rate: u32,
    frames: HeapCons<Frame>,
    rx: mpsc::Receiver<Notice>,
    cancel: Arc<AtomicBool>,
    level: Option<Level>,
    db: f32,
    scale: f32,
}
impl Drop for Deck {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Release)
    }
}
impl Deck {
    pub fn new(svc: Arc<Service>, source: Source, serial: u64, rate: u32, pos: f64) -> Self {
        let (tx, rx) = mpsc::channel();
        let (out, frames) = HeapRb::new(rate as usize * 2).split();
        let cancel = Arc::new(AtomicBool::new(false));
        let job = source.clone();
        let stop = cancel.clone();
        thread::spawn(move || {
            let mut sink = Sink {
                out: Some(out),
                cancel: stop,
                tx,
                rate,
            };
            let res = decode(&svc, &job, pos, &mut sink);
            let _ = sink.tx.send(Notice::Done(res));
        });
        let duration = source.track.ms as f64 / 1000.;
        Self {
            source,
            serial,
            pos,
            duration,
            played: 0.,
            info: Value::Null,
            done: None,
            retried: false,
            cannot_seek: false,
            rate,
            frames,
            rx,
            cancel,
            level: None,
            db: 0.,
            scale: 1.,
        }
    }
    pub fn restart(&mut self, svc: &Arc<Service>, rate: u32, at: f64, retry: bool) {
        self.cancel.store(true, Ordering::Release);
        if retry {
            self.source.resolved.lock().take();
        }
        let mut next = Self::new(svc.clone(), self.source.clone(), self.serial, rate, at);
        next.played = self.played;
        next.retried = self.retried || retry;
        next.level = self.level;
        next.db = self.db;
        next.scale = self.scale;
        *self = next;
    }
    pub fn poll(&mut self, target: i32) {
        while self.done.is_none() {
            match self.rx.try_recv() {
                Ok(Notice::Ready(len, info, cached)) => {
                    self.info = info;
                    if len > 0. {
                        self.duration = len
                    }
                    if let Some(l) = cached {
                        self.level = Some(l);
                        self.db = l.adjustment(target);
                        self.scale = gain(self.db);
                    }
                }
                Ok(Notice::Level(l)) => self.level = Some(l),
                Ok(Notice::CannotSeek) => {
                    self.cannot_seek = true;
                    self.pos = 0.;
                }
                Ok(Notice::Done(result)) => self.done = Some(result),
                Err(mpsc::TryRecvError::Empty) => break,
                Err(_) => self.done = Some(Err(FORMAT.into())),
            }
        }
    }
    pub fn retry(&mut self, svc: &Arc<Service>) -> bool {
        if self.cannot_seek
            || !can_retry(
                &self.source.track.source,
                self.retried,
                self.source.resolved.lock().is_some(),
            )
        {
            return false;
        }
        self.restart(svc, self.rate, self.pos, true);
        true
    }
    pub fn empty(&self) -> bool {
        self.frames.is_empty()
    }
    pub fn ready(&self) -> bool {
        self.frames.occupied_len() >= self.rate as usize / 5
            || (self.done.is_some() && !self.empty())
    }
    pub fn pop(&mut self, target: i32) -> Option<Frame> {
        let f = self.frames.try_pop()?;
        let step = 1. / self.rate as f64;
        self.pos += step;
        self.played += step;
        let want = self.level.map_or(0., |l| l.adjustment(target));
        if self.db != want {
            let speed = 1.5 / self.rate as f32;
            self.db += (want - self.db).clamp(-speed, speed);
            self.scale = gain(self.db);
        }
        Some([f[0] * self.scale, f[1] * self.scale])
    }
}

fn can_retry(source: &str, retried: bool, resolved: bool) -> bool {
    resolved && !retried && matches!(source, "ne" | "qq" | "kg")
}
#[test]
fn refresh_only_an_expired_online_resource_once() {
    for platform in ["ne", "qq", "kg"] {
        assert!(!can_retry(platform, false, false));
        assert!(can_retry(platform, false, true));
        assert!(!can_retry(platform, true, true));
    }
    assert!(!can_retry("local", false, true))
}
struct Sink {
    out: Option<HeapProd<Frame>>,
    cancel: Arc<AtomicBool>,
    tx: mpsc::Sender<Notice>,
    rate: u32,
}
fn seek_with_fallback<T, E>(
    mut attempt: impl FnMut(SeekMode) -> std::result::Result<T, E>,
) -> std::result::Result<T, E> {
    attempt(SeekMode::Accurate).or_else(|_| attempt(SeekMode::Coarse))
}
#[test]
fn seek_order_and_failure() {
    let mut tries = 0;
    let result = seek_with_fallback(|mode| {
        tries += 1;
        match mode {
            SeekMode::Accurate => Err(()),
            SeekMode::Coarse => Ok(32),
        }
    });
    assert_eq!((result, tries), (Ok(32), 2));
    assert!(seek_with_fallback::<(), _>(|_| Err(())).is_err());
    assert!(seek_with_fallback::<_, ()>(|mode| {
        assert!(matches!(mode, SeekMode::Accurate));
        Ok(())
    })
    .is_ok());
}
impl Sink {
    fn cannot_seek(&self) -> String {
        let _ = self.tx.send(Notice::CannotSeek);
        "此音频无法定位，点击播放可从头重试".into()
    }
    fn check(&self) -> Result<()> {
        if self.cancel.load(Ordering::Acquire) {
            Err("播放已取消".into())
        } else {
            Ok(())
        }
    }
    fn push(&mut self, mut frames: &[Frame]) -> Result<()> {
        while !frames.is_empty() {
            self.check()?;
            let Some(out) = self.out.as_mut() else {
                return Ok(());
            };
            let n = out.push_slice(frames);
            frames = &frames[n..];
            if n == 0 {
                thread::sleep(Duration::from_millis(4))
            }
        }
        Ok(())
    }
}

// Feed whole FFT blocks, compensate filter delay and trim padding at EOF.
struct Convert {
    fft: FftFixedInOut<f32>,
    input: [Vec<f32>; 2],
    skip: usize,
    src: u32,
    total: u64,
    sent: u64,
}
impl Convert {
    fn new(src: u32, dst: u32) -> Result<Self> {
        let fft = FftFixedInOut::new(src as usize, dst as usize, 1024, 2).map_err(|_| FORMAT)?;
        Ok(Self {
            skip: fft.output_delay(),
            fft,
            input: Default::default(),
            src,
            total: 0,
            sent: 0,
        })
    }
    fn block(&mut self, sink: &mut Sink) -> Result<()> {
        let out = self.fft.process(&self.input, None).map_err(|_| FORMAT)?;
        for c in &mut self.input {
            c.clear()
        }
        let limit = (self.total * sink.rate as u64 / self.src as u64).saturating_sub(self.sent);
        let frames = out[0]
            .iter()
            .zip(&out[1])
            .skip(self.skip)
            .take(limit as usize)
            .map(|(&l, &r)| [l, r])
            .collect::<Vec<_>>();
        self.skip = self.skip.saturating_sub(out[0].len());
        self.sent += frames.len() as u64;
        sink.push(&frames)
    }
    fn send(&mut self, frames: &[Frame], sink: &mut Sink) -> Result<()> {
        self.total += frames.len() as u64;
        for &[l, r] in frames {
            self.input[0].push(l);
            self.input[1].push(r);
            if self.input[0].len() == self.fft.input_frames_next() {
                self.block(sink)?
            }
        }
        Ok(())
    }
    fn finish(&mut self, sink: &mut Sink) -> Result<()> {
        while self.sent < self.total * sink.rate as u64 / self.src as u64 {
            for c in &mut self.input {
                c.resize(self.fft.input_frames_next(), 0.)
            }
            self.block(sink)?;
        }
        Ok(())
    }
}
fn decode(svc: &Service, job: &Source, at: f64, sink: &mut Sink) -> Result<()> {
    sink.check()?;
    let (stream, mut info, key) = job.open(svc, sink.cancel.clone())?;
    sink.check()?;
    let size = stream.byte_len();
    let mut hint = Hint::new();
    if let Some(ext) = info["format"].as_str() {
        hint.with_extension(&ext.to_lowercase());
    }
    let data = MediaSourceStream::new(stream, Default::default());
    let mut format = symphonia::default::get_probe()
        .format(&hint, data, &Default::default(), &Default::default())
        .map_err(|_| FORMAT)?
        .format;
    let t = format.default_track().ok_or(FORMAT)?;
    let id = t.id;
    let params = &t.codec_params;
    let base = params.time_base;
    // High-rate ALAC can have a zero 16.16 sample-entry rate. The decoded
    // signal specification is authoritative, including at a seek point.
    if job.track.source == "local" {
        use symphonia::core::codecs::{CODEC_TYPE_AAC, CODEC_TYPE_ALAC, CODEC_TYPE_VORBIS};
        match params.codec {
            CODEC_TYPE_ALAC => info["format"] = json!("ALAC"),
            CODEC_TYPE_AAC => info["format"] = json!("AAC"),
            CODEC_TYPE_VORBIS => info["format"] = json!("Vorbis"),
            _ => (),
        }
    }
    let duration = match (base, params.n_frames) {
        (Some(b), Some(n)) => {
            let v = b.calc_time(n);
            v.seconds as f64 + v.frac
        }
        _ => job.track.ms as f64 / 1000.,
    };
    if duration > 0. && info["kbps"].as_u64().unwrap_or(0) == 0 {
        if let Some(size) = size {
            info["kbps"] = json!((size as f64 * 0.008 / duration).round() as u32)
        }
    }
    let mut dec = symphonia::default::get_codecs()
        .make(params, &Default::default())
        .map_err(|_| FORMAT)?;
    if at > 0. {
        let attempt = |mode| {
            format.seek(
                mode,
                SeekTo::Time {
                    time: Time::from(at),
                    track_id: Some(id),
                },
            )
        };
        if let Err(err) = seek_with_fallback(attempt) {
            if matches!(err,Error::IoError(ref e) if e.kind()!=ErrorKind::UnexpectedEof) {
                return Err(READ.into());
            }
            return Err(sink.cannot_seek());
        }
        dec.reset();
    }
    let cached = Level::load(svc, &key);
    let analyze_only = sink.out.is_none();
    if analyze_only && cached.is_some() {
        return Ok(());
    }
    let mut meter = None;
    let mut rate = 0;
    let mut fft = None;
    let mut count = 0;
    let mut bad = 0;
    loop {
        sink.check()?;
        let p = match format.next_packet() {
            Ok(p) => p,
            Err(Error::IoError(e)) if e.kind() == ErrorKind::UnexpectedEof => break,
            Err(_) => return Err(READ.into()),
        };
        if p.track_id() != id {
            continue;
        }
        let buf = match dec.decode(&p) {
            Ok(buf) => buf,
            Err(Error::DecodeError(_)) if bad < 8 => {
                bad += 1;
                continue;
            }
            Err(_) => return Err(FORMAT.into()),
        };
        bad = 0;
        if rate == 0 {
            rate = buf.spec().rate;
            if !(8000..=384000).contains(&rate) {
                return Err(FORMAT.into());
            }
            info["rate"] = json!(rate);
            if cached.is_none() {
                meter = Meter::new(rate)
            }
            if !analyze_only && rate != sink.rate {
                fft = Some(Convert::new(rate, sink.rate)?)
            }
            let _ = sink.tx.send(Notice::Ready(duration, info.take(), cached));
        }
        if buf.spec().rate != rate {
            return Err(FORMAT.into());
        }
        let channels = buf.spec().channels.count();
        if channels == 0 {
            return Err(FORMAT.into());
        }
        let mut samples = SampleBuffer::<f32>::new(buf.capacity() as u64, *buf.spec());
        samples.copy_interleaved_ref(buf);
        let skip = if at > 0. {
            base.map(|b| {
                let time = b.calc_time(p.ts());
                ((at - (time.seconds as f64 + time.frac)).max(0.) * rate as f64).round() as usize
            })
            .unwrap_or(0)
        } else {
            0
        };
        let stereo = samples
            .samples()
            .chunks_exact(channels)
            .skip(skip)
            .map(|v| [v[0], v.get(1).copied().unwrap_or(v[0])])
            .collect::<Vec<Frame>>();
        count += stereo.len();
        if let Some(level) = meter.as_mut().and_then(|m| m.add(stereo.as_flattened())) {
            let _ = sink.tx.send(Notice::Level(level));
        }
        if analyze_only {
            continue;
        }
        if let Some(fft) = &mut fft {
            fft.send(&stereo, sink)?
        } else {
            sink.push(&stereo)?
        }
    }
    if count == 0 {
        return Err(if at > 0. {
            sink.cannot_seek()
        } else {
            FORMAT.into()
        });
    }
    if let Some(fft) = &mut fft {
        fft.finish(sink)?
    }
    sink.check()?;
    if at == 0.
        && (!analyze_only || local_media::fingerprint(svc, &job.track.id).as_ref() == Ok(&key))
    {
        if let Some(level) = meter.and_then(|m| m.level(true)) {
            level.save(svc, &key)
        }
    }
    Ok(())
}

// Background analysis uses the same authorized input and meter, without an
// output ring. A new playback command cancels this job at the next packet.
pub fn analyze_library(svc: &Service, cancel: Arc<AtomicBool>) {
    let ids = {
        let db = svc.c.lock();
        let Ok(mut stmt)=db.prepare("SELECT id FROM local_tracks AS t WHERE NOT EXISTS (
        SELECT 1 FROM loudness_cache WHERE key='local:' || t.id || ':' || t.mtime || ':' || t.size)") else{return};
        let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
            return;
        };
        rows.flatten().collect::<Vec<_>>()
    };
    let (tx, rx) = mpsc::channel();
    drop(rx);
    let mut sink = Sink {
        out: None,
        cancel,
        tx,
        rate: 0,
    };
    for id in ids {
        if sink.check().is_err() {
            break;
        }
        let source = Source::new(
            Track {
                source: "local".into(),
                id,
                ..Default::default()
            },
            "",
        );
        let _ = decode(svc, &source, 0., &mut sink);
    }
}
#[test]
fn idle_analysis_can_be_cancelled_and_reuses_cache() {
    let svc = Service::new(rusqlite::Connection::open_in_memory().unwrap()).unwrap();
    let dir = local_media::fixture(&svc);
    let count = || {
        svc.c
            .lock()
            .query_row("SELECT COUNT(*) FROM loudness_cache", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
    };
    analyze_library(&svc, Arc::new(true.into()));
    assert_eq!(count(), 0);
    analyze_library(&svc, Arc::new(false.into()));
    assert_eq!(count(), 2);
    let before = svc.c.lock().total_changes();
    analyze_library(&svc, Arc::new(false.into()));
    assert_eq!(before, svc.c.lock().total_changes());
    std::fs::remove_dir_all(dir).unwrap();
}
#[test]
fn wav_seek_resample_and_cache() {
    let s = Arc::new(Service::new(rusqlite::Connection::open_in_memory().unwrap()).unwrap());
    let dir = local_media::fixture(&s);
    let songs = local_media::request(&s, "media", "").unwrap();
    let t: Track = serde_json::from_value(songs["songs"][1].clone()).unwrap();
    let key = local_media::fingerprint(&s, &t.id).unwrap();
    let mut d = Deck::new(s.clone(), Source::new(t, "high"), 1, 48000, 0.);
    for at in [0., 2.] {
        if at > 0. {
            d.restart(&s, 48000, at, false)
        }
        let start = std::time::Instant::now();
        let mut frames = 0;
        loop {
            d.poll(-14);
            while let Some(f) = d.pop(-14) {
                assert!(f[0].is_finite());
                frames += 1
            }
            if d.done.is_some() && d.empty() {
                break;
            }
            assert!(start.elapsed().as_secs() < 5);
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(d.done, Some(Ok(())));
        assert_eq!(frames, ((4. - at) * 48000.) as usize);
        assert!(Level::load(&s, &key).is_some());
        assert!(d.info.get("url").is_none());
        assert!(!d.retry(&s));
    }
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
#[ignore = "Uses public charts and temporary, anonymous streams"]
fn decoding_probe() {
    let svc = Arc::new(Service::new(rusqlite::Connection::open_in_memory().unwrap()).unwrap());
    std::thread::scope(|scope| {
        for src in ["ne", "qq", "kg"] {
            let s = svc.clone();
            scope.spawn(move || {
                let rows = s
                    .execute(src, "chart", Value::Null)
                    .map_err(public_error)
                    .unwrap();
                let row = rows
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|r| r["vip"] == false)
                    .unwrap()
                    .clone();
                let mut d = Deck::new(
                    s.clone(),
                    Source::new(serde_json::from_value(row).unwrap(), "high"),
                    1,
                    48000,
                    0.,
                );
                for at in [0., 32.] {
                    if at > 0. {
                        d.restart(&s, 48000, at, false)
                    }
                    let start = std::time::Instant::now();
                    loop {
                        d.poll(-14);
                        if d.ready() {
                            println!("{src} {:?}s {} {} Hz", at, d.info["format"], d.info["rate"]);
                            break;
                        }
                        if let Some(r) = &d.done {
                            panic!("{src} {r:?}")
                        }
                        assert!(start.elapsed().as_secs() < 25);
                        thread::sleep(Duration::from_millis(5));
                    }
                }
            });
        }
    });
}

#[test]
#[ignore = "Set SOUNDWEAVE_TEST_ENCODER to a local FFmpeg executable for format fixtures"]
fn local_formats() {
    let encoder = std::env::var_os("SOUNDWEAVE_TEST_ENCODER").unwrap();
    let svc = Arc::new(Service::new(rusqlite::Connection::open_in_memory().unwrap()).unwrap());
    let dir = local_media::fixture(&svc);
    for (ext, codec, rate) in [
        ("flac", "flac", "192000"),
        ("m4a", "aac", "44100"),
        ("aac", "aac", "44100"),
        ("mp3", "libmp3lame", "48000"),
        ("ogg", "libvorbis", "44100"),
        ("m4a", "alac", "96000"),
    ] {
        let output = std::process::Command::new(&encoder)
            .current_dir(&dir)
            .args([
                "-v",
                "error",
                "-i",
                "tone.wav",
                "-ar",
                rate,
                "-ac",
                "2",
                "-c:a",
                codec,
                &format!("{codec}.{ext}"),
            ])
            .output()
            .unwrap();
        assert!(output.status.success(), "{codec} fixture failed");
    }
    let rows = local_media::request(&svc, "rescan", "").unwrap();
    for row in rows["songs"].as_array().unwrap() {
        let t: Track = serde_json::from_value(row.clone()).unwrap();
        let mut d = Deck::new(svc.clone(), Source::new(t, "standard"), 1, 48000, 0.);
        let raw_aac = row["format"] == "AAC";
        for at in if raw_aac {
            vec![0., 2., 0.]
        } else {
            vec![0., 2.]
        } {
            if at > 0. || d.done.is_some() {
                d.restart(&svc, 48000, at, false)
            }
            let mut samples = 0;
            let start = std::time::Instant::now();
            loop {
                d.poll(-16);
                while let Some(frame) = d.pop(-16) {
                    assert!(frame.iter().all(|v| v.is_finite()));
                    samples += 1
                }
                if d.done.is_some() && d.empty() {
                    break;
                }
                assert!(start.elapsed().as_secs() < 6);
                thread::sleep(Duration::from_millis(3))
            }
            println!(
                "{} {} Hz from {at} -> {samples} frames",
                row["title"], d.info["rate"]
            );
            if raw_aac && at > 0. && d.cannot_seek {
                assert!(matches!(d.done, Some(Err(_))));
                assert_eq!(d.pos, 0.);
                assert!(!d.retry(&svc));
                continue;
            }
            assert_eq!(d.done, Some(Ok(())));
            assert!((samples as f64 / 48000. - (4. - at)).abs() < 0.15);
        }
    }
    assert_eq!(rows["songs"].as_array().unwrap().len(), 8);
    std::fs::remove_dir_all(dir).unwrap();
}
