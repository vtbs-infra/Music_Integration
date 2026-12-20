// Soundweave changes: LRC lyrics only, primary artist IDs, configurable proxy pools.
//! QQ 音乐接口客户端（搜索 / 取播放链接 / 歌词 / 扫码登录）
//!
//! 仅以用户自身账号访问：免费曲目匿名可播，VIP 曲目需用户登录且按其
//! 会员权益获取播放链接，不包含任何绕过付费 / 版权限制的功能。

use base64::Engine;
use serde::{Deserialize, Serialize};
use sha1::{Digest as Sha1Digest, Sha1};
use std::io::Read;
use std::time::Duration;

fn b64_encode(data: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(data)
}

pub const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const TIMEOUT: Duration = Duration::from_secs(12);
/// 客户端 guid：首次生成后写入 settings 表持久化（10 位数字，与官方客户端
/// 格式一致）。此前每进程重启随机一次——服务端风控视角下会话设备频繁变化，
/// 是 musickey 几天就失效的诱因之一（issue#8-5）；改为跨重启稳定复用。
fn guid() -> &'static str {
    use std::sync::OnceLock;
    static GUID: OnceLock<String> = OnceLock::new();
    GUID.get_or_init(|| GUID_STATIC.lock().unwrap().clone())
}

static GUID_STATIC: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// 应用启动时（db 就绪后）调用：读取持久化 guid，没有则生成并落库
pub fn init_guid(conn: &rusqlite::Connection) {
    let mut g = GUID_STATIC.lock().unwrap();
    if !g.is_empty() {
        return;
    }
    *g = crate::db::get_setting(conn, "qq_guid").unwrap_or_else(|| {
        use rand::Rng;
        let mut rng = rand::thread_rng();
        let mut s = String::with_capacity(10);
        s.push(char::from(b'1' + rng.gen_range(0..9) as u8));
        for _ in 0..9 {
            s.push(char::from(b'0' + rng.gen_range(0..10) as u8));
        }
        let s2 = s;
        crate::db::set_setting(conn, "qq_guid", &s2);
        s2
    });
}

// Keep the no-redirect client isolated while sharing Soundweave's proxy policy.
static HTTP_AGENT: crate::proxy::Pool = crate::proxy::Pool::new(ureq::AgentBuilder::new);
static NO_REDIRECT_AGENT: crate::proxy::Pool =
    crate::proxy::Pool::new(|| ureq::AgentBuilder::new().redirects(0));

pub fn http_agent() -> std::sync::Arc<crate::proxy::Client> {
    HTTP_AGENT.client()
}

fn no_redirect_agent() -> std::sync::Arc<crate::proxy::Client> {
    NO_REDIRECT_AGENT.client()
}

pub(crate) fn rebuild_agents() {
    HTTP_AGENT.reset();
    NO_REDIRECT_AGENT.reset();
}

/// QQ 请求的传输级错误恢复：重建 agent → 等 600ms → 重试一次（issue#8-2）
fn send_with_recover<T>(mut f: impl FnMut() -> Result<T, ureq::Error>) -> Result<T, String> {
    match f() {
        Ok(v) => Ok(v),
        Err(e) if crate::net::is_transport_err(&e) => {
            rebuild_agents();
            std::thread::sleep(std::time::Duration::from_millis(600));
            f().map_err(|e2| {
                if crate::net::is_transport_err(&e2) {
                    crate::net::transport_text().to_string()
                } else {
                    e2.to_string()
                }
            })
        }
        Err(e) => Err(e.to_string()),
    }
}

// ---------- 通用 ----------

fn form_encode(s: &str) -> String {
    use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
    utf8_percent_encode(s, NON_ALPHANUMERIC).to_string()
}

/// QQ 的 hash33：h = (h<<5) + h + c，最终取 31 位
fn hash33(s: &str, h0: u64) -> u64 {
    let mut h = h0;
    for c in s.chars() {
        h = ((h << 5) + h + (c as u64)) & 0x7fffffff;
    }
    h & 0x7fffffff
}

/// musicu.fcg 的 zzc 签名（SHA1 + 固定下标挑选 + 异或 + base64）
fn zzc_sign(text: &str) -> Result<String, String> {
    const P1: [usize; 8] = [23, 14, 6, 36, 16, 40, 7, 19];
    const P2: [usize; 8] = [16, 1, 32, 12, 19, 27, 8, 5];
    const SV: [u8; 20] = [
        89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121,
        179,
    ];
    let mut hasher = Sha1::new();
    hasher.update(text.as_bytes());
    let digest = hasher.finalize();
    let hash = hex::encode_upper(digest);
    let chars: Vec<char> = hash.chars().collect();
    let pick = |idx: &[usize; 8]| -> String {
        // 与 JS 一致：越界下标在 join 时表现为空串
        idx.iter()
            .filter_map(|i| chars.get(*i).copied())
            .collect::<String>()
    };
    let part1 = pick(&P1);
    let part2 = pick(&P2);
    let mut part3 = Vec::with_capacity(20);
    for (i, v) in SV.iter().enumerate() {
        let b = u8::from_str_radix(&hash[i * 2..i * 2 + 2], 16).map_err(|e| e.to_string())?;
        part3.push(v ^ b);
    }
    let b64: String = base64::engine::general_purpose::STANDARD
        .encode(part3)
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | '+' | '='))
        .collect();
    Ok(format!("zzc{part1}{b64}{part2}").to_lowercase())
}

