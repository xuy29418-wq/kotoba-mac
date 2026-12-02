import AVFoundation
import SwiftUI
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
        let controller = KotobaIOSController()
        window.rootViewController = controller
        window.backgroundColor = controller.view.backgroundColor
        self.window = window
        window.makeKeyAndVisible()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        (window?.rootViewController as? KotobaIOSController)?.voice.stop()
    }
}

enum PhoneTab: String {
    case home, bookshelf, reader, analytics, search
}

private struct DrawerDeck: Identifiable {
    let id, title, group, badge: String
    let count: Int
    let colors: [Color]

    init(_ row: Row) {
        id = row.str("id")
        title = row.str("title")
        group = row.str("group")
        badge = row.str("badge")
        count = row.int("count")
        colors = (row["colors"] as? [String] ?? []).compactMap { hex in
            guard let n = UInt32(hex.dropFirst(), radix: 16) else { return nil }
            return Color(red: Double(n >> 16) / 255, green: Double((n >> 8) & 255) / 255,
                         blue: Double(n & 255) / 255)
        }
    }
}

private struct DrawerGroup: Identifiable {
    let id: String
    var decks: [DrawerDeck]
}

@MainActor
final class PhoneChromeState: ObservableObject {
    @Published var selectedTab: PhoneTab = .home
    @Published var lastBrowseTab: PhoneTab = .home
    @Published var hideTabBar = false
    @Published var theme = "dark"
    @Published var deckTitle = ""
    @Published var deckSubtitle = ""
    @Published var deckBadge = "JP"
    @Published var deckColorRGB = (0.04, 0.52, 1.0)
    @Published var hasActiveDeck = false
    @Published var page = ""
    @Published var detail = false
    @Published var detailPinned = false
    @Published var detailArchived = false
    @Published var canListen = false
    @Published var drawerOpen = false
    @Published var showTop = false
    @Published fileprivate var groups: [DrawerGroup] = []
    @Published var activeDeck = ""
    @Published var scopeCounts = [0, 0, 0]

    var showMiniStudy: Bool {
        hasActiveDeck && !hideTabBar && ["home", "bookshelf", "reader", "analytics"].contains(page)
    }
    var tint: Color {
        switch theme {
        case "rim": Color(red: 167/255, green: 183/255, blue: 1)
        case "paper": Color(red: 0, green: 122/255, blue: 1)
        default: Color(red: 10/255, green: 132/255, blue: 1)
        }
    }

    func sync(_ data: Row) {
        page = data.str("page")
        if let tab = PhoneTab(rawValue: data.str("tab")), tab != .search { lastBrowseTab = tab }
        selectedTab = data.flag("paletteOpen") ? .search : lastBrowseTab
        hideTabBar = page == "settings" || data.flag("focusMode") || data.flag("panelOpen") ||
            data.flag("modalOpen") || data.flag("paletteOpen") || data.flag("keyboardOpen")
        detail = data.flag("detail")
        detailPinned = data.flag("detailPinned")
        detailArchived = data.flag("detailArchived")
        canListen = data.flag("canListen")
        drawerOpen = data.flag("drawerOpen")
        showTop = !drawerOpen && !data.flag("focusMode") && !data.flag("modalOpen") &&
            !data.flag("paletteOpen") && !data.flag("keyboardOpen") &&
            (!data.flag("panelOpen") || data.flag("readerShelfOnly"))
        if drawerOpen {
            var ordered = [DrawerGroup](), indices = [String: Int]()
            for deck in (data["deckRows"] as? [Row] ?? []).map(DrawerDeck.init) {
                if let index = indices[deck.group] {
                    ordered[index].decks.append(deck)
                } else {
                    indices[deck.group] = ordered.count
                    ordered.append(DrawerGroup(id: deck.group, decks: [deck]))
                }
            }
            groups = ordered
        }
        activeDeck = data.str("activeDeck")
        if let counts = data["scopeCounts"] as? [Int], counts.count == 3 { scopeCounts = counts }
        hasActiveDeck = data.flag("hasActiveDeck")
        deckTitle = data.str("deckTitle")
        deckSubtitle = data.str("deckSubtitle")
        deckBadge = data.str("deckBadge")
        if let rgb = data["deckColorRGB"] as? [Double], rgb.count == 3 {
            deckColorRGB = (rgb[0], rgb[1], rgb[2])
        }
    }
}

