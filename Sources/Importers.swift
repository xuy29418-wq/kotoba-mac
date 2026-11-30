import AppKit
import Foundation
import PDFKit
import Vision

final class XMLCollector: NSObject, XMLParserDelegate {
    var text = "", title = "", titleDepth = 0, hiddenDepth = 0
    var elements: [(String, [String: String])] = []
    func parser(
        _ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?,
        attributes attrs: [String: String]
    ) {
        let local = name.split(separator: ":").last.map(String.init) ?? name
        if ["item", "itemref", "rootfile"].contains(local) { elements.append((local, attrs)) }
        if ["script", "style", "rp"].contains(local) || hiddenDepth > 0 { hiddenDepth += 1 }
        if hiddenDepth == 0 && local == "rt" { text += "[" }
        if local == "title" { titleDepth += 1 }
        if ["p", "h1", "h2", "h3", "div", "br", "li"].contains(local) { text += "\n" }
    }
    func parser(_ parser: XMLParser, foundCharacters string: String) {
        if titleDepth > 0 { title += string }
        if hiddenDepth == 0 && titleDepth == 0 { text += string }
    }
    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
        let local = name.split(separator: ":").last.map(String.init) ?? name
        if hiddenDepth == 0 && local == "rt" { text += "]" }
        if hiddenDepth > 0 { hiddenDepth -= 1 }
        if local == "title" { titleDepth = max(0, titleDepth - 1) }
        if ["p", "h1", "h2", "h3", "div", "li"].contains(local) { text += "\n" }
    }
    static func parse(_ data: Data) throws -> XMLCollector {
        let collector = XMLCollector()
        let parser = XMLParser(data: data)
        parser.shouldResolveExternalEntities = false
        parser.delegate = collector
        guard parser.parse() else { throw fail("文件的 XML 结构无法解析，请尝试导出为标准 EPUB、DOCX 或纯文本。") }
        return collector
    }
}
final class Importers {
    static let extensions = [
        "epub", "docx", "pdf", "md", "markdown", "txt", "png", "jpeg", "jpg", "tiff", "heic", "webp",
    ]
    static func files(in root: URL) throws -> [URL] {
        guard
            let paths = FileManager.default.enumerator(
                at: root, includingPropertiesForKeys: [.isRegularFileKey],
                options: [.skipsHiddenFiles, .skipsPackageDescendants])
        else { throw fail("无法读取文件夹") }
        var urls = [URL]()
        for case let url as URL in paths where extensions.contains(url.pathExtension.lowercased()) {
            if try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true { urls.append(url) }
            guard urls.count <= 300 else { throw fail("请选择不超过 300 个文件的资料目录") }
        }
        return urls.sorted { $0.path < $1.path }
    }

