import UserNotifications
import Foundation
import HealthKit
import CryptoKit
import Security
import UIKit

final class HealthKitReader {
    private let store = HKHealthStore()
    private var observers: [HKObserverQuery] = []
    private var readingDates: [HealthMetric: Date] = [:]

    func read(_ selection: Set<HealthMetric>, requestPermission: Bool = true, includeContext: Bool = true, includeComparisonHistory: Bool = false) async throws -> HealthSummary {
        guard HKHealthStore.isHealthDataAvailable() else {
            throw ReaderError.unavailable
        }
        let ordered = HealthMetric.allCases.filter { selection.contains($0) }
        guard !ordered.isEmpty else { throw ReaderError.emptySelection }
        var types = Set<HKObjectType>(ordered.map(Self.sampleType))
        // This requests read access only for the boxes the person checked.
        if requestPermission {
            if selection.contains(.workout) && includeContext { types.formUnion(Self.workoutDetailReadTypes()) }
            try await store.requestAuthorization(toShare: Set<HKSampleType>(), read: types)
        }

        let now = Date()
        readingDates = [:]
        var result = HealthSummary(selected: ordered, capturedAt: now)
        if selection.contains(.steps), let day = Calendar.current.dateInterval(of: .day, for: now),
           let previous = Calendar.current.dateInterval(of: .day, for: day.start.addingTimeInterval(-1)) {
            result.steps = try await steps(from: day.start, until: now)
            do {
                result.previousSteps = try await steps(from: previous.start, until: previous.end)
                result.previousStepDay = previous
            } catch {
                // Today's successful read can still sync. Retry this closed window on the next collection.
            }
        }
        if selection.contains(.workout) {
            let workout = try await recentWorkouts(now: now, includeContext: includeContext)
            result.workoutMinutes = workout.minutes
            result.workoutCount = workout.count
            result.workoutSummary = workout.summary
            result.recentHistory["workout"] = workout.history
        }
        if selection.contains(.weight) {
            result.weightKg = try await latestWeight()
            if includeContext && includeComparisonHistory { result.recentHistory["weight"] = try await weightHistory(now: now) }
        }
        if selection.contains(.sleep) {
            let sleep = try await recentSleep(now: now, includeContext: includeContext, includeHistory: includeContext && includeComparisonHistory)
            result.sleepMinutes = sleep.latestMinutes
            result.sleepSummary = sleep.summary
            result.closedSleep = sleep.closed
            result.recentHistory["sleep"] = sleep.history
        }
        if selection.contains(.activeEnergy) {
            let day = Calendar.current.startOfDay(for: now)
            result.activeEnergyKcal = try await activeEnergy(from: day, until: now)
            if includeContext, let previous = Calendar.current.date(byAdding: .day, value: -1, to: day) {
                result.previousActiveEnergyKcal = try? await activeEnergy(from: previous, until: day)
            }
        }
        if selection.contains(.restingHeartRate) { result.restingHeartRate = try await latestRestingHeartRate(now: now) }
        if selection.contains(.wristTemperature) { result.wristTemperatureC = try await latestWristTemperature(now: now) }
        result.readingDates = readingDates
        return result
    }

    func observe(_ selection: Set<HealthMetric>, onChange: @escaping () -> Void) {
        observeChanges(selection) { completion in onChange(); completion() }
    }

    static func sampleType(_ metric: HealthMetric) -> HKSampleType {
        switch metric {
        case .steps: return HKObjectType.quantityType(forIdentifier: .stepCount)!
        case .workout: return .workoutType()
        case .activeEnergy: return HKObjectType.quantityType(forIdentifier: .activeEnergyBurned)!
        case .weight: return HKObjectType.quantityType(forIdentifier: .bodyMass)!
        case .restingHeartRate: return HKObjectType.quantityType(forIdentifier: .restingHeartRate)!
        case .wristTemperature: return HKObjectType.quantityType(forIdentifier: .appleSleepingWristTemperature)!
        case .sleep: return HKObjectType.categoryType(forIdentifier: .sleepAnalysis)!
        }
    }