@available(iOS 26.0, *)
private struct SharedWebHostView: UIViewRepresentable {
    let controller: KotobaIOSController
    let tab: PhoneTab
    let bottomClearance: CGFloat

    // UIKit observes the document's real scroll view for tab bar minimization.
    final class Container: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            registerScrollView()
        }

        func registerScrollView() {
            guard window != nil, let web = subviews.first as? WKWebView else { return }
            var responder: UIResponder? = self
            while let current = responder {
                if let vc = current as? UIViewController {
                    let selected = vc.tabBarController?.selectedViewController
                    let owner = selected.flatMap { isDescendant(of: $0.view) ? $0 : nil } ?? vc
                    owner.setContentScrollView(web.scrollView, for: .bottom)
                    break
                }
                responder = current.next
            }
        }
    }

    let isSelected: Bool

    func makeUIView(context: Context) -> Container { Container() }

    func updateUIView(_ container: Container, context: Context) {
        guard isSelected, controller.chrome.selectedTab == tab else { return }
        let web = controller.webView!
        if web.superview !== container {
            container.addSubview(web)
            web.frame = container.bounds
            container.registerScrollView()
            if tab == .search {
                DispatchQueue.main.async {
                    guard controller.chrome.selectedTab == .search, web.superview === container else { return }
                    web.evaluateJavaScript("window.__kotobaApp?.palette.input.focus()", completionHandler: nil)
                }
            }
        }
        controller.setBottomClearance(bottomClearance)
    }
}

@available(iOS 26.0, *)
private struct MiniStudyBar: View {
    @ObservedObject var chrome: PhoneChromeState
    let play: () -> Void
    @Environment(\.tabViewBottomAccessoryPlacement) private var placement

    var body: some View {
        let rgb = chrome.deckColorRGB
        let compact = placement == .inline
        Button(action: play) {
            HStack(spacing: 10) {
                Text(chrome.deckBadge)
                    .font(.caption.bold()).foregroundStyle(.white)
                    .frame(width: 32, height: 32)
                    .background(LinearGradient(colors: [
                        Color(red: rgb.0, green: rgb.1, blue: rgb.2),
                        Color(red: rgb.0 * 0.45, green: rgb.1 * 0.45, blue: rgb.2 * 0.45)
                    ], startPoint: .topLeading, endPoint: .bottomTrailing), in: RoundedRectangle(cornerRadius: 6))
                VStack(alignment: .leading, spacing: 1) {
                    Text(chrome.deckTitle).font(.system(size: 14, weight: .semibold))
                    Text(chrome.deckSubtitle).font(.system(size: 12)).foregroundStyle(.secondary)
                }.lineLimit(1)
                Spacer(minLength: 2)
                Image(systemName: "play.fill").font(.subheadline.bold())
                    .foregroundStyle(.primary)
                    .frame(minWidth: 28)
            }
            .padding(.horizontal, compact ? 4 : 12)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("继续学习，" + chrome.deckTitle + "，" + chrome.deckSubtitle)
        .accessibilityIdentifier("mini-study")
    }
}

@available(iOS 26.0, *)
private struct NativeTopControlsOverlay: View {
    @ObservedObject var chrome: PhoneChromeState
    let perform: (String, String) -> Void
    @Namespace private var glass

    private func glyph(_ symbol: String) -> some View {
        Image(systemName: symbol).frame(width: 44, height: 44).contentShape(Rectangle())
    }

    private func iconButton(_ title: String, _ symbol: String, _ action: String) -> some View {
        Button { perform(action, "") } label: { glyph(symbol) }.accessibilityLabel(title)
    }

    private func item(_ title: String, _ image: String, _ action: String) -> some View {
        Button { perform(action, "") } label: { Label(title, systemImage: image) }
    }