    static func process(_ executable: String, _ arguments: [String], limit: Int = 16_000_000) throws -> Data {
        let p = Process()
        let out = Pipe()
        p.executableURL = URL(fileURLWithPath: executable)
        p.arguments = arguments
        p.standardInput = FileHandle.nullDevice
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        try p.run()
        var data = Data()
        while true {
            let chunk = out.fileHandleForReading.readData(ofLength: 65536)
            if chunk.isEmpty { break }
            data.append(chunk)
            if data.count > limit {
                p.terminate()
                throw fail("解压后的内容超过安全读取上限。")
            }
        }
        p.waitUntilExit()
        guard p.terminationStatus == 0 else { throw fail("无法读取压缩文件；它可能已损坏、加密或不受支持。") }
        return data
    }
    static func archiveEntries(_ url: URL) throws -> [String] {
        let list = try process("/usr/bin/unzip", ["-Z1", url.path], limit: 2_000_000)
        let entries = String(decoding: list, as: UTF8.self).split(separator: "\n").map(String.init)
        guard entries.count < 10000 else { throw fail("压缩文件包含过多条目。") }
        guard
            entries.allSatisfy({
                !$0.hasPrefix("/") && !$0.split(separator: "/").contains("..")
                    && $0.rangeOfCharacter(from: CharacterSet(charactersIn: "*?[]\\")) == nil
            })
        else { throw fail("压缩文件包含不安全的路径。") }
        return entries
    }
    static func entry(_ path: String, in url: URL, entries: [String]) throws -> Data {
        guard entries.contains(path) else { throw fail("文档缺少所需内容：\(path)") }
        return try process("/usr/bin/unzip", ["-p", url.path, path])
    }
    static func paragraphs(_ text: String) -> [String] {
        text.replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n").map {
            $0.trimmingCharacters(in: .whitespacesAndNewlines)
        }.filter { !$0.isEmpty }
    }
    static func chapter(_ title: String, _ text: String, page: Int? = nil) -> [String: Any] {
        var c: [String: Any] = ["title": title, "paragraphs": paragraphs(text)]
        if let page { c["page"] = page }
        return c
    }
    static func ocr(_ image: CGImage) throws -> String {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["ja-JP", "en-US", "zh-Hans"]
        request.usesLanguageCorrection = true
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }
    static func read(_ url: URL) throws -> [String: Any] {
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size < 100_000_000 else { throw fail("单个文件暂限 100 MB。") }
        let ext = url.pathExtension.lowercased()
        let name = url.deletingPathExtension().lastPathComponent
        var chapters: [[String: Any]] = []
        var usedOCR = false
        switch ext {
        case "epub":
            let entries = try archiveEntries(url)
            if entries.contains("META-INF/encryption.xml") { throw fail("这本 EPUB 含加密资源，当前版本不支持。请使用可正常导出的非加密版本。") }
            let container = try XMLCollector.parse(entry("META-INF/container.xml", in: url, entries: entries))
            guard let path = container.elements.first(where: { $0.0 == "rootfile" })?.1["full-path"] else {
                throw fail("EPUB 缺少目录入口。")
            }
            let opf = try XMLCollector.parse(entry(path, in: url, entries: entries))
            var manifest: [String: String] = [:]
            for (tag, a) in opf.elements where tag == "item" {
                if let id = a["id"], let href = a["href"] { manifest[id] = href }
            }
            let base = URL(fileURLWithPath: "/" + path).deletingLastPathComponent()
            var totalBytes = 0
            for (_, a) in opf.elements.filter({ $0.0 == "itemref" }) {
                guard a["linear"] != "no", let id = a["idref"], let href = manifest[id] else { continue }
                let rel = href.components(separatedBy: "#")[0].removingPercentEncoding ?? href
                let entryPath = base.appendingPathComponent(rel).standardizedFileURL.path.dropFirst()
                let html = try XMLCollector.parse(entry(String(entryPath), in: url, entries: entries))
                totalBytes += html.text.utf8.count
                guard totalBytes < 12_000_000 else { throw fail("正文过大，请分卷导入。") }
                if !paragraphs(html.text).isEmpty {
                    chapters.append(chapter(html.title.isEmpty ? "第 \(chapters.count+1) 节" : html.title, html.text))
                }
                guard chapters.count <= 1000 else { throw fail("章节数超过 1000。") }
            }
        case "docx":
            let entries = try archiveEntries(url)
            let xml = try XMLCollector.parse(entry("word/document.xml", in: url, entries: entries))
            chapters = [chapter(name, xml.text)]
        case "pdf":
            guard let pdf = PDFDocument(url: url), !pdf.isLocked else { throw fail("PDF 无法读取或需要密码。") }
            guard pdf.pageCount <= 500 else { throw fail("请将超过 500 页的 PDF 分卷导入。") }
            for i in 0..<pdf.pageCount {
                guard let page = pdf.page(at: i) else { continue }
                var text = page.string ?? ""
                if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    let image = page.thumbnail(of: NSSize(width: 1800, height: 2400), for: .mediaBox)
                    if let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) {
                        text = try ocr(cg)
                        usedOCR = true
                    }
                }
                if !paragraphs(text).isEmpty { chapters.append(chapter("第 \(i+1) 页", text, page: i + 1)) }
            }
        case "png", "jpg", "jpeg", "heic", "tiff", "webp":
            guard let image = NSImage(contentsOf: url),
                let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil)
            else { throw fail("图片无法读取。") }
            chapters = [chapter(name, try ocr(cg))]
            usedOCR = true
        case "txt", "md", "markdown":
            let data = try Data(contentsOf: url)
            guard
                let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .shiftJIS)
                    ?? String(data: data, encoding: .utf16)
            else { throw fail("无法识别文本编码，请转换为 UTF-8。") }
            let lines = text.components(separatedBy: .newlines)
            var title = name
            var body: [String] = []
            for line in lines {
                if line.hasPrefix("# ") || line.hasPrefix("## ") {
                    if !paragraphs(body.joined(separator: "\n")).isEmpty {
                        chapters.append(chapter(title, body.joined(separator: "\n")))
                    }
                    title = line.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
                    body = []
                } else {
                    body.append(line)
                }
            }
            if !body.isEmpty { chapters.append(chapter(title, body.joined(separator: "\n"))) }
        default: throw fail("暂不支持这个格式。可导入 EPUB、TXT、Markdown、DOCX、PDF 和图片。")
        }
        chapters = chapters.filter { !(($0["paragraphs"] as? [String]) ?? []).isEmpty }
        guard !chapters.isEmpty else { throw fail("没有找到可阅读的文字。") }
        let encoded = try jsonData(chapters)
        guard encoded.count < 12_000_000 else { throw fail("正文过大，请分卷导入。") }
        return [
            "id": digest(String(decoding: encoded, as: UTF8.self)), "title": name, "filename": url.lastPathComponent,
            "format": ext, "chapters": chapters, "ocr": usedOCR, "importedAt": epoch(),
        ]
    }
}
