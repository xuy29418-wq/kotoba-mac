import Foundation
import UniformTypeIdentifiers
import CryptoKit
import ImageIO

@_silgen_name("ZSTD_decompressBound") private func zstdBound(_ src: UnsafeRawPointer?, _ count: Int) -> UInt64
@_silgen_name("ZSTD_decompress") private func zstdDecode(_ dest: UnsafeMutableRawPointer?, _ size: Int, _ src: UnsafeRawPointer?, _ count: Int) -> UInt

enum DeckFiles {
    static let structured = ["csv","tsv","json","apkg"]
    static let materials = ["png","jpg","jpeg","heic","webp","epub","docx","pdf","txt","md"]

    static func decodedFrame(_ data: Data, limit: Int) throws -> Data {
        try data.withUnsafeBytes { src in
            let bound = zstdBound(src.baseAddress, src.count)
            guard bound <= UInt64(limit) else { throw fail("Anki 分卷过大或文件已损坏") }
            var out = Data(count: Int(bound))
            let actual = out.withUnsafeMutableBytes { zstdDecode($0.baseAddress, $0.count, src.baseAddress, src.count) }
            guard actual <= bound else { throw fail("无法解压 Anki 数据") }
            out.count = Int(actual)
            return out
        }
    }

    // Anki's MediaEntries protobuf needs only length-delimited fields and varints.
    static func mediaFields(_ data: Data) throws -> [(Int,Data)] {
        var i = 0
        func number() throws -> Int {
            var n = 0
            for shift in stride(from: 0, through: 56, by: 7) {
                guard i < data.count else { break }
                let b = Int(data[i]); i += 1
                n |= (b & 127) << shift
                if b < 128 { return n }
            }
            throw fail("媒体索引整数无效")
        }
        var result = [(Int,Data)]()
        while i < data.count {
            let tag = try number()
            switch tag % 8 {
            case 0: _ = try number()
            case 2:
                let len = try number()
                guard len <= data.count - i else { throw fail("媒体索引不完整") }
                result.append((tag / 8, data.subdata(in: i..<i+len)))
                i += len
            default: throw fail("不支持的媒体索引字段")
            }
        }
        return result
    }

