import AVFoundation
import Foundation
import Speech
import UIKit

/// 语音输入（首版）：前台单次录音 → 端侧转写 → 把文字交回网页草稿。
///
/// 边界：
/// - 原始音频只在内存里流转（`AVAudioEngine` 的 tap 直接喂给识别请求），不落盘、不外发；
///   日志只记状态与错误码，不记文本。
/// - 只用端侧识别：`supportsOnDeviceRecognition` 为真才设 `requiresOnDeviceRecognition = true`，
///   端侧不可用就明确失败，交给网页提示继续打字。
/// - 每次录音只有一个终态：`done`（唯一带文字）、`empty`、`error`、`cancelled`。
///   终态发出后同一 session 的任何回调都丢弃，网页因此不会收到第二次结果。
@MainActor
final class VoiceInputController {
    static let shared = VoiceInputController()

    /// 单次录音上限：到时自动停止采集并等终稿。
    static let maxDuration: TimeInterval = 30
    /// 停止采集后最多等多久拿终稿。
    static let finalResultTimeout: TimeInterval = 5

    enum State: String {
        /// 正在等麦克风与语音识别授权（权限对话框期间保持这一状态）。
        case requesting
        /// 正在采集。
        case listening
        /// 已停止采集，正在等终稿。
        case transcribing
        /// 成功终态：唯一带文字的状态。
        case done
        /// 终态：没有有效文本。
        case empty
        /// 终态：失败，带错误码。
        case error
        /// 终态：被取消或被打断。
        case cancelled
    }

    /// (sessionId, state, text, code)。由壳层接线，指向当前 WebView。
    var emit: ((String, String, String?, String?) -> Void)?

    private var sessionId: String?
    private var engine: AVAudioEngine?
    private var tapInstalled = false
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    private var maxDurationTimer: Timer?
    private var finalTimer: Timer?
    private var observers: [NSObjectProtocol] = []
    private var bestText = ""
    private var settled = false
    private var stopping = false

    private init() {}

    // MARK: - 网页动作

    func start(sessionId: String) {
        // 上一次录音还没结束就被新的一次顶掉：旧会话必须拿到终态，不能悬着。
        if let current = self.sessionId { cancel(sessionId: current, code: "superseded") }
        self.sessionId = sessionId
        settled = false
        stopping = false
        bestText = ""
        observeLifecycle()
        send(.requesting)
        Task { await authorizeAndBegin(sessionId: sessionId) }
    }

