use crate::{
    kugou as kg, netease as ne,
    provider::{number, Track},
    qq, Result,
};
use serde_json::{json, Value};

fn rows<T: Into<Track>>(tracks: Vec<T>) -> Vec<Track> {
    tracks.into_iter().map(Into::into).collect()
}

fn typed(s: &str, kind: &str, q: &str, page: i64) -> Result<Value> {
    if q.is_empty() || q.chars().count() > 90 {
        return Err("请输入 1 到 90 个字符".into());
    }
    macro_rules! normalize {
        ($result:expr) => {{
            let r=$result?;
            let mut items=match kind {
                "song"=>json!(rows(r.songs)),
                "artist"=>json!(r.artists),
                "album"=>json!(r.albums),
                "playlist"=>json!(r.playlists),
                "lyric"=>Value::Array(r.lyrics.into_iter().map(|l|{
                    let mut v=json!(Track::from(l.song));
                    v["snippet"]=json!(l.lyric_snippet);
                    v
                }).collect()),
                _=>return Err("未知搜索分类".into())
            };
            for item in items.as_array_mut().unwrap(){item["source"]=json!(s);}
            Ok(json!({"items":items,"more":r.has_more,"total":r.total}))
        }}
    }
    match s {
        "ne" => normalize!(ne::search_typed(q, kind, 30, (page - 1) * 30, None)),
        "qq" => normalize!(qq::search_typed(q, kind, 30, page)),
        "kg" => normalize!(kg::search_typed(q, kind, page)),
        _ => Err("未知平台".into()),
    }
}

pub fn browse(s: &str, action: &str, args: &Value) -> Result<Value> {
    let id = args["id"].as_str().unwrap_or("");
    let page = args["page"].as_i64().unwrap_or(1).clamp(1, 1000);
    let kind = args["kind"].as_str().unwrap_or("song");
    if action == "search_typed" {
        return typed(s, kind, args["q"].as_str().unwrap_or("").trim(), page);
    }
    let key = id.strip_prefix("sid:").unwrap_or(id);
    if key.is_empty()
        || key.len() > 128
        || !key
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
    {
        return Err("无效的曲库编号".into());
    }
    match action {
        "track_detail" => Ok(json!(match s {
            "ne" => Track::from(ne::track_detail(number(id)?)?),
            "qq" => Track::from(qq::track_detail(key)?),
            "kg" => Track::from(kg::track_detail(key)?),
            _ => return Err("未知平台".into()),
        })),
        "public_playlist" => {
            let (name, cover, creator, songs, missing) = match s {
                "ne" => {
                    let (n, c, a, t, m) = ne::public_playlist(number(id)?)?;
                    (n, c, a, rows(t), m)
                }
                "qq" => {
                    let p = qq::public_playlist_tracks(number(id)?)?;
                    (p.name, p.cover, p.creator, rows(p.songs), 0)
                }
                "kg" => {
                    let p = if id.starts_with("sid:") {
                        kg::special_tracks(number(key)? as u64)?
                    } else {
                        kg::playlist_tracks(key)?
                    };
                    let missing = (p.total_count.max(0) as usize).saturating_sub(p.songs.len());
                    (p.name, p.cover, p.creator, rows(p.songs), missing)
                }
                _ => return Err("未知平台".into()),
            };
            Ok(json!({"name":name,"cover":cover,"creator":creator,"songs":songs,"missing":missing}))
        }
        "collection" => {
            macro_rules! pack{($detail:expr,$more:expr)=>{{
                let p=$detail?;
                let more:bool=($more)(&p);
                Ok(json!({"name":p.name,"cover":p.cover,"songs":rows(p.songs),"more":more}))
            }}}
            match (s, kind) {
                ("ne", "artist") => match ne::artist_page(number(id)?, page) {
                    Ok((songs, more)) if !songs.is_empty() || page > 1 => {
                        let name = songs
                            .iter()
                            .flat_map(|s| &s.ar)
                            .find(|a| a.id == id.parse().ok())
                            .map(|a| a.name.clone());
                        Ok(json!({"name":name,"songs":rows(songs),"more":more}))
                    }
                    _ if page == 1 => pack!(ne::artist_tracks(number(id)?, None), |_| false),
                    _ => Err("无法继续加载歌手曲目".into()),
                },
                ("ne", "album") => pack!(ne::album_tracks(number(id)?, None), |_| false),
                ("qq", "artist") => pack!(
                    qq::singer_tracks(key, page),
                    |p: &qq::QqCollectionDetail| p.has_more
                ),
                ("qq", "album") => {
                    pack!(qq::album_page(key, page), |p: &qq::QqCollectionDetail| p
                        .has_more)
                }
                ("kg", "artist") => pack!(
                    kg::singer_tracks(number(id)? as u64, page),
                    |p: &kg::KgCollectionDetail| p.has_more
                ),
                ("kg", "album") => pack!(
                    kg::album_tracks(number(id)? as u64, page),
                    |p: &kg::KgCollectionDetail| p.has_more
                ),
                _ => Err("未知的曲库分类".into()),
            }
        }
        _ => Err("不支持的操作".into()),
    }
}

#[test]
#[ignore = "Public read-only catalog probe"]
fn catalog_probe() {
    for source in ["ne", "qq", "kg"] {
        for kind in ["song", "artist", "album", "playlist", "lyric"] {
            let res = browse(source, "search_typed", &json!({"kind":kind,"q":"周杰伦"}));
            let Ok(v) = res else {
                println!("{source}/{kind} unavailable");
                continue;
            };
            let items = v["items"].as_array().unwrap();
            assert!(items.iter().all(|i| i["source"] == source));
            println!("{source}/{kind} {}", items.len());
            if let Some(first) = items.first() {
                if kind == "artist" {
                    let mut args = first.clone();
                    args["kind"] = json!("artist");
                    let one = browse(source, "collection", &args).unwrap();
                    args["page"] = json!(2);
                    let two = browse(source, "collection", &args).unwrap();
                    println!(
                        "{source} artist more:{} next page:{}",
                        one["more"],
                        two["songs"].as_array().unwrap().len()
                    );
                    assert_ne!(one["songs"][0]["id"], two["songs"][0]["id"]);
                }
                if kind == "playlist" || kind == "song" {
                    let detail = browse(
                        source,
                        if kind == "playlist" {
                            "public_playlist"
                        } else {
                            "track_detail"
                        },
                        first,
                    );
                    println!(
                        "{source}/{kind} detail {}",
                        detail
                            .as_ref()
                            .map(|p| p["songs"]
                                .as_array()
                                .map(Vec::len)
                                .unwrap_or(usize::from(p["id"].is_string())))
                            .unwrap_or(0)
                    );
                }
            }
        }
    }
}