    static func apkg(_ file: URL, staging: URL) throws -> [Row] {
        let archive = try DocumentArchive(file)
        let entries = archive.names
        guard let name = ["collection.anki21b","collection.anki21","collection.anki2"].first(where: entries.contains)
        else { throw fail("词书包缺少 Anki 数据库") }
        let modern = name.hasSuffix("b")
        func member(_ key: String, limit: Int) throws -> Data {
            guard entries.contains(key) else { throw fail("词书包缺少媒体文件") }
            let data = try archive.read(key, limit:limit)
            return try modern ? decodedFrame(data, limit:limit) : data
        }
        let tmp = staging.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: staging, withIntermediateDirectories:true)
        try member(name, limit:256_000_000).write(to: tmp)
        defer { try? FileManager.default.removeItem(at: tmp) }
        var archiveMedia = [String:String]()
        if entries.contains("media") {
            let index = try member("media", limit:8_000_000)
            if modern {
                for (i, field) in try mediaFields(index).filter({ $0.0 == 1 }).enumerated() {
                    if let f = try mediaFields(field.1).first(where: { $0.0 == 1 }) {
                        archiveMedia[String(i)] = String(decoding:f.1, as:UTF8.self)
                    }
                }
            } else { archiveMedia = try JSONDecoder().decode([String:String].self, from:index) }
        }
        var map = [String:String](), total = 0
        for (index, filename) in archiveMedia {
            let ext = (filename as NSString).pathExtension.lowercased()
            guard ["mp3","m4a","wav","ogg","aac","flac","opus"].contains(ext),
                  safeFilename(filename), Int(index).map(String.init) == index else { continue }
            let bytes = try member(index, limit:24_000_000)
            total += bytes.count
            guard total <= 1_000_000_000 else { throw fail("媒体总量过大，请分卷导入") }
            let hash = SHA256.hash(data:bytes).map { String(format:"%02x",$0) }.joined()
            let key = "anki-" + hash + "." + ext
            try bytes.write(to: staging.appendingPathComponent(key), options:.atomic)
            map[filename] = "cache:" + key
        }
        let db = try AnkiImporter.reader(tmp)
        return try AnkiImporter.deckNames(db).flatMap { try AnkiImporter.parsed(db, deck:$0.int("id"), media:map) }
    }

    static func csv(_ raw: String, separator: Character) throws -> [[String]] {
        let text = raw.trimmingCharacters(in: CharacterSet(charactersIn:"\u{feff}")).replacingOccurrences(of:"\r\n", with:"\n").replacingOccurrences(of:"\r", with:"\n")
        var rows = [[String]](), row = [String](), cell = "", quoted = false, afterQuote = false
        var it = text.makeIterator()
        while let c = it.next() {
            if quoted {
                if c == "\"" { quoted = false; afterQuote = true } else { cell.append(c) }
            } else if afterQuote && c == "\"" {
                cell.append(c); quoted = true; afterQuote = false
            } else if c == separator || c == "\n" {
                row.append(cell); cell = ""; afterQuote = false
                if c == "\n" { if row.contains(where:{ !$0.isEmpty }) { rows.append(row) }; row = [] }
            } else if c == "\"" && cell.isEmpty && !afterQuote { quoted = true }
            else {
                guard !afterQuote else { throw fail("引号后的分隔符无效") }
                cell.append(c)
            }
        }
        guard !quoted else { throw fail("CSV 引号未闭合") }
        row.append(cell)
        if row.contains(where:{ !$0.isEmpty }) { rows.append(row) }
        return rows
    }

    static func jpeg(_ url: URL, maxPixels: Int) throws -> Data {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                        kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceThumbnailMaxPixelSize: maxPixels]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        else { throw fail("无法读取图片") }
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
        else { throw fail("无法转换图片") }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { throw fail("无法转换图片") }
        return data as Data
    }

    static func read(_ url: URL, vision: Bool, staging: URL) throws -> Row {
        let ext = url.pathExtension.lowercased()
        guard (try url.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0) <= 300_000_000 else { throw fail("文件过大，请分卷导入") }
        var result: Row = ["name":url.deletingPathExtension().lastPathComponent]
        switch ext {
        case "apkg": result["cards"] = try apkg(url, staging: staging)
        case "csv", "tsv":
            result["rows"] = try csv(String(contentsOf:url, encoding:.utf8), separator:ext == "tsv" ? "\t" : ",")
        case "json":
            let obj = try JSONSerialization.jsonObject(with:Data(contentsOf:url))
            let pack = obj as? Row ?? [:]
            guard let rows = (obj as? [Row]) ?? (pack["cards"] as? [Row]) else { throw fail("缺少 cards 词条数组") }
            func vocabulary(_ input: Row) throws -> Row {
                var c = input.filter { ["word","reading","meaning","lang","furigana","pitch","pos","variants","examples","cardType"].contains($0.key) }
                if let ex = input["examples_json"] as? String { c["examples"] = try decoded(ex, as:[Row].self) }
                c["examples"] = (c["examples"] as? [Row] ?? []).map { $0.filter { !["audio","audioUrl"].contains($0.key) } }
                return c
            }
            if let decks = pack["decks"] as? [Row] {
                let grouped = Dictionary(grouping:rows, by:{ $0.str("deck_id") })
                result["books"] = try decks.map { deck -> Row in
                    ["name":deck.str("title"), "deck":["lang":deck.str("lang"), "groupName":deck.str("group_name")],
                     "cards":try (grouped[deck.str("id")] ?? []).map(vocabulary)]
                }
            } else { result["cards"] = try rows.map(vocabulary) }
            if let deck = pack["deck"] as? Row {
                result["deck"] = deck
                let title = deck.str("title").trimmingCharacters(in: .whitespacesAndNewlines)
                if !title.isEmpty { result["name"] = title }
            }
        default:
            guard materials.contains(ext) else { throw fail("不支持此文件格式") }
            if vision && ["png","jpg","jpeg","heic","webp"].contains(ext) {
                result["image"] = "data:image/jpeg;base64," + (try jpeg(url, maxPixels: 1800)).base64EncodedString()
            } else {
                let book = try Importers.read(url)
                result["pages"] = (book["chapters"] as? [Row] ?? []).map { ($0["paragraphs"] as? [String] ?? []).joined(separator:"\n") }
            }
        }
        return result
    }
}
