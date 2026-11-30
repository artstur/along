import CoreLocation
import CryptoKit
import UIKit

@MainActor
final class LocationEventDelivery: NSObject, @preconcurrency CLLocationManagerDelegate {
    static let shared = LocationEventDelivery()

    private let manager = CLLocationManager()
    private let enabledKey = "along.location.binding.v1"
    private let requestedAlwaysKey = "along.location.requestedAlways.v1"
    private let defaults = UserDefaults.standard
    private var requestedScope: String?
    private var monitoringVisits = false
    private var worker: Task<Void, Never>?
    private var errorScope: String?
    var onStatusChange: () -> Void = {}

    private override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    private var binding: [String: String]? { AlongConnectionStore.load() }
    private var enrollment: (scope: String, startedAt: Date)? {
        guard let scope = binding?["bindingScopeId"], let value = defaults.dictionary(forKey: enabledKey),
              value["scope"] as? String == scope, let startedAt = value["startedAt"] as? Date else { return nil }
        return (scope, startedAt)
    }
    private var enabledScope: String? { enrollment?.scope }

    func restore() {
        let shouldMonitor = enabledScope != nil && manager.authorizationStatus == .authorizedAlways
        if shouldMonitor != monitoringVisits {
            monitoringVisits = shouldMonitor
            if shouldMonitor { manager.startMonitoringVisits() }
            else { manager.stopMonitoringVisits() }
        }
        flush()
    }

    func foreground() {
        restore()
        requestFix()
        onStatusChange()
    }

    func action() {
        guard UIApplication.shared.applicationState == .active, let scope = binding?["bindingScopeId"] else { return }
        let alreadyEnabled = enabledScope == scope
        if !alreadyEnabled { defaults.set(["scope": scope, "startedAt": Date()] as [String: Any], forKey: enabledKey) }
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse:
            foreground()
            if alreadyEnabled {
                if defaults.bool(forKey: requestedAlwaysKey) { openSettings() }
                else {
                    defaults.set(true, forKey: requestedAlwaysKey)
                    manager.requestAlwaysAuthorization()
                }
            }
        case .authorizedAlways: foreground()
        case .denied: openSettings()
        default: break
        }
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    func status() -> [String: Any] {
        guard binding != nil else { return ["permission": "unpaired"] }
        guard let scope = enabledScope else { return ["permission": "off"] }
        let permission: String
        switch manager.authorizationStatus {
        case .authorizedAlways: permission = "always"
        case .authorizedWhenInUse: permission = "foreground"
        case .denied: permission = "denied"
        case .restricted: permission = "restricted"
        default: permission = "off"
        }
        guard let state = try? load(scope) else { return ["permission": permission, "error": true] }
        var result: [String: Any] = ["permission": permission,
            "pending": (state["pending"] as? [[String: Any]])?.isEmpty == false,
            "error": errorScope == scope]
        result["last_synced_at"] = state["last_synced_at"]
        return result
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if UIApplication.shared.applicationState == .active { foreground() }
        else { restore(); onStatusChange() }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let scope = requestedScope else { return }
        requestedScope = nil
        guard let enrollment, scope == enrollment.scope else { return }
        guard let location = locations.last, location.timestamp >= enrollment.startedAt,
              abs(location.timestamp.timeIntervalSinceNow) <= 120 else {
            errorScope = scope
            onStatusChange()
            return
        }
        record(scope, coordinate: location.coordinate, accuracy: location.horizontalAccuracy,
               observation: ["kind": "current", "observed_at": timestamp(location.timestamp)])
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if let scope = requestedScope, scope == enabledScope { errorScope = scope }
        requestedScope = nil
        onStatusChange()
    }

