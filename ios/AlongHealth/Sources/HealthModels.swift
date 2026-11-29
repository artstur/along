import Foundation

// Device-local inputs are deliberately not Codable. Only the bounded, allowlisted
// aggregate projection below can cross the bridge; no sample identity or metadata.
struct WorkoutObservation {
    let activity: String
    let start: Date
    let end: Date
    let durationSeconds: Double
    let location: String
    var distanceMeters: Double? = nil
    var activeEnergyKcal: Double? = nil
    var averageHeartRateBpm: Double? = nil
    var maximumHeartRateBpm: Double? = nil
    var effortScore: Double? = nil
    var estimatedEffortScore: Double? = nil

    func payload(observedAt: Date) -> [String: Any]? {
        guard start <= end, end <= observedAt, durationSeconds.isFinite, durationSeconds >= 0,
              durationSeconds <= 40320 * 60, durationSeconds <= end.timeIntervalSince(start) + 1 else { return nil }
        let iso = ISO8601DateFormatter()
        var result: [String: Any] = ["activity": activity, "startAt": iso.string(from: start),
            "endAt": iso.string(from: end), "durationMinutes": (durationSeconds / 60 * 100).rounded(.down) / 100,
            "location": ["indoor", "outdoor"].contains(location) ? location : "unknown"]
        func add(_ key: String, _ value: Double?, _ lower: Double, _ upper: Double) {
            if let value, value.isFinite, value >= lower, value <= upper {
                result[key] = (value * 100).rounded() / 100
            }
        }
        add("distanceMeters", distanceMeters, 0, 1_000_000)
        add("activeEnergyKcal", activeEnergyKcal, 0, 100_000)
        add("averageHeartRateBpm", averageHeartRateBpm, 0.01, 400)
        add("maximumHeartRateBpm", maximumHeartRateBpm, 0.01, 400)
        if let average = result["averageHeartRateBpm"] as? Double,
           let maximum = result["maximumHeartRateBpm"] as? Double, average > maximum {
            result.removeValue(forKey: "averageHeartRateBpm")
            result.removeValue(forKey: "maximumHeartRateBpm")
        }
        add("effortScore", effortScore, 1, 10)
        add("estimatedEffortScore", estimatedEffortScore, 1, 10)
        return result
    }
}

struct SleepStageObservation {
    let interval: DateInterval
    let stage: String
}

// Interval partitioning prevents overlapping devices and unspecified/specific
// stages from multiplying minutes. Conflicting specific stages stay uncertain.
private func sleepStageAggregate(_ records: [SleepStageObservation], lower: Date, upper: Date) -> (minutes: [String: Double], overlap: Bool) {
    let known: Set<String> = ["core", "deep", "rem", "unspecified", "awake"]
    let clipped = records.compactMap { record -> SleepStageObservation? in
        let start = max(record.interval.start, lower), end = min(record.interval.end, upper)
        return known.contains(record.stage) && start < end
            ? SleepStageObservation(interval: DateInterval(start: start, end: end), stage: record.stage) : nil
    }
    let edges = Set(clipped.flatMap { [$0.interval.start, $0.interval.end] }).sorted()
    var seconds: [String: Double] = [:]
    var overlap = false
    guard edges.count > 1 else { return ([:], false) }
    for index in 0..<(edges.count - 1) {
        let start = edges[index], end = edges[index + 1]
        let active = Set(clipped.filter { $0.interval.start < end && $0.interval.end > start }.map(\.stage))
        let specific = active.subtracting(["awake", "unspecified"])
        let stage: String?
        if specific.count > 1 { stage = "unspecified"; overlap = true }
        else if let value = specific.first { stage = value }
        else if active.contains("unspecified") { stage = "unspecified" }
        else { stage = active.contains("awake") ? "awake" : nil }
        if let stage { seconds[stage, default: 0] += end.timeIntervalSince(start) }
    }
    return (seconds.mapValues { ($0 / 60 * 100).rounded(.down) / 100 }, overlap)
}

// Half-open windows count complete local days. Calendar day arithmetic also
// handles the 23- and 25-hour days around daylight saving transitions.
struct HealthHistoryWindows {
    let calendar: Calendar
    let start: Date
    let middle: Date
    let end: Date

