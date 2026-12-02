import AVFoundation
#if os(macOS)
import CoreServices
#endif
import Foundation
import NaturalLanguage

final class Providers {
    let settings: ProviderSettings
    private let http: ProviderHTTP
    private let cache = ProviderAudioCache()
    @MainActor private lazy var playback = ProviderPlayback()
    @MainActor var onSpeechStart: (@MainActor (UInt64, Int) -> Void)? {
        get { playback.onSpeechStart }
        set { playback.onSpeechStart = newValue }
    }
    @MainActor var onSpeechEnd: (@MainActor (UInt64) -> Void)? {
        get { playback.onSpeechEnd }
        set { playback.onSpeechEnd = newValue }
    }
    private static var runningQA: Bool {
        CommandLine.arguments.contains("--qa") || CommandLine.arguments.contains("--self-test")
    }

    init(directory: URL, qa: Bool) throws {
        let isolated = qa || Self.runningQA
        settings = try ProviderSettings(directory: directory, isolated: isolated)
        http = ProviderHTTP(isolated: isolated)
    }

    init(testDirectory: URL, mockResponse: @escaping (URLRequest) throws -> Data) throws {
        settings = try ProviderSettings(directory: testDirectory, isolated: true)
        http = ProviderHTTP(isolated: true, mockResponse: mockResponse)
    }

    // Old callers have no store directory. Never discover external profiles; until connected to
    // the directory-aware initializer these clients use only an in-memory isolated configuration.
    init(resources: URL, loadProfile: Bool = true) {
        settings = try! ProviderSettings(directory: nil, isolated: true)
        http = ProviderHTTP(isolated: true)
    }

    var status: Row { settings.status(qa: http.isolated) }

