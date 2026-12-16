import Foundation

/// قيمة خفيفة مستقلة عن SwiftData، تجعل محرك التقارير قابلاً للاختبار وسريعاً.
struct EntryValue: Sendable, Equatable {
    let date: Date
    let quantity: Double
    let amount: Decimal
    let clientID: UUID?
    let clientName: String
}

enum ReportPeriod: String, CaseIterable, Identifiable {
    case weekly, monthly
    var id: String { rawValue }

    var title: String {
        switch self {
        case .weekly: return "أسبوعي"
        case .monthly: return "شهري"
        }
    }

    var component: Calendar.Component {
        switch self {
        case .weekly: return .weekOfYear
        case .monthly: return .month
        }
    }
}

struct PeriodSummary: Identifiable, Equatable {
    let start: Date
    let end: Date            // غير شامل
    var totalQuantity: Double = 0
    var totalAmount: Decimal = 0
    var entryCount: Int = 0
    var activeDays: Int = 0

    var id: Date { start }
    var interval: DateInterval { DateInterval(start: start, end: end) }

    var averageAmountPerActiveDay: Decimal {
        activeDays == 0 ? 0 : totalAmount / Decimal(activeDays)
    }
}

struct ClientTotal: Identifiable, Equatable {
    let clientID: UUID?
    let name: String
    var amount: Decimal
    var quantity: Double
    var entryCount: Int
    var id: String { clientID?.uuidString ?? "none" }
}

enum ReportService {

    /// ملخص لفترة محددة.
    static func summary(for entries: [EntryValue], in interval: DateInterval,
                        calendar: Calendar = .current) -> PeriodSummary {
        var s = PeriodSummary(start: interval.start, end: interval.end)
        var days = Set<Date>()
        for e in entries where e.date >= interval.start && e.date < interval.end {
            s.totalQuantity += e.quantity
            s.totalAmount += e.amount
            s.entryCount += 1
            days.insert(calendar.startOfDay(for: e.date))
        }
        s.activeDays = days.count
        return s
    }

    /// آخر `count` فترات (بما فيها الحالية) بترتيب زمني تصاعدي، تشمل الفترات الفارغة.
    static func summaries(for entries: [EntryValue], period: ReportPeriod, count: Int,
                          endingAt reference: Date = .now, calendar: Calendar = .current) -> [PeriodSummary] {
        var intervals: [DateInterval] = []
        var cursor = reference
        for _ in 0..<max(count, 0) {
            guard let interval = calendar.dateInterval(of: period.component, for: cursor) else { break }
            intervals.append(interval)
            cursor = interval.start.addingTimeInterval(-1)
        }
        // تجميع في تمريرة واحدة بدل فلترة كل فترة على حدة.
        var buckets = intervals.reversed().map { PeriodSummary(start: $0.start, end: $0.end) }
        var days = Array(repeating: Set<Date>(), count: buckets.count)
        for e in entries {
            guard let i = buckets.firstIndex(where: { e.date >= $0.start && e.date < $0.end }) else { continue }
            buckets[i].totalQuantity += e.quantity
            buckets[i].totalAmount += e.amount
            buckets[i].entryCount += 1
            days[i].insert(calendar.startOfDay(for: e.date))
        }
        for i in buckets.indices { buckets[i].activeDays = days[i].count }
        return buckets
    }

    static func currentInterval(_ period: ReportPeriod, reference: Date = .now,
                                calendar: Calendar = .current) -> DateInterval {
        calendar.dateInterval(of: period.component, for: reference)
            ?? DateInterval(start: calendar.startOfDay(for: reference), duration: 86_400)
    }

    /// ترتيب العملاء حسب المبلغ المستلم خلال الفترة.
    static func ranking(_ entries: [EntryValue], in interval: DateInterval) -> [ClientTotal] {
        var map: [UUID?: ClientTotal] = [:]
        for e in entries where e.date >= interval.start && e.date < interval.end {
            var t = map[e.clientID] ?? ClientTotal(clientID: e.clientID, name: e.clientName,
                                                   amount: 0, quantity: 0, entryCount: 0)
            t.amount += e.amount
            t.quantity += e.quantity
            t.entryCount += 1
            map[e.clientID] = t
        }
        return map.values.sorted { $0.amount > $1.amount }
    }

    /// نسبة التغير بين فترتين؛ nil إذا كانت السابقة صفراً.
    static func percentChange(current: Decimal, previous: Decimal) -> Double? {
        guard previous != 0 else { return nil }
        return NSDecimalNumber(decimal: (current - previous) / previous).doubleValue
    }

    static func percentChange(current: Double, previous: Double) -> Double? {
        guard previous != 0 else { return nil }
        return (current - previous) / previous
    }

    static func label(for summary: PeriodSummary, period: ReportPeriod) -> String {
        switch period {
        case .monthly:
            return summary.start.formatted(.dateTime.month(.wide).year())
        case .weekly:
            let last = summary.end.addingTimeInterval(-1)
            return "\(summary.start.formatted(.dateTime.day().month(.abbreviated))) – \(last.formatted(.dateTime.day().month(.abbreviated)))"
        }
    }

    /// تصدير CSV (مع BOM ليفتحه Excel بالعربية بشكل صحيح).
    static func csv(_ summaries: [PeriodSummary], period: ReportPeriod, title: String) -> String {
        var lines = ["\u{FEFF}\(title)", "الفترة,من,إلى,عدد القيود,أيام النشاط,إجمالي الكمية,إجمالي المبلغ,متوسط المبلغ اليومي"]
        let day = Date.FormatStyle.dateTime.year().month(.twoDigits).day(.twoDigits)
        for s in summaries.reversed() {
            let fields = [
                label(for: s, period: period),
                s.start.formatted(day),
                s.end.addingTimeInterval(-1).formatted(day),
                "\(s.entryCount)",
                "\(s.activeDays)",
                EntryRecord.encodeAmount(Decimal(s.totalQuantity)),
                EntryRecord.encodeAmount(s.totalAmount),
                EntryRecord.encodeAmount(s.averageAmountPerActiveDay),
            ]
            lines.append(fields.map { "\"\($0.replacingOccurrences(of: "\"", with: "\"\""))\"" }.joined(separator: ","))
        }
        return lines.joined(separator: "\n")
    }
}
