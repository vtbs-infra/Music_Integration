use super::dsp::Frame;
use crate::Result;
use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    Device, SampleFormat, Stream, StreamConfig,
};
use ringbuf::{
    traits::{Consumer, Split},
    HeapCons, HeapProd, HeapRb,
};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use windows::{
    core::{implement, PCWSTR},
    Win32::{Foundation::PROPERTYKEY, Media::Audio::*, System::Com::*},
};

pub fn devices() -> serde_json::Value {
    let default_id = find("").and_then(|d| d.id().ok());
    let list=cpal::default_host().output_devices().into_iter().flatten().filter_map(|d|{
        let id=d.id().ok()?;
        Some(serde_json::json!({"id":id.to_string(),"name":d.description().ok()?.name(),"default":default_id.as_ref()==Some(&id)}))
    }).collect::<Vec<_>>();
    serde_json::json!(list)
}
pub fn find(id: &str) -> Option<Device> {
    let host = cpal::default_host();
    if id.is_empty() {
        host.default_output_device()
    } else {
        host.output_devices()
            .ok()?
            .find(|v| v.id().is_ok_and(|x| x.to_string() == id))
    }
}
pub struct Output {
    _stream: Stream,
    pub rate: u32,
    pub tx: HeapProd<Frame>,
    pub lost: Arc<AtomicBool>,
    pub id: String,
}
fn build<T: cpal::SizedSample + cpal::FromSample<f32>>(
    d: &Device,
    cfg: &StreamConfig,
    mut rx: HeapCons<Frame>,
    lost: Arc<AtomicBool>,
) -> std::result::Result<Stream, cpal::BuildStreamError> {
    let channels = cfg.channels as usize;
    // The WASAPI callback only consumes ready frames; decoding, IPC and DSP are upstream.
    d.build_output_stream(
        cfg,
        move |buf: &mut [T], _| {
            for frame in buf.chunks_exact_mut(channels) {
                let pair = rx.try_pop().unwrap_or_default();
                if channels == 1 {
                    frame[0] = T::from_sample((pair[0] + pair[1]) * 0.5)
                } else {
                    frame[0] = T::from_sample(pair[0]);
                    frame[1] = T::from_sample(pair[1]);
                    for s in &mut frame[2..] {
                        *s = T::from_sample(0.)
                    }
                }
            }
        },
        move |_| lost.store(true, Ordering::Release),
        None,
    )
}
impl Output {
    pub fn open(id: &str) -> Result<Self> {
        let d = find(id).ok_or("未找到音频设备，请检查 Windows 声音设置")?;
        let id = d.id().map_err(|_| "无法识别音频设备")?.to_string();
        let config = d
            .default_output_config()
            .map_err(|_| "读取音频设备格式失败")?;
        let fmt = config.sample_format();
        let cfg = config.config();
        let rate = cfg.sample_rate;
        let (tx, rx) = HeapRb::new((rate / 25) as usize).split();
        let lost = Arc::new(AtomicBool::new(false));
        let stream = match fmt {
            SampleFormat::F32 => build::<f32>(&d, &cfg, rx, lost.clone()),
            SampleFormat::I16 => build::<i16>(&d, &cfg, rx, lost.clone()),
            SampleFormat::I32 => build::<i32>(&d, &cfg, rx, lost.clone()),
            SampleFormat::U16 => build::<u16>(&d, &cfg, rx, lost.clone()),
            _ => return Err("当前输出设备的采样格式暂不支持".into()),
        }
        .map_err(|_| "无法打开输出设备，请检查是否被独占")?;
        stream.play().map_err(|_| "无法启动音频输出")?;
        Ok(Self {
            _stream: stream,
            rate,
            tx,
            lost,
            id,
        })
    }
}

#[implement(IMMNotificationClient)]
struct Notice(Arc<AtomicBool>);
impl IMMNotificationClient_Impl for Notice_Impl {
    fn OnDeviceStateChanged(&self, _: &PCWSTR, _: DEVICE_STATE) -> windows::core::Result<()> {
        self.0.store(true, Ordering::Release);
        Ok(())
    }
    fn OnDeviceAdded(&self, _: &PCWSTR) -> windows::core::Result<()> {
        self.0.store(true, Ordering::Release);
        Ok(())
    }
    fn OnDeviceRemoved(&self, _: &PCWSTR) -> windows::core::Result<()> {
        self.0.store(true, Ordering::Release);
        Ok(())
    }
    fn OnDefaultDeviceChanged(
        &self,
        _: EDataFlow,
        _: ERole,
        _: &PCWSTR,
    ) -> windows::core::Result<()> {
        self.0.store(true, Ordering::Release);
        Ok(())
    }
    fn OnPropertyValueChanged(&self, _: &PCWSTR, _: &PROPERTYKEY) -> windows::core::Result<()> {
        Ok(())
    }
}
pub struct Watcher(IMMDeviceEnumerator, IMMNotificationClient);
impl Watcher {
    pub fn register(flag: Arc<AtomicBool>) -> Option<Self> {
        // COM is initialized by the engine thread for this object's entire lifetime.
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let callback: IMMNotificationClient = Notice(flag).into();
            enumerator
                .RegisterEndpointNotificationCallback(&callback)
                .ok()?;
            Some(Self(enumerator, callback))
        }
    }
}
impl Drop for Watcher {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.UnregisterEndpointNotificationCallback(&self.1);
        }
    }
}
