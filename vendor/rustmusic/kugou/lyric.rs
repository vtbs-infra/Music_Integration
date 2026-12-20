// Adapted from RustMusic for Soundweave. Line-timed LRC only.
//! 酷狗行级歌词
use super::*;
use base64::Engine;
pub fn lyric(hash: &str) -> Result<Option<String>, String> {
    let search_url = format!(
        "https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=&duration=&hash={}",
        form_encode(hash)
    );
    let text = get_text(&search_url, "https://krcs.kugou.com/", UA)?;
    let v = parse_json(
        &text,
        crate::i18n::pick("酷狗歌词检索", "KuGou lyric search"),
    )?;
    let cand = v
        .pointer("/candidates/0")
        .cloned()
        .ok_or_else(|| "no candidates".to_string());
    let (id, accesskey) = match cand {
        Ok(c) => (
            c.get("id")
                .and_then(|x| {
                    x.as_str()
                        .map(|s| s.to_string())
                        .or_else(|| x.as_i64().map(|n| n.to_string()))
                })
                .unwrap_or_default(),
            c.get("accesskey")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string(),
        ),
        Err(_) => return Ok(None),
    };
    if id.is_empty() {
        return Ok(None);
    }

    let id = form_encode(&id);
    let accesskey = form_encode(&accesskey);
    // LRC 行级
    let dl_url = format!(
        "https://krcs.kugou.com/download?ver=1&client=pc&fmt=lrc&charset=utf8&id={id}&accesskey={accesskey}"
    );
    let text = get_text(&dl_url, "https://krcs.kugou.com/", UA)?;
    let v = parse_json(
        &text,
        crate::i18n::pick("酷狗歌词下载", "KuGou lyric download"),
    )?;
    let content = v
        .get("content")
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string();
    if content.is_empty() {
        return Ok(None);
    }
    // content 为 base64（UTF-8 文本，可能带 BOM）；解不开时退回原文
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(content.as_bytes())
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .unwrap_or(content);
    let trimmed = decoded.trim_start_matches('\u{feff}').trim().to_string();
    if trimmed.is_empty() {
        Ok(None)
    } else {
        Ok(Some(trimmed))
    }
}
