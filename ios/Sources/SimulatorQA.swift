#if targetEnvironment(simulator)
import UIKit

/// Uses the public Anki fixtures and the isolated library created by --ios-qa.
@MainActor
func checkPhoneImports(in library: LibraryRPC) async throws -> Row {
    let inputs = FileManager.default.temporaryDirectory.appendingPathComponent("qa-inputs")
    let page = CGRect(x: 0, y: 0, width: 500, height: 100)
    let text = "Kotoba Study Notes"
    let draw = {
        UIColor.white.setFill()
        UIRectFill(page)
        (text as NSString).draw(at: CGPoint(x: 20, y: 22), withAttributes: [
            .font: UIFont.systemFont(ofSize: 30), .foregroundColor: UIColor.black
        ])
    }
    try UIGraphicsImageRenderer(bounds: page).pngData { _ in draw() }.write(to: inputs.appendingPathComponent("page.png"))
    try UIGraphicsPDFRenderer(bounds: page).writePDF(to: inputs.appendingPathComponent("page.pdf")) { context in
        context.beginPage()
        draw()
    }
    return try await library.background {
        var counts = [String: Int]()
        for file in ["legacy.apkg", "modern.apkg", "test.docx", "test.epub"] {
            let item = try DeckFiles.read(inputs.appendingPathComponent(file), vision: false, staging: library.staging)
            let count = (item["cards"] as? [Row])?.count ?? (item["pages"] as? [String])?.count ?? 0
            guard count > 0 else { throw fail("空的测试导入：" + file) }
            counts[file] = count
        }
        let originals = library.store.directory.appendingPathComponent("originals")
        let assets = Assets(Bundle.main.resourceURL!, cache: library.store.cacheDir, originals: originals)
        for file in ["page.png", "page.pdf"] {
            let url = inputs.appendingPathComponent(file)
            let book = try library.imported(url)
            let saved = try library.store.getBook(book.str("id"))
            let paragraphs = (saved["chapters"] as? [Row])?.flatMap { $0["paragraphs"] as? [String] ?? [] } ?? []
            guard paragraphs.joined(separator: " ").contains("Kotoba"),
                  let original = URL(string: "kotoba://originals/" + saved.str("originalFile"))
            else { throw fail("阅读文字提取失败：" + file) }
            let (stored, _) = try assets.resource(original)
            guard try Data(contentsOf: stored) == Data(contentsOf: url) else { throw fail("原件不一致") }
            counts[file] = paragraphs.count
        }
        try FileManager.default.createDirectory(at: library.store.cacheDir, withIntermediateDirectories: true)
        try ProviderFixtures.wav.write(to: library.store.cacheDir.appendingPathComponent("test.wav"))
        return counts
    }
}
#endif