    init(endingAt boundary: Date, calendar: Calendar) {
        self.calendar = calendar
        end = boundary
        middle = calendar.date(byAdding: .day, value: -7, to: boundary)!
        start = calendar.date(byAdding: .day, value: -7, to: middle)!
    }

    func periods(_ aggregate: (Date, Date) -> [String: Any]) -> [String: Any] {
        let formatter = ISO8601DateFormatter()
        func period(_ lower: Date, _ upper: Date) -> [String: Any] {
            var value = aggregate(lower, upper)
            value["startAt"] = formatter.string(from: lower)
            value["endAt"] = formatter.string(from: upper)
            return value
        }
        return ["recent": period(middle, end), "previous": period(start, middle)]
    }

    func workout(_ records: [(start: Date, seconds: TimeInterval)]) -> [String: Any] {
        periods { lower, upper in
            let matching = records.filter { $0.start >= lower && $0.start < upper }
            let days = Set(matching.map { calendar.startOfDay(for: $0.start) }).count
            let minutes = Int(matching.reduce(0.0) { $0 + $1.seconds } / 60)
            return ["daysWithData": days,
                    "count": matching.isEmpty ? NSNull() as Any : matching.count,
                    "value": matching.isEmpty ? NSNull() as Any : minutes]
        }
    }

    func weight(_ records: [(at: Date, kilograms: Double)]) -> [String: Any] {
        periods { lower, upper in
            var latest: [Date: (at: Date, kilograms: Double)] = [:]
            for record in records where record.at >= lower && record.at < upper && record.kilograms > 0 && record.kilograms.isFinite {
                let day = calendar.startOfDay(for: record.at)
                if let saved = latest[day], saved.at >= record.at { continue }
                latest[day] = record
            }
            let mean = latest.isEmpty ? nil : latest.values.reduce(0.0) { $0 + $1.kilograms } / Double(latest.count)
            return ["daysWithData": latest.count, "value": mean.map { ($0 * 10).rounded() / 10 } as Any? ?? NSNull()]
        }
    }
}

// Group overlapping asleep stages locally. A sleep day ends at 18:00 local time,
// so a late bedtime and a late-morning wake normally stay in the same window.
struct SleepObservationWindow {
    let calendar: Calendar
    let latestEnd: Date
    let latestBoundary: Date
    let averageThrough: Date
    let start: Date

