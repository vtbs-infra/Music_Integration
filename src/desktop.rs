use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE},
    System::Threading::CreateMutexW,
    UI::WindowsAndMessaging::{
        FindWindowW, IsIconic, SetForegroundWindow, ShowWindowAsync, SW_RESTORE, SW_SHOW,
    },
};

pub struct Instance(HANDLE);
impl Drop for Instance {
    fn drop(&mut self) {
        // SAFETY: this is the single owned handle returned by CreateMutexW.
        unsafe {
            CloseHandle(self.0);
        }
    }
}

const APP_ID: &str = "io.soundweave.musiclab";
const TITLE: &str = "音桥  ·  Soundweave";

pub fn instance() -> Option<Instance> {
    let name = format!(r"Local\{APP_ID}.main");
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--finish-update")) {
        // The old instance keeps running until Windows has started the replacement.
        for _ in 0..150 {
            if let Some(guard) = try_instance(&name, "") {
                return Some(guard);
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    try_instance(&name, TITLE)
}

#[test]
fn app_data_and_single_instance_identity_match_the_windows_bundle() {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    assert_eq!(config["identifier"], APP_ID);
    assert_eq!(config["app"]["windows"][0]["title"], TITLE);
    assert!(include_str!("../WINDOWS.md").contains(&format!(r"\{APP_ID}\library.sqlite3")));
}
fn try_instance(name: &str, title: &str) -> Option<Instance> {
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let name = wide(name);
    // SAFETY: both buffers are NUL-terminated and live through the calls. No window ownership is acquired.
    unsafe {
        let handle = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
        if handle.is_null() {
            return None;
        }
        let holder = Instance(handle);
        if GetLastError() != ERROR_ALREADY_EXISTS {
            return Some(holder);
        }
        if title.is_empty() {
            return None;
        }
        let title = wide(title);
        let window = FindWindowW(std::ptr::null(), title.as_ptr());
        if !window.is_null() {
            let mode = if IsIconic(window) != 0 {
                SW_RESTORE
            } else {
                SW_SHOW
            };
            ShowWindowAsync(window, mode);
            SetForegroundWindow(window);
        }
        None
    }
}
#[test]
fn single_instance_guard_is_exclusive_and_released() {
    let name = format!(r"Local\soundweave-test-{}", rand::random::<u64>());
    let instance = try_instance(&name, &name).unwrap();
    assert!(try_instance(&name, &name).is_none());
    drop(instance);
    assert!(try_instance(&name, &name).is_some());
}

fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        if w.is_minimized().unwrap_or(false) {
            let _ = w.unminimize();
        }
        let _ = w.set_focus();
    }
}
use crate::{db, service::Service};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    time::Duration,
};

type Bounds = (i32, i32, u32, u32);
fn visible_on(window: Bounds, monitor: Bounds) -> bool {
    let overlap = |a: i32, width: u32, b: i32, other: u32| {
        (a as i64 + width as i64).min(b as i64 + other as i64) - i64::from(a.max(b))
    };
    overlap(window.0, window.2, monitor.0, monitor.2) >= 160
        && overlap(window.1, window.3, monitor.1, monitor.3) >= 60
}
enum Geometry {
    Changed(Bounds),
    Flush(Option<mpsc::Sender<()>>),
}
struct BoundsWriter(mpsc::Sender<Geometry>);
impl BoundsWriter {
    fn start(svc: Arc<Service>) -> Self {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut pending = None;
            loop {
                let signal = if pending.is_some() {
                    rx.recv_timeout(Duration::from_millis(300))
                } else {
                    rx.recv().map_err(|_| mpsc::RecvTimeoutError::Disconnected)
                };
                if let Ok(Geometry::Changed(bounds)) = signal {
                    pending = Some(bounds);
                    continue;
                }
                if let Some(bounds) = pending.take() {
                    db::set_setting(&svc.c.lock(), "lyricBounds", &json!(bounds).to_string());
                }
                match signal {
                    Ok(Geometry::Flush(Some(ack))) => {
                        let _ = ack.send(());
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    _ => (),
                }
            }
        });
        Self(tx)
    }
    fn flush(&self) {
        let (tx, rx) = mpsc::channel();
        if self.0.send(Geometry::Flush(Some(tx))).is_ok() {
            let _ = rx.recv_timeout(Duration::from_secs(2));
        }
    }
}

#[derive(Clone, Copy, Default, PartialEq, Debug)]
enum Mode {
    #[default]
    Hidden,
    Visible,
    Locked,
}
impl Mode {
    fn after(self, action: &str) -> Self {
        match (self, action) {
            (_, "hide") => Self::Hidden,
            (Self::Hidden, "show") | (Self::Locked, "unlock") => Self::Visible,
            (Self::Visible, "lock") => Self::Locked,
            _ => self,
        }
    }
}
struct OverlayState {
    creation: tauri::async_runtime::Mutex<()>,
    mode: parking_lot::Mutex<Mode>,
    unlock: MenuItem<tauri::Wry>,
    exiting: AtomicBool,
}

