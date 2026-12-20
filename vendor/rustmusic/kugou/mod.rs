// Soundweave changes: omitted upstream tests, line lyrics only, primary artist IDs.
//! 酷狗音乐接口客户端（搜索 / 播放链接 / KRC 逐字歌词 / 排行榜 / 歌单广场 / 扫码登录）
//!
//! 匿名访问其公共接口：免费曲目直接返回可播直链；付费/VIP 曲目需用户
//! 扫码登录自己的账号后按会员权益获取播放链接，不包含任何绕过付费 /
//! 版权限制的功能。
//!
//! 接口协议参考开源实现 MakcRe/KuGouMusicApi（MIT）：
//! - 网关请求（gateway.kugou.com + x-router）：Android 客户端参数 +
//!   MD5 签名（参数排序 k=v 拼接 + 盐）；
//! - 老明文接口（搜索/榜单/歌词/播放信息）：免签名直连；
//! - 登录（login-user.kugou.com）：Web 端盐值签名。
//!
//! 设备标识（guid/mid/dfid）为进程内随机生成，仅用于标识本次安装，
//! 不涉及任何用户隐私数据。

use base64::Engine as _;
use flate2::read::ZlibDecoder;
use md5::{Digest as Md5Digest, Md5};
use num_bigint::BigUint;
use rand::Rng;
use serde::Serialize;
use std::io::Read;
use std::time::Duration;

pub const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
/// 网关接口要求的安卓客户端 UA
const ANDROID_UA: &str = "Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi";
const TIMEOUT: Duration = Duration::from_secs(12);
const SALT_ANDROID: &str = "OIlwieks28dk2k092lksi2UIkp";
const SALT_WEB: &str = "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt";
/// /v5/url 的 key 盐（tracker 取链接签名）
const SALT_URL_KEY: &str = "57ae12eb6890223e355ccfcb74edf70d";
const APPID: &str = "1005";
const CLIENTVER: &str = "20489";

fn md5_hex(s: &str) -> String {
    let mut h = Md5::new();
    h.update(s.as_bytes());
    hex::encode(h.finalize())
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}


mod browse;
mod device;
mod lyric;
pub use lyric::lyric;
mod search;
mod url;
mod user;
pub use browse::{
    album_tracks, playlist_tracks, random_playlist, singer_tracks, special_tracks, toplist_tracks,
    toplists, KgCollectionDetail,
};
pub use device::{current_dfid, current_mid, registered_pair, register_dev, set_account, set_device};
pub use search::{enrich_hashes, search, search_suggest, search_typed, KgTypedSearchResult};
pub use url::{last_hires_error, song_url};
pub use user::{KgUserPlaylist, qr_check, qr_create, user_playlists};
use device::*;
// ---------- HTTP 基础 ----------

