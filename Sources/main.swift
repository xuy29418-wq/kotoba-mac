import AppKit
import ScreenCaptureKit
import UniformTypeIdentifiers
import WebKit

// Keep the initiating event for WebKit titlebar drags until the button is released.
final class KotobaWindow: NSWindow {
    private(set) var dragStart: NSEvent?
    override func sendEvent(_ event: NSEvent) {
        switch event.type {
        case .leftMouseDown: dragStart = event
        case .leftMouseUp: dragStart = nil
        default: break
        }
        super.sendEvent(event)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate {
    var window: KotobaWindow!, web: WKWebView!
    let resources = Bundle.main.resourceURL!
    var store: Database!, library: LibraryRPC!
    private lazy var staging = (qaDirectory ?? FileManager.default.temporaryDirectory)
        .appendingPathComponent("Kotoba-import-" + UUID().uuidString, isDirectory: true)
    private var flushing = false
    private var flushed = false
    private var terminationPending = false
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
            library = try LibraryRPC(store: store, staging: staging, testing: qaDirectory != nil, seedExamples: qaDirectory == nil)
        } catch {
            showError(error.localizedDescription)
            NSApp.terminate(nil)
            return
        }
        let configuration = WKWebViewConfiguration()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        if qaDirectory != nil { configuration.websiteDataStore = .nonPersistent() }
        configuration.setURLSchemeHandler(
            Assets(resources.appendingPathComponent("Web"), cache: store.cacheDir,
                   media: qaDirectory.map { _ in staging.appendingPathComponent("media") },
                   originals: store.directory.appendingPathComponent("originals")), forURLScheme: "kotoba")
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "native")
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = WKWebView(frame: .zero, configuration: configuration)
        library.providers.onSpeechStart = { [weak self] id, request in
            self?.web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('kotoba-speech-started', { detail: { speechID: \(id), request: \(request) } }))", completionHandler: nil)
        }
        library.providers.onSpeechEnd = { [weak self] id in
            self?.web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('kotoba-speech-ended', { detail: \(id) }))", completionHandler: nil)
        }
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        if #available(macOS 13.3, *) { web.isInspectable = true }
        window = KotobaWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1280, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false)
        if qaDirectory != nil {
            window.level = .floating
            window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        }
        window.delegate = self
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
        appMenu.addItem(withTitle: "设置…", action: #selector(openSettings), keyEquivalent: ",")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 Kotoba", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "全部显示", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 Kotoba", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let fileMenu = NSMenu(title: "文件")
        let fileItem = NSMenuItem(title: "文件", action: nil, keyEquivalent: "")
        fileItem.submenu = fileMenu
        menu.addItem(fileItem)
        fileMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")

        let edit = NSMenu(title: "编辑")
        let item = NSMenuItem(title: "编辑", action: nil, keyEquivalent: "")
        item.submenu = edit
        menu.addItem(item)
        edit.addItem(withTitle: "撤销", action: NSSelectorFromString("undo:"), keyEquivalent: "z")
        let redo = edit.addItem(withTitle: "重做", action: NSSelectorFromString("redo:"), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        edit.addItem(.separator())
        for (title, selector, key) in [
            ("剪切", "cut:", "x"), ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a"),
        ] { edit.addItem(withTitle: title, action: NSSelectorFromString(selector), keyEquivalent: key) }

        let windowMenu = NSMenu(title: "窗口")
        let windowItem = NSMenuItem(title: "窗口", action: nil, keyEquivalent: "")
        windowItem.submenu = windowMenu
        menu.addItem(windowItem)
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windowMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        windowMenu.addItem(.separator())
        windowMenu.addItem(withTitle: "前置全部窗口", action: #selector(NSApplication.arrangeInFront(_:)), keyEquivalent: "")

        NSApp.mainMenu = menu
        NSApp.windowsMenu = windowMenu
        web.load(URLRequest(url: URL(string: "kotoba://app/index.html")!))
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc func openSettings() {
        window.makeKeyAndOrderFront(nil)
        web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('kotoba-open-settings'))")
    }
    @objc func about() {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.2.3"
        let a = NSAlert()
        a.messageText = "Kotoba \(version)"
        a.informativeText = "本地书库、划词收藏、日英伴读与听写。学习数据保存在 Application Support/Kotoba。"
        a.runModal()
    }
    func showError(_ message: String) {
        let a = NSAlert()
        a.messageText = "Kotoba"
        a.informativeText = message
        a.runModal()
    }
    private func flushBeforeExit() {
        guard !flushing else { return }
        flushing = true
        let finish = { [weak self] in
            guard let self, !self.flushed else { return }
            self.flushed = true
            if self.terminationPending { NSApp.reply(toApplicationShouldTerminate:true) }
            else { self.window.close() }
        }
        DispatchQueue.main.asyncAfter(deadline:.now() + 1.2) { finish() }
        web.callAsyncJavaScript("await window.__kotobaApp?.flushBeforeQuit?.(); return true",
                                arguments:[:], in:nil, in:.page) { _ in finish() }
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if qaDirectory != nil || flushed || web == nil { return true }
        flushBeforeExit()
        return false
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if qaDirectory != nil || flushed || web == nil { return .terminateNow }
        terminationPending = true
        flushBeforeExit()
        return .terminateLater
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { try? FileManager.default.removeItem(at: staging) }
    func webView(
        _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if action.navigationType == .linkActivated, ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
            NSWorkspace.shared.open(url)
        }
        decisionHandler(url.scheme == "kotoba" && url.host == "app" ? .allow : .cancel)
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
        switch method {
        case "pickDeckFiles":
            let panel = NSOpenPanel()
            panel.allowsMultipleSelection = !a.flag("structured")
            panel.allowedContentTypes = (a.flag("structured") ? DeckFiles.structured : DeckFiles.materials).compactMap { UTType(filenameExtension:$0) }
            guard await panel.beginSheetModal(for:window) == .OK else { return ["files":[]] }
            return try await library.readDecks(panel.urls, vision: a.flag("vision"))
        case "exportDeck":
            let panel = NSSavePanel()
            panel.allowedContentTypes = [.json]
            panel.nameFieldStringValue = "Kotoba-deck.json"
            guard await panel.beginSheetModal(for:window) == .OK, let url = panel.url else { return ["saved":false] }
            try await library.export(url, deckID: a.str("id"))
            return ["saved":true]
        case "dragWindow":
            if let event = window.dragStart { window.performDrag(with: event) }
            return ["ok": true]
        case "toggleZoom":
            switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
            case "Minimize": window.miniaturize(nil)
            case "None": break
            default: window.performZoom(nil)
            }
            return ["ok": true]
        case "setAppearance":
            let paper = a.str("theme") == "paper"
            window.appearance = NSAppearance(named: paper ? .aqua : .darkAqua)
            return ["ok": true]
        case "revealData": return ["opened": NSWorkspace.shared.open(store.directory)]
        case "openExternal":
            let raw = a.str("url").trimmingCharacters(in: .whitespacesAndNewlines)
            guard raw.utf8.count <= 2048,
                  !raw.contains("\\"),
                  !raw.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.union(.controlCharacters).contains($0) }),
                  let url = URL(string: raw),
                  url.scheme?.lowercased() == "https",
                  let host = url.host, !host.isEmpty,
                  url.user == nil, url.password == nil
            else { throw fail("仅支持打开安全的 HTTPS 外部链接。") }
            if qaDirectory != nil { return ["opened": true, "mocked": true, "url": url.absoluteString] }
            return ["opened": NSWorkspace.shared.open(url), "url": url.absoluteString]
        case "importFiles":
            let folder = a.flag("folder")
            let panel = NSOpenPanel()
            panel.canChooseDirectories = folder
            panel.canChooseFiles = !folder
            panel.allowsMultipleSelection = !folder
            if !folder { panel.allowedContentTypes = Importers.extensions.compactMap { UTType(filenameExtension: $0) } }
            guard await panel.beginSheetModal(for: window) == .OK else { return ["cancelled": true, "books": []] }
            return try await library.importBooks(panel.urls, folder: folder)
        case "pasteImage":
            guard let image = NSImage(pasteboard: .general), let tiff = image.tiffRepresentation else {
                throw fail("剪贴板中没有图片")
            }
            return try await library.background {
                let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(
                    "Kotoba-" + UUID().uuidString + ".tiff")
                try tiff.write(to: tmp)
                defer { try? FileManager.default.removeItem(at: tmp) }
                return ["book": try self.library.imported(tmp)]
            }
        case "restoreBackup":
            let panel = NSOpenPanel()
            panel.allowedContentTypes = [.json]
            guard await panel.beginSheetModal(for:window) == .OK, let url = panel.url else {
                return ["cancelled":true]
            }
            return try await library.restoreBackup(url)
        case "exportBackup":
            let tsv = a.str("format") == "tsv"
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "Kotoba." + (tsv ? "tsv" : "json")
            panel.allowedContentTypes = [tsv ? .tabSeparatedText : .json]
            guard await panel.beginSheetModal(for: window) == .OK, let url = panel.url else {
                return ["cancelled": true]
            }
            try await library.export(url, tsv: tsv)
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
        case "qaImport":
            guard qaDirectory != nil else { throw fail("测试入口未启用") }
            let path = a.str("path")
            let name = a["fixture"] as? String ?? path
            let url =
                path.hasPrefix("/")
                ? URL(fileURLWithPath: path) : resources.appendingPathComponent("Fixtures").appendingPathComponent(name)
            return try await library.background { ["book": try self.library.imported(url)] }
        default: return try await library.dispatch(method, a)
        }
    }
    private func updateWindowButtonInset() {
        let rightEdge = [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton]
            .compactMap { window.standardWindowButton($0) }
            .filter { !$0.isHiddenOrHasHiddenAncestor }
            .map { $0.convert($0.bounds, to: web).maxX }
            .max() ?? 0
        let inset = Int(ceil(rightEdge)) + 12
        web.evaluateJavaScript("document.documentElement.style.setProperty('--window-buttons-end', '\(inset)px')")
    }
    func windowDidEnterFullScreen(_ notification: Notification) { updateWindowButtonInset() }
    func windowDidExitFullScreen(_ notification: Notification) { updateWindowButtonInset() }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        updateWindowButtonInset()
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