    init(now: Date, calendar: Calendar) {
        self.calendar = calendar
        latestBoundary = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: now)!
        latestEnd = min(now, latestBoundary)
        averageThrough = now < latestBoundary ? calendar.date(byAdding: .day, value: -1, to: latestBoundary)! : latestBoundary
        start = calendar.date(byAdding: .day, value: -7, to: averageThrough)!
    }

    func mostRecentClosedSummary(_ records: [DateInterval], stages: [SleepStageObservation]) -> [String: Any]? {
        guard latestEnd < latestBoundary else { return nil }
        return SleepObservationWindow(now: averageThrough, calendar: calendar)
            .summarize(records, includeHistory: false, stages: stages).summary
    }

    func summarize(_ records: [DateInterval], includeHistory: Bool, stages: [SleepStageObservation] = []) -> (latestMinutes: Int?, summary: [String: Any]?, history: [String: Any]?) {
        let windows = HealthHistoryWindows(endingAt: averageThrough, calendar: calendar)
        let lowerBound = includeHistory ? windows.start : start
        var merged: [DateInterval] = []
        for record in records.filter({ $0.start < latestEnd && $0.end > lowerBound }).sorted(by: { $0.start < $1.start }) {
            if let last = merged.last, record.start <= last.end {
                merged[merged.count - 1] = DateInterval(start: last.start, end: max(last.end, record.end))
            } else {
                merged.append(record)
            }
        }
        func asleepMinutes(from lower: Date, through upper: Date) -> Int? {
            let seconds = merged.reduce(0.0) { total, record in
                total + max(0, min(record.end, upper).timeIntervalSince(max(record.start, lower)))
            }
            return seconds > 0 ? Int(seconds / 60) : nil
        }
        func dailyTotals(through end: Date) -> [Int] {
            (0..<7).compactMap { offset in
                let upper = calendar.date(byAdding: .day, value: -offset, to: end)!
                return asleepMinutes(from: calendar.date(byAdding: .day, value: -1, to: upper)!, through: upper)
            }
        }
        let completedDays = dailyTotals(through: averageThrough)
        let history = includeHistory ? windows.periods { _, upper in
            let days = upper == averageThrough ? completedDays : dailyTotals(through: upper)
            let mean = days.isEmpty ? nil : days.reduce(0, +) / days.count
            return ["daysWithData": days.count, "value": mean as Any? ?? NSNull()]
        } : nil
        guard merged.contains(where: { $0.end > start }) else { return (nil, nil, history) }
        let previousBoundary = calendar.date(byAdding: .day, value: -1, to: latestBoundary)!
        let beforePrevious = calendar.date(byAdding: .day, value: -1, to: previousBoundary)!
        let latest = merged.filter { $0.start < latestEnd && $0.end > previousBoundary }
        let latestMinutes = asleepMinutes(from: previousBoundary, through: latestEnd)
        let timestamp = ISO8601DateFormatter()
        let firstStart = latest.first.flatMap { $0.start >= previousBoundary ? timestamp.string(from: $0.start) : nil }
        let lastEnd = latest.last.flatMap { $0.end <= latestEnd ? timestamp.string(from: $0.end) : nil }
        let average = completedDays.isEmpty ? nil : completedDays.reduce(0, +) / completedDays.count
        var summary: [String: Any] = ["windowDays": 7, "daysWithData": completedDays.count,
            "averageThroughAt": timestamp.string(from: averageThrough), "latestWindowOpen": latestEnd < latestBoundary,
            "averageMinutes": average as Any? ?? NSNull(), "latestNightMinutes": latestMinutes as Any? ?? NSNull(),
            "previousNightMinutes": asleepMinutes(from: beforePrevious, through: previousBoundary) as Any? ?? NSNull(),
            "latestSleepStartAt": firstStart as Any? ?? NSNull(), "latestWakeAt": lastEnd as Any? ?? NSNull()]
        if latestMinutes != nil { summary["latestAsleepSegmentCount"] = min(latest.count, 10000) }
        if latestMinutes != nil && !stages.isEmpty {
            let longest = latest.map { max(0, min($0.end, latestEnd).timeIntervalSince(max($0.start, previousBoundary))) }.max() ?? 0
            summary["latestLongestAsleepMinutes"] = (longest / 60 * 100).rounded(.down) / 100
            let aggregate = sleepStageAggregate(stages, lower: previousBoundary, upper: latestEnd)
            if !aggregate.minutes.isEmpty {
                summary["latestStageMinutes"] = aggregate.minutes
                summary["latestStageOverlap"] = aggregate.overlap
            }
        }
        return (latestMinutes, summary, history)
    }
}

enum HealthMetric: String, CaseIterable, Identifiable {
    case steps, workout, activeEnergy, weight, restingHeartRate, wristTemperature, sleep

    var id: String { rawValue }
    var title: String {
        switch self {
        case .steps: "步数"
        case .workout: "健身记录"
        case .activeEnergy: "活动消耗"
        case .weight: "体重"
        case .restingHeartRate: "静息心率"
        case .wristTemperature: "睡眠期间手腕温度"
        case .sleep: "睡眠"
        }
    }
    var period: String {
        switch self {
        case .steps: "今天的总步数"
        case .workout: "本周运动、近期活动时长与可用强度、近 28 天时段汇总"
        case .activeEnergy: "今天主动活动消耗的千卡数"
        case .weight: "最近一次体重、近两周按日汇总的平均体重"
        case .restingHeartRate: "近 7 天最近一次估计值"
        case .wristTemperature: "近 30 天最近一次绝对温度"
        case .sleep: "最近睡眠时段、近两周有记录日期的平均时长"
        }
    }
}