    func stop(sessionId: String) {
        // 只有真的在采集时才能停：等授权期间没有可停的采集，交给 cancel 作废。
        guard self.sessionId == sessionId, !settled, !stopping, engine != nil else { return }
        stopping = true
        stopCapture()
        send(.transcribing)
        finalTimer = Timer.scheduledTimer(withTimeInterval: Self.finalResultTimeout, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.finishAfterStop() }
        }
    }

    /// 停止采集后没等到终稿：与识别器以错误收尾同一口径——已经识别出文字就按成功交付，
    /// 没有文字才让网页提示重试。把用户已经说清楚的话丢掉比提示重试更糟，
    /// 超时只是没等到终稿，不是用户没说。
    private func finishAfterStop() {
        guard let sessionId, !settled else { return }
        if stopping, !bestText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            settle(sessionId: sessionId, text: bestText)
        } else {
            fail(code: "timeout")
        }
    }

    func cancel(sessionId: String, code: String = "cancelled") {
        guard self.sessionId == sessionId, !settled else { return }
        terminal(.cancelled, text: nil, code: code)
    }

    /// 页面导航、内容进程退出等壳层事件：当前录音（若有）立即作废。
    func cancelActive(code: String) {
        guard let sessionId else { return }
        cancel(sessionId: sessionId, code: code)
    }

    // MARK: - 授权与采集

    private func authorizeAndBegin(sessionId: String) async {
        guard isCurrent(sessionId) else { return }
        let microphone = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            AVAudioApplication.requestRecordPermission { granted in continuation.resume(returning: granted) }
        }
        guard isCurrent(sessionId) else { return }
        guard microphone else { fail(code: "microphone_denied"); return }

        let status = await withCheckedContinuation { (continuation: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
        guard isCurrent(sessionId) else { return }
        guard status == .authorized else { fail(code: "speech_denied"); return }

        // 权限对话框期间用户可能已经切走：只在前台开始录音。
        guard UIApplication.shared.applicationState == .active else { fail(code: "not_foreground"); return }
        beginCapture(sessionId: sessionId)
    }

    private func beginCapture(sessionId: String) {
        guard isCurrent(sessionId) else { return }
        guard let recognizer = Self.recognizer(), recognizer.isAvailable, recognizer.supportsOnDeviceRecognition else {
            fail(code: "on_device_unavailable")
            return
        }
        let audioSession = AVAudioSession.sharedInstance()
        do {
            try audioSession.setCategory(.record, mode: .measurement, options: [.duckOthers])
            try audioSession.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            print("Along voice: state=error code=audio_session_failed")
            fail(code: "audio_session_failed")
            return
        }
        let engine = AVAudioEngine()
        // 先挂到会话上：后面任何一步失败都要能移除 tap 并停掉这个引擎。
        self.engine = engine
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { fail(code: "no_input"); return }

        let request = SFSpeechAudioBufferRecognitionRequest()
        self.request = request
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak request] buffer, _ in
            request?.append(buffer)
        }
        tapInstalled = true
        engine.prepare()
        do { try engine.start() } catch {
            print("Along voice: state=error code=capture_failed")
            fail(code: "capture_failed")
            return
        }

        self.recognizer = recognizer
        // 回调必须认自己创建时的会话：被新一次 start 顶掉的旧任务，cancel() 之后仍会回调，
        // 那时 sessionId 已经是新会话、settled 也被重置为 false，不比对就会把旧任务的错误
        // 当成新会话的终态，或者把旧录音的终稿交给新会话。
        let owner = sessionId
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor in self?.handle(sessionId: owner, result: result, error: error) }
        }
        send(.listening)
        maxDurationTimer = Timer.scheduledTimer(withTimeInterval: Self.maxDuration, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self, let current = self.sessionId else { return }
                self.stop(sessionId: current)
            }
        }
    }

    private func handle(sessionId owner: String, result: SFSpeechRecognitionResult?, error: Error?) {
        guard let sessionId, sessionId == owner, !settled else { return }
        if let result {
            let text = result.bestTranscription.formattedString
            if !text.isEmpty { bestText = text }
            if result.isFinal {
                settle(sessionId: sessionId, text: bestText)
                return
            }
        }
        guard let error else { return }
        print("Along voice: state=\(stopping ? "stopping" : "listening") code=recognition_failed")
        // 停止采集后识别器常以错误收尾（例如全程静音）：已经识别出文字就按成功交付，
        // 没有文字才让网页提示重试——把用户已经说清楚的话丢掉比提示重试更糟。
        if stopping, !bestText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            settle(sessionId: sessionId, text: bestText)
        } else {
            fail(code: stopping ? "no_speech" : "recognition_failed")
        }
    }

    // MARK: - 终态与清理

    private func settle(sessionId: String, text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { terminal(.empty, text: nil, code: nil) }
        else { terminal(.done, text: trimmed, code: nil) }
    }

    private func fail(code: String) {
        terminal(.error, text: nil, code: code)
    }

    private func terminal(_ state: State, text: String?, code: String?) {
        guard let sessionId, !settled else { return }
        settled = true
        cleanup()
        self.sessionId = nil
        print("Along voice: state=\(state.rawValue) code=\(code ?? "-")")
        emit?(sessionId, state.rawValue, text, code)
    }

    private func send(_ state: State) {
        guard let sessionId, !settled else { return }
        print("Along voice: state=\(state.rawValue)")
        emit?(sessionId, state.rawValue, nil, nil)
    }

    private func isCurrent(_ sessionId: String) -> Bool {
        self.sessionId == sessionId && !settled
    }

    private func stopCapture() {
        maxDurationTimer?.invalidate()
        maxDurationTimer = nil
        if let engine {
            if tapInstalled { engine.inputNode.removeTap(onBus: 0) }
            engine.stop()
        }
        tapInstalled = false
        engine = nil
        request?.endAudio()
    }

    private func cleanup() {
        maxDurationTimer?.invalidate()
        maxDurationTimer = nil
        finalTimer?.invalidate()
        finalTimer = nil
        task?.cancel()
        task = nil
        if let engine {
            if tapInstalled { engine.inputNode.removeTap(onBus: 0) }
            engine.stop()
        }
        tapInstalled = false
        engine = nil
        request?.endAudio()
        request = nil
        recognizer = nil
        bestText = ""
        stopping = false
        removeObservers()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    // MARK: - 生命周期

    private func observeLifecycle() {
        removeObservers()
        let center = NotificationCenter.default
        let cancel: (String) -> Void = { [weak self] code in
            Task { @MainActor in self?.cancelActive(code: code) }
        }
        observers.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            cancel("interrupted")
        })
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            cancel("backgrounded")
        })
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(), queue: .main) { _ in
            cancel("interrupted")
        })
    }

    private func removeObservers() {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
    }

    // MARK: - 识别器

    /// 按系统首选语言挑识别器；简体中文以 `zh-CN` 为首个真机验收语种。
    static func preferredLocale() -> Locale {
        let supported = SFSpeechRecognizer.supportedLocales()
        func pick(_ identifier: String) -> Locale? {
            supported.first(where: { $0.identifier.replacingOccurrences(of: "_", with: "-").caseInsensitiveCompare(identifier) == .orderedSame })
        }
        for preferred in Locale.preferredLanguages {
            let normalized = preferred.replacingOccurrences(of: "_", with: "-")
            if let exact = pick(normalized) { return exact }
            let lower = normalized.lowercased()
            if lower.hasPrefix("zh-hant-hk") || lower.hasPrefix("zh-hk"), let match = pick("zh-HK") { return match }
            if lower.hasPrefix("zh-hant") || lower.hasPrefix("zh-tw"), let match = pick("zh-TW") { return match }
            if lower.hasPrefix("zh"), let match = pick("zh-CN") { return match }
            if let language = Locale(identifier: normalized).language.languageCode?.identifier,
               let match = supported.first(where: { $0.language.languageCode?.identifier == language }) { return match }
        }
        return Locale(identifier: "zh-CN")
    }

    private static func recognizer() -> SFSpeechRecognizer? {
        SFSpeechRecognizer(locale: preferredLocale())
    }
}
