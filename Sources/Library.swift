import Foundation

extension Database {
    func mergeAnkiCard(_ imported: Row, id: String, deck: String, old: Row?) throws {
        var card = imported
        let original = card.str("note")
        let baseline = try sql.rows("SELECT original_note FROM anki_source_notes WHERE card_id=?", [id]).first
        if let old, let prior = baseline?.str("original_note"), old.str("note") != prior {
            card["note"] = old.str("note")
        } else if let old, baseline == nil, original.isEmpty, !old.str("note").isEmpty {
            card["note"] = old.str("note")
        }
        if old?.flag("user_edited") != true {
            card["id"] = id
            card["deckId"] = old?.str("deck_id") ?? deck
            _ = try mergeCard(card, origin:nil, inDeck:deck)
            try sql.execute("UPDATE cards SET user_edited=0 WHERE id=?", [id])
        }
        try sql.execute("INSERT OR REPLACE INTO anki_source_notes VALUES(?,?)", [id,original])
    }

    // Called inside the enclosing save/batch transaction.
    func mergeCard(_ card: Row, origin: Row?, inDeck: String? = nil) throws -> Row {
        let word = card.str("word").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !word.isEmpty else { throw fail("单词不能为空") }
        let reading = card.str("reading").trimmingCharacters(in: .whitespacesAndNewlines)
        var existing = try sql.rows("SELECT * FROM cards WHERE id=?", [card.str("id")]).first
        let editing = existing != nil
        let lang = cardLanguage(card.str("lang").isEmpty ? existing?.str("lang") ?? "" : card.str("lang"), word)
        if existing == nil && (card.str("id").isEmpty || inDeck == nil) {
            existing = try sql.rows(
                "SELECT * FROM cards WHERE nfkc(word)=nfkc(?) AND nfkc(reading)=nfkc(?) AND lang=? AND (? IS NULL OR deck_id=?) ORDER BY freq_order,id LIMIT 1",
                [word, reading, lang, inDeck as Any? ?? NSNull(), inDeck as Any? ?? NSNull()]
            ).first
        }
        let id = existing?.str("id") ?? (card.str("id").isEmpty ? "usr-" + UUID().uuidString : card.str("id"))
        var origins = try decoded(existing?.str("origins_json") ?? "[]", as: [Row].self)
        var additions = card["origins"] as? [Row] ?? []
        if let local = card["origin"] as? Row { additions.append(local) }
        if let origin { additions.append(origin) }
        for item in additions where !(origins as NSArray).contains(item) { origins.append(item) }
        var values: Row = ["origins_json": try jsonString(origins), "updated_at": epoch()]
        for (column, key) in Self.cardKeys
        where [
            "deck_id", "card_type", "word", "reading", "furigana", "pitch", "pos", "meaning", "variants", "audio_file",
            "note", "freq_order",
        ].contains(column) {
            guard let value = card[key] else { continue }
            if editing || existing == nil || existing?.str(column) == "" && column != "freq_order" {
                values[column] = value
            }
        }
        if existing == nil || editing { values["lang"] = lang }
        if lang == "en" { values["furigana"] = "" }
        if values["word"] != nil { values["word"] = word }
        if values["reading"] != nil { values["reading"] = reading }
        if let ex = card["examples"] as? [Row], editing || existing == nil || existing?.str("examples_json") == "[]" {
            values["examples_json"] = try jsonString(ex)
        }
        if existing == nil && values["deck_id"] == nil { values["deck_id"] = "inbox" }
        if values["deck_id"] as? String == "inbox" { try insertDeck("inbox", title: "阅读生词", group: "我的词书", lang: lang, order: 50) }
        if let deck = values["deck_id"] as? String, try sql.count("SELECT count(*) FROM decks WHERE id=?", [deck]) != 1
        {
            throw fail("找不到牌组")
        }
        if existing == nil || editing {
            for key in ["starred", "suspended"] where card[key] != nil { values[key] = card.flag(key) ? 1 : 0 }
        }
        if existing != nil && editing {
            values["user_edited"] = 1
        }
        if existing == nil {
            values["id"] = id
            values["created_at"] = epoch()
            let keys = values.keys.sorted()
            try sql.execute(
                "INSERT INTO cards(" + keys.joined(separator: ",") + ") VALUES("
                    + keys.map { _ in "?" }.joined(separator: ",") + ")", keys.map { values[$0]! })
        } else {
            let keys = values.keys.sorted()
            try sql.execute(
                "UPDATE cards SET " + keys.map { $0 + "=?" }.joined(separator: ",") + " WHERE id=?",
                keys.map { values[$0]! } + [id])
        }
        return try cardObject(rawCard(id), now: epoch())
    }
    func saveCard(_ card: Row) throws -> Row {
        try sql.transaction { ["card": try mergeCard(card, origin: nil)] }
    }
    func batchSaveCards(_ cards: [Row], origin: Row?) throws -> Row {
        try sql.transaction {
            let saved = try cards.map { try mergeCard($0, origin: origin) }
            return ["cards": saved, "saved": saved.count, "count": saved.count]
        }
    }
    func updateCardMeta(_ a: Row) throws -> Row {
        let id = a.str("cardId")
        return try sql.transaction {
            for key in ["note", "starred", "suspended"] where a[key] != nil {
                try sql.execute(
                    "UPDATE cards SET \(key)=?, updated_at=? WHERE id=?",
                    [key == "note" ? a.str(key) as Any : a.int(key), epoch(), id])
            }
            if a.flag("resetFsrs") {
                try writeSnapshot(["updated_at": epoch()], id: id)
                // A reset is a new scheduling baseline. Older reviews remain in analytics.
            }
            return ["card": try cardObject(rawCard(id), now: epoch())]
        }
    }
    func deleteCard(_ id: String) throws -> Row {
        try sql.transaction {
            try sql.execute("DELETE FROM anki_source_notes WHERE card_id=?", [id])
            try sql.execute("DELETE FROM revlog WHERE card_id=?", [id])
            try sql.execute("DELETE FROM chats WHERE id=?", ["card:" + id])
            try sql.execute("DELETE FROM cards WHERE id=?", [id])
            return ["deleted": true]
        }
    }
    func lookupLocal(term: String, lemmas: [String]) throws -> [Row] {
        let terms = Array(Set(([term] + lemmas).filter { !$0.isEmpty }))
        if terms.isEmpty { return [] }
        let nfkcTerms = terms.map {
            $0.precomposedStringWithCompatibilityMapping.precomposedStringWithCanonicalMapping
        }
        let marks = terms.map { _ in "?" }.joined(separator: ",")
        return try sql.rows(
            "SELECT * FROM cards WHERE word COLLATE NOCASE IN (\(marks)) OR reading COLLATE NOCASE IN (\(marks)) OR nfkc(word) COLLATE NOCASE IN (\(marks)) OR nfkc(reading) COLLATE NOCASE IN (\(marks)) ORDER BY (word=? OR reading=? OR nfkc(word)=nfkc(?)) DESC,freq_order LIMIT 30",
            terms + terms + nfkcTerms + nfkcTerms + [term, term, term]
        ).map { try cardObject($0, now: epoch()) }
    }

