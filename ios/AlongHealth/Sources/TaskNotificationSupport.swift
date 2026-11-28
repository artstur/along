import CryptoKit
import Foundation

@MainActor enum TaskNotificationSupport {
    private static var tail: Task<Void, Never>?

    nonisolated static func date(_ raw: String?) -> Date? {
        guard let raw, raw.range(of: #"(Z|[+-][0-9]{2}:[0-9]{2})$"#, options: .regularExpression) != nil else { return nil }
        let parser = ISO8601DateFormatter()
        if let date = parser.date(from: raw) { return date }
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return parser.date(from: raw)
    }

    nonisolated static func hash(_ s: String) -> String { SHA256.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined() }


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
