//! Keep shell calls and thumbnail I/O off the mixer.
use crate::{local_media, provider::Track, service::Service};
use serde_json::json;
use std::sync::{mpsc, Arc};
use tauri::{AppHandle, Emitter, Manager};
use windows::{
    core::{factory, Result},
    Foundation::{TimeSpan, TypedEventHandler, Uri},
    Media::*,
    Storage::Streams::*,
    Win32::{
        Foundation::HWND,
        System::WinRT::{
            ISystemMediaTransportControlsInterop, RoInitialize, RoUninitialize,
            RO_INIT_MULTITHREADED,
        },
    },
};

pub enum Event {
    Track(Box<Track>),
    State(bool, f64, f64),
    Clear,
}
pub fn start(app: AppHandle, svc: Arc<Service>) -> mpsc::Sender<Event> {
    let (tx, rx) = mpsc::channel();
    let Some(hwnd) = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
    else {
        return tx;
    };
    std::thread::spawn(move || unsafe {
        if RoInitialize(RO_INIT_MULTITHREADED).is_ok() {
            if run(HWND(hwnd as _), app, svc, rx).is_err() {
                #[cfg(test)]
                eprintln!("SMTC unavailable");
            }
            RoUninitialize();
        }
    });
    tx
}
fn run(hwnd: HWND, app: AppHandle, svc: Arc<Service>, rx: mpsc::Receiver<Event>) -> Result<()> {
    let interop = factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
    let ctl: SystemMediaTransportControls = unsafe { interop.GetForWindow(hwnd)? };
    ctl.SetIsPlayEnabled(true)?;
    ctl.SetIsPauseEnabled(true)?;
    ctl.SetIsNextEnabled(true)?;
    ctl.SetIsPreviousEnabled(true)?;
    let main = app.clone();
    let buttons = ctl.ButtonPressed(&TypedEventHandler::<
        SystemMediaTransportControls,
        SystemMediaTransportControlsButtonPressedEventArgs,
    >::new(move |_, args| {
        use SystemMediaTransportControlsButton as B;
        let action = match args.ok()?.Button()? {
            B::Play => "resume",
            B::Pause | B::Stop => "pause",
            B::Next => "next",
            B::Previous => "prev",
            _ => return Ok(()),
        };
        let _ = main.emit_to("main", "audio:control", json!({"action":action}));
        Ok(())
    }))?;
    let seek = ctl
        .PlaybackPositionChangeRequested(&TypedEventHandler::<
            SystemMediaTransportControls,
            PlaybackPositionChangeRequestedEventArgs,
        >::new(move |_, args| {
            let time = args.ok()?.RequestedPlaybackPosition()?.Duration as f64 / 1e7;
            let _ = app.emit_to(
                "main",
                "audio:control",
                json!({"action":"seek","time":time}),
            );
            Ok(())
        }))
        .ok();
    let update = ctl.DisplayUpdater()?;
    let span = |v: f64| TimeSpan {
        Duration: (v * 1e7) as i64,
    };
    while let Ok(e) = rx.recv() {
        match e {
            Event::Track(t) => {
                update.ClearAll()?;
                update.SetType(MediaPlaybackType::Music)?;
                let props = update.MusicProperties()?;
                props.SetTitle(&t.title.as_str().into())?;
                props.SetArtist(&t.artist.as_str().into())?;
                props.SetAlbumTitle(&t.album.as_str().into())?;
                if let Some(cover) = thumbnail(&svc, &t) {
                    let _ = update.SetThumbnail(&cover);
                }
                update.Update()?;
                ctl.SetIsEnabled(true)?;
                #[cfg(test)]
                eprintln!("SMTC metadata updated");
            }
            Event::State(playing, at, len) => {
                let _ = ctl.SetPlaybackStatus(if playing {
                    MediaPlaybackStatus::Playing
                } else {
                    MediaPlaybackStatus::Paused
                });
                if len > 0. {
                    let line = SystemMediaTransportControlsTimelineProperties::new()?;
                    line.SetStartTime(span(0.))?;
                    line.SetEndTime(span(len))?;
                    line.SetMinSeekTime(span(0.))?;
                    line.SetMaxSeekTime(span(len))?;
                    line.SetPosition(span(at.min(len)))?;
                    let _ = ctl.UpdateTimelineProperties(&line);
                }
            }
            Event::Clear => {
                let _ = ctl.SetIsEnabled(false);
            }
        }
    }
    if let Some(token) = seek {
        let _ = ctl.RemovePlaybackPositionChangeRequested(token);
    }
    let _ = ctl.RemoveButtonPressed(buttons);
    ctl.SetIsEnabled(false)
}
fn thumbnail(svc: &Service, t: &Track) -> Option<RandomAccessStreamReference> {
    if t.source == "local" {
        let data = local_media::cover(svc, &t.id)?;
        let stream = InMemoryRandomAccessStream::new().ok()?;
        let writer = DataWriter::CreateDataWriter(&stream).ok()?;
        writer.WriteBytes(&data).ok()?;
        writer.StoreAsync().ok()?.get().ok()?;
        writer.DetachStream().ok()?;
        stream.Seek(0).ok()?;
        return RandomAccessStreamReference::CreateFromStream(&stream).ok();
    }
    let u = url::Url::parse(&t.cover).ok()?;
    let host = u.domain()?;
    if u.scheme() != "https"
        || u.port().is_some()
        || !u.username().is_empty()
        || u.password().is_some()
        || !(crate::link::cover_host(host) || host == "y.qq.com" || host.ends_with(".y.qq.com"))
    {
        return None;
    }
    let uri = Uri::CreateUri(&t.cover.as_str().into()).ok()?;
    RandomAccessStreamReference::CreateFromUri(&uri).ok()
}