/// 签名版 musicu 请求（musics.fcg）
pub fn musicu_signed(
    payload: &serde_json::Value,
    cookie: Option<&str>,
) -> Result<serde_json::Value, String> {
    let body = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let sign = zzc_sign(&body)?;
    let url = format!(
        "https://u.y.qq.com/cgi-bin/musics.fcg?_={}&sign={}",
        chrono_now_ms(),
        sign
    );
    let resp = send_with_recover(|| {
        let mut req = http_agent()
            .post(&url)
            .set("Content-Type", "application/json")
            .set("Referer", "https://y.qq.com/")
            .set("User-Agent", UA)
            .timeout(TIMEOUT);
        if let Some(c) = cookie {
            req = req.set("Cookie", c);
        }
        req.send_string(&body)
    })
    .map_err(|e| {
        crate::i18n::pick(
            format!("QQ 音乐接口请求失败: {e}"),
            format!("QQ Music API request failed: {e}"),
        )
    })?;
    let text = resp.into_string().map_err(|e| {
        crate::i18n::pick(
            format!("QQ 音乐响应读取失败: {e}"),
            format!("Failed to read QQ Music response: {e}"),
        )
    })?;
    serde_json::from_str(&text).map_err(|e| {
        let snippet: String = text.chars().take(150).collect();
        crate::i18n::pick(
            format!("QQ 音乐响应解析失败: {e} | body: {snippet}"),
            format!("Failed to parse QQ Music response: {e} | body: {snippet}"),
        )
    })
}

fn chrono_now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

pub fn now_secs() -> i64 {
    (chrono_now_ms() / 1000) as i64
}

/// QQ 音乐 CGI 登录态过期错误码集合（UrlGetVkey=104009，通用鉴权网关=1000/104400/104401）
pub fn is_expired_code(code: i64) -> bool {
    matches!(code, 1000 | 104009 | 104400 | 104401)
}

pub fn session_expired_err() -> String {
    crate::i18n::pick(
        "QQ 音乐登录已过期，请重新登录",
        "QQ Music session expired, please sign in again",
    )
    .into()
}

pub fn is_session_expired_err(err: &str) -> bool {
    err.contains("QQ 音乐登录已过期") || err.contains("QQ Music session expired")
}

fn plain_get(url: &str, referer: &str) -> Result<String, String> {
    send_with_recover(|| {
        http_agent()
            .get(url)
            .set("Referer", referer)
            .set("User-Agent", UA)
            .timeout(TIMEOUT)
            .call()
    })
    .map_err(|e| {
        crate::i18n::pick(
            format!("QQ 音乐接口请求失败: {e}"),
            format!("QQ Music API request failed: {e}"),
        )
    })?
    .into_string()
    .map_err(|e| {
        crate::i18n::pick(
            format!("QQ 音乐响应读取失败: {e}"),
            format!("Failed to read QQ Music response: {e}"),
        )
    })
}

// ---------- 数据模型 ----------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QqSong {
    /// songmid（字符串 ID）
    pub id: String,
    /// 数字歌曲 ID（歌曲详情接口 GetSongInfo 用；Hi-Res 文件名解析需要）
    #[serde(default)]
    pub song_id: u64,
    pub name: String,
    pub singer: String,
    pub singer_mid: String,
    pub album: String,
    pub album_mid: String,
    /// 媒体文件 mid（构造 vkey filename 用）
    pub media_mid: String,
    pub duration_ms: u64,
    pub vip: bool,
}

// Soundweave uses the first credited artist, matching the first displayed name.
fn singer_mid(row: &serde_json::Value) -> String {
    ["/singer/0/mid", "/singer/0/singermid", "/singermid", "/singerMid"]
        .iter()
        .filter_map(|path| row.pointer(path)?.as_str())
        .find(|s| !s.is_empty() && *s != "0")
        .unwrap_or_default()
        .to_owned()
}

mod browse;
pub fn track_detail(mid:&str)->Result<QqSong,String>{
    let numeric=mid.parse::<u64>().ok();
    let data=musicu_signed(&serde_json::json!({
        "comm":{"ct":24,"cv":0,"format":"json","uin":0},
        "req_1":{"module":"music.trackInfo.UniformRuleCtrl","method":"CgiGetTrackInfo",
        "param":{"types":[1],"ids":[numeric.unwrap_or_default()],"mids":[if numeric.is_some(){""}else{mid}]}}
    }),None)?;
    playlists::song_from_diss_json(&data["req_1"]["data"]["tracks"][0]).ok_or("未找到 QQ 音乐歌曲".into())
}
mod login;
mod playlists;
mod lyric;
pub use lyric::lyric;
mod search;
mod url;
pub use browse::*;
pub use login::*;
pub use playlists::*;
pub use search::*;
pub use url::*;

