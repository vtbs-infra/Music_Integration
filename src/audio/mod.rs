//! Native player for local and platform media. Only metadata and playback
//! commands cross the IPC boundary, never paths, credentials or stream URLs.
mod decoder;
mod device;
mod dsp;
mod engine;
mod loudness;
mod smtc;
pub mod stream;

use crate::{service::Service, Result};
use serde_json::Value;
use std::sync::{mpsc, Arc};
use tauri::Manager;
pub struct Command {
    action: String,
    args: Value,
}
pub struct Player(mpsc::Sender<Command>);
impl Player {
    pub fn cancel_timer(&self) {
        let _ = self.0.send(Command {
            action: "timer".into(),
            args: Value::Null,
        });
    }
}
pub fn launch(app: &tauri::App) {
    let svc = Arc::clone(&app.state::<Arc<Service>>());
    let (tx, rx) = mpsc::channel();
    app.manage(Player(tx));
    let handle = app.handle().clone();
    std::thread::spawn(move || engine::run(handle, svc, rx));
}

#[tauri::command]
pub async fn audio_command(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Player>,
    action: String,
    args: Value,
) -> Result<Value> {
    if window.label() != "main" {
        return Err("此窗口不能控制音频设备".into());
    }
    if action == "devices" {
        return tauri::async_runtime::spawn_blocking(device::devices)
            .await
            .map_err(|_| "无法枚举音频设备".into());
    }
    state
        .0
        .send(Command { action, args })
        .map_err(|_| "播放器已停止")?;
    Ok(Value::Null)
}
