use crate::{Result, Session};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::ptr::{null, null_mut};
use windows_sys::Win32::{Foundation::LocalFree, Security::Cryptography::*};

pub fn init(c: &Connection) -> Result<()> {
    c.execute_batch(
        "PRAGMA busy_timeout=3000;
        PRAGMA secure_delete=ON;
         CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY,v TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS local_folders(path TEXT PRIMARY KEY, added_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS local_tracks(
            id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, folder TEXT NOT NULL, mtime INTEGER NOT NULL,
            size INTEGER NOT NULL, title TEXT NOT NULL, artist TEXT NOT NULL, album TEXT NOT NULL,
            ms INTEGER NOT NULL, format TEXT NOT NULL, kbps INTEGER NOT NULL, has_cover INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS local_folder_idx ON local_tracks(folder);
         CREATE TABLE IF NOT EXISTS loudness_cache(key TEXT PRIMARY KEY,lufs REAL,peak REAL,updated_at INTEGER);
        CREATE TABLE IF NOT EXISTS sessions (source TEXT PRIMARY KEY,secret BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS library (source TEXT,uid TEXT,item TEXT,body TEXT NOT NULL,
          PRIMARY KEY(source,uid,item));",
    )
    .map_err(fail)
}
fn fail(_: rusqlite::Error) -> String {
    "本机数据库读写失败，请检查磁盘空间和权限".into()
}
pub fn get_setting(c: &Connection, k: &str) -> Option<String> {
    c.query_row("SELECT v FROM settings WHERE k=?1", [k], |r| r.get(0))
        .optional()
        .ok()
        .flatten()
}
pub fn set_setting(c: &Connection, k: &str, v: &str) {
    let _ = c.execute("INSERT OR REPLACE INTO settings VALUES(?1,?2)", [k, v]);
}

// The DPAPI scope is the current Windows user. No machine-wide flag or plain fallback.
fn protect(input: &mut [u8], seal: bool) -> Result<Vec<u8>> {
    if input.is_empty() || input.len() > 1024 * 1024 {
        return Err("本机会话大小异常".into());
    }
    let data = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_mut_ptr(),
    };
    let mut result = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: data outlives the synchronous OS call. The OS owns the output allocation
    // until we copy it and release it using LocalFree. No output on failure is read.
    unsafe {
        let ok = if seal {
            CryptProtectData(
                &data,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        } else {
            CryptUnprotectData(
                &data,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        };
        if ok == 0 || result.pbData.is_null() {
            return Err("Windows 无法保护或还原此会话，请在原 Windows 账户下重试或重新扫码".into());
        }
        let buf = std::slice::from_raw_parts_mut(result.pbData, result.cbData as usize);
        let out = buf.to_vec();
        buf.fill(0);
        LocalFree(result.pbData.cast());
        Ok(out)
    }
}

pub fn save(c: &Connection, s: &str, account: &Session) -> Result<()> {
    let mut plain = serde_json::to_vec(account).map_err(|_| "会话编码失败")?;
    let blob = protect(&mut plain, true);
    plain.fill(0);
    c.execute(
        "INSERT OR REPLACE INTO sessions VALUES (?1,?2)",
        params![s, blob?],
    )
    .map_err(fail)?;
    Ok(())
}
pub fn load(c: &Connection, s: &str) -> Result<Option<Session>> {
    let row: Option<Vec<u8>> = c
        .query_row("SELECT secret FROM sessions WHERE source=?1", [s], |r| {
            r.get(0)
        })
        .optional()
        .map_err(fail)?;
    let Some(mut blob) = row else { return Ok(None) };
    let mut plain = protect(&mut blob, false)?;
    let decoded =
        serde_json::from_slice(&plain).map_err(|_| "本机会话不可用，请重新扫码".to_string());
    plain.fill(0);
    decoded.map(Some)
}
pub fn ensure_current(c: &Connection, s: &str, account: &Session) -> Result<()> {
    if load(c, s)?.is_some_and(|now| now.uid == account.uid && now.secret == account.secret) {
        Ok(())
    } else {
        Err("账号已变更，请重新同步".into())
    }
}

pub fn logout(c: &mut Connection, s: &str) -> Result<()> {
    let t = c.transaction().map_err(fail)?;
    t.execute("DELETE FROM sessions WHERE source=?1", [s])
        .map_err(fail)?;
    t.execute("DELETE FROM library WHERE source=?1", [s])
        .map_err(fail)?;
    t.commit().map_err(fail)
}
pub fn put(c: &Connection, s: &str, uid: &str, key: &str, data: &Value) -> Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO library VALUES(?1,?2,?3,?4)",
        params![s, uid, key, data.to_string()],
    )
    .map_err(fail)?;
    Ok(())
}
pub fn get(c: &Connection, s: &str, uid: &str, key: &str) -> Result<Value> {
    let raw: Option<String> = c
        .query_row(
            "SELECT body FROM library WHERE source=?1 AND uid=?2 AND item=?3",
            params![s, uid, key],
            |r| r.get(0),
        )
        .optional()
        .map_err(fail)?;
    match raw {
        Some(data) => serde_json::from_str(&data).map_err(|_| "本地快照已损坏，请刷新".into()),
        None => Ok(Value::Null),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn windows_vault_survives_reopen_and_logout() {
        let file =
            std::env::temp_dir().join(format!("soundweave-test-{}.sqlite", rand::random::<u64>()));
        let s = Session {
            uid: "42".into(),
            secret: "unit-test-protected-string".into(),
            ..Default::default()
        };
        {
            let c = Connection::open(&file).unwrap();
            init(&c).unwrap();
            save(&c, "ne", &s).unwrap();
            put(&c, "ne", "42", "100", &json!(["A"])).unwrap();
            put(&c, "qq", "42", "100", &json!(["B"])).unwrap();
        }
        assert!(!String::from_utf8_lossy(&std::fs::read(&file).unwrap()).contains(&s.secret));
        let mut c = Connection::open(&file).unwrap();
        assert_eq!(load(&c, "ne").unwrap().unwrap().secret, s.secret);
        assert_eq!(get(&c, "ne", "42", "100").unwrap(), json!(["A"]));
        assert_eq!(get(&c, "ne", "43", "100").unwrap(), Value::Null);
        logout(&mut c, "ne").unwrap();
        assert!(load(&c, "ne").unwrap().is_none());
        assert_eq!(get(&c, "ne", "42", "100").unwrap(), Value::Null);
        assert_eq!(get(&c, "qq", "42", "100").unwrap(), json!(["B"]));
        drop(c);
        std::fs::remove_file(file).unwrap();
    }
    #[test]
    fn corrupt_blob_is_not_a_session() {
        assert!(protect(&mut [4; 24], false).is_err());
    }
    #[test]
    fn second_process_restores_its_own_fixture() {
        let flag = "SOUNDWEAVE_TEST_RUN";
        let run = std::env::var(flag)
            .ok()
            .and_then(|v| v.parse::<u128>().ok());
        let id = run.unwrap_or_else(rand::random);
        let file = std::env::temp_dir().join(format!("sw-restart-{id}.sqlite"));
        if run.is_some() {
            let api = crate::service::Service::new(Connection::open(file).unwrap()).unwrap();
            let v = api.execute("ne", "account", Value::Null).unwrap();
            assert_eq!(v["account"]["nickname"], "fixture");
            assert_eq!(v["directory"]["lists"][0]["name"], "demo");
            return;
        }
        {
            let c = Connection::open(&file).unwrap();
            init(&c).unwrap();
            save(
                &c,
                "ne",
                &Session {
                    uid: "100".into(),
                    nickname: "fixture".into(),
                    secret: "sample".into(),
                    ..Default::default()
                },
            )
            .unwrap();
            put(
                &c,
                "ne",
                "100",
                "@lists",
                &json!({"lists":[{"name":"demo"}]}),
            )
            .unwrap();
        }
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "db::tests::second_process_restores_its_own_fixture",
            ])
            .env(flag, id.to_string())
            .output()
            .unwrap();
        std::fs::remove_file(file).unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stdout)
        );
    }
}
