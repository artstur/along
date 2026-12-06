import SwiftUI
import WebKit
import CryptoKit
import Security
import CFNetwork
import ObjectiveC
import UserNotifications

@main
struct AlongHealthApp: App {
    @UIApplicationDelegateAdaptor(HealthDeliveryAppDelegate.self) private var healthDelegate
    @StateObject private var bridge = AlongBridgeModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ZStack {
                AlongWebView(bridge: bridge)
                    .ignoresSafeArea(edges: .bottom)
                if bridge.webLoading {
                    ProgressView("正在加载 Along…")
                        .foregroundStyle(.secondary)
                } else if let error = bridge.webError {
                    ContentUnavailableView("页面暂时无法加载", systemImage: "wifi.exclamationmark",
                                           description: Text(error))
                }
            }
                .sheet(isPresented: $bridge.showSheet, onDismiss: { bridge.dismissIfPending() }) {
                    HealthSyncSheet(bridge: bridge)
                        .interactiveDismissDisabled(bridge.busy)
                }
                .sheet(item: $bridge.okxConnection, onDismiss: { bridge.finishOkx() }) { connection in
                    OKXConnectionSheet(goalID: connection.goalID, onClose: { bridge.okxConnection = nil })
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { bridge.resumeForeground(); bridge.refreshVisibleDocument() }
                    if phase == .background { bridge.pauseForeground() }
                }
        }
    }
}

// 健康导入一次只允许一个：后来的请求也必须拿到明确的答复，不能被悄悄丢掉，
// 否则网页那边的 Promise 会永远悬着，用户只会看到「点了没反应」。
enum HealthImportAdmission {
    /// 返回 nil 表示可以开始导入；否则是必须答复给网页的失败结果。
    static func refusal(pending: String?) -> [String: Any]? {
        pending == nil ? nil : ["ok": false, "error": "已有健康数据导入正在进行"]
    }
}

// 内容进程退出后的恢复状态机：不依赖 UIKit，测试可以把它连同调用方一起编译并真跑。
// 内容进程退出是 WebKit 的正常生命周期事件（系统回收、内存压力、渲染进程崩溃），
// 不是只能靠「重新打开 App」解决的死路：外壳先自己重载，重试用完才显示失败页。
// 失败文案只在这里有一份，壳里不另写——否则重试与失败会各说各话。
struct WebPageRecovery {
    enum Action: Equatable {
        /// 还有重试余地，壳要自己重新加载页面。
        case reload
        /// 重试用完了，只能显示失败页。
        case fail(String)
    }

    private static let retryLimit = 3
    private static let failureMessage = "页面进程意外退出，请重新打开 App"

    /// 已经用掉几次重试；到达上限后保持在上限。
    private var attempts = 0

    /// 当前在飞的那次加载。用身份标识记录，不依赖 WebKit 类型：取消回调到达时，
    /// 只有「正在飞的那次」才真的结束了，被顶掉的那次取消不算。
    private var pendingLoad: AnyObject?

    /// 有没有加载正在进行（包括我们自己发起的重载）。
    var hasLoadInFlight: Bool { pendingLoad != nil }

    /// 下一步怎么走：前三次自己重载，第四次起才让用户看到失败页。
    mutating func nextAction() -> Action {
        guard attempts < Self.retryLimit else { return .fail(Self.failureMessage) }
        attempts += 1
        return .reload
    }

    /// 一次加载开始。
    mutating func loadStarted(_ token: AnyObject) { pendingLoad = token }

    /// 一次加载结束（成功或失败）。被顶掉的那次不算。
    mutating func loadEnded(_ token: AnyObject) {
        if pendingLoad === token { pendingLoad = nil }
    }

    /// 页面真的加载成功才结束在飞状态并恢复完整重试预算。
    mutating func loadSucceeded(_ token: AnyObject) {
        attempts = 0
        loadEnded(token)
    }
}

@MainActor
final class AlongBridgeModel: ObservableObject {
    struct OkxPresentation: Identifiable { let id = UUID(); let goalID: String }
    @Published var okxConnection: OkxPresentation?
    private var okxRequest: (id: String, goalID: String, view: WKWebView)?

    @Published var showSheet = false
    @Published var selection: Set<HealthMetric> = []
    @Published var preview: HealthSummary?
    @Published var busy = false
    @Published var errorMessage: String?
    @Published var webLoading = true
    @Published var webError: String?

    var foregroundReadsAllowed: () -> Bool = { true }
    var healthConsentChanged: () -> Void = {}
    var requestHealthEventSync: () -> Void = {}

    private let reader = HealthKitReader()
    private var requestID: String?
    private weak var webView: WKWebView?
    private var refreshing = false
    private var healthUpdateRequested = false
    private var healthRefreshRequests: [(id: String, view: WKWebView)] = []
    // 清除数据后，在途的读取不能再把旧摘要送回网页。
    private var healthEpoch = 0

    func attach(_ webView: WKWebView) {
        self.webView = webView
        if foregroundReadsAllowed() { resumeForeground() }
    }

    func resumeForeground() { startObservers(); refreshHealth(); requestHealthEventSync(); PhoneSourceCoordinator.shared.resumeForeground() }
    func pauseForeground() { reader.stopObserving() }

    func refreshVisibleDocument() {
        webView?.evaluateJavaScript("window.dispatchEvent(new Event('along-foreground'))")
    }

    private var savedSelection: Set<HealthMetric> {
        Set((UserDefaults.standard.stringArray(forKey: "along.health.selectedTypes") ?? []).compactMap(HealthMetric.init(rawValue:)))
    }

    private var contextReviewAllowed: Bool {
        UserDefaults.standard.bool(forKey: "along.health.contextReview.v1")
    }

    private var comparisonHistoryAllowed: Bool {
        UserDefaults.standard.bool(forKey: "along.health.comparisonHistory.v1")
    }

    private func startObservers() {
        let selected = savedSelection
        guard !selected.isEmpty else { return }
        reader.observe(selected) { [weak self] in
            Task { @MainActor in if self?.foregroundReadsAllowed() == true { self?.refreshHealth() } }
        }
    }

    func refreshHealth() {
        guard foregroundReadsAllowed(), !savedSelection.isEmpty else { return }
        healthUpdateRequested = true
        startHealthRefresh()
    }

    func refreshSnapshot(id: String, webView: WKWebView) {
        guard foregroundReadsAllowed() else {
            deliver(id: id, result: ["ok": false, "error": "回到前台后重新读取健康摘要"], to: webView)
            return
        }
        guard !savedSelection.isEmpty else {
            deliver(id: id, result: ["ok": false, "code": "health_not_connected", "error": "请先连接 Apple Health"], to: webView)
            return
        }
        healthRefreshRequests.append((id, webView))
        startHealthRefresh()
    }

