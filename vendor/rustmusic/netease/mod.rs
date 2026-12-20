// Soundweave changes: omitted upstream tests, LRC only, omitted discovery, playlist editing extension, unused attributes.
//! 网易云音乐接口客户端（eapi / weapi 协议）。
//!
//! 仅以官方客户端同款协议访问音乐平台：搜索与播放链接获取按用户账号自身
//! 权益进行（未登录可播放免费曲目，登录后按其会员权益），不包含任何绕过
//! 付费/版权限制的功能。

mod crypto;
mod login;
mod models;
mod playlists;
#[path = "../../../src/edits.rs"] pub mod edits;
mod lyric;
pub use lyric::lyric;
mod search;
mod url;

pub use login::{qr_check, qr_create, QrCheckResult};
pub use models::{
    NetAlbum, NetArtist, NetCollectionDetail, NetLyricItem, NetSearchResult, NetSong,
    NetTypedSearchResult,
};
pub use playlists::{
    public_playlist, track_detail,
    like, like_list, playlist_after_edit, playlist_detail, playlist_ids, playlist_tracks,
    playlist_tracks_cached, resolve_uid, user_playlists,
};
pub use search::{album_tracks, artist_page, artist_tracks, search, search_suggest, search_typed};
pub use url::song_url;

