//! Soundweave: use the Windows user's enabled manual HTTPS proxy when building pools.
use std::time::Duration;
use parking_lot::RwLock;

/// 通用桌面浏览器 User-Agent（供下载/封面/通用直连请求共用，避免跨平台模块互借常量）
pub const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

static SHARED_AGENT: RwLock<Option<ureq::Agent>> = RwLock::new(None);
fn windows_proxy() -> Option<ureq::Proxy> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings").ok()?;
    if key.get_value::<u32,_>("ProxyEnable").ok()? == 0 { return None; }
    let value: String = key.get_value("ProxyServer").ok()?;
    let endpoint = if value.contains('=') {
        value.split(';').filter_map(|v| v.split_once('='))
            .find(|(name,_)| name.trim().eq_ignore_ascii_case("https"))?.1
    } else { &value };
    ureq::Proxy::new(endpoint.trim()).ok()
}

pub fn agent_builder() -> ureq::AgentBuilder {
    let builder = ureq::AgentBuilder::new().try_proxy_from_env(true);
    match windows_proxy() {
        Some(proxy) => builder.proxy(proxy),
        None => builder,
    }
}

fn build_shared_agent() -> ureq::Agent {
    agent_builder()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(20))
        .build()
}

/// 进程级共享 HTTP 连接池（复用 TCP/TLS Keep-Alive，传输异常时自动重建）
pub fn shared_agent() -> ureq::Agent {
    if let Some(a) = SHARED_AGENT.read().as_ref() {
        return a.clone();
    }
    let mut w = SHARED_AGENT.write();
    w.get_or_insert_with(build_shared_agent).clone()
}

/// 丢弃旧连接池（网络/代理切换后下次请求重建）
pub fn rebuild_shared_agent() {
    *SHARED_AGENT.write() = None;
}

/// 是否传输级（网络层）错误——非 HTTP 状态码错误，重试或切路由有意义
pub fn is_transport_err(e: &ureq::Error) -> bool {
    matches!(e, ureq::Error::Transport(_))
}

/// 传输错误的用户可读文案（替代裸 ureq 英文文本）
pub fn transport_text() -> &'static str {
    crate::i18n::pick(
        "网络连接失败（请检查网络或代理设置后重试）",
        "Network connection failed (check network or proxy settings and retry)",
    )
}

/// 剥离错误信息里的所有 URL query 敏感参数（防止 Subsonic t/s/u、酷狗 token 泄露到日志/界面）
pub fn sanitize_err(e: &ureq::Error) -> String {
    let raw = e.to_string();
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw.as_str();
    while let Some(q) = rest.find('?') {
        out.push_str(&rest[..q]);
        out.push_str("?<redacted>");
        let after = &rest[q + 1..];
        if let Some(end) = after.find(|c: char| c.is_whitespace() || c == ':' || c == ')' || c == '"' || c == '\'') {
            rest = &after[end..];
        } else {
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

/// 带一次传输级重试：`f` 每次调用须新建请求（不复用可疑连接）。
/// 首次传输错误 → 重建连接池并等 600ms 重试一次；仍失败返回友好文案。
pub fn with_retry<T>(mut f: impl FnMut() -> Result<T, ureq::Error>) -> Result<T, String> {
    match f() {
        Ok(v) => Ok(v),
        Err(e) if is_transport_err(&e) => {
            rebuild_shared_agent();
            std::thread::sleep(Duration::from_millis(600));
            f().map_err(|e2| {
                if is_transport_err(&e2) {
                    transport_text().to_string()
                } else {
                    sanitize_err(&e2)
                }
            })
        }
        Err(e) => Err(sanitize_err(&e)),
    }
}

/// 带一次传输级重试（保留原始 ureq::Error——HTTP 状态码错误携带的
/// 响应体需要被调用方读取时使用，如酷狗网关把错误 body 交给上层解析）
pub fn with_retry_raw<T>(mut f: impl FnMut() -> Result<T, ureq::Error>) -> Result<T, ureq::Error> {
    match f() {
        Ok(v) => Ok(v),
        Err(e) if is_transport_err(&e) => {
            rebuild_shared_agent();
            std::thread::sleep(Duration::from_millis(600));
            f()
        }
        Err(e) => Err(e),
    }
}

