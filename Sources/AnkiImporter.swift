import Foundation
import CryptoKit
import SQLite3

func safeFilename(_ name: String) -> Bool {
    !name.isEmpty && name != "." && name != ".." && !name.contains("/") && !name.contains("\\")
        && !name.utf8.contains(0)
}
func validateDestination(_ url: URL) throws {
    let fm = FileManager.default
    let home = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
    let protected = ["Library/Application Support/Anki2"]
    var cursor = url.standardizedFileURL
    var tail = [String]()
    while !fm.fileExists(atPath: cursor.path) && cursor.path != "/" {
        tail.append(cursor.lastPathComponent)
        cursor = cursor.deletingLastPathComponent()
    }
    var resolved = cursor.resolvingSymlinksInPath()
    for part in tail.reversed() {
        resolved.appendPathComponent(part)
    }
    let path = resolved.standardizedFileURL.path
    for relative in protected {
        let root = home.appendingPathComponent(relative).resolvingSymlinksInPath().standardizedFileURL.path
        if path == root || path.hasPrefix(root + "/") { throw fail("该位置属于受保护的资料目录") }
    }
}

enum AnkiImporter {
    static let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Anki2")
    static var profiles: [URL] {
        #if os(iOS)
        return []
        #else
        let urls = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? []
        return urls.filter { FileManager.default.fileExists(atPath: $0.appendingPathComponent("collection.anki2").path) }
                   .sorted { $0.lastPathComponent < $1.lastPathComponent }
        #endif
    }
    static var available: Bool { !profiles.isEmpty }
    static func mediaMap(at dir: URL) throws -> [String: String] {
        var map = [String: String]()
        guard FileManager.default.fileExists(atPath: dir.path) else { return map }
        let names = try FileManager.default.contentsOfDirectory(atPath: dir.path)
        map.reserveCapacity(names.count)
        for name in names {
            let normalized = name.utf8.allSatisfy { $0 < 128 } ? name : name.precomposedStringWithCanonicalMapping
            map[normalized] = name
        }
        return map
    }
    // Capture the DB and WAL as a pair. Retry if Anki commits or checkpoints while copying.
    static func snapshot(_ root: URL, into target: URL) throws {
        let fm = FileManager.default
        let files = ["collection.anki2", "collection.anki2-wal", "collection.anki2-shm"]
        func stamp(_ name: String) throws -> String {
            let path = root.appendingPathComponent(name).path
            guard fm.fileExists(atPath: path) else { return "" }
            let a = try fm.attributesOfItem(atPath: path)
            return
                "\(a[.systemFileNumber] ?? "")/\(a[.size] ?? "")/\((a[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0)"
        }
        for attempt in 0..<3 {
            let before = try files.prefix(2).map(stamp)
            do {
                for name in files {
                    let dest = target.appendingPathComponent(name)
                    if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
                    let src = root.appendingPathComponent(name)
                    if fm.fileExists(atPath: src.path) { try fm.copyItem(at: src, to: dest) }
                }
                if try files.prefix(2).map(stamp) == before { return }
            } catch { if attempt == 2 { throw error } }
        }
        throw fail("Anki 正在写入牌组，请稍后同步")
    }

