use crate::{service::Service, Result};
use lofty::{
    file::{AudioFile, TaggedFileExt},
    tag::{Accessor, ItemKey},
};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    os::windows::{ffi::OsStrExt, fs::MetadataExt},
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::Manager;

const FAIL: &str = "本地曲库操作失败，请检查文件权限";
const MISSING: &str = "本地文件已移动或未授权，请重新扫描音乐文件夹";
fn id(p: &Path) -> String {
    let hash = ring::digest::digest(&ring::digest::SHA256, p.to_string_lossy().as_bytes());
    hex::encode(&hash.as_ref()[..8])
}
fn format(p: &Path) -> Option<String> {
    let ext = p.extension()?.to_str()?.to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "mp3" | "flac" | "m4a" | "ogg" | "oga" | "wav" | "aac" | "mp4" | "alac"
    )
    .then(|| ext.to_uppercase())
}
// Name surrogates redirect path traversal (symlinks, junctions, mounts).
// Cloud placeholders can also be reparse points without redirecting the path.
fn redirects_name(tag: u32) -> bool {
    tag & 0x2000_0000 != 0
}
fn redirected(p: &Path, meta: &fs::Metadata) -> std::io::Result<bool> {
    use windows_sys::Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        Storage::FileSystem::{
            FindClose, FindFirstFileW, FILE_ATTRIBUTE_REPARSE_POINT, WIN32_FIND_DATAW,
        },
    };
    if meta.file_type().is_symlink() {
        return Ok(true);
    }
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return Ok(false);
    }
    let wide = p
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    // SAFETY: null-terminated concrete directory entry, result initialized on success.
    unsafe {
        let mut data: WIN32_FIND_DATAW = std::mem::zeroed();
        let handle = FindFirstFileW(wide.as_ptr(), &mut data);
        if handle == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error());
        }
        FindClose(handle);
        Ok(redirects_name(data.dwReserved0))
    }
}
fn confined(root: &Path, p: &Path) -> Result<PathBuf> {
    let path = p.canonicalize().map_err(|_| MISSING)?;
    if path == p && path.starts_with(root) && path.is_file() {
        Ok(path)
    } else {
        Err(MISSING.into())
    }
}
pub fn path(s: &Service, key: &str) -> Result<PathBuf> {
    if key.len() != 16
        || !key
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    {
        return Err(MISSING.into());
    }
    let (file,root):(String,String)=s.c.lock().query_row(
        "SELECT t.path, t.folder FROM local_tracks t JOIN local_folders f ON t.folder=f.path WHERE t.id=?",[key],
        |r|Ok((r.get(0)?,r.get(1)?))).map_err(|_|MISSING)?;
    let p = Path::new(&file);
    if id(p) != key || format(p).is_none() {
        return Err(MISSING.into());
    }
    confined(Path::new(&root), p)
}
pub fn fingerprint(s: &Service, key: &str) -> Result<String> {
    let m = path(s, key)?.metadata().map_err(|_| MISSING)?;
    Ok(format!("local:{key}:{}:{}", m.last_write_time(), m.len()))
}

fn roots(c: &Connection) -> Result<Vec<PathBuf>> {
    let mut q = c
        .prepare("SELECT path FROM local_folders ORDER BY added_at")
        .map_err(|_| FAIL)?;
    let rows = q
        .query_map([], |r| Ok(PathBuf::from(r.get::<_, String>(0)?)))
        .map_err(|_| FAIL)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| FAIL.into())
}
fn library(s: &Service) -> Result<Value> {
    let c = s.c.lock();
    let folders = roots(&c)?
        .iter()
        .map(|p| json!({"id":id(p),"name":p.file_name().unwrap_or_default().to_string_lossy()}))
        .collect::<Vec<_>>();
    let mut stmt=c.prepare("SELECT id,title,artist,album,ms,format,kbps,has_cover FROM local_tracks ORDER BY title COLLATE NOCASE").map_err(|_|FAIL)?;
    let songs=stmt.query_map([],|r|{
        let key:String=r.get(0)?;
        let title:String=r.get(1)?;
        let artist:String=r.get(2)?;
        let album:String=r.get(3)?;
        let ms:u64=r.get(4)?;
        let format:String=r.get(5)?;
        let kbps:u32=r.get(6)?;
        let cover:bool=r.get(7)?;
        Ok(json!({"source":"local","id":key,"title":title,"artist":artist,"album":album,"ms":ms,"format":format,"kbps":kbps,"hasCover":cover}))
    }).map_err(|_|FAIL)?.collect::<rusqlite::Result<Vec<_>>>().map_err(|_|FAIL)?;
    Ok(json!({"folders":folders,"songs":songs}))
}

