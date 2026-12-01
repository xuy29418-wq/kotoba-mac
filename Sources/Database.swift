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
    let calendar = Calendar.current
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
                if ["dailyNewLimit", "dailyReviewLimit"].contains(key), !(0...100000).contains(Int(string) ?? -1) {
                    throw fail("每日限额无效")
                }
                if key == "readerFontSize", !(14...26).contains(Int(string) ?? -1) {
                    throw fail("阅读字号范围应为 14 至 26")
                }
                try sql.execute("INSERT OR REPLACE INTO settings VALUES(?,?)", [key, string])
            }
        }
        return ["settings": try settingsValues()]
    }
    // Both the bookshelf and its word filters use these predicates.
    static let learning = "(c.state IN (1,3) OR (c.state=2 AND c.stability<14))"
    static let mistake = """
        (EXISTS(SELECT 1 FROM revlog r WHERE r.card_id=c.id AND r.rating<=2
            AND r.reviewed_at>=? AND r.reviewed_at<?)
        OR (SELECT rating FROM revlog r WHERE r.card_id=c.id ORDER BY r.id DESC LIMIT 1)<=2)
        """
    func getDecksSummary() throws -> [Row] {
        try sql.rows(
            """
            SELECT d.id,d.title,d.lang,d.group_name groupName,d.sort_order sortOrder,d.archived,d.pinned,count(c.id) total,
            count(c.id) FILTER(WHERE coalesce(c.state,0)=0) newCount,
            count(c.id) FILTER(WHERE \(Self.learning)) learningCount,
            count(c.id) FILTER(WHERE c.state>0 AND c.due_at<?) dueCount,
            count(c.id) FILTER(WHERE c.state=2 AND c.stability>=14) masteredCount,
            count(c.id) FILTER(WHERE c.starred=1) starredCount,
            count(c.id) FILTER(WHERE \(Self.mistake)) mistakesCount,
            (SELECT count(*) FROM (
                SELECT card_id FROM revlog WHERE deck_id=d.id AND reviewed_at>=? AND reviewed_at<?
                UNION
                SELECT json_extract(item.value,'$.cardId') FROM study_sessions sess, json_each(sess.items_json) item
                WHERE sess.deck_id=d.id AND sess.kind!='study' AND sess.created_at>=? AND sess.created_at<?
            )) completedToday
            FROM decks d LEFT JOIN cards c ON c.deck_id=d.id GROUP BY d.id ORDER BY d.pinned DESC,d.sort_order,d.id
            """, [tomorrow, today, tomorrow, today, tomorrow, today, tomorrow]).map { row in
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
        case "", "all": return ("1", [])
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
            let lim = 300
            rows = try sql.rows(
                base + " ORDER BY (state IN (1,3)) DESC, (state=2) DESC, (starred=1) DESC, freq_order ASC, id LIMIT ?",
                args + [lim])
        } else {
            for i in 0..<max(due.count, fresh.count) {
                if i < due.count { rows.append(due[i]) }
                if i < fresh.count { rows.append(fresh[i]) }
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
        var next = FSRS.outcomes(old, now: now)[rating - 1]
        next["updated_at"] = now
        let previous = old.filter { FSRS.fields.contains($0.key) || $0.key == "updated_at" }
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
            "requeueIntraday": next.int("state") != 2,
        ]
    }
    func undoReview() throws -> Row {
        try sql.transaction {
            guard
                let log = try sql.rows(
                    "SELECT * FROM revlog WHERE reviewed_at>=? AND reviewed_at<? ORDER BY id DESC LIMIT 1",
                    [today, tomorrow]
                ).first
            else { throw fail("今天没有可以撤销的复习") }
            let id = log.str("card_id")
            try writeSnapshot(decoded(log.str("prev_state_json"), as: Row.self), id: id)
            try sql.execute("DELETE FROM revlog WHERE id=?", [log.int("id")])
            return [
                "restoredCard": try cardObject(rawCard(id), now: epoch()),
                "todayStats": try getTodayStats(),
                "decks": try getDecksSummary(),
            ]
        }
    }
    func searchCards(_ a: Row) throws -> Row {
        var (filter, args) = scope(a.str("deckId"))
        if let ids = a["cardIds"] as? [String] {
            filter += " AND c.id IN (SELECT value FROM json_each(?))"
            args.append(try jsonString(ids))
        }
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
