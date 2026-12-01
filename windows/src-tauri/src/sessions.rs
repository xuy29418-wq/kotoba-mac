// The RPC dispatcher wraps each call in a single database transaction.
use crate::{array, int, now, s, store, J};
use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::json;

const SESSION_COLUMNS: &str = "id, deck_id deckId, deck_title deckTitle, deck_lang deckLang, kind,
    total_count totalCount, correct_count correctCount, score, duration_ms durationMs,
    items_json, created_at createdAt";

fn session_object(mut row: J) -> Result<J> {
    row["items"] = serde_json::from_str(s(&row, "items_json"))?;
    row.as_object_mut().unwrap().remove("items_json");
    Ok(row)
}

pub fn save(db: &Connection, input: &J) -> Result<J> {
    let kind = s(input, "kind");
    let deck = s(input, "deckId");
    let items = array(input, "items");
    ensure!(
        matches!(kind, "study" | "dictation" | "mock")
            && !deck.is_empty()
            && !items.is_empty()
            && items.iter().all(J::is_object),
        "没有可存档的练习"
    );
    let id = input["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string().to_uppercase());
    let correct = items
        .iter()
        .filter(|item| s(item, "status") == "perfect")
        .count();
    let score = input["score"]
        .as_i64()
        .unwrap_or_else(|| (correct as f64 * 100.0 / items.len() as f64).round() as i64);
    ensure!((0..=100).contains(&score), "分数超出范围");

    let deck_info = store::rows(db, "SELECT title,lang FROM decks WHERE id=?", [deck])?.pop();
    let inserted = db.execute(
        "INSERT INTO study_sessions(id,deck_id,deck_title,deck_lang,kind,total_count,correct_count,score,
             duration_ms,items_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
        params![id, deck, deck_info.as_ref().map_or(s(input, "deckTitle"), |d| s(d, "title")),
                deck_info.as_ref().map_or(s(input, "deckLang"), |d| s(d, "lang")),
                kind, items.len(), correct, score, int(input, "durationMs").max(0),
                serde_json::to_string(items)?, now()],
    )?;
    // Only the first insert owns the final rating, including after a lost response.
    let mut result = if inserted == 1 && kind == "study" && input["finalRating"].is_object() {
        store::rate(db, &input["finalRating"])?
    } else {
        json!({})
    };

    if input["drillType"].is_string() {
        let key = progress_key(input)?;
        if let Some(progress) = read_progress(db, key)?.filter(|p| s(p, "roundId") == id) {
            if progress["restore"].is_object() {
                db.execute(
                    "UPDATE dictation_progress SET progress_json=? WHERE deck_id=? AND drill_type=?",
                    params![progress["restore"].to_string(), key[0], key[1]],
                )?;
            } else {
                reset_progress(db, input)?;
            }
        }
    }
    let row = store::one(
        db,
        &format!("SELECT {SESSION_COLUMNS} FROM study_sessions WHERE id=?"),
        [&id],
    )?;
    result["sessionId"] = json!(id);
    result["session"] = session_object(row)?;
    Ok(result)
}

pub fn list(db: &Connection, input: &J) -> Result<J> {
    let deck = s(input, "deckId");
    let filter = if deck.is_empty() {
        ""
    } else {
        "WHERE deck_id=?1"
    };
    let limit = input["limit"].as_i64().unwrap_or(30).clamp(1, 500);
    let rows = store::rows(
        db,
        &format!(
            "SELECT {SESSION_COLUMNS} FROM study_sessions {filter}
        ORDER BY created_at DESC,rowid DESC LIMIT ?2 OFFSET ?3"
        ),
        params![deck, limit, int(input, "offset").max(0)],
    )?;
    let sessions = rows
        .into_iter()
        .map(session_object)
        .collect::<Result<Vec<_>>>()?;
    Ok(json!({"sessions": sessions}))
}

fn progress_key(input: &J) -> Result<[&str; 2]> {
    let deck = s(input, "deckId");
    let drill = s(input, "drillType");
    ensure!(
        !deck.is_empty() && matches!(drill, "word" | "conjugation" | "mock"),
        "听写范围无效"
    );
    Ok([deck, drill])
}

fn read_progress(db: &Connection, key: [&str; 2]) -> Result<Option<J>> {
    let stored: Option<String> = db
        .query_row(
            "SELECT progress_json FROM dictation_progress WHERE deck_id=? AND drill_type=?",
            key,
            |row| row.get(0),
        )
        .optional()?;
    Ok(stored.as_deref().map(serde_json::from_str).transpose()?)
}

pub fn get_progress(db: &Connection, input: &J) -> Result<J> {
    Ok(json!({"progress": read_progress(db, progress_key(input)?)?}))
}

pub fn save_progress(db: &Connection, input: &J) -> Result<J> {
    let key = progress_key(input)?;
    let mut progress = input.as_object().context("听写范围无效")?.clone();
    let rating = progress.remove("rating").filter(J::is_object);
    let latest: i64 = db.query_row(
        "SELECT coalesce(max(json_extract(progress_json,'$.updatedAt')),0) FROM dictation_progress WHERE deck_id=?",
        [key[0]], |row| row.get(0),
    )?;
    let next = latest.checked_add(1).context("听写进度时间超出范围")?;
    progress.insert(
        "updatedAt".into(),
        json!(next.max(chrono::Utc::now().timestamp_millis())),
    );

    let mut result = json!({"ok":true});
    if let Some(rating) = rating {
        let already_rated = read_progress(db, key)?.is_some_and(|previous| {
            s(&previous, "roundId") == s(input, "roundId")
                && array(&previous, "completedCardIds")
                    .iter()
                    .any(|v| v.as_str() == Some(s(&rating, "cardId")))
        });
        if !already_rated {
            result = store::rate(db, &rating)?;
        }
    }
    db.execute(
        "INSERT OR REPLACE INTO dictation_progress(deck_id,drill_type,progress_json) VALUES(?,?,?)",
        params![key[0], key[1], serde_json::to_string(&progress)?],
    )?;
    Ok(result)
}

pub fn reset_progress(db: &Connection, input: &J) -> Result<J> {
    db.execute(
        "DELETE FROM dictation_progress WHERE deck_id=? AND drill_type=?",
        progress_key(input)?,
    )?;
    Ok(json!({"ok":true}))
}