    // Extra read types belong to the explicitly selected workout summary, never
    // a foreground/background refresh. Optional denial must not break old facts.
    private static func workoutDetailReadTypes() -> Set<HKObjectType> {
        var identifiers: [HKQuantityTypeIdentifier] = [.heartRate, .activeEnergyBurned,
            .distanceWalkingRunning, .distanceCycling, .distanceSwimming, .distanceWheelchair]
        if #available(iOS 18.0, *) { identifiers += [.workoutEffortScore, .estimatedWorkoutEffortScore] }
        return Set(identifiers.compactMap { HKObjectType.quantityType(forIdentifier: $0) })
    }

    func observeChanges(_ selection: Set<HealthMetric>, onChange: @escaping (@escaping () -> Void) -> Void) {
        stopObserving()
        for metric in selection {
            let query = HKObserverQuery(sampleType: Self.sampleType(metric), predicate: nil) { _, completion, error in
                guard error == nil else { completion(); return }
                onChange(completion)
            }
            observers.append(query)
            store.execute(query)
        }
    }

    private var registration: Task<Void, Never>?
    func updateBackgroundDelivery(_ desired: Set<HealthMetric>) {
        let previous = registration
        registration = Task {
            await previous?.value
            let defaults = UserDefaults.standard, key = "along.health.registeredBackgroundTypes.v1"
            var enabled = Set((defaults.stringArray(forKey: key) ?? []).compactMap(HealthMetric.init(rawValue:)))
            for metric in HealthMetric.allCases where desired.contains(metric) || enabled.contains(metric) {
                do {
                    if desired.contains(metric) {
                        try await store.enableBackgroundDelivery(for: Self.sampleType(metric), frequency: .immediate)
                        enabled.insert(metric)
                    } else {
                        try await store.disableBackgroundDelivery(for: Self.sampleType(metric))
                        enabled.remove(metric)
                    }
                    defaults.set(enabled.map(\.rawValue), forKey: key)
                } catch { /* A later launch or permission change retries registration. */ }
            }
        }
    }

    func stopObserving() {
        observers.forEach { store.stop($0) }
        observers.removeAll()
    }

