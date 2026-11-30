use super::*;
use tempfile::tempdir;

#[test]
fn fsrs_vectors_cover_learning_review_and_relearning() {
    let now = 1_700_000_000;
    let r = json!({"state":2,"stability":10.0,"difficulty":5.0,"last_review_at":now-864000});
    let next = fsrs::outcomes(&r, now);
    for (row, target) in next.iter().zip([
        2.107696257677866,
        15.31391211425268,
        32.95426399245219,
        78.62865848463356,
    ]) {
        assert!((num(row, "stability") - target).abs() < 1e-8)
    }
    assert_eq!(int(&next[0], "state"), 3);
    assert_eq!(int(&next[0], "lapses"), 1);
    assert_eq!(int(&next[0], "due_at"), now + 120);
    let relearn = fsrs::outcomes(&next[0], now + 120);
    assert_eq!(int(&relearn[1], "state"), 3);
    assert_eq!(int(&relearn[2], "state"), 2);
    let fresh = fsrs::outcomes(&J::Null, now);
    assert_eq!(
        fresh
            .iter()
            .map(|r| int(r, "due_at") - now)
            .collect::<Vec<_>>(),
        [60, 360, 3 * 86400, 16 * 86400]
    );
    assert_eq!(
        int(&fsrs::outcomes(&fresh[0], now + 60)[2], "scheduled_days"),
        1
    );
    for p in next[1..].windows(2) {
        assert!(num(&p[0], "scheduled_days") < num(&p[1], "scheduled_days"))
    }
}
#[test]
fn starter_seeding_is_idempotent_across_reopens() -> Result<()> {
    let dir = tempdir()?;
    let path = dir.path().join("kotoba.db");
    {
        let db = store::open(&path)?;
        let r = store::rpc(&db, "bootstrap", &json!({}))?;
        assert_eq!(r["wasEmpty"], true);
        assert_eq!(r["settings"]["activeDeckId"], "starter-ja");
        assert_eq!(r["decks"][0]["total"], 16);
        assert_eq!(r["decks"][1]["total"], 12);
    }
    let db = store::open(&path)?;
    let r = store::rpc(&db, "bootstrap", &json!({}))?;
    assert_eq!(r["wasEmpty"], false);
    assert_eq!(array(&r, "decks").len(), 3);
    assert_eq!(
        array(&store::rpc(&db, "listBooks", &J::Null)?, "books").len(),
        2
    );
    let q = store::rpc(&db, "getStudyQueue", &json!({"deckId":"starter-en"}))?;
    assert_eq!(array(&q, "cards").len(), 12);
    assert_eq!(q["cards"][0]["word"], "ephemeral");
    assert_eq!(q["cards"][2]["variants"], "colour");
    Ok(())
}
#[test]
fn bilingual_crud_identity_notes_and_undo() -> Result<()> {
    let dir = tempdir()?;
    let app = App::open(dir.path().into())?;
    let call = |m, a: J| app.transaction(|db| store::rpc(db, m, &a));
    call("bootstrap", J::Null)?;
    let first = call(
        "saveCard",
        json!({"card":{"word":"ｶﾞﾗｽ","reading":"がらす","meaning":"玻璃"}}),
    )?;
    let id = &first["card"]["id"];
    let merged = call(
        "batchSaveCards",
        json!({"cards":[{"word":"ガラス","reading":"がらす","meaning":"重复"}],"origin":{"title":"阅读"}}),
    )?;
    assert_eq!(&merged["cards"][0]["id"], id);
    assert_eq!(merged["cards"][0]["meaning"], "玻璃");
    assert_eq!(merged["cards"][0]["origins"][0]["title"], "阅读");
    let en = call(
        "saveCard",
        json!({"card":{"word":"colour","furigana":"unused","reading":"/ˈkʌlə/","variants":"color"}}),
    )?;
    assert_eq!(en["card"]["lang"], "en");
    assert_eq!(en["card"]["furigana"], "");
    call(
        "updateCardMeta",
        json!({"cardId":id,"note":"复习","starred":true}),
    )?;
    assert_eq!(
        call("searchCards", json!({"starredOnly":true}))?["cards"][0]["note"],
        "复习"
    );
    let rated = call(
        "rateCard",
        json!({"cardId":id,"rating":3,"durationMs":1200}),
    )?;
    assert_eq!(rated["card"]["state"], 2);
    assert_eq!(rated["todayStats"]["newLearnedCount"], 1);
    let analytics = call("getAnalytics", json!({"deckId":"inbox"}))?;
    assert_eq!(analytics["totalReviews"], 1);
    assert_eq!(array(&analytics, "heatmap").len(), 180);
    assert_eq!(array(&analytics, "forecast").len(), 14);
    let undo = call("undoReview", J::Null)?;
    assert_eq!(undo["restoredCard"]["reps"], 0);
    assert_eq!(undo["todayStats"]["canUndo"], false);
    assert_eq!(
        call("lookup", json!({"text":"COLOUR"}))?["localMatches"][0]["id"],
        en["card"]["id"]
    );
    assert!(call(
        "batchSaveCards",
        json!({"cards":[{"word":"rollback"},{"word":""}]})
    )
    .is_err());
    assert_eq!(
        call("searchCards", json!({"query":"rollback"}))?["total"],
        0
    );
    call("deleteCard", json!({"cardId":id}))?;
    assert_eq!(
        call("searchCards", json!({"starredOnly":true}))?["total"],
        0
    );
    Ok(())
}
#[test]
fn private_metadata_stays_out_of_shared_decks_and_keys_out_of_backup() -> Result<()> {
    let dir = tempdir()?;
    let app = App::open(dir.path().into())?;
    app.sync_rpc("bootstrap", &J::Null)?;
    let args = json!({"deck":{"title":"Words","lang":"en"},"cards":[{"word":"=demo","note":"personal","examples":[{"kanji":"sample","audio":"recording.wav"}]}]});
    let id = app.import_deck(&args)?["deckId"].clone();
    assert!(app
        .sync_rpc(
            "saveSettings",
            &json!({"settings":{"chatKey":"test-value"}})
        )
        .is_err());
    let shared = app
        .transaction(|db| store::shared(db, id.as_str().unwrap()))?
        .to_string();
    for field in [
        "personal",
        "recording.wav",
        "stability",
        "origins",
        "audioUrl",
    ] {
        assert!(!shared.contains(field));
    }
    let json = app.transaction(|db| store::backup(db, false))?;
    let path = dir.path().join("backup.json");
    fs::write(&path, &json)?;
    let imported = files::deck_file(&path, false, dir.path())?;
    assert!(array(&imported, "books")
        .iter()
        .any(|b| s(b, "name") == "Words"));
    let backup = String::from_utf8(json)?;
    assert!(backup.contains("personal"));
    assert!(!backup.contains("chatKey"));
    let text = String::from_utf8(app.transaction(|db| store::backup(db, true))?)?;
    assert!(text.lines().any(|l| l.starts_with("'=demo\t")));
    Ok(())
}
#[test]
fn repair_fenced_json_preserves_literals_and_rejects_truncation() -> Result<()> {
    let source="pre [comment]\n```json\n[{\"word\":\" Ｂｅｇｉｎ \",\"meaning\":\"line\nnext ] ,}\",\"examples\":[{\"kanji\":\"[x]\",},],}, {\"word\":\"Begin\"}, {\"word\":\"読む\",\"pitch\":\"bad\"},]\n```";
    let r = providers::parse_cards(source)?;
    assert_eq!(r.len(), 2);
    assert_eq!(r[0]["word"], "Begin");
    assert_eq!(r[0]["meaning"], "line\nnext ] ,}");
    assert_eq!(r[0]["examples"][0]["kanji"], "[x]");
    assert_eq!(r[1]["pitch"], "");
    assert!(providers::parse_cards("[{\"word\":\"open\"}").is_err());
    assert!(providers::parse_cards("no array").is_err());
    assert!(providers::parse_cards("[]")?.is_empty());
    Ok(())
}
#[test]
fn structured_preview_supports_quotes_bom_and_json() -> Result<()> {
    let dir = tempdir()?;
    let read = |file: &str, body: &str| -> Result<J> {
        let path = dir.path().join(file);
        fs::write(&path, body)?;
        files::deck_file(&path, false, dir.path())
    };
    let csv = read(
        "words.csv",
        "\u{feff}word,meaning\r\n\"a,b\",\"line\n\"\"quote\"\"\"\r\n",
    )?;
    assert_eq!(
        csv["rows"],
        json!([["word", "meaning"], ["a,b", "line\n\"quote\""]])
    );
    let tsv = read("words.tsv", "読む\tよむ\t阅读\nbegin\tstart\n")?;
    assert_eq!(tsv["rows"][1], json!(["begin", "start"]));
    let pack = read(
        "deck.json",
        r#"{"deck":{"title":"Mixed"},"cards":[{"word":"run","note":"private","lang":"en"}]}"#,
    )?;
    assert_eq!(pack["name"], "Mixed");
    assert!(pack["cards"][0].get("note").is_none());
    assert!(read("invalid.json", "{}").is_err());
    Ok(())
}
#[test]
fn both_anki_packages_stage_audio_until_commit() -> Result<()> {
    for kind in ["legacy", "modern"] {
        let dir = tempdir()?;
        let app = App::open(dir.path().into())?;
        let fixture =
            Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("../../Tests/Fixtures/{kind}.apkg"));
        let preview = files::deck_file(&fixture, false, app.stage.path())?;
        let c = &preview["cards"][0];
        assert_eq!(c["word"], "begin");
        assert_eq!(c["meaning"], "开始");
        let name = s(c, "audioFile").strip_prefix("cache:anki-").unwrap();
        let path = format!("/cache/anki-{name}");
        let cache = app.root.join("audio_cache");
        assert!(media(&cache, &path).is_err());
        let mut args = json!({"deck":{"title":"APKG","lang":"en"},"cards":[c,{"word":""}]});
        assert!(app.import_deck(&args).is_err());
        assert!(media(&cache, &path).is_err());
        args["cards"] = json!([c]);
        app.import_deck(&args)?;
        let (bytes, mime) = media(&cache, &path)?;
        assert!(bytes.starts_with(b"RIFF"));
        assert_eq!(mime, "audio/wav");
    }
    Ok(())
}
#[test]
fn protocol_and_drop_paths_stay_inside_their_directories() -> Result<()> {
    let root = tempdir()?;
    for path in [
        "/cache/..%2Foutside.mp3",
        "/cache/C%3Afoo.mp3",
        "/cache/%5Cpath.mp3",
        "/cache/CON.wav",
        "/cache/secrets.json",
        "/other/a.mp3",
    ] {
        assert!(media(root.path(), path).is_err(), "{path}")
    }
    assert!(files::dropped(&json!({"name":"../file.csv","bytes":"YQ=="}), root.path()).is_err());
    assert_eq!(
        store::audio_url("cache:日本 語.wav"),
        "kotoba://cache/%E6%97%A5%E6%9C%AC%20%E8%AA%9E.wav"
    );
    Ok(())
}
#[test]
fn reader_progress_and_chat_survive_reimport() -> Result<()> {
    let dir = tempdir()?;
    let app = App::open(dir.path().into())?;
    let path = dir.path().join("reader.md");
    fs::write(&path, "# 朝\n窓を開ける。\n## Evening\nRead a page.")?;
    let book = app.import_book(&path)?;
    let id = &book["id"];
    let original = app.root.join("originals").join(s(&book, "originalFile"));
    assert!(original.is_file());
    app.sync_rpc(
        "saveBookProgress",
        &json!({"bookId":id,"chapter":1,"scroll":78}),
    )?;
    let chat = format!("book:{}", id.as_str().unwrap());
    app.sync_rpc(
        "saveChat",
        &json!({"chatId":chat,"messages":[{"role":"user","content":"hello"}]}),
    )?;
    let again = app.import_book(&path)?;
    assert_eq!(again["readingChapter"], 1);
    assert_eq!(again["readingScroll"], 78.0);
    assert_eq!(again["chapters"][1]["title"], "Evening");
    app.sync_rpc("deleteBook", &json!({"bookId":id}))?;
    assert!(!original.exists());
    assert!(array(
        &app.sync_rpc("getChat", &json!({"chatId":chat}))?,
        "messages"
    )
    .is_empty());
    Ok(())
}
#[cfg(windows)]
#[test]
fn system_voices_match_onboarding_contract() -> Result<()> {
    let r = native::voices()?;
    let voices = r["voices"].as_array().context("expected a voice array")?;
    for v in voices {
        assert!(!s(v, "id").is_empty());
        assert!(matches!(s(v, "locale"), "ja-JP" | "en-US" | "en-GB"))
    }
    Ok(())
}