    @ViewBuilder private var trailing: some View {
        switch chrome.page {
        case "bookshelf" where chrome.detail:
            Menu {
                item("词库听学", "speaker.wave.2", "listen")
                item("双语听写", "waveform", "dictate")
                item("设为当前在学", "book", "active")
                item(chrome.detailPinned ? "取消置顶" : "置顶", "pin", "pin")
                item("编辑词书", "pencil", "edit")
                item("导出 JSON", "square.and.arrow.up", "export")
                item(chrome.detailArchived ? "恢复" : "归档", "archivebox", "archive")
                Button("删除词书", systemImage: "trash", role: .destructive) { perform("delete", "") }
            } label: { glyph("ellipsis") }.accessibilityLabel("更多词书操作")
        case "bookshelf":
            Menu {
                item("导入词书", "square.and.arrow.down", "import")
                item("新建空词书", "book", "createDeck")
            } label: { glyph("plus") }.accessibilityLabel("添加词书")
        case "reader":
            iconButton("书架", "books.vertical", "readerShelf")
            Menu {
                item("增大字号", "plus", "larger")
                item("减小字号", "minus", "smaller")
                item("切换明朝体·黑体", "textformat", "typeface")
            } label: { glyph("textformat.size") }.accessibilityLabel("阅读排版")
            iconButton("AI 伴读", "sparkles", "ai")
        case "analytics":
            iconButton("偏好设置", "gearshape", "settings")
        case "lexicon" where !chrome.detail:
            Button { perform("lexListen", "") } label: {
                Label("听学", systemImage: "play.fill").padding(.leading, 14).frame(minHeight: 44)
            }.disabled(!chrome.canListen)
            Menu {
                item("新建词条", "plus", "new")
                item("导出 TSV", "square.and.arrow.up", "lexExport")
            } label: {
                glyph("ellipsis")
            }.accessibilityLabel("更多词库操作")
        default: EmptyView()
        }
    }

    var body: some View {
        if ["bookshelf", "reader", "analytics", "lexicon", "settings"].contains(chrome.page) {
            GlassEffectContainer(spacing: 8) {
                HStack {
                    if chrome.detail || chrome.page == "lexicon" || chrome.page == "settings" {
                        iconButton(chrome.page == "bookshelf" ? "返回词书" : "返回", "chevron.left", "back")
                            .glassEffect(.regular.interactive(), in: .circle)
                            .glassEffectID("leading", in: glass)
                    }
                    Spacer()
                    HStack(spacing: 0) { trailing }
                        .glassEffect(.regular.interactive(), in: .capsule)
                        .glassEffectID("trailing", in: glass)
                }
            }
            .font(.system(size: 16, weight: .semibold)).foregroundStyle(.primary)
            .buttonStyle(.plain).padding(.horizontal, 16).padding(.top, 8)
        }
    }
}

private final class DrawerMotion: ObservableObject {
    @Published var offset: CGFloat = 0
    @Published var presented = false
    var closing = false
    var dragAxis: Axis?
}

@available(iOS 26.0, *)
private struct NativeDecksDrawerView: View {
    @ObservedObject var chrome: PhoneChromeState
    let perform: (String, String) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var motion = DrawerMotion()

    private var primaryFill: Color {
        chrome.theme == "rim" ? Color(red: 111/255, green: 134/255, blue: 1) : chrome.theme == "paper" ? .black : .white
    }
    private var primaryText: Color {
        chrome.theme == "rim" ? Color(red: 11/255, green: 14/255, blue: 24/255) : chrome.theme == "paper" ? .white : .black
    }
    private var selectionTint: Color { chrome.theme == "rim" ? primaryFill : chrome.tint }

    private var spring: Animation { reduceMotion ? .linear(duration: 0.12) : .spring(response: 0.34, dampingFraction: 0.86) }
    private func close(_ action: String = "drawer", _ value: String = "") {
        guard !motion.closing else { return }
        motion.closing = true
        withAnimation(spring, completionCriteria: .logicallyComplete) { motion.presented = false } completion: {
            perform(action, value)
        }
    }

    private func circle(_ label: String, _ symbol: String, _ action: String) -> some View {
        Button { close(action) } label: {
            Image(systemName: symbol).frame(width: 44, height: 44)
        }.accessibilityLabel(label).glassEffect(.regular.interactive(), in: .circle)
    }

