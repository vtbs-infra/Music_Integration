use crate::{
    db, kugou,
    provider::{self, Pending, Track},
    qq, sync, Result,
};
use parking_lot::Mutex;
use rusqlite::Connection;
use serde_json::{json, Value};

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
    if first.is_empty()
        || first.contains('=')
        || first.len() > 175
        || !first.chars().any(|x| ('一'..='龥').contains(&x))
    {
        return "平台请求未完成，请检查网络或稍后重试".into();
    }
    first.to_string()
}
struct Slot {
    serial: Mutex<()>,
    pending: Mutex<Option<Pending>>,
}
pub struct Service {
    c: Mutex<Connection>,
    slots: [Slot; 3],
}
impl Service {
    pub fn new(c: Connection) -> Result<Self> {
        db::init(&c)?;
        qq::init_guid(&c);
        if let (Some(mid), Some(dfid)) = (
            db::get_setting(&c, "kg_mid"),
            db::get_setting(&c, "kg_dfid"),
        ) {
            kugou::set_device(&mid, &dfid);
        }
        Ok(Self {
            c: Mutex::new(c),
            slots: std::array::from_fn(|_| Slot {
                serial: Mutex::new(()),
                pending: Mutex::new(None),
            }),
        })
    }
    pub fn execute(&self, s: &str, action: &str, args: Value) -> Result<Value> {
        let slot = match s {
            "ne" => &self.slots[0],
            "qq" => &self.slots[1],
            "kg" => &self.slots[2],
            _ => return Err("未知平台".into()),
        };
        let id = args["id"].as_str().unwrap_or("");
        let nonce = args["nonce"].as_str().unwrap_or("");
        if action == "cancel" {
            let mut slot = slot.pending.lock();
            if slot.as_ref().is_some_and(|p| p.nonce == nonce) {
                *slot = None
            }
            return Ok(Value::Null);
        }
        if action == "chart" {
            return Ok(json!(provider::chart(s)?));
        }
        let _serial = slot.serial.lock();
        match action {
            "logout" => {
                *slot.pending.lock() = None;
                db::logout(&mut self.c.lock(), s)?;
                if s == "kg" {
                    kugou::set_account("", "")
                }
                return Ok(Value::Null);
            }
            "start" => {
                *slot.pending.lock() = None;
                let (p, image) = provider::start(s, args["wx"] == true)?;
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
                // A user can cancel while the provider is responding. Discard a late approval.
                let mut current = slot.pending.lock();
                if !current.as_ref().is_some_and(|p| p.nonce == nonce) {
                    return Err("已取消扫码".into());
                }
                if status == "expired" || status == "success" {
                    *current = None
                }
                if let Some(a) = a {
                    db::save(&self.c.lock(), s, &a)?;
                    return Ok(json!({"status":"success","account":a.summary()}));
                }
                return Ok(json!({"status":status}));
            }
            _ => (),
        }
        let account = db::load(&self.c.lock(), s)?;
        if action == "account" {
            return match account {
                None => Ok(Value::Null),
                Some(a) => {
                    let dir = db::get(&self.c.lock(), s, &a.uid, "@lists")?;
                    Ok(json!({"account":a.summary(),"directory":dir}))
                }
            };
        }
        if account.is_none() && !matches!(action, "search" | "stream") {
            return Err("请先扫码登录".into());
        }
        let mut a = account.unwrap_or_default();
        if action == "cached" {
            sync::item(&self.c, s, &a, id)?;
            return db::get(&self.c.lock(), s, &a.uid, id);
        }
        if action != "search" {
            a.refresh(&self.c)?
        }
        if s == "kg" {
            kugou::set_account(&a.secret, &a.uid)
        }
        let result = match action {
            "search" => provider::search(s, args["q"].as_str().unwrap_or(""), &a).map(|v| json!(v)),
            "directory" => sync::directory(&self.c, s, &a),
            "pull" => sync::pull(&self.c, s, &a, id),
            "apply" if s == "ne" => sync::apply(
                &self.c,
                &a,
                id,
                serde_json::from_value(args["edit"].clone()).map_err(|_| "操作参数无效")?,
            ),
            "stream" => {
                let t: Track =
                    serde_json::from_value(args["track"].clone()).map_err(|_| "曲目信息无效")?;
                provider::stream(s, &t, args["quality"].as_str().unwrap_or("high"), &a)
            }
            _ => Err("尚不支持该操作".into()),
        };
        if s == "kg" {
            let (mid, dfid) = (kugou::current_mid(), kugou::current_dfid());
            if !mid.is_empty() && !dfid.is_empty() {
                let c = self.c.lock();
                db::set_setting(&c, "kg_mid", &mid);
                db::set_setting(&c, "kg_dfid", &dfid)
            }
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
