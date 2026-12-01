import Foundation

enum ProviderEndpoint {
    static func base(_ input: String) throws -> String {
        let raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard raw.utf8.count <= 2048, !raw.contains("\\"),
            !raw.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.union(.controlCharacters).contains($0) }),
            var c = URLComponents(string: raw), let host = c.host?.lowercased(), !host.isEmpty,
            c.user == nil, c.password == nil, c.query == nil, c.fragment == nil,
            c.port.map({ (1...65535).contains($0) }) ?? true,
            !c.percentEncodedPath.lowercased().contains("%2f"), !c.percentEncodedPath.lowercased().contains("%5c"),
            !c.path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
            !c.path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }),
            c.scheme?.lowercased() == "https" || (c.scheme?.lowercased() == "http" && local(host))
        else { throw fail("请输入 HTTPS Base URL。本地服务也可用 http://127.0.0.1 或 http://localhost；地址不可包含凭据、查询参数或片段。") }
        c.scheme = c.scheme?.lowercased()
        c.host = host
        if (c.scheme == "https" && c.port == 443) || (c.scheme == "http" && c.port == 80) { c.port = nil }
        while c.percentEncodedPath.hasSuffix("/") { c.percentEncodedPath.removeLast() }
        guard let url = c.url else { throw fail("Base URL 格式无效。") }
        return url.absoluteString
    }

    static func local(_ host: String?) -> Bool { host == "127.0.0.1" || host == "localhost" }
}

// The only properties written to disk. A key reference is a random identifier and is also
// scoped to the exact service, backend and normalized base path when accessing Keychain.
struct ProviderConfig: Codable {
    var baseURL = "https://api.deepseek.com/v1"
    var model = "deepseek-flash"
    var persona = "你是一位专业、简洁的日语和英语老师。默认用中文讲解，按词条语言举例。"
    var engine = "system"
    var backend = "openai"
    var ttsBaseURL = "https://api.openai.com/v1"
    var ttsModel = "tts-1"
    var voice = ""
    var englishAiVoice: String? = ""
    var systemVoice = ""
    var englishVoice: String?
    var englishLocale: String?
    var rate = 1.0
    var setupComplete = false
    var chatRef: UUID?
    var ttsRef: UUID?
    var retiredAccounts: [String]?

    var publicFields: Row {
        ["baseURL": baseURL, "model": model, "persona": persona, "engine": engine, "backend": backend,
         "ttsBaseURL": ttsBaseURL, "ttsModel": ttsModel, "voice": voice, "englishAiVoice": englishAiVoice ?? "", "systemVoice": systemVoice, "rate": rate, "englishVoice":englishVoice ?? "", "englishLocale":englishLocale ?? "en-US"]
    }

    func effectiveVoice(lang: String) -> String {
        if lang == "en", let englishAiVoice, !englishAiVoice.isEmpty { return englishAiVoice }
        if lang != "en", !voice.isEmpty { return voice }
        switch backend {
        case "minimax": return lang == "en" ? "English_Graceful_Lady" : "Japanese_KindLady"
        case "voicevox": return "3"
        default: return "alloy"
        }
    }

    func binding(_ kind: KeyKind) -> String {
        kind == .chat ? "chat|" + baseURL : "speech|" + backend + "|" + ttsBaseURL
    }

    func account(_ kind: KeyKind) -> String? {
        guard let id = kind == .chat ? chatRef : ttsRef else { return nil }
        return digest(binding(kind)) + "." + id.uuidString
    }

    mutating func setReference(_ ref: UUID?, for kind: KeyKind) {
        if kind == .chat { chatRef = ref } else { ttsRef = ref }
    }

