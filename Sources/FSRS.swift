import Foundation

/// FSRS-5, 90% target retention. At that target the scheduled interval equals stability.
struct FSRS {
    static let w = [
        0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046,
        1.54575, 0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315,
        2.9898, 0.51655, 0.6621,
    ]
    static let fields = [
        "state", "due_at", "stability", "difficulty", "elapsed_days", "scheduled_days",
        "reps", "lapses", "learning_step", "last_review_at",
    ]
    private static func initialDifficulty(_ grade: Int) -> Double {
        w[4] - exp(w[5] * Double(grade - 1)) + 1
    }
    static func outcomes(_ card: Row, now: Int64) -> [Row] {
        let state = card.int("state")
        let s = max(0.1, card.double("stability"))
        let d = min(10, max(1, card.double("difficulty")))
        let elapsed = state == 0 ? 0 : max(0, (Double(now) - card.double("last_review_at")) / 86400)
        let recall = pow(1 + (19.0 / 81) * elapsed / s, -0.5)
        let growth = exp(w[8]) * (11 - d) * pow(s, -w[9]) * expm1(w[10] * (1 - recall))
        var previousDays = 0
        return (1...4).map { grade in
            let short = s * exp(w[17] * (Double(grade - 3) + w[18]))
            let difficulty: Double
            let stability: Double
            if state == 0 {
                stability = w[grade - 1]
                difficulty = initialDifficulty(grade)
            } else {
                let delta = -w[6] * Double(grade - 3) * (10 - d) / 9
                difficulty = w[7] * initialDifficulty(4) + (1 - w[7]) * (d + delta)
                if elapsed < 1 {
                    stability = short
                } else if grade == 1 {
                    let lapseCeiling = s / exp(w[17] * w[18])
                    stability = min(
                        lapseCeiling, w[11] * pow(d, -w[12]) * (pow(s + 1, w[13]) - 1) * exp(w[14] * (1 - recall)))
                } else {
                    let modifier = grade == 2 ? w[15] : grade == 4 ? w[16] : 1
                    stability = s * (1 + growth * modifier)
                }
            }
            var days = 0
            var seconds = 0
            var next = 2
            if state == 2 && grade == 1 {
                next = 3
                seconds = 120
            } else if state != 2 && grade < 3 {
                next = state == 3 ? 3 : 1
                seconds = grade == 1 ? 60 : 360
            } else {
                var interval = stability
                if state == 1 || state == 3 { interval = s * (grade == 4 ? 1.35 : 1) }
                let minimum = grade == 4 && state == 0 ? 4 : grade == 4 && state != 2 ? 2 : 1
                days = max(minimum, Int(min(interval, 3_650_000).rounded()))
                if state == 2 { days = max(days, previousDays + 1) }
                previousDays = days
                seconds = days * 86400
            }
            return [
                "state": next, "due_at": now + Int64(seconds), "stability": max(0.01, stability),
                "difficulty": min(10, max(1, difficulty)), "elapsed_days": elapsed, "scheduled_days": days,
                "reps": card.int("reps") + 1, "lapses": card.int("lapses") + (state == 2 && grade == 1 ? 1 : 0),
                "learning_step": 0, "last_review_at": now,
            ]
        }
    }
    static func previewIntervals(_ card: Row, now: Int64) -> [String: String] {
        intervalLabels(outcomes(card, now: now), now: now)
    }

    static func intervalLabels(_ states: [Row], now: Int64) -> [String: String] {
        var labels = states.map { row -> String in
            let days = row.int("scheduled_days")
            if days == 0 { return "\(max(1,(row.int("due_at")-Int(now))/60))m" }
            if days >= 365 { return String(format: "%.1fy", Double(days) / 365) }
            if days >= 31 { return String(format: "%.1fmo", Double(days) / 30) }
            return "\(days)d"
        }
        // Rounded month/year labels can hide distinct day intervals.
        let duplicates = Set(labels.filter { label in labels.filter { $0 == label }.count > 1 })
        for i in labels.indices where duplicates.contains(labels[i]) && states[i].int("scheduled_days") > 0 {
            labels[i] = "\(states[i].int("scheduled_days"))d"
        }
        return Dictionary(uniqueKeysWithValues: labels.enumerated().map { (String($0.offset + 1), $0.element) })
    }
}
