use crate::{
    db, netease,
    provider::{self, number, List, Session, Track},
    Result,
};
use parking_lot::Mutex;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Serialize, Deserialize, Default)]
pub struct Snapshot {
    pub songs: Vec<Track>,
    pub time: i64,
    pub revision: String,
    pub plus: usize,
    pub minus: usize,
    #[serde(default)]
    pub missing: usize,
    #[serde(default)]
    pub ids: Vec<i64>,
}
impl Snapshot {
    fn new(previous: &Value, songs: Vec<Track>) -> Self {
        let old: HashSet<&str> = previous["songs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| t["id"].as_str())
            .collect();
        let now: HashSet<&str> = songs.iter().map(|t| t.id.as_str()).collect();
        let plus = now.difference(&old).count();
        let minus = old.difference(&now).count();
        Self {
            songs,
            time: qq_time(),
            revision: format!("{:x}", rand::random::<u128>()),
            plus,
            minus,
            missing: 0,
            ids: vec![],
        }
    }
}
fn qq_time() -> i64 {
    crate::qq::now_secs()
}
pub fn directory(c: &Mutex<Connection>, s: &str, a: &Session) -> Result<Value> {
    let rows = provider::lists(s, a)?;
    let data = json!({"lists":rows,"time":qq_time()});
    let conn = c.lock();
    db::ensure_current(&conn, s, a)?;
    db::put(&conn, s, &a.uid, "@lists", &data)?;
    Ok(data)
}
pub fn item(c: &Mutex<Connection>, s: &str, a: &Session, id: &str) -> Result<List> {
    let dir = db::get(&c.lock(), s, &a.uid, "@lists")?;
    let row = dir["lists"]
        .as_array()
        .and_then(|rows| rows.iter().find(|l| l["id"] == id))
        .ok_or("请先刷新账号歌单")?;
    serde_json::from_value(row.clone()).map_err(|_| "歌单数据无效".into())
}
fn persist(
    c: &Mutex<Connection>,
    s: &str,
    a: &Session,
    id: &str,
    rows: provider::Playlist,
    previous: Option<&str>,
) -> Result<Value> {
    let mut conn = c.lock();
    let tx = conn.transaction().map_err(|_| "无法保存快照")?;
    let old = db::get(&tx, s, &a.uid, id)?;
    db::ensure_current(&tx, s, a)?;
    if previous.is_some_and(|rev| rev != old["revision"].as_str().unwrap_or("")) {
        return Err("歌单已有更新，已忽略较早的同步请求".into());
    }
    if rows.songs.is_empty()
        && rows.missing > 0
        && old["songs"].as_array().is_some_and(|v| !v.is_empty())
    {
        return Err(format!("有 {} 首曲目不可见，已保留上次快照", rows.missing));
    }
    let count = rows.songs.len();
    let mut snapshot = Snapshot::new(&old, rows.songs);
    snapshot.missing = rows.missing;
    snapshot.ids = rows.ids;
    let next = json!(snapshot);
    db::put(&tx, s, &a.uid, id, &next)?;
    let mut dir = db::get(&tx, s, &a.uid, "@lists")?;
    if let Some(l) = dir["lists"]
        .as_array_mut()
        .and_then(|d| d.iter_mut().find(|l| l["id"] == id))
    {
        l["count"] = json!(count);
        db::put(&tx, s, &a.uid, "@lists", &dir)?;
    }
    tx.commit().map_err(|_| "快照提交失败")?;
    Ok(next)
}
pub fn pull(c: &Mutex<Connection>, s: &str, a: &Session, id: &str) -> Result<Value> {
    item(c, s, a, id)?;
    let rev = db::get(&c.lock(), s, &a.uid, id)?["revision"]
        .as_str()
        .unwrap_or("")
        .to_owned();
    let rows = provider::songs(s, id, a)?;
    persist(c, s, a, id, rows, Some(&rev))
}

#[derive(Deserialize)]
pub struct Edit {
    pub revision: String,
    pub song: String,
    pub add: bool,
    pub uid: String,
}
fn check(original: &Snapshot, live: &[i64], draft: &Edit) -> Result<bool> {
    if original.revision.is_empty() || original.revision != draft.revision {
        return Err("本地歌单已更新，请重新确认改动".into());
    }
    let sid = number(&draft.song)?;
    if live.contains(&sid) == draft.add {
        return Ok(false);
    }
    let old = if original.ids.is_empty() {
        original
            .songs
            .iter()
            .map(|t| number(&t.id))
            .collect::<Result<Vec<_>>>()?
    } else {
        original.ids.clone()
    };
    if old.contains(&sid) == draft.add {
        return Err("目标歌曲在其他设备上已变更，请刷新后重试".into());
    }
    if !draft.add && (live != old || live.iter().filter(|n| **n == sid).count() > 1) {
        return Err("云端歌单已变更，已暂停移除。请刷新并重新确认".into());
    }
    Ok(true)
}
fn read_back(id: &str, a: &Session, before: Snapshot) -> Result<provider::Playlist> {
    if before.ids.len() < 1000 || !(0..=300).contains(&qq_time().saturating_sub(before.time)) {
        return provider::songs("ne", id, a);
    }
    let cached = before
        .songs
        .into_iter()
        .filter(|song| song.source == "ne")
        .filter_map(|song| Some((number(&song.id).ok()?, song)))
        .collect();
    let (songs, missing, ids) = netease::playlist_after_edit(number(id)?, &a.secret, cached)?;
    Ok(provider::Playlist {
        songs,
        missing,
        ids,
    })
}

pub fn apply(c: &Mutex<Connection>, a: &Session, id: &str, draft: Edit) -> Result<Value> {
    if draft.uid != a.uid {
        return Err("账号已切换，请刷新后再试".into());
    }
    let sid = number(&draft.song)?;
    if sid.to_string() != draft.song {
        return Err("歌曲编号无效".into());
    }
    let pid = number(id)?;
    let info = item(c, "ne", a, id)?;
    if !info.editable {
        return Err("仅能编辑当前账号的自建歌单和我喜欢".into());
    }
    let before: Snapshot = serde_json::from_value(db::get(&c.lock(), "ne", &a.uid, id)?)
        .map_err(|_| "请先拉取歌单")?;
    a.verify("ne")?;
    let live = netease::playlist_ids(pid, &a.secret)?;
    let changed = check(&before, &live, &draft)?;
    let rows = if changed {
        // One explicit change at a time. Never submit a replacement playlist.
        let outcome = if info.favorites {
            netease::like(sid, draft.add, &a.secret)
        } else {
            netease::edits::change(pid, sid, draft.add, &a.secret)
        };
        let after = read_back(id, a, before)
            .map_err(|_| "未能回读云端，结果未知，请先刷新，避免重复提交")?;
        if after.ids.contains(&sid) != draft.add {
            return Err(outcome
                .err()
                .unwrap_or_else(|| "云端尚未确认改动，请刷新歌单后核实".into()));
        }
        after
    } else {
        read_back(id, a, before)?
    };
    let snapshot = persist(c, "ne", a, id, rows, None)?;
    Ok(json!({"changed":changed,"snapshot":snapshot}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tracks(ids: &[&str]) -> Vec<Track> {
        ids.iter()
            .map(|id| Track {
                id: id.to_string(),
                ..Default::default()
            })
            .collect()
    }
    fn base() -> Snapshot {
        Snapshot::new(&Value::Null, tracks(&["1", "2"]))
    }
    fn op(src: &Snapshot, song: &str, add: bool) -> Edit {
        Edit {
            revision: src.revision.clone(),
            song: song.into(),
            add,
            uid: "42".into(),
        }
    }
    #[test]
    fn adding_keeps_phone_edits() {
        let b = base();
        assert!(check(&b, &[9, 1], &op(&b, "3", true)).unwrap());
        assert!(!check(&b, &[1, 2, 3], &op(&b, "3", true)).unwrap());
    }
    #[test]
    fn unavailable_rows_do_not_block_edits_or_hide_concurrent_changes() {
        let mut b = base();
        b.ids = vec![1, 2];
        b.missing = 1;
        assert!(check(&b, &[1, 2], &op(&b, "3", true)).unwrap());
        assert!(check(&b, &[1, 2], &op(&b, "1", false)).unwrap());
        assert!(check(&b, &[1, 9, 2], &op(&b, "1", false)).is_err());
    }
    #[test]
    fn stale_delete_requires_confirmation() {
        let b = base();
        let d = op(&b, "1", false);
        assert!(check(&b, &[2, 1], &d).is_err());
        assert!(check(&b, &[1, 2], &d).unwrap());
        assert!(!check(&b, &[2], &d).unwrap());
        assert!(check(&base(), &[1, 2], &d).is_err());
    }
    #[test]
    fn expired_reads_cannot_resurrect_snapshots() {
        let mut c = Connection::open_in_memory().unwrap();
        db::init(&c).unwrap();
        let a = Session {
            uid: "42".into(),
            secret: "test".into(),
            ..Default::default()
        };
        db::save(&c, "ne", &a).unwrap();
        db::logout(&mut c, "ne").unwrap();
        let c = Mutex::new(c);
        let rows = provider::Playlist {
            songs: tracks(&["1"]),
            missing: 0,
            ids: vec![1],
        };
        assert!(persist(&c, "ne", &a, "1", rows, Some("")).is_err());
        assert_eq!(db::get(&c.lock(), "ne", "42", "1").unwrap(), Value::Null);
    }
    #[test]
    fn missing_metadata_and_phone_deletions_dont_require_a_directory_refresh() {
        let c = Connection::open_in_memory().unwrap();
        db::init(&c).unwrap();
        let a = Session {
            uid: "42".into(),
            secret: "test".into(),
            ..Default::default()
        };
        db::save(&c, "qq", &a).unwrap();
        db::put(
            &c,
            "qq",
            "42",
            "@lists",
            &json!({"lists":[{"id":"1","count":50}]}),
        )
        .unwrap();
        let c = Mutex::new(c);
        let rows = || provider::Playlist {
            songs: tracks(&["1", "2"]),
            missing: 1,
            ids: vec![],
        };
        let value = persist(&c, "qq", &a, "1", rows(), Some("")).unwrap();
        assert_eq!(value["missing"], 1);
        assert_eq!(value["songs"].as_array().unwrap().len(), 2);
        assert!(persist(&c, "qq", &a, "1", rows(), Some("")).is_err());
        let empty = provider::Playlist {
            songs: vec![],
            missing: 3,
            ids: vec![],
        };
        assert!(persist(&c, "qq", &a, "1", empty, None).is_err());
        assert_eq!(db::get(&c.lock(), "qq", "42", "1").unwrap(), value);
    }
    #[test]
    fn remote_diff() {
        let s = Snapshot::new(&json!(base()), tracks(&["4", "1", "3"]));
        assert_eq!((s.plus, s.minus), (2, 1));
        assert_eq!(s.songs[0].id, "4");
    }
    #[test]
    fn read_only_and_wrong_account_blocked_before_write() {
        let conn = Connection::open_in_memory().unwrap();
        db::init(&conn).unwrap();
        db::put(
            &conn,
            "ne",
            "42",
            "@lists",
            &json!({"lists":[{"id":"1","name":"x","editable":false,"favorites":false,"count":0}]}),
        )
        .unwrap();
        let c = Mutex::new(conn);
        let mut a = Session {
            uid: "42".into(),
            ..Default::default()
        };
        assert!(apply(&c, &a, "1", op(&base(), "3", true))
            .unwrap_err()
            .contains("自建"));
        a.uid = "43".into();
        assert!(apply(&c, &a, "1", op(&base(), "3", true))
            .unwrap_err()
            .contains("切换"));
    }
}
