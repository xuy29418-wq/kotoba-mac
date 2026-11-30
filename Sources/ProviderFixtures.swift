import Foundation

/// In-process responses for isolated QA. This type has no socket, credential or filesystem access.
enum ProviderFixtures {
    static let deck = #"[{"word":"歩く","reading":"あるく","furigana":"歩[ある]く","pitch":"②","pos":"自動1","meaning":"步行","variants":"","examples":[{"type":"","kanji":"駅まで歩く。","furigana":"駅[えき]まで歩[ある]く。","meaning":"步行到车站。"},{"type":"変","label":"て形","kanji":"歩いて","reading":"あるいて","meaning":"て形"}]},{"word":"静か","reading":"しずか","furigana":"静[しず]か","pitch":"","pos":"形動","meaning":"安静","variants":"","examples":[{"type":"変","label":"过去","kanji":"静かだった","reading":"しずかだった","meaning":"过去式"}]}]"#

    static let wav: Data = {
        let count = 7200
        var bytes = Data()
        func tag(_ name: String) { bytes.append(contentsOf: name.utf8) }
        func number(_ value: Int, _ length: Int) {
            for i in 0..<length { bytes.append(UInt8(truncatingIfNeeded: value >> (i * 8))) }
        }
        tag("RIFF"); number(36 + 2 * count, 4); tag("WAVE"); tag("fmt "); number(16, 4)
        number(1, 2); number(1, 2); number(24000, 4); number(48000, 4); number(2, 2); number(16, 2)
        tag("data"); number(count * 2, 4)
        for n in 0..<count { number(Int(2000 * sin(Double(n) * 2 * .pi * 440 / 24000)), 2) }
        return bytes
    }()

    static func response(for request: URLRequest) throws -> Data {
        switch request.url?.lastPathComponent {
        case "completions":
            let body = try ProviderHTTP.object(request.httpBody ?? Data())
            let instruction = (body["messages"] as? [Row])?.first?.str("content") ?? ""
            let content: String
            if instruction.contains("目标语言：en") { content = try jsonString(Array(StarterDeck.cards("en").prefix(4))) }
            else if instruction.contains("JSON 数组") { content = deck }
            else { content = "这是隔离测试的学习回复。" }
            return try jsonData(["choices": [["message": ["content": content], "finish_reason": "stop"]]])
        case "audio_query": return try jsonData(["accent_phrases": [], "speedScale": 1.0])
        case "synthesis": return wav
        case "speech": return try ProviderAudio.encodeWAV(wav)
        case "t2a_v2":
            let hex = try ProviderAudio.encodeWAV(wav).map { String(format: "%02x", $0) }.joined()
            return try jsonData(["data": ["audio": hex], "base_resp": ["status_code": 0]])
        default: throw fail("未知的 QA 模拟接口。")
        }
    }
}
