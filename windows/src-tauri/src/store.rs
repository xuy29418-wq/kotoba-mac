use crate::{fsrs, *};
use anyhow::{bail, ensure, Context, Result};
use chrono::{Duration, Local};
use rusqlite::{functions::FunctionFlags, params, types::ValueRef, Connection, Params};
use serde_json::json;
use unicode_normalization::UnicodeNormalization;

pub fn register(db: &Connection) -> Result<()> {
    db.create_scalar_function(
        "nfkc",
        1,
        FunctionFlags::SQLITE_UTF8
            | FunctionFlags::SQLITE_DETERMINISTIC
            | FunctionFlags::SQLITE_INNOCUOUS,
        |ctx| {
            Ok(ctx
                .get::<Option<String>>(0)?
                .map(|s| s.nfkc().collect::<String>()))
        },
    )?;
    db.create_collation("unicase", |a, b| {
        unicase::UniCase::new(a).cmp(&unicase::UniCase::new(b))
    })?;
    Ok(())
}
pub fn open(path: &std::path::Path) -> Result<Connection> {
    let mut db = Connection::open(path)?;
    register(&db)?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
    let migration = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    migration.execute_batch(include_str!("schema.sql"))?;
    for (table, col, def) in [
        ("decks", "lang", "TEXT NOT NULL DEFAULT 'ja'"),
        ("decks", "archived", "INTEGER NOT NULL DEFAULT 0"),
        ("decks", "pinned", "INTEGER NOT NULL DEFAULT 0"),
        ("cards", "lang", "TEXT NOT NULL DEFAULT 'ja'"),
        ("cards", "user_edited", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        if !rows(&migration, &format!("PRAGMA table_info({table})"), [])?
            .iter()
            .any(|r| s(r, "name") == col)
        {
            migration.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {col} {def}"))?;
        }
    }
    migration.execute_batch(
        "CREATE INDEX IF NOT EXISTS card_identity ON cards(nfkc(word),nfkc(reading));",
    )?;
    migration.commit()?;
    Ok(db)
}
pub fn rows(db: &Connection, sql: &str, p: impl Params) -> Result<Vec<J>> {
    let mut stmt = db.prepare(sql)?;
    let keys: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let mut cursor = stmt.query(p)?;
    let mut out = Vec::new();
    while let Some(r) = cursor.next()? {
        let mut obj = json!({});
        for (i, k) in keys.iter().enumerate() {
            obj[k] = match r.get_ref(i)? {
                ValueRef::Integer(v) => json!(v),
                ValueRef::Real(v) => json!(v),
                ValueRef::Text(v) => json!(std::str::from_utf8(v)?),
                ValueRef::Null => J::Null,
                ValueRef::Blob(_) => bail!("Unexpected binary field"),
            }
        }
        out.push(obj);
    }
    Ok(out)
}
pub fn one(db: &Connection, sql: &str, p: impl Params) -> Result<J> {
    rows(db, sql, p)?.into_iter().next().context("找不到记录")
}
const PREFS: &[(&str, &str)] = &[
    ("activeDeckId", "starter-ja"),
    ("dailyNewLimit", "25"),
    ("dailyReviewLimit", "200"),
    ("theme", "dark"),
    ("autoPlayWord", "true"),
    ("autoPlaySentence", "false"),
    ("reviewMode", "meaning"),
    ("dictationSyncFsrs", "false"),
    ("dictationAlwaysMeaning", "false"),
    ("readerFontSize", "18"),
    ("readerSerif", "true"),
];
pub(crate) fn prefs(db: &Connection) -> Result<J> {
    let mut out = json!({});
    for r in rows(db, "SELECT * FROM settings", [])? {
        let k = s(&r, "key");
        if PREFS.iter().any(|x| x.0 == k) {
            out[k] = r["value"].clone()
        }
    }
    Ok(out)
}
const LEARNING: &str = "(c.state IN (1,3) OR (c.state=2 AND c.stability<14))";
const MASTERED: &str = "c.state=2 AND c.stability>=14";
const MISTAKE: &str = "(EXISTS(SELECT 1 FROM revlog r WHERE r.card_id=c.id AND r.rating<=2
    AND date(r.reviewed_at,'unixepoch','localtime')=date('now','localtime'))
    OR (SELECT rating FROM revlog r WHERE r.card_id=c.id ORDER BY r.id DESC LIMIT 1)<=2)";