    private func steps(from start: Date, until end: Date) async throws -> Int? {
        let type = HKQuantityType.quantityType(forIdentifier: .stepCount)!
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        let statistics = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<HKStatistics?, Error>) in
            let query = HKStatisticsQuery(quantityType: type, quantitySamplePredicate: predicate, options: .cumulativeSum) { _, value, error in
                if let error, Self.isNoData(error) { continuation.resume(returning: nil) }
                else if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: value) }
            }
            store.execute(query)
        }
        guard let count = statistics?.sumQuantity()?.doubleValue(for: .count()) else { return nil }
        return max(0, Int(count.rounded(.down)))
    }

    private func activeEnergy(from start: Date, until end: Date) async throws -> Int? {
        let type = HKQuantityType.quantityType(forIdentifier: .activeEnergyBurned)!
        let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
        let statistics = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<HKStatistics?, Error>) in
            let query = HKStatisticsQuery(quantityType: type, quantitySamplePredicate: predicate, options: .cumulativeSum) { _, value, error in
                if let error, Self.isNoData(error) { continuation.resume(returning: nil) }
                else if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: value) }
            }
            store.execute(query)
        }
        guard let kcal = statistics?.sumQuantity()?.doubleValue(for: .kilocalorie()) else { return nil }
        return max(0, Int(kcal.rounded()))
    }

    private func latestRestingHeartRate(now: Date) async throws -> Int? {
        let type = HKQuantityType.quantityType(forIdentifier: .restingHeartRate)!
        guard let sample = try await latestQuantity(type, since: -7, now: now) else { return nil }
        readingDates[.restingHeartRate] = sample.endDate
        let beatsPerMinute = HKUnit.count().unitDivided(by: .minute())
        return max(0, Int(sample.quantity.doubleValue(for: beatsPerMinute).rounded()))
    }

    private func latestWristTemperature(now: Date) async throws -> Double? {
        let type = HKQuantityType.quantityType(forIdentifier: .appleSleepingWristTemperature)!
        guard let sample = try await latestQuantity(type, since: -30, now: now) else { return nil }
        readingDates[.wristTemperature] = sample.endDate
        return (sample.quantity.doubleValue(for: .degreeCelsius()) * 10).rounded() / 10
    }

    private func latestQuantity(_ type: HKQuantityType, since days: Int, now: Date) async throws -> HKQuantitySample? {
        guard let start = Calendar.current.date(byAdding: .day, value: days, to: now) else { return nil }
        let predicate = HKQuery.predicateForSamples(withStart: start, end: now, options: [])
        let sorted = [NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: false)]
        return try await samples(of: type, predicate: predicate, limit: 1, sort: sorted).first as? HKQuantitySample
    }

    private func recentWorkouts(now: Date, includeContext: Bool) async throws -> (minutes: Int?, count: Int?, summary: [String: Any]?, history: [String: Any]?) {
        var calendar = Calendar(identifier: .iso8601)
        calendar.timeZone = .current
        let weekStart = calendar.dateInterval(of: .weekOfYear, for: now)!.start
        let todayStart = calendar.startOfDay(for: now)
        let yesterdayStart = calendar.date(byAdding: .day, value: -1, to: todayStart)!
        let recentStart = calendar.date(byAdding: .day, value: -6, to: todayStart)!
        let start = includeContext ? calendar.date(byAdding: .day, value: -27, to: todayStart)! : weekStart
        let predicate = HKQuery.predicateForSamples(withStart: start, end: now, options: .strictStartDate)
        var seen: Set<UUID> = []
        let workouts = try await samples(of: .workoutType(), predicate: predicate).compactMap { $0 as? HKWorkout }
            .filter { $0.endDate <= now && $0.startDate <= $0.endDate && $0.duration.isFinite && $0.duration >= 0
                && $0.duration <= $0.endDate.timeIntervalSince($0.startDate) + 1 && seen.insert($0.uuid).inserted }
            .sorted { $0.startDate == $1.startDate ? $0.uuid.uuidString < $1.uuid.uuidString : $0.startDate > $1.startDate }
        let history = includeContext ? HealthHistoryWindows(endingAt: todayStart, calendar: calendar)
            .workout(workouts.map { ($0.startDate, $0.duration) }) : nil
        guard !workouts.isEmpty else { return (nil, nil, nil, history) }
        let week = workouts.filter { $0.startDate >= weekStart }
        let weekMinutes = Int(week.reduce(0.0) { $0 + $1.duration } / 60)
        guard includeContext else { return (weekMinutes, week.count, nil, nil) }
        let today = workouts.filter { $0.startDate >= todayStart }
        let yesterday = workouts.filter { $0.startDate >= yesterdayStart && $0.startDate < todayStart }
        // Only grouped counts/timing/durations cross the bridge, never HKWorkout samples.
        let groups = Dictionary(grouping: workouts) { workout in
            "\(workout.workoutActivityType.rawValue)-\((calendar.component(.weekday, from: workout.startDate) + 5) % 7 + 1)-\(calendar.component(.hour, from: workout.startDate))"
        }
        let formatter = ISO8601DateFormatter()
        let newestGroups = groups.sorted { lhs, rhs in
            let left = lhs.value.map(\.startDate).max()!
            let right = rhs.value.map(\.startDate).max()!
            return left == right ? lhs.key < rhs.key : left > right
        }
        let patterns: [[String: Any]] = newestGroups.prefix(40).compactMap { _, values in
            guard let first = values.first, let latest = values.map(\.startDate).max() else { return nil }
            return ["activity": Self.activityName(first.workoutActivityType),
                    "weekday": (calendar.component(.weekday, from: first.startDate) + 5) % 7 + 1,
                    "hour": calendar.component(.hour, from: first.startDate), "count": values.count,
                    "recentCount": values.filter { $0.startDate >= recentStart }.count,
                    "averageMinutes": Int(values.reduce(0.0) { $0 + $1.duration } / Double(values.count) / 60),
                    "lastObservedAt": formatter.string(from: calendar.startOfDay(for: latest))]
        }
        var recentSessions: [[String: Any]] = []
        for workout in workouts.prefix(7) {
            if let detail = await workoutDetail(workout, now: now) { recentSessions.append(detail) }
        }
        let summary: [String: Any] = ["windowDays": 28, "weekStartAt": formatter.string(from: weekStart),
            "todayMinutes": Int(today.reduce(0.0) { $0 + $1.duration } / 60), "todayCount": today.count,
            "yesterdayMinutes": Int(yesterday.reduce(0.0) { $0 + $1.duration } / 60),
            "latestWorkoutAt": formatter.string(from: workouts.map(\.startDate).max()!), "patterns": patterns,
            "recentSessions": recentSessions]
        return (weekMinutes, week.count, summary, history)
    }

    private func workoutDetail(_ workout: HKWorkout, now: Date) async -> [String: Any]? {
        let indoor = workout.metadata?[HKMetadataKeyIndoorWorkout] as? Bool
        var detail = WorkoutObservation(activity: Self.activityName(workout.workoutActivityType),
            start: workout.startDate, end: workout.endDate, durationSeconds: workout.duration,
            location: indoor.map { $0 ? "indoor" : "outdoor" } ?? "unknown")
        // HKWorkout owns these associated aggregate quantities; no fine-grained
        // sample, identifier, route, device or arbitrary metadata leaves this method.
        detail.distanceMeters = workout.totalDistance?.doubleValue(for: .meter())
        let energy = HKQuantityType.quantityType(forIdentifier: .activeEnergyBurned)!
        detail.activeEnergyKcal = workout.statistics(for: energy)?.sumQuantity()?.doubleValue(for: .kilocalorie())
            ?? workout.totalEnergyBurned?.doubleValue(for: .kilocalorie())
        let heartRate = HKQuantityType.quantityType(forIdentifier: .heartRate)!
        let bpm = HKUnit.count().unitDivided(by: .minute())
        if let stats = try? await associatedStatistics(heartRate, workout: workout) {
            detail.averageHeartRateBpm = stats.averageQuantity()?.doubleValue(for: bpm)
            detail.maximumHeartRateBpm = stats.maximumQuantity()?.doubleValue(for: bpm)
        }
        if #available(iOS 18.0, *) {
            detail.effortScore = try? await workoutEffort(.workoutEffortScore, workout: workout)
            detail.estimatedEffortScore = try? await workoutEffort(.estimatedWorkoutEffortScore, workout: workout)
        }
        return detail.payload(observedAt: now)
    }

    private func associatedStatistics(_ type: HKQuantityType, workout: HKWorkout) async throws -> HKStatistics? {
        try await withCheckedThrowingContinuation { continuation in
            let query = HKStatisticsQuery(quantityType: type, quantitySamplePredicate: HKQuery.predicateForObjects(from: workout),
                options: [.discreteAverage, .discreteMax]) { _, value, error in
                if let error, !Self.isNoData(error) { continuation.resume(throwing: error) }
                else { continuation.resume(returning: value) }
            }
            store.execute(query)
        }
    }

    @available(iOS 18.0, *)
    private func workoutEffort(_ identifier: HKQuantityTypeIdentifier, workout: HKWorkout) async throws -> Double? {
        guard let type = HKObjectType.quantityType(forIdentifier: identifier) else { return nil }
        let predicate = HKQuery.predicateForWorkoutEffortSamplesRelated(workout: workout, activity: nil)
        let sorted = [NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: false)]
        guard let value = try await samples(of: type, predicate: predicate, limit: 1, sort: sorted).first as? HKQuantitySample else { return nil }
        return value.quantity.doubleValue(for: .appleEffortScore())
    }

    private static func activityName(_ type: HKWorkoutActivityType) -> String {
        switch type {
        case .yoga: "yoga"
        case .walking: "walking"
        case .hiking: "hiking"
        case .running: "running"
        case .cycling: "cycling"
        case .swimming: "swimming"
        case .pilates: "pilates"
        case .traditionalStrengthTraining: "strength_training"
        case .functionalStrengthTraining: "functional_strength_training"
        case .highIntensityIntervalTraining: "hiit"
        default: "healthkit_activity_\(type.rawValue)"
        }
    }

    private func latestWeight() async throws -> Double? {
        let type = HKQuantityType.quantityType(forIdentifier: .bodyMass)!
        let sorted = [NSSortDescriptor(key: HKSampleSortIdentifierEndDate, ascending: false)]
        let values = try await samples(of: type, predicate: nil, limit: 1, sort: sorted)
        guard let latest = values.first as? HKQuantitySample else { return nil }
        readingDates[.weight] = latest.endDate
        return (latest.quantity.doubleValue(for: .gramUnit(with: .kilo)) * 10).rounded() / 10
    }

    private func weightHistory(now: Date) async throws -> [String: Any] {
        let calendar = Calendar.current
        let windows = HealthHistoryWindows(endingAt: calendar.startOfDay(for: now), calendar: calendar)
        let type = HKQuantityType.quantityType(forIdentifier: .bodyMass)!
        let predicate = HKQuery.predicateForSamples(withStart: windows.start, end: windows.end, options: [])
        let values = try await samples(of: type, predicate: predicate)
        return windows.weight(values.compactMap { sample in
            guard let weight = sample as? HKQuantitySample else { return nil }
            return (weight.endDate, weight.quantity.doubleValue(for: .gramUnit(with: .kilo)))
        })
    }

    private func recentSleep(now: Date, includeContext: Bool, includeHistory: Bool) async throws -> (latestMinutes: Int?, summary: [String: Any]?, history: [String: Any]?, closed: [String: Any]?) {
        let window = SleepObservationWindow(now: now, calendar: .current)
        let start: Date
        if includeHistory {
            start = HealthHistoryWindows(endingAt: window.averageThrough, calendar: window.calendar).start
        } else if includeContext {
            start = window.start
        } else {
            start = window.calendar.date(byAdding: .day, value: -1, to: window.latestBoundary)!
        }
        let predicate = HKQuery.predicateForSamples(withStart: start, end: window.latestEnd, options: [])
        let values = try await samples(of: HKCategoryType.categoryType(forIdentifier: .sleepAnalysis)!, predicate: predicate)
        let stages = values.compactMap { sample -> SleepStageObservation? in
            guard let sleep = sample as? HKCategorySample, sleep.startDate < sleep.endDate,
                  let stage = HKCategoryValueSleepAnalysis(rawValue: sleep.value) else { return nil }
            let name: String
            switch stage {
            case .asleepCore: name = "core"
            case .asleepDeep: name = "deep"
            case .asleepREM: name = "rem"
            case .asleepUnspecified: name = "unspecified"
            case .awake: name = "awake"
            default: return nil
            }
            return SleepStageObservation(interval: DateInterval(start: sleep.startDate, end: sleep.endDate), stage: name)
        }
        let ranges = values.compactMap { sample -> DateInterval? in
            guard let sleep = sample as? HKCategorySample,
                  let stage = HKCategoryValueSleepAnalysis(rawValue: sleep.value),
                  HKCategoryValueSleepAnalysis.allAsleepValues.contains(stage) else { return nil }
            return sleep.startDate < sleep.endDate ? DateInterval(start: sleep.startDate, end: sleep.endDate) : nil
        }
        let latest = window.summarize(ranges, includeHistory: includeHistory, stages: stages)
        let closed = includeContext ? window.mostRecentClosedSummary(ranges, stages: stages) : nil
        return (latest.latestMinutes, latest.summary, latest.history, closed)
    }

    private func samples(of type: HKSampleType, predicate: NSPredicate?, limit: Int = HKObjectQueryNoLimit, sort: [NSSortDescriptor]? = nil) async throws -> [HKSample] {
        try await withCheckedThrowingContinuation { continuation in
            let query = HKSampleQuery(sampleType: type, predicate: predicate, limit: limit, sortDescriptors: sort) { _, values, error in
                if let error, Self.isNoData(error) { continuation.resume(returning: []) }
                else if let error { continuation.resume(throwing: error) }
                else { continuation.resume(returning: values ?? []) }
            }
            store.execute(query)
        }
    }

    private static func isNoData(_ error: Error) -> Bool {
        let value = error as NSError
        return value.domain == HKErrorDomain && value.code == HKError.Code.errorNoData.rawValue
    }
}