struct Entry {
    path: String,
    key: String,
    stamp: i64,
    size: i64,
    title: String,
    artist: String,
    album: String,
    ms: u64,
    fmt: String,
    kbps: u32,
    cover: bool,
}
#[derive(Default, serde::Serialize)]
struct ScanReport {
    unavailable: usize,
    skipped: usize,
    fallback: usize,
}
fn scanned(s: &Service, report: ScanReport) -> Result<Value> {
    let mut data = library(s)?;
    data["scan"] = json!(report);
    Ok(data)
}
fn fallback_properties(path: &Path) -> Option<(u64, u32)> {
    use symphonia::core::{io::MediaSourceStream, probe::Hint};
    let file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let mut hint = Hint::new();
    hint.with_extension(&path.extension()?.to_str()?.to_ascii_lowercase());
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let probe = symphonia::default::get_probe()
        .format(&hint, stream, &Default::default(), &Default::default())
        .ok()?;
    let params = &probe.format.default_track()?.codec_params;
    symphonia::default::get_codecs().get_codec(params.codec)?;
    let ms = match (params.time_base, params.n_frames) {
        (Some(base), Some(n)) => {
            let t = base.calc_time(n);
            ((t.seconds as f64 + t.frac) * 1000.) as u64
        }
        _ => 0,
    };
    Some((
        ms,
        len.saturating_mul(8)
            .checked_div(ms)
            .unwrap_or_default()
            .min(u32::MAX as u64) as u32,
    ))
}
fn scan(s: &Service, dir: &Path, add: bool) -> Result<ScanReport> {
    let mut report = ScanReport::default();
    let root = dir
        .canonicalize()
        .map_err(|_| "音乐文件夹不可用，已保留原曲库")?;
    if !root.is_dir() || root.parent().is_none() || (!add && root != dir) {
        return Err("请选择有效的音乐子文件夹".into());
    }
    let folder = root.to_str().ok_or(FAIL)?;
    let existing: HashMap<String, (i64, i64, PathBuf)> = {
        let c = s.c.lock();
        if roots(&c)?
            .iter()
            .any(|p| p != &root && (root.starts_with(p) || p.starts_with(&root)))
        {
            return Err("此文件夹与已添加的目录重叠".into());
        }
        let mut stmt = c
            .prepare("SELECT id,mtime,size,path FROM local_tracks WHERE folder=?")
            .map_err(|_| FAIL)?;
        let map = stmt
            .query_map([folder], |r| {
                Ok((
                    r.get(0)?,
                    (r.get(1)?, r.get(2)?, PathBuf::from(r.get::<_, String>(3)?)),
                ))
            })
            .map_err(|_| FAIL)?;
        map.collect::<rusqlite::Result<_>>().map_err(|_| FAIL)?
    };
    let mut dirs = vec![root.clone()];
    let mut changes = vec![];
    let mut seen = HashSet::new();
    // Only prune entries in parts of the tree that were actually enumerated.
    let mut unreadable = HashSet::new();
    while let Some(folder) = dirs.pop() {
        let entries = match fs::read_dir(&folder) {
            Ok(rows) => rows,
            Err(_) if folder == root => return Err("音乐文件夹不可用，已保留原曲库".into()),
            Err(_) => {
                report.skipped += 1;
                unreadable.insert(folder);
                continue;
            }
        };
        for f in entries {
            let Ok(f) = f else {
                report.skipped += 1;
                unreadable.insert(folder.clone());
                continue;
            };
            let p = f.path();
            let Ok(meta) = f.metadata() else {
                report.skipped += 1;
                unreadable.insert(p);
                continue;
            };
            match redirected(&p, &meta) {
                Ok(true) => continue,
                Err(_) => {
                    report.skipped += 1;
                    unreadable.insert(p);
                    continue;
                }
                _ => (),
            }
            if meta.is_dir() {
                dirs.push(p);
                continue;
            }
            let Some(fmt) = format(&p) else { continue };
            let Ok(p) = confined(&root, &p) else {
                report.skipped += 1;
                unreadable.insert(p);
                continue;
            };
            let key = id(&p);
            let stamp = meta.last_write_time() as i64;
            let size = meta.len() as i64;
            seen.insert(key.clone());
            if existing
                .get(&key)
                .is_some_and(|(mtime, len, _)| (*mtime, *len) == (stamp, size))
            {
                continue;
            }
            let Some(path) = p.to_str() else {
                report.skipped += 1;
                continue;
            };
            let file = lofty::read_from_path(&p).ok();
            let (ms, kbps) = if let Some(f) = &file {
                let prop = f.properties();
                (
                    prop.duration().as_millis() as u64,
                    prop.audio_bitrate().unwrap_or_default(),
                )
            } else if let Some(props) = fallback_properties(&p) {
                report.fallback += 1;
                props
            } else {
                report.skipped += 1;
                continue;
            };
            let tag = file
                .as_ref()
                .and_then(|f| f.primary_tag().or_else(|| f.first_tag()));
            let title = tag
                .and_then(|t| t.title())
                .filter(|t| !t.trim().is_empty())
                .map(|v| v.into_owned())
                .unwrap_or_else(|| {
                    p.file_stem()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned()
                });
            let artist = tag
                .and_then(|t| t.artist())
                .map(|v| v.into_owned())
                .unwrap_or_else(|| "未知歌手".into());
            let album = tag
                .and_then(|t| t.album())
                .map(|v| v.into_owned())
                .unwrap_or_default();
            changes.push(Entry {
                path: path.to_owned(),
                key,
                stamp,
                size,
                title,
                artist,
                album,
                ms,
                fmt,
                kbps,
                cover: file.is_some_and(|f| f.tags().iter().any(|t| !t.pictures().is_empty())),
            });
        }
    }
    let mut c = s.c.lock();
    let tx = c.transaction().map_err(|_| FAIL)?;
    if add {
        tx.execute(
            "INSERT OR IGNORE INTO local_folders VALUES(?,unixepoch())",
            [folder],
        )
        .map_err(|_| FAIL)?;
    }
    if !roots(&tx)?.contains(&root) {
        return Err(MISSING.into());
    }
    for row in changes {
        tx.execute(
            "INSERT OR REPLACE INTO local_tracks VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            params![
                row.key, row.path, folder, row.stamp, row.size, row.title, row.artist, row.album,
                row.ms, row.fmt, row.kbps, row.cover
            ],
        )
        .map_err(|_| FAIL)?;
    }
    for (key, (_, _, path)) in &existing {
        if seen.contains(key) || path.ancestors().any(|p| unreadable.contains(p)) {
            continue;
        }
        tx.execute(
            "DELETE FROM local_tracks WHERE folder=? AND id=?",
            params![folder, key],
        )
        .map_err(|_| FAIL)?;
    }
    tx.commit().map_err(|_| FAIL)?;
    Ok(report)
}

