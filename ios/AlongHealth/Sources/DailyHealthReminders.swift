import CryptoKit
import Foundation
import UserNotifications

enum DailyReminderScope {
    static func date(_ raw: String?) -> Date? {
        guard let raw, raw.range(of: #"(Z|[+-][0-9]{2}:[0-9]{2})$"#, options: .regularExpression) != nil else { return nil }
        let parser = ISO8601DateFormatter()
        if let date = parser.date(from: raw) { return date }
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return parser.date(from: raw)
    }

    static func hash(_ s: String) -> String { SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined() }

}

@MainActor enum DailyHealthReminders {
    private static let ledgerKey = "along.health.dailyReminderReceipts.v1"
    private static var tail: Task<Void, Never>?

    private static func ledger() -> [String: [String: String]] {
        UserDefaults.standard.dictionary(forKey: ledgerKey) as? [String: [String: String]] ?? [:]
    }

    nonisolated static func owns(_ request: UNNotificationRequest, goalKey: String) -> Bool {
        let info = request.content.userInfo
        guard info["goalKey"] as? String == goalKey, let topic = info["dailyTopic"] as? String, topicsForOwnership.contains(topic),
              let day = info["localDate"] as? String else { return false }
        return request.identifier == "along.daily." + DailyReminderScope.hash([goalKey,day,topic].joined(separator: "\n"))
    }
    private nonisolated static let topicsForOwnership: Set<String> = ["sleep", "workout"]

    static func deliveryTaskID(_ request: UNNotificationRequest, goalKey: String) -> String? {
        guard let requestID=request.content.userInfo["requestId"] as? String else { return nil }
        let row=ledger().values.first { $0["identifier"]==request.identifier && $0["goalKey"]==goalKey && $0["requestId"]==requestID }
        guard let id=row?["planTaskId"], !id.isEmpty else {return nil}
        return id
    }

    static func deliveryTopic(_ request: UNNotificationRequest, goalKey: String) -> String? {
        if owns(request, goalKey: goalKey) { return request.content.userInfo["dailyTopic"] as? String }
        return ledger().values.first { $0["identifier"] == request.identifier && $0["goalKey"] == goalKey }?["topic"]
    }

    // Keep native notification reconciliation and local clearing serialized.
    static func serialized(_ operation: @escaping @MainActor () async throws -> [String: Any]) async throws -> [String: Any] {
        let previous = tail
        let work = Task {
            await previous?.value
            return try await operation()
        }
        tail = Task { _ = try? await work.value }
        return try await work.value
    }
}
