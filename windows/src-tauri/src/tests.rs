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
fn duplicate_intervals_keep_minutes_and_disambiguate_rounded_days() {
    let choices = [
        json!({"due_at":600}),
        json!({"due_at":600}),
        json!({"scheduled_days":365}),
        json!({"scheduled_days":366}),
    ];
    assert_eq!(
        fsrs::interval_labels(&choices, 0),
        json!({"1":"10m","2":"10m","3":"365d","4":"366d"})
    );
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
    for term in ["ガラス", "ｶﾞﾗｽ", "か\u{3099}らす"] {
        assert_eq!(
            &call("lookup", json!({"text":term}))?["localMatches"][0]["id"],
            id
        );
    }
    assert!(array(&call("lookup", json!({"text":" "}))?, "localMatches").is_empty());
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
    let chat = format!("card:{}", id.as_str().unwrap());
    call(
        "saveChat",
        json!({"chatId":chat,"messages":[{"role":"user","content":"test"}]}),
    )?;
    call("deleteCard", json!({"cardId":id}))?;
    assert!(array(&call("getChat", json!({"chatId":chat}))?, "messages").is_empty());
    assert_eq!(
        call("searchCards", json!({"starredOnly":true}))?["total"],
        0
    );
    Ok(())
}

#[test]
fn mistakes_today_practices_future_hard_reviews_without_counting_them_as_due() -> Result<()> {
    let db = store::open(Path::new(":memory:"))?;
    store::rpc(&db, "bootstrap", &J::Null)?;
    let card = store::rpc(&db, "saveCard", &json!({"card":{"word":"fixture"}}))?;
    let id = &card["card"]["id"];
    for rating in [3, 2] {
        store::rpc(&db, "rateCard", &json!({"cardId":id,"rating":rating}))?;
    }
    let queue = |deck| store::rpc(&db, "getStudyQueue", &json!({"deckId":deck,"mode":"srs"}));
    let mistakes = queue("mistakes-today")?;
    assert_eq!(array(&mistakes, "cards").len(), 1);
    assert_eq!(&mistakes["cards"][0]["id"], id);
    assert_eq!(mistakes["counts"]["due"], 0);
    assert!(array(&queue("all")?, "cards")
        .iter()
        .all(|card| &card["id"] != id));
    Ok(())
}
#[test]
fn dictation_includes_words_beyond_300() -> Result<()> {
    let db = store::open(Path::new(":memory:"))?;
    db.execute_batch("INSERT INTO decks(id,title,group_name) VALUES('d','Deck','Shelf');
        WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<305)
        INSERT INTO cards(id,word,deck_id,freq_order,suspended) SELECT 'c'||n,'word'||n,'d',n,n=300 FROM seq;")?;
    let q = store::rpc(
        &db,
        "getStudyQueue",
        &json!({"deckId":"all","mode":"dictation"}),
    )?;
    assert_eq!(array(&q, "cards").len(), 304);
    assert_eq!(q["cards"][303]["id"], "c305");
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
    assert_eq!(
        read("Untitled.json", r#"{"deck":{"title":""},"cards":[]}"#)?["name"],
        "Untitled"
    );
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
    let pasted = app.sync_rpc(
        "importText",
        &json!({"title":"reader","text":fs::read_to_string(&path)?}),
    )?;
    let book = app.import_book(&path)?;
    assert_eq!(pasted["book"]["chapters"], book["chapters"]);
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
    assert_eq!(full.headers()["Cache-Control"], "no-store");
    for origin in [
        "http://tauri.localhost",
        "https://tauri.localhost",
        "https://elsewhere.example",
    ] {
        let req = tauri::http::Request::builder()
            .uri("/cache/sample.mp3")
            .header("Origin", origin)
            .body(vec![])?;
        let res = audio_response(dir.path(), &req);
        let expected = if origin.ends_with("//tauri.localhost") {
            Some(origin)
        } else {
            None
        };
        assert_eq!(
            res.headers()
                .get("Access-Control-Allow-Origin")
                .map(|v| v.to_str().unwrap()),
            expected
        );
    }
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

#[test]
fn provider_sections_and_damaged_settings_survive_reopening() -> Result<()> {
    let root = tempdir()?;
    let file = root.path().join("provider-settings.json");
    for invalid in [
        "{",
        r#"{"config":{"rate":-1},"complete":true,"refs":[null,null]}"#,
    ] {
        fs::write(&file, invalid)?;
        let app = App::open(root.path().to_owned())?;
        let initial = app.sync_rpc("providerStatus", &J::Null)?;
        assert!(!s(&initial, "configWarning").is_empty());
        assert_eq!(initial["config"]["engine"], "system");
        let chat = app.sync_rpc(
            "providerSave",
            &json!({"section":"chat","model":"custom",
            "engine":"invalid","ttsKey":"invalid\nvalue","clearTtsKey":true}),
        )?;
        assert!(chat.get("configWarning").is_none());
        let tts = app.sync_rpc(
            "providerSave",
            &json!({"section":"tts","model":"","baseURL":"invalid",
            "chatKey":"invalid\nvalue","backend":"minimax","englishAiVoice":"English-Custom"}),
        )?;
        assert_eq!(tts["config"]["model"], "custom");
        let loaded = providers::Providers::load(root.path())?.status();
        assert_eq!(loaded["config"]["englishAiVoice"], "English-Custom");
        let mut old: J = serde_json::from_slice(&fs::read(&file)?)?;
        old["config"]
            .as_object_mut()
            .unwrap()
            .remove("englishAiVoice");
        fs::write(&file, serde_json::to_vec(&old)?)?;
        let migrated = providers::Providers::load(root.path())?.status();
        assert_eq!(migrated["config"]["model"], "custom");
        assert_eq!(migrated["config"]["englishAiVoice"], "");
        assert!(migrated.get("configWarning").is_none());
    }
    Ok(())
}

#[tokio::test]
async fn provider_preview_uses_language_voice_for_request_cache_and_inline_audio() -> Result<()> {
    fn fixture(req: &reqwest::Request) -> Result<Vec<u8>> {
        let body = || -> Result<J> {
            Ok(serde_json::from_slice(
                req.body().unwrap().as_bytes().unwrap(),
            )?)
        };
        match req.url().path() {
            "/v1/t2a_v2" => {
                let data = body()?;
                if s(&data, "model") == "auth-error" {
                    return Ok(serde_json::to_vec(
                        &json!({"base_resp":{"status_code":1004}}),
                    )?);
                }
                let audio = format!(
                    "ID3:{}",
                    data["voice_setting"]["voice_id"].as_str().unwrap()
                );
                Ok(serde_json::to_vec(
                    &json!({"data":{"audio":hex::encode(audio)}}),
                )?)
            }
            "/v1/audio/speech" => Ok(format!("ID3:{}", s(&body()?, "voice")).into_bytes()),
            "/audio_query" | "/synthesis" => {
                assert!(req
                    .url()
                    .query_pairs()
                    .any(|(k, v)| k == "speaker" && v == "3"));
                Ok(if req.url().path() == "/audio_query" {
                    b"{}".to_vec()
                } else {
                    b"RIFF1234WAVE1234".to_vec()
                })
            }
            _ => anyhow::bail!("unexpected request"),
        }
    }
    use base64::{engine::general_purpose::STANDARD, Engine};
    let verify = async {
        let root = tempdir()?;
        let app = App::open(root.path().to_owned())?;
        for (backend, ja, en) in [
            ("minimax", "Japanese_KindLady", "English_Graceful_Lady"),
            ("openai", "alloy", "alloy"),
        ] {
            let mut urls = Vec::new();
            for (lang, voice, english, expected) in [
                ("ja", "", "", ja),
                ("en", "", "", en),
                ("ja", "custom-ja", "", "custom-ja"),
                ("en", "custom-ja", "", en),
                ("en", "custom-ja", "custom-en", "custom-en"),
                ("ja", "custom-ja", "custom-en", "custom-ja"),
                ("en", ja, en, en),
            ] {
                let draft = json!({"engine":"ai","backend":backend,"ttsKey":"fixture","lang":lang,
                    "voice":voice,"englishAiVoice":english});
                let preview = app.speak(None, "providerPreview", &draft).await?;
                let data = format!("ID3:{expected}");
                assert_eq!(
                    preview["audioDataUrl"],
                    format!("data:audio/mpeg;base64,{}", STANDARD.encode(&data))
                );
                let url = s(&preview, "audioUrl");
                assert_eq!(
                    fs::read(
                        app.root
                            .join("audio_cache")
                            .join(url.rsplit('/').next().unwrap())
                    )?,
                    data.as_bytes()
                );
                urls.push(url.to_string());
            }
            assert_ne!(urls[0], urls[2]);
            assert_eq!(urls[1], urls[3]);
            assert_ne!(urls[1], urls[4]);
            assert_eq!(urls[2], urls[5]);
            assert_eq!(urls[1], urls[6]);
        }
        app.sync_rpc(
            "providerSave",
            &json!({"section":"tts", "engine":"ai","backend":"openai",
            "ttsBaseURL":"http://localhost/v1","voice":"","englishAiVoice":""}),
        )?;
        let japanese = app
            .speak(None, "tts", &json!({"text":"A","lang":"ja"}))
            .await?;
        let english = app
            .speak(None, "tts", &json!({"text":"A","lang":"en"}))
            .await?;
        assert_ne!(japanese["audioUrl"], english["audioUrl"]);
        assert!(english.get("audioDataUrl").is_none());
        let cached = app
            .speak(None, "tts", &json!({"text":"A","lang":"en"}))
            .await?;
        assert_eq!(cached["cached"], true);
        assert_eq!(cached["audioUrl"], english["audioUrl"]);
        let wav = app
            .speak(
                None,
                "providerPreview",
                &json!({"engine":"ai","backend":"voicevox",
            "ttsBaseURL":"http://localhost:50021","voice":""}),
            )
            .await?;
        assert_eq!(
            wav["audioDataUrl"],
            format!(
                "data:audio/wav;base64,{}",
                STANDARD.encode(b"RIFF1234WAVE1234")
            )
        );
        let error = app
            .speak(
                None,
                "providerPreview",
                &json!({"engine":"ai","backend":"minimax",
            "ttsModel":"auth-error","ttsKey":"fixture"}),
            )
            .await
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("1004")
                && error.contains("api.minimaxi.com")
                && error.contains("api.minimax.io")
        );
        Ok(())
    };
    providers::FIXTURE_RESPONSE.scope(fixture, verify).await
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

#[test]
fn legacy_deck_progress_matches_bookshelf_filters_and_survives_migration() -> Result<()> {
    let dir = tempdir()?;
    let path = dir.path().join("kotoba.db");
    Connection::open(&path)?.execute_batch(
        "CREATE TABLE decks(id TEXT PRIMARY KEY,title TEXT NOT NULL,group_name TEXT NOT NULL,sort_order INTEGER NOT NULL);
         INSERT INTO decks VALUES('d','Practice','Shelf',2),('empty','Empty','Shelf',1);",
    )?;
    let app = App::open(dir.path().into())?;
    let initial = app.sync_rpc("bootstrap", &J::Null)?;
    let empty = &initial["decks"][0];
    assert_eq!(empty["id"], "empty");
    for key in [
        "total",
        "newCount",
        "learningCount",
        "masteredCount",
        "dueCount",
        "starredCount",
        "mistakesCount",
        "completedToday",
    ] {
        assert_eq!(empty[key], 0, "{key}");
    }
    for key in ["archived", "pinned"] {
        assert_eq!(initial["decks"][1][key], false);
    }
    assert_eq!(initial["settings"]["dictationSyncFsrs"], "false");
    app.sync_rpc("saveDeck", &json!({"id":"d","pinned":true}))?;
    app.sync_rpc("saveDeck", &json!({"id":"d","archived":true}))?;
    assert!(app
        .sync_rpc("saveDeck", &json!({"id":"missing","pinned":true}))
        .is_err());
    app.transaction(|db| {
        db.execute_batch("INSERT INTO cards(id,word,deck_id,state,stability,due_at,suspended,starred) VALUES
            ('new','new','d',0,0,0,1,0),('learn','learn','d',1,0,0,0,1),
            ('again','again','d',3,0,0,0,0),('low','low','d',2,13.99,0,1,0),
            ('master','master','d',2,14,unixepoch('now','localtime','start of day','+1 day','utc'),0,1);
            INSERT INTO revlog(card_id,deck_id,rating,prev_state_json,new_state,scheduled_days,reviewed_at) VALUES
            ('new','d',1,'{}',0,0,0),('again','d',2,'{}',0,0,unixepoch()),('again','d',4,'{}',0,0,unixepoch()),
            ('low','d',2,'{}',0,0,0),('low','d',4,'{}',0,0,0);")?;
        Ok(())
    })?;
    app.sync_rpc(
        "saveStudySession",
        &json!({"kind":"mock","deckId":"d",
        "items":[{"cardId":"again"},{"cardId":"low"},{"cardId":"low"}]}),
    )?;
    app.sync_rpc(
        "saveStudySession",
        &json!({"kind":"study","deckId":"d","items":[{"cardId":"new"}]}),
    )?;
    drop(app);
    let app = App::open(dir.path().into())?;
    let result = app.sync_rpc("bootstrap", &J::Null)?;
    assert_eq!(
        result["decks"][0],
        json!({"id":"d","title":"Practice","groupName":"Shelf","lang":"ja",
        "sortOrder":2,"archived":true,"pinned":true,"total":5,"newCount":1,"learningCount":3,
        "masteredCount":1,"dueCount":2,"starredCount":2,"mistakesCount":2,"completedToday":2})
    );
    assert_eq!(
        app.sync_rpc("searchCards", &json!({"deckId":"all","cardIds":["learn"]}))?["total"],
        0
    );
    for (filter, count) in [
        ("learning", 3),
        ("mastered", 1),
        ("mistakes", 2),
        ("due", 2),
    ] {
        let view = app.sync_rpc("searchCards", &json!({"deckId":"d","stateFilter":filter}))?;
        assert_eq!(view["total"], count, "{filter}");
    }
    let retry = app.sync_rpc(
        "searchCards",
        &json!({"deckId":"d","cardIds":["master","other"]}),
    )?;
    assert_eq!(retry["total"], 1);
    assert_eq!(retry["cards"][0]["id"], "master");
    assert_eq!(
        app.sync_rpc("searchCards", &json!({"cardIds":[]}))?["total"],
        0
    );
    assert_eq!(
        app.sync_rpc("getAnalytics", &json!({"deckId":"d"}))?["stateBreakdown"]["mastered"],
        1
    );
    app.sync_rpc(
        "saveDeck",
        &json!({"id":"d","archived":false,"pinned":false}),
    )?;
    let saved = app.sync_rpc(
        "saveDeck",
        &json!({"title":"New","lang":"en","archived":true,"pinned":true}),
    )?;
    let result = app.sync_rpc("bootstrap", &J::Null)?;
    assert_eq!(result["decks"][0]["id"], saved["deckId"]);
    assert_eq!(result["decks"][0]["archived"], true);
    assert_eq!(result["decks"][0]["pinned"], true);
    assert_eq!(result["decks"][2]["archived"], false);
    Ok(())
}

#[test]
fn session_archives_snapshot_page_and_commit_the_final_rating_once() -> Result<()> {
    let dir = tempdir()?;
    let app = App::open(dir.path().into())?;
    let deck = app.sync_rpc(
        "importDeck",
        &json!({"deck":{"title":"Practice","lang":"en"},
        "cards":[{"word":"first"}]}),
    )?["deckId"]
        .clone();
    let card = app.sync_rpc("searchCards", &json!({"deckId":deck}))?["cards"][0]["id"].clone();
    let items = json!([{"cardId":card,"word":"first","status":"perfect"},{"word":"two","status":"miss","typed":"too"},{"word":"three","status":"perfect"}]);
    let mut payload = json!({"id":"finished","deckId":deck,"deckTitle":"old","kind":"study","items":items,
        "finalRating":{"cardId":card,"rating":3},"durationMs":750});
    let saved = app.sync_rpc("saveStudySession", &payload)?;
    let stamp = saved["session"]["createdAt"].as_i64().unwrap();
    assert!(stamp.abs_diff(now()) < 5);
    assert_eq!(saved["sessionId"], "finished");
    assert_eq!(saved["card"]["reps"], 1);
    assert_eq!(
        saved["session"],
        json!({"id":"finished","deckId":deck,"deckTitle":"Practice","deckLang":"en",
        "kind":"study","items":items,"totalCount":3,"correctCount":2,"score":67,"durationMs":750,"createdAt":stamp})
    );
    payload["score"] = json!(10);
    let retry = app.sync_rpc("saveStudySession", &payload)?;
    assert_eq!(
        retry,
        json!({"sessionId":"finished","session":saved["session"]})
    );
    payload["id"] = json!("invalid");
    payload["finalRating"]["rating"] = json!(0);
    assert!(app.sync_rpc("saveStudySession", &payload).is_err());
    payload["finalRating"]["rating"] = json!(4);
    payload["drillType"] = json!("invalid");
    assert!(app.sync_rpc("saveStudySession", &payload).is_err());
    assert_eq!(
        app.sync_rpc("searchCards", &json!({"cardIds":[card]}))?["cards"][0]["reps"],
        1
    );
    for bad in [
        json!({"kind":"other","deckId":"all","items":[{}]}),
        json!({"kind":"study","deckId":"all","items":[1]}),
        json!({"kind":"mock","deckId":"all","items":[]}),
        json!({"kind":"study","deckId":"all","items":[{}],"score":101}),
    ] {
        assert!(app.sync_rpc("saveStudySession", &bad).is_err());
    }
    let second = app.sync_rpc(
        "saveStudySession",
        &json!({"kind":"dictation","deckId":"all","deckTitle":"Everything",
        "deckLang":"ja","durationMs":-1,"items":[{"status":"kana_only"}],"score":60}),
    )?;
    assert!(uuid::Uuid::parse_str(s(&second, "sessionId")).is_ok());
    assert_eq!(second["session"]["durationMs"], 0);
    assert_eq!(second["session"]["score"], 60);
    assert_eq!(second["session"]["deckTitle"], "Everything");
    app.sync_rpc("deleteDeck", &json!({"id":deck}))?;
    drop(app);
    let app = App::open(dir.path().into())?;
    assert_eq!(
        app.sync_rpc("listStudySessions", &json!({"deckId":deck}))?,
        json!({"sessions":[saved["session"]]})
    );
    for (offset, session) in [(0, &second["session"]), (1, &saved["session"])] {
        assert_eq!(
            app.sync_rpc("listStudySessions", &json!({"limit":1,"offset":offset}))?,
            json!({"sessions":[session]})
        );
    }
    for _ in 0..2 {
        assert_eq!(
            app.sync_rpc("deleteStudySession", &json!({"id":"finished"}))?,
            json!({"ok":true})
        );
    }
    assert_eq!(
        app.sync_rpc("listStudySessions", &J::Null)?,
        json!({"sessions":[second["session"]]})
    );
    Ok(())
}

#[test]
fn dictation_progress_round_trips_by_deck_and_drill_with_atomic_ratings() -> Result<()> {
    let dir = tempdir()?;
    let app = App::open(dir.path().into())?;
    app.sync_rpc("bootstrap", &J::Null)?;
    let card = app.sync_rpc("searchCards", &json!({"deckId":"starter-en","limit":1}))?["cards"][0]
        ["id"]
        .clone();
    let key = json!({"deckId":"starter-en","drillType":"word"});
    let other = json!({"deckId":"starter-en","drillType":"mock"});
    let other_deck = json!({"deckId":"inbox","drillType":"word"});
    assert_eq!(
        app.sync_rpc("getDictationProgress", &key)?,
        json!({"progress":null})
    );
    let payload = json!({"deckId":"starter-en","drillType":"word","roundId":"original","order":[card],
        "currentIndex":0,"draft":"ephe","checked":null,"completedCardIds":[card],"forms":{"a":3},
        "entries":[{"cardId":card,"status":"perfect","typed":"ephemeral"}],"updatedAt":1,
        "rating":{"cardId":card,"rating":3,"mode":"dictation"}});
    let rated = app.sync_rpc("saveDictationProgress", &payload)?;
    assert_eq!(rated["card"]["reps"], 1);
    assert_eq!(
        app.sync_rpc("saveDictationProgress", &payload)?,
        json!({"ok":true})
    );
    let original = app.sync_rpc("getDictationProgress", &key)?["progress"].clone();
    let mut expected = payload.clone();
    expected.as_object_mut().unwrap().remove("rating");
    expected["updatedAt"] = original["updatedAt"].clone();
    assert!(int(&original, "updatedAt") >= now() * 1000 - 1000);
    assert_eq!(original, expected);
    app.sync_rpc("saveDictationProgress", &other)?;
    app.sync_rpc("saveDictationProgress", &other_deck)?;
    assert!(
        int(
            &app.sync_rpc("getDictationProgress", &other)?["progress"],
            "updatedAt"
        ) > int(&original, "updatedAt")
    );
    let mut invalid = payload.clone();
    invalid["roundId"] = json!("bad");
    invalid["rating"]["cardId"] = json!("missing");
    assert!(app.sync_rpc("saveDictationProgress", &invalid).is_err());
    assert_eq!(
        app.sync_rpc("getDictationProgress", &key)?["progress"],
        original
    );
    for method in [
        "saveDictationProgress",
        "getDictationProgress",
        "resetDictationProgress",
    ] {
        for bad_key in [
            json!({"deckId":"","drillType":"word"}),
            json!({"deckId":"inbox","drillType":"typo"}),
        ] {
            assert!(app.sync_rpc(method, &bad_key).is_err());
        }
    }
    app.sync_rpc(
        "saveSettings",
        &json!({"settings":{"dictationSyncFsrs":true}}),
    )?;
    drop(app);
    let app = App::open(dir.path().into())?;
    assert_eq!(
        app.sync_rpc("bootstrap", &J::Null)?["settings"]["dictationSyncFsrs"],
        "true"
    );
    assert_eq!(
        app.sync_rpc("getDictationProgress", &key)?,
        json!({"progress":original})
    );
    let mut next = key.clone();
    next["roundId"] = json!("retry");
    next["restore"] = original.clone();
    app.sync_rpc("saveDictationProgress", &next)?;
    let mut archive = json!({"id":"retry","deckId":"starter-en","drillType":"word","kind":"dictation","items":payload["entries"]});
    app.sync_rpc("saveStudySession", &archive)?;
    assert_eq!(
        app.sync_rpc("getDictationProgress", &key)?["progress"],
        original
    );
    app.sync_rpc("saveStudySession", &archive)?;
    assert_eq!(
        app.sync_rpc("getDictationProgress", &key)?["progress"],
        original
    );
    let backup: J = serde_json::from_slice(&app.transaction(|db| store::backup(db, false))?)?;
    assert_eq!(array(&backup, "study_sessions").len(), 1);
    assert_eq!(array(&backup, "dictation_progress").len(), 3);
    assert_eq!(array(&backup, "revlog").len(), 1);
    archive["id"] = json!("original");
    app.sync_rpc("saveStudySession", &archive)?;
    assert_eq!(
        app.sync_rpc("getDictationProgress", &key)?,
        json!({"progress":null})
    );
    assert_eq!(
        app.sync_rpc("resetDictationProgress", &other_deck)?,
        json!({"ok":true})
    );
    assert_eq!(
        app.sync_rpc("getDictationProgress", &other_deck)?,
        json!({"progress":null})
    );
    assert!(app.sync_rpc("getDictationProgress", &other)?["progress"].is_object());
    app.sync_rpc("deleteDeck", &json!({"id":"starter-en"}))?;
    assert_eq!(
        app.sync_rpc("getDictationProgress", &other)?,
        json!({"progress":null})
    );
    Ok(())
}

#[test]
fn full_restore_round_trips_wal_data_and_rejects_partial_backups() -> Result<()> {
    let dir = tempdir()?;
    let mut db = store::open(&dir.path().join("kotoba.db"))?;
    store::rpc(&db, "bootstrap", &J::Null)?;
    store::rpc(
        &db,
        "saveChat",
        &json!({"chatId":"global","messages":[{"role":"user","content":"恢复"}]}),
    )?;
    let original: J = serde_json::from_slice(&store::backup(&db, false)?)?;
    db.execute("UPDATE chats SET messages_json='[]'", [])?;
    let mut incomplete = original.clone();
    incomplete.as_object_mut().unwrap().remove("books");
    assert!(store::restore_backup(&mut db, dir.path(), &incomplete).is_err());
    assert_eq!(store::rpc(&db, "getChat", &J::Null)?["messages"], json!([]));
    let result = store::restore_backup(&mut db, dir.path(), &original)?;
    assert_eq!(result["counts"]["cards"], array(&original, "cards").len());
    assert_eq!(
        serde_json::from_slice::<J>(&store::backup(&db, false)?)?,
        original
    );
    let copy = fs::read_dir(dir.path())?
        .filter_map(|p| p.ok())
        .map(|entry| entry.path())
        .find(|p| p.extension().is_some_and(|ext| ext == "bak"))
        .context("missing backup")?;
    assert_eq!(
        store::rpc(
            &Connection::open_with_flags(copy, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?,
            "getChat",
            &J::Null
        )?["messages"],
        json!([])
    );
    Ok(())
}

#[test]
fn scoped_study_undo_keeps_later_dictation_and_filters_suspended_resume() -> Result<()> {
    let dir = tempdir()?;
    let app = App::open(dir.path().into())?;
    app.sync_rpc("bootstrap", &J::Null)?;
    let card = &app.sync_rpc("searchCards", &json!({"deckId":"starter-en"}))?["cards"][0]["id"];
    let other = &app.sync_rpc("searchCards", &json!({"deckId":"starter-ja"}))?["cards"][0]["id"];
    app.sync_rpc("rateCard", &json!({"cardId":card,"rating":1,"roundId":"r"}))?;
    app.sync_rpc("saveStudySession",&json!({"id":"r","deckId":"starter-en","kind":"study","items":[{"cardId":card,"status":"miss"}]}))?;
    app.sync_rpc("rateCard", &json!({"cardId":other,"rating":3}))?;
    app.sync_rpc(
        "rateCard",
        &json!({"cardId":card,"rating":4,"mode":"dictation"}),
    )?;
    let result = app.sync_rpc(
        "undoReview",
        &json!({"deckId":"starter-en","mode":"study","reopenSessionId":"r"}),
    )?;
    assert_eq!(result["restoredCard"]["id"], *card);
    assert_eq!(result["restoredCard"]["reps"], 1);
    assert_eq!(result["restoredCard"]["scheduledDays"].as_f64(), Some(16.0));
    assert_eq!(result["reopenedItems"], json!([]));
    assert!(app
        .sync_rpc("undoReview", &json!({"deckId":"starter-en","mode":"study"}))
        .is_err());
    app.sync_rpc("updateCardMeta", &json!({"cardId":card,"suspended":true}))?;
    let visible = app.sync_rpc(
        "searchCards",
        &json!({"cardIds":[card,other],"excludeSuspended":true}),
    )?;
    assert_eq!(visible["total"], 1);
    assert_eq!(visible["cards"][0]["id"], *other);
    Ok(())
}

#[tokio::test]
async fn completion_strips_think_tags_for_chat_and_extraction() -> Result<()> {
    assert_eq!(providers::strip_think("普通回复"), "普通回复");
    assert_eq!(
        providers::strip_think("<think>内部推理\n多行</think>\n正式回复"),
        "正式回复"
    );
    assert_eq!(providers::strip_think("<THINK>only thoughts</THINK>  "), "");
    assert_eq!(
        providers::strip_think("<think>unclosed reasoning truncated"),
        ""
    );
    assert_eq!(
        providers::strip_think("讲解里提到的 <think>示例</think> 保留"),
        "讲解里提到的 <think>示例</think> 保留"
    );

    fn fixture(req: &reqwest::Request) -> Result<Vec<u8>> {
        let body: J = serde_json::from_slice(req.body().unwrap().as_bytes().unwrap())?;
        let prompt = body["messages"][1]["content"].as_str().unwrap_or("");
        let (content, reason) = if prompt.contains("EMPTY") {
            ("<think>only reasoning</think>", "length")
        } else if prompt.contains("桜") {
            (
                "<think>分析词条\n格式检查</think>\n[{\"word\":\"桜\",\"reading\":\"さくら\",\"meaning\":\"樱花\"}]",
                "stop",
            )
        } else {
            ("<THINK>推理中</THINK>\n这是干净的中文解释。", "stop")
        };
        Ok(serde_json::to_vec(&json!({
            "choices": [{"message": {"content": content}, "finish_reason": reason}]
        }))?)
    }

    let client = providers::client()?;
    let config = json!({"baseURL": "https://api.minimaxi.com/v1", "model": "MiniMax-M3.1-Flash", "persona": "老师"});
    providers::FIXTURE_RESPONSE
        .scope(fixture, async {
            let reply = providers::chat(
                &client,
                &config,
                "fixture-key",
                &json!({"task": "chat", "question": "解释一下"}),
            )
            .await?;
            assert_eq!(reply, "这是干净的中文解释。");

            let cards = providers::extract(
                &client,
                &config,
                "fixture-key",
                &json!({"text": "桜", "lang": "ja"}),
            )
            .await?;
            assert_eq!(cards.len(), 1);
            assert_eq!(cards[0]["word"], "桜");

            let truncated = providers::chat(
                &client,
                &config,
                "fixture-key",
                &json!({"task": "chat", "question": "EMPTY"}),
            )
            .await
            .unwrap_err();
            assert!(truncated.to_string().contains("思考耗时过长"));
            Ok(())
        })
        .await
}

#[test]
fn external_url_allows_only_safe_https_links() {
    assert_eq!(
        external_url(" https://platform.minimaxi.com/user-center/basic-information/interface-key ")
            .unwrap(),
        "https://platform.minimaxi.com/user-center/basic-information/interface-key"
    );
    for bad in [
        "",
        "http://platform.minimaxi.com/",
        "file:///C:/Windows/win.ini",
        "javascript:alert(1)",
        "https://user:pass@example.com/",
        "https://example.com/a\\b",
        "https://example.com/a b",
    ] {
        assert!(external_url(bad).is_err(), "{bad}");
    }
}