    private func row<Icon: View>(_ title: String, _ count: Int, selected: Bool = false,
                                 action: @escaping () -> Void, @ViewBuilder icon: () -> Icon) -> some View {
        Button(action: action) {
            HStack(spacing: 10) {
                icon().frame(width: 28, height: 28)
                Text(title).lineLimit(2)
                Spacer(minLength: 2)
                Text(String(count)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                if selected { Image(systemName: "checkmark").foregroundStyle(selectionTint) }
            }
            .padding(.horizontal, 8).frame(minHeight: 46)
            .background(selected ? selectionTint.opacity(0.16) : .clear, in: RoundedRectangle(cornerRadius: 9))
            .contentShape(Rectangle())
        }.accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var panel: some View {
        VStack(spacing: 16) {
            HStack {
                Text("我的词书").font(.system(size: 22, weight: .bold))
                Spacer()
                GlassEffectContainer(spacing: 4) {
                    HStack(spacing: 6) {
                        circle("新建词条", "plus", "new")
                        circle("关闭", "xmark", "drawer")
                    }
                }
            }
            HStack {
                Button { close("import") } label: {
                    Text("导入词书").frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(primaryText)
                        .background(primaryFill, in: Capsule())
                }
                Button { close("manage") } label: { Text("管理").padding(.horizontal, 14).frame(minHeight: 44) }
                    .glassEffect(.regular.interactive(), in: .capsule)
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(chrome.groups) { group in
                        Text(group.id).font(.caption.bold()).foregroundStyle(.secondary).padding(.top, 14)
                        ForEach(group.decks) { deck in
                            row(deck.title, deck.count, selected: deck.id == chrome.activeDeck) { close("deck", deck.id) } icon: {
                                Text(deck.badge).font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
                                    .frame(width: 28, height: 28)
                                    .background(LinearGradient(colors: deck.colors, startPoint: .topLeading, endPoint: .bottomTrailing),
                                                in: RoundedRectangle(cornerRadius: 8))
                            }
                        }
                    }
                    Text("学习范围").font(.caption.bold()).foregroundStyle(.secondary).padding(.top, 18)
                    ForEach(0..<3) { i in
                        row(["全部词书", "重点星标", "今日错词"][i], chrome.scopeCounts[i]) {
                            close("scope", ["all", "starred", "mistakes-today"][i])
                        } icon: {
                            Image(systemName: ["square.grid.2x2", "star", "clock.arrow.circlepath"][i]).foregroundStyle(chrome.tint)
                        }
                    }
                }
            }
        }
        .font(.system(size: 16, weight: .medium)).buttonStyle(.plain).padding(16)
        .glassEffect(.regular, in: .rect(cornerRadius: 34))
    }

    var body: some View {
        GeometryReader { geo in
            let width = min(308, geo.size.width * 0.84)
            let x = motion.presented ? motion.offset : -(width + 12)
            ZStack(alignment: .leading) {
                Color.black.opacity((chrome.theme == "paper" ? 0.18 : 0.32) * max(0, min(1, 1 + x / width)))
                    .ignoresSafeArea().onTapGesture { close() }
                panel.frame(width: width).padding(.vertical, 10).padding(.leading, 10)
                    .offset(x: reduceMotion ? 0 : x).opacity(reduceMotion && !motion.presented ? 0 : 1)
                    .simultaneousGesture(DragGesture(minimumDistance: 6)
                        .onChanged { drag in
                            if motion.dragAxis == nil {
                                motion.dragAxis = abs(drag.translation.width) > abs(drag.translation.height) ? .horizontal : .vertical
                            }
                            guard motion.dragAxis == .horizontal else { return }
                            motion.offset = min(0, drag.translation.width) + max(0, drag.translation.width) * 0.16
                        }.onEnded { drag in
                            defer { motion.dragAxis = nil }
                            guard motion.dragAxis == .horizontal else { return }
                            if motion.offset < 0 && (drag.translation.width < -width * 0.26 || drag.predictedEndTranslation.width < -width * 0.48) {
                                close()
                            } else { withAnimation(spring) { motion.offset = 0 } }
                        })
            }
        }.onAppear { withAnimation(spring) { motion.presented = true } }
        .accessibilityAction(.escape) { close() }
    }
}

@available(iOS 26.0, *)
private struct PhoneTabs: View {
    @ObservedObject var chrome: PhoneChromeState
    unowned let controller: KotobaIOSController

    private func page(_ tab: PhoneTab) -> some View {
        GeometryReader { safe in
            GeometryReader { full in
                // Extend the actual web pixels under the glass. Only the *end* of
                // each HTML scroller is padded by the measured native obstruction.
                let safeBottom = safe.frame(in: .global).maxY - safe.safeAreaInsets.bottom
                SharedWebHostView(controller: controller, tab: tab,
                                  bottomClearance: max(0, full.frame(in: .global).maxY - safeBottom),
                                  isSelected: chrome.selectedTab == tab)
            }.ignoresSafeArea(.container)
        }
        .toolbarVisibility(chrome.hideTabBar ? .hidden : .visible, for: .tabBar)
    }

