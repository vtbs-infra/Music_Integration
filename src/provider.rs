use crate::{kugou, netease, qq, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Instant;

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Session {
    pub uid: String,
    pub nickname: String,
    pub secret: String,
    pub encrypted_id: String,
    pub qq: Option<qq::QqSession>,
}
impl Session {
    pub fn summary(&self) -> Value {
        json!({"nickname":self.nickname, "uid":self.uid})
    }
    pub fn refresh(&mut self, force: bool) -> Result<bool> {
        let Some(old) = self.qq.as_ref() else {
            return if force {
                Err("QQ 音乐会话需要重新扫码".into())
            } else {
                Ok(false)
            };
        };
        if !force && !old.needs_proactive_refresh(qq::now_secs()) {
            return Ok(false);
        }
        match qq::refresh_session(old) {
            Ok(new) if new.musicid == self.uid && new.is_valid() => {
                self.secret = new.musickey.clone();
                self.qq = Some(new);
                Ok(true)
            }
            Err(qq::RefreshError::Transient(_)) if !force && !old.is_expired_at(qq::now_secs()) => {
                Ok(false)
            }
            Err(qq::RefreshError::Transient(_)) => Err("QQ 音乐续期暂时失败，请稍后重试".into()),
            _ => Err("QQ 音乐会话需要重新扫码".into()),
        }
    }
    pub fn verify(&self, s: &str) -> Result<()> {
        match s {
            "ne" if netease::resolve_uid(&self.secret)?.to_string() != self.uid => {
                Err("当前账号不匹配，请重新扫码".into())
            }
            "qq" if qq::check_session_expired(&self.uid, &self.secret) == Some(true) => {
                Err("QQ 音乐登录已过期，请重新扫码".into())
            }
            _ => Ok(()),
        }
    }
}

#[derive(Clone)]
pub struct Pending {
    key: String,
    pub nonce: String,
    wx: bool,
    started: Instant,
}
pub fn start(s: &str, wx: bool) -> Result<(Pending, Value)> {
    let (key, image) = match s {
        "ne" => netease::qr_create()?,
        "qq" if wx => {
            let item = qq::wx_qr_create()?;
            (item.uuid, item.qr)
        }
        "qq" => qq::qr_create()?,
        "kg" => kugou::qr_create()?,
        _ => return Err("平台不存在".into()),
    };
    let image = if image.starts_with("data:image/png;base64,")
        || image.starts_with("data:image/jpeg;base64,")
        || image.starts_with("data:image/jpg;base64,")
    {
        image
    } else if !image.is_empty()
        && image
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"+/=".contains(&c))
    {
        format!("data:image/png;base64,{image}")
    } else {
        return Err("平台没有返回可识别的二维码，请稍后再试".into());
    };
    let nonce = format!("{:x}", rand::random::<u128>());
    Ok((
        Pending {
            key,
            nonce: nonce.clone(),
            wx,
            started: Instant::now(),
        },
        json!({"image":image,"nonce":nonce}),
    ))
}