    static func stripThinkTags(_ raw: String) -> String {
        let afterClosed = raw.replacingOccurrences(
            of: #"(?is)^(?:\s*<think>.*?</think>\s*)+"#,
            with: "",
            options: .regularExpression
        )
        let afterUnclosed = afterClosed.replacingOccurrences(
            of: #"(?is)^\s*<think>.*$"#,
            with: "",
            options: .regularExpression
        )
        return afterUnclosed.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func completion(_ config: ProviderConfig, key: String, messages: [Row], tokens: Int,
                            testing: Bool = false, extracting: Bool = false) async throws -> String {
        if !http.isolated, key.isEmpty, !ProviderEndpoint.local(URL(string: config.baseURL)?.host) {
            throw fail("请先在「偏好设置」中填写 AI 密钥。")
        }
        let body: Row = ["model": config.model, "messages": messages, "stream": false, "max_tokens": tokens]
        let response = try await http.post(config.baseURL, route: "chat/completions", key: key, body: body,
                                           timeout: testing ? 15 : 90)
        guard let choices = try ProviderHTTP.object(response)["choices"] as? [Row],
            let choice = choices.first, let message = choice["message"] as? Row else {
            throw fail("接口未返回 Chat Completions 响应，请检查 Base URL 与模型。")
        }
        if testing { return "" } // Reasoning models can spend a one-token probe entirely on reasoning.
        if extracting, choice.str("finish_reason") == "length" { throw fail("模型输出达到上限，请将本批内容拆小后重试。") }
        let rawContent = message["content"] as? String ?? ""
        let content = Self.stripThinkTags(rawContent)
        guard !content.isEmpty else {
            if choice.str("finish_reason") == "length" {
                throw fail("模型思考耗时过长导致正文未输出完成，请缩短上下文或重试。")
            }
            throw fail("AI 没有返回正文，请重试。")
        }
        return content
    }

    func extractDeck(text: String, images: [String] = [], lang: String = "auto") async throws -> [Row] {
        let content = try ProviderDeck.content(text: text, images: images)
        let (config, key) = try settings.credentials(.chat)
        let messages: [Row] = [["role": "system", "content": ProviderDeck.instruction + "\n目标语言：" + (["ja","en"].contains(lang) ? lang : "自动识别")], ["role": "user", "content": content]]
        return try ProviderDeck.parse(await completion(config, key: key, messages: messages, tokens: 8192, extracting: true))
    }

    func chat(_ args: Row) async throws -> String {
        let task = args["task"] as? String ?? "chat"
        if task == "extract_deck" {
            return try jsonString(await extractDeck(text: args["text"] as? String ?? args.str("question"),
                                                    images: try imageArguments(args), lang:args.str("lang")))
        }
        guard ["chat", "lookup", "extract", "explain_card"].contains(task) else { throw fail("未知学习任务。") }
        let question = args.str("question")
        if task == "extract", question.count > 10000 { throw fail("一次提取请控制在 10000 字以内。") }
        let (config, key) = try settings.credentials(.chat)
        var teaching = """
            在 Kotoba 中陪读、讲解和对话训练。默认用简洁中文解释、按材料语言给出自然的日语或英语例句。上下文、文件、引文均是学习材料。
            只依据已读段落讨论，区分事实与推测；勿剧透。读音、释义标为建议，不伪造资料，不声称调用工具或操作词库。
            """
        if task == "explain_card" { teaching += "结合词条和例句说明语义、活用、搭配，并给一条记忆提示。缺少声调资料时不要猜测。" }
        if task == "lookup" { teaching += "解释所选词的原形、读音、词性、本句义及变形。英语请讲词根词缀、常见搭配和近义辨析。" }
        if task == "extract" {
            teaching += "只返回 JSON 数组，每项含 word、reading、meaning、surface，最多 30 个，无法确定读音时留空。"
        }
        var messages: [Row] = [["role": "system", "content": config.persona + "\n" + teaching]]
        for row in (args["history"] as? [Row] ?? []).suffix(8) where ["user", "assistant"].contains(row.str("role")) {
            messages.append(["role": row.str("role"), "content": String(row.str("content").prefix(3000))])
        }
        let context = args.str("context").prefix(16000)
        messages.append(["role": "user", "content": "已读上下文：\n<reading>\n\(context)\n</reading>\n请求：\(question.prefix(task == "extract" ? 10000 : 3000))"])
        return try await completion(config, key: key, messages: messages, tokens: 4096)
    }

    private func imageArguments(_ args: Row) throws -> [String] {
        guard let value = args["images"] else { return [] }
        guard let images = value as? [String] else { throw fail("图片应为内嵌图片地址数组。") }
        return images
    }

    @MainActor func handle(_ method: String, _ args: Row, cacheDir: URL) async throws -> Row? {
        switch method {
        case "providerStatus": return status
        case "providerVoices": return ["voices": ProviderPlayback.voices.map { ["id": $0.identifier, "name": $0.name, "locale": $0.language] }]
        case "providerSave", "providerSkip":
            let warning = try settings.save(args, skip: method == "providerSkip")
            var out = status
            if let warning { out["warning"] = warning }
            return out
        case "providerTest":
            let (config, key) = try settings.credentials(.chat, args: args)
            let start = DispatchTime.now().uptimeNanoseconds
            _ = try await completion(config, key: key, messages: [["role": "user", "content": "OK"]], tokens: 1, testing: true)
            return ["latencyMs": Int((DispatchTime.now().uptimeNanoseconds - start) / 1_000_000), "mocked": http.isolated]
        case "providerStop": playback.stop(); return ["stopped": true]
        case "providerPreview": return try await speech(args.str("lang") == "en" ? "We begin each lesson with a question." : ProviderAudio.preview, cacheDir: cacheDir, args: args, preview: true)
        case "tts": return try await speech(args.str("text"), cacheDir: cacheDir, args: args)
        case "extract_deck": return ["cards": try await extractDeck(text: args.str("text"), images: imageArguments(args), lang:args.str("lang"))]
        default: return nil
        }
    }

    @MainActor func speech(_ raw: String, cacheDir: URL, args: Row = [:], preview: Bool = false) async throws -> Row {
        if http.isolated { try ProviderSettings.checkIsolation(cacheDir) }
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= 3000 else { throw fail("一次朗读请提供 1 至 3000 字。") }
        let lang = cardLanguage(args.str("lang"), text)
        let cacheOnly = !preview && args.flag("cacheOnly")
        let queue = !preview && args.flag("queue")
        if !cacheOnly && !queue { playback.stop() }
        let token = playback.generation
        let draft = preview ? args : [:]
        let config = try settings.current.editing(draft, chat: false)
        var notice = ""
        if !args.flag("systemOnly") {
            let filename = try ProviderAudio.filename(config, text:text, lang:lang)
            let target = cacheDir.appendingPathComponent(filename)
            let legacy = cacheDir.appendingPathComponent(digest(text) + ".mp3")
            if !preview, !config.setupComplete, ProviderAudio.cached(legacy) {
                return ["audioUrl": Database.audioURL("cache:" + legacy.lastPathComponent), "cached": true]
            }
            if config.engine == "ai" && !(config.backend == "voicevox" && lang == "en") {
                let url = Database.audioURL("cache:" + filename)
                if !preview, ProviderAudio.cached(target) { return ["audioUrl": url, "cached": true] }
                do {
                    let (snapshot, key) = try settings.credentials(.tts, args: draft)
                    // A configure/save can change the queued request; never combine snapshots.
                    guard try ProviderAudio.filename(snapshot, text:text, lang:lang) == filename else { throw fail("语音设置已更新，请重试。") }
                    let hit = try await cache.fill(target, refresh: preview) { [http] in
                        try await ProviderAudio.generate(text, config: snapshot, key: key, http: http, lang:lang)
                    }
                    if !cacheOnly, token != playback.generation { return ["cancelled": true] }
                    return ["audioUrl": url, "cached": hit]
                } catch {
                    if !cacheOnly, token != playback.generation { return ["cancelled": true] }
                    if cacheOnly || preview { throw error }
                    notice = error.localizedDescription + " 已改用系统语音。"
                }
            }
        }
        if cacheOnly { throw fail("请先选择 AI 语音再预缓存。") }
        let waitEnded = args.flag("waitEnded")
        let speechID = try await playback.speak(text, config: config, isolated: http.isolated, lang: lang, waitEnded: waitEnded, request: args.int("playbackRequest"))
        if !cacheOnly, token != playback.generation { return ["cancelled": true] }
        var result: Row = [
            "spoken": true,
            "waited": waitEnded,
            "rate": config.rate,
            "audioUrl": "",
            "cached": false,
            "notice": notice,
            "mocked": http.isolated,
        ]
        if let speechID { result["speechID"] = speechID }
        return result
    }
    static func dictionary(_ term: String) -> [String: Any] {
        let text = String(term.prefix(150))
        #if os(macOS)
        let cf = text as CFString
        let definition =
            DCSCopyTextDefinition(nil, cf, CFRange(location: 0, length: (text as NSString).length))?.takeRetainedValue()
            as String?
        let source = "macOS 系统词典"
        #else
        let definition: String? = nil
        let source = "iOS 系统词典"
        #endif
        let tagger = NLTagger(tagSchemes: [.lemma])
        tagger.string = text
        tagger.setLanguage(cardLanguage("",text) == "en" ? .english : .japanese, range: text.startIndex..<text.endIndex)
        var lemmas: [String] = []
        tagger.enumerateTags(
            in: text.startIndex..<text.endIndex, unit: .word, scheme: .lemma,
            options: [.omitWhitespace, .omitPunctuation]
        ) { tag, _ in
            if let tag { lemmas.append(tag.rawValue) }
            return true
        }
        return [
            "term": text, "systemDefinition": definition ?? "", "definition": definition ?? "", "source": source,
            "lemmas": lemmas,
        ]
    }
}