    private var tabs: some View {
        TabView(selection: Binding(get: { chrome.selectedTab }, set: controller.selectTab)) {
            Tab("学习", systemImage: "house.fill", value: PhoneTab.home) { page(.home) }
                .accessibilityIdentifier("tab-home")
            Tab("词书", systemImage: "books.vertical.fill", value: PhoneTab.bookshelf) { page(.bookshelf) }
                .accessibilityIdentifier("tab-bookshelf")
            Tab("阅读", systemImage: "book.fill", value: PhoneTab.reader) { page(.reader) }
                .accessibilityIdentifier("tab-reader")
            Tab("我的", systemImage: "person.fill", value: PhoneTab.analytics) { page(.analytics) }
                .accessibilityIdentifier("tab-analytics")
            Tab(value: PhoneTab.search, role: .search) { page(.search) }
                .accessibilityIdentifier("tab-search")
        }
        .tabBarMinimizeBehavior(chrome.page == "lexicon" ? .never : .onScrollDown)
    }

    @ViewBuilder private var withAccessory: some View {
        if #available(iOS 26.1, *) {
            tabs.tabViewBottomAccessory(isEnabled: chrome.showMiniStudy) {
                MiniStudyBar(chrome: chrome, play: controller.continueStudy)
            }
        } else if chrome.showMiniStudy {
            tabs.tabViewBottomAccessory { MiniStudyBar(chrome: chrome, play: controller.continueStudy) }
        } else {
            tabs
        }
    }

