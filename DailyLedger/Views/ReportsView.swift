import SwiftUI
import SwiftData
import Charts
import UniformTypeIdentifiers

struct ReportsView: View {
    /// عند تمرير عميل يصبح التقرير خاصاً به ويُخفى منتقي العملاء.
    let fixedClient: Client?

    @Query(sort: \Client.name) private var clients: [Client]
    @Query(sort: \Entry.date) private var entries: [Entry]
    @AppStorage(AppSettings.currencyKey) private var currency = AppSettings.defaultCurrency

    @State private var period: ReportPeriod = .weekly
    @State private var metric: Metric = .amount
    @State private var selectedClientID: UUID?

    enum Metric: String, CaseIterable, Identifiable {
        case amount, quantity
        var id: String { rawValue }
        var title: String { self == .amount ? "المبلغ" : "الكمية" }
    }

    private var scopeID: UUID? { fixedClient?.id ?? selectedClientID }
    private var scopeName: String {
        if let fixedClient { return fixedClient.name }
        return clients.first { $0.id == selectedClientID }?.name ?? "كل العملاء"
    }

    var body: some View {
        let values = entries
            .filter { scopeID == nil || $0.client?.id == scopeID }
            .map(EntryValue.init)
        let summaries = ReportService.summaries(for: values, period: period, count: 12)
        let current = summaries.last
        let previous = summaries.dropLast().last

        List {
            Section {
                if fixedClient == nil {
                    Picker("العميل", selection: $selectedClientID) {
                        Text("كل العملاء").tag(UUID?.none)
                        ForEach(clients) { Text($0.name).tag(Optional($0.id)) }
                    }
                }
                Picker("الفترة", selection: $period) {
                    ForEach(ReportPeriod.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
            }

            if let current {
                Section("الفترة الحالية: \(ReportService.label(for: current, period: period))") {
                    KPIGrid(current: current, previous: previous, currency: currency, period: period)
                        .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0))
                        .listRowBackground(Color.clear)
                }
            }

            Section("الاتجاه — آخر ١٢ \(period == .weekly ? "أسبوعاً" : "شهراً")") {
                Picker("المقياس", selection: $metric) {
                    ForEach(Metric.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)

                Chart(summaries) { s in
                    BarMark(
                        x: .value("الفترة", s.start, unit: period.component),
                        y: .value(metric.title, metric == .amount ? s.totalAmount.doubleValue : s.totalQuantity))
                    .foregroundStyle(s.id == current?.id ? Color.accentColor : Color.accentColor.opacity(0.4))
                    .cornerRadius(4)
                }
                .chartXAxis {
                    AxisMarks(values: .stride(by: period.component, count: period == .weekly ? 2 : 1)) { _ in
                        AxisGridLine()
                        AxisValueLabel(format: period == .weekly ? .dateTime.day().month(.narrow) : .dateTime.month(.abbreviated))
                    }
                }
                .frame(height: 220)
                .padding(.vertical, 8)
            }

            if scopeID == nil, let current {
                let ranking = ReportService.ranking(values, in: current.interval)
                if !ranking.isEmpty {
                    Section("ترتيب العملاء في الفترة الحالية") {
                        ForEach(Array(ranking.prefix(10).enumerated()), id: \.element.id) { index, item in
                            HStack {
                                Text("\(index + 1)").font(.caption.bold()).frame(width: 22)
                                Text(item.name)
                                Spacer()
                                VStack(alignment: .trailing) {
                                    Text(item.amount.money(currency)).bold().monospacedDigit()
                                    Text("كمية \(item.quantity.quantityText) · \(item.entryCount) قيد")
                                        .font(.caption2).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
            }

            Section("التفاصيل حسب الفترة") {
                ForEach(summaries.reversed()) { s in
                    PeriodRow(summary: s, period: period, currency: currency)
                }
            }
        }
        .navigationTitle(fixedClient.map { "تقرير \($0.name)" } ?? "التقارير")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                let title = "تقرير \(period.title) — \(scopeName)"
                ShareLink(item: CSVDocument(text: ReportService.csv(summaries, period: period, title: title),
                                            fileName: "report-\(period.rawValue).csv"),
                          preview: SharePreview(title)) {
                    Label("تصدير", systemImage: "square.and.arrow.up")
                }
            }
        }
    }
}

private struct KPIGrid: View {
    let current: PeriodSummary
    let previous: PeriodSummary?
    let currency: String
    let period: ReportPeriod

    var body: some View {
        let amountChange = previous.flatMap { ReportService.percentChange(current: current.totalAmount, previous: $0.totalAmount) }
        let qtyChange = previous.flatMap { ReportService.percentChange(current: current.totalQuantity, previous: $0.totalQuantity) }

        Grid(horizontalSpacing: 10, verticalSpacing: 10) {
            GridRow {
                KPI(title: "إجمالي المبلغ", value: current.totalAmount.money(currency), change: amountChange)
                KPI(title: "إجمالي الكمية", value: current.totalQuantity.quantityText, change: qtyChange)
            }
            GridRow {
                KPI(title: "عدد القيود", value: "\(current.entryCount)", change: nil)
                KPI(title: "متوسط يوم النشاط", value: current.averageAmountPerActiveDay.money(currency), change: nil)
            }
        }
    }
}

private struct KPI: View {
    let title: String
    let value: String
    let change: Double?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            Text(value).font(.title3.bold().monospacedDigit()).minimumScaleFactor(0.6).lineLimit(1)
            if let change {
                Text(Optional(change).percentText + " عن السابقة")
                    .font(.caption2.bold())
                    .foregroundStyle(change >= 0 ? .green : .red)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemGroupedBackground)))
    }
}

private struct PeriodRow: View {
    let summary: PeriodSummary
    let period: ReportPeriod
    let currency: String

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text(ReportService.label(for: summary, period: period)).font(.subheadline)
                Text("\(summary.entryCount) قيد · \(summary.activeDays) يوم نشاط · كمية \(summary.totalQuantity.quantityText)")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Text(summary.totalAmount.money(currency))
                .font(.subheadline.bold().monospacedDigit())
                .foregroundStyle(summary.entryCount == 0 ? .secondary : .primary)
        }
    }
}

/// ملف CSV قابل للمشاركة (Excel، Numbers، البريد، Files…).
struct CSVDocument: Transferable {
    let text: String
    let fileName: String

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .commaSeparatedText) { doc in
            let url = FileManager.default.temporaryDirectory.appending(path: doc.fileName)
            try Data(doc.text.utf8).write(to: url, options: .atomic)
            return SentTransferredFile(url)
        }
    }
}