    private func startHealthRefresh() {
        guard !refreshing else { return }
        refreshing = true
        Task {
            defer { refreshing = false }
            // An update received during the read needs one fresh snapshot. Browser polls
            // share this queue so an older independent read cannot arrive last.
            while healthUpdateRequested || !healthRefreshRequests.isEmpty {
                let epoch = healthEpoch
                let publish = healthUpdateRequested
                let requests = healthRefreshRequests
                healthUpdateRequested = false
                healthRefreshRequests.removeAll()
                var result: [String: Any]
                do {
                    let summary = try await reader.read(savedSelection, requestPermission: false, includeContext: contextReviewAllowed,
                                                        includeComparisonHistory: comparisonHistoryAllowed)
                    let snapshot = scopedSnapshot(summary)
                    if publish && epoch == healthEpoch && foregroundReadsAllowed() { publishHealthSnapshot(snapshot); requestHealthEventSync() }
                    result = ["ok": true, "snapshot": snapshot]
                } catch {
                    if publish && epoch == healthEpoch { errorMessage = error.localizedDescription }
                    result = ["ok": false, "error": error.localizedDescription]
                }
                if !foregroundReadsAllowed() { result = ["ok": false, "error": "回到前台后重新读取健康摘要"] }
                if epoch != healthEpoch { result = ["ok": false, "error": "健康数据选择已更新"] }
                for request in requests { deliver(id: request.id, result: result, to: request.view) }
            }
        }
    }

    private func scopedSnapshot(_ summary: HealthSummary) -> [String: Any] {
        summary.browserSnapshot(contextReviewAllowed: contextReviewAllowed, comparisonHistoryAllowed: comparisonHistoryAllowed)
    }

    private func publishHealthSnapshot(_ snapshot: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: snapshot),
              let json = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('along-health-update', {detail: \(json)}))")
    }

    private func invalidateHealthRefreshes() {
        healthEpoch += 1
        healthUpdateRequested = false
        for request in healthRefreshRequests {
            deliver(id: request.id, result: ["ok": false, "error": "健康数据选择已更新"], to: request.view)
        }
        healthRefreshRequests.removeAll()
    }

    func clearHealth(id: String, webView: WKWebView) {
        // 清除本机保存的读取选择并停掉观察：只清网页里的摘要，下一轮刷新还会被读回来。
        UserDefaults.standard.removeObject(forKey: "along.health.selectedTypes")
        UserDefaults.standard.removeObject(forKey: "along.health.contextReview.v1")
        UserDefaults.standard.removeObject(forKey: "along.health.comparisonHistory.v1")
        healthConsentChanged()
        reader.stopObserving()
        selection = []
        preview = nil
        errorMessage = nil
        // 让在途的读取作废：它们返回时不能再把旧摘要送回网页。
        invalidateHealthRefreshes()
        deliver(id: id, result: ["ok": true], to: webView)
    }

    private func deliver(id: String, result: [String: Any], to view: WKWebView) {
        guard let arguments = try? JSONSerialization.data(withJSONObject: [id, result]),
              let json = String(data: arguments, encoding: .utf8) else { return }
        view.evaluateJavaScript("window.__alongHealthBridgeFinish(...\(json))")
    }

    func begin(id: String, webView: WKWebView) {
        // 在途导入已经有一个请求时，这次要明确答复，不能直接丢掉。
        if let refusal = HealthImportAdmission.refusal(pending: requestID) {
            deliver(id: id, result: refusal, to: webView)
            return
        }
        requestID = id
        self.webView = webView
        selection = savedSelection
        preview = nil
        errorMessage = nil
        showSheet = true
    }

    func readPreview() {
        guard !busy else { return }
        let selected = selection
        busy = true
        preview = nil
        errorMessage = nil
        Task {
            defer { busy = false }
            do {
                let summary = try await reader.read(selected, includeComparisonHistory: true)
                if selection == selected { preview = summary }
            }
            catch { errorMessage = error.localizedDescription }
        }
    }

    func selectAll() {
        guard !busy else { return }
        selection = Set(HealthMetric.allCases)
        preview = nil
        errorMessage = nil
    }

    func confirmImport() {
        guard !busy, let preview, preview.hasReadableValue else { return }
        invalidateHealthRefreshes()
        UserDefaults.standard.set(preview.selected.map(\.rawValue), forKey: "along.health.selectedTypes")
        UserDefaults.standard.set(true, forKey: "along.health.contextReview.v1")
        UserDefaults.standard.set(true, forKey: "along.health.comparisonHistory.v1")
        healthConsentChanged()
        startObservers()
        finish(snapshot: scopedSnapshot(preview))
    }

    func cancel() { finish(error: "已取消健康数据导入") }
    func dismissIfPending() { if requestID != nil { finish(error: "已取消健康数据导入") } }

    private func finish(snapshot: [String: Any]? = nil, error: String? = nil) {
        guard let id = requestID else { return }
        requestID = nil
        showSheet = false
        preview = nil
        let result: [String: Any] = snapshot.map { ["ok": true, "snapshot": $0] } ?? ["ok": false, "error": error ?? "已取消"]
        guard let arguments = try? JSONSerialization.data(withJSONObject: [id, result]),
              let json = String(data: arguments, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.__alongHealthBridgeFinish(...\(json))")
    }
}

enum AlongConnectionStore {
    private static let service = "com.artstur.AlongHealth.connection"
    private static let account = "Along"

    static let systemTrustPolicy = "system-pki-v1"

    // 稳定的绑定作用域 ID（docs/iphone-ca-profile-design.md §2.2「bindingScopeId」）：
    // 由规范化 origin（scheme/host/有效端口）与配对 token 的哈希派生，不随叶证书轮换改变，
    // 因此换叶证书不会被误判成换用户或换设备。它不是凭证，也不发给模型。
    static func bindingScopeId(baseURL: String, token: String) -> String? {
        guard let components = URLComponents(string: baseURL),
              components.scheme == "https", let host = components.host,
              token.count == 64 else { return nil }
        // 有效端口：显式端口优先，缺省按 scheme 取默认端口。origin 必须规范化，
        // 否则同一台服务器的两种写法会算出两个作用域 ID。
        let port = components.port ?? (components.scheme == "https" ? 443 : nil)
        guard let port else { return nil }
        let origin = "\(components.scheme!)://\(host.lowercased()):\(port)"
        return SHA256.hash(data: Data([origin, token.lowercased()].joined(separator: "\n").utf8))
            .map { String(format: "%02x", $0) }.joined()
    }