enum ReaderError: LocalizedError {
    case unavailable, emptySelection
    var errorDescription: String? {
        switch self {
        case .unavailable: "这台设备无法读取 Apple Health。请使用 iPhone 真机。"
        case .emptySelection: "请至少选择一种数据。"
        }
    }
}

@MainActor final class HealthDeliveryAppDelegate: NSObject, UIApplicationDelegate {
    private var awaitingInitialForeground = true
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
        EventTaskNotifications.shared.received(token:token)
    }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = EventTaskNotifications.shared
        if application.applicationState == .active { becameActive() }
        HealthEventDelivery.shared.configureObservers()
        LocationEventDelivery.shared.restore()
        NotificationCenter.default.addObserver(self, selector: #selector(enterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(becameActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(unlocked), name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
        return true
    }
    @objc private func enterForeground() {
        awaitingInitialForeground = false
        HealthEventDelivery.shared.request()
    }
    @objc private func becameActive() {
        if awaitingInitialForeground { enterForeground() }
        LocationEventDelivery.shared.foreground()
    }
    @objc private func unlocked() {
        HealthEventDelivery.shared.request()
        LocationEventDelivery.shared.restore()
    }
}

// New event protocol: a protected durable outbox shared by foreground and HealthKit background callbacks.
// Credentials remain in Keychain. A stored binding hash prevents delivery after re-pairing to another identity.
@MainActor final class HealthEventDelivery {
    static let shared = HealthEventDelivery()
    private let reader = HealthKitReader(), defaults = UserDefaults.standard
    private let enabledKey = "along.health.events.binding.v1", dirtyKey = "along.health.events.dirty.v1"
    private var worker: Task<Void, Never>?
    private var callbacks: [() -> Void] = []
    private var selection: Set<HealthMetric> = []
    var enabled: Bool { defaults.string(forKey: enabledKey) != nil }
    private var selected: Set<HealthMetric> {
        guard defaults.bool(forKey: "along.health.contextReview.v1") else { return [] }
        return Set((defaults.stringArray(forKey: "along.health.selectedTypes") ?? []).compactMap(HealthMetric.init(rawValue:)))
    }
    private func connectionHash(_ c: [String: String]) throws -> String {
        guard let seed = c["bindingScopeId"] else { throw AgentBridgeError.invalidConfiguration }
        return SHA256.hash(data: Data(seed.utf8)).map { String(format: "%02x", $0) }.joined()
    }
    private func connection() throws -> ([String: String], String) {
        guard let c = AlongConnectionStore.load() else { throw AgentBridgeError.invalidConfiguration }
        return (c, try connectionHash(c))
    }
    private func owns(_ state: [String: Any], hash: String) -> Bool {
        state["binding"] as? String == hash && defaults.string(forKey: enabledKey) == hash
    }