pub fn request_exit(app: &AppHandle) {
    if app
        .state::<OverlayState>()
        .exiting
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    let sent = app.emit_to("main", "app:quit", ()).is_ok();
    let handle = app.clone();
    // A crashed renderer must not prevent quitting. The normal path uses finish_exit.
    std::thread::spawn(move || {
        if sent {
            std::thread::sleep(Duration::from_secs(5))
        }
        exit(&handle);
    });
}
pub fn exit(app: &AppHandle) {
    if let Some(writer) = app.try_state::<BoundsWriter>() {
        writer.flush()
    }
    app.exit(0)
}
#[tauri::command]
pub async fn finish_exit(window: WebviewWindow) -> crate::Result<()> {
    crate::require_main(window.label())?;
    let app = window.app_handle();
    if app.state::<OverlayState>().exiting.load(Ordering::Acquire) {
        exit(app)
    }
    Ok(())
}

fn make_overlay(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, "lyrics", WebviewUrl::App("lyrics.html".into()))
        .title("音桥 · 桌面歌词")
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .shadow(false)
        .skip_taskbar(true)
        .resizable(true)
        .visible(false)
        .focused(false)
        .inner_size(840., 162.)
        .min_inner_size(440., 120.);
    #[cfg(test)]
    let builder =
        builder.data_directory(app.config().app.windows[0].data_directory.clone().unwrap());
    let win = builder.build()?;
    let svc = app.state::<Arc<Service>>();
    let saved = db::get_setting(&svc.c.lock(), "lyricBounds")
        .and_then(|v| serde_json::from_str::<(i32, i32, u32, u32)>(&v).ok());
    let mut positioned = false;
    if let Some((x, y, w, h)) = saved {
        if win.available_monitors()?.iter().any(|m| {
            let p = m.position();
            let s = m.size();
            visible_on((x, y, w, h), (p.x, p.y, s.width, s.height))
        }) {
            win.set_size(tauri::PhysicalSize::new(w, h))?;
            win.set_position(tauri::PhysicalPosition::new(x, y))?;
            positioned = true;
        }
    }
    if !positioned {
        if let Some(m) = win.primary_monitor()? {
            let p = m.position();
            let s = m.size();
            let size = win.outer_size()?;
            win.set_position(tauri::PhysicalPosition::new(
                p.x + (s.width as i32 - size.width as i32) / 2,
                p.y + (s.height as i32 - size.height as i32 - 100).max(0),
            ))?;
        }
    }
    let handle = app.clone();
    let pos = win.outer_position()?;
    let size = win.outer_size()?;
    let last = parking_lot::Mutex::new((pos.x, pos.y, size.width, size.height));
    win.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = overlay_action(&handle, "hide", Value::Null);
        }
        let mut bounds = last.lock();
        match event {
            tauri::WindowEvent::Moved(p) if p.x > -32000 && p.y > -32000 => {
                bounds.0 = p.x;
                bounds.1 = p.y;
            }
            tauri::WindowEvent::Resized(s) if s.width > 0 && s.height > 0 => {
                bounds.2 = s.width;
                bounds.3 = s.height;
            }
            _ => return,
        }
        let _ = handle
            .state::<BoundsWriter>()
            .0
            .send(Geometry::Changed(*bounds));
    });
    Ok(win)
}
fn overlay_action(app: &AppHandle, action: &str, data: Value) -> tauri::Result<()> {
    let win = match app.get_webview_window("lyrics") {
        Some(w) => w,
        None => return Ok(()),
    };
    match action {
        "drag" => win.start_dragging()?,
        "state" => app.emit_to("lyrics", "lyrics:line", data)?,
        "play" | "next" | "prev" => {
            app.emit_to("main", "audio:control", json!({"action":action}))?
        }
        "lock" | "unlock" | "show" | "hide" | "ready" => {
            let state = app.state::<OverlayState>();
            let before = *state.mode.lock();
            let mode = before.after(action);
            let locked = mode == Mode::Locked;
            if mode != before {
                if locked != (before == Mode::Locked) {
                    win.set_ignore_cursor_events(locked)?;
                }
                if mode == Mode::Hidden {
                    win.hide()?;
                    let _ = app.state::<BoundsWriter>().0.send(Geometry::Flush(None));
                }
                #[cfg(not(test))]
                if action == "show" {
                    win.show()?;
                }
                *state.mode.lock() = mode;
                let _ = state.unlock.set_enabled(locked);
            }
            // A late ready notification only replays the current state.
            app.emit_to("lyrics", "lyrics:lock", locked)?;
            app.emit_to(
                "main",
                "lyrics:status",
                json!({"show":mode!=Mode::Hidden,"locked":locked,"ready":action=="ready"}),
            )?;
        }
        _ => (),
    }
    Ok(())
}