impl Pending {
    pub fn poll(&self, s: &str) -> Result<(String, Option<Session>)> {
        if self.started.elapsed().as_secs() > 175 {
            return Ok(("expired".into(), None));
        }
        let mut a = Session::default();
        let status = match s {
            "ne" => {
                let r = netease::qr_check(&self.key)?;
                a.secret = r.music_u.unwrap_or_default();
                if r.status == "success" && !a.secret.is_empty() {
                    let id = match r.user_id {
                        Some(id) if id > 0 => id,
                        _ => netease::resolve_uid(&a.secret)?,
                    };
                    a.uid = id.to_string();
                }
                a.nickname = r.nickname.unwrap_or_default();
                r.status
            }
            "qq" => {
                let r = if self.wx {
                    qq::wx_qr_check(&self.key)?
                } else {
                    qq::qr_check(&self.key)?
                };
                a.uid = r.musicid.unwrap_or_default();
                a.secret = r.musickey.unwrap_or_default();
                a.nickname = r.nickname.unwrap_or_default();
                a.encrypted_id = r.encrypt_uin.unwrap_or_default();
                a.qq = r.session;
                r.status
            }
            "kg" => {
                let r = kugou::qr_check(&self.key)?;
                a.uid = r.userid.unwrap_or_default();
                a.secret = r.token.unwrap_or_default();
                a.nickname = r.nickname.unwrap_or_default();
                r.status
            }
            _ => return Err("平台不存在".into()),
        };
        if status != "success" {
            return Ok((status, None));
        }
        if a.uid.is_empty() || a.uid == "0" || a.secret.is_empty() {
            return Err("授权信息不完整，请重新扫码".into());
        }
        Ok((status, Some(a)))
    }
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct List {
    pub id: String,
    pub name: String,
    pub count: i64,
    pub editable: bool,
    pub favorites: bool,
}
pub fn number(id: &str) -> Result<i64> {
    id.parse::<i64>()
        .ok()
        .filter(|x| *x > 0)
        .ok_or_else(|| "无效的歌曲或歌单编号".into())
}
pub fn lists(s: &str, a: &Session) -> Result<Vec<List>> {
    a.verify(s)?;
    let rows = match s {
        "ne" => netease::user_playlists(number(&a.uid)?, &a.secret)?,
        "qq" => qq::user_playlists(&a.uid, &a.secret)?,
        "kg" => {
            return Ok(kugou::user_playlists(&a.secret, &a.uid)?
                .into_iter()
                .map(|p| List {
                    id: p.id,
                    name: p.name,
                    count: p.track_count,
                    editable: false,
                    favorites: false,
                })
                .collect())
        }
        _ => return Err("不支持的平台".into()),
    };
    Ok(rows
        .into_iter()
        .map(|p| List {
            id: p.id.to_string(),
            name: p.name,
            count: p.track_count,
            editable: s == "ne" && p.owned,
            favorites: p.favorites,
        })
        .collect())
}

#[derive(Serialize, Deserialize, Clone, Default, Debug)]
#[serde(default)]
pub struct Track {
    pub source: String,
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub collection: String,
    pub singer: String,
    pub cover: String,
    pub ms: u64,
    pub vip: bool,
    pub media: String,
    pub album_id: u64,
    pub audio_id: u64,
    pub hq: String,
    pub sq: String,
    pub hi: String,
}
impl From<netease::NetSong> for Track {
    fn from(t: netease::NetSong) -> Self {
        Self {
            source: "ne".into(),
            id: t.id.to_string(),
            artist: t.artist_str(),
            album: t.album_name(),
            cover: t.cover_url().unwrap_or_default(),
            ms: t.duration_ms().max(0) as u64,
            vip: matches!(t.fee, 1 | 4),
            collection: t
                .al
                .id
                .or_else(|| t.al_legacy["id"].as_i64())
                .filter(|n| *n > 0)
                .map(|n| n.to_string())
                .unwrap_or_default(),
            singer: t
                .ar
                .first()
                .or_else(|| t.ar_legacy.first())
                .and_then(|v| v.id)
                .filter(|n| *n > 0)
                .map(|n| n.to_string())
                .unwrap_or_default(),
            title: t.name,
            ..Default::default()
        }
    }
}
impl From<qq::QqSong> for Track {
    fn from(t: qq::QqSong) -> Self {
        let cover = if t.album_mid.is_empty() {
            String::new()
        } else {
            format!(
                "https://y.gtimg.cn/music/photo_new/T002R300x300M000{}.jpg",
                t.album_mid
            )
        };
        Self {
            source: "qq".into(),
            id: t.id,
            title: t.name,
            artist: t.singer,
            album: t.album,
            cover,
            media: t.media_mid,
            singer: t.singer_mid,
            collection: t.album_mid,
            ms: t.duration_ms,
            vip: t.vip,
            ..Default::default()
        }
    }
}
impl From<kugou::KgSong> for Track {
    fn from(t: kugou::KgSong) -> Self {
        Self {
            source: "kg".into(),
            id: t.id,
            title: t.name,
            artist: t.singer,
            album: t.album,
            cover: t.cover,
            ms: t.duration_ms,
            vip: t.vip,
            album_id: t.album_id,
            singer: t.singer_id,
            collection: if t.album_id > 0 {
                t.album_id.to_string()
            } else {
                String::new()
            },
            audio_id: t.album_audio_id,
            hq: t.hq_hash,
            sq: t.sq_hash,
            hi: t.super_hash,
            ..Default::default()
        }
    }
}
fn tracks<T: Into<Track>>(rows: Vec<T>) -> Vec<Track> {
    rows.into_iter().map(Into::into).collect()
}

// Count unfiltered records, independently of the cached playlist directory.
#[derive(Default)]
pub struct Pages {
    seen: std::collections::HashSet<u64>,
    raw: usize,
    expected: usize,
}
impl Pages {
    pub fn push(
        &mut self,
        rows: &[Value],
        size: usize,
        count: Option<u64>,
        more: Option<bool>,
    ) -> Result<bool> {
        use std::hash::{Hash, Hasher};
        self.expected = self.expected.max(count.unwrap_or(0) as usize);
        self.raw += rows.len();
        let mut hash = std::collections::hash_map::DefaultHasher::new();
        rows.hash(&mut hash);
        if !self.seen.insert(hash.finish()) || self.raw > 100_000 {
            return Err("平台分页未继续前进，已保留上次快照".into());
        }
        let terminal = rows.len() < size || more == Some(false);
        if (rows.len() < size && more == Some(true))
            || (terminal && self.expected >= self.raw + size)
            || (rows.is_empty() && self.expected > self.raw && more != Some(false))
        {
            return Err("平台返回的歌单被截断，已保留上次快照".into());
        }
        Ok(rows.len() == size
            && more != Some(false)
            && (self.expected == 0 || self.raw != self.expected || more == Some(true)))
    }
    pub fn has_more(data: &Value) -> Option<bool> {
        let flag = data.get("has_more").or_else(|| data.get("hasMore"))?;
        flag.as_bool().or_else(|| flag.as_u64().map(|n| n > 0))
    }

