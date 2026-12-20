//! Signed, opt-in updates for the standalone Windows binary.
use crate::{proxy, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use parking_lot::Mutex;
use ring::{digest, signature};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::Read,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

mod replace;
#[cfg(test)]
mod tests;
const VERSION: &str = env!("CARGO_PKG_VERSION");
const PUBLIC_KEY: &str = include_str!("../update.pub");
const ROOT: &str = "https://github.com/vtbs-infra/Music_Integration/releases";
const MANIFEST: &str = "Soundweave-Windows-x64.json";
const MAX_MANIFEST: usize = 65536;
const MAX_BINARY: usize = 100 * 1024 * 1024;
const INVALID: &str = "更新清单格式或签名无效，已停止更新";
const BAD_FILE: &str = "安装文件校验失败，当前版本未更改";
const NETWORK: &str = "无法连接 GitHub，请检查网络或代理设置后重试";
const CANCELLED: &str = "已取消下载";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    payload: String,
    signature: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Release {
    app: String,
    target: String,
    version: String,
    bytes: usize,
    sha256: String,
    notes: String,
}

fn signed_release(raw: &[u8], key: &str, installed: &str) -> Result<Option<Release>> {
    if raw.len() > MAX_MANIFEST {
        return Err(INVALID.into());
    }
    let envelope: Envelope = serde_json::from_slice(raw).map_err(|_| INVALID)?;
    let decode = |s: &str| STANDARD.decode(s).map_err(|_| INVALID);
    let data = decode(&envelope.payload)?;
    signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, decode(key.trim())?)
        .verify(&data, &decode(&envelope.signature)?)
        .map_err(|_| INVALID)?;
    let release: Release = serde_json::from_slice(&data).map_err(|_| INVALID)?;
    let version = Version::parse(&release.version).map_err(|_| INVALID)?;
    if release.app != "io.soundweave.musiclab"
        || release.target != "windows-x86_64"
        || !version.pre.is_empty()
        || !version.build.is_empty()
        || !(1..=MAX_BINARY).contains(&release.bytes)
        || release.sha256.len() != 64
        || !release.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        || release.notes.len() > 4096
    {
        return Err(INVALID.into());
    }
    let current = Version::parse(installed).map_err(|_| "本机版本号无效")?;
    Ok((version.cmp_precedence(&current).is_gt()).then_some(release))
}

#[derive(Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Route {
    #[default]
    Music,
    Direct,
    System,
}
impl Route {
    fn system(self) -> Option<bool> {
        match self {
            Self::Music => None,
            Self::Direct => Some(false),
            Self::System => Some(true),
        }
    }
}
fn client(route: Route) -> proxy::Client {
    proxy::Client::for_policy(
        || {
            ureq::AgentBuilder::new()
                .https_only(true)
                .redirects(5)
                .timeout_connect(Duration::from_secs(9))
                .timeout_read(Duration::from_secs(20))
        },
        route.system(),
    )
}

fn fetch(path: &str, timeout: u64, route: Route) -> Result<Option<ureq::Response>> {
    // The webview never supplies a URL, filesystem path, or arguments for the new process.
    let response = client(route)
        .get(&format!("{ROOT}/{path}"))
        .set(
            "User-Agent",
            concat!("Soundweave/", env!("CARGO_PKG_VERSION")),
        )
        .set("Accept-Encoding", "identity")
        .timeout(Duration::from_secs(timeout))
        .call();
    match response {
        Err(ureq::Error::Status(404, _)) => Ok(None),
        Ok(r) if r.status() == 200 => Ok(Some(r)),
        _ => Err(NETWORK.into()),
    }
}

enum Check {
    Unpublished,
    Current,
    Available(Release),
}

fn check(route: Route) -> Result<Check> {
    let Some(r) = fetch(&format!("latest/download/{MANIFEST}"), 20, route)? else {
        return Ok(Check::Unpublished);
    };
    let mut data = Vec::new();
    r.into_reader()
        .take(MAX_MANIFEST as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| NETWORK)?;
    Ok(signed_release(&data, PUBLIC_KEY, VERSION)?.map_or(Check::Current, Check::Available))
}

