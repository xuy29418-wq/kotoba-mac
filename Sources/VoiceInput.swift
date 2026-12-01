import AVFoundation
import Speech

#if os(iOS)
func configurePlaybackSession() throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
    try session.setActive(true)
}
#endif

final class VoiceInput {
    let engine = AVAudioEngine()
    var task: SFSpeechRecognitionTask?, request: SFSpeechAudioBufferRecognitionRequest?
    private var generation = UUID()
    var installed = false
    func stop() {
        #if os(iOS)
        let wasRecording = installed
        #endif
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
        #if os(iOS)
        if wasRecording { try? configurePlaybackSession() }
        #endif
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
        #if os(iOS)
        let audio = AVAudioSession.sharedInstance()
        try audio.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .duckOthers])
        try audio.setActive(true)
        #endif
        let node = engine.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.sampleRate > 0 && format.channelCount > 0 else {
            #if os(iOS)
            try? configurePlaybackSession()
            #endif
            throw fail("没有可用的麦克风输入。")
        }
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
