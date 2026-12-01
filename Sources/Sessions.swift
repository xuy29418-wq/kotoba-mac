import Foundation

extension Database {
    private static let sessionColumns = """
        id, deck_id deckId, deck_title deckTitle, deck_lang deckLang, kind,
        total_count totalCount, correct_count correctCount, score, duration_ms durationMs,
        items_json, created_at createdAt
        """

    private func sessionObject(_ row: Row) throws -> Row {
        var session = row
        session["items"] = try decoded(row.str("items_json"), as: [Row].self)
        session.removeValue(forKey: "items_json")
        return session
    }

    func saveStudySession(_ input: Row) throws -> Row {
        let kind = input.str("kind"), deck = input.str("deckId")
        guard ["study","dictation","mock"].contains(kind), !deck.isEmpty,
              let items = input["items"] as? [Row], !items.isEmpty else { throw fail("没有可存档的练习") }
        let id = input["id"] as? String ?? UUID().uuidString
        let correct = items.filter { $0.str("status") == "perfect" }.count
        let score = input["score"] as? Int ?? Int((Double(correct * 100) / Double(items.count)).rounded())
        guard (0...100).contains(score) else { throw fail("分数超出范围") }
        return try sql.transaction {
            // Commit the last FSRS rating and its scorecard together, including a retry after a lost reply.
            var result = Row()
            if let rating = input["finalRating"] as? Row, kind == "study",
               try sql.count("SELECT count(*) FROM study_sessions WHERE id=?", [id]) == 0 {
                result = try applyRating(rating, now: epoch())
            }
            let existing = try sql.rows("SELECT title,lang FROM decks WHERE id=?", [deck]).first
            try sql.execute("""
                INSERT INTO study_sessions(id,deck_id,deck_title,deck_lang,kind,total_count,correct_count,score,
                  duration_ms,items_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING
                """, [id, deck, existing?.str("title") ?? input.str("deckTitle"), existing?.str("lang") ?? input.str("deckLang"),
                      kind, items.count, correct, score, max(0,input.int("durationMs")), try jsonString(items), epoch()])
            if let drill = input["drillType"] as? String {
                // A retried archive must never clear a newer round on the same deck.
                let key: Row = ["deckId":deck, "drillType":drill]
                if let progress = try getDictationProgress(key)["progress"] as? Row, progress.str("roundId") == id {
                    if let previous = progress["restore"] as? Row {
                        try sql.execute("UPDATE dictation_progress SET progress_json=? WHERE deck_id=? AND drill_type=?",
                                        [try jsonString(previous), deck, drill])
                    } else { _ = try resetDictationProgress(key) }
                }
            }
            let row = try sql.rows("SELECT " + Self.sessionColumns + " FROM study_sessions WHERE id=?", [id])[0]
            result["sessionId"] = id
            result["session"] = try sessionObject(row)
            return result
        }
    }

    func listStudySessions(_ input: Row) throws -> Row {
        let deck = input.str("deckId")
        let predicate = deck.isEmpty ? "" : " WHERE deck_id=?"
        let limit = max(1, min(500, input["limit"] as? Int ?? 30))
        var args: [Any] = deck.isEmpty ? [] : [deck]
        args += [limit, max(0, input.int("offset"))]
        let rows = try sql.rows("SELECT " + Self.sessionColumns + " FROM study_sessions" + predicate
            + " ORDER BY created_at DESC,rowid DESC LIMIT ? OFFSET ?", args)
        return ["sessions": try rows.map(sessionObject)]
    }

    private func progressKey(_ input: Row) throws -> [String] {
        let deck = input.str("deckId"), drill = input.str("drillType")
        guard !deck.isEmpty, ["word","conjugation","mock"].contains(drill) else { throw fail("听写范围无效") }
        return [deck, drill]
    }

    func getDictationProgress(_ input: Row) throws -> Row {
        let row = try sql.rows("SELECT progress_json FROM dictation_progress WHERE deck_id=? AND drill_type=?", progressKey(input)).first
        guard let row else { return ["progress": NSNull()] }
        return ["progress": try decoded(row.str("progress_json"), as: Row.self)]
    }

    func saveDictationProgress(_ input: Row) throws -> Row {
        let key = try progressKey(input)
        var progress = input
        let rating = progress.removeValue(forKey: "rating") as? Row
        return try sql.transaction {
            // Different drills can be edited within one clock tick. Preserve the serialized write order.
            let latest = try sql.count("SELECT max(json_extract(progress_json,'$.updatedAt')) FROM dictation_progress WHERE deck_id=?", [key[0]])
            progress["updatedAt"] = max(latest + 1, Int(Date().timeIntervalSince1970 * 1000))
            let previous = try getDictationProgress(input)["progress"] as? Row
            var result: Row = ["ok": true]
            if let rating {
                let alreadyRated = previous?.str("roundId") == input.str("roundId")
                    && (previous?["completedCardIds"] as? [String] ?? []).contains(rating.str("cardId"))
                if !alreadyRated { result = try applyRating(rating, now: epoch()) }
            }
            try sql.execute("INSERT OR REPLACE INTO dictation_progress VALUES(?,?,?)", key + [try jsonString(progress)])
            return result
        }
    }

    func resetDictationProgress(_ input: Row) throws -> Row {
        try sql.execute("DELETE FROM dictation_progress WHERE deck_id=? AND drill_type=?", progressKey(input))
        return ["ok": true]
    }
}
