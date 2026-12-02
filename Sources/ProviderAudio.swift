import AVFoundation
import Foundation

enum ProviderAudio {
    static let preview = "こんにちは、今日も一緒に日本語を勉強しましょう"

    static func filename(_ config: ProviderConfig, text: String, lang: String = "ja") throws -> String {
        let identity: [Any] = [1, config.backend, config.ttsBaseURL, config.ttsModel, config.effectiveVoice(lang: lang), config.rate, lang, text]
        return "tts-" + digest(try jsonString(identity)) + ".mp3"
    }

    static func cached(_ file: URL) -> Bool {
        let attrs = try? FileManager.default.attributesOfItem(atPath: file.path)
        return (attrs?[.type] as? FileAttributeType) == .typeRegular && (attrs?[.size] as? NSNumber)?.intValue ?? 0 > 0
    }

    static func generate(_ text: String, config: ProviderConfig, key: String, http: ProviderHTTP, lang: String = "ja") async throws -> Data {
        let base = config.ttsBaseURL
        if !http.isolated, key.isEmpty, !ProviderEndpoint.local(URL(string: base)?.host) {
            throw fail("尚未配置语音密钥。")
        }
        let audio: Data
        switch config.backend {
        case "voicevox":
            let speaker = URLQueryItem(name: "speaker", value: config.effectiveVoice(lang: lang))
            let query = try await http.post(base, route: "audio_query", key: "",
                                            query: [speaker, URLQueryItem(name: "text", value: text)], timeout: 8)
            var body = try ProviderHTTP.object(query)
            body["speedScale"] = config.rate
            body["outputStereo"] = false
            body["outputSamplingRate"] = 24000
            let wav = try await http.post(base, route: "synthesis", key: "", body: body, query: [speaker], timeout: 15)
            audio = try encodeWAV(wav)
        case "minimax":
            let body: Row = ["model": config.ttsModel, "text": text, "stream": false, "language_boost": lang == "en" ? "English" : "Japanese",
                             "output_format": "hex", "voice_setting": ["voice_id": config.effectiveVoice(lang: lang), "speed": config.rate],
                             "audio_setting": ["sample_rate": 32000, "bitrate": 128000, "format": "mp3", "channel": 1]]
            let data = try await http.post(base, route: "t2a_v2", key: key, body: body, timeout: 15)
            let response = try ProviderHTTP.object(data)
            if let status = response["base_resp"] as? Row, status.int("status_code") != 0 {
                let code = status.int("status_code")
                let msg = status.str("status_msg")
                if code == 1004 || msg.lowercased().contains("login fail") || msg.lowercased().contains("invalid api key") {
                    throw fail("MiniMax 认证失败（\(code)）：国内平台账号请填 https://api.minimaxi.com/v1，国际账号请填 https://api.minimax.io/v1，并确认填写的是开放平台 API Key。")
                }
                let detail = msg.isEmpty ? "" : "：\(msg)"
                throw fail("MiniMax 语音服务返回错误（\(code)\(detail)）。请检查 Base URL、音色 Voice ID 与余额。")
            }
            guard let hex = (response["data"] as? Row)?["audio"] as? String else { throw fail("MiniMax 没有返回音频。") }
            audio = try decodeHex(hex)
        default:
            let body: Row = ["model": config.ttsModel, "voice": config.effectiveVoice(lang: lang), "input": text,
                             "response_format": "mp3", "speed": config.rate]
            audio = try await http.post(base, route: "audio/speech", key: key, body: body, timeout: 15)
        }
        guard validMP3(audio) else { throw fail("语音服务没有返回可播放的 MP3。") }
        return audio
    }

    static func validMP3(_ data: Data) -> Bool {
        guard data.count > 4, data.starts(with: Data("ID3".utf8)) || (data[0] == 0xff && data[1] & 0xe6 == 0xe2)
        else { return false }
        // Use the native decoder so an HTML error or damaged response cannot poison the persistent cache.
        return (try? AVAudioPlayer(data: data, fileTypeHint: AVFileType.mp3.rawValue).duration) ?? 0 > 0
    }

    private static func decodeHex(_ hex: String) throws -> Data {
        let digits = hex.utf8
        guard !digits.isEmpty, digits.count.isMultiple(of: 2) else { throw fail("语音服务返回的音频编码无效。") }
        func nibble(_ digit: UInt8) throws -> UInt8 {
            switch digit {
            case 48...57: return digit - 48
            case 65...70: return digit - 55
            case 97...102: return digit - 87
            default: throw fail("语音服务返回的音频编码无效。")
            }
        }
        var bytes = Data(capacity: digits.count / 2), iterator = digits.makeIterator()
        while let high = iterator.next(), let low = iterator.next() {
            bytes.append(try nibble(high) << 4 | nibble(low))
        }
        return bytes
    }