#[tauri::command]
pub async fn overlay(window: WebviewWindow, action: String, data: Value) -> crate::Result<()> {
    if !matches!(window.label(), "main" | "lyrics") {
        return Err("未知窗口".into());
    }
    let app = window.app_handle().clone();
    if action == "show" {
        // Only constructors share this lock. Window events and ready never need it.
        let state = app.state::<OverlayState>();
        let _creation = state.creation.lock().await;
        if app.get_webview_window("lyrics").is_none() {
            make_overlay(&app).map_err(|_| "无法创建桌面歌词窗口")?;
        }
    }
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if overlay_action(&handle, &action, data).is_err() {
            let _ = handle.emit_to("main", "audio:notice", "桌面歌词操作失败，请重试");
        }
    })
    .map_err(|_| "桌面歌词操作失败，请重试".into())
}

struct TimerMenu(MenuItem<tauri::Wry>);
pub fn timer(app: &AppHandle, minutes: u64, end: bool) {
    if let Some(item) = app.try_state::<TimerMenu>() {
        let title = if end {
            "播完当前歌曲后停止 · 取消".to_string()
        } else if minutes > 0 {
            format!("定时剩余 {minutes} 分钟 · 取消")
        } else {
            "未设置睡眠定时".to_string()
        };
        let _ = item.0.set_text(title);
        let _ = item.0.set_enabled(end || minutes > 0);
    }
}
pub fn tray(app: &App) -> tauri::Result<()> {
    let menu = Menu::new(app)?;
    for (id, title) in [
        ("open", "显示音桥"),
        ("prev", "上一首"),
        ("play", "播放 / 暂停"),
        ("next", "下一首"),
        ("quit", "退出音桥"),
    ] {
        menu.append(&MenuItem::with_id(app, id, title, true, None::<&str>)?)?;
    }
    let unlock = MenuItem::with_id(app, "unlock", "解锁桌面歌词", false, None::<&str>)?;
    menu.insert(&unlock, 4)?;
    app.manage(OverlayState {
        creation: Default::default(),
        mode: Default::default(),
        unlock,
        exiting: AtomicBool::new(false),
    });
    app.manage(BoundsWriter::start(Arc::clone(
        &app.state::<Arc<Service>>(),
    )));
    let timer = MenuItem::with_id(app, "timer", "未设置睡眠定时", false, None::<&str>)?;
    menu.insert(&timer, 4)?;
    app.manage(TimerMenu(timer));
    let mut builder = TrayIconBuilder::new()
        .tooltip("音桥 · Soundweave")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app),
            "unlock" => {
                let _ = overlay_action(app, "unlock", serde_json::Value::Null);
            }
            "quit" => request_exit(app),
            "timer" => app.state::<crate::audio::Player>().cancel_timer(),
            id @ ("play" | "next" | "prev") => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.eval(format!("document.getElementById('{id}').click()"));
                }
            }
            _ => (),
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = e
            {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}
#[test]
fn hidden_and_locked_states_survive_late_ready_events() {
    assert_eq!(Mode::Hidden.after("unlock"), Mode::Hidden);
    assert_eq!(
        Mode::Hidden.after("show").after("hide").after("ready"),
        Mode::Hidden
    );
    let locked = Mode::Visible.after("lock").after("ready");
    assert_eq!(locked, Mode::Locked);
    assert_eq!(locked.after("unlock"), Mode::Visible);
    assert_eq!(locked.after("hide").after("lock"), Mode::Hidden);
    assert!(visible_on((-20, 500, 840, 162), (0, 0, 1920, 1080)));
    assert!(!visible_on((-810, 500, 840, 162), (0, 0, 1920, 1080)));
    assert!(visible_on((-900, 500, 840, 162), (-1920, 0, 1920, 1080)));
}
#[test]
fn drag_writes_the_last_bounds_once() {
    let svc = Arc::new(Service::new(rusqlite::Connection::open_in_memory().unwrap()).unwrap());
    let writer = BoundsWriter::start(svc.clone());
    let before = svc.c.lock().total_changes();
    for x in 0..120 {
        writer.0.send(Geometry::Changed((x, 66, 840, 162))).unwrap()
    }
    writer.flush();
    let db = svc.c.lock();
    assert_eq!(db.total_changes(), before + 1);
    assert_eq!(
        db::get_setting(&db, "lyricBounds").unwrap(),
        "[119,66,840,162]"
    );
}