    func editing(_ fields: Row, chat: Bool = true, tts: Bool = true) throws -> Self {
        var c = self
        func field(_ name: String, _ old: String, limit: Int = 256) throws -> String {
            guard let value = fields[name] else { return old }
            guard let s = value as? String, s.count <= limit else { throw fail("设置字段无效或过长（\(name)）。") }
            return s.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if chat {
            c.baseURL = try ProviderEndpoint.base(field("baseURL", baseURL, limit: 2048))
            c.model = try field("model", model)
            c.persona = try field("persona", persona, limit: 10000)
            guard !c.model.isEmpty else { throw fail("请填写 AI 模型名称。") }
        }
        if tts {
            c.engine = try field("engine", engine)
            c.backend = try field("backend", backend)
            guard ["system", "ai"].contains(c.engine), ["openai", "minimax", "voicevox"].contains(c.backend) else {
                throw fail("请选择有效的语音引擎。")
            }
            c.ttsBaseURL = try ProviderEndpoint.base(field("ttsBaseURL", ttsBaseURL, limit: 2048))
            c.ttsModel = try field("ttsModel", ttsModel)
            c.voice = try field("voice", c.backend == backend ? voice : "")
            c.englishAiVoice = try field("englishAiVoice", c.backend == backend ? englishAiVoice ?? "" : "")
            c.systemVoice = try field("systemVoice", systemVoice, limit: 512)
            c.englishLocale = try field("englishLocale", englishLocale ?? "en-US")
            guard ["en-US","en-GB"].contains(c.englishLocale) else { throw fail("请选择美音或英音") }
            c.englishVoice = try field("englishVoice", englishVoice ?? "", limit:512)
            if let rate = fields["rate"] {
                guard let number = rate as? NSNumber, (0.6...1.3).contains(number.doubleValue) else {
                    throw fail("语速范围为 0.6× 至 1.3×。")
                }
                c.rate = number.doubleValue
            }
            if c.backend == "voicevox" {
                guard ProviderEndpoint.local(URL(string: c.ttsBaseURL)?.host) else { throw fail("VOICEVOX 需要本地端点。") }
                guard let speaker = Int32(c.effectiveVoice(lang: "ja")), speaker >= 0 else { throw fail("请填写有效的 VOICEVOX 说话人编号。") }
            } else if c.engine == "ai", c.ttsModel.isEmpty {
                throw fail("请填写语音模型。")
            }
        }
        for kind in KeyKind.allCases where binding(kind) != c.binding(kind) { c.setReference(nil, for: kind) }
        return c
    }
}

enum KeyKind: String, CaseIterable {
    case chat, tts
    var field: String { rawValue + "Key" }
    var clearField: String { self == .chat ? "clearChatKey" : "clearTtsKey" }
}

final class ProviderSettings {
    private let lock = NSLock()
    private let file: URL?
    private let vault: ProviderKeychain
    private var config: ProviderConfig
    private var configWarning: String?

    static func checkIsolation(_ path: URL) throws {
        let production = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Kotoba").standardizedFileURL.resolvingSymlinksInPath().path
        let resolved = path.standardizedFileURL.resolvingSymlinksInPath().path
        if resolved == production || resolved.hasPrefix(production + "/") {
            throw fail("测试必须使用独立的临时目录。")
        }
    }

    init(directory: URL?, isolated: Bool) throws {
        if isolated, let directory { try Self.checkIsolation(directory) }
        file = directory?.appendingPathComponent("provider-settings.json")
        vault = ProviderKeychain(isolated: isolated)
        config = ProviderConfig()
        if let file, FileManager.default.fileExists(atPath: file.path) {
            if isolated { try Self.checkIsolation(file) }
            try validateDestination(file)
            do {
                config = try JSONDecoder().decode(ProviderConfig.self, from: Data(contentsOf: file)).editing([:])
            } catch {
                if isolated { throw error }
                config = ProviderConfig()
                configWarning = "AI 与语音配置文件损坏，已回退为默认配置，请在「设置」中重新保存。"
            }
        }
    }

    var current: ProviderConfig { lock.withLock { config } }

