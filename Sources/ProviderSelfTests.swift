import AVFoundation
import Foundation

/// Dedicated --self-test entry. All secrets, requests, cache files and settings belong to this run.
@MainActor func runProviderSelfTests(in parent: URL) async throws {
    let root = parent.appendingPathComponent("provider-" + UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: root) }
    let cache = root.appendingPathComponent("audio_cache")
    func verify(_ check: @autoclosure () throws -> Bool, _ name: String) throws {
        guard try check() else { throw fail("Provider test failed: " + name) }
    }
    func rejects(_ name: String, _ op: () throws -> Void) throws {
        do { try op() } catch { return }
        throw fail("Provider test accepted invalid input: " + name)
    }

    let lock = NSLock()
    var requests = [URLRequest]()
    var rejectSpeech = false
    let provider = try Providers(testDirectory: root) { req in
        try lock.withLock {
            requests.append(req)
            if rejectSpeech { throw fail("模拟连接失败。") }
            return try ProviderFixtures.response(for: req)
        }
    }
    func rpc(_ name: String, _ args: Row = [:]) async throws -> Row {
        guard let result = try await provider.handle(name, args, cacheDir: cache) else { throw fail("Missing provider RPC.") }
        return result
    }
    let status = try await rpc("providerStatus")
    try verify(status.flag("qa") && !status.flag("chatReady") && status.str("chatKeyMask").isEmpty, "isolated fresh state")
    let system = try await rpc("tts", ["text": "日本語"])
    try verify(system.flag("spoken") && system.flag("mocked") && requests.isEmpty, "offline system default")
    let voices = try await rpc("providerVoices")
    try verify(voices["voices"] is [Row], "system voice enumeration")
    if let voice = ProviderPlayback.voices.first(where: { $0.language == "ja-JP" }) {
        let selection = try ProviderConfig().editing(["systemVoice": voice.identifier, "rate": 1.3])
        let utterance = try ProviderPlayback.utterance(ProviderAudio.preview, config: selection, lang: "ja")
        try verify(utterance.voice?.identifier == voice.identifier && utterance.rate == 1.3 * AVSpeechUtteranceDefaultSpeechRate,
                   "installed Japanese voice and native utterance speed")
    }
    try FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
    let legacy = digest("古い音声") + ".mp3"
    try ProviderAudio.encodeWAV(ProviderFixtures.wav).write(to: cache.appendingPathComponent(legacy))
    let restored = try await rpc("tts", ["text": "古い音声"])
    try verify(restored.flag("cached") && restored.str("audioUrl").hasSuffix(legacy), "legacy audio cache")
    let aiKey = "fixture-chat-" + UUID().uuidString
    let speechKey = "fixture-speech-" + UUID().uuidString
    let base = "https://one.example/v1"
    let saved = try await rpc("providerSave", ["baseURL": base, "chatKey": aiKey, "ttsKey": speechKey,
                                                "engine": "ai", "ttsBaseURL": "https://speech.example/v1", "rate": 0.65])
    let metadata = try String(contentsOf: root.appendingPathComponent("provider-settings.json"), encoding: .utf8)
    let exposed = try jsonString(saved) + metadata
    try verify(saved.flag("chatReady") && !saved.str("chatKeyMask").isEmpty && !exposed.contains(aiKey) && !exposed.contains(speechKey),
               "masked credentials and non-secret settings")
    let reloaded = try Providers(directory: root, qa: true)
    try verify(!reloaded.status.flag("chatReady") && reloaded.status.flag("setupComplete"), "QA secrets die with store; settings persist")
    try rejects("partial credential update") {
        try provider.settings.save(["chatKey": "staged-test-only", "ttsKey": "invalid\nheader"])
    }
    try verify(try provider.settings.credentials(.chat).1 == aiKey && provider.settings.credentials(.tts).1 == speechKey,
               "failed two-key edit retains the previous pair")
    let latency = try await rpc("providerTest", ["model": "fixture"])
    try verify(latency.flag("mocked") && latency.int("latencyMs") >= 0, "latency")
    func header() -> String? { requests.last?.value(forHTTPHeaderField: "Authorization") }
    try verify(header() == "Bearer " + aiKey, "same endpoint retains key")
    try verify(try ProviderHTTP.object(requests.last!.httpBody!).int("max_tokens") == 1, "one-token probe")
    for draft in ["https://two.example/v1", "https://one.example/other", "https://one.example:8443/v1",
                  "http://localhost:11434/v1"] {
        _ = try await rpc("providerTest", ["baseURL": draft])
        try verify(header() == nil, "host, path, port or scheme change isolates key")
    }
    for url in ["http://example.com/v1", "http://localhost.example/v1", "https://a:b@example.com", "https://host/v1?x=1",
                "https://host/v1#x", "https://host/v1/../other", "https://host\\path"] {
        try rejects("endpoint") { _ = try ProviderEndpoint.base(url) }
    }
    try verify(try ProviderEndpoint.base("HTTPS://ONE.EXAMPLE:443/v1/") == base, "canonical endpoint")
    let delegate = ProviderHTTPDelegate()
    let req = URLRequest(url: URL(string: base)!)
    let ephemeral = URLSession(configuration: .ephemeral)
    let task = ephemeral.dataTask(with: req) // Deliberately never resumed.
    defer { ephemeral.invalidateAndCancel() }
    var followed = true
    delegate.urlSession(ephemeral, task: task, willPerformHTTPRedirection: HTTPURLResponse(
        url: req.url!, statusCode: 307, httpVersion: nil, headerFields: [:])!, newRequest: req) { followed = $0 != nil }
    try verify(!followed, "redirect refusal")
    try rejects("redirection response") { try ProviderHTTP.check(307) }

    let repaired = try ProviderDeck.parse("说明\n```json\n[{\"word\":\"ｶﾞﾗｽ\",\"reading\":\"あ\",\"meaning\":\"括号 ]、\\\"引用\\\"\n换行\u{01}\",\"pitch\":\"①\",\"examples\":[{\"type\":\"変\",\"kanji\":\"あった\",},],},{\"word\":\"ガラス\",\"reading\":\"あ\"},]\n```")
    try verify(repaired.count == 1 && repaired[0].str("word") == "ガラス" && repaired[0].str("pitch") == "①"
               && repaired[0].str("meaning").contains("\n换行") && (repaired[0]["examples"] as? [Row])?.first?.str("type") == "変",
               "JSON fences, controls, escaped quotes, trailing commas, NFKC and conjugation")
    try rejects("truncated deck") { _ = try ProviderDeck.parse("[{\"word\":\"日本語\",\"examples\":[]}") }
    try rejects("remote image") { _ = try ProviderDeck.content(text: "", images: ["https://example.com/image.jpg"]) }
    let png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5Wl10AAAAASUVORK5CYII="
    let extracted = try await rpc("extract_deck", ["text": "歩く、静か", "images": [png]])
    try verify((extracted["cards"] as? [Row])?.count == 2, "multimodal canonical cards")
    let body = try ProviderHTTP.object(requests.last!.httpBody!)
    let multimodal = (body["messages"] as? [Row])?.last?["content"] as? [Row]
    try verify(multimodal?.last?.str("type") == "image_url" && multimodal?.first?.str("text") == "歩く、静か", "vision envelope")
    _ = try await provider.extractDeck(text: "静か")
    let plain = try ProviderHTTP.object(requests.last!.httpBody!)
    try verify((plain["messages"] as? [Row])?.last?.str("content") == "静か", "text-only envelope")

    let word: Row = ["text": "音声"]
    let clip = try await rpc("tts", word)
    try verify(header() == "Bearer " + speechKey && requests.last?.url?.path == "/v1/audio/speech", "separate TTS key")
    let file = cache.appendingPathComponent(URL(string: clip.str("audioUrl"))!.lastPathComponent)
    try verify(try ProviderAudio.validMP3(Data(contentsOf: file)), "decodable MP3 file")
    let count = requests.count
    let cached = try await rpc("tts", word)
    try verify(cached.flag("cached") && cached.str("audioUrl") == clip.str("audioUrl") && requests.count == count, "offline replay")
    let preview = try await rpc("providerPreview", ["backend": "minimax", "ttsBaseURL": "https://mini.example/v1"])
    try verify(!preview.str("audioUrl").isEmpty && header() == nil && requests.last?.url?.path == "/v1/t2a_v2", "MiniMax and draft isolation")
    for backend in ["minimax", "openai"] {
        var draft: Row = ["engine": "ai", "backend": backend, "voice": "", "englishAiVoice": ""]
        func checkVoice(_ lang: String, _ expected: String) async throws -> String {
            draft["lang"] = lang
            let result = try await rpc("providerPreview", draft)
            let body = try ProviderHTTP.object(requests.last!.httpBody!)
            let actual = backend == "minimax" ? (body["voice_setting"] as? Row)?.str("voice_id") : body.str("voice")
            try verify(actual == expected, "\(backend) sends \(expected) for \(lang)")
            return result.str("audioUrl")
        }
        let ja = backend == "minimax" ? "Japanese_KindLady" : "alloy"
        let en = backend == "minimax" ? "English_Graceful_Lady" : "alloy"
        let firstJa = try await checkVoice("ja", ja)
        let firstEn = try await checkVoice("en", en)
        draft["voice"] = "custom-ja"
        let customJa = try await checkVoice("ja", "custom-ja")
        let sameEn = try await checkVoice("en", en)
        draft["englishAiVoice"] = "custom-en"
        let customEn = try await checkVoice("en", "custom-en")
        let sameJa = try await checkVoice("ja", "custom-ja")
        try verify(customJa != firstJa && sameEn == firstEn && customEn != firstEn && sameJa == customJa,
                   "cache tracks only the effective voice for its language")
        draft["voice"] = ja
        draft["englishAiVoice"] = en
        let explicitJa = try await checkVoice("ja", ja)
        let explicitEn = try await checkVoice("en", en)
        try verify(explicitJa == firstJa && explicitEn == firstEn, "explicit and automatic voices share cache")
    }
    _ = try await rpc("providerSave", ["englishAiVoice": "saved-en"])
    let reloadedSpeech = try Providers(directory: root, qa: true)
    try verify(reloadedSpeech.settings.current.englishAiVoice == "saved-en", "English AI voice persists")
    var oldConfig = try ProviderHTTP.object(JSONEncoder().encode(provider.settings.current))
    oldConfig.removeValue(forKey: "englishAiVoice")
    let migrated = try JSONDecoder().decode(ProviderConfig.self, from: jsonData(oldConfig))
    try verify(migrated.effectiveVoice(lang: "en") == "alloy", "older configurations keep an English default")
    _ = try await rpc("providerSave", ["backend": "voicevox", "ttsBaseURL": "http://127.0.0.1:50021", "voice": ""])
    let requestCount = requests.count
    let englishFallback = try await rpc("tts", ["text":"begin", "lang":"en"])
    try verify(englishFallback.flag("spoken") && requests.count == requestCount, "English bypasses VOICEVOX")
    for locale in ["en-US","en-GB"] {
        let config = try ProviderConfig().editing(["englishLocale":locale, "rate":0.8])
        if ProviderPlayback.voices.contains(where:{ $0.language == locale }) {
            try verify(try ProviderPlayback.utterance("begin", config:config, lang:"en").voice?.language == locale, "English system accent")
        }
    }
    _ = try await rpc("providerPreview", ["lang":"en", "backend":"minimax", "voice":"fixture", "ttsBaseURL":"https://mini.example/v1"])
    try verify(try ProviderHTTP.object(requests.last!.httpBody!).str("language_boost") == "English", "English MiniMax pronunciation")
    let vox = try await rpc("tts", ["text": "歩く & 明日？", "cacheOnly": true])
    let urls = requests.suffix(2).compactMap(\.url)
    try verify(urls.map(\.path) == ["/audio_query", "/synthesis"] && header() == nil, "VOICEVOX two-stage request")
    let query = URLComponents(url: urls[0], resolvingAgainstBaseURL: false)?.queryItems
    try verify(query?.first { $0.name == "text" }?.value == "歩く & 明日？", "VOICEVOX query escaping")
    try verify(try ProviderHTTP.object(requests.last!.httpBody!).double("speedScale") == 0.65, "speech rate")
    let voxMP3 = try Data(contentsOf: cache.appendingPathComponent(URL(string: vox.str("audioUrl"))!.lastPathComponent))
    try verify(ProviderAudio.validMP3(voxMP3) && !voxMP3.starts(with: Data("RIFF".utf8)), "VOICEVOX WAV encoded as MP3")
    try verify(preview.str("audioUrl") != clip.str("audioUrl"), "cache identity")
    try rejects("unsupported speed") { _ = try provider.settings.current.editing(["rate": 1.35]) }
    try rejects("short WAV") { _ = try ProviderAudio.encodeWAV(Data("RIFF".utf8)) }
    lock.withLock { rejectSpeech = true }
    var previewError: Error?
    do { _ = try await rpc("providerPreview") } catch { previewError = error }
    try verify(previewError?.localizedDescription == "模拟连接失败。", "AI preview surfaces provider error")
    let fallback = try await rpc("tts", ["text": "音声がない"])
    try verify(fallback.flag("spoken") && !fallback.str("notice").isEmpty, "failed backend falls back to system")
    var preCacheFailed = false
    do { _ = try await rpc("tts", ["text": "失敗", "cacheOnly": true]) } catch { preCacheFailed = true }
    try verify(preCacheFailed, "background pre-cache failure is silent")
    _ = try await rpc("providerSave", ["clearChatKey": true])
    try verify(provider.status.str("chatKeyMask").isEmpty && provider.status.str("ttsKeyMask").isEmpty, "explicit clear and backend rebinding")
    let local = try await rpc("providerSave", ["section": "chat", "baseURL": "http://localhost:11434/v1", "model": "qwen2.5:7b"])
    try verify(local.flag("chatReady") && local.str("chatKeyMask").isEmpty, "local keyless model and chat-only save")
    let ttsOnly = try await rpc("providerSave", ["section": "tts", "engine": "system", "rate": 1.15])
    try verify(ttsOnly.flag("ttsReady") && (ttsOnly["config"] as? Row)?.str("model") == "qwen2.5:7b", "tts-only save preserves chat config")
    let queuedSpeech = try await rpc("tts", ["text": "続けて読む", "queue": true])
    try verify(queuedSpeech.flag("spoken"), "queued system speech")

    // Verify <think> reasoning tag stripping (MiniMax-M3, DeepSeek reasoner, etc.).
    try verify(Providers.stripThinkTags("普通回复") == "普通回复", "plain text unchanged")
    try verify(Providers.stripThinkTags("<think>第一步\n第二步</think>\n正式讲解") == "正式讲解", "multiline think block stripped")
    try verify(Providers.stripThinkTags("<THINK>plan</THINK> [{\"word\":\"猫\",\"reading\":\"ねこ\",\"meaning\":\"猫\"}]").hasPrefix("["), "case-insensitive think stripped before JSON")
    try verify(Providers.stripThinkTags("<think>only thinking</think>").isEmpty, "think-only content becomes empty")
    try verify(Providers.stripThinkTags("<think>unclosed reasoning truncated").isEmpty, "unclosed leading think block stripped")
    try verify(Providers.stripThinkTags("例句里包含 <think>标签</think> 示例") == "例句里包含 <think>标签</think> 示例", "mid-content literal think preserved")
    let thinkProvider = try Providers(testDirectory: root) { _ in
        try jsonData(["choices": [["message": ["content": "<think>思考中</think>\n[{\"word\":\"桜\",\"reading\":\"さくら\",\"meaning\":\"樱花\"}]"]]]])
    }
    let thinkCards = try await thinkProvider.extractDeck(text: "桜", lang: "ja")
    try verify(thinkCards.count == 1 && thinkCards[0].str("word") == "桜", "deck extraction strips think tags")
}