fn decode_lyrics(bytes: &[u8]) -> String {
    if let Some((enc, offset)) = encoding_rs::Encoding::for_bom(bytes) {
        return enc
            .decode_without_bom_handling(&bytes[offset..])
            .0
            .into_owned();
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_owned(),
        Err(_) => encoding_rs::GB18030
            .decode_without_bom_handling(bytes)
            .0
            .into_owned(),
    }
}
fn sidecar(p: &Path) -> Option<fs::File> {
    let requested = p.with_extension("lrc");
    let meta = fs::symlink_metadata(&requested).ok()?;
    if redirected(&requested, &meta).ok()? {
        return None;
    }
    let actual = requested.canonicalize().ok()?;
    // Allow Windows to return the on-disk spelling of the .LRC suffix only.
    if actual.parent() != p.parent()
        || actual.file_stem() != p.file_stem()
        || !actual.extension()?.eq_ignore_ascii_case("lrc")
    {
        return None;
    }
    fs::File::open(actual).ok()
}
fn lyrics(s: &Service, key: &str) -> Result<Value> {
    let p = path(s, key)?;
    if let Some(file) = sidecar(&p) {
        let mut bytes = Vec::new();
        if file.take(2 * 1024 * 1024).read_to_end(&mut bytes).is_ok() {
            let text = decode_lyrics(&bytes);
            if !text.trim().is_empty() {
                return Ok(json!({"lrc":text}));
            }
        }
    }
    // The path was validated above. A playable file can lack readable tags.
    let Ok(file) = lofty::read_from_path(p) else {
        return Ok(json!({"lrc": ""}));
    };
    let lrc = file
        .tags()
        .iter()
        .find_map(|t| t.get_string(&ItemKey::Lyrics))
        .unwrap_or_default();
    Ok(json!({"lrc":lrc}))
}
fn forget(s: &Service, key: &str) -> Result<()> {
    let mut db = s.c.lock();
    let p = roots(&db)?
        .into_iter()
        .find(|p| id(p) == key)
        .ok_or(MISSING)?;
    let folder = p.to_str().ok_or(FAIL)?;
    let tx = db.transaction().map_err(|_| FAIL)?;
    tx.execute("DELETE FROM local_tracks WHERE folder=?", [folder])
        .map_err(|_| FAIL)?;
    tx.execute("DELETE FROM local_folders WHERE path=?", [folder])
        .map_err(|_| FAIL)?;
    tx.commit().map_err(|_| FAIL.into())
}
pub fn request(s: &Service, action: &str, key: &str) -> Result<Value> {
    match action {
        "lyrics" => return lyrics(s, key),
        "forget_folder" => forget(s, key)?,
        "rescan" => {
            let dirs = roots(&s.c.lock())?;
            let mut report = ScanReport::default();
            for dir in dirs {
                match scan(s, &dir, false) {
                    Ok(counts) => {
                        report.skipped += counts.skipped;
                        report.fallback += counts.fallback;
                    }
                    Err(e) if e == FAIL => return Err(e),
                    Err(_) => report.unavailable += 1,
                }
            }
            return scanned(s, report);
        }
        _ => (),
    }
    library(s)
}