    func status(qa: Bool) -> Row {
        lock.withLock {
            let chat = config.account(.chat).map(vault.contains) == true
            let tts = config.account(.tts).map(vault.contains) == true
            let aiReady = config.backend == "voicevox" || tts || ProviderEndpoint.local(URL(string: config.ttsBaseURL)?.host)
            var out: Row = ["config": config.publicFields, "setupComplete": config.setupComplete, "qa": qa,
                    "chatKeyMask": chat ? "••••••••" : "", "ttsKeyMask": tts ? "••••••••" : "",
                    "chatReady": chat || ProviderEndpoint.local(URL(string: config.baseURL)?.host),
                    "ttsReady": config.engine == "system" || aiReady, "model": config.model,
                    "voice": config.engine == "system" ? "系统语音" : config.effectiveVoice(lang: "ja"),
                    "ankiAvailable": !qa && AnkiImporter.available, "source": "BYOK"]
            if let configWarning { out["configWarning"] = configWarning }
            return out
        }
    }

    private func input(_ args: Row, kind: KeyKind) throws -> String? {
        guard let value = args[kind.field] else { return nil }
        guard let key = value as? String, key.utf8.count <= 8192,
            !key.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { throw fail("密钥格式无效。") }
        let trimmed = key.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? nil : trimmed
    }

    // Snapshot the endpoint AND its credential under the same lock. Draft test/preview never mutates either.
    func credentials(_ kind: KeyKind, args: Row = [:]) throws -> (ProviderConfig, String) {
        try lock.withLock {
            let draft = try config.editing(args, chat: kind == .chat, tts: kind == .tts)
            if kind == .tts && (draft.backend == "voicevox" || draft.engine == "system") { return (draft, "") }
            if let typed = try input(args, kind: kind) { return (draft, typed) }
            guard !args.flag(kind.clearField), let account = draft.account(kind) else { return (draft, "") }
            return (draft, try vault.read(account) ?? "")
        }
    }

    private func persist(_ next: ProviderConfig) throws {
        if let file {
            try validateDestination(file)
            try JSONEncoder().encode(next).write(to: file, options: .atomic)
        }
    }

    @discardableResult
    func save(_ args: Row, skip: Bool = false) throws -> String? {
        try lock.withLock {
            let section = args.str("section")
            let editChat = skip || section.isEmpty || section == "chat"
            let editTts = skip || section.isEmpty || section == "tts"
            var next = try config.editing(skip ? [:] : args, chat: editChat, tts: editTts)
            var staged = [String]()
            do {
                for kind in KeyKind.allCases where !skip {
                    if kind == .chat && !editChat { continue }
                    if kind == .tts && !editTts { continue }
                    let key = try input(args, kind: kind)
                    if kind == .tts && next.backend == "voicevox" { next.setReference(nil, for: kind); continue }
                    if let key {
                        next.setReference(UUID(), for: kind)
                        let account = next.account(kind)!
                        try vault.write(key, account: account)
                        staged.append(account)
                    } else if args.flag(kind.clearField) { next.setReference(nil, for: kind) }
                }
                next.setupComplete = true
                let active = Set(KeyKind.allCases.compactMap(next.account))
                let old = Set(KeyKind.allCases.compactMap(config.account))
                let retired = Set(config.retiredAccounts ?? []).union(old).subtracting(active)
                next.retiredAccounts = retired.isEmpty ? nil : retired.sorted()
                try persist(next)
            } catch {
                for account in staged { try? vault.delete(account) }
                throw error
            }
            config = next
            configWarning = nil
            // Persist the cleanup list before touching superseded credentials. If the Keychain
            // is locked or this process is interrupted, the next save retries idempotently.
            if let retired = next.retiredAccounts {
                do {
                    for account in retired { try vault.delete(account) }
                    next.retiredAccounts = nil
                    try persist(next)
                    config = next
                } catch {
                    return "新设置已保存。请解锁钥匙串后再保存一次，以清理旧密钥。"
                }
            }
            return nil
        }
    }
}
