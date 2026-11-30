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
        let title = input.str("title").trimmingCharacters(in: .whitespacesAndNewlines)
        let group = input.str("groupName").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, ["ja", "en"].contains(input.str("lang")) else { throw fail("请填写词书名称和语言。") }
        let args: [Any] = [title, group.isEmpty ? "我的词书" : group, input.str("lang")]
        let id = input.str("id")
        if !id.isEmpty {
            guard try sql.count("SELECT count(*) FROM decks WHERE id=?", [id]) == 1 else { throw fail("找不到词书") }
            try sql.execute("UPDATE decks SET title=?,group_name=?,lang=? WHERE id=?", args + [id])
            return id
        }
        let newID = "deck-" + UUID().uuidString
        try sql.execute("INSERT INTO decks(title,group_name,lang,id,sort_order) SELECT ?,?,?,?,coalesce(max(sort_order),0)+1 FROM decks", args + [newID])
        return newID
    }

    func removeDeck(_ id: String) throws -> Row {
        try sql.transaction {
            for table in ["anki_source_notes", "revlog"] {
                try sql.execute("DELETE FROM " + table + " WHERE card_id IN (SELECT id FROM cards WHERE deck_id=?)", [id])
            }
            try sql.execute("DELETE FROM chats WHERE id IN (SELECT 'card:'||id FROM cards WHERE deck_id=?)", [id])
            try sql.execute("DELETE FROM cards WHERE deck_id=?", [id])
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
