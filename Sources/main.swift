import AVFoundation
import AppKit
import ScreenCaptureKit
import Speech
import UniformTypeIdentifiers
import WebKit

final class VoiceInput {
    let engine = AVAudioEngine()
    var task: SFSpeechRecognitionTask?, request: SFSpeechAudioBufferRecognitionRequest?
    private var generation = UUID()
    var installed = false
    func stop() {
        generation = UUID()
        if installed {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            installed = false
        }
        request?.endAudio()
        task?.cancel()
        task = nil
        request = nil
    }
    func start(update: @escaping (String, Bool) -> Void) async throws {
        stop()
        let session = generation
        let speech = await withCheckedContinuation { c in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
        }
        guard speech == .authorized else { throw fail("请在系统设置中允许 Kotoba 使用语音识别。") }
        let mic = await AVCaptureDevice.requestAccess(for: .audio)
        guard mic else { throw fail("请在系统设置中允许 Kotoba 使用麦克风。") }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ja-JP")), recognizer.isAvailable else {
            throw fail("系统日语语音识别暂不可用。")
        }
        guard generation == session else { throw fail("语音输入已取消") }
        let request = SFSpeechAudioBufferRecognitionRequest()
        self.request = request
        request.shouldReportPartialResults = true
        let node = engine.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.sampleRate > 0 else { throw fail("没有可用的麦克风输入。") }
        node.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
        installed = true
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            DispatchQueue.main.async {
                guard self?.generation == session else { return }
                if let result { update(result.bestTranscription.formattedString, result.isFinal) }
                if error != nil || result?.isFinal == true {
                    self?.stop()
                    if error != nil { update("", true) }
                }
            }
        }
        engine.prepare()
        do { try engine.start() } catch {
            stop()
            throw error
        }
    }
}
final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    var window: NSWindow!, web: WKWebView!
    let resources = Bundle.main.resourceURL!
    var store: Database!, providers: Providers!, voice = VoiceInput()
    var extractionTasks = [String: Task<[Row], Error>]()
    let staging = FileManager.default.temporaryDirectory.appendingPathComponent("Kotoba-import-" + UUID().uuidString)
    let worker = DispatchQueue(label: "org.kotoba-mac.database", qos: .userInitiated)
    var qaDirectory: URL? {
        guard let i = CommandLine.arguments.firstIndex(of: "--qa"), CommandLine.arguments.count > i + 1 else {
            return nil
        }
        return URL(fileURLWithPath: CommandLine.arguments[i + 1])
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        do {
            if CommandLine.arguments.contains("--qa") && qaDirectory == nil { throw fail("--qa 需要独立测试目录") }
            if let qa = qaDirectory {
                let resolved = qa.standardizedFileURL.resolvingSymlinksInPath()
                let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].resolvingSymlinksInPath()
                guard !resolved.path.hasPrefix(support.path + "/") else { throw fail("QA 需要独立输出目录") }
                try FileManager.default.createDirectory(at: qa, withIntermediateDirectories:true)
            }
            store = try Database(directory: qaDirectory.map { _ in staging.appendingPathComponent("qa-library") })
            providers = try Providers(directory: store.directory, qa: qaDirectory != nil)
        } catch {
            showError(error.localizedDescription)
            NSApp.terminate(nil)
            return
        }
        let configuration = WKWebViewConfiguration()
        if qaDirectory != nil { configuration.websiteDataStore = .nonPersistent() }
        configuration.setURLSchemeHandler(
            Assets(resources.appendingPathComponent("Web"), cache: store.cacheDir, media: qaDirectory.map { _ in staging.appendingPathComponent("media") }), forURLScheme: "kotoba")
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "native")
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = WKWebView(frame: .zero, configuration: configuration)
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        if #available(macOS 13.3, *) { web.isInspectable = true }
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        if qaDirectory != nil {
            window.level = .floating
            window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        }
        window.title = "Kotoba"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.isOpaque = false
        window.backgroundColor = .clear
        window.minSize = NSSize(width: 920, height: 620)
        let savedTheme = (try? store.settingsValues()["theme"]) ?? "dark"
        window.appearance = NSAppearance(named: savedTheme == "paper" ? .aqua : .darkAqua)
        let backdrop = NSVisualEffectView(frame: window.contentLayoutRect)
        backdrop.material = .sidebar
        backdrop.blendingMode = .behindWindow
        backdrop.state = .followsWindowActiveState
        backdrop.autoresizingMask = [.width, .height]
        web.frame = backdrop.bounds
        web.autoresizingMask = [.width, .height]
        backdrop.addSubview(web)
        window.contentView = backdrop
        window.center()
        if qaDirectory == nil { window.setFrameAutosaveName("KotobaMain") }
        let menu = NSMenu()
        let appMenu = NSMenu()
        let appItem = NSMenuItem()
        appItem.submenu = appMenu
        menu.addItem(appItem)
        appMenu.addItem(withTitle: "关于 Kotoba", action: #selector(about), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 Kotoba", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = NSMenu(title: "编辑")
        let item = NSMenuItem(title: "编辑", action: nil, keyEquivalent: "")
        item.submenu = edit
        menu.addItem(item)
        for (title, selector, key) in [
            ("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"), ("粘贴", "paste:", "v"),
            ("全选", "selectAll:", "a"),
        ] { edit.addItem(withTitle: title, action: NSSelectorFromString(selector), keyEquivalent: key) }
        NSApp.mainMenu = menu
        web.load(URLRequest(url: URL(string: "kotoba://app/index.html")!))
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc func about() {
        let a = NSAlert()
        a.messageText = "Kotoba 1.0.0"
        a.informativeText = "本地书库、划词收藏、日英伴读与听写。学习数据保存在 Application Support/Kotoba。"
        a.runModal()
    }
    func showError(_ message: String) {
        let a = NSAlert()
        a.messageText = "Kotoba"
        a.informativeText = message
        a.runModal()
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { voice.stop(); try? FileManager.default.removeItem(at: staging) }
    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        decisionHandler(action.request.url?.scheme == "kotoba" && action.request.url?.host == "app" ? .allow : .cancel)
    }
    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "kotoba",
            message.frameInfo.request.url?.host == "app", let body = message.body as? [String: Any],
            let method = body["method"] as? String
        else {
            replyHandler(nil, "不受信任的调用")
            return
        }
        let args = body["args"] as? [String: Any] ?? [:]
        Task { @MainActor in
            do {
                let result = try await dispatch(method, args)
                replyHandler(result, nil)
            } catch { replyHandler(nil, error.localizedDescription) }
        }
    }

    private func background<T>(_ body: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            worker.async { continuation.resume(with: Result { try body() }) }
        }
    }
    private func imported(_ url: URL) throws -> Row {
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
            var result = try store.bootstrap(seedExamples: qaDirectory == nil)
            result["wasEmpty"] = empty
            result["providers"] = providers.status
            return result
        case "getStudyQueue":
            return try store.getStudyQueue(deckId: a.str("deckId"), mode: a.str("mode"), extraNew: a.int("extraNew"))
        case "rateCard": return try store.rateCard(a)
        case "undoReview": return try store.undoReview()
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
            return ["decks":qaDirectory == nil ? try AnkiImporter.catalog() : []]
        case "syncAnki":
            guard qaDirectory == nil, let profile = AnkiImporter.profiles.first(where: { $0.lastPathComponent == a.str("profile") }),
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
            guard !Importers.paragraphs(text).isEmpty else { throw fail("正文为空") }
            return [
                "book": try store.saveBook([
                    "title": title, "format": "txt", "chapters": [Importers.chapter(title, text)],
                ])
            ]
        case "lookup":
            let term = a.str("text").trimmingCharacters(in: .whitespacesAndNewlines)
            var result = Providers.dictionary(term)
            result["localMatches"] = try store.lookupLocal(term: term, lemmas: result["lemmas"] as? [String] ?? [])
            return result
        case "qaStudyHistory":
            guard qaDirectory != nil else { throw fail("测试入口未启用") }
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
            guard qaDirectory != nil else { throw fail("测试入口未启用") }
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
        case "qaImport":
            guard qaDirectory != nil else { throw fail("测试入口未启用") }
            let path = a.str("path")
            let name = a["fixture"] as? String ?? path
            let url =
                path.hasPrefix("/")
                ? URL(fileURLWithPath: path) : resources.appendingPathComponent("Fixtures").appendingPathComponent(name)
            return ["book": try imported(url)]
        default: throw fail("未知模块接口：\(method)")
        }
    }
    @MainActor private func saveQASnapshot(at destination: URL) async throws -> String {
        // A web-only snapshot omits the traffic lights and the AppKit material behind WKWebView.
        if #available(macOS 14.4, *) {
            // Stage Manager can return a perspective thumbnail with the same window ID.
            // Bring this isolated test window forward and wait for its untransformed bounds.
            for attempt in 0..<10 {
                if attempt > 0 || !NSApp.isActive {
                    NSApp.activate(ignoringOtherApps:true)
                    window.makeKeyAndOrderFront(nil)
                    window.orderFrontRegardless()
                    try await Task.sleep(nanoseconds:200_000_000)
                }
                guard let content = try? await SCShareableContent.currentProcess,
                      let ownWindow = content.windows.first(where:{ Int($0.windowID) == window.windowNumber })
                else { continue }
                let filter = SCContentFilter(desktopIndependentWindow:ownWindow)
                let size = filter.contentRect.size
                let expected = window.frame.size
                guard abs(size.width - expected.width) <= 3, abs(size.height - expected.height) <= 3 else {
                    if attempt == 9 { print("Window capture size mismatch", size, expected) }
                    continue
                }
                let config = SCStreamConfiguration()
                let scale = CGFloat(filter.pointPixelScale)
                config.width = Int((size.width * scale).rounded())
                config.height = Int((size.height * scale).rounded())
                config.ignoreShadowsSingleWindow = true
                config.ignoreGlobalClipSingleWindow = true
                config.showsCursor = false
                if let image = try? await SCScreenshotManager.captureImage(contentFilter:filter, configuration:config),
                   image.width >= Int(expected.width) - 3, image.height >= Int(expected.height) - 3,
                   let png = NSBitmapImageRep(cgImage:image).representation(using:.png,properties:[:]) {
                    try png.write(to:destination,options:.atomic)
                    return "window"
                }
            }
        }
        let image = try await web.takeSnapshot(configuration: nil)
        guard let data = image.tiffRepresentation,
            let png = NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:])
        else { throw fail("无法生成测试截图") }
        try png.write(to: destination, options: .atomic)
        return "web"
    }

    @MainActor func dispatch(_ method: String, _ a: Row) async throws -> Any {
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
        case "pickDeckFiles", "readDeckFile":
            let urls: [URL]
            if method == "readDeckFile" {
                let name = a.str("name")
                guard safeFilename(name), a.str("bytes").utf8.count <= 135_000_000, let data = Data(base64Encoded:a.str("bytes")) else { throw fail("文件过大或格式无效") }
                let ext = (name as NSString).pathExtension
                let target = staging.appendingPathComponent(UUID().uuidString).appendingPathExtension(ext)
                try FileManager.default.createDirectory(at:staging, withIntermediateDirectories:true)
                try data.write(to:target)
                defer { try? FileManager.default.removeItem(at:target) }
                var item = try await background { try DeckFiles.read(target, vision:a.flag("vision"), staging:self.staging) }
                item["name"] = (name as NSString).deletingPathExtension
                return ["files":[item]]
            } else {
                let panel = NSOpenPanel()
                panel.allowsMultipleSelection = !a.flag("structured")
                panel.allowedContentTypes = (a.flag("structured") ? DeckFiles.structured : DeckFiles.materials).compactMap { UTType(filenameExtension:$0) }
                guard await panel.beginSheetModal(for:window) == .OK else { return ["files":[]] }
                urls = panel.urls
            }
            return try await background { ["files":try urls.map { try DeckFiles.read($0, vision:a.flag("vision"), staging:self.staging) }] }
        case "exportDeck":
            let panel = NSSavePanel()
            panel.allowedContentTypes = [.json]
            panel.nameFieldStringValue = "Kotoba-deck.json"
            guard await panel.beginSheetModal(for:window) == .OK, let url = panel.url else { return ["saved":false] }
            try validateDestination(url)
            try await background { try jsonData(self.store.sharedDeck(a.str("id"))).write(to:url, options:.atomic) }
            return ["saved":true]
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
        case "voiceStart":
            try await voice.start { [weak self] text, done in
                guard let json = try? jsonString(["text": text, "done": done]) else { return }
                self?.web.evaluateJavaScript(
                    "window.dispatchEvent(new CustomEvent('kotoba-transcript',{detail:\(json)}))")
            }
            return ["started": true]
        case "voiceStop":
            voice.stop()
            return ["stopped": true]
        case "dragWindow":
            if let event = NSApp.currentEvent { window.performDrag(with: event) }
            return ["ok": true]
        case "toggleZoom":
            window.performZoom(nil)
            return ["ok": true]
        case "setAppearance":
            let paper = a.str("theme") == "paper"
            window.appearance = NSAppearance(named: paper ? .aqua : .darkAqua)
            return ["ok": true]
        case "revealData": return ["opened": NSWorkspace.shared.open(store.directory)]
        case "importFiles":
            let folder = a.flag("folder")
            let panel = NSOpenPanel()
            panel.canChooseDirectories = folder
            panel.canChooseFiles = !folder
            panel.allowsMultipleSelection = !folder
            if !folder { panel.allowedContentTypes = Importers.extensions.compactMap { UTType(filenameExtension: $0) } }
            guard await panel.beginSheetModal(for: window) == .OK else { return ["cancelled": true, "books": []] }
            let selected = panel.urls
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
        case "pasteImage":
            guard let image = NSImage(pasteboard: .general), let tiff = image.tiffRepresentation else {
                throw fail("剪贴板中没有图片")
            }
            return try await background {
                let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(
                    "Kotoba-" + UUID().uuidString + ".tiff")
                try tiff.write(to: tmp)
                defer { try? FileManager.default.removeItem(at: tmp) }
                return ["book": try self.imported(tmp)]
            }
        case "exportBackup":
            let tsv = a.str("format") == "tsv"
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "Kotoba." + (tsv ? "tsv" : "json")
            panel.allowedContentTypes = [tsv ? .tabSeparatedText : .json]
            guard await panel.beginSheetModal(for: window) == .OK, let url = panel.url else {
                return ["cancelled": true]
            }
            try await background {
                try validateDestination(url)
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
                        var snapshot: Row = ["version": 2, "settings":try self.store.sql.rows("SELECT * FROM settings").filter { Database.settings[$0.str("key")] != nil }]
                        for table in ["decks", "cards", "revlog", "books", "chats", "anki_source_notes"] {
                            snapshot[table] = try self.store.sql.rows("SELECT * FROM " + table)
                        }
                        return try jsonData(snapshot)
                    }
                }
                try data.write(to: url, options: .atomic)
            }
            return ["saved": true, "path": url.path]
        case "qaSnapshot":
            guard let qa = qaDirectory else { throw fail("测试入口未启用") }
            let rawName = a.str("name").isEmpty ? "snapshot.png" : a.str("name")
            let safeName = URL(fileURLWithPath: rawName).lastPathComponent
            let capture = try await saveQASnapshot(at: qa.appendingPathComponent(safeName))
            return ["saved": true, "capture": capture]
        case "qaReport":
            guard let qa = qaDirectory else { throw fail("测试入口未启用") }
            var report = a
            report["capture"] = try await saveQASnapshot(at: qa.appendingPathComponent("native.png"))
            try jsonData(report).write(to: qa.appendingPathComponent("ui-report.json"), options: .atomic)
            if CommandLine.arguments.contains("--qa-exit") {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                    if a.flag("ok") { NSApp.terminate(nil) } else { exit(EXIT_FAILURE) }
                }
            }
            return ["saved": true]
        default: return try await background { try self.databaseRPC(method, a) }
        }
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard qaDirectory != nil else { return }
        if let script = try? String(contentsOf: resources.appendingPathComponent("qa.js"), encoding: .utf8) {
            web.evaluateJavaScript(script)
        }
    }
}

if CommandLine.arguments.contains("--self-test") {
    do {
        try await runSelfTests()
        print("Native tests passed")
        exit(0)
    } catch {
        fputs("Native tests failed: \(error.localizedDescription)\n", stderr)
        exit(1)
    }
}
let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