#[test]
fn audio_responses_support_webview2_byte_ranges() -> Result<()> {
    let dir = tempdir()?;
    fs::write(dir.path().join("sample.mp3"), b"0123456789")?;
    let read = |method, range: Option<&str>| {
        let mut req = tauri::http::Request::builder()
            .method(method)
            .uri("/cache/sample.mp3");
        if let Some(r) = range {
            req = req.header("Range", r);
        }
        audio_response(dir.path(), &req.body(vec![]).unwrap())
    };
    let full = read("GET", None);
    assert_eq!(full.status(), 200);
    assert_eq!(full.headers()["Content-Type"], "audio/mpeg");
    let range = read("GET", Some("bytes=3-6"));
    assert_eq!(range.status(), 206);
    assert_eq!(range.headers()["Content-Range"], "bytes 3-6/10");
    assert_eq!(range.body(), b"3456");
    assert_eq!(read("GET", Some("bytes=20-")).status(), 416);
    let head = read("HEAD", None);
    assert!(head.body().is_empty());
    assert_eq!(head.headers()["Content-Length"], "10");
    Ok(())
}

#[test]
fn provider_config_allows_only_public_fields_and_scopes_keys() -> Result<()> {
    let dir = tempdir()?;
    let mut providers = providers::Providers::load(dir.path())?;
    assert!(providers
        .save(&json!({"baseURL":"http://example.org/v1"}))
        .is_err());
    assert!(providers
        .save(&json!({"ttsBaseURL":"https://user:pass@example.org"}))
        .is_err());
    providers
        .save(&json!({"baseURL":"http://localhost:8080/v1/", "extra":"private test marker"}))?;
    let status = providers.status();
    assert_eq!(status["chatReady"], true);
    assert_eq!(status["config"]["baseURL"], "http://localhost:8080/v1");
    assert!(status["config"].get("extra").is_none());
    let persisted = fs::read_to_string(dir.path().join("provider-settings.json"))?;
    assert!(!persisted.contains("private test marker"));
    let secret = "isolated test value";
    let (config, key) = providers.snapshot(&json!({"chatKey":secret}), 0)?;
    assert_eq!(key, secret);
    assert!(!config.to_string().contains(secret));
    assert!(!persisted.contains(secret));
    Ok(())
}