impl Release {
    fn verify(&self, bytes: &[u8]) -> Result<()> {
        let hash = digest::digest(&digest::SHA256, bytes);
        if bytes.len() != self.bytes || !hex::encode(hash).eq_ignore_ascii_case(&self.sha256) {
            return Err(BAD_FILE.into());
        }
        let offset = bytes
            .get(60..64)
            .and_then(|b| b.try_into().ok())
            .map(u32::from_le_bytes)
            .ok_or(BAD_FILE)? as usize;
        if !bytes.starts_with(b"MZ")
            || bytes.get(offset..offset.saturating_add(6)) != Some(b"PE\0\0\x64\x86")
        {
            return Err("安装文件不是 Windows x64 程序".into());
        }
        Ok(())
    }

    fn read(
        &self,
        mut reader: impl Read,
        cancel: &AtomicBool,
        progress: impl Fn(u32),
    ) -> Result<Vec<u8>> {
        let mut binary = Vec::with_capacity(self.bytes);
        let mut buf = [0u8; 65536];
        let mut previous = 0;
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err(CANCELLED.into());
            }
            let n = reader.read(&mut buf).map_err(|_| "更新下载中断，请重试")?;
            if n == 0 {
                break;
            }
            if binary.len() + n > self.bytes {
                return Err(BAD_FILE.into());
            }
            binary.extend_from_slice(&buf[..n]);
            let percent = (binary.len() * 100 / self.bytes).min(99) as u32;
            if percent > previous {
                progress(percent);
                previous = percent;
            }
        }
        if cancel.load(Ordering::Acquire) {
            return Err(CANCELLED.into());
        }
        self.verify(&binary)?;
        progress(100);
        Ok(binary)
    }
}

struct Pending {
    release: Release,
    binary: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct Updater {
    pending: Mutex<Option<Pending>>,
    cancel: AtomicBool,
}

impl Updater {
    fn run(
        &self,
        action: &str,
        version: Option<&str>,
        route: Route,
        progress: impl Fn(u32),
    ) -> Result<Value> {
        let mut guard = self.pending.try_lock().ok_or("更新任务正在进行中")?;
        if action == "check" {
            *guard = None;
            let result = match check(route)? {
                Check::Unpublished => json!({"status":"unpublished"}),
                Check::Current => json!({"status":"current"}),
                Check::Available(release) => {
                    let info = json!({"status":"available", "version":release.version,
                        "notes":release.notes, "bytes":release.bytes});
                    *guard = Some(Pending {
                        release,
                        binary: None,
                    });
                    info
                }
            };
            return Ok(result);
        }
        let pending = guard
            .as_mut()
            .filter(|p| Some(p.release.version.as_str()) == version)
            .ok_or("请重新检查更新")?;
        let release = &pending.release;
        match action {
            "download" => {
                self.cancel.store(false, Ordering::Release);
                let path = format!("download/v{}/Soundweave.exe", release.version);
                let response =
                    fetch(&path, 240, route)?.ok_or("该版本的安装文件尚未发布，请稍后再试")?;
                pending.binary =
                    Some(release.read(response.into_reader(), &self.cancel, progress)?);
            }
            "install" => {
                let binary = pending.binary.as_deref().ok_or("请先完成更新下载")?;
                release.verify(binary)?;
                replace::install(binary, release)?;
            }
            _ => return Err("未知更新操作".into()),
        }
        Ok(Value::Null)
    }
}

#[tauri::command]
pub async fn update(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    route: Option<Route>,
    state: tauri::State<'_, Arc<Updater>>,
    action: String,
    version: Option<String>,
    progress: tauri::ipc::Channel<u32>,
) -> Result<Value> {
    crate::require_main(window.label())?;
    match action.as_str() {
        "info" => return Ok(json!(VERSION)),
        "cancel" => {
            state.cancel.store(true, Ordering::Release);
            return Ok(Value::Null);
        }
        _ => {}
    }
    if !cfg!(target_arch = "x86_64") {
        return Err("当前更新包仅支持 Windows x64".into());
    }
    let updater = Arc::clone(&state);
    let install = action == "install";
    let result = tauri::async_runtime::spawn_blocking(move || {
        updater.run(
            &action,
            version.as_deref(),
            route.unwrap_or_default(),
            |pct| {
                let _ = progress.send(pct);
            },
        )
    })
    .await
    .map_err(|_| "更新任务异常中断")??;
    if install {
        crate::desktop::exit(&app);
    }
    Ok(result)
}