    func getAnalytics(_ deckId: String) throws -> Row {
        let (filter, args) = scope(deckId)
        let logs = " FROM revlog r JOIN cards c ON r.card_id=c.id WHERE " + filter
        let calendar = self.calendar
        let start = calendar.startOfDay(for: Date())
        let formatter = Self.dayFormatter()
        func day(_ offset: Int) -> Date { calendar.date(byAdding: .day, value: offset, to: start)! }
        let heatRows = try sql.rows(
            "SELECT date(reviewed_at,'unixepoch','localtime') d,count(*) n" + logs
                + " AND reviewed_at>=? AND reviewed_at<? GROUP BY d",
            args + [Int64(day(-179).timeIntervalSince1970), tomorrow])
        let heat = Dictionary(uniqueKeysWithValues: heatRows.map { ($0.str("d"), $0.int("n")) })
        let heatmap: [Row] = (-179...0).map { offset in
            let date = formatter.string(from: day(offset))
            return ["date": date, "count": heat[date] ?? 0]
        }
        let dueRows = try sql.rows(
            "SELECT date(max(due_at,?),'unixepoch','localtime') d,count(*) n FROM cards c WHERE " + filter
                + " AND suspended=0 AND state>0 AND due_at<? GROUP BY d",
            [today] + args + [Int64(day(14).timeIntervalSince1970)])
        let due = Dictionary(uniqueKeysWithValues: dueRows.map { ($0.str("d"), $0.int("n")) })
        let forecast: [Row] = (0..<14).map { offset in
            let date = formatter.string(from: day(offset))
            return ["dayOffset": offset, "date": String(date.suffix(5)), "due": due[date] ?? 0]
        }
        var result = try sql.rows(
            "SELECT count(*) totalReviews,coalesce(avg(rating>1),1.0) retentionRate,coalesce(avg(duration_ms),0) avgDurationMs"
                + logs, args)[0]
        result["heatmap"] = heatmap
        result["forecast"] = forecast
        result["stateBreakdown"] = try sql.rows(
            "SELECT count(*) FILTER(WHERE state=0) new,count(*) FILTER(WHERE state IN (1,3)) learning,count(*) FILTER(WHERE state=2 AND stability<14) review,count(*) FILTER(WHERE state=2 AND stability>=14) mastered FROM cards c WHERE "
                + filter, args)[0]
        return result
    }
    private var bookColumns: String {
        "id,title,filename,format,original_file originalFile,ocr,json_array_length(chapters_json) chapterCount,reading_chapter readingChapter,reading_scroll readingScroll,imported_at importedAt"
    }
    func listBooks() throws -> [Row] {
        try sql.rows("SELECT " + bookColumns + " FROM books ORDER BY imported_at DESC,title")
    }
    func getBook(_ id: String) throws -> Row {
        guard var book = try sql.rows("SELECT " + bookColumns + ",chapters_json FROM books WHERE id=?", [id]).first
        else { throw fail("找不到书籍") }
        book["chapters"] = try decoded(book.removeValue(forKey: "chapters_json") as? String ?? "", as: [Row].self)
        return book
    }
    @discardableResult func saveBook(_ book: Row) throws -> Row {
        guard let chapters = book["chapters"] as? [Row], !chapters.isEmpty else { throw fail("书籍没有正文") }
        let json = try jsonString(chapters)
        let id = book.str("id").isEmpty ? digest(json) : book.str("id")
        try sql.execute(
            """
            INSERT INTO books(id,title,filename,format,original_file,ocr,chapters_json,imported_at)
            VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,filename=excluded.filename,
            format=excluded.format,original_file=excluded.original_file,ocr=excluded.ocr,chapters_json=excluded.chapters_json
            """,
            [
                id, book.str("title"), book.str("filename"), book["format"] ?? "txt", book.str("originalFile"),
                book.flag("ocr"), json, epoch(),
            ])
        return try getBook(id)
    }
    func saveBookProgress(_ a: Row) throws -> Row {
        try sql.execute(
            "UPDATE books SET reading_chapter=max(0,min(?,json_array_length(chapters_json)-1)), reading_scroll=max(0,?) WHERE id=?",
            [a.int("chapter"), a.double("scroll"), a.str("bookId")])
        return ["saved": true]
    }
    func deleteBook(_ id: String) throws -> Row {
        let origFile = try sql.rows("SELECT original_file FROM books WHERE id=?", [id]).first?.str("original_file") ?? ""
        let out = try sql.transaction { () -> Row in
            try sql.execute("DELETE FROM books WHERE id=?", [id])
            try sql.execute("DELETE FROM chats WHERE id=?", ["book:" + id])
            let stillUsed = try (!origFile.isEmpty
                && sql.count("SELECT count(*) FROM books WHERE original_file=?", [origFile]) > 0)
            return ["deleted": true, "removeOriginal": !origFile.isEmpty && !stillUsed]
        }
        if out.flag("removeOriginal"), safeFilename(origFile) {
            let target = directory.appendingPathComponent("originals").appendingPathComponent(origFile)
            try? FileManager.default.removeItem(at: target)
        }
        return ["deleted": true]
    }
    func getChat(_ id: String) throws -> [Row] {
        try decoded(
            sql.rows("SELECT messages_json FROM chats WHERE id=?", [id]).first?.str("messages_json") ?? "[]",
            as: [Row].self)
    }
    func saveChat(_ id: String, messages: [Row]) throws -> Row {
        try sql.execute("INSERT OR REPLACE INTO chats VALUES(?,?,?)", [id, try jsonString(messages), epoch()])
        return ["saved": true, "messages": messages]
    }
}
