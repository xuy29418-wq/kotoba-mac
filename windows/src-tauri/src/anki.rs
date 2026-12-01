use crate::{
    store::{register, rows},
    *,
};
use anyhow::{ensure, Context, Result};
use prost::Message;
use regex::Regex;
use rusqlite::{params, Connection, OpenFlags};
use serde_json::json;
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::LazyLock,
};
use zip::ZipArchive;

fn reader(path: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    register(&db)?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN")?;
    Ok(db)
}
fn has(db: &Connection, name: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?)",
        [name],
        |r| r.get(0),
    )?)
}
fn legacy(db: &Connection, column: &str) -> Result<J> {
    let row = store::one(db, &format!("SELECT {column} FROM col"), [])?;
    Ok(serde_json::from_str(s(&row, column))?)
}
fn decks(db: &Connection) -> Result<Vec<J>> {
    if has(db, "decks")? {
        return rows(db, "SELECT id,name FROM decks ORDER BY name", []);
    }
    Ok(legacy(db, "decks")?
        .as_object()
        .context("无效的 Anki 牌组目录")?
        .values()
        .cloned()
        .collect())
}
static TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<[^>]*>").unwrap());
static SOUND: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[sound:([^\]]+)\]").unwrap());
static RUBY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^ \[\]]+\[([^\]]+)\]").unwrap());
fn plain(v: &str) -> String {
    TAG.replace_all(v, "")
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
        .trim()
        .to_owned()
}
fn parse(
    db: &Connection,
    id: i64,
    mut media: impl FnMut(&str) -> Result<String>,
) -> Result<Vec<J>> {
    let layout = if has(db, "fields")? {
        rows(db, "SELECT ntid,ord,name FROM fields ORDER BY ntid,ord", [])?
    } else {
        let models = legacy(db, "models")?;
        let mut layout = Vec::new();
        for (mid, m) in models.as_object().context("无效的 Anki 模型")? {
            for f in array(m, "flds") {
                layout.push(json!({"ntid":mid.parse::<i64>()?,"ord":f["ord"],"name":f["name"]}));
            }
        }
        layout
    };
    let mut models = HashMap::<i64, Vec<(String, usize)>>::new();
    for f in layout {
        models
            .entry(int(&f, "ntid"))
            .or_default()
            .push((s(&f, "name").to_owned(), int(&f, "ord") as usize));
    }
    let mut result = Vec::new();
    for r in rows(db,"SELECT DISTINCT n.id,n.mid,n.flds FROM notes n JOIN cards c ON c.nid=n.id WHERE c.did=? ORDER BY n.id",[id])?{
        let parts:Vec<_>=s(&r,"flds").split('\x1f').map(plain).collect();
        let mut fields=HashMap::new();
        for (k,i) in models.get(&int(&r,"mid")).into_iter().flatten(){if let Some(v)=parts.get(*i){fields.insert(k.as_str(),v.as_str());}}
        let get=|k:&str|fields.get(k).copied().unwrap_or("");
        let first=|keys:&[&str]| keys.iter().map(|k|get(k)).find(|v|!v.is_empty()).unwrap_or("");
        let grammar=fields.contains_key("GrammarPattern");
        let head=first(&["GrammarPattern","VocabKanji","Word","Expression","Front"]);
        let head=if head.is_empty(){parts.first().map(String::as_str).unwrap_or("")}else{head};
        let word=SOUND.replace_all(head,"");let word=word.trim();if word.is_empty(){continue}
        let furi=first(&["VocabFurigana","ReadingFurigana"]);let reading=if furi.is_empty(){first(&["IPA","Reading","Pronunciation","Kana"]).to_owned()}else{RUBY.replace_all(furi,"$1").replace(' ',"")};
        let mut sound=|v:&str|->Result<String>{if let Some(m)=SOUND.captures(v){media(&m[1].replace("\\_","_"))}else{Ok(String::new())}};
        let mut audio=String::new();for v in [get("VocabAudio"),get("AudioFile")].into_iter().chain(parts.iter().map(String::as_str)){audio=sound(v)?;if !audio.is_empty(){break}}
        let mut examples=Vec::new();if grammar{examples.push(json!({"type":"例","kanji":first(&["BackSentence","FrontSentence"]),"furigana":furi,"meaning":get("Translation"),"audio":audio}));}
        else{for i in 1..=4{let sentence=get(&format!("SentKanji{i}"));if !sentence.is_empty(){examples.push(json!({"type":get(&format!("SentType{i}")),"kanji":sentence,"furigana":get(&format!("SentFurigana{i}")),"meaning":get(&format!("SentDefSC{i}")),"audio":sound(get(&format!("SentAudio{i}")))?}));}}}
        let meaning=first(&["ChineseMeaning","VocabDefSC","Meaning","Definition","Back","ExplanationChinese"]);
        result.push(json!({"sourceID":format!("anki-{}",int(&r,"id")),"lang":language("",word),"cardType":if grammar{"grammar"}else{"vocab"},
            "word":word,"reading":reading,"furigana":furi,"pitch":get("VocabPitch"),"pos":if grammar{get("GrammarFormation")}else{get("VocabPoS")},
            "meaning":if meaning.is_empty(){parts.get(1).map(String::as_str).unwrap_or("")}else{meaning},"variants":get("VocabPlus"),
            "note":get("ExplanationChinese"),"audioFile":audio,"examples":examples,"freqOrder":first(&["Order","LineNumber"]).parse::<i64>().unwrap_or(999999)}));
    }
    Ok(result)
}
#[derive(Message, Clone, PartialEq)]
struct MediaEntries {
    #[prost(message, repeated, tag = "1")]
    entries: Vec<MediaEntry>,
}
#[derive(Message, Clone, PartialEq)]
struct MediaEntry {
    #[prost(string, tag = "1")]
    name: String,
}
pub fn read_limit(r: impl Read, limit: usize) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    r.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= limit, "文件过大，请分卷导入");
    Ok(bytes)
}
pub fn mime(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" | "opus" => "audio/ogg",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        _ => return None,
    })
}
fn cache_name(name: &str, bytes: &[u8]) -> String {
    format!("anki-{}.{}", digest(bytes), extension(Path::new(name)))
}
pub fn apkg(path: &Path, stage: &Path) -> Result<Vec<J>> {
    let mut zip = ZipArchive::new(fs::File::open(path)?)?;
    let dbname = [
        "collection.anki21b",
        "collection.anki21",
        "collection.anki2",
    ]
    .into_iter()
    .find(|n| zip.index_for_name(n).is_some())
    .context("缺少 Anki 数据库")?;
    let modern = dbname.ends_with('b');
    let has_media = zip.index_for_name("media").is_some();
    let mut member = |name: &str, limit| -> Result<Vec<u8>> {
        let r = zip.by_name(name)?;
        ensure!(r.size() <= limit as u64, "Anki 文件过大");
        if modern {
            read_limit(ruzstd::decoding::StreamingDecoder::new(r)?, limit)
        } else {
            read_limit(r, limit)
        }
    };
    let mut tmp = tempfile::NamedTempFile::new_in(stage)?;
    tmp.write_all(&member(dbname, 256_000_000)?)?;
    let mut map = HashMap::new();
    if has_media {
        let index = member("media", 8_000_000)?;
        let entries: HashMap<String, String> = if modern {
            MediaEntries::decode(index.as_slice())?
                .entries
                .into_iter()
                .enumerate()
                .map(|(i, v)| (i.to_string(), v.name))
                .collect()
        } else {
            serde_json::from_slice(&index)?
        };
        let mut total = 0;
        for (i, name) in entries {
            if !safe_name(&name)
                || mime(&extension(Path::new(&name))).is_none()
                || i.parse::<usize>().ok().map(|n| n.to_string()) != Some(i.clone())
            {
                continue;
            }
            let bytes = member(&i, 24_000_000)?;
            total += bytes.len();
            ensure!(total <= 1_000_000_000, "媒体总量过大");
            let file = cache_name(&name, &bytes);
            atomic(&stage.join(&file), &bytes)?;
            map.insert(name, format!("cache:{file}"));
        }
    }
    let db = reader(tmp.path())?;
    let mut cards = Vec::new();
    for d in decks(&db)? {
        cards.extend(parse(&db, int(&d, "id"), |name| {
            Ok(map.get(name).cloned().unwrap_or_default())
        })?)
    }
    Ok(cards)
}
pub fn profiles() -> Result<Vec<PathBuf>> {
    let root = directories::BaseDirs::new()
        .context("找不到用户数据目录")?
        .data_dir()
        .join("Anki2");
    if !root.exists() {
        return Ok(vec![]);
    }
    let mut list = Vec::new();
    for entry in fs::read_dir(root)? {
        let e = entry?;
        if e.file_type()?.is_dir() && e.path().join("collection.anki2").is_file() {
            list.push(e.path())
        }
    }
    list.sort();
    Ok(list)
}
pub fn catalog() -> Result<J> {
    let mut result = Vec::new();
    for path in profiles()? {
        let db = reader(&path.join("collection.anki2"))?;
        for d in decks(&db)? {
            result.push(json!({"id":d["id"],"profile":file_name(&path),"title":s(&d,"name").replace('\x1f',"::")}));
        }
    }
    Ok(json!({"decks":result}))
}
pub fn sync(db: &Connection, a: &J, cache: &Path, created: &mut Vec<PathBuf>) -> Result<J> {
    let profile = profiles()?
        .into_iter()
        .find(|p| file_name(p) == s(a, "profile"))
        .context("找不到所选 Anki 配置")?;
    sync_profile(db, &profile, a, cache, created)
}
pub(super) fn sync_profile(
    db: &Connection,
    profile: &Path,
    a: &J,
    cache: &Path,
    created: &mut Vec<PathBuf>,
) -> Result<J> {
    ensure!(!array(a, "ids").is_empty(), "请选择牌组");
    let src = reader(&profile.join("collection.anki2"))?;
    let media_dir = profile.join("collection.media");
    let namespace = digest(file_name(profile).as_bytes());
    let (mut imported, mut updated) = (0, 0);
    for d in decks(&src)?
        .iter()
        .filter(|d| array(a, "ids").contains(&d["id"]))
    {
        let id = format!("anki-{namespace}-{}", int(d, "id"));
        let items = parse(&src, int(d, "id"), |name| {
            if !safe_name(name) || mime(&extension(Path::new(name))).is_none() {
                return Ok(String::new());
            }
            let path = media_dir.join(name);
            if !path.is_file() || !path.canonicalize()?.starts_with(media_dir.canonicalize()?) {
                return Ok(String::new());
            }
            let bytes = read_limit(fs::File::open(path)?, 24_000_000)?;
            let key = cache_name(name, &bytes);
            let target = cache.join(&key);
            if !target.exists() {
                atomic(&target, &bytes)?;
                created.push(target);
            }
            Ok(format!("cache:{key}"))
        })?;
        let lang = items.first().map(|v| s(v, "lang")).unwrap_or("ja");
        db.execute("INSERT OR IGNORE INTO decks(id,title,lang,group_name,sort_order) VALUES(?,?,?,'Anki',100)",params![id,s(d,"name").replace('\x1f',"::"),lang])?;
        for mut c in items {
            let cid = format!("{id}-{}", s(&c, "sourceID"));
            let old = rows(db, "SELECT * FROM cards WHERE id=?", [&cid])?.pop();
            c["deckId"] = json!(id);
            c["id"] = json!(cid);
            let note = c["note"].clone();
            if let Some(old) = old {
                updated += 1;
                if int(&old, "user_edited") != 0 {
                    db.execute(
                        "INSERT OR REPLACE INTO anki_source_notes VALUES(?,?)",
                        params![cid, note.as_str().unwrap_or("")],
                    )?;
                    continue;
                }
                c["deckId"] = old["deck_id"].clone();
                let baseline = rows(
                    db,
                    "SELECT original_note FROM anki_source_notes WHERE card_id=?",
                    [&cid],
                )?
                .pop();
                if baseline.as_ref().map_or(
                    !s(&old, "note").is_empty() && note.as_str().unwrap_or("").is_empty(),
                    |r| r["original_note"] != old["note"],
                ) {
                    c["note"] = old["note"].clone();
                }
            } else {
                imported += 1;
            }
            store::merge(db, &c, &J::Null, Some(&id))?;
            db.execute("UPDATE cards SET user_edited=0 WHERE id=?", [&cid])?;
            db.execute(
                "INSERT OR REPLACE INTO anki_source_notes VALUES(?,?)",
                params![cid, note.as_str().unwrap_or("")],
            )?;
        }
    }
    Ok(json!({"imported":imported,"updated":updated,"decks":store::decks(db)?}))
}