    func locationManager(_ manager: CLLocationManager, didVisit visit: CLVisit) {
        guard let enrollment, manager.authorizationStatus == .authorizedAlways else { return }
        let arrival = visit.arrivalDate == .distantPast ? nil : visit.arrivalDate
        let departure = visit.departureDate == .distantFuture ? nil : visit.departureDate
        guard let firstObservedAt = arrival ?? departure, firstObservedAt >= enrollment.startedAt else { return }
        var observation = ["kind": "visit"]
        if let arrival { observation["arrived_at"] = timestamp(arrival) }
        if let departure { observation["departed_at"] = timestamp(departure) }
        record(enrollment.scope, coordinate: visit.coordinate, accuracy: visit.horizontalAccuracy, observation: observation)
    }

    private func requestFix() {
        guard UIApplication.shared.applicationState == .active, requestedScope == nil,
              let scope = enabledScope, [.authorizedAlways, .authorizedWhenInUse].contains(manager.authorizationStatus) else { return }
        requestedScope = scope
        manager.requestLocation()
    }

    private func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    private func record(_ scope: String, coordinate: CLLocationCoordinate2D, accuracy: Double, observation: [String: String]) {
        guard CLLocationCoordinate2DIsValid(coordinate), accuracy.isFinite, accuracy >= 0 else {
            errorScope = scope
            onStatusChange()
            return
        }
        do {
            var value: [String: Any] = observation
            value["latitude"] = coordinate.latitude
            value["longitude"] = coordinate.longitude
            value["horizontal_accuracy_meters"] = accuracy
            // Include the same fields in the stable id and the upload. An updated visit gets its own event.
            var event: [String: Any] = ["timezone": TimeZone.current.identifier, "observation": value]
            let bytes = try JSONSerialization.data(withJSONObject: event, options: [.sortedKeys])
            let hash = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
            event["event_id"] = "location-" + hash
            var state = try load(scope)
            try DeviceEventQueue.append(event, to: &state, maxPending: 2000)
            try save(state, scope: scope)
            errorScope = nil
            flush()
        } catch { errorScope = scope }
        onStatusChange()
    }

    private func stateURL(_ scope: String) throws -> URL {
        let directory = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: true).appendingPathComponent("AlongLocationEvents", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        return directory.appendingPathComponent(scope + ".json")
    }

    private func load(_ scope: String) throws -> [String: Any] {
        do {
            let data = try Data(contentsOf: stateURL(scope))
            guard let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw DeviceEventQueue.QueueError.invalidEvent
            }
            return result
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile { return [:] }
    }

    private func save(_ state: [String: Any], scope: String) throws {
        let bytes = try JSONSerialization.data(withJSONObject: state, options: [.sortedKeys])
        try bytes.write(to: stateURL(scope), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private func flush() {
        guard worker == nil, let scope = enabledScope, let connection = binding,
              let pending = (try? load(scope))?["pending"] as? [[String: Any]], !pending.isEmpty else { return }
        let backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Along location sync") { [weak self] in
            Task { @MainActor in self?.worker?.cancel() }
        }
        worker = Task {
            defer {
                if backgroundTask != .invalid { UIApplication.shared.endBackgroundTask(backgroundTask) }
                worker = nil
                if enabledScope != scope { flush() }
                onStatusChange()
            }
            do {
                while !Task.isCancelled, enabledScope == scope {
                    var state = try load(scope)
                    guard let event = (state["pending"] as? [[String: Any]])?.first else { return }
                    var input: [String: Any] = connection
                    input["path"] = "/sources/location"
                    input["body"] = event
                    let receipt: [String: Any]
                    do {
                        receipt = try await AlongWebView.Coordinator.agentRequest(input, background: true, privateSourceRequest: true)
                    } catch let AgentBridgeError.receipt(value) { receipt = value }
                    guard enabledScope == scope else { return }
                    state = try load(scope)
                    let result = DeviceEventQueue.advance(&state, receipt: receipt)
                    guard result != .retry else { return }
                    if result == .acknowledged { state["last_synced_at"] = timestamp(Date()) }
                    try save(state, scope: scope)
                    errorScope = result == .held ? scope : nil
                }
            } catch { /* Keep the same durable event for the next delivery opportunity. */ }
        }
    }
}
