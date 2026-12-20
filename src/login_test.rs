//! Manual diagnostics for a Windows user testing Soundweave.
//! The only file opened is Soundweave's own SQLite store. No account fields are printed.
use crate::{db, service::Service};
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;

fn own_store() -> Connection {
    let path = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap())
        .join("io.soundweave.musiclab")
        .join("library.sqlite3");
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .expect("Cannot open Soundweave's local database")
}

#[test]
#[ignore = "Run after local logout with the official client still signed in."]
fn fresh_after_logout() {
    let clean = Service::new(Connection::open_in_memory().unwrap()).unwrap();
    assert!(clean
        .execute("ne", "account", Value::Null)
        .unwrap()
        .is_null());
    let c = own_store();
    let count: i64 = c
        .query_row("SELECT count(*) FROM sessions WHERE source='ne'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(count, 0, "This check requires voluntary local logout");
    println!("Isolated empty profile and signed-out Soundweave have no active NetEase session");
}

#[test]
#[ignore = "Requires a user-authorized Soundweave session. Read-only account verification."]
fn verify_saved_session() {
    let c = own_store();
    let session = db::load(&c, "ne")
        .unwrap()
        .expect("No saved Soundweave session");
    drop(c);
    session
        .verify("ne")
        .map_err(crate::service::public_error)
        .unwrap();
    println!("Separate process with Soundweave session: NetEase confirmed the same user without another scan");
}