fn form_encode(s: &str) -> String {
    // RFC3986 unreserved（字母数字与 - _ . ~）不编码，与官方客户端一致；
    // 之前的 NON_ALPHANUMERIC 会把 _ 编码成 %5F，酷狗网关按原始 query
    // 验签，直接报参数错误（err appid/clientver/mid/dfid）
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// 读取响应体文本
fn read_body(resp: ureq::Response) -> Result<String, String> {
    let mut buf = String::new();
    resp.into_reader().read_to_string(&mut buf).map_err(|e| {
        crate::i18n::pick(
            format!("酷狗响应读取失败: {e}"),
            format!("Failed to read KuGou response: {e}"),
        )
    })?;
    Ok(buf)
}

fn parse_json(text: &str, what: &str) -> Result<serde_json::Value, String> {
    serde_json::from_str(text).map_err(|e| {
        crate::i18n::pick(
            format!(
                "{what}解析失败: {e} | body: {}",
                text.chars().take(150).collect::<String>()
            ),
            format!(
                "{what} parse failed: {e} | body: {}",
                text.chars().take(150).collect::<String>()
            ),
        )
    })
}

/// GET 并返回响应体文本（非 2xx 时也读取响应体，便于错误分类）
fn get_text(url: &str, referer: &str, ua: &str) -> Result<String, String> {
    // 传输级错误自动重试一次（issue#8-2：网络/代理切换自愈）
    match crate::net::with_retry_raw(|| {
        crate::net::shared_agent()
            .get(url)
            .set("User-Agent", ua)
            .set("Referer", referer)
            .timeout(TIMEOUT)
            .call()
    }) {
        Ok(resp) => read_body(resp),
        Err(ureq::Error::Status(_, resp)) => read_body(resp),
        Err(e) => {
            let msg = crate::net::sanitize_err(&e);
            Err(crate::i18n::pick(
                format!("请求酷狗接口失败: {msg}"),
                format!("KuGou API request failed: {msg}"),
            ))
        }
    }
}

fn get_json(url: &str, referer: &str, ua: &str, what: &str) -> Result<serde_json::Value, String> {
    let text = get_text(url, referer, ua)?;
    parse_json(&text, what)
}

// ---------- 签名与网关请求 ----------

/// Android 网关签名：盐 + "k=v"（按 key 排序，重复 key 保持出现顺序）拼接
/// + 请求体 + 盐 取 MD5。
/// 注意必须对 key 排序而非对整个 "k=v" 串排序：/v5/url 同时带设备
/// clientver 与取链 clientver 两个同名参数，按值排序会得到不同顺序，
/// 服务端验签直接报参数错误。
fn sign_android(pairs: &[(String, String)], data: &str) -> String {
    let mut kv: Vec<(String, String)> = pairs.to_vec();
    kv.sort_by(|a, b| a.0.cmp(&b.0)); // sort_by 稳定：重复 key 保持插入顺序
    let s: String = kv.iter().map(|(k, v)| format!("{k}={v}")).collect();
    md5_hex(&format!("{SALT_ANDROID}{s}{data}{SALT_ANDROID}"))
}

/// Web 端签名（登录接口）：盐 + 排序 "k=v" 拼接 + 盐
fn sign_web(pairs: &[(String, String)]) -> String {
    let mut kv: Vec<(String, String)> = pairs.to_vec();
    kv.sort_by(|a, b| a.0.cmp(&b.0));
    let s: String = kv.iter().map(|(k, v)| format!("{k}={v}")).collect();
    md5_hex(&format!("{SALT_WEB}{s}{SALT_WEB}"))
}

/// 网关请求（gateway.kugou.com）：自动注入设备参数并计算 signature。
/// `router` 为 x-router 目标服务；`body` 非 None 时发 POST JSON；
/// `extra_headers` 为附加协议头（如 kmr 接口的 kg-tid）。
fn gateway(
    path: &str,
    router: &str,
    extra: &[(String, String)],
    body: Option<&serde_json::Value>,
) -> Result<serde_json::Value, String> {
    gateway_ex(path, router, extra, body, &[])
}

fn gateway_ex(
    path: &str,
    router: &str,
    extra: &[(String, String)],
    body: Option<&serde_json::Value>,
    extra_headers: &[(&str, &str)],
) -> Result<serde_json::Value, String> {
    let (dfid, mid) = device_pair();
    let clienttime = now_secs().to_string();
    let mut pairs: Vec<(String, String)> = vec![
        ("dfid".into(), dfid.clone()),
        ("mid".into(), mid.clone()),
        ("uuid".into(), "-".into()),
        ("appid".into(), APPID.into()),
        ("clientver".into(), CLIENTVER.into()),
        ("clienttime".into(), clienttime.clone()),
    ];
    // extra 按名覆盖默认参数（与参考实现的 Object.assign 语义一致）：
    // /v5/url 的取链 clientver=11430 必须覆盖设备默认 20489，否则出现
    // 重复参数，服务端直接报参数错误
    for (k, v) in extra.iter() {
        match pairs.iter_mut().find(|(ek, _)| ek == k) {
            Some(slot) => slot.1 = v.clone(),
            None => pairs.push((k.clone(), v.clone())),
        }
    }
    let data = body
        .map(|b| serde_json::to_string(b).unwrap_or_default())
        .unwrap_or_default();
    pairs.push(("signature".into(), sign_android(&pairs, &data)));

    let query = pairs
        .iter()
        .map(|(k, v)| format!("{k}={}", form_encode(v)))
        .collect::<Vec<_>>()
        .join("&");
    let url = format!("https://gateway.kugou.com{path}?{query}");

    // 传输级错误自动重试一次（issue#8-2）：在闭包内取最新 shared_agent，
    // 以便断网/切代理重建连接池后重试走新池
    let resp = crate::net::with_retry_raw(|| {
        let agent = crate::net::shared_agent();
        let mut req = match body {
            Some(_) => agent.post(&url),
            None => agent.get(&url),
        }
        .set("User-Agent", ANDROID_UA)
        .set("dfid", &dfid)
        .set("clienttime", &clienttime)
        .set("mid", &mid)
        .set("kg-rc", "1")
        .set("kg-thash", "5d816a0")
        .set("kg-rec", "1")
        .set("kg-rf", "B9EDA08A64250DEFFBCADDEE00F8F25F")
        .timeout(TIMEOUT);
        if !router.is_empty() {
            req = req.set("x-router", router);
        }
        for (k, v) in extra_headers {
            req = req.set(k, v);
        }
        if let Some(b) = body {
            req.set("Content-Type", "application/json")
                .send_string(&serde_json::to_string(b).unwrap_or_default())
        } else {
            req.call()
        }
    });
    let text = match resp {
        Ok(r) => read_body(r)?,
        Err(ureq::Error::Status(_, r)) => read_body(r)?,
        Err(e) => {
            let msg = crate::net::sanitize_err(&e);
            return Err(format!(
                "{}: {msg}",
                crate::i18n::pick("酷狗网关请求失败", "Kugou gateway request failed")
            ));
        }
    };
    let v = parse_json(&text, crate::i18n::pick("酷狗网关响应", "Kugou gateway response"))?;
    if v.get("status").and_then(|s| s.as_i64()) == Some(0) {
        let msg = v
            .get("error_msg")
            .or_else(|| v.get("errmsg"))
            .or_else(|| v.get("message"))
            .or_else(|| v.get("error"))
            .and_then(|m| m.as_str())
            .unwrap_or("");
        let code = v.get("error_code").and_then(|c| c.as_i64()).unwrap_or(0);
        return Err(if crate::i18n::is_en() {
            format!("Kugou API request failed ({code} {msg})")
        } else {
            format!("酷狗接口请求失败（{code} {msg}）")
        });
    }
    Ok(v)
}

// Search, playlists and charts use different names and shapes for artist IDs.
fn singer_id(t: &serde_json::Value) -> String {
    [
        "/authors/0/author_id",
        "/singerinfo/0/author_id",
        "/singerinfo/0/id",
        "/singerinfo/0/singer_id",
        "/singerid",
        "/singer_id",
        "/author_id",
        "/SingerId",
        "/SingerID",
        "/AuthorId",
    ]
    .iter()
    .filter_map(|path| {
        let v = t.pointer(path)?;
        let first = v.get(0).unwrap_or(v);
        first.as_i64().or_else(|| first.as_str()?.trim().parse().ok())
    })
    .find(|n| *n > 0)
    .map(|n| n.to_string())
    .unwrap_or_default()
}

#[cfg(test)]
#[test]
fn singer_id_supports_search_playlist_and_chart_rows() {
    use serde_json::json;
    for row in [
        json!({"singerid":"73"}),
        json!({"singerinfo":[{"author_id":73}]}),
        json!({"SingerId":[73,42]}),
        json!({"authors":[{"author_id":"73"}]}),
    ] {
        assert_eq!(singer_id(&row), "73");
    }
    assert!(singer_id(&json!({"singerid":0})).is_empty());
}

// ---------- 数据模型 ----------

pub fn track_detail(hash:&str)->Result<KgSong,String>{
    if hash.len()!=32 || !hash.bytes().all(|b|b.is_ascii_hexdigit()){return Err("需要带歌曲哈希的酷狗分享链接".into())}
    let v=get_json(&format!("https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash={hash}"),"https://m.kugou.com/",UA,"酷狗歌曲信息")?;
    let text=|k:&str|v[k].as_str().unwrap_or_default().trim().to_owned();
    let mut name=text("songName");
    if name.is_empty(){name=text("fileName")}
    if name.is_empty(){return Err("未找到酷狗歌曲".into())}
    Ok(KgSong{id:hash.to_ascii_lowercase(),name,singer:text("singerName"),singer_id:singer_id(&v),
        album:text("albumName"),duration_ms:json_num(v.get("timeLength"))*1000,cover:text("imgUrl").replace("{size}","240"),
        vip:json_num(v.get("privilege"))>0 || json_num(v.get("isFreePart"))>0,album_audio_id:json_num(v.get("albumAudioId")),
        album_id:json_num(v.get("albumId")),hq_hash:text("320hash"),sq_hash:text("sqhash"),super_hash:String::new()})
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KgSong {
    /// 歌曲 hash（酷狗的曲目唯一标识，128k 档）
    pub id: String,
    pub name: String,
    pub singer: String,
    pub singer_id: String,
    pub album: String,
    pub duration_ms: u64,
    pub cover: String,
    /// 付费/VIP 曲目：匿名不可播，界面上打 VIP 角标
    pub vip: bool,
    /// 专辑音频 ID（取链接 / 歌词检索要用）
    #[serde(default)]
    pub album_audio_id: u64,
    #[serde(default)]
    pub album_id: u64,
    /// 高音质文件 hash（搜索/榜单通道附带；匿名取不到链接，登录后可用）
    #[serde(default)]
    pub hq_hash: String,
    #[serde(default)]
    pub sq_hash: String,
    #[serde(default)]
    pub super_hash: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KgToplist {
    pub id: i64,
    pub name: String,
    pub pic: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KgPublicPlaylist {
    /// 歌单 ID（global_collection_id，字符串）
    pub id: String,
    pub name: String,
    pub cover: String,
    pub play_count: i64,
    pub creator: String,
    pub songs: Vec<KgSong>,
    /// 服务端声称的曲目总数（0 = 未知；详情拉取后与 songs.len() 对照可发现截断）
    #[serde(default)]
    pub total_count: i64,
}

/// 数值字段兼容解析（酷狗各接口数字/字符串混用）
fn json_num(v: Option<&serde_json::Value>) -> u64 {
    match v {
        Some(serde_json::Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(serde_json::Value::String(s)) => s.trim().parse().unwrap_or(0),
        _ => 0,
    }
}

fn cover_sized(url: &str, size: u32) -> String {
    if url.is_empty() {
        String::new()
    } else {
        url.replace("{size}", &size.to_string())
    }
}

