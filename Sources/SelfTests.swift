import Foundation

private func check(_ condition: Bool, _ message: String) throws {
    if !condition { throw fail(message) }
}
private func expectFailure(_ name: String, _ body: () throws -> Void) throws {
    do { try body() } catch { return }
    throw fail("Expected rejection: " + name)
}
private func testScheduler() throws {
    let now: Int64 = 1_700_000_000
    // Published FSRS-5 equations at S=t=10, D=5, retrievability=0.90.
    let reference = FSRS.outcomes(
        ["state": 2, "stability": 10.0, "difficulty": 5.0, "last_review_at": now - 864000], now: now)
    let expected = [2.107696257677866, 15.31391211425268, 32.95426399245219, 78.62865848463356]
    for (outcome, target) in zip(reference, expected) {
        try check(abs(outcome.double("stability") - target) < 1e-8, "FSRS-5 stability vector")
    }
    let capped = FSRS.outcomes(
        ["state": 2, "stability": 0.4, "difficulty": 5.0, "last_review_at": now - 864000], now: now)
    try check(abs(capped[0].double("stability") - 0.28413707839208396) < 1e-8, "Delayed lapse ceiling")
    let tenMinutes: Row = ["scheduled_days": 0, "due_at": now + 600]
    let shortLabels = FSRS.intervalLabels([tenMinutes, tenMinutes], now: now)
    try check(shortLabels == ["1": "10m", "2": "10m"], "Duplicate sub-day previews retain minutes")
    let new = FSRS.outcomes([:], now: now)
    try check(new.map { $0.int("state") } == [1, 1, 2, 2], "New state transitions")
    try check(new.map { $0.int("due_at") - Int(now) } == [60, 360, 3 * 86400, 16 * 86400], "New intervals")
    let learning = FSRS.outcomes(new[0], now: now + 60)
    try check(
        learning.map { $0.int("state") } == [1, 1, 2, 2] && learning[2].int("scheduled_days") == 1,
        "Learning graduation")
    let review = FSRS.outcomes(new[2], now: now + 86400 * 3)
    try check(
        review[0].int("state") == 3 && review[0].int("lapses") == 1
            && review[0].int("due_at") == Int(now) + 3 * 86400 + 120, "Review lapse")
    try check(
        review[2].int("state") == 2 && review[2].double("stability") > new[2].double("stability"), "Successful recall")
    try check(
        review[1].int("scheduled_days") < review[2].int("scheduled_days")
            && review[2].int("scheduled_days") < review[3].int("scheduled_days"), "Monotonic intervals")
    let relearn = FSRS.outcomes(review[0], now: now + 3 * 86400 + 120)
    try check(relearn.map { $0.int("state") } == [3, 3, 2, 2], "Relearning transitions")
    let labels = FSRS.previewIntervals(["state": 2, "stability": 88, "difficulty": 6, "last_review_at": now], now: now)
    try check(Set(labels.values).count == 4, "Ambiguous preview labels")
}
private func testStore(_ store: Database) throws {
    let bootstrap = try store.bootstrap(seedExamples: false)
    try check((bootstrap["decks"] as? [Row])?.count == 1 && (try store.listBooks()).count == 2, "Starter content")
    try store.insertDeck("qa-ja", title:"日语", group:"练习",lang:"ja",order:0)
    let saved = try store.saveCard(["word": "ガラス", "reading": "がらす", "deckId": "qa-ja", "meaning": "玻璃"])
    let id = (saved["card"] as! Row).str("id")
    _ = try store.batchSaveCards(
        [["word": "ｶﾞﾗｽ", "reading": "がらす", "pitch": "⓪"], ["word": "雨", "reading": "あめ"]], origin: ["bookId": "rain"])
    try check(try store.sql.count("SELECT count(*) FROM cards") == 2, "NFKC deduplication")
    try expectFailure("invalid batch") { _ = try store.batchSaveCards([["word": "途中"], ["word": " "]], origin: nil) }
    try check(try store.sql.count("SELECT count(*) FROM cards") == 2, "Atomic batch rollback")
    let queue = try store.getStudyQueue(deckId: "qa-ja", mode: "srs", extraNew: 0)
    try check((queue["cards"] as? [Row])?.first?.str("id") == id, "Virtual deck queue")
    let before = try jsonString(store.rawCard(id))
    _ = try store.rateCard(["cardId": id, "rating": 1, "durationMs": 2345])
    try check(try store.rawCard(id).int("state") == 1, "Persisted learning state")
    let mistakes = try store.getStudyQueue(deckId: "mistakes-today", mode: "cram", extraNew: 0)
    try check((mistakes["cards"] as? [Row])?.count == 1, "Mistakes scope")
    let history = mistakes["completed"] as? [Row]
    try check(history?.count == 1 && history?.first?.str("cardId") == id && history?.first?.int("rating") == 1,
              "Completed queue row with its original rating")
    try check(try store.getTodayStats().int("mistakesCount") == 1, "Mistakes sidebar count")
    let analytics = try store.getAnalytics("qa-ja")
    try check(
        analytics.int("totalReviews") == 1 && analytics.int("avgDurationMs") == 2345
            && analytics.double("retentionRate") == 0, "Review analytics")
    try check(
        (analytics["heatmap"] as? [Row])?.count == 180 && (analytics["forecast"] as? [Row])?.count == 14, "Date series")
    _ = try store.undoReview()
    try check(try jsonString(store.rawCard(id)) == before, "Exact undo round trip")
    try check(try store.sql.count("SELECT count(*) FROM revlog") == 0, "Undo log deletion")
    let undone = try store.getStudyQueue(deckId: "qa-ja", mode: "srs", extraNew: 0)
    try check((undone["completed"] as? [Row])?.isEmpty == true, "Undo removes completed queue entry")
    try check(try store.searchCards(["query": "玻璃"]).int("total") == 1, "Definition search")
    _ = try store.rateCard(["cardId": id, "rating": 3])
    _ = try store.saveSettings(["dailyNewLimit": 0, "dailyReviewLimit": 150, "readerFontSize": 22, "readerSerif": false, "dictationAlwaysMeaning": true])
    let savedPrefs = try store.settingsValues()
    try check(savedPrefs["dailyReviewLimit"] == "150" && savedPrefs["readerFontSize"] == "22"
              && savedPrefs["readerSerif"] == "false" && savedPrefs["dictationAlwaysMeaning"] == "true", "Extended settings round trip")
    try expectFailure("invalid reader font size") { _ = try store.saveSettings(["readerFontSize": 99]) }
    let limited = try store.getStudyQueue(deckId: "all", mode: "srs", extraNew: 0)
    try check((limited["cards"] as? [Row])?.isEmpty == true, "Daily new limit")
    let cram = try store.getStudyQueue(deckId: "all", mode: "cram", extraNew: 0)
    try check((cram["cards"] as? [Row])?.count == 2, "Cram bypasses due date and daily limit")
    _ = try store.updateCardMeta(["cardId": id, "starred": true, "note": "自分のメモ"])
    try check(try store.searchCards(["deckId": "starred"]).int("total") == 1, "Starred scope")
    try check(try store.getTodayStats().int("starredCount") == 1, "Starred sidebar count")
    let book = try store.saveBook(["title": "test", "chapters": [Importers.chapter("a", "日本語")]])
    _ = try store.saveBookProgress(["bookId": book.str("id"), "chapter": 0, "scroll": 0.42])
    try check(try store.getBook(book.str("id")).double("readingScroll") == 0.42, "Book progress")
    _ = try store.saveChat("book:" + book.str("id"), messages: [["role": "user", "content": "日本語"]])
    try check(try store.getChat("book:" + book.str("id")).count == 1, "Chat round trip")
    _ = try store.deleteBook(book.str("id"))
    try check(try store.lookupLocal(term: "雨だった", lemmas: ["雨"]).count == 1, "Lemma lookup")
    try check(try store.lookupLocal(term: "ｶﾞﾗｽ", lemmas: []).first?.str("id") == id, "NFKC local lookup")
    _ = try store.rateCard(["cardId": id, "rating": 2])
    let hard = try store.rawCard(id)
    try check(hard.int("state") == 2 && hard.int("due_at") >= store.tomorrow, "Hard review scheduled after today")
    let mistakesSRS = try store.getStudyQueue(deckId: "mistakes-today", mode: "srs", extraNew: 0)
    try check((mistakesSRS["cards"] as? [Row])?.map { $0.str("id") } == [id], "Hard review appears once in today's mistakes")

    let file = store.directory.appendingPathComponent("Vocabulary.json")
    try jsonData(["deck": ["title": "  "], "cards": []]).write(to: file)
    try check(try DeckFiles.read(file, vision: false, staging: store.directory).str("name") == "Vocabulary",
              "Blank deck title falls back to filename")
    let reopen = try Database(directory: store.directory)
    try check(try reopen.rawCard(id).str("note") == "自分のメモ", "Durable metadata")
}
private func testImporters() throws {
    let fixtures = Bundle.main.resourceURL!.appendingPathComponent("Fixtures")
    func read(_ filename: String) throws -> [Row] {
        try Importers.read(fixtures.appendingPathComponent(filename))["chapters"] as? [Row] ?? []
    }
    let epub = try read("test.epub")
    try check(
        epub.count == 2 && (epub[0]["paragraphs"] as? [String]) == ["傘[かさ]を閉じた。"],
        "EPUB ruby, spine or script filtering")
    try check(try read("test.docx").first?["paragraphs"] as? [String] == ["日语学习资料。"], "DOCX text")
    try check(try read("test.md").count == 2, "Markdown headings")
    for name in ["unsafe.epub", "encrypted.epub"] { try expectFailure(name) { _ = try read(name) } }
    try check(
        AnkiImporter.stripHtml(#"<span>近\[ちか\]</span><b>づく</b>"#, bold: true) == "近[ちか]<b>づく</b>",
        "Anki ruby/highlight sanitization")
    try check(AnkiImporter.furiganaToPlainKana("近[ちか]づく") == "ちかづく", "Plain reading")
}
@MainActor func runSelfTests() async throws {
    let build = FileManager.default.temporaryDirectory
    let root = build.appendingPathComponent("self-test-tmp").appendingPathComponent(UUID().uuidString)
    try testScheduler()
    try testStore(Database(directory: root))
    try await testLargeLibrary(root.appendingPathComponent("large-library"))
    try testRestoreAndUndo(root.appendingPathComponent("restore-undo"))
    try await testBackupFileRPC(root.appendingPathComponent("backup-file"))
    try testImporters()
    try testWAL(root.appendingPathComponent("wal"))
    try await testAudio(root.appendingPathComponent("audio"))
    try await runProviderSelfTests(in: root.appendingPathComponent("providers"))
    try testArchives(root.appendingPathComponent("archives"))
    try testBilingual(root.appendingPathComponent("v2"))
    try FileManager.default.removeItem(at: root)
    // Other concurrent test runs may still own siblings.
    let parent = root.deletingLastPathComponent()
    _ = rmdir(parent.path)
}

@MainActor private func testLargeLibrary(_ root: URL) async throws {
    let db = try Database(directory: root)
    try db.sql.script("""
        INSERT INTO decks(id,title,group_name,archived) VALUES('live','Live','Tests',0),('hidden','Hidden','Tests',1);
        WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<305)
        INSERT INTO cards(id,word,deck_id,freq_order) SELECT 'c'||n,'word'||n,'live',n FROM seq;
        INSERT INTO cards(id,word,deck_id,starred) VALUES('old','Old','hidden',1);
        UPDATE cards SET state=2,suspended=(id='c2') WHERE id IN ('c1','c2');
        """)
    let decks = try db.getDecksSummary()
    try check(decks.first(where: { $0.str("id") == "live" })?.int("dueCount") == 1, "Due summary skips suspended cards")
    try check(try db.searchCards(["deckId":"all","stateFilter":"due"]).int("total") == 1, "Due search agrees with summary")
    try check(try db.searchCards(["deckId":"all"]).int("total") == 305, "All omits archived decks")
    try check(try db.searchCards(["deckId":"starred"]).int("total") == 1, "Cross-deck stars retain their scope")
    let page = try db.searchCards(["deckId":"live","limit":120,"offset":240])
    try check((page["cards"] as? [Row])?.first?.str("id") == "c241", "Third page uses stable offset")
    let queue = try db.getStudyQueue(deckId:"all", mode:"dictation", extraNew:0)["cards"] as? [Row] ?? []
    try check(queue.count == 304 && queue.last?.str("id") == "c305", "Large dictation skips suspended and archived cards")
    _ = try db.saveChat("card:c1", messages:[["role":"user","content":"one"]])
    _ = try db.saveChat("card:c10", messages:[["role":"user","content":"ten"]])
    _ = try db.deleteCard("c1")
    try check(try db.getChat("card:c1").isEmpty && db.getChat("card:c10").count == 1, "Delete only this card's chat")

    let text = "序言\r\n# 第一章\n一句。\n## 空章\n## 第二章\n二句。"
    let library = try LibraryRPC(store:db, staging:root, testing:true, seedExamples:false)
    let pasted = try await library.dispatch("importText", ["title":"课文","text":text])["book"] as? Row
    let chapters = pasted?["chapters"] as? [Row] ?? []
    try check(chapters.map { $0.str("title") } == ["课文","第一章","第二章"], "Pasted Markdown headings and preamble")
    for ext in ["md", "txt"] {
        let url = root.appendingPathComponent("课文." + ext)
        try text.write(to:url, atomically:true, encoding:.utf8)
        try check(try jsonString(Importers.read(url)["chapters"]!) == jsonString(chapters), "File and pasted chapters match")
    }
}

private func testWAL(_ root: URL) throws {
    let store = try Database(directory: root.appendingPathComponent("kotoba"))
    try store.bootstrap(seedExamples: false)
    let source = root.appendingPathComponent("anki")
    try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
    let writer = try SQL(path: source.appendingPathComponent("collection.anki2").path)
    try writer.script(
        """
        PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
        CREATE TABLE decks(id INTEGER PRIMARY KEY,name TEXT);
        CREATE TABLE cards(nid INTEGER,did INTEGER);
        CREATE TABLE notes(id INTEGER PRIMARY KEY,mid INTEGER,flds TEXT);
        CREATE TABLE fields(ntid INTEGER,ord INTEGER,name TEXT);
        INSERT INTO decks VALUES(7,'语法体验词书');
        INSERT INTO fields VALUES(4,0,'GrammarPattern'),(4,1,'ExplanationChinese');
        INSERT INTO cards VALUES(1,7);
        """)
    try writer.execute("INSERT INTO notes VALUES(1,4,?)", ["～際に\u{1f}在……时"])
    let importedID = "anki-" + digest(source.lastPathComponent) + "-7-anki-1"
    let wal = source.appendingPathComponent("collection.anki2-wal")
    let before = try Data(contentsOf: wal)
    try check(!before.isEmpty, "Fixture contains WAL frames")
    _ = try AnkiImporter.sync(store, source: source, selected:[7])
    try check(try store.rawCard(importedID).str("note") == "在……时", "Uncheckpointed Anki note")
    try check(try Data(contentsOf: wal) == before, "Source WAL changed")
    try writer.execute("UPDATE notes SET flds=?", ["～際に\u{1f}书面语"])
    _ = try AnkiImporter.sync(store, source: source, selected:[7])
    try check(try store.rawCard(importedID).str("note") == "书面语", "Source grammar revision")
    _ = try store.updateCardMeta(["cardId": importedID, "note": ""])
    try writer.execute("UPDATE notes SET flds=?", ["～際に\u{1f}正式场合"])
    _ = try AnkiImporter.sync(store, source: source, selected:[7])
    try check(try store.rawCard(importedID).str("note").isEmpty, "Cleared user note overwritten")
    try writer.script("INSERT INTO fields VALUES(5,0,'Word'),(5,1,'Meaning'); INSERT INTO cards VALUES(2,7)")
    try writer.execute("INSERT INTO notes VALUES(2,5,?)", ["glass\u{1f}玻璃"])
    let vocab = "anki-" + digest(source.lastPathComponent) + "-7-anki-2"
    _ = try AnkiImporter.sync(store, source:source, selected:[7])
    try check(try store.sql.count("SELECT count(*) FROM anki_source_notes WHERE card_id=?", [vocab]) == 1, "Vocabulary note baseline")
    _ = try store.updateCardMeta(["cardId":vocab, "note":"我的联想"])
    for legacy in [false,true] {
        if legacy { try store.sql.execute("DELETE FROM anki_source_notes WHERE card_id=?", [vocab]) }
        try writer.execute("UPDATE notes SET flds=? WHERE id=2", ["glass\u{1f}玻璃杯"])
        _ = try AnkiImporter.sync(store, source:source, selected:[7])
        let card = try store.rawCard(vocab)
        try check(card.str("note") == "我的联想" && card.str("meaning") == "玻璃杯", "Vocabulary sync preserves personal mnemonic")
    }
    let remaining = try FileManager.default.contentsOfDirectory(atPath: store.directory.path)
    try check(!remaining.contains(where: { $0.hasPrefix("tmp-anki-") }), "Anki snapshot leaked")
}
@MainActor private func testAudio(_ root: URL) async throws {
    let provider = Providers(resources: Bundle.main.resourceURL!, loadProfile: false)
    let text = "日本語"
    let file = digest(text) + ".mp3"
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let destination = root.appendingPathComponent(file)
    try Data([0x49, 0x44, 0x33]).write(to: destination)
    let response = try await provider.speech(text, cacheDir: root)
    let url = response.str("audioUrl")
    try check(response.flag("cached") && url == "kotoba://cache/" + file, "Offline audio cache hit")
    let media = root.appendingPathComponent("media")
    try FileManager.default.createDirectory(at: media, withIntermediateDirectories: true)
    let name = "ガラス #1%.mp3"
    try Data([0x49, 0x44, 0x33]).write(to: media.appendingPathComponent(name.decomposedStringWithCanonicalMapping))
    let assets = Assets(Bundle.main.resourceURL!, cache: root, media: media)
    let cached = try assets.resource(URL(string: url)!)
    for (ext, mime) in [("aac","audio/aac"), ("flac","audio/flac"), ("opus","audio/ogg"),
                        ("webm","audio/webm"), ("mp3","audio/mpeg")] {
        try check(try assets.resource(URL(string: "kotoba://cache/test." + ext)!).1 == mime, "MIME for " + ext)
    }
    try check(cached.0.standardizedFileURL == destination.standardizedFileURL, "Cache route")
    let encoded = try assets.resource(URL(string: Database.audioURL(name))!)
    try check(FileManager.default.fileExists(atPath: encoded.0.path), "Unicode media URL round trip")
    try expectFailure("media path escaping") {
        _ = try assets.resource(URL(string: "kotoba://media/%2e%2e%2fprivate")!)
    }
}

private func testBilingual(_ root: URL) throws {
    let db = try Database(directory:root)
    let boot = try db.bootstrap(seedExamples:true)
    try check((boot["decks"] as? [Row])?.count == 3, "Starter deck registry")
    try check(try db.sql.count("SELECT count(*) FROM cards WHERE lang='en' AND furigana=''") == 12, "English samples")
    try check(try db.sql.count("SELECT count(*) FROM cards WHERE lang='ja'") == 16, "Japanese samples")
    let deck = try db.saveDeck(["title":"初稿", "groupName":"阅读", "lang":"en"])
    _ = try db.saveDeck(["id":deck, "title":"练习", "groupName":"归档", "lang":"en"])
    let rows = try DeckFiles.csv("\u{feff}word,meaning\r\n\"take part\",\"参,加\"\r\n\"say \"\"yes\"\"\",\"多\n行\"",separator:",")
    try check(rows.count == 3 && rows[2] == ["say \"yes\"","多\n行"], "Quoted CSV")
    let tsv = try DeckFiles.csv("begin\t开始\n窓\t窗",separator:"\t")
    let cards = tsv.map { ["word":$0[0],"meaning":$0[1],"lang":"auto"] }
    _ = try db.importDeck(["deckId":deck,"cards":cards])
    _ = try db.importDeck(["deckId":deck,"cards":cards])
    try check(try db.sql.count("SELECT count(*) FROM cards WHERE deck_id=? AND lang='en'",[deck]) == 1, "Deck-scoped import and LATIN detection")
    try check(try db.sql.count("SELECT count(*) FROM cards WHERE deck_id=? AND lang='ja'",[deck]) == 1, "Japanese detection")
    let exported = try db.sharedDeck(deck)
    let file = root.appendingPathComponent("share.json")
    try jsonData(exported).write(to:file)
    let reimport = try DeckFiles.read(file, vision:false, staging:root)
    try check((reimport["cards"] as? [Row])?.count == 2 && reimport.str("name") == "练习", "Single deck JSON")
    try expectFailure("keys in settings") { _ = try db.saveSettings(["chatKey":"invalid"]) }
    for fixture in ["legacy","modern"] {
        let path = Bundle.main.resourceURL!.appendingPathComponent("Fixtures/" + fixture + ".apkg")
        let items = try DeckFiles.apkg(path,staging:root)
        try check(items.count == 1 && items[0].str("word") == "begin" && items[0].str("meaning") == "开始", "APKG fields " + fixture)
        let audio = items[0].str("audioFile")
        try check(audio.hasPrefix("cache:anki-") && FileManager.default.fileExists(atPath:root.appendingPathComponent(String(audio.dropFirst(6))).path), "APKG embedded audio")
    }
    _ = try db.removeDeck(deck)
    try check(try db.sql.count("SELECT count(*) FROM cards WHERE deck_id=?",[deck]) == 0, "Deck cascade")
    let old = root.appendingPathComponent("old")
    try FileManager.default.createDirectory(at:old, withIntermediateDirectories:true)
    do {
        let legacy = try SQL(path:old.appendingPathComponent("kotoba.db").path)
        try legacy.script(databaseSchema.replacingOccurrences(of:"  lang TEXT NOT NULL DEFAULT 'ja',",with:""))
        try legacy.execute("INSERT INTO decks(id,title,group_name) VALUES('legacy','旧词书','个人')")
        try legacy.execute("INSERT INTO cards(id,deck_id,word,reps,audio_file) VALUES('old','legacy','雨',7,'cache:original.mp3')")
    }
    let migrated = try Database(directory:old)
    _ = try migrated.bootstrap(seedExamples:true)
    let card = try migrated.rawCard("old")
    try check(card.str("lang") == "ja" && card.int("reps") == 7 && card.str("audio_file") == "cache:original.mp3", "Legacy migration preserved audio and FSRS")
    try check(try migrated.sql.count("SELECT count(*) FROM cards") == 1, "No starter rows in existing library")
}

private func testArchives(_ root: URL) throws {
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    do {
        let old = try SQL(path: root.appendingPathComponent("kotoba.db").path)
        try old.script("CREATE TABLE decks(id TEXT PRIMARY KEY,title TEXT NOT NULL,group_name TEXT NOT NULL,sort_order INTEGER DEFAULT 0,lang TEXT DEFAULT 'ja')")
        try old.execute("INSERT INTO decks VALUES('d','Practice','Shelf',1,'en')")
    }
    let key: Row = ["deckId":"d", "drillType":"word"]
    do {
        let db = try Database(directory: root)
        var d = try db.getDecksSummary()[0]
        try check(!d.flag("archived") && !d.flag("pinned") && d.int("newCount")==0, "Legacy empty deck migration")
        _ = try db.saveDeck(["id":"d","pinned":true])
        _ = try db.saveDeck(["id":"d","archived":true])
        for (i,state) in [0,1,3,2,2].enumerated() {
            try db.sql.execute("INSERT INTO cards(id,word,deck_id,state,stability,due_at) VALUES(?,?,'d',?,?,?)",
                ["c"+String(i),"word"+String(i),state,i==4 ? 14.0 : 13.9,i==4 ? db.tomorrow : db.tomorrow-1])
        }
        d = try db.getDecksSummary()[0]
        try check(d.flag("pinned") && d.flag("archived") && d.str("title")=="Practice" && d.str("groupName")=="Shelf" && d.str("lang")=="en", "Patch preserves deck metadata")
        try check(d.int("total")==5 && d.int("newCount")==1 && d.int("learningCount")==3 && d.int("masteredCount")==1 && d.int("dueCount")==3, "Mastery threshold and end-of-day boundary")
        let session: Row = ["id":"round","deckId":"d","kind":"mock","durationMs":4400,"score":50,
                            "items":[["cardId":"c0","word":"one","status":"perfect"],["cardId":"c1","word":"two","status":"miss","typed":"too"]]]
        _ = try db.saveStudySession(session)
        _ = try db.saveStudySession(session)
        var progress = key
        progress["currentIndex"] = 1
        progress["completedCardIds"] = ["c0"]
        progress["missedCardIds"] = ["c0"]
        progress["mockOffset"] = 10
        _ = try db.saveDictationProgress(progress)
    }
    let reopened = try Database(directory: root)
    let sessions = try reopened.listStudySessions(["deckId":"d"])["sessions"] as? [Row] ?? []
    try check(sessions.count==1 && sessions[0].int("correctCount")==1 && sessions[0].str("deckTitle")=="Practice"
              && (sessions[0]["items"] as? [Row])?.last?.str("typed")=="too", "Archive survives reopen and retry")
    try check((try reopened.listStudySessions(["deckId":"other"])["sessions"] as? [Row])?.isEmpty == true, "Archive deck scope")
    let cursor = try reopened.getDictationProgress(key)["progress"] as? Row ?? [:]
    try check(cursor.int("currentIndex")==1 && cursor.int("mockOffset")==10 && cursor["missedCardIds"] as? [String]==["c0"], "Resume survives reopen")
    let other = ["deckId":"d","drillType":"mock"]
    _ = try reopened.saveDictationProgress(other)
    let latest = try reopened.getDictationProgress(other)["progress"] as? Row ?? [:]
    try check(latest.int("updatedAt") > cursor.int("updatedAt"), "Drill recency is ordered across rapid saves")

    let rating: Row = ["cardId":"c0","rating":2,"durationMs":350]
    let final: Row = ["id":"last","kind":"study","deckId":"d","items":[["cardId":"c0","word":"one","status":"miss"]],
                      "finalRating":rating]
    _ = try reopened.saveStudySession(final)
    _ = try reopened.saveStudySession(final)
    try check(try reopened.sql.count("SELECT count(*) FROM revlog WHERE card_id='c0'") == 1, "Final rating and archive retry together")
    _ = try reopened.rateCard(["cardId":"c2","rating":1],now:reopened.today-1)
    _ = try reopened.rateCard(["cardId":"c0","rating":4])
    _ = try reopened.updateCardMeta(["cardId":"c2","starred":true])
    let summary = try reopened.getDecksSummary()[0]
    try check(summary.int("starredCount")==1 && summary.int("mistakesCount")==2, "Starred, last miss and today's recovered miss")
    try check(summary.int("completedToday")==2, "Dictation and study archive count each completed card once")
    _ = try reopened.resetDictationProgress(key)
    try check(try reopened.getDictationProgress(key)["progress"] is NSNull, "Explicit reset")
}

private func testRestoreAndUndo(_ root: URL) throws {
    let db = try Database(directory:root)
    try db.bootstrap(seedExamples:false)
    try db.insertDeck("b", title:"第二本", group:"测试", lang:"ja", order:0)
    for (id, deck) in [("a","inbox"), ("b","b")] {
        _ = try db.saveCard(["id":id,"deckId":deck,"word":id,"reading":id])
    }
    _ = try db.updateCardMeta(["cardId":"a","starred":true])
    _ = try db.rateCard(["cardId":"a","rating":1,"roundId":"round","durationMs":200])
    _ = try db.saveStudySession(["id":"round","kind":"study","deckId":"inbox","durationMs":600,
        "items":[["cardId":"a","status":"perfect","durationMs":600]],
        "finalRating":["cardId":"a","rating":3,"roundId":"round","durationMs":400]])
    _ = try db.rateCard(["cardId":"b","rating":3])
    _ = try db.rateCard(["cardId":"a","rating":4,"mode":"dictation"])
    try expectFailure("empty scope") { _ = try db.undoReview(deckId:"absent",mode:"study") }
    let undone = try db.undoReview(deckId:"starred",mode:"study")
    let archive = try db.listStudySessions(["deckId":"inbox"])["sessions"] as? [Row]
    try check(undone.int("previousRating")==1 && archive?.first?.int("correctCount")==0
              && archive?.first?.int("durationMs")==200, "Scoped undo revises the archived final answer")
    try check(try db.rawCard("b").int("reps")==1 && db.rawCard("a").int("reps")==2,
              "Later dictation and other book survive undo")
    let reopened = try db.undoReview(deckId:"mistakes-today", mode:"study", reopenSessionId:"round")
    try check((reopened["reopenedItems"] as? [Row])?.isEmpty == true && (try db.sql.count("SELECT count(*) FROM study_sessions"))==0,
              "Reopen removes an empty archive")
    try expectFailure("only dictation in deck") { _ = try db.undoReview(deckId:"inbox", mode:"study") }
    _ = try db.undoReview(deckId:"all", mode:"study")
    try check(try db.rawCard("a").int("reps")==1 && db.rawCard("a").int("scheduled_days")==16, "Replayed dictation FSRS baseline")
    _ = try db.rateCard(["cardId":"b","rating":3],now:db.today-1)
    try expectFailure("yesterday is outside scope") { _ = try db.undoReview(deckId:"b",mode:"study") }
    _ = try db.updateCardMeta(["cardId":"a","suspended":true])
    try expectFailure("suspended in-flight dictation") { _ = try db.rateCard(["cardId":"a","rating":1,"mode":"dictation"]) }
    let ids = ["a","b"]
    try check(try db.searchCards(["cardIds":ids]).int("total")==2
              && db.searchCards(["cardIds":ids,"excludeSuspended":true]).int("total")==1, "Suspended resume filter")

    _ = try db.saveChat("global", messages:[["role":"user","content":"备份测试"]])
    try db.sql.execute("INSERT INTO anki_source_notes VALUES('a','')")
    _ = try db.saveStudySession(["id":"mock","deckId":"b","kind":"mock","items":[["cardId":"b","status":"miss"]]])
    _ = try db.saveDictationProgress(["deckId":"b","drillType":"word","roundId":"partial","order":["b"]])
    _ = try db.saveSettings(["activeDeckId":"b"])
    let original = try db.sql.transaction { try db.backupSnapshot() }
    let snapshot = try decoded(jsonString(original), as:Row.self)
    _ = try db.updateCardMeta(["cardId":"a","note":"仅在还原前存在"])
    let before = try jsonString(db.backupSnapshot())
    var invalid = snapshot
    invalid.removeValue(forKey:"books")
    try expectFailure("missing table") { _ = try db.restoreBackup(invalid) }
    invalid = snapshot
    invalid["chats"] = [["id":"global","messages_json":"{}","updated_at":0]]
    try expectFailure("invalid nested JSON") { _ = try db.restoreBackup(invalid) }
    invalid = snapshot
    invalid["cards"] = [["id":"missing-fields"]]
    try expectFailure("incomplete row") { _ = try db.restoreBackup(invalid) }
    invalid = snapshot
    invalid["decks"] = []
    try expectFailure("orphaned cards") { _ = try db.restoreBackup(invalid) }
    try check(try jsonString(db.backupSnapshot())==before, "Rejected backup leaves all tables untouched")
    let restored = try db.restoreBackup(snapshot)
    let counts = restored["counts"] as? Row ?? [:]
    try check(restored.flag("restored") && counts.int("cards")==2 && counts.int("sessions")==1
              && counts.int("revlog")==2 && counts.int("books")==2, "Restored counts")
    try check(try jsonString(db.backupSnapshot())==jsonString(original), "All nine backup tables round trip")
    let files = try FileManager.default.contentsOfDirectory(at:root,includingPropertiesForKeys:nil)
    let copies = files.filter { $0.lastPathComponent.hasPrefix("kotoba.db.pre-restore-") && $0.pathExtension=="bak" }
    try check(copies.count==1, "Only a validated restore creates a safety copy")
    let copy = try SQL(path:copies[0].path,readOnly:true)
    try check(try copy.rows("SELECT note FROM cards WHERE id='a'").first?.str("note")=="仅在还原前存在", "Safety copy includes committed WAL rows")
    var legacy = snapshot
    legacy.removeValue(forKey:"version")
    legacy["settings"] = [["key":"activeDeckId","value":"absent"],["key":"chatKey","value":"ignored"]]
    _ = try db.restoreBackup(legacy)
    try check(try db.settingsValues()["activeDeckId"]=="all" && db.sql.count("SELECT count(*) FROM settings WHERE key='chatKey'")==0, "Legacy backup settings whitelist and valid active deck")
    // Force a late write failure after previous tables were replaced.
    let stable = try jsonString(db.backupSnapshot())
    try db.sql.script("CREATE TEMP TRIGGER reject_progress BEFORE INSERT ON dictation_progress BEGIN SELECT RAISE(ABORT,'fixture'); END")
    try expectFailure("mid-restore failure") { _ = try db.restoreBackup(snapshot) }
    try check(try jsonString(db.backupSnapshot())==stable, "Restore rolls back across all tables")
}

@MainActor private func testBackupFileRPC(_ root: URL) async throws {
    let db = try Database(directory:root)
    let library = try LibraryRPC(store:db, staging:root, testing:true, seedExamples:false)
    try db.bootstrap(seedExamples:false)
    let url = root.appendingPathComponent("backup.json")
    try await library.export(url)
    _ = try db.saveCard(["word":"还原前"])
    let result = try await library.restoreBackup(url)
    try check(result.flag("restored") && (try db.sql.count("SELECT count(*) FROM cards")) == 0,
              "Exported JSON file restores through LibraryRPC")
    try Data("{broken".utf8).write(to:url)
    do { _ = try await library.restoreBackup(url) }
    catch {
        try check(error.localizedDescription.contains("备份无效"), "Malformed JSON has a Chinese error")
        return
    }
    throw fail("Malformed backup file accepted")
}