    var body: some View {
        withAccessory
            .accessibilityHidden(chrome.drawerOpen)
            .overlay(alignment: .top) {
                if chrome.showTop {
                    NativeTopControlsOverlay(chrome: chrome, perform: controller.nativeControl)
                }
            }
            .overlay {
                if chrome.drawerOpen {
                    NativeDecksDrawerView(chrome: chrome, perform: controller.nativeControl)
                }
            }
            .ignoresSafeArea(.keyboard)
            .tint(chrome.tint)
            .preferredColorScheme(chrome.theme == "paper" ? .light : .dark)
    }
}

private final class PhoneWebView: WKWebView {
    var isSearching = false {
        didSet { if oldValue != isSearching { reloadInputViews() } }
    }
    override var inputAccessoryView: UIView? { isSearching ? nil : super.inputAccessoryView }
}

final class KotobaIOSController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    fileprivate var webView: PhoneWebView!
    fileprivate let chrome = PhoneChromeState()
    private var pageReady = false
    private var pendingNavigation: (() -> Void)?
    private var bottomClearance: Int?
    private var usesNativeChrome: Bool {
        if #available(iOS 26.0, *) { return true }
        return false
    }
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
        view.backgroundColor = .black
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
            webView = PhoneWebView(frame: view.bounds, configuration: config)
            webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            webView.scrollView.contentInsetAdjustmentBehavior = .never
            webView.scrollView.bounces = usesNativeChrome
            webView.isOpaque = false
            library.providers.onSpeechStart = { [weak self] id, request in
                self?.webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('kotoba-speech-started', { detail: { speechID: \(id), request: \(request) } }))", completionHandler: nil)
            }
            library.providers.onSpeechEnd = { [weak self] id in
                self?.webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('kotoba-speech-ended', { detail: \(id) }))", completionHandler: nil)
            }
            webView.navigationDelegate = self
            webView.uiDelegate = self
            if #available(iOS 26.0, *) {
                let host = UIHostingController(rootView: PhoneTabs(chrome: chrome, controller: self))
                addChild(host)
                host.view.frame = view.bounds
                host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
                host.view.backgroundColor = .clear
                view.addSubview(host.view)
                host.didMove(toParent: self)
            } else {
                view.addSubview(webView)
            }
            appearance(try store.settingsValues()["theme"] ?? "dark")
            // Set the playback category before either HTML media or native speech starts.
            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
            webView.load(URLRequest(url: URL(string: "kotoba://app/index.html")!))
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
            (children.first?.view ?? webView)?.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        }
    }
    #endif

    private func whenPageReady(_ action: @escaping () -> Void) {
        if pageReady { action() } else { pendingNavigation = action }
    }

    fileprivate func nativeControl(_ action: String, _ value: String) {
        whenPageReady { [weak self] in
            self?.webView.callAsyncJavaScript("await window.__kotobaApp?.nativeControl(action, value); return null",
                                    arguments: ["action": action, "value": value], in: nil, in: .page)
        }
    }

    fileprivate func selectTab(_ tab: PhoneTab) {
        let action = tab == .search ? "openNativeSearch?.()" : "switchTab('\(tab.rawValue)')"
        whenPageReady { [weak self] in
            self?.webView.evaluateJavaScript("void window.__kotobaApp.\(action)", completionHandler: nil)
        }
    }

    fileprivate func continueStudy() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        whenPageReady { [weak self] in
            self?.webView.evaluateJavaScript("void window.__kotobaApp.switchTab('study')", completionHandler: nil)
        }
    }

    fileprivate func setBottomClearance(_ height: CGFloat) {
        let pixels = Int(ceil(height))
        guard bottomClearance != pixels else { return }
        bottomClearance = pixels
        publishClearance()
    }

    private func publishClearance() {
        guard let bottomClearance else { return }
        webView.evaluateJavaScript("document.documentElement.style.setProperty('--phone-safe-bottom', '\(bottomClearance)px')",
                                   completionHandler: nil)
    }

    private func appearance(_ theme: String) {
        let theme = ["paper", "rim"].contains(theme) ? theme : "dark"
        guard currentTheme != theme else { return }
        currentTheme = theme
        chrome.theme = theme
        overrideUserInterfaceStyle = theme == "paper" ? .light : .dark
        let color: UIColor
        switch theme {
        case "paper": color = .white
        case "rim": color = UIColor(red: 16/255, green: 18/255, blue: 27/255, alpha: 1)
        default: color = .black
        }
        // Apply the saved palette before CSS can paint, including after a WebKit process reload.
        let camera = UIImagePickerController.isSourceTypeAvailable(.camera)
        let bootstrap = """
        window.__KOTOBA_IOS__ = true;
        \(usesNativeChrome ? "window.__KOTOBA_IOS_NATIVE_CHROME__ = true; document.documentElement.classList.add('ios-native-chrome');" : "")
        window.__KOTOBA_CAMERA__ = \(camera);
        document.documentElement.classList.add('platform-ios');
        document.documentElement.dataset.theme = '\(theme)';
        """
        let scripts = webView.configuration.userContentController
        scripts.removeAllUserScripts()
        scripts.addUserScript(WKUserScript(source: bootstrap, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        view.window?.backgroundColor = color
        view.backgroundColor = color
        webView.backgroundColor = color
        webView.underPageBackgroundColor = color
        webView.scrollView.backgroundColor = color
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
        if method == "phoneReady" {
            pageReady = true
            pendingNavigation?()
            pendingNavigation = nil
            return replyHandler(["ok": true], nil)
        }
        if method == "searchKeyboard", !usesNativeChrome, let data = body["args"] as? Row {
            webView.isSearching = data.flag("active")
            return replyHandler(["ok": true], nil)
        }
        if method == "syncPhoneChrome", usesNativeChrome, let data = body["args"] as? Row {
            webView.isSearching = data.flag("paletteOpen")
            chrome.sync(data)
            appearance(data.str("theme"))
            return replyHandler(["ok": true], nil)
        }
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
                self?.webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('kotoba-transcript',{detail:\(data)}))")
            }
            return ["started": true]
        case "voiceStop": voice.stop()
        #if targetEnvironment(simulator)
        case "iosQAChrome" where testing:
            return ["tab": chrome.selectedTab.rawValue, "hidden": chrome.hideTabBar, "mini": chrome.showMiniStudy,
                    "deck": chrome.deckTitle, "attached": webView.window != nil, "clearance": bottomClearance ?? 0]
        case "iosQAPresentation" where testing:
            guard let presentedViewController else { return ["presented": ""] }
            return ["presented": String(describing: type(of: presentedViewController))]
        case "iosQAImports" where testing:
            return try await checkPhoneImports(in: library)
        case "iosQAMarker" where testing:
            let dest = FileManager.default.temporaryDirectory.appendingPathComponent("ios-qa-marker.json")
            var marker = a
            marker["safeTop"] = webView.safeAreaInsets.top
            marker["safeBottom"] = webView.safeAreaInsets.bottom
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

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        pageReady = false
        self.webView.isSearching = false
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        pageReady = false
        webView.reload()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        publishClearance()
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
