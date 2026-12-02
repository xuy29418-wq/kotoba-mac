import CoreFoundation
import Foundation
import SQLite3

final class Database {
    let directory: URL
    let sql: SQL
    var cacheDir: URL { directory.appendingPathComponent("audio_cache") }
    static let settings = [
        "activeDeckId": "starter-ja", "dailyNewLimit": "25", "dailyReviewLimit": "200", "theme": "dark",
        "autoPlayWord": "true", "autoPlaySentence": "false", "reviewMode": "meaning", "dictationSyncFsrs": "false",
        "dictationAlwaysMeaning": "false", "readerFontSize": "18", "readerSerif": "true",
    ]
    var calendar: Calendar { Calendar.autoupdatingCurrent }
    var today: Int64 { Int64(calendar.startOfDay(for: Date()).timeIntervalSince1970) }
    var tomorrow: Int64 {
        Int64(calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: Date()))!.timeIntervalSince1970)
    }

    init(directory: URL? = nil) throws {
        self.directory =
            directory
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Kotoba")
        try validateDestination(self.directory)
        try FileManager.default.createDirectory(
            at: self.directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let file = self.directory.appendingPathComponent("kotoba.db")
        try validateDestination(file)
        sql = try SQL(path: file.path)
        guard
            sqlite3_create_function_v2(
                sql.db, "nfkc", 1, SQLITE_UTF8 | SQLITE_DETERMINISTIC, nil,
                { ctx, argc, argv in
                    guard let input = argv?[0], let bytes = sqlite3_value_text(input) else {
                        sqlite3_result_null(ctx)
                        return
                    }
                    let s = String(cString: bytes).precomposedStringWithCompatibilityMapping
                        .precomposedStringWithCanonicalMapping
                    sqlite3_result_text(ctx, s, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
                }, nil, nil, nil) == SQLITE_OK
        else { throw sql.error }
        try sql.script("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")
        try sql.script(databaseSchema)
        for (table, column, definition) in [("cards", "user_edited", "INTEGER NOT NULL DEFAULT 0"),
            ("decks", "archived", "INTEGER NOT NULL DEFAULT 0"), ("decks", "pinned", "INTEGER NOT NULL DEFAULT 0"),
            ("cards", "lang", "TEXT NOT NULL DEFAULT 'ja'"), ("decks", "lang", "TEXT NOT NULL DEFAULT 'ja'")] {
            if try !sql.rows("PRAGMA table_info(\(table))").contains(where: { $0.str("name") == column }) {
                try sql.script("ALTER TABLE \(table) ADD COLUMN \(column) \(definition)")
            }
        }
        try sql.script("CREATE INDEX IF NOT EXISTS card_identity ON cards(nfkc(word),nfkc(reading))")
    }

    @discardableResult func bootstrap(seedExamples: Bool) throws -> Row {
        try sql.transaction {
            let fresh = try sql.count("SELECT count(*) FROM decks") == 0 && sql.count("SELECT count(*) FROM cards") == 0 && sql.count("SELECT count(*) FROM settings") == 0
            if fresh {
                if seedExamples { try StarterDeck.seed(self) }
                try insertDeck("inbox", title: "阅读生词", group: "我的词书", lang: "ja", order: 50)
                for (title, body) in StarterDeck.books {
                    _ = try saveBook(["title": title, "chapters": [Importers.chapter(title, body)]])
                }
            }
            for (key, value) in Self.settings {
                try sql.execute("INSERT OR IGNORE INTO settings VALUES(?,?)", [key, value])
            }
            let active = try settingsValues()["activeDeckId"] ?? ""
            if !["all", "starred", "mistakes-today"].contains(active),
                try sql.count("SELECT count(*) FROM decks WHERE id=?", [active]) == 0 {
                try sql.execute("UPDATE settings SET value='all' WHERE key='activeDeckId'")
            }
            #if os(iOS)
            let location = "Documents/Kotoba"
            #else
            let location = "Application Support/Kotoba"
            #endif
            return ["decks": try getDecksSummary(), "todayStats": try getTodayStats(), "settings": try settingsValues(),
                    "directory": location]
        }
    }
    func settingsValues() throws -> [String: String] {
        Dictionary(
            uniqueKeysWithValues: try sql.rows("SELECT * FROM settings").filter { Self.settings[$0.str("key")] != nil }.map { ($0.str("key"), $0.str("value")) })
    }
    func saveSettings(_ values: Row) throws -> Row {
        try sql.transaction {
            for (key, value) in values {
                guard Self.settings[key] != nil else { throw fail("未知偏好设置") }
                let string: String
                if let s = value as? String {
                    string = s
                } else if (key.hasPrefix("autoPlay") || key == "dictationSyncFsrs" || key == "dictationAlwaysMeaning" || key == "readerSerif"), let b = value as? Bool {
                    string = b ? "true" : "false"
                } else if let n = value as? NSNumber {
                    string = n.stringValue
                } else {
                    throw fail("设置值无效")
                }
                try validatePreference(key, string)
                try sql.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", [key, string])
            }
        }
        return ["settings": try settingsValues()]
    }
    private func validatePreference(_ key: String, _ string: String) throws {
        if ["dailyNewLimit", "dailyReviewLimit"].contains(key), !(0...100000).contains(Int(string) ?? -1) {
            throw fail("每日限额无效")
        }
        if key == "readerFontSize", !(14...26).contains(Int(string) ?? -1) {
            throw fail("阅读字号范围应为 14 至 26")
        }
    }
    // Both the bookshelf and its word filters use these predicates.
    static let learning = "(c.state IN (1,3) OR (c.state=2 AND c.stability<14))"
    static let mistake = """
        (EXISTS(SELECT 1 FROM revlog r WHERE r.card_id=c.id AND r.rating<=2
            AND r.reviewed_at>=? AND r.reviewed_at<?)
        OR (SELECT rating FROM revlog r WHERE r.card_id=c.id ORDER BY r.id DESC LIMIT 1)<=2)
        """
    func getDecksSummary() throws -> [Row] {
        let settings = try settingsValues()
        let newLimit = Int(settings["dailyNewLimit"] ?? "") ?? 25
        let reviewLimit = Int(settings["dailyReviewLimit"] ?? "") ?? 200
        return try sql.rows(
            """
            WITH studied AS (
                SELECT c.deck_id, count(*) FILTER(WHERE json_extract(r.prev_state_json,'$.state')=0) learned,
                    count(*) FILTER(WHERE json_extract(r.prev_state_json,'$.state')=2) reviewed
                FROM revlog r JOIN cards c ON c.id=r.card_id WHERE r.reviewed_at>=? AND r.reviewed_at<? GROUP BY c.deck_id
            )
            SELECT d.id,d.title,d.lang,d.group_name groupName,d.sort_order sortOrder,d.archived,d.pinned,count(c.id) total,
            count(c.id) FILTER(WHERE coalesce(c.state,0)=0) newCount,
            min(count(c.id) FILTER(WHERE c.state=0 AND c.suspended=0), max(0, ? - coalesce(studied.learned,0))) newAvailable,
            count(c.id) FILTER(WHERE c.state IN (1,3) AND c.suspended=0 AND c.due_at<=?) +
                min(count(c.id) FILTER(WHERE c.state=2 AND c.suspended=0 AND c.due_at<?),
                    max(0, ? - coalesce(studied.reviewed,0))) reviewAvailable,
            count(c.id) FILTER(WHERE \(Self.learning)) learningCount,
            count(c.id) FILTER(WHERE c.state>0 AND c.suspended=0 AND c.due_at<?) dueCount,
            count(c.id) FILTER(WHERE c.state=2 AND c.stability>=14) masteredCount,
            count(c.id) FILTER(WHERE c.starred=1) starredCount,
            count(c.id) FILTER(WHERE \(Self.mistake)) mistakesCount,
            (SELECT count(*) FROM (
                SELECT card_id FROM revlog WHERE deck_id=d.id AND reviewed_at>=? AND reviewed_at<?
                UNION
                SELECT json_extract(item.value,'$.cardId') FROM study_sessions sess, json_each(sess.items_json) item
                WHERE sess.deck_id=d.id AND sess.kind!='study' AND sess.created_at>=? AND sess.created_at<?
            )) completedToday
            FROM decks d LEFT JOIN cards c ON c.deck_id=d.id LEFT JOIN studied ON studied.deck_id=d.id
            GROUP BY d.id ORDER BY d.pinned DESC,d.sort_order,d.id
            """, [today, tomorrow, newLimit, epoch() + 900, tomorrow, reviewLimit, tomorrow,
                  today, tomorrow, today, tomorrow, today, tomorrow]).map { row in
                var deck = row
                deck["archived"] = row.flag("archived")
                deck["pinned"] = row.flag("pinned")
                return deck
            }
    }
    func getTodayStats() throws -> Row {
        var r = try sql.rows(
            """
            SELECT count(*) reviewedCount, count(*) FILTER(WHERE json_extract(prev_state_json,'$.state')=0) newLearnedCount,
            count(DISTINCT card_id) FILTER(WHERE rating<=2) mistakesCount,
            (SELECT count(*) FROM cards WHERE starred=1) starredCount,
            coalesce(avg(rating>1),1.0) correctRate, coalesce(sum(duration_ms),0) totalDurationMs
            FROM revlog WHERE reviewed_at>=? AND reviewed_at<?
            """, [today, tomorrow])[0]
        let dates = Set(
            try sql.rows("SELECT DISTINCT date(reviewed_at,'unixepoch','localtime') d FROM revlog").map { $0.str("d") })
        let formatter = Self.dayFormatter()
        var day = calendar.startOfDay(for: Date())
        var streak = 0
        if !dates.contains(formatter.string(from: day)) { day = calendar.date(byAdding: .day, value: -1, to: day)! }
        while dates.contains(formatter.string(from: day)) {
            streak += 1
            day = calendar.date(byAdding: .day, value: -1, to: day)!
        }
        r["streakDays"] = streak
        r["canUndo"] = r.int("reviewedCount") > 0
        return r
    }
    static func dayFormatter() -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current
        f.dateFormat = "yyyy-MM-dd"
        return f
    }

    // Scope predicates always refer to cards aliased as c.
    func scope(_ id: String) -> (String, [Any]) {
        switch id {
        case "", "all": return ("c.deck_id IN (SELECT id FROM decks WHERE archived=0)", [])
        case "starred": return ("c.starred=1", [])
        case "mistakes-today":
            return (
                "c.id IN (SELECT card_id FROM revlog WHERE rating<=2 AND reviewed_at>=? AND reviewed_at<?)",
                [today, tomorrow]
            )
        default: return ("c.deck_id=?", [id])
        }
    }

    static func audioURL(_ value: String) -> String {
        let cache = value.hasPrefix("cache:")
        let file = cache ? String(value.dropFirst(6)) : value
        guard safeFilename(file),
            let encoded = file.addingPercentEncoding(
                withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~")))
        else { return "" }
        return "kotoba://\(cache ? "cache" : "media")/\(encoded)"
    }
    func cardObject(_ r: Row, now: Int64) throws -> Row {
        var card = Row()
        for (source, target) in Self.cardKeys { card[target] = r[source] }
        for key in ["starred", "suspended"] { card[key] = r.flag(key) }
        card["examples"] = try decoded(r.str("examples_json"), as: [Row].self).map { example -> Row in
            var e = example
            e["lang"] = r.str("lang")
            e["audioUrl"] = Self.audioURL(e.str("audio"))
            return e
        }
        card["origins"] = try decoded(r.str("origins_json"), as: [Row].self)
        card["audioUrl"] = Self.audioURL(r.str("audio_file"))
        card["intervals"] = FSRS.previewIntervals(r, now: now)
        return card
    }
    static let cardKeys = [
        "id": "id", "lang": "lang", "word": "word", "reading": "reading", "furigana": "furigana", "pitch": "pitch", "pos": "pos",
        "meaning": "meaning", "variants": "variants", "audio_file": "audioFile", "note": "note",
        "freq_order": "freqOrder",
        "deck_id": "deckId", "card_type": "cardType", "state": "state", "due_at": "dueAt", "stability": "stability",
        "difficulty": "difficulty", "reps": "reps", "lapses": "lapses", "elapsed_days": "elapsedDays",
        "scheduled_days": "scheduledDays",
        "learning_step": "learningStep", "last_review_at": "lastReviewAt", "created_at": "createdAt",
        "updated_at": "updatedAt",
    ]
    func rawCard(_ id: String) throws -> Row {
        guard let row = try sql.rows("SELECT * FROM cards WHERE id=?", [id]).first else { throw fail("找不到卡片") }
        return row
    }
    func getStudyQueue(deckId: String, mode: String, extraNew: Int) throws -> Row {
        let (filter, args) = scope(deckId)
        let now = epoch()
        let base = "SELECT c.* FROM cards c WHERE c.suspended=0 AND \(filter)"
        let completed = try sql.rows(
            """
            SELECT count(*) total, count(*) FILTER(WHERE json_extract(prev_state_json,'$.state')=0) learned,
            count(*) FILTER(WHERE json_extract(prev_state_json,'$.state')=2) reviewed
            FROM revlog r JOIN cards c ON c.id=r.card_id WHERE \(filter) AND r.reviewed_at>=? AND r.reviewed_at<?
            """, args + [today, tomorrow])[0]
        let settings = try settingsValues()
        let newLimit = max(
            0, (Int(settings["dailyNewLimit"] ?? "") ?? 25) + min(100000, max(0, extraNew)) - completed.int("learned"))
        let reviewLimit = max(0, (Int(settings["dailyReviewLimit"] ?? "") ?? 200) - completed.int("reviewed"))
        let intraday = try sql.rows(base + " AND state IN (1,3) AND due_at<=? ORDER BY due_at,id", args + [now + 900])
        let due = try sql.rows(
            base + " AND state=2 AND due_at<? ORDER BY due_at,id LIMIT ?", args + [tomorrow, reviewLimit])
        let fresh = try sql.rows(base + " AND state=0 ORDER BY freq_order,id LIMIT ?", args + [newLimit])
        var rows = intraday
        if mode == "cram" {
            rows = try sql.rows(base + " ORDER BY RANDOM() LIMIT 50", args)
        } else if mode == "dictation" {
            rows = try sql.rows(
                base + " ORDER BY (state IN (1,3)) DESC, (state=2) DESC, (starred=1) DESC, freq_order ASC, id LIMIT 2000", args)
        } else {
            for i in 0..<max(due.count, fresh.count) {
                if i < due.count { rows.append(due[i]) }
                if i < fresh.count { rows.append(fresh[i]) }
            }
            if mode == "srs" && deckId == "mistakes-today" {
                rows += try sql.rows(base + " AND state=2 AND due_at>=? ORDER BY due_at,id", args + [tomorrow])
            }
        }
        return [
            "cards": try rows.map { try cardObject($0, now: now) },
            "counts": [
                "intraday": intraday.count, "due": due.count, "newAvailable": fresh.count,
                "completedToday": completed.int("total"),
            ],
            "completed": try sql.rows(
                """
                SELECT r.id, r.card_id cardId, c.word, r.rating, r.reviewed_at reviewedAt
                FROM revlog r JOIN cards c ON c.id=r.card_id
                WHERE \(filter) AND r.reviewed_at>=? AND r.reviewed_at<?
                ORDER BY r.id DESC
                """, args + [today, tomorrow]),
        ]
    }
    func writeSnapshot(_ snapshot: Row, id: String) throws {
        let keys = FSRS.fields + ["updated_at"]
        try sql.execute(
            "UPDATE cards SET " + keys.map { $0 + "=?" }.joined(separator: ",") + " WHERE id=?",
            keys.map { snapshot[$0] ?? 0 } + [id])
    }
    func rateCard(_ a: Row, now: Int64 = epoch()) throws -> Row {
        try sql.transaction { try applyRating(a, now: now) }
    }

    func applyRating(_ a: Row, now: Int64) throws -> Row {
        let rating = a.int("rating")
        let id = a.str("cardId")
        guard (1...4).contains(rating) else { throw fail("评分必须在 1 到 4 之间") }
        let old = try rawCard(id)
        if a.str("mode") == "dictation", old.flag("suspended") { throw fail("该词条已挂起，请重新加载听写") }
        var next = FSRS.outcomes(old, now: now)[rating - 1]
        next["updated_at"] = now
        var previous = old.filter { FSRS.fields.contains($0.key) || $0.key == "updated_at" }
        if !a.str("roundId").isEmpty {
            previous["roundId"] = a.str("roundId")
            previous["typed"] = a.str("typed")
        }
        try writeSnapshot(next, id: id)
        try sql.execute(
            """
            INSERT INTO revlog(card_id,deck_id,rating,mode,prev_state_json,new_state,scheduled_days,duration_ms,reviewed_at)
            VALUES(?,?,?,?,?,?,?,?,?)
            """,
            [
                id, old.str("deck_id"), rating, a["mode"] ?? "srs", try jsonString(previous), next.int("state"),
                next.int("scheduled_days"), max(0, a.int("durationMs")), now,
            ])
        return [
            "card": try cardObject(rawCard(id), now: now), "todayStats": try getTodayStats(),
            "decks": try getDecksSummary(),
            "requeueIntraday": next.int("state") != 2, "reviewId": sqlite3_last_insert_rowid(sql.db),
        ]
    }
    func undoReview(deckId: String = "", mode: String = "", reopenSessionId: String = "") throws -> Row {
        try sql.transaction {
            let (filter, args) = scope(deckId)
            guard let log = try sql.rows("""
                SELECT r.* FROM revlog r JOIN cards c ON c.id=r.card_id
                WHERE \(filter) AND r.reviewed_at>=? AND r.reviewed_at<? AND (?!='study' OR r.mode!='dictation')
                ORDER BY r.id DESC LIMIT 1
                """, args + [today, tomorrow, mode]).first else { throw fail("当前词书今天没有可以撤销的复习") }
            let id = log.str("card_id"), review = log.int("id")
            var state = try decoded(log.str("prev_state_json"), as: Row.self)
            let round = state.str("roundId")
            try sql.execute("DELETE FROM revlog WHERE id=?", [review])
            // A later dictation grade on this card still counts. Rebuild its scheduling baseline.
            for later in try sql.rows("SELECT * FROM revlog WHERE card_id=? AND id>? ORDER BY id", [id, review]) {
                var baseline = try decoded(later.str("prev_state_json"), as: Row.self)
                for key in FSRS.fields + ["updated_at"] { baseline[key] = state[key] }
                let time = Int64(later.int("reviewed_at"))
                state = FSRS.outcomes(state, now: time)[later.int("rating") - 1]
                state["updated_at"] = time
                try sql.execute("UPDATE revlog SET prev_state_json=?,new_state=?,scheduled_days=? WHERE id=?",
                                [try jsonString(baseline), state.int("state"), state.int("scheduled_days"), later.int("id")])
            }
            try writeSnapshot(state, id: id)
            var result: Row = ["restoredCard": try cardObject(rawCard(id), now: epoch()), "reviewId":review,
                               "todayStats":try getTodayStats(), "decks":try getDecksSummary(),
                               "roundId":round, "durationMs":log.int("duration_ms")]
            if !round.isEmpty {
                let prior = try sql.rows("""
                    SELECT rating,json_extract(prev_state_json,'$.typed') typed FROM revlog
                    WHERE card_id=? AND json_extract(prev_state_json,'$.roundId')=? ORDER BY id DESC LIMIT 1
                    """, [id,round]).first
                result["previousRating"] = prior?.int("rating") ?? 0
                result["previousTyped"] = prior?.str("typed") ?? ""
                if let session = try sql.rows("SELECT * FROM study_sessions WHERE id=? AND kind='study'", [round]).first {
                    var items = try decoded(session.str("items_json"), as: [Row].self)
                    if let i = items.firstIndex(where: { $0.str("cardId") == id }) {
                        if let prior {
                            items[i]["status"] = prior.int("rating") >= 3 ? "perfect" : "miss"
                            items[i]["typed"] = prior.str("typed")
                            items[i]["durationMs"] = max(0,items[i].int("durationMs") - log.int("duration_ms"))
                        } else { items.remove(at:i) }
                    }
                    if round == reopenSessionId { result["reopenedItems"] = items }
                    if items.isEmpty || round == reopenSessionId {
                        try sql.execute("DELETE FROM study_sessions WHERE id=?", [round])
                    } else {
                        let correct = items.filter { $0.str("status") == "perfect" }.count
                        let score = Int((Double(correct * 100) / Double(items.count)).rounded())
                        try sql.execute("""
                            UPDATE study_sessions SET items_json=?,total_count=?,correct_count=?,score=?,
                              duration_ms=max(0,duration_ms-?) WHERE id=?
                            """, [try jsonString(items),items.count,correct,score,log.int("duration_ms"),round])
                    }
                }
            }
            return result
        }
    }
    func searchCards(_ a: Row) throws -> Row {
        var (filter, args) = scope(a.str("deckId"))
        if let ids = a["cardIds"] as? [String] {
            filter += " AND c.id IN (SELECT value FROM json_each(?))"
            args.append(try jsonString(ids))
        }
        if a.flag("excludeSuspended") { filter += " AND c.suspended=0" }
        if a.flag("starredOnly") { filter += " AND c.starred=1" }
        let state = (a["stateFilter"] as? NSNumber)?.stringValue ?? a.str("stateFilter")
        let filters = [
            "0": "state=0", "new": "state=0", "1": "state=1", "learning": Self.learning, "2": "state=2",
            "review": "state=2", "3": "state=3", "relearning": "state=3", "suspended": "suspended=1",
            "mastered": "state=2 AND stability>=14",
        ]
        if let f = filters[state] { filter += " AND " + f }
        if state == "mistakes" {
            filter += " AND " + Self.mistake
            args += [today, tomorrow]
        }
        if state == "mistakes-today" {
            let (predicate, dates) = scope(state)
            filter += " AND " + predicate
            args += dates
        }
        if state == "due" {
            filter += " AND state>0 AND due_at<? AND suspended=0"
            args.append(tomorrow)
        }
        if !a.str("query").isEmpty {
            let q = a.str("query").replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(
                of: "%", with: "\\%"
            ).replacingOccurrences(of: "_", with: "\\_")
            filter +=
                " AND ("
                + ["word", "reading", "meaning", "examples_json"].map { $0 + " LIKE ? ESCAPE '\\'" }.joined(
                    separator: " OR ") + ")"
            args += Array(repeating: "%" + q + "%", count: 4)
        }
        let from = " FROM cards c WHERE " + filter
        let total = try sql.count("SELECT count(*)" + from, args)
        let rows = try sql.rows(
            "SELECT *" + from + " ORDER BY freq_order,id LIMIT ? OFFSET ?",
            args + [min(1000, max(1, a["limit"] as? Int ?? 50)), max(0, a.int("offset"))])
        let now = epoch()
        return ["total": total, "cards": try rows.map { try cardObject($0, now: now) }]
    }
}

extension Database {
    static let backupTables = ["decks", "cards", "revlog", "books", "chats", "anki_source_notes",
                               "study_sessions", "dictation_progress", "settings"]

    func backupSnapshot() throws -> Row {
        var snapshot: Row = ["version":2]
        for table in Self.backupTables {
            let rows = try sql.rows("SELECT * FROM " + table)
            snapshot[table] = table == "settings" ? rows.filter { Self.settings[$0.str("key")] != nil } : rows
        }
        return snapshot
    }

    private static func validCounters(_ state: Row) -> Bool {
        (0...3).contains(state.int("state")) && ["reps","lapses"].allSatisfy {
            guard let number = state[$0] as? NSNumber, let value = Int(exactly:number) else { return false }
            return value >= 0 && value < Int.max
        }
    }

    private func validateBackupJSON(_ text: String, column: String, row: Row) -> Bool {
        guard let json = try? JSONSerialization.jsonObject(with: Data(text.utf8)) else { return false }
        switch column {
        case "prev_state_json":
            guard let state = json as? Row else { return false }
            return FSRS.fields.allSatisfy { key in
                guard let n = state[key] as? NSNumber else { return false }
                return CFGetTypeID(n) != CFBooleanGetTypeID() && n.doubleValue.isFinite
            } && Self.validCounters(state)
        case "progress_json":
            guard let p = json as? Row, p.str("deckId") == row.str("deck_id"),
                  p.str("drillType") == row.str("drill_type"), ["word","conjugation","mock"].contains(p.str("drillType"))
            else { return false }
            return ["order","mockIds","mockAnswers","completedCardIds","missedCardIds"].allSatisfy {
                p[$0] == nil || p[$0] is [String]
            } && (p["entries"] == nil || p["entries"] is [Row])
        case "messages_json":
            return (json as? [Row])?.allSatisfy { $0["role"] is String && $0["content"] is String } == true
        case "chapters_json":
            return (json as? [Row])?.allSatisfy { $0["paragraphs"] is [String] } == true
        case "items_json":
            guard let items = json as? [Row], !items.isEmpty, items.count == row.int("total_count"),
                  ["study","dictation","mock"].contains(row.str("kind")) else { return false }
            return items.allSatisfy { !$0.str("cardId").isEmpty && ["perfect","kana_only","miss"].contains($0.str("status")) }
                && items.filter { $0.str("status") == "perfect" }.count == row.int("correct_count")
        default: return json is [Row]
        }
    }

    private func preserveDatabase() throws {
        // A second connection reads the last committed WAL snapshot while our IMMEDIATE
        // transaction keeps other writers out until the restore finishes.
        let source = try SQL(path:directory.appendingPathComponent("kotoba.db").path, readOnly:true)
        let url = directory.appendingPathComponent("kotoba.db.pre-restore-\(epoch())-\(UUID().uuidString).bak")
        do {
            let dest = try SQL(path:url.path)
            guard let copy = sqlite3_backup_init(dest.db, "main", source.db, "main") else { throw dest.error }
            let step = sqlite3_backup_step(copy, -1)
            let finish = sqlite3_backup_finish(copy)
            guard step == SQLITE_DONE, finish == SQLITE_OK else { throw dest.error }
            // Keep the .bak independently readable, even from read-only storage.
            try dest.script("PRAGMA journal_mode=DELETE")
        } catch {
            try? FileManager.default.removeItem(at:url)
            throw fail("无法保存还原前数据库快照：" + error.localizedDescription)
        }
    }

    func restoreBackup(_ snapshot: Row) throws -> Row {
        if let version = snapshot["version"], version as? Int != 2 { throw fail("不支持的备份版本") }
        var tables = [String:[Row]](), columns = [String:[String]]()
        for table in Self.backupTables {
            guard let rows = snapshot[table] as? [Row] else { throw fail("备份无效：缺少或损坏的数据表 " + table) }
            let fields = try sql.rows("PRAGMA table_info(" + table + ")")
            columns[table] = fields.map { $0.str("name") }
            let keys = fields.filter { $0.int("pk") > 0 }.map { $0.str("name") }
            var seen = Set<[String]>()
            for row in rows {
                for field in fields {
                    let name = field.str("name")
                    func invalid() -> NSError { fail("备份字段无效：" + table + "." + name) }
                    guard let value = row[name] else { throw invalid() }
                    if value is NSNull, !field.flag("notnull"), field.int("pk") == 0 { continue }
                    if field.str("type") == "TEXT" {
                        guard let text = value as? String, !keys.contains(name) || !text.isEmpty else { throw invalid() }
                        if name.hasSuffix("_json"), !validateBackupJSON(text, column:name, row:row) { throw invalid() }
                    } else {
                        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                              n.doubleValue.isFinite else { throw invalid() }
                        if field.str("type") == "INTEGER", Int64(exactly:n) == nil { throw invalid() }
                    }
                }
                guard seen.insert(keys.map { row[$0] as? String ?? String(row.int($0)) }).inserted else { throw fail("备份主键重复：" + table) }
            }
            tables[table] = rows
        }
        let decks = Set(tables["decks"]!.map { $0.str("id") })
        let cards = Set(tables["cards"]!.map { $0.str("id") })
        guard tables["cards"]!.allSatisfy({ decks.contains($0.str("deck_id")) && !$0.str("word").isEmpty && Self.validCounters($0) }),
              tables["revlog"]!.allSatisfy({ cards.contains($0.str("card_id")) && (1...4).contains($0.int("rating")) }),
              tables["anki_source_notes"]!.allSatisfy({ cards.contains($0.str("card_id")) })
        else { throw fail("备份中的词书、词条或评分记录无效") }
        tables["settings"] = tables["settings"]!.filter { Self.settings[$0.str("key")] != nil }
        for pref in tables["settings"]! {
            let key = pref.str("key"), value = pref.str("value")
            try validatePreference(key, value)
        }
        return try sql.transaction {
            try preserveDatabase()
            for table in Self.backupTables {
                try sql.execute("DELETE FROM " + table)
                let names = columns[table]!
                let insert = try sql.statement("INSERT INTO " + table + "(" + names.joined(separator:",") + ") VALUES("
                                               + names.map { _ in "?" }.joined(separator:",") + ")")
                for row in tables[table]! { try insert.run(names.map { row[$0]! }) }
            }
            let active = try settingsValues()["activeDeckId"] ?? ""
            if !["all","starred","mistakes-today"].contains(active), !decks.contains(active) {
                try sql.execute("INSERT OR REPLACE INTO settings VALUES('activeDeckId','all')")
            }
            return ["restored":true, "counts":["decks":decks.count, "cards":cards.count, "revlog":tables["revlog"]!.count,
                                               "books":tables["books"]!.count, "sessions":tables["study_sessions"]!.count]]
        }
    }
}