    pub fn total(&self) -> usize {
        self.raw.max(self.expected)
    }
}

pub struct Playlist {
    pub songs: Vec<Track>,
    pub missing: usize,
    pub ids: Vec<i64>,
}
pub fn songs(s: &str, id: &str, a: &Session) -> Result<Playlist> {
    let (songs, total) = match s {
        "ne" => {
            let (rows, missing, ids) = netease::playlist_detail(number(id)?, &a.secret)?;
            return Ok(Playlist {
                songs: tracks(rows),
                missing,
                ids,
            });
        }
        "qq" => {
            let (rows, count) = qq::playlist_tracks(
                number(id)?,
                &a.uid,
                &a.secret,
                &qq::encrypt_uin_of(&a.uid, &a.encrypted_id),
            )?;
            (tracks(rows), count)
        }
        "kg" => {
            let p = kugou::playlist_tracks(id)?;
            (tracks(p.songs), p.total_count.max(0) as usize)
        }
        _ => return Err("不支持的平台".into()),
    };
    Ok(Playlist {
        missing: total.saturating_sub(songs.len()),
        songs,
        ids: vec![],
    })
}
pub fn search(s: &str, keyword: &str, page: i64) -> Result<Vec<Track>> {
    let q = keyword.trim();
    if q.is_empty() || q.chars().count() > 90 {
        return Err("请输入 1 到 90 个字符".into());
    }
    Ok(match s {
        "ne" => tracks(netease::search(q, 30, (page - 1) * 30, None)?.songs),
        "qq" => tracks(qq::search(q, 30, page)?),
        "kg" => tracks(kugou::search(q, page)?),
        _ => return Err("不支持的平台".into()),
    })
}
pub fn browse(s: &str, action: &str, id: &str, q: &str, page: i64) -> Result<Value> {
    if q.chars().count() > 90
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err("浏览参数无效".into());
    }
    match action {
        "search" => return Ok(json!(search(s, q, page)?)),
        "suggest" => {
            return Ok(json!(
                match s {
                    "ne" => netease::search_suggest(q, None)?,
                    "qq" => qq::search_suggest(q)?,
                    _ => kugou::search_suggest(q)?,
                }
                .items
            ))
        }
        "charts" => {
            return Ok(match s {
                "ne" => {
                    json!([{"id":3778678,"name":"热歌榜"},{"id":3779629,"name":"新歌榜"},{"id":19723756,"name":"飙升榜"},{"id":2884035,"name":"原创榜"}])
                }
                "qq" => json!(qq::toplists()?
                    .into_iter()
                    .map(|v| json!({"id":v.id,"name":v.title}))
                    .collect::<Vec<_>>()),
                _ => json!(kugou::toplists()?),
            })
        }
        "chart" => return Ok(json!(chart(s, id)?)),
        _ if id.is_empty() => return Err("缺少曲目或专辑编号".into()),
        "lyrics" => {
            let (lrc, trans) = match s {
                "ne" => netease::lyric(number(id)?, None)?.map(|l| (l.lrc, l.trans)),
                "qq" => qq::lyric(id)?.map(|l| (l.lrc, l.trans)),
                _ => kugou::lyric(id)?.map(|l| (l, None)),
            }
            .unwrap_or_default();
            return Ok(json!({"lrc":lrc, "trans":trans}));
        }
        _ => (),
    }
    let songs = match (s, action) {
        ("ne", "artist") => tracks(netease::artist_tracks(number(id)?, None)?.songs),
        ("ne", "album") => tracks(netease::album_tracks(number(id)?, None)?.songs),
        ("qq", "artist") => tracks(qq::singer_tracks(id, page)?.songs),
        ("qq", "album") => tracks(qq::album_tracks(id)?.songs),
        ("kg", "artist") => tracks(kugou::singer_tracks(number(id)? as u64, page)?.songs),
        ("kg", "album") => tracks(kugou::album_tracks(number(id)? as u64, page)?.songs),
        _ => return Err("不支持的浏览类型".into()),
    };
    Ok(json!(songs))
}
pub fn chart(s: &str, id: &str) -> Result<Vec<Track>> {
    let chart_id = if !id.is_empty() {
        number(id)?
    } else {
        match s {
            "ne" => 3778678,
            "qq" => 26,
            _ => 8888,
        }
    };
    let mut l = match s {
        "ne" => tracks(netease::playlist_tracks(chart_id, "")?),
        "qq" => tracks(qq::toplist_tracks(chart_id, 1)?),
        "kg" => tracks(kugou::toplist_tracks(chart_id, 1)?),
        _ => return Err("不支持的平台".into()),
    };
    l.truncate(50);
    Ok(l)
}
pub fn stream(s: &str, t: &Track, quality: &str, a: &Session) -> Result<Value> {
    if s != t.source
        || ![
            "standard", "high", "lossless", "hires", "enhanced", "atmos", "master",
        ]
        .contains(&quality)
        || [&t.id, &t.media, &t.hq, &t.sq, &t.hi].iter().any(|key| {
            key.len() > 128
                || !key
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
        })
        || t.id.is_empty()
    {
        return Err("曲目信息或音质无效".into());
    }
    if t.vip && a.secret.is_empty() {
        return Err("该曲目标为会员歌曲，请先登录对应平台".into());
    }
    let quality = match (s, quality) {
        ("ne", "master") => "jymaster",
        ("ne", "atmos") => "sky",
        ("ne", "enhanced") => "jyeffect",
        ("qq", "enhanced") => "atmos_2",
        ("kg", "master") => "viper_tape",
        ("kg", "atmos") => "viper_atmos",
        ("kg", "enhanced") => "viper_clear",
        _ => quality,
    };
    let (raw, format, actual, kbps) = match s {
        "ne" => {
            let (url, br, ext, level) =
                netease::song_url(number(&t.id)?, Some(&a.secret), quality)?
                    .ok_or("当前账号无可用音源")?;
            (url, ext, level, br)
        }
        "qq" => {
            let (url, ext, label) =
                qq::song_url(&t.id, &t.media, &a.uid, &a.secret, quality, t.vip)?;
            (url, ext, label.to_string(), 0)
        }
        "kg" => {
            let (url, ext, level) = kugou::song_url(
                &t.id, t.audio_id, t.album_id, &t.hq, &t.sq, &t.hi, t.vip, &a.secret, &a.uid,
                quality,
            )?;
            (url, ext, level, 0)
        }
        _ => return Err("不支持的平台".into()),
    };
    let mut uri = url::Url::parse(&raw).map_err(|_| "播放地址无效")?;
    if uri.scheme() == "http" {
        uri.set_scheme("https")
            .map_err(|_| "无法使用加密播放地址")?
    }
    if uri.scheme() != "https"
        || uri.host_str().is_none()
        || !uri.username().is_empty()
        || uri.password().is_some()
    {
        return Err("平台未提供安全的播放地址".into());
    }
    Ok(
        json!({"url":uri.as_str(),"format":format,"actual":actual,"kbps":kbps,"authorized":!a.uid.is_empty()}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paged_playlist_preserves_invisible_rows_and_rejects_loops() {
        let mut pages = Pages::default();
        for n in 0..23 {
            let rows = (0..90).map(|i| json!({"id":90*n+i})).collect::<Vec<_>>();
            assert!(pages.push(&rows, 90, None, None).unwrap());
        }
        assert!(!pages.push(&[json!({})], 90, None, None).unwrap());
        assert_eq!(pages.total(), 2071);
        let mut p = Pages::default();
        assert!(p.push(&[json!(1), json!(2)], 2, None, None).unwrap());
        assert!(p.push(&[json!(1), json!(2)], 2, None, None).is_err());
        assert!(Pages::default()
            .push(&[json!(1)], 100, Some(450), None)
            .is_err());
        assert!(Pages::default()
            .push(&[json!(1)], 100, None, Some(true))
            .is_err());
    }
    #[test]
    fn placeholder_ids_do_not_open_invalid_artist_or_album_pages() {
        let song: netease::NetSong = serde_json::from_value(json!({
            "id":42,"name":"placeholder","ar":[{"id":0,"name":"anonymous"}],"al":{"id":-1,"name":"demo"}
        })).unwrap();
        let track = Track::from(song);
        assert!(track.singer.is_empty() && track.collection.is_empty());
    }
    #[test]
    fn digital_albums_are_paid() {
        let song: netease::NetSong =
            serde_json::from_value(json!({"id":42,"name":"album","fee":4})).unwrap();
        assert!(Track::from(song).vip);
    }
}
