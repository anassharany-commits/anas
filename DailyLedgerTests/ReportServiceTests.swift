import XCTest
@testable import DailyLedger

final class ReportServiceTests: XCTestCase {
    private var calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        c.firstWeekday = 7 // السبت
        return c
    }()

    private func date(_ y: Int, _ m: Int, _ d: Int, _ h: Int = 12) -> Date {
        calendar.date(from: DateComponents(year: y, month: m, day: d, hour: h))!
    }

    private func value(_ date: Date, qty: Double, amount: Decimal, client: UUID? = nil, name: String = "") -> EntryValue {
        EntryValue(date: date, quantity: qty, amount: amount, clientID: client, clientName: name)
    }

    func testMonthlySummariesIncludeEmptyPeriodsInChronologicalOrder() {
        let entries = [
            value(date(2026, 12, 3), qty: 2, amount: 100),
            value(date(2026, 12, 3, 18), qty: 1, amount: 50.5),
            value(date(2026, 12, 10), qty: 4, amount: 200),
            value(date(2026, 10, 1), qty: 1, amount: 10),
        ]
        let result = ReportService.summaries(for: entries, period: .monthly, count: 3,
                                             endingAt: date(2026, 12, 17), calendar: calendar)

        XCTAssertEqual(result.count, 3)
        XCTAssertEqual(result.map { calendar.component(.month, from: $0.start) }, [10, 11, 12])
        XCTAssertEqual(result[0].totalAmount, 10)
        XCTAssertEqual(result[1].entryCount, 0)
        XCTAssertEqual(result[2].totalAmount, Decimal(string: "350.5"))
        XCTAssertEqual(result[2].totalQuantity, 7)
        XCTAssertEqual(result[2].entryCount, 3)
        XCTAssertEqual(result[2].activeDays, 2)
    }

    func testWeeklyBoundaryIsExclusiveAtEnd() {
        let week = calendar.dateInterval(of: .weekOfYear, for: date(2026, 12, 17))!
        let entries = [
            value(week.start, qty: 1, amount: 1),
            value(week.end, qty: 1, amount: 1000), // بداية الأسبوع التالي
        ]
        let s = ReportService.summary(for: entries, in: week, calendar: calendar)
        XCTAssertEqual(s.totalAmount, 1)
    }

    func testRankingSortsByAmount() {
        let a = UUID(), b = UUID()
        let interval = DateInterval(start: date(2026, 12, 1, 0), end: date(2027, 1, 1, 0))
        let entries = [
            value(date(2026, 12, 2), qty: 1, amount: 30, client: a, name: "أحمد"),
            value(date(2026, 12, 5), qty: 1, amount: 80, client: b, name: "سارة"),
            value(date(2026, 12, 6), qty: 1, amount: 40, client: a, name: "أحمد"),
        ]
        let ranking = ReportService.ranking(entries, in: interval)
        XCTAssertEqual(ranking.map(\.name), ["سارة", "أحمد"])
        XCTAssertEqual(ranking[1].amount, 70)
    }

    func testPercentChange() {
        XCTAssertEqual(ReportService.percentChange(current: Decimal(150), previous: Decimal(100)) ?? 0, 0.5, accuracy: 0.0001)
        XCTAssertNil(ReportService.percentChange(current: Decimal(10), previous: Decimal(0)))
    }

    func testArabicDigitParsing() {
        XCTAssertEqual(NumberParsing.decimal("١٢٣٫٥"), Decimal(string: "123.5"))
        XCTAssertEqual(NumberParsing.decimal("۱۲"), 12)
        XCTAssertEqual(NumberParsing.decimal("12,75"), Decimal(string: "12.75"))
        XCTAssertEqual(NumberParsing.decimal("١٬٢٠٠"), 1200)
        XCTAssertEqual(NumberParsing.decimal(""), 0)
        XCTAssertNil(NumberParsing.decimal("abc"))
        XCTAssertNil(NumberParsing.decimal("-5"))
    }
}