    // A saved bearer can only be reused with the same TLS origin.
    static func permitsPairedTransport(_ input: [String: Any]) -> Bool {
        guard let current = storedConnection(),
              let token = input["token"] as? String, let currentToken = current["token"] as? String,
              token.lowercased() == currentToken.lowercased() else { return true }
        guard let cloud = clean(current), let nextBase = input["baseURL"] as? String,
              let nextScope = bindingScopeId(baseURL: nextBase, token: token) else { return false }
        return cloud["bindingScopeId"] == nextScope
    }

    private static func storedConnection() -> [String: Any]? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    static func load() -> [String: String]? {
        storedConnection().flatMap(clean)
    }

    static func savePairedConnection(_ value: [String: Any]) -> [String: String]? {
        guard permitsPairedTransport(value) else { return nil }
        return save(value)
    }

    @discardableResult
    static func save(_ value: [String: Any]) -> [String: String]? {
        guard let clean = clean(value),
              let data = try? JSONSerialization.data(withJSONObject: clean) else { return nil }
        let key: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(key as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = key
            item.merge(attributes) { _, new in new }
            guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { return nil }
        } else if status != errSecSuccess { return nil }
        return clean
    }

#if DEBUG
    @MainActor static func bootstrapFromEnvironment() {
        let environment = ProcessInfo.processInfo.environment
        guard let json = environment["ALONG_CONNECTION"],
              let data = json.data(using: .utf8),
              let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return }
        _ = savePairedConnection(value)
    }
#endif

    // 公网 IPv4 使用十进制标准写法，排除保留或特殊用途地址。
    static func cloudHostAccepted(_ host: String) -> Bool {
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        if labels.count == 4, labels.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy { (48...57).contains($0) } }) {
            let octets = labels.compactMap { label -> Int? in
                guard let number = Int(label), (0...255).contains(number), String(number) == label else { return nil }
                return number
            }
            guard octets.count == 4 else { return false }
            switch (octets[0], octets[1], octets[2], octets[3]) {
            case (192, 0, 0, 9...10): // IANA 标记为全球可达的两项协议任播地址。
                return true
            case (0, _, _, _), (10, _, _, _), (100, 64...127, _, _), (127, _, _, _),
                 (169, 254, _, _), (172, 16...31, _, _), (192, 168, _, _), (192, 0, 0, _), (192, 0, 2, _), (192, 88, 99, _), (198, 18...19, _, _),
                 (198, 51, 100, _), (203, 0, 113, _), (224...255, _, _, _):
                return false
            default:
                return true
            }
        }
        let name = host.lowercased()
        guard labels.count >= 2, host.count <= 253, !name.hasSuffix(".local"), !name.hasSuffix(".localhost"),
              name != "home.arpa", !name.hasSuffix(".home.arpa") else { return false }
        for label in labels {
            if label.isEmpty || label.count > 63 || label.first == "-" || label.last == "-" { return false }
            if !label.allSatisfy({ c in ("a"..."z").contains(c) || ("A"..."Z").contains(c) || ("0"..."9").contains(c) || c == "-" }) { return false }
        }
        let last = labels.last!
        // 防止 URL 栈把末段为十六进制的数字别名当作 IP。
        if last.lowercased().hasPrefix("0x"), last.dropFirst(2).allSatisfy(\.isHexDigit) { return false }
        return last.contains { c in ("a"..."z").contains(c) || ("A"..."Z").contains(c) }
    }

    static func clean(_ value: [String: Any]) -> [String: String]? {
        guard let baseURL = value["baseURL"] as? String,
              let components = URLComponents(string: baseURL),
              components.scheme == "https", let host = components.host,
              cloudHostAccepted(host),
              components.user == nil, components.password == nil,
              components.path.isEmpty, components.query == nil, components.fragment == nil,
              let token = value["token"] as? String,
              token.count == 64, token.allSatisfy(\.isHexDigit)
        else { return nil }
        var clean = ["baseURL": baseURL, "trustPolicy": systemTrustPolicy, "token": token.lowercased()]
        if let scope = bindingScopeId(baseURL: baseURL, token: token) {
            clean["bindingScopeId"] = scope
        }
        return clean
    }
}

struct AlongWebView: UIViewRepresentable {
    @ObservedObject var bridge: AlongBridgeModel
    private let site = URL(string: "along://app/index.html?build=170")!

    func makeCoordinator() -> Coordinator { Coordinator(bridge: bridge) }