struct HealthSummary {
    let selected: [HealthMetric]
    let capturedAt: Date
    var previousStepDay: DateInterval?
    var previousSteps: Int?
    var closedSleep: [String: Any]?
    var steps: Int?
    var workoutMinutes: Int?
    var workoutCount: Int?
    var weightKg: Double?
    var sleepMinutes: Int?
    var activeEnergyKcal: Int?
    var previousActiveEnergyKcal: Int?
    var restingHeartRate: Int?
    var wristTemperatureC: Double?
    var sleepSummary: [String: Any]?
    var workoutSummary: [String: Any]?
    var recentHistory: [String: [String: Any]] = [:]
    var readingDates: [HealthMetric: Date] = [:]

    private var previousSleepMinutes: Int? {
        (recentHistory["sleep"]?["previous"] as? [String: Any])?["value"] as? Int
    }

    var hasReadableValue: Bool {
        steps != nil || workoutMinutes != nil || weightKg != nil || sleepSummary != nil || sleepMinutes != nil ||
        activeEnergyKcal != nil || restingHeartRate != nil || wristTemperatureC != nil || previousSleepMinutes != nil
    }

    func displayValue(for metric: HealthMetric) -> String {
        switch metric {
        case .steps: return steps.map { "\($0) 步" } ?? "无可读取记录"
        case .workout:
            guard let workoutMinutes, let workoutCount else { return "无可读取记录" }
            return "\(workoutMinutes) 分钟 · \(workoutCount) 次"
        case .activeEnergy: return activeEnergyKcal.map { "\($0) 千卡" } ?? "无可读取记录"
        case .weight: return weightKg.map { String(format: "%.1f kg", $0) } ?? "无可读取记录"
        case .restingHeartRate: return restingHeartRate.map { "\($0) 次/分" } ?? "无可读取记录"
        case .wristTemperature: return wristTemperatureC.map { String(format: "%.1f °C（绝对值）", $0) } ?? "无可读取记录"
        case .sleep:
            let latest = sleepMinutes.map { "最近一夜 \($0) 分钟" }
            if let days = sleepSummary?["daysWithData"] as? Int, days > 0,
               let average = sleepSummary?["averageMinutes"] as? Int {
                return [latest, "\(days)/7 天有记录，平均 \(average) 分钟"].compactMap { $0 }.joined(separator: " · ")
            }
            return latest ?? previousSleepMinutes.map { "前一个 7 天窗口有记录，平均 \($0) 分钟" } ?? "无可读取记录"
        }
    }

