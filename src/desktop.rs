use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Manager,
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE},
    System::Threading::CreateMutexW,
    UI::WindowsAndMessaging::{FindWindowW, SetForegroundWindow, ShowWindowAsync, SW_RESTORE},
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

pub fn instance() -> Option<Instance> {
    try_instance(r"Local\io.soundweave.musiclab.main", "音桥  ·  Soundweave")
}
fn try_instance(name: &str, title: &str) -> Option<Instance> {
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let name = wide(name);
    let title = wide(title);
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
        let window = FindWindowW(std::ptr::null(), title.as_ptr());
        if !window.is_null() {
            ShowWindowAsync(window, SW_RESTORE);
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
        let _ = w.unminimize();
        let _ = w.set_focus();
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
    let mut builder = TrayIconBuilder::new()
        .tooltip("音桥 · Soundweave")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app),
            "quit" => app.exit(0),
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