    private static let tag = try! NSRegularExpression(pattern: "<[^>]*>")
    private static let exceptBold = try! NSRegularExpression(pattern: "<(?!/?b>)[^>]*>", options: .caseInsensitive)
    private static let ruby = try! NSRegularExpression(pattern: #"([一-龯々ヶ〆〇]+|[^\s\[\]ぁ-ゖ]+)\[([^\]]+)\]"#)
    private static func replace(_ regex: NSRegularExpression, _ s: String, _ replacement: String) -> String {
        regex.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: replacement)
    }
    static func stripHtml(_ s: String, bold: Bool = false) -> String {
        var t = s
        if t.utf8.contains(38) {
            for (from, to) in [
                ("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&amp;", "&"),
            ] {
                t = t.replacingOccurrences(of: from, with: to)
            }
        }
        if t.utf8.contains(60) { t = replace(bold ? exceptBold : tag, t, "") }
        if t.utf8.contains(92) {
            t = t.replacingOccurrences(of: "\\[", with: "[").replacingOccurrences(of: "\\]", with: "]")
        }
        guard let first = t.utf8.first, let last = t.utf8.last else { return "" }
        return first <= 32 || last <= 32 ? t.trimmingCharacters(in: .whitespacesAndNewlines) : t
    }
    static func furiganaToPlainKana(_ value: String) -> String {
        let text = stripHtml(value)
        let reading = text.utf8.contains(91) ? replace(ruby, text, "$2") : text
        return reading.utf8.contains(32) ? reading.replacingOccurrences(of: " ", with: "") : reading
    }
    struct Example: Encodable { let type: String, kanji: String, furigana: String, meaning: String, audio: String }
    private struct SourceNote { let id: Int64, deck: String, fields: String, layout: [String: Int] }
    private struct Card {
        let id: String, deck: String, type: String, word: String, reading: String, furigana: String, pitch: String
        let pos: String, meaning: String, variants: String, audio: String, examples: String, note: String, order: Int

    }
    private static func parse(_ source: SourceNote, media: [String: String], encoder: JSONEncoder) throws -> Card {
        let parts = source.fields.utf8.split(separator: 31, omittingEmptySubsequences: false)
        func field(_ name: String, bold: Bool = false) -> String {
            guard let i = source.layout[name], i >= 0, i < parts.count else { return "" }
            return stripHtml(String(decoding: parts[i], as: UTF8.self), bold: bold)
        }
        func audio(_ name: String) -> String {
            let raw = field(name)
            guard let mark = raw.range(of: "[sound:"), let end = raw[mark.upperBound...].firstIndex(of: "]") else {
                return ""
            }
            var file = String(raw[mark.upperBound..<end])
            if file.utf8.contains(92) { file = file.replacingOccurrences(of: "\\_", with: "_") }
            return media[file] ?? ""
        }
        let grammar = source.layout["GrammarPattern"] != nil
        let pattern = field(grammar ? "GrammarPattern" : "VocabKanji")
        let ordered = source.layout.sorted { $0.value < $1.value }.map { $0.key }
        func first(_ names: [String]) -> String {
            names.lazy.map { field($0) }.first(where: { !$0.isEmpty }) ?? ""
        }
        let word = (grammar && pattern.isEmpty ? field("FrontSentence") : pattern)
        let fallbackWord = first(["Word", "Expression", "Front"] + Array(ordered.prefix(1))).replacingOccurrences(of: #"\[sound:[^\]]+\]"#, with: "", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
        let furigana = field(grammar ? "ReadingFurigana" : "VocabFurigana", bold: grammar)
        var reading = furiganaToPlainKana(furigana)
        if reading.isEmpty || reading.utf8.allSatisfy({ $0 < 128 }) {
            if !reading.isEmpty,
                let kana = reading.applyingTransform(.latinToKatakana, reverse: false)?.applyingTransform(
                    .hiraganaToKatakana, reverse: true)
            {
                reading = kana
            }
            if reading.isEmpty { reading = word.applyingTransform(.hiraganaToKatakana, reverse: true) ?? word }
        }
        if pattern.isEmpty && !grammar { reading = first(["IPA", "Reading", "Pronunciation", "Kana"]) }
        var examples = [Example]()
        let sound = ([grammar ? "AudioFile" : "VocabAudio"] + ordered).lazy.map(audio).first(where: { !$0.isEmpty }) ?? ""
        let note = grammar ? field("ExplanationChinese") : ""
        if grammar {
            let back = field("BackSentence")
            examples.append(
                Example(
                    type: "例", kanji: back.isEmpty ? field("FrontSentence") : back, furigana: furigana,
                    meaning: field("Translation"), audio: sound))
        } else {
            for i in 1...4 {
                let sentence = field("SentKanji\(i)")
                if !sentence.isEmpty {
                    examples.append(
                        Example(
                            type: field("SentType\(i)"), kanji: sentence,
                            furigana: field("SentFurigana\(i)", bold: true), meaning: field("SentDefSC\(i)"),
                            audio: audio("SentAudio\(i)")))
                }
            }
        }
        let meaning = field(grammar ? "ChineseMeaning" : "VocabDefSC")
        return Card(
            id: "anki-\(source.id)", deck: source.deck, type: grammar ? "grammar" : "vocab", word: word.isEmpty ? fallbackWord : word,
            reading: reading, furigana: furigana,
            pitch: field("VocabPitch"),
            pos: grammar
                ? [field("LessonInfo"), field("GrammarFormation")].filter { !$0.isEmpty }.joined(separator: " · ")
                : field("VocabPoS"),
            meaning: meaning.isEmpty ? (note.isEmpty ? first(["Meaning","Definition","Back"] + Array(ordered.dropFirst().prefix(1))) : note) : meaning, variants: field("VocabPlus"), audio: sound,
            examples: String(decoding: try encoder.encode(examples), as: UTF8.self), note: note,
            order: Int(field(grammar ? "LineNumber" : "Order")) ?? 999999)
    }
    static func reader(_ file: URL) throws -> SQL {
        let reader = try SQL(path: file.path, readOnly: true)
        guard
            sqlite3_create_collation_v2(
                reader.db, "unicase", SQLITE_UTF8, nil,
                { _, n, a, m, b in
                    let left = String(decoding: UnsafeRawBufferPointer(start: a, count: Int(n)), as: UTF8.self)
                        .lowercased()
                    let right = String(decoding: UnsafeRawBufferPointer(start: b, count: Int(m)), as: UTF8.self)
                        .lowercased()
                    return left == right ? 0 : left < right ? -1 : 1
                }, nil) == SQLITE_OK
        else { throw reader.error }
        try reader.script("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON")
        return reader
    }

    static func deckNames(_ db: SQL) throws -> [Row] {
        if try db.count("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='decks'") > 0 {
            return try db.rows("SELECT id,name FROM decks ORDER BY name")
        }
        let legacy = try decoded(db.rows("SELECT decks FROM col").first?.str("decks") ?? "{}", as: [String: Row].self)
        return legacy.values.sorted { $0.str("name") < $1.str("name") }
    }

    static func parsed(_ db: SQL, deck: Int, media: [String:String]) throws -> [Row] {
        var layouts = [Int: [String:Int]]()
        let modern = try db.count("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='fields'") > 0
        if !modern {
            let models = try decoded(db.rows("SELECT models FROM col").first?.str("models") ?? "{}", as: [String:Row].self)
            for (id, model) in models {
                if let mid = Int(id) {
                    var layout = [String:Int]()
                    for f in model["flds"] as? [Row] ?? [] { layout[f.str("name")] = f.int("ord") }
                    layouts[mid] = layout
                }
            }
        }
        let encoder = JSONEncoder()
        return try db.rows("SELECT DISTINCT n.id,n.mid,n.flds FROM cards c JOIN notes n ON n.id=c.nid WHERE c.did=? ORDER BY n.id", [deck]).compactMap { note in
            let mid = note.int("mid")
            if modern, layouts[mid] == nil {
                var layout = [String:Int]()
                for f in try db.rows("SELECT name,ord FROM fields WHERE ntid=? ORDER BY ord", [mid]) { layout[f.str("name")] = f.int("ord") }
                layouts[mid] = layout
            }
            let c = try parse(SourceNote(id:Int64(note.int("id")), deck:"", fields:note.str("flds"), layout:layouts[mid] ?? [:]), media:media, encoder:encoder)
            guard !c.word.isEmpty else { return nil }
            return ["sourceID":c.id,"cardType":c.type,"word":c.word,"reading":c.reading,"lang":cardLanguage("", c.word),
                    "furigana":c.furigana,"pitch":c.pitch,"pos":c.pos,"meaning":c.meaning,"variants":c.variants,"audioFile":c.audio,
                    "examples":try decoded(c.examples, as:[Row].self),"note":c.note,"freqOrder":c.order]
        }
    }

    static func withSnapshot<T>(_ profile: URL, _ body: (SQL) throws -> T) throws -> T {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmp) }
        try snapshot(profile, into: tmp)
        return try body(reader(tmp.appendingPathComponent("collection.anki2")))
    }

    static func catalog() throws -> [Row] {
        try profiles.flatMap { profile in
            try withSnapshot(profile) { db in
                try deckNames(db).map { d in ["profile":profile.lastPathComponent,"id":d.int("id"),
                                             "title":d.str("name").replacingOccurrences(of:"\u{1f}",with:"::")] }
            }
        }
    }

    static func sync(_ store: Database, source: URL, selected: [Int]) throws -> Row {
        let namespace = digest(source.lastPathComponent)
        let media = try mediaMap(at: source.appendingPathComponent("collection.media")).mapValues { "profile:" + namespace + ":" + $0 }
        return try withSnapshot(source) { db in
            try store.sql.transaction {
                var imported = 0, updated = 0
                for deck in try deckNames(db) where selected.contains(deck.int("id")) {
                    let id = "anki-" + namespace + "-" + String(deck.int("id"))
                    let cards = try parsed(db, deck: deck.int("id"), media: media)
                    try store.insertDeck(id, title: deck.str("name").replacingOccurrences(of:"\u{1f}",with:"::"), group:"Anki", lang:cards.first?.str("lang") ?? "ja", order:100)
                    for var card in cards {
                        let legacyID = card.str("sourceID")
                        var cardID = id + "-" + legacyID
                        if let old = try? store.rawCard(legacyID), old.str("word") == card.str("word") { cardID = legacyID }
                        let old = try? store.rawCard(cardID)
                        if old != nil { updated += 1 } else { imported += 1 }
                        if let old, old.flag("user_edited") { continue }
                        let original = card.str("note")
                        if let old, let baseline = try store.sql.rows("SELECT original_note FROM anki_source_notes WHERE card_id=?", [cardID]).first,
                           old.str("note") != baseline.str("original_note") { card["note"] = old.str("note") }

                        card["id"] = cardID
                        card["deckId"] = old?.str("deck_id") ?? id
                        _ = try store.mergeCard(card, origin:nil, inDeck:id)
                        try store.sql.execute("UPDATE cards SET user_edited=0 WHERE id=?", [cardID])
                        if card.str("cardType") == "grammar" {
                            try store.sql.execute("INSERT OR REPLACE INTO anki_source_notes VALUES(?,?)", [cardID,original])
                        }
                    }
                }
                return ["imported":imported, "updated":updated, "decks":try store.getDecksSummary()]
            }
        }
    }
}