fn pick(hwnd: isize) -> Result<Option<PathBuf>> {
    use windows::Win32::{Foundation::HWND, System::Com::*, UI::Shell::*};
    // A dedicated STA owns the shell picker and releases it before uninitializing COM.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|_| FAIL)?;
        let result = (|| -> windows::core::Result<Option<PathBuf>> {
            let dialog: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(
                dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_DONTADDTORECENT,
            )?;
            if let Err(e) = dialog.Show(Some(HWND(hwnd as _))) {
                if e.code().0 as u32 == 0x800704c7 {
                    return Ok(None);
                }
                return Err(e);
            }
            let ptr = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let value = ptr.to_string();
            CoTaskMemFree(Some(ptr.0.cast()));
            Ok(Some(value?.into()))
        })();
        CoUninitialize();
        result.map_err(|_| "无法打开系统文件夹选择器".into())
    }
}
#[tauri::command]
pub async fn choose_folder(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<Service>>,
) -> Result<Value> {
    if window.label() != "main" {
        return Err(FAIL.into());
    }
    let hwnd = window.hwnd().map_err(|_| FAIL)?.0 as isize;
    let s = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        let p = std::thread::spawn(move || pick(hwnd))
            .join()
            .map_err(|_| FAIL)??;
        let Some(dir) = p else { return Ok(Value::Null) };
        scanned(&s, scan(&s, &dir, true)?)
    })
    .await
    .map_err(|_| FAIL)?
}

