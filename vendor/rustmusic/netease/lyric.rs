// Adapted from RustMusic for Soundweave. Line-timed LRC only.
//! 网易云行级 LRC 歌词获取。

use super::crypto::weapi_post;

/// 获取歌词（LRC 文本，含逐行时间标签）
/// 歌词文本 + 可选行级翻译（tlyric，标准 LRC）
pub struct LyricText {
    pub lrc: String,
    pub trans: Option<String>,
}

pub fn lyric(id: i64, music_u: Option<&str>) -> Result<Option<LyricText>, String> {
    let music_u = music_u.filter(|s| !s.is_empty());
    let payload = serde_json::json!({
        "id": id.to_string(), "tv": "-1", "lv": "-1",
        "rv": "-1", "kv": "-1", "csrf_token": ""
    })
    .to_string();
    let resp = weapi_post("/weapi/song/lyric", &payload, music_u)?;
    let code = resp.get("code").and_then(|c| c.as_i64()).unwrap_or(0);
    if code != 200 {
        return Err(crate::i18n::pick(
            format!("获取歌词失败（code {code}）"),
            format!("Failed to fetch lyrics (code {code})"),
        ));
    }
    let trans = resp
        .pointer("/tlyric/lyric")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| s.contains('['));
    let lrc = resp
        .pointer("/lrc/lyric")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.trim().is_empty());
    Ok(lrc.map(|lrc| LyricText { lrc, trans }))
}
