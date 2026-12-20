//! Public share links only. Preview never follows a redirect.
use crate::{proxy::Pool, Result};
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    net::{IpAddr, SocketAddr, ToSocketAddrs},
    time::Duration,
};
use url::Url;

pub fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            !v.is_private()
                && !v.is_loopback()
                && !v.is_link_local()
                && !v.is_unspecified()
                && !v.is_multicast()
                && !v.is_documentation()
                && v.octets()[0] != 0
                && v.octets()[0] < 224
                && !(v.octets()[0] == 100 && (64..128).contains(&v.octets()[1]))
                && !(v.octets()[0] == 198 && (18..20).contains(&v.octets()[1]))
        }
        IpAddr::V6(v) => v.to_ipv4_mapped().map_or_else(
            || v.segments()[0] & 0xe000 == 0x2000,
            |a| public_ip(a.into()),
        ),
    }
}
pub fn cover_host(host: &str) -> bool {
    [
        "music.126.net",
        "music.163.com",
        "gtimg.cn",
        "qpic.cn",
        "kugou.com",
        "kugou.cn",
    ]
    .iter()
    .any(|suffix| {
        host.strip_suffix(suffix)
            .is_some_and(|p| p.is_empty() || p.ends_with('.'))
    })
}

// Some Windows TUN clients provide synthetic answers from the benchmark
// prefix. Only let an official HTTPS origin use this routing mechanism.
// The TLS client still verifies the original hostname on every connection.
fn tunneled(name: &str, addr: SocketAddr) -> bool {
    let Some(host) = name.strip_suffix(":443") else {
        return false;
    };
    let IpAddr::V4(ip) = addr.ip() else {
        return false;
    };
    if ip.octets()[0] != 198 || !matches!(ip.octets()[1], 18 | 19) {
        return false;
    }
    cover_host(host)
        || host == "163cn.tv"
        || host.ends_with(".qq.com")
        || host.ends_with(".kgimg.com")
}
pub fn public_dns(name: &str) -> io::Result<Vec<SocketAddr>> {
    let list = name
        .to_socket_addrs()?
        .filter(|a| public_ip(a.ip()) || tunneled(name, *a))
        .collect::<Vec<_>>();
    if list.is_empty() {
        return Err(io::Error::other("非公网地址"));
    }
    Ok(list)
}
static CLIENT: Pool = Pool::new(|| ureq::AgentBuilder::new().redirects(0).resolver(public_dns));
pub fn reset() {
    CLIENT.reset()
}
fn platform(url: &Url) -> Result<&'static str> {
    if !matches!(url.scheme(), "http" | "https")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("链接包含不支持的协议或端口".into());
    }
    match url.host_str().unwrap_or_default() {
        "music.163.com" | "y.music.163.com" | "163cn.tv" => Ok("ne"),
        "y.qq.com" | "c.y.qq.com" | "c6.y.qq.com" | "i.y.qq.com" => Ok("qq"),
        "www.kugou.com" | "m.kugou.com" | "m3ws.kugou.com" | "t1.kugou.com" => Ok("kg"),
        _ => Err("请使用三家音乐平台的官方分享链接".into()),
    }
}
fn parse(url: &Url, s: &str) -> Option<Value> {
    let mut target = url.clone();
    if let Some(f) = url.fragment().filter(|v| v.starts_with('/')) {
        let (path, q) = f.split_once('?').unwrap_or((f, ""));
        target.set_path(path);
        target.set_query(Some(q));
    }
    let query = |names: &[&str]| {
        target
            .query_pairs()
            .find(|(k, _)| names.iter().any(|n| k.eq_ignore_ascii_case(n)))
            .map(|(_, v)| v.into_owned())
    };
    let parts = target.path_segments()?.collect::<Vec<_>>();
    let mut kind = "";
    let mut id = None;
    for (i, part) in parts.iter().enumerate() {
        kind = match part.to_ascii_lowercase().as_str() {
            "mixsong" | "song-36" if s == "kg" => "song",
            "song" | "songdetail" | "songdetail.html" | "single" => "song",
            "singer" | "artist" | "singerdetail" => "artist",
            "album" | "albumdetail" => "album",
            "playlist" | "playsquare" | "taoge" | "special" | "singlelist" | "songlist"
            | "diss" => "playlist",
            _ => continue,
        };
        id = parts
            .get(i + 1)
            .map(|v| v.trim_end_matches(".html").to_owned())
            .filter(|v| !v.is_empty());
        break;
    }
    for (keys, k) in [
        (&["songmid", "songid", "hash", "filehash"][..], "song"),
        (
            &["disstid", "gcid", "specialid", "playlistid", "tid"][..],
            "playlist",
        ),
        (&["albummid", "albumid"][..], "album"),
        (&["singermid", "singerid"][..], "artist"),
    ] {
        if kind.is_empty() || kind == k {
            if let Some(v) = query(keys) {
                id = Some(v);
                kind = k;
                break;
            }
        }
    }
    if s == "kg" {
        let hash = url.fragment().and_then(|f| {
            url::form_urlencoded::parse(f.as_bytes())
                .find(|(k, _)| k.eq_ignore_ascii_case("hash"))
                .map(|(_, v)| v.into_owned())
        });
        if let Some(h) = hash {
            kind = "song";
            id = Some(h)
        }
    }
    let mut id = id.or_else(|| query(&["id", "mid"]))?;
    if kind.is_empty()
        || id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return None;
    }
    if s == "ne" && id.parse::<u64>().unwrap_or(0) == 0 {
        return None;
    }
    if s == "kg" && kind == "song" && (id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return None;
    }
    if s == "kg"
        && kind == "playlist"
        && (parts.iter().any(|p| p.eq_ignore_ascii_case("special"))
            || query(&["specialid"]).is_some())
    {
        id = format!("sid:{id}")
    }
    Some(json!({"s":s,"kind":kind,"id":id}))
}
// Modern KuGou share paths contain an opaque page code, not a playable hash.
fn kugou_page(url: &Url) -> bool {
    let Some(mut parts) = url.path_segments() else {
        return false;
    };
    let Some(kind) = parts.next() else {
        return false;
    };
    let Some(file) = parts.next() else {
        return false;
    };
    let code = file.strip_suffix(".html").unwrap_or(file);
    (kind.eq_ignore_ascii_case("mixsong") || kind.eq_ignore_ascii_case("song-36"))
        && (1..=64).contains(&code.len())
        && code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && parts.all(|p| p.is_empty())
}
fn kugou_metadata(reader: impl Read) -> Result<Value> {
    let mut html = Vec::new();
    reader
        .take(2 * 1024 * 1024)
        .read_to_end(&mut html)
        .map_err(|_| "酷狗歌曲页面读取失败")?;
    // Limit the match to the first track object. No page script is executed.
    let pattern = regex::bytes::Regex::new(
        r#"(?i)\bdataFromSmarty\s*=\s*\[\s*\{\s*(?:[^{}]*?,\s*)?"hash"\s*:\s*"([a-f0-9]{32})""#,
    )
    .unwrap();
    let caps = pattern
        .captures(&html)
        .ok_or("酷狗分享页未提供可识别的歌曲信息，请尝试搜索歌名")?;
    let hash = std::str::from_utf8(&caps[1]).map_err(|_| "酷狗歌曲编号无效")?;
    Ok(json!({"s":"kg","kind":"song","id":hash}))
}
pub fn resolve(text: &str, follow: bool) -> Result<Value> {
    if text.len() > 8192 {
        return Err("分享链接过长".into());
    }
    let matched = regex::Regex::new(r#"(?i)https?://[^\s<>"'，。！？、【】（）《》「」]+"#)
        .unwrap()
        .find(text)
        .ok_or("未识别到音乐链接")?;
    let mut url = Url::parse(matched.as_str().trim_end_matches([')', ']', ',', '.', ';']))
        .map_err(|_| "分享链接无效")?;
    let s = platform(&url)?;
    for hop in 0..=3 {
        if platform(&url)? != s {
            return Err("分享链接跳转到了其他平台".into());
        }
        if let Some(v) = parse(&url, s) {
            return Ok(v);
        }
        let page = s == "kg" && kugou_page(&url);
        if !follow {
            return Ok(json!({"s":s,"kind":if page {"song"} else {"link"}}));
        }
        if hop == 3 && !page {
            break;
        }
        if url.scheme() == "http" {
            url.set_scheme("https").map_err(|_| "短链接无法安全打开")?;
        }
        let res = CLIENT
            .client()
            .get(url.as_str())
            .timeout(Duration::from_secs(6))
            .call()
            .map_err(|_| "分享链接暂时无法打开")?;
        if page && res.status() == 200 {
            return kugou_metadata(res.into_reader());
        }
        if hop == 3 || !matches!(res.status(), 301 | 302 | 303 | 307 | 308) {
            break;
        }
        url = url
            .join(res.header("location").ok_or("短链接缺少跳转地址")?)
            .map_err(|_| "无效的分享链接")?;
    }
    Err("该链接暂时无法识别，请使用带曲目或歌单编号的完整链接".into())
}
#[test]
fn kugou_share_pages() {
    let url = "https://www.kugou.com/mixsong/g9mr5ice.html";
    assert_eq!(resolve(url, false).unwrap()["kind"], "song");
    let hash = "A96B4ECF49394B50102964FC493D3283";
    assert_eq!(
        resolve(&format!("{url}?hash={hash}"), true).unwrap()["id"],
        hash
    );
    assert_eq!(
        resolve(&format!("https://www.kugou.com/mixsong/{hash}.html"), true).unwrap()["id"],
        hash
    );
    assert_eq!(
        resolve("https://www.kugou.com/yy/Special/123.html", false).unwrap()["id"],
        "sid:123"
    );
    let page = format!(r#"<script>var dataFromSmarty = [{{"name":"abc", "hash":"{hash}"}}];"#);
    assert_eq!(kugou_metadata(page.as_bytes()).unwrap()["id"], hash);
    let bad = format!(r#"dataFromSmarty = [{{"hash":null}},{{"hash":"{hash}"}}]"#);
    assert!(kugou_metadata(bad.as_bytes()).is_err());
}
#[test]
#[ignore = "Read a public KuGou share page"]
fn mixsong_probe() {
    let v = resolve("https://www.kugou.com/mixsong/g9mr5ice.html", true).unwrap();
    assert_eq!(v["id"], "A96B4ECF49394B50102964FC493D3283");
    let track = crate::discovery::browse("kg", "track_detail", &v).unwrap();
    assert_eq!(track["id"], "a96b4ecf49394b50102964fc493d3283");
    assert!(track["title"].as_str().is_some_and(|t| !t.is_empty()));
}
#[test]
fn shares() {
    let fake = "198.18.0.3:443".parse().unwrap();
    for host in [
        "a.gtimg.cn",
        "music.163.com",
        "p.music.126.net",
        "cdn.kugou.cn",
        "a.kugou.com",
        "p.qpic.cn",
    ] {
        assert!(cover_host(host));
        assert!(tunneled(&format!("{host}:443"), fake));
        assert!(!tunneled(&format!("{host}.invalid:443"), fake));
    }
    assert!(!cover_host("badmusic.163.com"));
    assert!(tunneled("y.qq.com:443", fake));
    assert!(!tunneled("y.qq.com:80", fake));
    assert!(!tunneled("y.qq.com.evil.test:443", fake));
    assert!(!tunneled(
        "m.kugou.com:443",
        "127.0.0.1:443".parse().unwrap()
    ));
    for (text, kind, id) in [
        (
            "分享音乐 https://music.163.com/#/song?id=123&userid=1。",
            "song",
            "123",
        ),
        ("https://y.qq.com/n/ryqq/playlist/8123", "playlist", "8123"),
        ("https://y.qq.com/n/ryqq/songDetail/ab1", "song", "ab1"),
        (
            "https://www.kugou.com/yy/special/123.html",
            "playlist",
            "sid:123",
        ),
        ("https://music.163.com/artist?id=8", "artist", "8"),
    ] {
        let v = resolve(text, false).unwrap();
        assert_eq!(v["kind"], kind);
        assert_eq!(v["id"], id);
    }
    for bad in [
        "https://music.163.com.evil.test/song?id=1",
        "https://127.0.0.1/",
        "http://x@music.163.com/song?id=1",
        "file:///abc",
        "https://y.qq.com:8443/x",
    ] {
        assert!(resolve(bad, false).is_err());
    }
    for bad in [
        "127.0.0.1",
        "192.168.1.1",
        "::1",
        "::ffff:10.1.1.1",
        "fd00::1",
        "169.254.169.254",
    ] {
        assert!(!public_ip(bad.parse().unwrap()))
    }
}
