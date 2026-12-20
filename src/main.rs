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
mod db;
mod provider;
use provider::Session;
type Result<T> = std::result::Result<T, String>;
#[cfg(test)]
mod native_test;
#[cfg(test)]
mod login_test;
mod service;
mod sync;
use serde_json::Value;
use std::sync::Arc;
use tauri::Manager;

#[tauri::command]
async fn request(
    state: tauri::State<'_, Arc<service::Service>>,
    source: String,
    action: String,
    args: Value,
) -> Result<Value> {
    let api = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        api.execute(&source, &action, args)
            .map_err(service::public_error)
    })
    .await
    .map_err(|_| "后台任务未能完成，请重试".to_string())?
}
fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let c = rusqlite::Connection::open(dir.join("library.sqlite3"))?;
            app.manage(Arc::new(
                service::Service::new(c).map_err(std::io::Error::other)?,
            ));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![request])
        .run(tauri::generate_context!())
        .expect("音桥启动失败");
}