    private func stateURL(createDirectory: Bool = true) throws -> URL {
        let dir = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: createDirectory)
            .appendingPathComponent("AlongHealthEvents", isDirectory: true)
        if createDirectory {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
            var excluded = dir, values = URLResourceValues(); values.isExcludedFromBackup = true; try excluded.setResourceValues(values)
        }
        return dir.appendingPathComponent("outbox.json")
    }
    private func load(createDirectory: Bool = true) throws -> [String: Any] {
        do {
            let data = try Data(contentsOf: stateURL(createDirectory: createDirectory))
            guard let state = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw AgentBridgeError.invalidConfiguration }
            return state
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile { return [:] }
    }
    private func save(_ state: [String: Any]) throws {
        try JSONSerialization.data(withJSONObject: state, options: [.sortedKeys]).write(to: stateURL(), options: [.atomic, .completeFileProtection])
    }
    private func call(_ connection: [String: String], path: String, body: [String: Any]) async throws -> [String: Any] {
        var input = connection.reduce(into: [String: Any]()) { $0[$1.key] = $1.value }
        input["path"] = path; input["body"] = body
        return try await AlongWebView.Coordinator.agentRequest(input, background: UIApplication.shared.applicationState == .background)
    }
    private func verifiedUser(_ c: [String: String]) async throws -> String {
        let status = try await call(c, path: "/connection/status", body: [:])
        guard let user = AlongEventStatus.user(status), try connection().0 == c else { throw AgentBridgeError.invalidConfiguration }
        return user
    }
    func configure() async throws -> [String: Any] {
        let (c, hash) = try connection()
        let user = try await verifiedUser(c)
        var state = try load()
        if !owns(state, hash: hash) || state["user"] as? String != user {
            // Keep an old outbox on disk for its original identity instead of sending it to the new one.
            if !state.isEmpty {
                let archived = try stateURL().deletingLastPathComponent().appendingPathComponent("previous-" + UUID().uuidString + ".json")
                try JSONSerialization.data(withJSONObject: state).write(to: archived, options: [.atomic, .completeFileProtection])
            }
            state = ["binding": hash, "user": user, "pending": []]
            try save(state)
        }
        defaults.set(state["binding"] as? String, forKey: enabledKey)
        configureObservers(); request()
        return ["enabled": true]
    }
    func configureObservers() {
        let desired = enabled && AlongConnectionStore.load() != nil ? selected : []
        guard desired != selection else { return }
        selection = desired
        reader.observeChanges(desired) { completion in
            Task { @MainActor in HealthEventDelivery.shared.request(completion) }
        }
        reader.updateBackgroundDelivery(desired)
    }
    func consentChanged() { configureObservers(); request() }
    func request(_ completion: @escaping () -> Void = {}) {
        guard enabled else { completion(); return }
        defaults.set(true, forKey: dirtyKey)
        guard UIApplication.shared.isProtectedDataAvailable else { completion(); return }
        callbacks.append(completion)
        guard worker == nil else { return }
        worker = Task {
            while !callbacks.isEmpty {
                let batch = callbacks; callbacks.removeAll()
                do { try await deliver() } catch { /* Durable queue and dirty marker recover on next execution opportunity. */ }
                batch.forEach { $0() }
            }
            worker = nil
        }
    }
    private func deliver() async throws {
        guard let c = AlongConnectionStore.load() else { return }
        let hash = try connectionHash(c)
        var state = try load()
        guard owns(state, hash: hash), let identity = state["binding"] as? String,
              let user = state["user"] as? String else { return }
        let types = selected
        if !types.isEmpty {
            let summary = try await HealthDeviceDataCollector(reader: reader, types: types).collect()
            guard types == selected, try connection().0 == c else { return }
            // Re-read after awaiting collection to retain concurrent changes to the queue.
            state = try load()
            guard owns(state, hash: hash), state["binding"] as? String == identity,
                  state["user"] as? String == user else { return }
            var batches = [("lastContent", summary.eventSummaries())]
            if let closedDay = summary.previousStepSummary() { batches.append(("lastStepDayContent", [closedDay])) }
            if let energy = summary.closedEnergySummary() { batches.append(("lastClosedEnergyContent", [energy])) }
            if let closedNight = summary.closedSleepSummary() { batches.append(("lastClosedSleepContent", [closedNight])) }
            for (key, summaries) in batches {
                let content = try HealthEventOutbox.content(summaries)
                guard state[key] as? String != content else { continue }
                let event: [String: Any] = ["event_id": "health-" + UUID().uuidString.lowercased(), "schema_version": "1",
                    "event_type": "along.health_summary_updated", "occurred_at": ISO8601DateFormatter().string(from: summary.capturedAt),
                    "timezone": TimeZone.current.identifier, "payload": ["event_type": "along.health_summary_updated", "summaries": summaries]]
                try DeviceEventQueue.append(event, to: &state, maxPending: Int.max)
                state[key] = content
            }
            try save(state)
        }
        if (state["pending"] as? [[String: Any]])?.isEmpty == false {
            guard try await verifiedUser(c) == user else { return }
            state = try load()
            guard owns(state, hash: hash), state["user"] as? String == user else { return }
        }
        while let event = (state["pending"] as? [[String: Any]])?.first {
            guard types == selected, !types.isEmpty, try connection().0 == c else { return }
            if !HealthEventOutbox.permitted(event, types: types) {
                // 与 DeviceEventQueue.advance 同口径：held 必须有上限，否则每次终态回执都把完整事件体
                // 追加进去且永不裁剪，单事件开销也随之变成 O(held 体积)。
                var held = state["held"] as? [[String: Any]] ?? []; held.append(event); state["held"] = Array(held.suffix(100))
                var pending = state["pending"] as? [[String: Any]] ?? []; pending.removeFirst(); state["pending"] = pending
                try save(state); continue
            }
            let receipt: [String: Any]
            do { receipt = try await call(c, path: "/events", body: event) }
            catch AgentBridgeError.receipt(let failure) {
                guard HealthEventOutbox.terminal(event, receipt: failure) else { throw AgentBridgeError.receipt(failure) }
                receipt = failure
            }
            // Re-read the binding and event before acknowledging it to retain concurrent appends.
            state = try load()
            let (current, currentHash) = try connection()
            if c != current { return }
            guard owns(state, hash: currentHash), state["binding"] as? String == identity,
                  state["user"] as? String == user,
                  let first = (state["pending"] as? [[String: Any]])?.first,
                  try JSONSerialization.data(withJSONObject: first, options: [.sortedKeys]) == JSONSerialization.data(withJSONObject: event, options: [.sortedKeys])
            else { return }
            if HealthEventOutbox.terminal(event, receipt: receipt) {
                var held = state["held"] as? [[String: Any]] ?? []; held.append(["event": event, "receipt": receipt]); state["held"] = Array(held.suffix(100))
            } else if !HealthEventOutbox.acknowledged(event, by: receipt) { throw AgentBridgeError.invalidConfiguration }
            var pending = state["pending"] as? [[String: Any]] ?? []; pending.removeFirst(); state["pending"] = pending
            try save(state) // A failed save causes a safe same-id duplicate next time.
            if HealthEventOutbox.acknowledged(event, by: receipt),
               let rows = receipt["completed_reminders"] as? [[String:String]], !rows.isEmpty {
                await EventTaskNotifications.shared.withdrawCompleted(rows, connection: c, user: user)
                state = try load()
                guard owns(state, hash: currentHash), state["binding"] as? String == identity,
                      state["user"] as? String == user, try connection().0 == c else { return }
            }
        }
        defaults.set(false, forKey: dirtyKey)
    }

}