    func makeUIView(context: Context) -> WKWebView {
        bridge.foregroundReadsAllowed = { UIApplication.shared.applicationState != .background }
        bridge.requestHealthEventSync = { HealthEventDelivery.shared.request() }
        bridge.healthConsentChanged = { HealthEventDelivery.shared.consentChanged() }
        let controller = WKUserContentController()
        controller.add(context.coordinator, name: "alongHealth")
        controller.add(context.coordinator, name: "alongHealthRefresh")
        controller.add(context.coordinator, name: "alongHealthClear")
        controller.add(context.coordinator, name: "alongAgent")
        controller.add(context.coordinator, name: "alongSpeech")
        controller.addUserScript(WKUserScript(source: Self.bridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        controller.addUserScript(WKUserScript(source: Self.speechBridgeScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let configuration = WKWebViewConfiguration()
        configuration.userContentController = controller
        configuration.setURLSchemeHandler(BundledWebSchemeHandler(), forURLScheme: "along")
        let webView = WKWebView(frame: .zero, configuration: configuration)
        LocationEventDelivery.shared.onStatusChange = { [weak webView] in
            webView?.evaluateJavaScript("window.dispatchEvent(new Event('along-location-status'))")
        }
        webView.scrollView.bounces = false
        context.coordinator.attach(webView)
        EventTaskNotifications.shared.attach(context.coordinator)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        let request = URLRequest(url: site, cachePolicy: .reloadIgnoringLocalCacheData)
#if DEBUG
        AlongConnectionStore.bootstrapFromEnvironment()
#endif
        webView.load(request)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {}

    static let bridgeScript = """
    (() => {
      // along:// 是自定义 scheme，不是安全上下文，crypto.randomUUID 可能不存在。
      // 这些 id 只用于本机把一次请求和一次结果对上，不需要密码学强度。
      const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2).padEnd(8,'0')}`);
      const pending = new Map();
      window.__alongHealthBridgeFinish = (id, result) => {
        const item = pending.get(id); if (!item) return;
        pending.delete(id);
        if (result.ok) item.resolve(result.snapshot);
        else item.reject(Object.assign(new Error(result.error || '导入已取消'), {code: result.code}));
      };
      window.AlongHealthBridge = {
        connect: ({types} = {}) => new Promise((resolve, reject) => {
          const id = newId();
          pending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongHealth.postMessage({id, types});
        }),
        healthEvents: () => new Promise((resolve, reject) => {
          const id = newId(); agentPending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongAgent.postMessage({id, operation: 'healthEvents'});
        }),
        refresh: () => new Promise((resolve, reject) => {
          const id = newId();
          pending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongHealthRefresh.postMessage({id});
        }),
        clear: () => new Promise((resolve, reject) => {
          const id = newId();
          pending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongHealthClear.postMessage({id});
        })
      };
      const agentPending = new Map();
      window.__alongAgentBridgeFinish = (id, result) => {
        const item = agentPending.get(id); if (!item) return;
        agentPending.delete(id);
        if (result.ok) item.resolve(result.value);
        else item.reject(Object.assign(new Error(result.error || 'Along 请求失败'), result.receipt ? {receipt: result.receipt} : {}, result.status ? {status: result.status} : {}));
      };
      window.AlongAgentBridge = {
        request: ({baseURL, path, token, body}) => new Promise((resolve, reject) => {
          const id = newId();
          agentPending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongAgent.postMessage({id, baseURL, path, token, body});
        }),
        connection: (action, value = null) => new Promise((resolve, reject) => {
          const id = newId();
          agentPending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongAgent.postMessage({id, operation: 'connection', action, value});
        }),
        source: (action, goalId) => new Promise((resolve, reject) => {
          const id = newId();
          agentPending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongAgent.postMessage({id, operation: 'source', action, goalId});
        }),
        location: action => new Promise((resolve, reject) => {
          const id = newId();
          agentPending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongAgent.postMessage({id, operation: 'location', action});
        }),
        copyMemory: (text, bindingScopeId) => new Promise((resolve, reject) => {
          const id = newId();
          agentPending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongAgent.postMessage({id, operation: 'copyMemory', text, bindingScopeId});
        }),
        dailyReminderStatus: value => window.AlongAgentBridge.notification('dailyReminderStatus', value),
        pendingGoalReminder: goalKey => window.AlongAgentBridge.notification('upcomingGoalReminder', {goalKey}),
        notification: (action, value = null) => new Promise((resolve, reject) => {
          const id = newId();
          agentPending.set(id, {resolve, reject});
          window.webkit.messageHandlers.alongAgent.postMessage({id, operation: 'notification', action, value});
        })
      };
    })();
    """

    /// 语音输入桥：只在 App 内置页面（along://app 主框架）注入，网页演示页没有麦克风。
    /// 每次录音只有一个终态；只有成功终态带文字。原生回调统一走 window.__alongSpeechEvent。
    static let speechBridgeScript = """
    (() => {
      if (location.protocol !== 'along:' || location.host !== 'app') return;
      const post = payload => window.webkit?.messageHandlers?.alongSpeech?.postMessage(payload);
      window.__alongSpeechEvent = payload => {
        window.dispatchEvent(new CustomEvent('along-speech', {detail: payload}));
      };
      window.AlongSpeechBridge = {
        start: sessionId => post({action: 'start', sessionId}),
        stop: sessionId => post({action: 'stop', sessionId}),
        cancel: sessionId => post({action: 'cancel', sessionId}),
        openSettings: () => post({action: 'openSettings'})
      };
    })();
    """

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, UIGestureRecognizerDelegate {
        let bridge: AlongBridgeModel
        private weak var webView: WKWebView?
        private weak var edgeBackGesture: UIScreenEdgePanGestureRecognizer?
        private var pendingNotificationOpen: [String: String]?
        private var webReady = false
        // 内容进程退出后的重载预算：页面成功加载一次就清零，避免一直重载。
        private var recovery = WebPageRecovery()

        init(bridge: AlongBridgeModel) {
            self.bridge = bridge
            super.init()
        }

        func attach(_ webView: WKWebView) {
            self.webView = webView
            if edgeBackGesture == nil {
                let gesture = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(handleEdgeBack(_:)))
                gesture.edges = .left
                gesture.cancelsTouchesInView = false
                gesture.delegate = self
                webView.addGestureRecognizer(gesture)
                edgeBackGesture = gesture
            }
            suppressKeyboardAssistant()
            // 语音结果只回到当前这个 WebView；换页面或进程退出时由导航回调作废当前录音。
            Task { @MainActor in
                VoiceInputController.shared.emit = { [weak webView] sessionId, state, text, code in
                    guard let webView else { return }
                    var payload: [String: Any] = ["sessionId": sessionId, "state": state]
                    if let text { payload["text"] = text }
                    if let code { payload["code"] = code }
                    guard let data = try? JSONSerialization.data(withJSONObject: payload),
                          let json = String(data: data, encoding: .utf8) else { return }
                    webView.evaluateJavaScript("window.__alongSpeechEvent?.(\(json))")
                }
            }
        }

        @objc private func handleEdgeBack(_ gesture: UIScreenEdgePanGestureRecognizer) {
            guard gesture.state == .ended, let webView else { return }
            let translation = gesture.translation(in: webView)
            let velocity = gesture.velocity(in: webView)
            guard translation.x >= 64, velocity.x > 0, abs(translation.y) < translation.x else { return }
            webView.evaluateJavaScript("window.__alongNavigateBack?.()")
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            true
        }

        private func suppressKeyboardAssistant() {
            guard let webView else { return }
            webView.removeFormInputAccessoryView()
            webView.clearInputAssistantButtons()
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            let origin = message.frameInfo.securityOrigin
            if message.name == "alongSpeech" {
                // 语音桥只认内置页面主框架发来的动作，且必须是当前这个 WebView。
                guard origin.protocol == "along", origin.host == "app", message.frameInfo.isMainFrame,
                      let body = message.body as? [String: Any], let action = body["action"] as? String,
                      let webView = message.webView, webView === self.webView else { return }
                let sessionId = Self.voiceSessionId(body)
                Task { @MainActor in
                    switch action {
                    case "start":
                        guard let sessionId else { return }
                        VoiceInputController.shared.start(sessionId: sessionId)
                    case "stop":
                        guard let sessionId else { return }
                        VoiceInputController.shared.stop(sessionId: sessionId)
                    case "cancel":
                        guard let sessionId else { return }
                        VoiceInputController.shared.cancel(sessionId: sessionId)
                    case "openSettings":
                        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
                        UIApplication.shared.open(url)
                    default:
                        return
                    }
                }
                return
            }
            let trustedOrigin = (origin.protocol == "along" && origin.host == "app") ||
                                (origin.protocol == "https" && origin.host == "artstur.github.io")
            guard ["alongHealth", "alongHealthRefresh", "alongHealthClear", "alongAgent"].contains(message.name), message.frameInfo.isMainFrame,
                  trustedOrigin,
                  let body = message.body as? [String: Any], let id = body["id"] as? String,
                  let webView = message.webView else { return }
            if message.name == "alongHealth" {
                Task { @MainActor in bridge.begin(id: id, webView: webView) }
            } else if message.name == "alongHealthRefresh" {
                Task { @MainActor in bridge.refreshSnapshot(id: id, webView: webView) }
            } else if message.name == "alongHealthClear" {
                Task { @MainActor in bridge.clearHealth(id: id, webView: webView) }
            } else {
                if body["operation"] as? String == "copyMemory" {
                    Task { @MainActor in
                        guard origin.protocol == "along", origin.host == "app",
                              let scope = body["bindingScopeId"] as? String,
                              AlongConnectionStore.load()?["bindingScopeId"] == scope,
                              let text = body["text"] as? String, !text.isEmpty else {
                            Self.deliverAlongResult(id: id, result: ["ok": false, "error": "当前记忆已更新"], webView: webView)
                            return
                        }
                        UIPasteboard.general.string = text
                        Self.deliverAlongResult(id: id, result: ["ok": true, "value": true], webView: webView)
                    }
                    return
                }
                if body["operation"] as? String == "location" {
                    guard origin.protocol == "along", origin.host == "app",
                          let action = body["action"] as? String, ["status", "connect"].contains(action) else {
                        Self.deliverAlongResult(id: id, result: ["ok": false, "error": "请在 Along App 中连接位置"], webView: webView)
                        return
                    }
                    Task { @MainActor in
                        let location = LocationEventDelivery.shared
                        if action == "connect" { location.action() }
                        Self.deliverAlongResult(id: id, result: ["ok": true, "value": location.status()], webView: webView)
                    }
                    return
                }
                if body["operation"] as? String == "source" {
                    guard origin.protocol == "along", origin.host == "app",
                          let goalID = body["goalId"] as? String,
                          goalID.range(of: #"^g_[A-Za-z0-9_-]{1,100}$"#, options: .regularExpression) != nil,
                          let action = body["action"] as? String, ["status", "connect"].contains(action) else {
                        Self.deliverAlongResult(id: id, result: ["ok": false, "error": "请在 Along App 中连接数据源"], webView: webView)
                        return
                    }
                    Task { @MainActor in
                        if action == "connect" { bridge.beginOkx(id: id, goalID: goalID, webView: webView) }
                        else {
                            let result: [String: Any]
                            do { result = ["ok": true, "value": try await Self.okxStatus(goalID: goalID)] }
                            catch { result = ["ok": false, "error": "无法读取 OKX 连接状态"] }
                            Self.deliverAlongResult(id: id, result: result, webView: webView)
                        }
                    }
                    return
                }
                if body["operation"] as? String == "notification" {
                    if ["readOnlyInventory","eventTaskSync","eventTaskOpened","eventTaskDismissed"].contains(body["action"] as? String ?? ""), origin.protocol != "along" || origin.host != "app" {
                        Self.deliverAlongResult(id: id, result: ["ok":false,"error":"请在 Along 中查看提醒"], webView: webView)
                        return
                    }
                    Task {
                        let result: [String: Any]
                        do { result = ["ok": true, "value": try await Self.notificationOperation(body)] }
                        catch { result = ["ok": false, "error": error.localizedDescription] }
                        await MainActor.run { Self.deliverAlongResult(id: id, result: result, webView: webView) }
                    }
                    return
                }
                if body["operation"] as? String == "healthEvents" {
                    Task { @MainActor in
                        let result: [String: Any]
                        do {
                            guard origin.protocol == "along", origin.host == "app" else { throw AgentBridgeError.invalidConfiguration }
                            result = ["ok": true, "value": try await HealthEventDelivery.shared.configure()]
                        } catch { result = ["ok": false, "error": error.localizedDescription] }
                        Self.deliverAlongResult(id: id, result: result, webView: webView)
                    }
                    return
                }
                if body["operation"] as? String == "connection" {
                    Task { @MainActor in
                        var result: [String: Any]
                        do {
                            if body["action"] as? String == "save" {
                                guard origin.protocol == "along", origin.host == "app",
                                      let value = body["value"] as? [String: Any] else { throw AgentBridgeError.invalidConfiguration }
                                guard let saved = AlongConnectionStore.savePairedConnection(value) else { throw AgentBridgeError.invalidConfiguration }
                                LocationEventDelivery.shared.restore()
                                result = ["ok": true, "value": saved]
                            } else { result = ["ok": true, "value": try Self.connectionOperation(body)] }
                        }
                        catch { result = ["ok": false, "error": error.localizedDescription] }
                        Self.deliverAlongResult(id: id, result: result, webView: webView)
                    }
                    return
                }
                Task {
                    var result: [String: Any]
                    do { result = ["ok": true, "value": try await Self.agentRequest(body)] }
                    catch {
                        result = ["ok": false, "error": error.localizedDescription]
                        // 回执透传（§4.2）：只有事件回执挂在错误上，其余错误形状不变。
                        if case let AgentBridgeError.receipt(receipt) = error { result["receipt"] = receipt }
                        // HTTP 状态码透传：web 层据此区分凭据失效与服务暂不可用。
                        if case let AgentBridgeError.httpStatus(status, _) = error { result["status"] = status }
                    }
                    await MainActor.run { Self.deliverAlongResult(id: id, result: result, webView: webView) }
                }
            }
        }

        static func connectionOperation(_ input: [String: Any]) throws -> [String: Any] {
            switch input["action"] as? String {
            case "load":
                return AlongConnectionStore.load() ?? [:]
            default: throw AgentBridgeError.invalidConfiguration
            }
        }

        /// 录音会话 ID 只用来把一次录音和它的结果对上，形状收紧到不会带出别的内容。
        static func voiceSessionId(_ input: [String: Any]) -> String? {
            guard let sessionId = input["sessionId"] as? String, !sessionId.isEmpty, sessionId.count <= 64,
                  sessionId.range(of: #"^[A-Za-z0-9_-]{1,64}$"#, options: .regularExpression) != nil else { return nil }
            return sessionId
        }

        static func notificationOperation(_ input: [String: Any]) async throws -> [String: Any] {
            let center = UNUserNotificationCenter.current()
            switch input["action"] as? String {
            case "readOnlyInventory":
                return await EventTaskNotifications.shared.readOnlyInventory()
            case "eventTaskSync", "eventTaskOpened", "eventTaskDismissed":
                guard let value = input["value"] as? [String:Any] else { throw AgentBridgeError.invalidConfiguration }
                if input["action"] as? String == "eventTaskSync" {
                    let result = try await EventTaskNotifications.shared.synchronize(value)
                    if let version = value["workspaceVersion"] as? Int { PhoneSourceCoordinator.shared.reconcileWorkspace(version: version) }
                    return result
                }
                EventTaskNotifications.shared.consumeRoute(value, opened: input["action"] as? String == "eventTaskOpened")
                return [:]
            case "enable":
                let granted = try await center.requestAuthorization(options: [.alert, .sound, .badge])
                return ["status": granted ? "authorized" : "denied"]
            case "status":
                let settings = await center.notificationSettings()
                return ["status": notificationStatus(settings.authorizationStatus)]
            default:
                throw AgentBridgeError.invalidConfiguration
            }
        }

        private static func notificationStatus(_ status: UNAuthorizationStatus) -> String {
            switch status {
            case .authorized: "authorized"
            case .provisional: "provisional"
            case .ephemeral: "ephemeral"
            case .denied: "denied"
            case .notDetermined: "notDetermined"
            @unknown default: "unknown"
            }
        }

        func openNotification(_ payload: [String: String]) {
            guard let scope = payload["bindingScopeId"], AlongConnectionStore.load()?["bindingScopeId"] == scope else {
                pendingNotificationOpen = nil
                return
            }
            guard webReady, let webView,
                  let data = try? JSONSerialization.data(withJSONObject: payload),
                  let json = String(data: data, encoding: .utf8) else {
                pendingNotificationOpen = payload
                return
            }
            webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('along-notification-open', {detail: \(json)}))")
            pendingNotificationOpen = nil
        }

        static func deliverAlongResult(id: String, result: [String: Any], webView: WKWebView) {
            guard let data = try? JSONSerialization.data(withJSONObject: [id, result]),
                  let json = String(data: data, encoding: .utf8) else { return }
            webView.evaluateJavaScript("window.__alongAgentBridgeFinish(...\(json))")
        }

        static func okxStatus(goalID: String) async throws -> [String: Any] {
            try await PhoneSourceCoordinator.shared.status(goalID: goalID)
        }

        static func agentRequest(_ input: [String: Any], background: Bool = false, privateNotificationRequest: Bool = false, privateSourceRequest: Bool = false) async throws -> [String: Any] {
            guard let base = input["baseURL"] as? String, let components = URLComponents(string: base),
                  components.scheme == "https", let host = components.host,
                  AlongConnectionStore.cloudHostAccepted(host),
                  components.user == nil, components.password == nil,
                  components.path.isEmpty, components.query == nil, components.fragment == nil,
                  let path = input["path"] as? String,
                  (["/pair", "/connection/status", "/events", "/sync", "/sync/ack", "/profile", "/memory/document", "/requests/status", "/requests/resume", "/results/status", "/results/seen", "/workspace/reset", "/goals/delete", "/chat/images/stage"].contains(path) || (privateNotificationRequest && ["/notifications/device","/notifications/scheduled"].contains(path)) || (privateSourceRequest && ["/sources/device", "/sources/location"].contains(path))),
                  let body = input["body"] as? [String: Any],
                  let url = URL(string: base + path)
            else { throw AgentBridgeError.invalidConfiguration }
            guard AlongConnectionStore.permitsPairedTransport(input) else { throw AgentBridgeError.invalidConfiguration }
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.timeoutInterval = background ? 8 : (path == "/sources/device" ? 12 : 120)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if path == "/connection/status" { request.setValue("1", forHTTPHeaderField: "X-Along-Workspace-Protocol") }
            if let token = input["token"] as? String, !token.isEmpty {
                request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            }
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            let delegate = SystemTrustAgentDelegate(expectedHost: host)
            let configuration = URLSessionConfiguration.ephemeral
            configuration.waitsForConnectivity = !background
            configuration.timeoutIntervalForResource = background ? 10 : (path == "/sources/device" ? 15 : 120)
            // Every session is tied to one validated origin and disallows redirects.
            configuration.connectionProxyDictionary = [
                kCFNetworkProxiesProxyAutoConfigEnable as String: true,
                kCFNetworkProxiesProxyAutoConfigJavaScript as String: "function FindProxyForURL(url, host) { return 'DIRECT' }"
            ]
            let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
            defer { session.finishTasksAndInvalidate() }
            let data: Data
            let response: URLResponse
            do {
                (data, response) = try await session.data(for: request)
            } catch {
                print("Along agent request failed: \(error.localizedDescription)")
                if let message = AgentBridgeError.transportMessage(error) { throw AgentBridgeError.server(message) }
                throw error
            }
            guard let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw AgentBridgeError.invalidResponse }
            guard let response = response as? HTTPURLResponse, (200...299).contains(response.statusCode) else {
                // 事件回执（/events 400 rejected / 409 conflict，docs/stage-a-tech-design.md §4.2）：回执体
                // 挂在错误上原样交还 web 层，由它按处置口径删本地待同步项或保留重试；纯协议透传，不改交互。
                if let status = result["status"] as? String, ["rejected", "conflict", "accepted", "duplicate"].contains(status) {
                    throw AgentBridgeError.receipt(result)
                }
                let message = result["error"] as? String ?? "Along 请求失败"
                // HTTP 状态码一并带到 web 层：文案不变，但「凭据失效（401/403）」和
                // 「服务暂不可用（5xx）」要分开说，网页才知道该让用户重新配对还是稍后重试。
                if let statusCode = (response as? HTTPURLResponse)?.statusCode {
                    throw AgentBridgeError.httpStatus(statusCode, message)
                }
                throw AgentBridgeError.server(message)
            }
            return result
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            print("Along web view loaded: \(webView.url?.absoluteString ?? "unknown")")
            suppressKeyboardAssistant()
#if DEBUG
            if ProcessInfo.processInfo.environment["ALONG_OPEN_AGENT"] == "1" {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                    webView.evaluateJavaScript("(document.querySelector('[data-action=event-chat]') ?? document.querySelector('[data-action=new-goal]'))?.click()")
                }
            }
#endif
            recovery.loadSucceeded(navigation)
            bridge.webLoading = false
            bridge.webError = nil
            webReady = true
            Task { @MainActor in bridge.attach(webView) }
            if let pendingNotificationOpen { openNotification(pendingNotificationOpen) }
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            webReady = false
            recovery.loadStarted(navigation)
            // 页面要走了：当前录音立即作废，不能让迟到的结果落到新页面上。
            Task { @MainActor in VoiceInputController.shared.cancelActive(code: "navigated") }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            print("Along provisional navigation failed: \(error.localizedDescription)")
            recovery.loadEnded(navigation)
            handleNavigationFailure(error, webView: webView)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            print("Along navigation failed: \(error.localizedDescription)")
            recovery.loadEnded(navigation)
            handleNavigationFailure(error, webView: webView)
        }

        /// 导航失败统一走这一条处置：内容进程退出按可恢复事件自己重载；
        /// 被取消的导航不是加载失败（外壳主动取消外部链接、重载时被顶掉的旧加载都会走到这里）；
        /// 其余错误维持失败页。
        private func handleNavigationFailure(_ error: Error, webView: WKWebView) {
            let failure = error as NSError
            if failure.domain == NSURLErrorDomain && failure.code == NSURLErrorCancelled {
                // 页面已经好了、或者还有别的加载正在进行：这次取消不用管。
                if webReady || recovery.hasLoadInFlight { return }
                // 没有加载在进行：这次加载确实没成（首屏被取消，或我们自己的重载又被取消），
                // 自己再试一次，不能把用户留在永远转圈的空白页上。
                recoverWebPage(webView)
                return
            }
            webReady = false
            if failure.domain == WKError.errorDomain && failure.code == WKError.Code.webContentProcessTerminated.rawValue {
                recoverWebPage(webView)
                return
            }
            bridge.webLoading = false
            bridge.webError = error.localizedDescription
        }

        /// 内容进程退出后自己把页面重新加载回来；重试有上限，连续失败才显示失败页。
        private func recoverWebPage(_ webView: WKWebView) {
            webReady = false
            switch recovery.nextAction() {
            case .reload:
                bridge.webLoading = true
                bridge.webError = nil
                webView.reload()
            case .fail(let message):
                bridge.webLoading = false
                bridge.webError = message
            }
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            print("Along web content process terminated")
            Task { @MainActor in VoiceInputController.shared.cancelActive(code: "process_terminated") }
            recoverWebPage(webView)
        }

        // Only a person tapping a public HTTPS source may leave the bundled page.
        // Automatic redirects, script popups and URLs containing credentials stay blocked.
        static func publicSource(_ url: URL) -> Bool {
            guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
                  parts.scheme == "https", parts.user == nil, parts.password == nil,
                  parts.port == nil || parts.port == 443,
                  let host = parts.host?.lowercased(), url.absoluteString.count <= 2048,
                  host.range(of: #"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"#, options: .regularExpression) != nil,
                  host.range(of: #"(?:^|\.)(?:localhost|local|internal|test|invalid|example|onion)$"#, options: .regularExpression) == nil,
                  url.absoluteString.rangeOfCharacter(from: .controlCharacters) == nil,
                  !url.absoluteString.contains("\\") else { return false }
            return !(parts.queryItems ?? []).contains { item in
                item.name.range(of: #"^(?:api[_-]?key|access[_-]?token|token|password|secret|authorization|credential)$"#,
                                options: [.regularExpression, .caseInsensitive]) != nil
            }
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if navigationAction.navigationType == .linkActivated,
               let url = navigationAction.request.url, Self.publicSource(url) {
                UIApplication.shared.open(url)
            }
            return nil
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
            if navigationAction.navigationType == .linkActivated && Self.publicSource(url) {
                UIApplication.shared.open(url)
                decisionHandler(.cancel)
                return
            }
            let trustedRemote = url.scheme == "https" && url.host == "artstur.github.io" &&
                                url.path.hasPrefix("/Personality-Demo/")
            let trustedBundled = url.scheme == "along" && url.host == "app"
            decisionHandler(trustedBundled || trustedRemote ? .allow : .cancel)
        }
    }
}

private extension UIView {
    func clearInputAssistantButtons() {
        inputAssistantItem.leadingBarButtonGroups = []
        inputAssistantItem.trailingBarButtonGroups = []
        subviews.forEach { $0.clearInputAssistantButtons() }
    }
}

private extension WKWebView {
    func removeFormInputAccessoryView() {
        guard let contentView = descendant(where: {
            NSStringFromClass(type(of: $0)).contains("WKContentView")
        }), let originalClass = object_getClass(contentView) else { return }

        let currentName = NSStringFromClass(originalClass)
        if currentName.hasPrefix("AlongAccessoryFree_") { return }

        let safeName = currentName.replacingOccurrences(of: ".", with: "_")
        let subclassName = "AlongAccessoryFree_\(safeName)"
        let accessoryFreeClass: AnyClass
        if let existing = NSClassFromString(subclassName) {
            accessoryFreeClass = existing
        } else {
            guard let created = objc_allocateClassPair(originalClass, subclassName, 0) else { return }
            let selector = #selector(getter: UIResponder.inputAccessoryView)
            let block: @convention(block) (AnyObject) -> UIView? = { _ in nil }
            let implementation = imp_implementationWithBlock(block)
            guard let method = class_getInstanceMethod(UIResponder.self, selector) else {
                objc_disposeClassPair(created)
                return
            }
            class_addMethod(created, selector, implementation, method_getTypeEncoding(method))
            objc_registerClassPair(created)
            accessoryFreeClass = created
        }
        object_setClass(contentView, accessoryFreeClass)
    }

    func descendant(where predicate: (UIView) -> Bool) -> UIView? {
        var queue = subviews
        while !queue.isEmpty {
            let view = queue.removeFirst()
            if predicate(view) { return view }
            queue.append(contentsOf: view.subviews)
        }
        return nil
    }
}

final class BundledWebSchemeHandler: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let requestURL = urlSchemeTask.request.url,
              requestURL.scheme == "along", requestURL.host == "app" else {
            urlSchemeTask.didFailWithError(URLError(.badURL)); return
        }
        let requested = requestURL.path.removingPercentEncoding ?? requestURL.path
        let relativePath = requested == "/" ? "index.html" : String(requested.dropFirst())
        guard !relativePath.contains(".."),
              let fileURL = Bundle.main.url(forResource: relativePath, withExtension: nil, subdirectory: "Web"),
              let data = try? Data(contentsOf: fileURL) else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist)); return
        }
        let ext = fileURL.pathExtension.lowercased()
        let mimeType: String = switch ext {
        case "html": "text/html"
        case "css": "text/css"
        case "mjs", "js": "text/javascript"
        case "json": "application/json"
        case "webmanifest": "application/manifest+json"
        case "svg": "image/svg+xml"
        case "png": "image/png"
        default: "application/octet-stream"
        }
        let encoding = ["html", "css", "mjs", "js", "json", "webmanifest", "svg"].contains(ext) ? "utf-8" : nil
        let response = URLResponse(url: requestURL, mimeType: mimeType,
                                   expectedContentLength: data.count, textEncodingName: encoding)
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}
}

