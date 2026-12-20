// Additional operation for a user's own ordinary playlist. Liked songs use upstream's like().
use super::crypto::weapi_post;

pub fn change(pid: i64, id: i64, adding: bool, session: &str) -> Result<(), String> {
    let payload = serde_json::json!({
        "op": if adding {"add"} else {"del"}, "pid":pid.to_string(),
        "trackIds":format!("[{id}]"),"imme":"true","csrf_token":""
    });
    let reply = weapi_post(
        "/weapi/playlist/manipulate/tracks",
        &payload.to_string(),
        Some(session),
    )?;
    match reply["code"].as_i64() {
        Some(200) => Ok(()),
        Some(301 | 302) => Err("登录已过期，请重新扫码".into()),
        Some(502) => Err("歌曲可能已存在或已被移除，请刷新".into()),
        Some(n) => Err(format!("云端未接受歌单操作（{n}），请刷新后确认")),
        None => Err("未收到有效回执，请刷新歌单确认".into()),
    }
}