pub fn cover(s: &Service, key: &str) -> Option<Vec<u8>> {
    let file = lofty::read_from_path(path(s, key).ok()?).ok()?;
    let pic = file.tags().iter().find_map(|t| t.pictures().first())?;
    if pic.data().len() > 12 * 1024 * 1024 {
        return None;
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(pic.data()))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    let mut png = std::io::Cursor::new(Vec::new());
    let picture = reader.decode().ok()?;
    let scaled = if picture.width() > 500 || picture.height() > 500 {
        picture.thumbnail(500, 500)
    } else {
        picture
    };
    scaled.write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(png.into_inner())
}
pub fn cover_protocol(
    ctx: tauri::UriSchemeContext<'_, tauri::Wry>,
    req: tauri::http::Request<Vec<u8>>,
    res: tauri::UriSchemeResponder,
) {
    let s = Arc::clone(&ctx.app_handle().state::<Arc<Service>>());
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = req
            .uri()
            .path()
            .strip_prefix("/cover/")
            .and_then(|k| cover(&s, k));
        res.respond(
            tauri::http::Response::builder()
                .header("Content-Type", "image/png")
                .header("Cache-Control", "no-store")
                .status(if bytes.is_some() { 200 } else { 404 })
                .body(bytes.unwrap_or_default())
                .unwrap(),
        )
    });
}

