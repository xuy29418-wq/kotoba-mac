import Foundation

func cardLanguage(_ choice: String, _ word: String) -> String {
    if ["en", "ja"].contains(choice) { return choice }
    let japanese = word.range(of: #"[\p{Hiragana}\p{Katakana}\p{Han}]"#, options: .regularExpression) != nil
    return !japanese && word.range(of: #"\p{Latin}"#, options: .regularExpression) != nil ? "en" : "ja"
}

extension Database {
    func insertDeck(_ id: String, title: String, group: String, lang: String, order: Int) throws {
        try sql.execute("INSERT OR IGNORE INTO decks(id,title,group_name,lang,sort_order) VALUES(?,?,?,?,?)",
                        [id, title, group, lang, order])
    }

    func saveDeck(_ input: Row) throws -> String {
        let id = input.str("id")
        let current = try sql.rows("SELECT * FROM decks WHERE id=?", [id]).first
        if !id.isEmpty && current == nil { throw fail("找不到词书") }
        let title = (input["title"] as? String ?? current?.str("title") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let group = (input["groupName"] as? String ?? current?.str("group_name") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let lang = input["lang"] as? String ?? current?.str("lang") ?? ""
        guard !title.isEmpty, ["ja","en"].contains(lang) else { throw fail("请填写词书名称和语言。") }
        let archived = input["archived"] as? Bool ?? current?.flag("archived") ?? false
        let pinned = input["pinned"] as? Bool ?? current?.flag("pinned") ?? false
        let args: [Any] = [title, group.isEmpty ? "我的词书" : group, lang, archived, pinned]
        if !id.isEmpty {
            try sql.execute("UPDATE decks SET title=?,group_name=?,lang=?,archived=?,pinned=? WHERE id=?", args + [id])
            return id
        }
        let newID = "deck-" + UUID().uuidString
        try sql.execute("INSERT INTO decks(title,group_name,lang,archived,pinned,id,sort_order) SELECT ?,?,?,?,?,?,coalesce(max(sort_order),0)+1 FROM decks", args + [newID])
        return newID
    }

    func removeDeck(_ id: String) throws -> Row {
        try sql.transaction {
            for table in ["anki_source_notes", "revlog"] {
                try sql.execute("DELETE FROM " + table + " WHERE card_id IN (SELECT id FROM cards WHERE deck_id=?)", [id])
            }
            try sql.execute("DELETE FROM chats WHERE id IN (SELECT 'card:'||id FROM cards WHERE deck_id=?)", [id])
            try sql.execute("DELETE FROM cards WHERE deck_id=?", [id])
            try sql.execute("DELETE FROM dictation_progress WHERE deck_id=?", [id])
            try sql.execute("DELETE FROM decks WHERE id=?", [id])
            try sql.execute("UPDATE settings SET value='all' WHERE key='activeDeckId' AND value=?", [id])
            return ["decks": try getDecksSummary()]
        }
    }

    func importDeck(_ args: Row) throws -> Row {
        guard let cards = args["cards"] as? [Row], !cards.isEmpty else { throw fail("请选择需要导入的词条") }
        return try sql.transaction {
            let id = try (args["deck"] as? Row).map(saveDeck) ?? args.str("deckId")
            for var card in cards {
                card.removeValue(forKey: "id")
                card["deckId"] = id
                _ = try mergeCard(card, origin: nil, inDeck: id)
            }
            return ["deckId": id, "saved": cards.count]
        }
    }

    func sharedDeck(_ id: String) throws -> Row {
        guard let deck = try getDecksSummary().first(where: { $0.str("id") == id }) else { throw fail("找不到词书") }
        let fields = ["lang", "word", "reading", "furigana", "pitch", "pos", "meaning", "variants", "cardType"]
        let cards = try sql.rows("SELECT * FROM cards WHERE deck_id=? ORDER BY freq_order,id", [id]).map { row -> Row in
            let item = try cardObject(row, now: epoch())
            var out = item.filter { fields.contains($0.key) }
            out["examples"] = (item["examples"] as? [Row] ?? []).map { $0.filter { !["audio", "audioUrl"].contains($0.key) } }
            return out
        }
        return ["format": "kotoba-deck", "version": 1, "deck": deck.filter { ["title","groupName","lang"].contains($0.key) }, "cards": cards]
    }
}