#[cfg(windows)]
#[test]
fn windows_vision_converts_a_unicode_filename_without_an_ocr_pack() -> Result<()> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let dir = tempdir()?;
    let picture = dir.path().join("庭's sample.png");
    fs::write(&picture, include_bytes!("../icons/128x128.png"))?;
    let url = native::image(&picture, true, None)?;
    let bytes = STANDARD.decode(url.strip_prefix("data:image/jpeg;base64,").unwrap())?;
    assert!(bytes.starts_with(&[0xff, 0xd8, 0xff]));
    Ok(())
}

#[test]
fn local_anki_sync_preserves_reviews_and_edits_on_reimport() -> Result<()> {
    let dir = tempdir()?;
    let profile = dir.path().join("Sample profile");
    let media = profile.join("collection.media");
    fs::create_dir_all(&media)?;
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../Tests/Fixtures/legacy.apkg");
    let mut zip = zip::ZipArchive::new(fs::File::open(fixture)?)?;
    fs::write(
        profile.join("collection.anki2"),
        anki::read_limit(zip.by_name("collection.anki2")?, 100000)?,
    )?;
    fs::write(
        media.join("sample.wav"),
        anki::read_limit(zip.by_name("0")?, 100000)?,
    )?;
    let src = Connection::open_with_flags(
        profile.join("collection.anki2"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let did: i64 = src.query_row("SELECT did FROM cards LIMIT 1", [], |row| row.get(0))?;
    let app = App::open(dir.path().join("Library"))?;
    let sync = || {
        app.import_transaction(|db, created| {
            anki::sync_profile(
                db,
                &profile,
                &json!({"ids":[did]}),
                &app.root.join("audio_cache"),
                created,
            )
        })
    };
    assert_eq!(sync()?["imported"], 1);
    let saved = app.sync_rpc("searchCards", &json!({"query":"begin"}))?;
    let id = saved["cards"][0]["id"].clone();
    app.sync_rpc("rateCard", &json!({"cardId":id,"rating":3}))?;
    app.sync_rpc(
        "saveCard",
        &json!({"card":{"word":"begin","id":id,"meaning":"personal edit"}}),
    )?;
    assert_eq!(sync()?["updated"], 1);
    let result = app.sync_rpc("searchCards", &json!({"query":"begin"}))?;
    assert_eq!(result["total"], 1);
    assert_eq!(result["cards"][0]["reps"], 1);
    assert_eq!(result["cards"][0]["meaning"], "personal edit");
    Ok(())
}
