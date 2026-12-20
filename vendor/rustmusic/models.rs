// Soundweave changes: omitted upstream tests, kept online search and playlist models, playlist flags.
use serde::{Deserialize, Serialize};
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UserPlaylistMeta {
    pub id: i64,
    pub name: String,
    pub track_count: i64,
    pub owned: bool,
    pub favorites: bool,
}

/// 在线搜索联想建议条目（关键词 / 单曲 / 歌手 / 专辑 / 歌单）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSuggestItem {
    /// "keyword" | "song" | "artist" | "album" | "playlist"
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub cover: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSearchSuggest {
    pub source: String,
    pub keyword: String,
    pub items: Vec<OnlineSuggestItem>,
}

/// 在线搜索：歌手条目（显式携带 source，确保网易云/QQ/酷狗严格隔离不串台）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineArtistItem {
    pub source: String,
    pub id: String,
    pub name: String,
    pub cover: String,
    pub alias: String,
    pub song_count: i64,
    pub album_count: i64,
}

/// 在线搜索：专辑条目（显式携带 source）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlineAlbumItem {
    pub source: String,
    pub id: String,
    pub name: String,
    pub artist: String,
    pub cover: String,
    pub publish_time: String,
    pub song_count: i64,
}

/// 在线搜索：歌单条目（显式携带 source）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OnlinePlaylistItem {
    pub source: String,
    pub id: String,
    pub name: String,
    pub creator: String,
    pub cover: String,
    pub track_count: i64,
    pub play_count: i64,
    pub description: String,
}

/// 清理在线歌词搜索返回的片段：反转义 HTML 实体、移除 <em>/<strong>/<br/> 标签、规整换行
pub fn clean_lyric_snippet(raw: &str) -> String {
    let decoded = raw
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&");
    // 先把 <br> / <br/> / <br /> 转成换行
    let with_nl = decoded
        .replace("<br/>", "\n")
        .replace("<br />", "\n")
        .replace("<br>", "\n")
        .replace("<BR/>", "\n")
        .replace("<BR>", "\n")
        .replace("\\n", "\n");
    // 剥离剩余 HTML 标签（如 <em> / <strong class="keyword"> / <b>）
    let mut plain = String::with_capacity(with_nl.len());
    let mut in_tag = false;
    for ch in with_nl.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    let lines: Vec<String> = plain
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty())
        .take(4)
        .collect();
    lines.join(" / ")
}

