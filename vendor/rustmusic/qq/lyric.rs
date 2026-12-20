// Adapted from RustMusic for Soundweave. Line-timed LRC only.
//! 歌词（LRC，匿名可用）。

use super::url::*;
use super::*;

// ---------- 歌词（匿名可用，返回 base64 编码的 LRC） ----------

/// 歌词 + 官方翻译（都是 base64 的 LRC；trans 可能为空）
pub struct LyricTrans {
    pub lrc: String,
    pub trans: Option<String>,
}

fn decode_b64_lrc(v: &serde_json::Value) -> Option<String> {
    let b64 = v.as_str().filter(|s| !s.is_empty())?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    let s = String::from_utf8_lossy(&bytes).into_owned();
    let s = s.trim_start_matches('\u{feff}').trim().to_string();
    (!s.is_empty()).then_some(s)
}

pub fn lyric(songmid: &str) -> Result<Option<LyricTrans>, String> {
    let url = format!(
        "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid={}&g_tk=5381&format=json",
        form_encode(songmid)
    );
    let text = plain_get(&url, "https://y.qq.com/")?;
    let resp: serde_json::Value = serde_json::from_str(&text).map_err(|e| {
        format!(
            "{}: {e}",
            crate::i18n::pick("歌词解析失败", "Failed to parse lyrics")
        )
    })?;
    let lrc = resp.get("lyric").and_then(decode_b64_lrc);
    // 响应里的 trans 字段是官方翻译（同为 base64 LRC）——此前被直接丢弃
    let trans = resp.get("trans").and_then(decode_b64_lrc);
    Ok(lrc.map(|lrc| LyricTrans { lrc, trans }))
}
