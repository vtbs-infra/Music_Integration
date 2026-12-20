use crate::{
    db, kugou,
    provider::{self, Pending, Track},
    qq, sync, Result,
};
use parking_lot::Mutex;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

// No raw service replies, request URLs, cookies, or login challenges enter error toasts.
pub fn public_error(e: String) -> String {
    let first = e
        .lines()
        .next()
        .unwrap_or("")
        .split([':', '{', '|', '?', '<'])
        .next()
        .unwrap_or("")
        .trim();
    let lower = first.to_lowercase();
    let sensitive = [
        "passw",
        "token",
        "musickey",
        "music_u",
        "cookie",
        "auth",
        "secret",
        "http",
        "openid",
        "accesskey",
        "uin",
        "userid",
        "密钥",
        "令牌",
    ]
    .iter()
    .any(|w| lower.contains(w));
    if sensitive
        || first.is_empty()
        || first.contains('=')
        || first.chars().count() > 175
        || !first.chars().any(|x| ('一'..='龥').contains(&x))
    {
        if !sensitive {
            if first.contains("过期") || first.contains("扫码") {
                return "登录状态已失效，请重新扫码".into();
            }
            if lower.contains("vip") || first.contains("会员") {
                return "当前账号的会员权益不足".into();
            }
            if first.contains("版权") {
                return "该曲目暂时没有播放版权".into();
            }
        }
        return "平台请求未完成，请检查网络或稍后重试".into();
    }
    first.to_string()
}
struct Slot {
    serial: Mutex<()>,
    generation: AtomicU64,
    refreshing: Mutex<()>,
    pending: Mutex<Option<Pending>>,
}
pub struct Service {
    pub(crate) c: Mutex<Connection>,
    slots: [Slot; 3],
    pub tray: AtomicBool,
}
impl Service {
    pub fn new(c: Connection) -> Result<Self> {
        db::init(&c)?;
        qq::init_guid(&c);
        crate::proxy::use_system(db::get_setting(&c, "proxy").as_deref() == Some("system"));
        if let (Some(mid), Some(dfid)) = (
            db::get_setting(&c, "kg_mid"),
            db::get_setting(&c, "kg_dfid"),
        ) {
            kugou::set_device(&mid, &dfid);
        }
        if let Ok(Some(a)) = db::load(&c, "kg") {
            kugou::set_account(&a.secret, &a.uid);
        }
        let tray = db::get_setting(&c, "tray").as_deref() == Some("true");
        Ok(Self {
            tray: AtomicBool::new(tray),
            c: Mutex::new(c),
            slots: std::array::from_fn(|_| Slot {
                serial: Mutex::new(()),
                generation: AtomicU64::new(0),
                refreshing: Mutex::new(()),
                pending: Mutex::new(None),
            }),
        })
    }
    fn local(&self, action: &str, args: Value) -> Result<Value> {
        let key = args["key"].as_str().unwrap_or("");
        if !matches!(
            key,
            "favorites"
                | "playlists"
                | "history"
                | "queue"
                | "position"
                | "tray"
                | "proxy"
                | "audioPrefs"
                | "eqPresets"
        ) {
            return Err("未知本地设置".into());
        }
        let c = self.c.lock();
        match action {
            "load" if matches!(key, "audioPrefs" | "eqPresets") => Ok(db::get_setting(&c, key)
                .and_then(|v| serde_json::from_str(&v).ok())
                .unwrap_or(Value::Null)),
            "save" if matches!(key, "audioPrefs" | "eqPresets") => {
                c.execute(
                    "INSERT OR REPLACE INTO settings VALUES(?,?)",
                    [key, &args["value"].to_string()],
                )
                .map_err(|_| "音效设置保存失败")?;
                Ok(Value::Null)
            }
            "load" if key == "proxy" => Ok(json!(
                db::get_setting(&c, "proxy").unwrap_or_else(|| "direct".into())
            )),
            "save" if key == "proxy" => {
                let mode = args["value"]
                    .as_str()
                    .filter(|v| matches!(*v, "direct" | "system"))
                    .ok_or("无效的代理策略")?;
                c.execute("INSERT OR REPLACE INTO settings VALUES('proxy',?1)", [mode])
                    .map_err(|_| "代理设置保存失败")?;
                crate::proxy::use_system(mode == "system");
                Ok(Value::Null)
            }
            "load" if key == "tray" => Ok(json!(self.tray.load(Ordering::Relaxed))),
            "load" => db::get(&c, "local", "", key),
            "save" if key == "tray" => {
                let on = args["value"].as_bool().ok_or("设置无效")?;
                c.execute(
                    "INSERT OR REPLACE INTO settings VALUES('tray',?1)",
                    [on.to_string()],
                )
                .map_err(|_| "托盘设置保存失败")?;
                self.tray.store(on, Ordering::Relaxed);
                Ok(Value::Null)
            }
            "save" => {
                db::put(&c, "local", "", key, &args["value"])?;
                Ok(Value::Null)
            }
            _ => Err("未知本地操作".into()),
        }
    }
    pub fn execute(&self, s: &str, action: &str, args: Value) -> Result<Value> {
        if s == "local" && matches!(action, "media" | "rescan" | "forget_folder" | "lyrics") {
            return crate::local_media::request(self, action, args["id"].as_str().unwrap_or(""));
        }
        if s == "local" {
            return self.local(action, args);
        }
        let result = self.dispatch(s, action, args);
        // Include QR creation, polling, charts, and failed requests.
        if s == "kg" {
            if let Some((mid, dfid)) = kugou::registered_pair() {
                let c = self.c.lock();
                if db::get_setting(&c, "kg_mid").as_ref() != Some(&mid)
                    || db::get_setting(&c, "kg_dfid").as_ref() != Some(&dfid)
                {
                    c.execute(
                        "INSERT OR REPLACE INTO settings(k,v) VALUES('kg_mid',?1),('kg_dfid',?2)",
                        [mid, dfid],
                    )
                    .map_err(|_| "酷狗设备信息保存失败")?;
                }
            }
        }
        result
    }
    fn refresh_qq(&self, slot: &Slot, a: &mut provider::Session, force: bool) -> Result<()> {
        if !force
            && !a
                .qq
                .as_ref()
                .is_some_and(|q| q.needs_proactive_refresh(qq::now_secs()))
        {
            return Ok(());
        }
        // Only one renewal per credential. Never hold the DB or logout lock across the network.
        let _renew = slot.refreshing.lock();
        let mut current = db::load(&self.c.lock(), "qq")?
            .filter(|v| v.uid == a.uid)
            .ok_or("账号已切换")?;
        if current.secret == a.secret && current.refresh(force)? {
            let _write = slot.serial.lock();
            let c = self.c.lock();
            db::ensure_current(&c, "qq", a)?;
            db::save(&c, "qq", &current)?;
        }
        *a = current;
        Ok(())
    }
    fn dispatch(&self, s: &str, action: &str, args: Value) -> Result<Value> {
        let slot = match s {
            "ne" => &self.slots[0],
            "qq" => &self.slots[1],
            "kg" => &self.slots[2],
            _ => return Err("未知平台".into()),
        };
        let id = args["id"].as_str().unwrap_or("");
        let nonce = args["nonce"].as_str().unwrap_or("");
        match action {
            "search_typed" | "public_playlist" | "track_detail" | "collection" => {
                return crate::discovery::browse(s, action, &args);
            }
            "link" => {
                return crate::link::resolve(
                    args["text"].as_str().unwrap_or(""),
                    args["follow"] == true,
                )
            }
            "search" | "suggest" | "chart" | "charts" | "album" | "artist" | "lyrics" => {
                let page = args["page"].as_i64().unwrap_or(1).clamp(1, 1000);
                return provider::browse(s, action, id, args["q"].as_str().unwrap_or(""), page);
            }
            "cancel" => {
                let mut pending = slot.pending.lock();
                if pending.as_ref().is_some_and(|p| p.nonce == nonce) {
                    *pending = None
                }
                return Ok(Value::Null);
            }
            "logout" => {
                let _write = slot.serial.lock();
                slot.generation.fetch_add(1, Ordering::SeqCst);
                *slot.pending.lock() = None;
                db::logout(&mut self.c.lock(), s)?;
                if s == "kg" {
                    kugou::set_account("", "")
                }
                return Ok(Value::Null);
            }
            "start" => {
                let seq = {
                    let _write = slot.serial.lock();
                    *slot.pending.lock() = None;
                    slot.generation.fetch_add(1, Ordering::SeqCst) + 1
                };
                let (p, image) = provider::start(s, args["wx"] == true)?;
                let _write = slot.serial.lock();
                if seq != slot.generation.load(Ordering::SeqCst) {
                    return Err("已取消扫码".into());
                }
                *slot.pending.lock() = Some(p);
                return Ok(image);
            }
            "poll" => {
                let p = slot
                    .pending
                    .lock()
                    .as_ref()
                    .filter(|p| p.nonce == nonce)
                    .cloned()
                    .ok_or("二维码已失效")?;
                let (status, a) = p.poll(s)?;
                let _write = slot.serial.lock();
                let mut current = slot.pending.lock();
                if current.as_ref().is_none_or(|p| p.nonce != nonce) {
                    return Err("已取消扫码".into());
                }
                if status == "expired" || status == "success" {
                    *current = None
                }
                if let Some(a) = a {
                    db::save(&self.c.lock(), s, &a)?;
                    if s == "kg" {
                        kugou::set_account(&a.secret, &a.uid)
                    }
                    return Ok(json!({"status":"success","account":a.summary()}));
                }
                return Ok(json!({"status":status}));
            }
            _ => (),
        }
        let _write = (action == "apply" && s == "ne").then(|| slot.serial.lock());
        let free = action == "stream" && args["track"]["vip"] != true;
        let account = match db::load(&self.c.lock(), s) {
            Err(_) if free => None,
            result => result?,
        };
        if action == "account" {
            return match account {
                None => Ok(Value::Null),
                Some(a) => {
                    let dir = db::get(&self.c.lock(), s, &a.uid, "@lists")?;
                    Ok(json!({"account":a.summary(),"directory":dir}))
                }
            };
        }
        if account.is_none() && action != "stream" {
            return Err("请先扫码登录".into());
        }
        let mut a = account.unwrap_or_default();
        if action == "cached" {
            sync::item(&self.c, s, &a, id)?;
            return db::get(&self.c.lock(), s, &a.uid, id);
        }
        let run = |a: &provider::Session| match action {
            "directory" => sync::directory(&self.c, s, a),
            "pull" => sync::pull(&self.c, s, a, id),
            "apply" if s == "ne" => sync::apply(
                &self.c,
                a,
                id,
                serde_json::from_value(args["edit"].clone()).map_err(|_| "操作参数无效")?,
            ),
            "stream" => {
                let t: Track =
                    serde_json::from_value(args["track"].clone()).map_err(|_| "曲目信息无效")?;
                provider::stream(s, &t, args["quality"].as_str().unwrap_or("high"), a)
            }
            _ => Err("尚不支持该操作".into()),
        };
        let result = (|| {
            if s == "qq" && !a.uid.is_empty() {
                self.refresh_qq(slot, &mut a, false)?;
            }
            let first = run(&a);
            if s == "qq"
                && !a.uid.is_empty()
                && first.as_ref().is_err_and(|e| qq::is_session_expired_err(e))
            {
                self.refresh_qq(slot, &mut a, true)?;
                return run(&a);
            }
            first
        })();
        if free
            && !a.uid.is_empty()
            && result.as_ref().is_err_and(|e| {
                ["登录", "续期", "会话", "扫码", "过期"]
                    .iter()
                    .any(|w| e.contains(w))
            })
        {
            return run(&provider::Session::default());
        }
        result
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::provider::Session;
    fn api() -> Service {
        Service::new(Connection::open_in_memory().unwrap()).unwrap()
    }
    #[test]
    fn proxy_preference_defaults_to_direct_and_persists() {
        let api = api();
        let load = || {
            api.execute("local", "load", json!({"key":"proxy"}))
                .unwrap()
        };
        let save = |value: &str| api.execute("local", "save", json!({"key":"proxy","value":value}));
        assert_eq!(load(), "direct");
        assert!(save("custom").is_err());
        save("system").unwrap();
        assert_eq!(load(), "system");
        save("direct").unwrap();
        assert_eq!(load(), "direct");
    }
    #[test]
    fn cached_reads_are_not_blocked_by_platform_writes() {
        let svc = api();
        let lock = svc.slots[0].serial.lock();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let s = &svc;
            scope.spawn(move || {
                let _ = tx.send(s.execute("ne", "account", Value::Null));
            });
            let r = rx.recv_timeout(std::time::Duration::from_secs(2));
            drop(lock);
            assert_eq!(r.unwrap().unwrap(), Value::Null);
        });
    }
    #[test]
    fn errors_preserve_readable_chinese_and_hide_secrets() {
        let msg = "会员".repeat(50);
        assert_eq!(public_error(msg.clone()), msg);
        assert!(!public_error("登录失败 musickey abc123".into()).contains("abc123"));
        assert!(public_error("会员".repeat(100)).contains("会员"));
    }
    #[test]
    fn local_library_isolated_from_logout() {
        let api = api();
        let key = json!({"key":"favorites","value":[{"id":"1","source":"ne"}]});
        api.execute("local", "save", key.clone()).unwrap();
        api.execute("ne", "logout", Value::Null).unwrap();
        assert_eq!(
            api.execute("local", "load", key.clone()).unwrap(),
            key["value"]
        );
        assert!(api
            .execute("local", "load", json!({"key":"kg_mid"}))
            .is_err());
    }
    #[test]
    fn reject_writes_and_paid_playback_without_session() {
        let svc = api();
        for s in ["ne", "qq", "kg"] {
            assert!(svc.execute(s, "apply", json!({})).is_err());
            assert!(svc
                .execute(
                    s,
                    "stream",
                    json!({"track":{"source":s,"id":"7","vip":true}})
                )
                .unwrap_err()
                .contains("会员"));
            assert!(svc
                .execute(s, "stream", json!({"track":{"source":"xyz","id":"7"}}))
                .is_err());
        }
        assert!(!public_error("网络错误: https://example.com?token=123".into()).contains("123"));
    }
    #[test]
    fn summaries_exclude_secrets() {
        let svc = api();
        let a = Session {
            uid: "12".into(),
            nickname: "云".into(),
            secret: "DO_NOT_ECHO".into(),
            ..Default::default()
        };
        db::save(&svc.c.lock(), "ne", &a).unwrap();
        let view = svc.execute("ne", "account", Value::Null).unwrap();
        assert!(!view.to_string().contains("DO_NOT_ECHO"));
        assert_eq!(view["account"]["uid"], "12");
        svc.execute("ne", "logout", Value::Null).unwrap();
        assert!(svc.execute("ne", "account", Value::Null).unwrap().is_null())
    }
    #[test]
    #[ignore = "Only reads a public chart twice. No account or cloud writes."]
    fn playlist_readback_probe() {
        let pid = 3778678;
        let (songs, _, ids) = crate::netease::playlist_detail(pid, "")
            .map_err(public_error)
            .unwrap();
        assert!(songs.len() > 5);
        let known = songs
            .into_iter()
            .take(5)
            .map(|t| (t.id, crate::provider::Track::from(t)))
            .collect();
        let (result, missing, after) = crate::netease::playlist_after_edit(pid, "", known)
            .map_err(public_error)
            .unwrap();
        println!(
            "Public read-back: {} IDs, {} songs, {missing} missing",
            after.len(),
            result.len()
        );
        assert_eq!(after, ids);
        assert_eq!(
            result
                .iter()
                .map(|t| t.id.parse::<i64>().unwrap())
                .collect::<Vec<_>>(),
            ids
        );
    }
    #[test]
    #[ignore = "Live public metadata. Uses a blank in-memory database."]
    fn artist_probe() {
        let svc = api();
        for source in ["ne", "qq", "kg"] {
            let mut artist = None;
            for action in ["chart", "search"] {
                let rows = svc
                    .execute(source, action, json!({"q":"晴天"}))
                    .map_err(public_error)
                    .unwrap();
                let tracks = rows.as_array().unwrap();
                let with_id = tracks
                    .iter()
                    .filter(|t| t["singer"].as_str().is_some_and(|id| !id.is_empty()))
                    .collect::<Vec<_>>();
                println!(
                    "{source} {action} artist IDs {}/{}",
                    with_id.len(),
                    tracks.len()
                );
                if let Some(t) = with_id.first() {
                    artist.get_or_insert_with(|| t["singer"].clone());
                }
            }
            let id = artist.expect("No artist IDs on either surface");
            let songs = svc
                .execute(source, "artist", json!({"id":id}))
                .map_err(public_error)
                .unwrap();
            let songs = songs.as_array().unwrap();
            println!("{source} artist tracks {}", songs.len());
            assert!(!songs.is_empty(), "{source} artist returned no tracks");
            let lyric = svc
                .execute(source, "lyrics", json!({"id":songs[0]["id"]}))
                .map_err(public_error)
                .unwrap();
            assert!(lyric["lrc"].is_string() && lyric.get("trans").is_some());
        }
    }
    #[test]
    #[ignore = "live read-only smoke test. Uses a blank in-memory database."]
    fn quality_probe() {
        let ids = crate::netease::playlist_ids(3778678, "")
            .map_err(public_error)
            .unwrap();
        assert!(ids.len() > 1, "ID preflight was truncated");
        println!("Public playlist ID preflight returned {} IDs", ids.len());
        let api = api();
        std::thread::scope(|scope| {
            for s in ["ne", "qq", "kg"] {
                let api = &api;
                scope.spawn(move || {
                    let tracks = api
                        .execute(s, "chart", Value::Null)
                        .map_err(public_error)
                        .unwrap();
                    let t = tracks
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|x| x["vip"] == false)
                        .unwrap();
                    let lyric = api
                        .execute(s, "lyrics", json!({"id":t["id"]}))
                        .map(|v| v["lrc"].as_str().map(str::len))
                        .map_err(public_error);
                    let charts = api
                        .execute(s, "charts", Value::Null)
                        .map(|v| v.as_array().map(Vec::len))
                        .map_err(public_error);
                    println!("{s} lyric bytes {lyric:?}, charts {charts:?}");
                    for quality in [
                        "standard", "high", "lossless", "hires", "enhanced", "atmos", "master",
                    ] {
                        let res = api
                            .execute(s, "stream", json!({"track":t,"quality":quality}))
                            .and_then(|v| {
                                let url = v["url"].as_str().unwrap();
                                assert!(url.starts_with("https://"));
                                let r = crate::net::shared_agent()
                                    .get(url)
                                    .set("Range", "bytes=0-2047")
                                    .call()
                                    .map_err(|_| "音频请求失败")?;
                                let secure = r.get_url().starts_with("https://");
                                let mut bytes = [0u8; 2048];
                                let status = r.status();
                                let ty = r.content_type().to_string();
                                let got = std::io::Read::read(&mut r.into_reader(), &mut bytes)
                                    .map_err(|_| "无法读取音频")?;
                                Ok(format!(
                                    "{} HTTP {status} {ty} {got} bytes https={secure}",
                                    v["actual"]
                                ))
                            })
                            .map_err(public_error);
                        println!("{s} {quality} {res:?}");
                        std::thread::sleep(std::time::Duration::from_millis(350));
                    }
                });
            }
        })
    }
    #[test]
    #[ignore = "live read-only smoke test. Uses a blank in-memory database."]
    fn public_probe() {
        let svc = api();
        std::thread::scope(|scope| {
            for s in ["ne", "qq", "kg"] {
                let svc = &svc;
                scope.spawn(move || {
                    for op in ["start", "search", "chart"] {
                        let res = svc.execute(s, op, json!({"q":"晴天"}));
                        match res {
                            Err(e) => println!("{s} {op} failed {}", public_error(e)),
                            Ok(rows) if op == "start" => {
                                let result = svc
                                    .execute(s, "poll", json!({"nonce":rows["nonce"]}))
                                    .map(|v| v["status"].clone())
                                    .map_err(public_error);
                                println!("{s} qr generated, poll {result:?}");
                            }
                            Ok(rows) => {
                                let rows = rows.as_array().unwrap();
                                println!(
                                    "{s} {op} count {} vip {}",
                                    rows.len(),
                                    rows.iter().filter(|t| t["vip"] == true).count()
                                );
                                if op == "chart" {
                                    for t in rows.iter().filter(|t| t["vip"] == false).take(2) {
                                        match svc.execute(
                                            s,
                                            "stream",
                                            json!({"track":t,"quality":"standard"}),
                                        ) {
                                            Ok(info) => {
                                                let url = info["url"].as_str().unwrap();
                                                let response = crate::net::shared_agent()
                                                    .get(url)
                                                    .set("Range", "bytes=0-2047")
                                                    .call();
                                                match response {
                                                    Ok(r) => {
                                                        println!(
                                                            "{s} audio HTTP {} {} {}",
                                                            r.status(),
                                                            r.content_type(),
                                                            info["actual"]
                                                        );
                                                        break;
                                                    }
                                                    Err(e) => println!(
                                                        "{s} audio fetch failed {}",
                                                        crate::net::sanitize_err(&e)
                                                            .split(':')
                                                            .next()
                                                            .unwrap_or("error")
                                                    ),
                                                }
                                            }
                                            Err(e) => {
                                                println!("{s} stream failed {}", public_error(e))
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                });
            }
        });
    }
}