#[cfg(test)]
pub fn fixture(s: &Service) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sw-fixture-{}", rand::random::<u64>()));
    fs::create_dir(&dir).unwrap();
    let mut data = b"RIFF".to_vec();
    let samples = 44100u32 * 4;
    data.extend_from_slice(&(36 + samples * 2).to_le_bytes());
    data.extend_from_slice(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    data.extend_from_slice(&44100u32.to_le_bytes());
    data.extend_from_slice(&88200u32.to_le_bytes());
    data.extend_from_slice(b"\x02\0\x10\0data");
    data.extend_from_slice(&(samples * 2).to_le_bytes());
    for i in 0..samples {
        data.extend_from_slice(&((1200. * (i as f32 * 0.1).sin()) as i16).to_le_bytes())
    }
    fs::write(dir.join("tone.wav"), &data).unwrap();
    fs::write(dir.join("next.wav"), &data).unwrap();
    use lofty::{
        config::WriteOptions,
        picture::Picture,
        tag::{Tag, TagExt, TagType},
    };
    let mut tag = Tag::new(TagType::Id3v2);
    tag.insert_text(ItemKey::Lyrics, "[00:00]内嵌歌词".to_string());
    let mut pic = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgb8(16, 16)
        .write_to(&mut pic, image::ImageFormat::Png)
        .unwrap();
    pic.set_position(0);
    tag.push_picture(Picture::from_reader(&mut pic).unwrap());
    tag.save_to_path(dir.join("next.wav"), WriteOptions::default())
        .unwrap();
    fs::write(dir.join("tone.lrc"), "[00:01]测试").unwrap();
    scan(s, &dir, true).unwrap();
    dir
}
#[test]
fn cloud_tags_and_legacy_lyrics() {
    assert!(!redirects_name(0x9000001a));
    assert!(!redirects_name(0x9000301a));
    assert!(redirects_name(0xa000000c));
    assert!(redirects_name(0xa0000003));
    let text = "[00:00]晴天 𠀀";
    let (bytes, _, errors) = encoding_rs::GB18030.encode(text);
    assert!(!errors);
    assert_eq!(decode_lyrics(&bytes), text);
    assert_eq!(decode_lyrics(&[0xc7, 0xe7, 0xcc, 0xec]), "晴天");
    for le in [true, false] {
        let bytes = std::iter::once(0xfeffu16)
            .chain(text.encode_utf16())
            .flat_map(|v| if le { v.to_le_bytes() } else { v.to_be_bytes() })
            .collect::<Vec<_>>();
        assert_eq!(decode_lyrics(&bytes), text);
    }
}
#[test]
fn unrecognized_tag_container_still_uses_native_decoder() {
    let s = Service::new(Connection::open_in_memory().unwrap()).unwrap();
    let dir = fixture(&s);
    // A mismatched tag container forces the fallback, the PCM stream is valid.
    let song = dir.join("fallback.flac");
    fs::copy(dir.join("tone.wav"), &song).unwrap();
    let result = request(&s, "rescan", "").unwrap();
    assert_eq!(result["scan"]["fallback"], 1);
    let rows = result["songs"].as_array().unwrap();
    let row = rows.iter().find(|r| r["title"] == "fallback").unwrap();
    assert_eq!(row["ms"], 4000);
    assert!(row["kbps"].as_u64().unwrap() > 0);
    let key = row["id"].as_str().unwrap();
    assert_eq!(request(&s, "lyrics", key).unwrap(), json!({"lrc": ""}));
    fs::write(song.with_extension("LRC"), "[00:01]外挂歌词").unwrap();
    assert_eq!(
        request(&s, "lyrics", key).unwrap()["lrc"],
        "[00:01]外挂歌词"
    );
    fs::remove_dir_all(&dir).unwrap();
    assert_eq!(request(&s, "lyrics", key).unwrap_err(), MISSING);
}
#[test]
fn offline_root_preserves_index_and_does_not_block_healthy_root() {
    let s = Service::new(Connection::open_in_memory().unwrap()).unwrap();
    let dir = fixture(&s);
    let other = fixture(&s);
    let offline = dir.with_extension("offline");
    fs::rename(&dir, &offline).unwrap();
    fs::remove_file(other.join("tone.wav")).unwrap();
    fs::write(other.join("corrupt.flac"), b"not an audio file").unwrap();
    fs::copy(other.join("next.wav"), other.join("new.wav")).unwrap();
    let refreshed = request(&s, "rescan", "").unwrap();
    assert_eq!(refreshed["scan"]["unavailable"], 1);
    assert_eq!(refreshed["scan"]["skipped"], 1);
    assert_eq!(refreshed["songs"].as_array().unwrap().len(), 4);
    assert!(refreshed["songs"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["title"] == "new"));
    fs::remove_dir_all(offline).unwrap();
    fs::remove_dir_all(other).unwrap();
}
#[test]
fn local_allowlist_scan_and_remove() {
    let s = Service::new(Connection::open_in_memory().unwrap()).unwrap();
    let dir = fixture(&s);
    let list = library(&s).unwrap();
    let key = list["songs"][1]["id"].as_str().unwrap();
    assert!(path(&s, key).is_ok());
    let next = list["songs"][0]["id"].as_str().unwrap();
    assert_eq!(lyrics(&s, next).unwrap()["lrc"], "[00:00]内嵌歌词");
    let png = cover(&s, next).unwrap();
    assert_eq!(image::load_from_memory(&png).unwrap().width(), 16);
    assert!(path(&s, "../tone.wav").is_err());
    assert!(!list.to_string().contains("path"));
    assert_eq!(list["songs"][1]["ms"], 4000);
    assert_eq!(lyrics(&s, key).unwrap()["lrc"], "[00:01]测试");
    fs::remove_file(dir.join("tone.lrc")).unwrap();
    fs::write(dir.join("tone.LRC"), [0xc7, 0xe7, 0xcc, 0xec]).unwrap();
    assert_eq!(lyrics(&s, key).unwrap()["lrc"], "晴天");
    let before = s.c.lock().total_changes();
    request(&s, "rescan", "").unwrap();
    assert_eq!(before, s.c.lock().total_changes());
    fs::remove_file(dir.join("tone.wav")).unwrap();
    assert_eq!(
        request(&s, "rescan", "").unwrap()["songs"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    forget(&s, list["folders"][0]["id"].as_str().unwrap()).unwrap();
    assert!(path(&s, list["songs"][0]["id"].as_str().unwrap()).is_err());
    fs::remove_dir_all(dir).unwrap();
}
