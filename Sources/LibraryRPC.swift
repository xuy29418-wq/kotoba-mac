import Foundation

/// Serializes access to the same library, scheduler and import pipeline on both Apple hosts.
final class LibraryRPC {
    let store: Database
    let providers: Providers
    let staging: URL
    let testing: Bool
    let seedExamples: Bool
    private let worker = DispatchQueue(label: "org.kotoba.library", qos: .userInitiated)
    @MainActor private var extractionTasks = [String: Task<[Row], Error>]()

    init(store: Database, staging: URL, testing: Bool, seedExamples: Bool) throws {
        self.store = store
        self.staging = staging
        self.testing = testing
        self.seedExamples = seedExamples
        providers = try Providers(directory: store.directory, qa: testing)
    }

    func background<T>(_ body: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            worker.async { continuation.resume(with: Result { try body() }) }
        }
    }
    func imported(_ url: URL) throws -> Row {
        var book = try Importers.read(url)
        let originals = store.directory.appendingPathComponent("originals")
        let filename = book.str("id") + "." + url.pathExtension.lowercased()
        let destination = originals.appendingPathComponent(filename)
        try validateDestination(destination)
        try FileManager.default.createDirectory(at: originals, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: destination.path) {
            try FileManager.default.copyItem(at: url, to: destination)
        }
        book["originalFile"] = filename
        return try store.saveBook(book)
    }
    private func databaseRPC(_ method: String, _ a: Row) throws -> Row {
        switch method {
        case "bootstrap":
            let empty = try store.sql.count("SELECT count(*) FROM decks") == 0
            var result = try store.bootstrap(seedExamples: seedExamples)
            result["wasEmpty"] = empty
            result["providers"] = providers.status
            return result
        case "getStudyQueue":
            return try store.getStudyQueue(deckId: a.str("deckId"), mode: a.str("mode"), extraNew: a.int("extraNew"))
        case "rateCard": return try store.rateCard(a)
        case "undoReview": return try store.undoReview(deckId:a.str("deckId"), mode:a.str("mode"), reopenSessionId:a.str("reopenSessionId"))
        case "searchCards": return try store.searchCards(a)
        case "saveCard":
            guard var card = a["card"] as? Row else { throw fail("缺少卡片") }
            if let origin = a["origin"] { card["origin"] = origin }
            return try store.saveCard(card)
        case "batchSaveCards":
            guard let cards = a["cards"] as? [Row] else { throw fail("缺少卡片列表") }
            return try store.batchSaveCards(cards, origin: a["origin"] as? Row)
        case "updateCardMeta": return try store.updateCardMeta(a)
        case "deleteCard": return try store.deleteCard(a.str("cardId"))
        case "saveSettings": return try store.saveSettings(a["settings"] as? Row ?? [:])
        case "getAnalytics": return try store.getAnalytics(a.str("deckId"))
        case "saveStudySession": return try store.saveStudySession(a)
        case "listStudySessions": return try store.listStudySessions(a)
        case "deleteStudySession":
            try store.sql.execute("DELETE FROM study_sessions WHERE id=?", [a.str("id")])
            return ["ok":true]
        case "getDictationProgress": return try store.getDictationProgress(a)
        case "saveDictationProgress": return try store.saveDictationProgress(a)
        case "resetDictationProgress": return try store.resetDictationProgress(a)
        case "saveDeck": return ["deckId":try store.saveDeck(a)]
        case "deleteDeck": return try store.removeDeck(a.str("id"))
        case "importDeck":
            // Only media belonging to selected rows are promoted from temporary storage.
            let audio = (a["cards"] as? [Row] ?? []).flatMap { c in
                [c.str("audioFile")] + (c["examples"] as? [Row] ?? []).map { $0.str("audio") }
            }
            var added = [URL]()
            do {
                for ref in Set(audio) where ref.hasPrefix("cache:anki-") {
                    let name = String(ref.dropFirst(6))
                    guard safeFilename(name) else { throw fail("音频名无效") }
                    let target = store.cacheDir.appendingPathComponent(name)
                    try validateDestination(target)
                    if !FileManager.default.fileExists(atPath:target.path) {
                        try FileManager.default.createDirectory(at:store.cacheDir, withIntermediateDirectories:true)
                        try FileManager.default.copyItem(at:staging.appendingPathComponent(name), to:target)
                        added.append(target)
                    }
                }
                return try store.importDeck(a)
            } catch {
                for file in added { try? FileManager.default.removeItem(at:file) }
                throw error
            }
        case "listAnki":
            return ["decks":!testing ? try AnkiImporter.catalog() : []]
        case "syncAnki":
            guard !testing, let profile = AnkiImporter.profiles.first(where: { $0.lastPathComponent == a.str("profile") }),
                  let ids = a["ids"] as? [Int], !ids.isEmpty else { throw fail("请选择配置与牌组") }
            return try AnkiImporter.sync(store, source:profile, selected:ids)
        case "listBooks": return ["books": try store.listBooks()]
        case "getBook": return ["book": try store.getBook(a.str("bookId"))]
        case "saveBookProgress": return try store.saveBookProgress(a)
        case "deleteBook": return try store.deleteBook(a.str("bookId"))
        case "getChat": return ["messages": try store.getChat(a["chatId"] as? String ?? "global")]
        case "saveChat":
            guard let messages = a["messages"] as? [Row] else { throw fail("缺少对话内容") }
            return try store.saveChat(a["chatId"] as? String ?? "global", messages: messages)
        case "importText":
            let text = a.str("text")
            let title = a.str("title").isEmpty ? "粘贴的文本" : a.str("title")
            let chapters = Importers.markdownChapters(text, title: title)
            guard !chapters.isEmpty else { throw fail("正文为空") }
            return [
                "book": try store.saveBook([
                    "title": title, "format": "txt", "chapters": chapters,
                ])
            ]
        case "lookup":
            let term = a.str("text").trimmingCharacters(in: .whitespacesAndNewlines)
            var result = Providers.dictionary(term)
            result["localMatches"] = try store.lookupLocal(term: term, lemmas: result["lemmas"] as? [String] ?? [])
            return result
        case "qaStudyHistory":
            guard testing else { throw fail("测试入口未启用") }
            try store.insertDeck("qa-history", title:"晨读笔记", group:"我的词书", lang:"en", order:40)
            var ids = [String]()
            for var card in StarterDeck.cards("en") {
                card["deckId"] = "qa-history"
                ids.append(try store.mergeCard(card, origin:nil, inDeck:"qa-history").str("id"))
            }
            for day in stride(from:77, through:0, by:-1) where day % 5 != 2 {
                for j in 0..<(day % 4 + 1) {
                    let now = epoch() - Int64(day * 86400 + j * 30)
                    _ = try store.rateCard(["cardId":ids[(day+j)%ids.count], "rating":day % 7 == 4 ? 2 : 3, "durationMs":2800 + day*14], now:now)
                }
            }
            return ["ok":true]
        case "qaSeed":
            guard testing else { throw fail("测试入口未启用") }
            let cards = a["cards"] as? [Row] ?? StarterDeck.cards("en").map { $0.merging(["deckId":"qa-en"]) { _, new in new } }
            for id in Set(cards.map { $0.str("deckId") }) {
                let lang = cards.first(where: { $0.str("deckId") == id }).map { cardLanguage($0.str("lang"),$0.str("word")) } ?? "ja"
                let title = id == "qa-en" ? "Kotoba 英语体验词书" : id == "qa-ja" ? "Kotoba 日语体验词书" : "日语听写练习"
                try store.insertDeck(id, title:title, group:"体验词书", lang:lang, order:id == "qa-ja" ? 0 : 1)
            }
            return try store.sql.transaction {
                let saved = try cards.map { try store.mergeCard($0, origin:nil, inDeck:$0.str("deckId")) }
                return ["cards":saved,"count":saved.count]
            }
        default: throw fail("未知模块接口：\(method)")
        }
    }

    func readDecks(_ urls: [URL], vision: Bool) async throws -> Row {
        try await background { ["files": try urls.map { try DeckFiles.read($0, vision: vision, staging: self.staging) }] }
    }

    func importBooks(_ selected: [URL], folder: Bool) async throws -> Row {
        return try await background {
            let urls = try folder ? selected.flatMap(Importers.files) : selected
            var books = [Row]()
            var errors = [String]()
            for url in urls {
                do { books.append(try self.imported(url)) } catch {
                    errors.append(url.lastPathComponent + "：" + error.localizedDescription)
                }
            }
            return ["books": books, "errors": errors] as Row
        }
    }

    func export(_ url: URL, deckID: String? = nil, tsv: Bool = false) async throws {
        try await background {
            try validateDestination(url)
            if let deckID {
                try jsonData(self.store.sharedDeck(deckID)).write(to: url, options: .atomic)
                return
            }
            let data: Data
            if tsv {
                let fields = ["word", "reading", "meaning", "deck_id", "pitch", "pos", "note"]
                let rows = try self.store.sql.rows(
                    "SELECT " + fields.joined(separator: ",") + " FROM cards ORDER BY deck_id,freq_order,id")
                func cell(_ value: String) -> String {
                    let s = value.components(separatedBy: .newlines.union(CharacterSet(charactersIn: "\t"))).joined(
                        separator: " ")
                    return s.first.map { "=+-@".contains($0) } == true ? "'" + s : s
                }
                let lines =
                    [fields.joined(separator: "\t")]
                    + rows.map { r in fields.map { cell(r.str($0)) }.joined(separator: "\t") }
                data = Data(lines.joined(separator: "\n").utf8)
            } else {
                data = try self.store.sql.transaction {
                    try jsonData(self.store.backupSnapshot())
                }
            }
            try data.write(to: url, options: .atomic)
        }
    }

    func restoreBackup(_ url: URL) async throws -> Row {
        try await background {
            let data = try Data(contentsOf: url)
            guard let snapshot = (try? JSONSerialization.jsonObject(with: data)) as? Row else {
                throw fail("备份无效，请选择完整的 Kotoba JSON 备份")
            }
            return try self.store.restoreBackup(snapshot)
        }
    }

    @MainActor func dispatch(_ method: String, _ a: Row) async throws -> Row {
        if let result = try await providers.handle(method, a, cacheDir:store.cacheDir) { return result }
        switch method {
        case "cancelExtraction":
            extractionTasks.removeValue(forKey:a.str("id"))?.cancel()
            return ["cancelled":true]
        case "extractBatch":
            let id = a.str("id")
            let task = Task { try await providers.extractDeck(text:a.str("text"), images:a["images"] as? [String] ?? [], lang:a.str("lang")) }
            extractionTasks[id]?.cancel()
            extractionTasks[id] = task
            defer { if extractionTasks[id] == task { extractionTasks.removeValue(forKey:id) } }
            return ["cards":try await task.value]
        case "readDeckFile":
            return try await background { [staging] in
                let name = a.str("name")
                let bytes = a.str("bytes")
                guard safeFilename(name), bytes.utf8.count <= 135_000_000, let data = Data(base64Encoded: bytes)
                else { throw fail("文件过大或格式无效") }
                let ext = (name as NSString).pathExtension
                let target = staging.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext)
                try FileManager.default.createDirectory(at: staging, withIntermediateDirectories: true)
                defer { try? FileManager.default.removeItem(at: target) }
                try data.write(to: target)
                var item = try DeckFiles.read(target, vision: a.flag("vision"), staging: staging)
                item["name"] = (name as NSString).deletingPathExtension
                return ["files": [item]]
            }
        case "chat":
            let text = try await providers.chat(a)
            if let id = a["chatId"] as? String {
                try await background {
                    let messages =
                        try self.store.getChat(id) + [
                            ["role": "user", "content": a.str("question")], ["role": "assistant", "content": text],
                        ]
                    _ = try self.store.saveChat(id, messages: messages)
                }
            }
            return ["text": text]
        default: return try await background { try self.databaseRPC(method, a) }
        }
    }
}