// Pure Foundation contract, executed from the actual source by the native queue regression tests.
enum HealthEventOutbox {
    static func content(_ summaries: [[String: Any]]) throws -> String {
        let facts = summaries.map { row in row.filter { $0.key != "metric_version" } }
        let data = try JSONSerialization.data(withJSONObject: facts, options: [.sortedKeys])
        return data.base64EncodedString()
    }
    static func permitted(_ event: [String: Any], types: Set<HealthMetric>) -> Bool {
        let names: [HealthMetric: String] = [.steps: "steps", .workout: "workout", .activeEnergy: "active_energy", .weight: "weight",
            .restingHeartRate: "resting_heart_rate", .wristTemperature: "wrist_temperature", .sleep: "sleep"]
        let allowed = Set(types.compactMap { names[$0] })
        guard let payload = event["payload"] as? [String: Any], let summaries = payload["summaries"] as? [[String: Any]], !summaries.isEmpty else { return false }
        return summaries.allSatisfy { row in (row["type"] as? String).map { allowed.contains($0) } ?? false }
    }
    static func terminal(_ event: [String: Any], receipt: [String: Any]) -> Bool {
        DeviceEventQueue.disposition(event: event, receipt: receipt) == .held
    }
    static func acknowledged(_ event: [String: Any], by receipt: [String: Any]) -> Bool {
        DeviceEventQueue.disposition(event: event, receipt: receipt) == .acknowledged
    }
}