    func historyPreview(for metric: HealthMetric) -> [String] {
        guard let history = recentHistory[metric.rawValue] else { return [] }
        let parser = ISO8601DateFormatter()
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "zh_CN")
        formatter.timeZone = .current
        formatter.dateFormat = metric == .sleep ? "M月d日 HH:mm" : "M月d日"
        return ["recent", "previous"].compactMap { key in
            guard let period = history[key] as? [String: Any],
                  let start = (period["startAt"] as? String).flatMap(parser.date(from:)),
                  let end = (period["endAt"] as? String).flatMap(parser.date(from:)),
                  let days = period["daysWithData"] as? Int else { return nil }
            // Sleep ends at 18:00; calendar-day summaries display inclusive dates.
            let upper = metric == .sleep ? end : end.addingTimeInterval(-1)
            let dates = formatter.string(from: start) + "至" + formatter.string(from: upper)
            guard let value = period["value"] as? NSNumber else { return "\(dates) · 0/7 天有记录" }
            let amount: String
            switch metric {
            case .sleep: amount = "平均 \(value.intValue) 分钟"
            case .weight: amount = String(format: "日均 %.1f 公斤", value.doubleValue)
            case .workout: amount = "累计 \(value.intValue) 分钟，\(period["count"] as? Int ?? 0) 次"
            default: return nil
            }
            return "\(dates) · \(days)/7 天有记录 · \(amount)"
        }
    }

    // Forward only the selected, already-authorized aggregate context. Raw HealthKit samples stay on device.
    private func eventContext(for metric: HealthMetric, sleepContext: [String: Any]? = nil) -> [String: Any]? {
        let source: [String: Any]?
        let fields: Set<String>
        switch metric {
        case .sleep:
            source = sleepContext ?? sleepSummary
            fields = ["windowDays", "daysWithData", "averageThroughAt", "latestWindowOpen", "averageMinutes",
                      "latestNightMinutes", "previousNightMinutes", "latestSleepStartAt", "latestWakeAt",
                      "latestAsleepSegmentCount", "latestLongestAsleepMinutes", "latestStageOverlap"]
        case .workout:
            source = workoutSummary
            fields = ["windowDays", "weekStartAt", "todayMinutes", "todayCount", "yesterdayMinutes", "latestWorkoutAt"]
        default:
            return nil
        }
        guard let source else { return nil }
        var context = source.filter { fields.contains($0.key) && !($0.value is NSNull) }
        if metric == .sleep, let stages = source["latestStageMinutes"] as? [String: Any] {
            let stageFields: Set<String> = ["core", "deep", "rem", "unspecified", "awake"]
            let safe = stages.filter { stageFields.contains($0.key) && !($0.value is NSNull) }
            if !safe.isEmpty { context["latestStageMinutes"] = safe }
        }
        if metric == .workout, let patterns = source["patterns"] as? [[String: Any]] {
            let patternFields: Set<String> = ["activity", "weekday", "hour", "count", "recentCount", "averageMinutes", "lastObservedAt"]
            context["patterns"] = patterns.prefix(40).map { pattern in
                pattern.filter { patternFields.contains($0.key) && !($0.value is NSNull) }
            }
        }
        if metric == .workout, let sessions = source["recentSessions"] as? [[String: Any]] {
            let sessionFields: Set<String> = ["activity", "startAt", "endAt", "durationMinutes", "location",
                "distanceMeters", "activeEnergyKcal", "averageHeartRateBpm", "maximumHeartRateBpm", "effortScore", "estimatedEffortScore"]
            context["recentSessions"] = sessions.prefix(7).map { session in
                session.filter { sessionFields.contains($0.key) && !($0.value is NSNull) }
            }
        }
        return context.isEmpty ? nil : context
    }

    func previousStepSummary(calendar: Calendar = .current) -> [String: Any]? {
        guard selected.contains(.steps), let day = previousStepDay, day.end <= capturedAt else { return nil }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return ["type": "steps", "unit": "count", "statistic": "sum", "availability": previousSteps == nil ? "unavailable" : "ok",
                "value": previousSteps as Any? ?? NSNull(), "window": ["start": iso.string(from: day.start), "end": iso.string(from: day.end)],
                "metric_version": iso.string(from: capturedAt), "timezone": calendar.timeZone.identifier, "summarizer_version": "along-health-v1"]
    }

    func closedEnergySummary(calendar: Calendar = .current) -> [String: Any]? {
        guard selected.contains(.activeEnergy), let value = previousActiveEnergyKcal else { return nil }
        let end = calendar.startOfDay(for: capturedAt)
        let start = calendar.date(byAdding: .day, value: -1, to: end)!
        let iso = ISO8601DateFormatter(); iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return ["type": "active_energy", "unit": "kcal", "statistic": "sum", "availability": "ok", "value": value,
                "window": ["start": iso.string(from: start), "end": iso.string(from: end)],
                "timezone": calendar.timeZone.identifier, "metric_version": iso.string(from: capturedAt),
                "summarizer_version": "along-health-v1"]
    }

    func closedSleepSummary(calendar: Calendar = .current) -> [String: Any]? {
        let window = SleepObservationWindow(now: capturedAt, calendar: calendar)
        guard selected.contains(.sleep), window.latestEnd < window.latestBoundary,
              let closedSleep, let minutes = closedSleep["latestNightMinutes"] as? Int,
              let context = eventContext(for: .sleep, sleepContext: closedSleep) else { return nil }
        let end = window.averageThrough
        let start = calendar.date(byAdding: .day, value: -1, to: end)!
        let iso = ISO8601DateFormatter(); iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return ["type": "sleep", "unit": "min", "statistic": "night_sum", "availability": "ok", "value": minutes,
                "window": ["start": iso.string(from: start), "end": iso.string(from: end)],
                "timezone": calendar.timeZone.identifier, "metric_version": iso.string(from: capturedAt),
                "summarizer_version": "along-health-v1", "context": context]
    }

    // The read revision, observation window and actual observed sleep times retain distinct meanings.
    func eventSummaries(calendar: Calendar = .current) -> [[String: Any]] {
        let iso = ISO8601DateFormatter(); iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let day = calendar.dateInterval(of: .day, for: capturedAt)!
        var weekCalendar = Calendar(identifier: .iso8601); weekCalendar.timeZone = calendar.timeZone
        let week = weekCalendar.dateInterval(of: .weekOfYear, for: capturedAt)!
        let sleep = SleepObservationWindow(now: capturedAt, calendar: calendar)
        return selected.map { metric in
            let type: String, unit: String, statistic: String, value: Double?
            var start = day.start, end = day.end
            switch metric {
            case .steps: type = "steps"; unit = "count"; statistic = "sum"; value = steps.map(Double.init)
            case .workout:
                type = "workout"; unit = "min"; statistic = "sum"; value = workoutMinutes.map(Double.init)
                start = week.start; end = week.end
            case .activeEnergy: type = "active_energy"; unit = "kcal"; statistic = "sum"; value = activeEnergyKcal.map(Double.init)
            case .weight: type = "weight"; unit = "kg"; statistic = "latest"; value = weightKg
            case .restingHeartRate: type = "resting_heart_rate"; unit = "bpm"; statistic = "latest"; value = restingHeartRate.map(Double.init)
            case .wristTemperature: type = "wrist_temperature"; unit = "degC"; statistic = "latest"; value = wristTemperatureC
            case .sleep:
                type = "sleep"; unit = "min"; statistic = "night_sum"
                // An open sleep window is explicit in its end timestamp; absence remains unknown, never zero.
                end = sleep.latestBoundary
                if sleepMinutes == nil { end = calendar.date(byAdding: .day, value: -1, to: sleep.latestBoundary)! }
                start = calendar.date(byAdding: .day, value: -1, to: end)!
                value = sleepMinutes.map(Double.init) ?? (sleepSummary?["previousNightMinutes"] as? NSNumber)?.doubleValue
            }
            if statistic == "latest", let observed = readingDates[metric] { start = observed; end = observed }
            let available = value?.isFinite == true
            var event: [String: Any] = ["type": type, "unit": unit, "statistic": statistic,
                    "value": available ? value! as Any : NSNull(), "availability": available ? "ok" : "unavailable",
                    "window": ["start": iso.string(from: start), "end": iso.string(from: end)],
                    "timezone": calendar.timeZone.identifier, "metric_version": iso.string(from: capturedAt), "summarizer_version": "along-health-v1"]
            if let context = eventContext(for: metric) { event["context"] = context }
            return event
        }
    }

    func browserSnapshot(contextReviewAllowed: Bool, comparisonHistoryAllowed: Bool = false) -> [String: Any] {
        let selectedNames = Set(selected.map(\.rawValue))
        let history = recentHistory.filter { selectedNames.contains($0.key) && ($0.key == "workout" || comparisonHistoryAllowed) }
        return ["steps": steps as Any? ?? NSNull(),
         "workoutMinutes": workoutMinutes as Any? ?? NSNull(),
         "workoutCount": workoutCount as Any? ?? NSNull(),
         "weightKg": weightKg as Any? ?? NSNull(),
         "sleepMinutes": sleepMinutes as Any? ?? NSNull(),
         "activeEnergyKcal": activeEnergyKcal as Any? ?? NSNull(),
         "restingHeartRate": restingHeartRate as Any? ?? NSNull(),
         "wristTemperatureC": wristTemperatureC as Any? ?? NSNull(),
         "selectedTypes": selected.map(\.rawValue),
         "contextReviewAllowed": contextReviewAllowed,
         "comparisonHistoryAllowed": contextReviewAllowed && comparisonHistoryAllowed,
         "capturedAt": ISO8601DateFormatter().string(from: capturedAt),
         "sleepSummary": (contextReviewAllowed ? sleepSummary : nil) as Any? ?? NSNull(),
         "workoutSummary": (contextReviewAllowed ? workoutSummary : nil) as Any? ?? NSNull(),
         "recentHistory": contextReviewAllowed ? history as Any : NSNull()]
    }
}