    // VOICEVOX's requested output is mono signed 16-bit PCM. Walk RIFF chunks so unknown metadata
    // or a padded chunk before the audio does not affect the samples.
    static func encodeWAV(_ data: Data) throws -> Data {
        let error = fail("VOICEVOX 返回了无效的单声道 PCM WAV。")
        guard data.count >= 44, data.count <= 32_000_000 else { throw error }
        func integer(_ i: Int, _ length: Int) -> Int {
            (0..<length).reduce(0) { $0 | (Int(data[i + $1]) << ($1 * 8)) }
        }
        func tag(_ i: Int) -> String { String(decoding: data[i..<i+4], as: UTF8.self) }
        guard tag(0) == "RIFF", tag(8) == "WAVE" else { throw error }
        let end = integer(4, 4) + 8
        guard end <= data.count else { throw error }
        var cursor = 12, rate = 0, pcm: Range<Int>?
        while cursor + 8 <= end {
            let start = cursor + 8, size = integer(cursor + 4, 4)
            guard start + size <= end else { throw error }
            switch tag(cursor) {
            case "fmt ":
                guard size >= 16, integer(start, 2) == 1, integer(start + 2, 2) == 1,
                      integer(start + 14, 2) == 16 else { throw error }
                rate = integer(start + 4, 4)
            case "data": pcm = start..<(start + size)
            default: break
            }
            cursor = start + size + size % 2
        }
        guard (8000...48000).contains(rate), let pcm, !pcm.isEmpty, pcm.count.isMultiple(of: 2),
            pcm.count <= rate * 2 * 360 else { throw error }
        let samples = stride(from: pcm.lowerBound, to: pcm.upperBound, by: 2).map { Int16(truncatingIfNeeded: integer($0, 2)) }
        let encoder = try MP3Encoder(options: MP3EncoderOptions(sampleRate: rate, bitrateKbps: 64, mode: .mono))
        return encoder.encode(samples: samples)
    }
}

@MainActor
final class ProviderPlayback: NSObject, AVSpeechSynthesizerDelegate {
    private var synthesizer: AVSpeechSynthesizer?
    private(set) var generation: UInt64 = 0
    var onSpeechEnd: (@MainActor (UInt64) -> Void)?
    var onSpeechStart: (@MainActor (UInt64, Int) -> Void)?
    private var nextSpeechID: UInt64 = 0
    private var speechIDs: [ObjectIdentifier: (id: UInt64, request: Int)] = [:]
    private var waiters: [ObjectIdentifier: CheckedContinuation<Void, Never>] = [:]

    func stop() {
        generation &+= 1
        synthesizer?.stopSpeaking(at: .immediate)
        for key in Array(speechIDs.keys) { finish(key) }
    }

    private func finish(_ key: ObjectIdentifier) {
        if let speech = speechIDs.removeValue(forKey: key) { onSpeechEnd?(speech.id) }
        waiters.removeValue(forKey: key)?.resume()
    }

    static var voices: [AVSpeechSynthesisVoice] {
        AVSpeechSynthesisVoice.speechVoices().filter { ["ja-JP", "en-US", "en-GB"].contains($0.language) }
    }

    static func utterance(_ text: String, config: ProviderConfig, lang: String) throws -> AVSpeechUtterance {
        let locale = lang == "en" ? config.englishLocale ?? "en-US" : "ja-JP"
        let id = lang == "en" ? config.englishVoice ?? "" : config.systemVoice
        let voice = voices.first { $0.language == locale && $0.identifier == id } ?? AVSpeechSynthesisVoice(language: locale)
        guard let voice else { throw fail("请在系统朗读设置中下载对应语言的音色。") }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        utterance.rate = Float(config.rate) * AVSpeechUtteranceDefaultSpeechRate
        return utterance
    }

    func speak(_ text: String, config: ProviderConfig, isolated: Bool, lang: String = "ja", waitEnded: Bool = false, request: Int = 0) async throws -> UInt64? {
        guard !isolated else { return nil }
        let utterance = try Self.utterance(text, config: config, lang: lang)
        #if os(iOS)
        try configurePlaybackSession()
        #endif
        if synthesizer == nil {
            let synth = AVSpeechSynthesizer()
            synth.delegate = self
            synthesizer = synth
        }
        nextSpeechID += 1
        let id = nextSpeechID
        let key = ObjectIdentifier(utterance)
        speechIDs[key] = (id, request)
        if waitEnded {
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                waiters[key] = cont
                synthesizer?.speak(utterance)
            }
        } else {
            synthesizer?.speak(utterance)
        }
        return id
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
        Task { @MainActor in
            if let speech = speechIDs[ObjectIdentifier(utterance)] { onSpeechStart?(speech.id, speech.request) }
        }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finish(ObjectIdentifier(utterance)) }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        Task { @MainActor in self.finish(ObjectIdentifier(utterance)) }
    }
}

actor ProviderAudioCache {
    private var pending: [URL: Task<Void, Error>] = [:]

    // Coalesce a playback and a pre-cache for the same file. Atomic replacement keeps an
    // earlier recording usable if a request, encode or write fails.
    func fill(_ target: URL, refresh: Bool, generate: @escaping () async throws -> Data) async throws -> Bool {
        if !refresh {
            if ProviderAudio.cached(target) { return true }
            if let active = pending[target] {
                try await active.value
                return true
            }
        }
        let task = Task {
            let data = try await generate()
            try validateDestination(target)
            try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true,
                                                    attributes: [.posixPermissions: 0o700])
            try data.write(to: target, options: .atomic)
        }
        if !refresh { pending[target] = task }
        defer { if !refresh { pending.removeValue(forKey: target) } }
        try await task.value
        return false
    }
}
