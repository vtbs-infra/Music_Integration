#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#[allow(dead_code, unused_imports)]
#[path = "../vendor/rustmusic/kugou/mod.rs"]
mod kugou;
#[allow(dead_code, unused_imports)]
#[path = "../vendor/rustmusic/models.rs"]
mod models;
#[allow(dead_code, unused_imports)]
#[path = "../vendor/rustmusic/net.rs"]
mod net;
#[allow(dead_code, unused_imports)]
#[path = "../vendor/rustmusic/netease/mod.rs"]
mod netease;
#[allow(dead_code, unused_imports)]
#[path = "../vendor/rustmusic/qq/mod.rs"]
mod qq;
mod i18n {
    pub fn is_en() -> bool {
        false
    }
    pub fn pick<T>(zh: T, _en: T) -> T {
        zh
    }
}
mod audio;
mod db;
mod discovery;
mod link;
mod local_media;
mod provider;
mod proxy;
use provider::Session;
type Result<T> = std::result::Result<T, String>;
mod desktop;
#[cfg(test)]
mod login_test;
#[cfg(test)]
mod native_test;
mod service;
mod sync;
mod updater;
use serde_json::Value;
use std::sync::Arc;
use tauri::Manager;

fn require_main(label: &str) -> Result<()> {
    if label == "main" {
        Ok(())
    } else {
        Err("该操作仅允许主窗口调用".into())
    }
}
#[test]
fn only_main_can_access_library_and_updates() {
    assert!(require_main("main").is_ok());
    assert!(require_main("lyrics").is_err());
    assert!(require_main("other").is_err());
}
#[tauri::command]
async fn request(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<service::Service>>,
    source: String,
    action: String,
    args: Value,
) -> Result<Value> {
    require_main(window.label())?;
    if action == "stream" {
        return Err("音频流由原生播放器管理".into());
    }
    let api = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        api.execute(&source, &action, args)
            .map_err(service::public_error)
    })
    .await
    .map_err(|_| "后台任务未能完成，请重试".to_string())?
}
fn main() {
    let Some(_instance) = desktop::instance() else {
        return;
    };
    tauri::Builder::default()
        .manage(Arc::new(updater::Updater::default()))
        .register_asynchronous_uri_scheme_protocol("swlocal", local_media::cover_protocol)
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let c = rusqlite::Connection::open(dir.join("library.sqlite3"))?;
            app.manage(Arc::new(
                service::Service::new(c).map_err(std::io::Error::other)?,
            ));
            desktop::tray(app)?;
            audio::launch(app);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() != "main" {
                    return;
                }
                let state = window.state::<Arc<service::Service>>();
                if state.tray.load(std::sync::atomic::Ordering::Relaxed) && window.hide().is_ok() {
                    api.prevent_close();
                } else {
                    api.prevent_close();
                    desktop::request_exit(window.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            request,
            updater::update,
            audio::audio_command,
            desktop::overlay,
            desktop::finish_exit,
            local_media::choose_folder
        ])
        .run(tauri::generate_context!())
        .expect("音桥启动失败");
}