pub fn decks(db: &Connection) -> Result<Vec<J>> {
    let mut decks = rows(db, &format!(
        "WITH day AS (SELECT unixepoch('now','localtime','start of day','utc') start,
                         unixepoch('now','localtime','start of day','+1 day','utc') end)
         SELECT d.id,d.title,d.lang,d.group_name groupName,d.sort_order sortOrder,d.archived,d.pinned,
                count(c.id) total,
                count(c.id) FILTER(WHERE c.state=0) newCount,
                count(c.id) FILTER(WHERE {LEARNING}) learningCount,
                count(c.id) FILTER(WHERE c.state>0 AND c.suspended=0 AND c.due_at<day.end) dueCount,
                count(c.id) FILTER(WHERE {MASTERED}) masteredCount,
                count(c.id) FILTER(WHERE c.starred=1) starredCount,
                count(c.id) FILTER(WHERE {MISTAKE}) mistakesCount,
                (SELECT count(*) FROM (
                    SELECT card_id FROM revlog WHERE deck_id=d.id AND reviewed_at>=day.start AND reviewed_at<day.end
                    UNION
                    SELECT json_extract(item.value,'$.cardId') FROM study_sessions sess, json_each(sess.items_json) item
                    WHERE sess.deck_id=d.id AND sess.kind!='study' AND sess.created_at>=day.start AND sess.created_at<day.end
                )) completedToday
         FROM day CROSS JOIN decks d LEFT JOIN cards c ON c.deck_id=d.id
         GROUP BY d.id ORDER BY d.pinned DESC,d.sort_order,d.id"), [])?;
    for deck in &mut decks {
        deck["archived"] = json!(flag(deck, "archived"));
        deck["pinned"] = json!(flag(deck, "pinned"));
    }
    Ok(decks)
}
fn stats(db: &Connection) -> Result<J> {
    let mut r=one(db,"SELECT count(*) reviewedCount,count(*) FILTER(WHERE json_extract(prev_state_json,'$.state')=0) newLearnedCount,
        count(DISTINCT card_id) FILTER(WHERE rating<=2) mistakesCount,(SELECT count(*) FROM cards WHERE starred=1) starredCount,
        coalesce(avg(rating>1),1.0) correctRate,coalesce(sum(duration_ms),0) totalDurationMs FROM revlog WHERE date(reviewed_at,'unixepoch','localtime')=date('now','localtime')",[])?;
    let dates: std::collections::HashSet<_> = rows(
        db,
        "SELECT DISTINCT date(reviewed_at,'unixepoch','localtime') d FROM revlog",
        [],
    )?
    .iter()
    .map(|v| s(v, "d").to_owned())
    .collect();
    let mut day = Local::now().date_naive();
    if !dates.contains(&day.to_string()) {
        day -= Duration::days(1)
    }
    let mut streak = 0;
    while dates.contains(&day.to_string()) {
        streak += 1;
        day -= Duration::days(1)
    }
    r["streakDays"] = json!(streak);
    r["canUndo"] = json!(int(&r, "reviewedCount") > 0);
    Ok(r)
}
pub fn audio_url(val: &str) -> String {
    let (kind, name) = val
        .strip_prefix("cache:")
        .map(|n| ("cache", n))
        .unwrap_or(("media", val));
    if !safe_name(name) {
        return String::new();
    }
    format!("kotoba://{kind}/{}", urlencoding::encode(name))
}
const CONTENT: &[(&str, &str)] = &[
    ("deck_id", "deckId"),
    ("card_type", "cardType"),
    ("word", "word"),
    ("reading", "reading"),
    ("furigana", "furigana"),
    ("pitch", "pitch"),
    ("pos", "pos"),
    ("meaning", "meaning"),
    ("variants", "variants"),
    ("audio_file", "audioFile"),
    ("note", "note"),
    ("freq_order", "freqOrder"),
];
fn card(r: &J) -> Result<J> {
    let mut out =
        json!({"intervals":fsrs::intervals(r,now()),"audioUrl":audio_url(s(r,"audio_file"))});
    for &(k, v) in CONTENT.iter().chain(
        [
            ("id", "id"),
            ("lang", "lang"),
            ("state", "state"),
            ("due_at", "dueAt"),
            ("stability", "stability"),
            ("difficulty", "difficulty"),
            ("reps", "reps"),
            ("lapses", "lapses"),
            ("elapsed_days", "elapsedDays"),
            ("scheduled_days", "scheduledDays"),
            ("learning_step", "learningStep"),
            ("last_review_at", "lastReviewAt"),
            ("created_at", "createdAt"),
            ("updated_at", "updatedAt"),
        ]
        .iter(),
    ) {
        out[v] = r[k].clone()
    }
    for k in ["starred", "suspended"] {
        out[k] = json!(int(r, k) != 0)
    }
    let mut ex: Vec<J> = serde_json::from_str(s(r, "examples_json"))?;
    for e in &mut ex {
        e["audioUrl"] = json!(audio_url(s(e, "audio")));
        e["lang"] = r["lang"].clone()
    }
    out["examples"] = json!(ex);
    out["origins"] = serde_json::from_str(s(r, "origins_json"))?;
    Ok(out)
}
fn cards(raw: Vec<J>) -> Result<Vec<J>> {
    raw.iter().map(card).collect()
}
fn raw(db: &Connection, id: &str) -> Result<J> {
    one(db, "SELECT * FROM cards WHERE id=?", [id])
}
pub fn merge(db: &Connection, input: &J, origin: &J, scope: Option<&str>) -> Result<J> {
    let word = s(input, "word").trim();
    ensure!(!word.is_empty(), "单词不能为空");
    let reading = s(input, "reading").trim();
    let id = s(input, "id");
    let mut old = rows(db, "SELECT * FROM cards WHERE id=?", [id])?.pop();
    let editing = old.is_some();
    let lang = language(
        input["lang"]
            .as_str()
            .or_else(|| old.as_ref()?.get("lang")?.as_str())
            .unwrap_or(""),
        word,
    );
    if old.is_none() && (id.is_empty() || scope.is_none()) {
        old=rows(db,"SELECT * FROM cards WHERE nfkc(word)=nfkc(?) AND nfkc(reading)=nfkc(?) AND lang=? AND (?4 IS NULL OR deck_id=?4) ORDER BY freq_order,id LIMIT 1",params![word,reading,lang,scope])?.pop()
    }
    let fresh = old.is_none();
    let old = old.unwrap_or(J::Null);
    let id = if fresh && id.is_empty() {
        uid("usr")
    } else {
        old["id"].as_str().unwrap_or(id).to_owned()
    };
    let deck = if fresh || editing {
        input["deckId"]
            .as_str()
            .or(old["deck_id"].as_str())
            .unwrap_or("inbox")
    } else {
        s(&old, "deck_id")
    };
    if deck == "inbox" {
        db.execute("INSERT OR IGNORE INTO decks(id,title,lang,group_name,sort_order) VALUES('inbox','阅读生词',?,'我的词书',50)",[lang])?;
    }
    one(db, "SELECT id FROM decks WHERE id=?", [deck])?;
    if fresh {
        db.execute(
            "INSERT INTO cards(id,deck_id,word,lang,created_at) VALUES(?,?,?,?,?)",
            params![id, deck, word, lang, now()],
        )?;
    }
    for &(col, key) in CONTENT {
        if let Some(v) = input
            .get(key)
            .filter(|_| fresh || editing || (s(&old, col).is_empty() && old[col].is_string()))
        {
            if col == "freq_order" {
                db.execute(
                    "UPDATE cards SET freq_order=? WHERE id=?",
                    params![v.as_i64().unwrap_or(999999), id],
                )?;
            } else {
                let value = match key {
                    "word" => word,
                    "reading" => reading,
                    _ => v.as_str().context("无效的词条字段")?,
                };
                db.execute(
                    &format!("UPDATE cards SET {col}=? WHERE id=?"),
                    params![value, id],
                )?;
            }
        }
    }
    let mut origins: Vec<J> = serde_json::from_str(old["origins_json"].as_str().unwrap_or("[]"))?;
    for o in array(input, "origins")
        .iter()
        .chain([&input["origin"], origin])
    {
        if o.is_object() && !origins.contains(o) {
            origins.push(o.clone())
        }
    }
    db.execute("UPDATE cards SET lang=?,origins_json=?,updated_at=?,user_edited=max(user_edited,?) WHERE id=?",params![lang,serde_json::to_string(&origins)?,now(),editing,id])?;
    if lang == "en" {
        db.execute("UPDATE cards SET furigana='' WHERE id=?", [&id])?;
    }
    if input["examples"].is_array() && (fresh || editing || s(&old, "examples_json") == "[]") {
        db.execute(
            "UPDATE cards SET examples_json=? WHERE id=?",
            params![input["examples"].to_string(), id],
        )?;
    }
    if fresh || editing {
        for k in ["starred", "suspended"] {
            if input.get(k).is_some() {
                db.execute(
                    &format!("UPDATE cards SET {k}=? WHERE id=?"),
                    params![flag(input, k), id],
                )?;
            }
        }
    }
    card(&raw(db, &id)?)
}

fn bootstrap(db: &Connection) -> Result<J> {
    let empty = int(&one(db, "SELECT count(*) n FROM decks", [])?, "n") == 0;
    if empty
        && int(
            &one(
                db,
                "SELECT (SELECT count(*) FROM settings)+(SELECT count(*) FROM cards) n",
                [],
            )?,
            "n",
        ) == 0
    {
        let data: J = serde_json::from_str(include_str!("starter.json"))?;
        for (index, (lang, title)) in [("ja", "日语"), ("en", "英语")].into_iter().enumerate() {
            let id = format!("starter-{lang}");
            db.execute(
                "INSERT INTO decks(id,title,lang,group_name,sort_order) VALUES(?,?,?,'体验词书',?)",
                params![id, format!("Kotoba {title}体验词书"), lang, index],
            )?;
            for (i, v) in array(&data, lang).iter().enumerate() {
                let t = |n: usize| v[n].as_str().unwrap_or("");
                let mut ex = vec![
                    json!({"type":"","kanji":t(6),"meaning":t(7),"furigana":if lang=="ja"{t(6).replace(t(0),t(2))}else{String::new()}}),
                ];
                for (label, form) in t(8).split('|').filter_map(|x| x.split_once('=')) {
                    ex.push(json!({"type":"変","label":label,"kanji":form,"meaning":label}))
                }
                merge(
                    db,
                    &json!({"deckId":id,"lang":lang,"word":t(0),"reading":t(1),"furigana":t(2),"pitch":t(3),"pos":t(4),"meaning":t(5),"variants":if t(0)=="color"{"colour"}else{""},"examples":ex,"freqOrder":i+1}),
                    &J::Null,
                    Some(&id),
                )?;
            }
        }
        db.execute("INSERT INTO decks(id,title,lang,group_name,sort_order) VALUES('inbox','阅读生词','ja','我的词书',50)",[])?;
        for b in array(&data, "books") {
            let title = b[0].as_str().unwrap_or("");
            save_book(
                db,
                &json!({"title":title,"chapters":[chapter(title,b[1].as_str().unwrap_or(""))]}),
            )?;
        }
    }
    for (key, val) in PREFS {
        db.execute(
            "INSERT OR IGNORE INTO settings VALUES(?,?)",
            params![key, val],
        )?;
    }
    db.execute("UPDATE settings SET value='all' WHERE key='activeDeckId' AND value NOT IN ('all','starred','mistakes-today') AND value NOT IN (SELECT id FROM decks)",[])?;
    Ok(
        json!({"wasEmpty":empty,"settings":prefs(db)?,"decks":decks(db)?,"todayStats":stats(db)?,"directory":"%APPDATA%/Kotoba"}),
    )
}
const SCOPE: &str = "(CASE
    WHEN ?1 IN ('','all') THEN c.deck_id IN (SELECT id FROM decks WHERE archived=0)
    WHEN ?1='starred' THEN c.starred=1
    WHEN ?1='mistakes-today' THEN c.id IN (SELECT card_id FROM revlog
        WHERE rating<=2 AND date(reviewed_at,'unixepoch','localtime')=date('now','localtime'))
    ELSE c.deck_id=?1 END)";
fn search(db: &Connection, a: &J) -> Result<J> {
    let filter = &a["stateFilter"];
    let state = match filter.as_str().unwrap_or(&filter.to_string()) {
        "new" | "0" => "state=0",
        "learning" => LEARNING,
        "1" => "state=1",
        "review" | "2" => "state=2",
        "3" | "relearning" => "state=3",
        "suspended" => "suspended=1",
        "mastered" => MASTERED,
        "mistakes" => MISTAKE,
        "due" => "state>0 AND suspended=0 AND due_at<unixepoch('now','localtime','start of day','+1 day','utc')",
        _ => "1",
    };
    let ids = a["cardIds"]
        .as_array()
        .filter(|ids| ids.iter().all(J::is_string))
        .map(serde_json::to_string)
        .transpose()?;
    let suspended = if flag(a, "excludeSuspended") {
        "c.suspended=0"
    } else {
        "1"
    };
    let from=format!("FROM cards c WHERE {suspended} AND {SCOPE} AND {state} AND (?2=0 OR starred=1)
        AND (?4 IS NULL OR c.id IN (SELECT value FROM json_each(?4)))
        AND (word LIKE ?3 ESCAPE '\\' OR reading LIKE ?3 ESCAPE '\\' OR meaning LIKE ?3 ESCAPE '\\' OR examples_json LIKE ?3 ESCAPE '\\')");
    let q = format!(
        "%{}%",
        s(a, "query")
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let id = s(a, "deckId");
    let star = flag(a, "starredOnly");
    let total = one(
        db,
        &format!("SELECT count(*) n {from}"),
        params![id, star, q, ids],
    )?;
    let r = rows(
        db,
        &format!("SELECT * {from} ORDER BY freq_order,id LIMIT ?5 OFFSET ?6"),
        params![
            id,
            star,
            q,
            ids,
            a["limit"].as_i64().unwrap_or(50).clamp(1, 1000),
            int(a, "offset").max(0)
        ],
    )?;
    Ok(json!({"cards":cards(r)?,"total":total["n"]}))
}
fn queue(db: &Connection, a: &J) -> Result<J> {
    let id = s(a, "deckId");
    let settings = prefs(db)?;
    let logs=format!("FROM revlog r JOIN cards c ON c.id=r.card_id WHERE {SCOPE} AND date(reviewed_at,'unixepoch','localtime')=date('now','localtime')");
    let completed=rows(db,&format!("SELECT r.id,r.card_id cardId,c.word,r.rating,r.reviewed_at reviewedAt,json_extract(prev_state_json,'$.state') prev {logs} ORDER BY r.id DESC"),[id])?;
    let limit = |k: &str, state: i64, extra: i64| {
        (s(&settings, k).parse::<i64>().unwrap_or(0) + extra
            - completed.iter().filter(|r| int(r, "prev") == state).count() as i64)
            .max(0)
    };
    let base = format!("SELECT c.* FROM cards c WHERE suspended=0 AND {SCOPE}");
    let learned = rows(
        db,
        &format!("{base} AND state IN(1,3) AND due_at<=unixepoch()+900 ORDER BY due_at,id"),
        [id],
    )?;
    let due=rows(db,&format!("{base} AND state=2 AND due_at<unixepoch('now','localtime','start of day','+1 day','utc') ORDER BY due_at,id LIMIT ?2"),params![id,limit("dailyReviewLimit",2,0)])?;
    let new = rows(
        db,
        &format!("{base} AND state=0 ORDER BY freq_order,id LIMIT ?2"),
        params![
            id,
            limit("dailyNewLimit", 0, int(a, "extraNew").clamp(0, 100000))
        ],
    )?;
    let counts = json!({"intraday":learned.len(),"due":due.len(),"newAvailable":new.len(),"completedToday":completed.len()});
    let items = match s(a, "mode") {
        "cram" => rows(db, &format!("{base} ORDER BY random() LIMIT 50"), [id])?,
        "dictation" => rows(db, &format!("{base} ORDER BY (state IN(1,3)) DESC,(state=2) DESC,starred DESC,freq_order,id LIMIT 2000"), [id])?,
        mode => {
            let mut out = learned;
            for i in 0..due.len().max(new.len()) {
                out.extend(due.get(i).cloned());
                out.extend(new.get(i).cloned());
            }
            if mode == "srs" && id == "mistakes-today" {
                out.extend(rows(db, &format!("{base} AND state=2 AND due_at>=unixepoch('now','localtime','start of day','+1 day','utc') ORDER BY due_at,id"), [id])?);
            }
            out
        }
    };
    Ok(json!({"cards":cards(items)?,"counts":counts,"completed":completed}))
}
fn snapshot(db: &Connection, id: &str, v: &J) -> Result<()> {
    for k in fsrs::FIELDS {
        db.execute(
            &format!("UPDATE cards SET {k}=? WHERE id=?"),
            params![num(v, k), id],
        )?;
    }
    Ok(())
}
pub(super) fn rate(db: &Connection, a: &J) -> Result<J> {
    let id = s(a, "cardId");
    let grade = int(a, "rating");
    ensure!((1..=4).contains(&grade), "无效评分");
    let r = raw(db, id)?;
    ensure!(
        s(a, "mode") != "dictation" || !flag(&r, "suspended"),
        "该词条已挂起，请重新加载听写"
    );
    let now = now();
    let next = &fsrs::outcomes(&r, now)[grade as usize - 1];
    let mut old = json!({});
    for &k in fsrs::FIELDS {
        old[k] = r[k].clone()
    }
    if !s(a, "roundId").is_empty() {
        old["roundId"] = a["roundId"].clone();
        old["typed"] = json!(s(a, "typed"));
    }
    snapshot(db, id, next)?;
    db.execute("INSERT INTO revlog(card_id,deck_id,rating,mode,prev_state_json,new_state,scheduled_days,duration_ms,reviewed_at) VALUES(?,?,?,?,?,?,?,?,?)",params![id,s(&r,"deck_id"),grade,a["mode"].as_str().unwrap_or("srs"),old.to_string(),int(next,"state"),int(next,"scheduled_days"),int(a,"durationMs").max(0),now])?;
    Ok(
        json!({"reviewId":db.last_insert_rowid(),"card":card(&raw(db,id)?)?,"decks":decks(db)?,"todayStats":stats(db)?,"requeueIntraday":int(next,"state")!=2}),
    )
}
fn undo_review(db: &Connection, a: &J) -> Result<J> {
    let log = rows(db, &format!("SELECT r.* FROM revlog r JOIN cards c ON c.id=r.card_id WHERE {SCOPE}
        AND date(r.reviewed_at,'unixepoch','localtime')=date('now','localtime') AND (?2!='study' OR r.mode!='dictation')
        ORDER BY r.id DESC LIMIT 1"), params![s(a,"deckId"),s(a,"mode")])?.pop().context("当前词书今天没有可以撤销的复习")?;
    let id = s(&log, "card_id");
    let review = int(&log, "id");
    let duration = int(&log, "duration_ms");
    let mut state: J = serde_json::from_str(s(&log, "prev_state_json"))?;
    let round = s(&state, "roundId").to_owned();
    db.execute("DELETE FROM revlog WHERE id=?", [review])?;
    for later in rows(
        db,
        "SELECT * FROM revlog WHERE card_id=? AND id>? ORDER BY id",
        params![id, review],
    )? {
        let mut baseline: J = serde_json::from_str(s(&later, "prev_state_json"))?;
        for &key in fsrs::FIELDS {
            baseline[key] = state[key].clone();
        }
        state = fsrs::outcomes(&state, int(&later, "reviewed_at"))
            [int(&later, "rating") as usize - 1]
            .clone();
        db.execute(
            "UPDATE revlog SET prev_state_json=?,new_state=?,scheduled_days=? WHERE id=?",
            params![
                baseline.to_string(),
                int(&state, "state"),
                int(&state, "scheduled_days"),
                int(&later, "id")
            ],
        )?;
    }
    snapshot(db, id, &state)?;
    let mut result = json!({"restoredCard":card(&raw(db,id)?)?,"decks":decks(db)?,"todayStats":stats(db)?,
                             "roundId":round,"durationMs":duration,"reviewId":review});
    if round.is_empty() {
        return Ok(result);
    }
    let prior = rows(
        db,
        "SELECT rating,json_extract(prev_state_json,'$.typed') typed FROM revlog WHERE card_id=?
                         AND json_extract(prev_state_json,'$.roundId')=? ORDER BY id DESC LIMIT 1",
        params![id, round],
    )?
    .pop()
    .unwrap_or(J::Null);
    let rating = int(&prior, "rating");
    result["previousRating"] = json!(rating);
    result["previousTyped"] = json!(s(&prior, "typed"));
    if let Some(session) = rows(
        db,
        "SELECT items_json FROM study_sessions WHERE id=? AND kind='study'",
        [&round],
    )?
    .pop()
    {
        let mut items: Vec<J> = serde_json::from_str(s(&session, "items_json"))?;
        if let Some(i) = items.iter().position(|item| s(item, "cardId") == id) {
            if rating == 0 {
                items.remove(i);
            } else {
                items[i]["status"] = json!(if rating >= 3 { "perfect" } else { "miss" });
                items[i]["typed"] = result["previousTyped"].clone();
                items[i]["durationMs"] = json!((int(&items[i], "durationMs") - duration).max(0));
            }
        }
        let reopen = s(a, "reopenSessionId") == round;
        if reopen {
            result["reopenedItems"] = json!(items);
        }
        if reopen || items.is_empty() {
            db.execute("DELETE FROM study_sessions WHERE id=?", [&round])?;
        } else {
            let correct = items.iter().filter(|i| s(i, "status") == "perfect").count();
            let score = (correct as f64 * 100.0 / items.len() as f64).round() as i64;
            db.execute("UPDATE study_sessions SET items_json=?,total_count=?,correct_count=?,score=?,duration_ms=max(0,duration_ms-?) WHERE id=?",
                       params![serde_json::to_string(&items)?, items.len(), correct, score, duration, round])?;
        }
    }
    Ok(result)
}
fn analytics(db: &Connection, id: &str) -> Result<J> {
    let logs = format!(" FROM revlog r JOIN cards c ON r.card_id=c.id WHERE {SCOPE}");
    let mut result=one(db,&format!("SELECT count(*) totalReviews,coalesce(avg(rating>1),1.0) retentionRate,coalesce(avg(duration_ms),0) avgDurationMs {logs}"),[id])?;
    let heat=rows(db,&format!("SELECT date(reviewed_at,'unixepoch','localtime') d,count(*) n {logs} AND reviewed_at>=unixepoch('now','localtime','start of day','-179 days','utc') GROUP BY d"),[id])?;
    let due=rows(db,&format!("SELECT max(date(due_at,'unixepoch','localtime'),date('now','localtime')) d,count(*) n FROM cards c WHERE {SCOPE} AND state>0 AND suspended=0 AND due_at<unixepoch('now','localtime','start of day','+14 days','utc') GROUP BY d"),[id])?;
    let day = |i: i64| (Local::now().date_naive() + Duration::days(i)).to_string();
    let count = |v: &[J], date: &str| {
        v.iter()
            .find(|r| s(r, "d") == date)
            .map(|r| int(r, "n"))
            .unwrap_or(0)
    };
    result["heatmap"] = json!((-179..=0)
        .map(|i| json!({"date":day(i),"count":count(&heat,&day(i))}))
        .collect::<Vec<_>>());
    result["forecast"] = json!((0..14)
        .map(|i| json!({"dayOffset":i,"date":&day(i)[5..],"due":count(&due,&day(i))}))
        .collect::<Vec<_>>());
    result["stateBreakdown"]=one(db,&format!("SELECT count(*) FILTER(WHERE state=0) new,count(*) FILTER(WHERE state IN(1,3)) learning,count(*) FILTER(WHERE state=2 AND stability<14) review,count(*) FILTER(WHERE {MASTERED}) mastered FROM cards c WHERE {SCOPE}"),[id])?;
    Ok(result)
}
const BOOK:&str="id,title,filename,format,original_file originalFile,ocr,json_array_length(chapters_json) chapterCount,reading_chapter readingChapter,reading_scroll readingScroll,imported_at importedAt";
pub fn chapter(title: &str, text: &str) -> J {
    json!({"title":title,"paragraphs":text.lines().map(str::trim).filter(|l|!l.is_empty()).collect::<Vec<_>>()})
}
pub fn markdown_chapters(title: &str, text: &str) -> Vec<J> {
    let mut chapters = Vec::new();
    let mut heading = title;
    let mut paragraphs = Vec::new();
    for line in text.split(['\r', '\n']) {
        if let Some(h) = line.strip_prefix("# ").or_else(|| line.strip_prefix("## ")) {
            if !paragraphs.is_empty() {
                chapters.push(json!({"title":heading,"paragraphs":paragraphs}));
                paragraphs.clear();
            }
            heading = h.trim();
        } else if !line.trim().is_empty() {
            paragraphs.push(line.trim());
        }
    }
    if !paragraphs.is_empty() {
        chapters.push(json!({"title":heading,"paragraphs":paragraphs}));
    }
    chapters
}
fn book(db: &Connection, id: &str) -> Result<J> {
    let mut b = one(
        db,
        &format!("SELECT {BOOK},chapters_json FROM books WHERE id=?"),
        [id],
    )?;
    b["chapters"] = serde_json::from_str(s(&b, "chapters_json"))?;
    b.as_object_mut().unwrap().remove("chapters_json");
    Ok(b)
}
pub fn save_book(db: &Connection, b: &J) -> Result<J> {
    ensure!(
        array(b, "chapters")
            .iter()
            .any(|c| !array(c, "paragraphs").is_empty()),
        "正文为空"
    );
    let chapters = b["chapters"].to_string();
    let id = digest(chapters.as_bytes());
    db.execute("INSERT INTO books(id,title,filename,format,original_file,ocr,chapters_json,imported_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,filename=excluded.filename,format=excluded.format,original_file=excluded.original_file,ocr=excluded.ocr",params![id,s(b,"title"),s(b,"filename"),b["format"].as_str().unwrap_or("txt"),s(b,"originalFile"),flag(b,"ocr"),chapters,now()])?;
    book(db, &id)
}
fn save_deck(db: &Connection, a: &J) -> Result<String> {
    let id = s(a, "id");
    let current = if id.is_empty() {
        J::Null
    } else {
        rows(db, "SELECT * FROM decks WHERE id=?", [id])?
            .pop()
            .context("找不到词书")?
    };
    let title = a["title"].as_str().unwrap_or(s(&current, "title")).trim();
    let lang = a["lang"].as_str().unwrap_or(s(&current, "lang"));
    ensure!(
        !title.is_empty() && ["ja", "en"].contains(&lang),
        "请填写词书名称和语言"
    );
    let group = a["groupName"]
        .as_str()
        .unwrap_or(s(&current, "group_name"))
        .trim();
    let group = if group.is_empty() {
        "我的词书"
    } else {
        group
    };
    let archived = a["archived"]
        .as_bool()
        .unwrap_or(flag(&current, "archived"));
    let pinned = a["pinned"].as_bool().unwrap_or(flag(&current, "pinned"));
    if !id.is_empty() {
        db.execute(
            "UPDATE decks SET title=?,lang=?,group_name=?,archived=?,pinned=? WHERE id=?",
            params![title, lang, group, archived, pinned, id],
        )?;
        return Ok(id.to_owned());
    }
    let id = uid("deck");
    db.execute(
        "INSERT INTO decks(id,title,lang,group_name,archived,pinned,sort_order)
                SELECT ?,?,?,?,?,?,coalesce(max(sort_order),0)+1 FROM decks",
        params![id, title, lang, group, archived, pinned],
    )?;
    Ok(id)
}
pub fn vocabulary(c: &J) -> Result<J> {
    let mut out = json!({});
    for k in [
        "lang", "word", "reading", "furigana", "pitch", "pos", "meaning", "variants", "cardType",
    ] {
        if let Some(v) = c.get(k) {
            out[k] = v.clone()
        }
    }
    let mut ex: Vec<J> = if let Some(text) = c["examples_json"].as_str() {
        serde_json::from_str(text)?
    } else {
        array(c, "examples").to_vec()
    };
    for e in &mut ex {
        if let Some(map) = e.as_object_mut() {
            map.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "type" | "label" | "kanji" | "reading" | "furigana" | "meaning"
                )
            });
        }
    }
    out["examples"] = json!(ex);
    Ok(out)
}
pub fn shared(db: &Connection, id: &str) -> Result<J> {
    let deck = one(
        db,
        "SELECT title,lang,group_name groupName FROM decks WHERE id=?",
        [id],
    )?;
    let items = cards(rows(
        db,
        "SELECT * FROM cards WHERE deck_id=? ORDER BY freq_order,id",
        [id],
    )?)?
    .iter()
    .map(vocabulary)
    .collect::<Result<Vec<_>>>()?;
    Ok(json!({"format":"kotoba-deck","version":1,"deck":deck,"cards":items}))
}
pub fn backup(db: &Connection, tsv: bool) -> Result<Vec<u8>> {
    if tsv {
        let fields = [
            "word", "reading", "meaning", "deck_id", "pitch", "pos", "note",
        ];
        let mut lines = vec![fields.join("\t")];
        for r in rows(db, "SELECT * FROM cards ORDER BY deck_id,freq_order,id", [])? {
            lines.push(
                fields
                    .iter()
                    .map(|k| {
                        let cell = s(&r, k).replace(['\t', '\r', '\n'], " ");
                        if cell.starts_with(['=', '+', '-', '@']) {
                            format!("'{cell}")
                        } else {
                            cell
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\t"),
            )
        }
        return Ok(lines.join("\n").into_bytes());
    }
    let mut out = json!({"version":2,"settings":prefs(db)?.as_object().unwrap().iter().map(|(k,v)|json!({"key":k,"value":v})).collect::<Vec<_>>()});
    for &table in BACKUP_TABLES.iter().filter(|&&t| t != "settings") {
        out[table] = json!(rows(db, &format!("SELECT * FROM {table}"), [])?)
    }
    Ok(serde_json::to_vec(&out)?)
}
pub fn rpc(db: &Connection, method: &str, a: &J) -> Result<J> {
    let id = s(a, "cardId");
    let chat = a["chatId"].as_str().unwrap_or("global");
    Ok(match method {
        "bootstrap" => bootstrap(db)?,
        "getStudyQueue" => queue(db, a)?,
        "rateCard" => rate(db, a)?,
        "searchCards" => search(db, a)?,
        "getAnalytics" => analytics(db, s(a, "deckId"))?,
        "saveStudySession" => sessions::save(db, a)?,
        "listStudySessions" => sessions::list(db, a)?,
        "deleteStudySession" => {
            db.execute("DELETE FROM study_sessions WHERE id=?", [s(a, "id")])?;
            json!({"ok":true})
        }
        "getDictationProgress" => sessions::get_progress(db, a)?,
        "saveDictationProgress" => sessions::save_progress(db, a)?,
        "resetDictationProgress" => sessions::reset_progress(db, a)?,
        "undoReview" => undo_review(db, a)?,
        "saveCard" => json!({"card":merge(db,&a["card"],&a["origin"],None)?}),
        "batchSaveCards" => {
            let saved = a["cards"]
                .as_array()
                .context("缺少卡片列表")?
                .iter()
                .map(|c| merge(db, c, &a["origin"], None))
                .collect::<Result<Vec<_>>>()?;
            json!({"cards":saved,"saved":saved.len(),"count":saved.len()})
        }
        "updateCardMeta" => {
            for k in ["starred", "suspended"] {
                if a.get(k).is_some() {
                    db.execute(
                        &format!("UPDATE cards SET {k}=?,updated_at=? WHERE id=?"),
                        params![flag(a, k), now(), id],
                    )?;
                }
            }
            if let Some(note) = a["note"].as_str() {
                db.execute(
                    "UPDATE cards SET note=?,updated_at=? WHERE id=?",
                    params![note, now(), id],
                )?;
            }
            if flag(a, "resetFsrs") {
                snapshot(db, id, &json!({"updated_at":now()}))?;
            }
            json!({"card":card(&raw(db,id)?)?})
        }
        "deleteCard" => {
            for table in ["revlog", "anki_source_notes"] {
                db.execute(&format!("DELETE FROM {table} WHERE card_id=?"), [id])?;
            }
            db.execute("DELETE FROM chats WHERE id='card:'||?", [id])?;
            db.execute("DELETE FROM cards WHERE id=?", [id])?;
            json!({"deleted":true})
        }
        "saveDeck" => json!({"deckId":save_deck(db,a)?}),
        "deleteDeck" => {
            let id = s(a, "id");
            for table in ["revlog", "anki_source_notes"] {
                db.execute(&format!("DELETE FROM {table} WHERE card_id IN(SELECT id FROM cards WHERE deck_id=?)"),[id])?;
            }
            db.execute(
                "DELETE FROM chats WHERE id IN(SELECT 'card:'||id FROM cards WHERE deck_id=?)",
                [id],
            )?;
            db.execute("DELETE FROM cards WHERE deck_id=?", [id])?;
            db.execute("DELETE FROM dictation_progress WHERE deck_id=?", [id])?;
            db.execute("DELETE FROM decks WHERE id=?", [id])?;
            db.execute(
                "UPDATE settings SET value='all' WHERE key='activeDeckId' AND value=?",
                [id],
            )?;
            json!({"decks":decks(db)?})
        }
        "importDeck" => {
            let items = array(a, "cards");
            ensure!(!items.is_empty(), "请选择词条");
            let id = if a["deck"].is_object() {
                save_deck(db, &a["deck"])?
            } else {
                s(a, "deckId").to_string()
            };
            for mut c in items.iter().cloned() {
                c.as_object_mut().context("无效词条")?.remove("id");
                c["deckId"] = json!(id);
                merge(db, &c, &J::Null, Some(&id))?;
            }
            json!({"deckId":id,"saved":items.len()})
        }
        "saveSettings" => {
            for (k, v) in a["settings"].as_object().context("无效设置")? {
                ensure!(PREFS.iter().any(|x| x.0 == k), "未知偏好设置");
                ensure!(
                    v.is_string() || v.is_number() || v.is_boolean(),
                    "设置值无效"
                );
                let val = v
                    .as_str()
                    .map(String::from)
                    .unwrap_or_else(|| v.to_string());
                if k.ends_with("Limit") {
                    ensure!((0..=100000).contains(&val.parse::<i64>()?), "无效限额")
                }
                if k == "readerFontSize" {
                    ensure!((14..=26).contains(&val.parse::<i64>()?), "无效阅读字号")
                }
                db.execute(
                    "INSERT OR REPLACE INTO settings VALUES(?,?)",
                    params![k, val],
                )?;
            }
            json!({"settings":prefs(db)?})
        }
        "listBooks" => {
            json!({"books":rows(db,&format!("SELECT {BOOK} FROM books ORDER BY imported_at DESC,title"),[])?})
        }
        "getBook" => json!({"book":book(db,s(a,"bookId"))?}),
        "saveBookProgress" => {
            db.execute("UPDATE books SET reading_chapter=max(0,min(?,json_array_length(chapters_json)-1)),reading_scroll=max(0,?) WHERE id=?",params![int(a,"chapter"),num(a,"scroll"),s(a,"bookId")])?;
            json!({"saved":true})
        }
        "deleteBook" => {
            let id = s(a, "bookId");
            db.execute("DELETE FROM books WHERE id=?", [id])?;
            db.execute("DELETE FROM chats WHERE id=?", [format!("book:{id}")])?;
            json!({"deleted":true})
        }
        "importText" => {
            let title = if s(a, "title").is_empty() {
                "粘贴的文本"
            } else {
                s(a, "title")
            };
            json!({"book":save_book(db,&json!({"title":title,"chapters":markdown_chapters(title,s(a,"text"))}))?})
        }
        "getChat" => {
            let logs = rows(db, "SELECT messages_json FROM chats WHERE id=?", [chat])?;
            let msgs: J =
                serde_json::from_str(logs.first().map(|r| s(r, "messages_json")).unwrap_or("[]"))?;
            json!({"messages":msgs})
        }
        "saveChat" => {
            ensure!(a["messages"].is_array(), "缺少消息");
            db.execute(
                "INSERT OR REPLACE INTO chats VALUES(?,?,?)",
                params![chat, a["messages"].to_string(), now()],
            )?;
            json!({"saved":true,"messages":a["messages"]})
        }
        "lookup" => {
            let term = s(a, "text").trim();
            let matches = cards(rows(
                db,
                "SELECT * FROM cards WHERE ?1!='' AND (nfkc(word)=nfkc(?1) COLLATE unicase
                    OR nfkc(reading)=nfkc(?1) COLLATE unicase)
                 ORDER BY (word=?1 OR reading=?1) DESC,freq_order,id LIMIT 30",
                [term],
            )?)?;
            json!({"term":term,"lemmas":[term],"localMatches":matches,"definition":"","systemDefinition":"","source":"Kotoba"})
        }
        _ => bail!("未知模块接口：{method}"),
    })
}

const BACKUP_TABLES: &[&str] = &[
    "decks",
    "cards",
    "revlog",
    "books",
    "chats",
    "anki_source_notes",
    "study_sessions",
    "dictation_progress",
    "settings",
];

fn valid_counters(v: &J) -> bool {
    (0..=3).contains(&int(v, "state"))
        && ["reps", "lapses"]
            .iter()
            .all(|&k| v[k].as_i64().is_some_and(|n| (0..i64::MAX).contains(&n)))
}

fn valid_backup_json(column: &str, text: &str, row: &J) -> bool {
    let Ok(v) = serde_json::from_str::<J>(text) else {
        return false;
    };
    match column {
        "prev_state_json" => {
            fsrs::FIELDS
                .iter()
                .filter(|&&k| k != "updated_at")
                .all(|&k| v[k].is_number())
                && valid_counters(&v)
        }
        "progress_json" => {
            v.is_object()
                && s(&v, "deckId") == s(row, "deck_id")
                && s(&v, "drillType") == s(row, "drill_type")
                && matches!(s(&v, "drillType"), "word" | "conjugation" | "mock")
                && [
                    "order",
                    "mockIds",
                    "mockAnswers",
                    "completedCardIds",
                    "missedCardIds",
                ]
                .iter()
                .all(|&k| {
                    v.get(k).is_none_or(|x| {
                        x.as_array().is_some_and(|ids| ids.iter().all(J::is_string))
                    })
                })
                && v.get("entries").is_none_or(|x| {
                    x.as_array()
                        .is_some_and(|items| items.iter().all(J::is_object))
                })
        }
        "items_json" => v.as_array().is_some_and(|items| {
            !items.is_empty()
                && items.len() as i64 == int(row, "total_count")
                && matches!(s(row, "kind"), "study" | "dictation" | "mock")
                && items.iter().all(|i| {
                    !s(i, "cardId").is_empty()
                        && matches!(s(i, "status"), "perfect" | "kana_only" | "miss")
                })
                && items.iter().filter(|i| s(i, "status") == "perfect").count() as i64
                    == int(row, "correct_count")
        }),
        _ => v.as_array().is_some_and(|list| {
            list.iter().all(|item| {
                item.is_object()
                    && match column {
                        "chapters_json" => item["paragraphs"]
                            .as_array()
                            .is_some_and(|p| p.iter().all(J::is_string)),
                        "messages_json" => item["role"].is_string() && item["content"].is_string(),
                        _ => true,
                    }
            })
        }),
    }
}

pub fn restore_backup(db: &mut Connection, root: &Path, data: &J) -> Result<J> {
    use std::collections::HashSet;
    ensure!(
        data.get("version").is_none_or(|v| v.as_i64() == Some(2)),
        "不支持的备份版本"
    );
    let mut columns = HashMap::new();
    for &table in BACKUP_TABLES {
        let records = data[table]
            .as_array()
            .with_context(|| format!("备份无效：缺少或损坏的数据表 {table}"))?;
        let fields = rows(db, &format!("PRAGMA table_info({table})"), [])?;
        let mut seen = HashSet::new();
        for row in records {
            let mut key = Vec::new();
            for field in &fields {
                let col = s(field, "name");
                let val = row
                    .get(col)
                    .with_context(|| format!("备份字段缺失：{table}.{col}"))?;
                let pk = int(field, "pk") > 0;
                let valid = match s(field, "type") {
                    "INTEGER" => val.as_i64().is_some(),
                    "REAL" => val.is_number(),
                    "TEXT" => val.as_str().is_some_and(|t| {
                        (!pk || !t.is_empty())
                            && (!col.ends_with("_json") || valid_backup_json(col, t, row))
                    }),
                    _ => false,
                };
                ensure!(
                    valid || (val.is_null() && !pk && int(field, "notnull") == 0),
                    "备份字段无效：{table}.{col}"
                );
                if pk {
                    key.push(val.to_string());
                }
            }
            ensure!(seen.insert(key), "备份主键重复：{table}");
        }
        columns.insert(
            table,
            fields
                .iter()
                .map(|f| s(f, "name").to_owned())
                .collect::<Vec<_>>(),
        );
    }
    let decks: HashSet<_> = array(data, "decks").iter().map(|d| s(d, "id")).collect();
    let cards: HashSet<_> = array(data, "cards").iter().map(|c| s(c, "id")).collect();
    ensure!(
        array(data, "cards")
            .iter()
            .all(|c| decks.contains(s(c, "deck_id"))
                && !s(c, "word").is_empty()
                && valid_counters(c))
            && array(data, "revlog")
                .iter()
                .all(|r| cards.contains(s(r, "card_id")) && (1..=4).contains(&int(r, "rating")))
            && array(data, "anki_source_notes")
                .iter()
                .all(|r| cards.contains(s(r, "card_id"))),
        "备份中的词书、词条或评分记录无效"
    );
    for pref in array(data, "settings") {
        let v = s(pref, "value").parse::<i64>().unwrap_or(-1);
        match s(pref, "key") {
            "dailyNewLimit" | "dailyReviewLimit" => ensure!((0..=100000).contains(&v), "无效限额"),
            "readerFontSize" => ensure!((14..=26).contains(&v), "无效阅读字号"),
            _ => (),
        }
    }
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let backup_path = root.join(format!(
        "kotoba.db.pre-restore-{}-{}.bak",
        now(),
        uuid::Uuid::new_v4()
    ));
    let source = Connection::open_with_flags(
        root.join("kotoba.db"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    if let Err(err) = source.backup(rusqlite::DatabaseName::Main, &backup_path, None) {
        let _ = fs::remove_file(backup_path);
        bail!("无法保存还原前数据库快照：{err}");
    }
    Connection::open(&backup_path)?.execute_batch("PRAGMA journal_mode=DELETE")?;
    for &table in BACKUP_TABLES {
        tx.execute(&format!("DELETE FROM {table}"), [])?;
        let names = &columns[table];
        let marks = vec!["?"; names.len()].join(",");
        let mut insert = tx.prepare(&format!(
            "INSERT INTO {table}({}) VALUES({marks})",
            names.join(",")
        ))?;
        for row in array(data, table) {
            if table == "settings" && !PREFS.iter().any(|p| p.0 == s(row, "key")) {
                continue;
            }
            let values = names.iter().map(|k| {
                use rusqlite::types::Value;
                let v = &row[k.as_str()];
                if let Some(text) = v.as_str() {
                    Value::Text(text.to_owned())
                } else if let Some(n) = v.as_i64() {
                    Value::Integer(n)
                } else if let Some(n) = v.as_f64() {
                    Value::Real(n)
                } else {
                    Value::Null
                }
            });
            insert.execute(rusqlite::params_from_iter(values))?;
        }
    }
    let settings = prefs(&tx)?;
    let active = s(&settings, "activeDeckId");
    if !matches!(active, "all" | "starred" | "mistakes-today") && !decks.contains(active) {
        tx.execute(
            "INSERT OR REPLACE INTO settings VALUES('activeDeckId','all')",
            [],
        )?;
    }
    tx.commit()?;
    Ok(
        json!({"restored":true,"counts":{"decks":decks.len(),"cards":cards.len(),"revlog":array(data,"revlog").len(),
        "books":array(data,"books").len(),"sessions":array(data,"study_sessions").len()}}),
    )
}