enum AgentBridgeError: LocalizedError {
    case invalidConfiguration, invalidResponse, notificationUnavailable, server(String)
    // 事件回执（/events 200/400/409 的回执体）：仅承载给 web 层做处置，不影响用户可见文案。
    case receipt([String: Any])
    // HTTP 状态码：文案还是 server 那一套，但 web 层要靠它把「凭据失效（401/403）」
    // 和「服务暂不可用（5xx）」分开说——两者给用户的下一步完全不同。
    case httpStatus(Int, String)

    static func transportMessage(_ error: Error) -> String? {
        let cause = error as NSError
        let underlying = cause.userInfo[NSUnderlyingErrorKey] as? NSError
        let networkErrors = [cause, underlying].compactMap { $0 }.filter {
            $0.domain == NSURLErrorDomain || $0.domain == kCFErrorDomainCFNetwork as String
        }
        if networkErrors.contains(where: { $0.code == CFNetworkErrors.cfErrorHTTPSProxyConnectionFailure.rawValue }) {
            return "代理未能连接到 Along 服务。请检查网络后重试。"
        }
        let codes = networkErrors.map { URLError.Code(rawValue: $0.code) }
        if codes.contains(where: { [.secureConnectionFailed, .serverCertificateHasBadDate, .serverCertificateUntrusted,
                                    .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid].contains($0) }) {
            return "iPhone 未能验证 Along 服务的证书。请检查服务地址和证书信任设置。"
        }
        if codes.contains(where: { [.timedOut, .cannotConnectToHost, .notConnectedToInternet, .networkConnectionLost].contains($0) }) {
            return "连接 Along 服务失败。请检查网络和服务地址后重试。"
        }
        return nil
    }

