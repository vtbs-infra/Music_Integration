use crate::{db, kugou, netease, qq, Result};
use parking_lot::Mutex;
use rusqlite::Connection;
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
    pub fn refresh(&mut self, c: &Mutex<Connection>) -> Result<()> {
        let Some(old) = self.qq.as_ref() else {
            return Ok(());
        };
        if !old.needs_proactive_refresh(qq::now_secs()) {
            return Ok(());
        }
        match qq::refresh_session(old) {
            Ok(new) if new.musicid == self.uid && new.is_valid() => {
                self.secret = new.musickey.clone();
                self.qq = Some(new);
                db::save(&c.lock(), "qq", self)
            }
            Err(qq::RefreshError::Transient(_)) if !old.is_expired_at(qq::now_secs()) => Ok(()),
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
            vip: t.fee == 1,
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

pub fn songs(s: &str, id: &str, a: &Session) -> Result<Vec<Track>> {
    Ok(match s {
        "ne" => tracks(netease::playlist_tracks(number(id)?, &a.secret)?),
        "qq" => tracks(qq::playlist_tracks(
            number(id)?,
            &a.uid,
            &a.secret,
            &qq::encrypt_uin_of(&a.uid, &a.encrypted_id),
        )?),
        "kg" => {
            let p = kugou::playlist_tracks(id)?;
            if p.total_count > p.songs.len() as i64 {
                return Err("酷狗返回的歌单不完整，已保留上次快照".into());
            }
            tracks(p.songs)
        }
        _ => return Err("不支持的平台".into()),
    })
}
pub fn search(s: &str, keyword: &str, a: &Session) -> Result<Vec<Track>> {
    let q = keyword.trim();
    if q.is_empty() || q.chars().count() > 90 {
        return Err("请输入 1 到 90 个字符".into());
    }
    Ok(match s {
        "ne" => tracks(
            netease::search(
                q,
                30,
                0,
                Some(a.secret.as_str()).filter(|_| !a.secret.is_empty()),
            )?
            .songs,
        ),
        "qq" => tracks(qq::search(q, 30, 1)?),
        "kg" => tracks(kugou::search(q, 1)?),
        _ => return Err("不支持的平台".into()),
    })
}
pub fn chart(s: &str) -> Result<Vec<Track>> {
    let mut l = match s {
        "ne" => tracks(netease::playlist_tracks(3778678, "")?),
        "qq" => tracks(qq::toplist_tracks(26, 1)?),
        "kg" => tracks(kugou::toplist_tracks(8888, 1)?),
        _ => return Err("不支持的平台".into()),
    };
    l.truncate(50);
    Ok(l)
}
pub fn stream(s: &str, t: &Track, quality: &str, a: &Session) -> Result<Value> {
    if s != t.source
        || !["standard", "high", "lossless", "hires"].contains(&quality)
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
    if t.vip && s == "ne" {
        a.verify(s)?;
    }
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
