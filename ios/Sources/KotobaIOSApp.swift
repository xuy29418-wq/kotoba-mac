import AVFoundation
import UIKit
import UniformTypeIdentifiers
import WebKit

@main
final class KotobaIOSApp: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = KotobaScene.self
        return configuration
    }
}

final class KotobaScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        let controller = PhoneWorkspace()
        window.rootViewController = controller
        window.backgroundColor = controller.view.backgroundColor
        self.window = window
        window.makeKeyAndVisible()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        (window?.rootViewController as? PhoneWorkspace)?.voice.stop()
    }
}

final class PhoneWorkspace: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    private var web: WKWebView!
    private var library: LibraryRPC!
    let voice = VoiceInput()
    private lazy var pickers = ImportPickers(host: self)
    private let staging = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    private var currentTheme: String?
    private var testing: Bool {
        #if targetEnvironment(simulator)
        return ProcessInfo.processInfo.arguments.contains("--ios-qa")
        #else
        return false
        #endif
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { currentTheme == "paper" ? .darkContent : .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(white: 31/255, alpha: 1)
        do {
            let files = FileManager.default
            try files.createDirectory(at: staging, withIntermediateDirectories: true)
            let documents = files.urls(for: .documentDirectory, in: .userDomainMask)[0]
            var libraryRoot = testing ? staging : documents
            #if targetEnvironment(simulator)
            // The two relaunch checks share only their own temporary fixture database.
            let args = ProcessInfo.processInfo.arguments
            if testing, let i = args.firstIndex(of: "--qa-library"), i + 1 < args.count,
               let run = UUID(uuidString: args[i + 1]) {
                libraryRoot = files.temporaryDirectory.appendingPathComponent(run.uuidString)
            }
            #endif
            let directory = libraryRoot.appendingPathComponent("Kotoba")
            let store = try Database(directory: directory)
            library = try LibraryRPC(store: store, staging: staging, testing: testing, seedExamples: true)
            let config = WKWebViewConfiguration()
            if testing { config.websiteDataStore = .nonPersistent() }
            config.allowsInlineMediaPlayback = true
            config.mediaTypesRequiringUserActionForPlayback = []
            config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "native")
            config.setURLSchemeHandler(Assets(Bundle.main.resourceURL!.appendingPathComponent("Web"),
                                              cache: store.cacheDir, originals: directory.appendingPathComponent("originals")),
                                       forURLScheme: "kotoba")
            web = WKWebView(frame: view.bounds, configuration: config)
            web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            web.scrollView.contentInsetAdjustmentBehavior = .never
            web.scrollView.bounces = false
            web.isOpaque = false
            library.providers.onSpeechStart = { [weak self] id, request in
                self?.web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('kotoba-speech-started', { detail: { speechID: \(id), request: \(request) } }))", completionHandler: nil)
            }
            library.providers.onSpeechEnd = { [weak self] id in
                self?.web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('kotoba-speech-ended', { detail: \(id) }))", completionHandler: nil)
            }
            web.navigationDelegate = self
            web.uiDelegate = self
            view.addSubview(web)
            appearance(try store.settingsValues()["theme"] ?? "dark")
            // Set the playback category before either HTML media or native speech starts.
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
            web.load(URLRequest(url: URL(string: "kotoba://app/index.html")!))
        } catch {
            let label = UILabel(frame: view.bounds.insetBy(dx: 24, dy: 0))
            label.numberOfLines = 0
            label.text = "无法打开学习空间。\n" + error.localizedDescription
            view.addSubview(label)
        }
    }

    #if targetEnvironment(simulator)
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if testing && ProcessInfo.processInfo.arguments.contains("--ios-qa-compact") {
            web?.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        }
    }
    #endif

    private func appearance(_ theme: String) {
        let theme = ["paper", "rim"].contains(theme) ? theme : "dark"
        guard currentTheme != theme else { return }
        currentTheme = theme
        overrideUserInterfaceStyle = theme == "paper" ? .light : .dark
        let color: UIColor
        switch theme {
        case "paper": color = .white
        case "rim": color = UIColor(red: 16/255, green: 18/255, blue: 27/255, alpha: 1)
        default: color = UIColor(white: 31/255, alpha: 1)
        }
        // Apply the saved palette before CSS can paint, including after a WebKit process reload.
        let camera = UIImagePickerController.isSourceTypeAvailable(.camera)
        let bootstrap = """
        window.__KOTOBA_IOS__ = true;
        window.__KOTOBA_CAMERA__ = \(camera);
        document.documentElement.classList.add('platform-ios');
        document.documentElement.dataset.theme = '\(theme)';
        """
        let scripts = web.configuration.userContentController
        scripts.removeAllUserScripts()
        scripts.addUserScript(WKUserScript(source: bootstrap, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        view.window?.backgroundColor = color
        view.backgroundColor = color
        web.backgroundColor = color
        web.underPageBackgroundColor = color
        web.scrollView.backgroundColor = color
        setNeedsStatusBarAppearanceUpdate()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        decisionHandler(url?.scheme == "kotoba" && url?.host == "app" ? .allow : .cancel)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.scheme == "kotoba",
              message.frameInfo.request.url?.host == "app", let body = message.body as? Row,
              let method = body["method"] as? String else { return replyHandler(nil, "不受信任的调用") }
        Task { @MainActor in
            do { replyHandler(try await dispatch(method, body["args"] as? Row ?? [:]), nil) }
            catch { replyHandler(nil, error.localizedDescription) }
        }
    }

    private func dispatch(_ method: String, _ a: Row) async throws -> Row {
        switch method {
        case "pickDeckFiles", "importFiles", "pasteImage":
            return try await importSelection(method, a)
        case "exportDeck", "exportBackup":
            let folder = staging.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: folder) }
            let tsv = a.str("format") == "tsv"
            let file = folder.appendingPathComponent(method == "exportDeck" ? "Kotoba-deck.json" : "Kotoba." + (tsv ? "tsv" : "json"))
            try await library.export(file, deckID: method == "exportDeck" ? a.str("id") : nil, tsv: tsv)
            guard presentedViewController == nil else { throw fail("请先关闭当前面板") }
            let saved: Bool = try await withCheckedThrowingContinuation { continuation in
                let activity = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                activity.popoverPresentationController?.sourceView = view
                activity.completionWithItemsHandler = { _, completed, _, error in
                    if let error { continuation.resume(throwing: error) }
                    else { continuation.resume(returning: completed) }
                }
                present(activity, animated: true)
            }
            return ["saved": saved, "cancelled": !saved]
        case "lookup":
            var result = try await library.dispatch(method, a)
            result["hasSystemDefinition"] = UIReferenceLibraryViewController.dictionaryHasDefinition(forTerm: result.str("term"))
            return result
        case "showDictionary":
            let term = String(a.str("text").prefix(150))
            guard presentedViewController == nil, UIReferenceLibraryViewController.dictionaryHasDefinition(forTerm: term)
            else { throw fail("系统词典中没有这个词条") }
            present(UIReferenceLibraryViewController(term: term), animated: true)
        case "setAppearance": appearance(a.str("theme"))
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
            return ["opened": await UIApplication.shared.open(url)]
        case "haptic":
            switch a.str("kind") {
            case "correct", "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            case "miss", "warn": UINotificationFeedbackGenerator().notificationOccurred(.warning)
            default: UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.65)
            }
        case "voiceStart":
            try await voice.start { [weak self] text, done in
                guard let data = try? jsonString(["text": text, "done": done]) else { return }
                self?.web.evaluateJavaScript("window.dispatchEvent(new CustomEvent('kotoba-transcript',{detail:\(data)}))")
            }
            return ["started": true]
        case "voiceStop": voice.stop()
        #if targetEnvironment(simulator)
        case "iosQAPresentation" where testing:
            guard let presentedViewController else { return ["presented": ""] }
            return ["presented": String(describing: type(of: presentedViewController))]
        case "iosQAImports" where testing:
            return try await checkPhoneImports(in: library)
        case "iosQAMarker" where testing:
            let dest = FileManager.default.temporaryDirectory.appendingPathComponent("ios-qa-marker.json")
            var marker = a
            marker["safeTop"] = web.safeAreaInsets.top
            marker["safeBottom"] = web.safeAreaInsets.bottom
            try jsonData(marker).write(to: dest, options: .atomic)
        #endif
        default: return try await library.dispatch(method, a)
        }
        return ["ok": true]
    }

    private func importSelection(_ method: String, _ args: Row) async throws -> Row {
        let temp = staging.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: temp) }
        if method == "pasteImage" {
            guard let data = UIPasteboard.general.image?.jpegData(compressionQuality: 0.95) else { throw fail("剪贴板中没有图片") }
            let file = temp.appendingPathComponent("剪贴板.jpg")
            try data.write(to: file)
            return try await library.background { ["book": try self.library.imported(file)] }
        }

        let folder = args.flag("folder")
        let files: [URL]
        switch args.str("source") {
        case "photos": files = try await pickers.photos(into: temp)
        case "camera": files = try await pickers.camera(into: temp)
        default:
            let extensions = method == "importFiles" ? Importers.extensions :
                (args.flag("structured") ? DeckFiles.structured : DeckFiles.materials)
            let types: [UTType] = folder ? [.folder] : extensions.compactMap { UTType(filenameExtension: $0) }
            files = try await pickers.documents(types, multiple: !folder && !args.flag("structured"))
        }
        guard !files.isEmpty else { return ["cancelled": true, "files": [], "books": []] }
        let scoped = files.filter { $0.startAccessingSecurityScopedResource() }
        defer { scoped.forEach { $0.stopAccessingSecurityScopedResource() } }
        if method == "importFiles" { return try await library.importBooks(files, folder: folder) }
        return try await library.readDecks(files, vision: args.flag("vision"))
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确认", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        #if targetEnvironment(simulator)
        guard testing, let url = Bundle.main.url(forResource: "ios-qa", withExtension: "js"),
              let script = try? String(contentsOf: url, encoding: .utf8) else { return }
        let args = ProcessInfo.processInfo.arguments
        let scenario = args.dropFirst((args.firstIndex(of: "--ios-qa") ?? args.count) + 1).first ?? "tour"
        webView.callAsyncJavaScript(script, arguments: ["scenario": scenario], in: nil, in: .page) { result in
            if case .failure(let error) = result { NSLog("iOS QA: %@", error.localizedDescription) }
        }
        #endif
    }
}