    var errorDescription: String? {
        switch self {
        case .invalidConfiguration: "Along 连接信息不正确"
        case .invalidResponse: "Along 返回格式不正确"
        case .notificationUnavailable: "请在系统设置中允许 Along 通知"
        case .server(let message): message
        case .receipt(let body): body["reason"] as? String ?? body["error"] as? String ?? "Along 请求失败"
        case .httpStatus(_, let message): message
        }
    }
}

// 云端 DNS 与公网 IPv4 的系统信任评估委托（docs/iphone-ca-profile-design.md §2.1）。
//
// 关键约束：这里不做任何自己的信任判断，也不返回 useCredential。
//   - 链、可信锚、请求主机名或 IP SAN、有效期与 ATS 全部交给 URL Loading System 评估；
//   - 挑战的主机必须与当前连接的期望主机一致，不一致就取消，不提供额外凭证；
//   - 不调用 SecTrustSetAnchorCertificates 塞入 App 内证书或服务器下发的根；
//   - 不设置忽略证书错误的例外，也没有「系统评估失败再试旧叶 pin」的降级分支。
// 失败就是失败：没有安装 CA 描述文件、没有开启完全信任、SAN 错、证书过期都会在
// 发送 HTTP 层配对码/Bearer/业务数据之前就断掉。
final class SystemTrustAgentDelegate: NSObject, URLSessionDelegate, URLSessionTaskDelegate {
    private let expectedHost: String
    init(expectedHost: String) { self.expectedHost = expectedHost.lowercased() }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        let host = challenge.protectionSpace.host.lowercased()
        guard host == expectedHost else {
            print("Along server trust challenge for unexpected host: \(host)")
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        // performDefaultHandling = 由系统评估证书链、可信锚、主机名与有效期，并保留 ATS 规则。
        completionHandler(.performDefaultHandling, nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        // 重定向即拒绝：不能把 Bearer 或配对码转给另一个地址（docs/iphone-ca-profile-design.md §2.1）。
        completionHandler(nil)
    }
}

struct HealthSyncSheet: View {
    @ObservedObject var bridge: AlongBridgeModel

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(HealthMetric.allCases) { metric in
                        Toggle(isOn: Binding(
                            get: { bridge.selection.contains(metric) },
                            set: { enabled in
                                if enabled { bridge.selection.insert(metric) }
                                else { bridge.selection.remove(metric) }
                                bridge.preview = nil
                            }
                        )) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(metric.title)
                                Text(metric.period).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .disabled(bridge.busy)
                    }
                    Button(bridge.busy ? "正在读取…" : "读取并预览") { bridge.readPreview() }
                        .disabled(bridge.selection.isEmpty || bridge.busy)
                } header: {
                    Text("选择要读取的数据 · 已选 \(bridge.selection.count)/\(HealthMetric.allCases.count)")
                } footer: {
                    Text("已选项目会在 App 前台自动检查。开关表示 Along 的选择；HealthKit 不会向 App 告知某项读取权限是否已被拒绝。")
                }
                Section("睡眠评分") {
                    Text("Apple 睡眠评分目前没有可供第三方 App 直接读取的 HealthKit 类型。Along 可读取昨晚睡眠时长，但不会把它伪装成苹果评分。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if let preview = bridge.preview {
                    Section("导入前预览") {
                        ForEach(preview.selected) { metric in
                            LabeledContent(metric.title, value: preview.displayValue(for: metric))
                            ForEach(preview.historyPreview(for: metric), id: \.self) { line in
                                Text(line).font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                        Text("睡眠摘要包含最近一夜的首末睡眠记录时间。运动摘要包含按运动类型、星期和小时分组的次数与时长。空值表示当前读不到记录。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Section("导入 Along") {
                        Text("确认后，已配对的 Along 服务可使用上述所选摘要和两个七天窗口的汇总，结合当前目标评估任务调整。")
                            .font(.footnote).foregroundStyle(.secondary)
                        Button("导入并允许 Agent 评估") { bridge.confirmImport() }
                            .disabled(bridge.busy || !preview.hasReadableValue)
                    }
                }
                if let error = bridge.errorMessage {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("连接 Apple Health")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("取消") { bridge.cancel() }.disabled(bridge.busy)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("全部连接") { bridge.selectAll() }
                        .disabled(bridge.busy || bridge.selection.count == HealthMetric.allCases.count)
                }
            }
        }
    }
}

@MainActor
extension AlongBridgeModel {
    func beginOkx(id: String, goalID: String, webView: WKWebView) {
        guard okxRequest == nil, !showSheet else {
            AlongWebView.Coordinator.deliverAlongResult(id: id, result: ["ok": false, "error": "请先关闭当前连接页面"], webView: webView)
            return
        }
        okxRequest = (id, goalID, webView)
        okxConnection = OkxPresentation(goalID: goalID)
    }

    func finishOkx() {
        guard let pending = okxRequest else { return }
        okxRequest = nil
        Task { @MainActor in
            let result: [String: Any]
            do { result = ["ok": true, "value": try await AlongWebView.Coordinator.okxStatus(goalID: pending.goalID)] }
            catch { result = ["ok": false, "error": "无法读取连接状态，请检查 Along 服务后重试"] }
            AlongWebView.Coordinator.deliverAlongResult(id: pending.id, result: result, webView: pending.view)
        }
    }
}
