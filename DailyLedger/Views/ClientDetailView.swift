import SwiftUI
import SwiftData

struct ClientDetailView: View {
    let client: Client

    @Environment(LedgerStore.self) private var store
    @AppStorage(AppSettings.currencyKey) private var currency = AppSettings.defaultCurrency
    @Query private var entries: [Entry]

    @State private var filter: EntryFilter = .month
    @State private var showingNewEntry = false
    @State private var editingEntry: Entry?
    @State private var showingEditClient = false
    @State private var showingReport = false
    @State private var pendingDelete: Entry?

    enum EntryFilter: String, CaseIterable, Identifiable {
        case week, month, all
        var id: String { rawValue }
        var title: String {
            switch self {
            case .week: return "هذا الأسبوع"
            case .month: return "هذا الشهر"
            case .all: return "الكل"
            }
        }
    }

    init(client: Client) {
        self.client = client
        let id = client.id
        _entries = Query(filter: #Predicate<Entry> { $0.client?.id == id },
                         sort: [SortDescriptor(\Entry.date, order: .reverse),
                                SortDescriptor(\Entry.createdAt, order: .reverse)])
    }

    private var visibleEntries: [Entry] {
        switch filter {
        case .all: return entries
        case .week:
            let i = ReportService.currentInterval(.weekly)
            return entries.filter { $0.date >= i.start && $0.date < i.end }
        case .month:
            let i = ReportService.currentInterval(.monthly)
            return entries.filter { $0.date >= i.start && $0.date < i.end }
        }
    }

    private var daySections: [(day: Date, items: [Entry])] {
        let cal = Calendar.current
        return Dictionary(grouping: visibleEntries) { cal.startOfDay(for: $0.date) }
            .sorted { $0.key > $1.key }
            .map { (day: $0.key, items: $0.value) }
    }

    var body: some View {
        List {
            Section {
                ClientSummaryHeader(values: entries.map(EntryValue.init), currency: currency)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
            }

            Section {
                Picker("عرض", selection: $filter) {
                    ForEach(EntryFilter.allCases) { Text($0.title).tag($0) }
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            }

            if daySections.isEmpty {
                ContentUnavailableView {
                    Label("لا توجد قيود", systemImage: "list.bullet.rectangle")
                } description: {
                    Text("سجّل أول قيد يومي لهذا العميل.")
                } actions: {
                    Button("قيد جديد") { showingNewEntry = true }
                }
            }

            ForEach(daySections, id: \.day) { section in
                Section {
                    ForEach(section.items) { entry in
                        Button { editingEntry = entry } label: {
                            EntryRow(entry: entry, currency: currency)
                        }
                        .tint(.primary)
                        .swipeActions {
                            Button(role: .destructive) { pendingDelete = entry } label: {
                                Label("حذف", systemImage: "trash")
                            }
                        }
                    }
                } header: {
                    let total = section.items.reduce(Decimal(0)) { $0 + $1.amountReceived }
                    HStack {
                        Text(section.day.formatted(.dateTime.weekday(.wide).day().month(.wide)))
                        Spacer()
                        Text(total.money(currency)).monospacedDigit()
                    }
                }
            }
        }
        .navigationTitle(client.name)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button { showingReport = true } label: { Label("تقرير العميل", systemImage: "chart.bar") }
                    Button { showingEditClient = true } label: { Label("تعديل البيانات", systemImage: "pencil") }
                    if let url = URL(string: "tel:\(client.phone.filter { $0.isNumber || $0 == "+" })"), !client.phone.isEmpty {
                        Link(destination: url) { Label("اتصال", systemImage: "phone") }
                    }
                } label: { Image(systemName: "ellipsis.circle") }
            }
            ToolbarItem(placement: .bottomBar) {
                Button { showingNewEntry = true } label: {
                    Label("قيد جديد", systemImage: "plus.circle.fill").font(.headline)
                }
            }
        }
        .navigationDestination(isPresented: $showingReport) { ReportsView(fixedClient: client) }
        .sheet(isPresented: $showingNewEntry) { EntryFormView(client: client, entry: nil) }
        .sheet(item: $editingEntry) { EntryFormView(client: client, entry: $0) }
        .sheet(isPresented: $showingEditClient) { ClientFormView(client: client) }
        .confirmationDialog("حذف هذا القيد؟",
                            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
                            titleVisibility: .visible,
                            presenting: pendingDelete) { entry in
            Button("حذف", role: .destructive) { store.deleteEntry(entry) }
        }
    }
}

private struct ClientSummaryHeader: View {
    let values: [EntryValue]
    let currency: String

    var body: some View {
        let week = ReportService.summary(for: values, in: ReportService.currentInterval(.weekly))
        let month = ReportService.summary(for: values, in: ReportService.currentInterval(.monthly))
        let all = ReportService.summary(for: values, in: DateInterval(start: .distantPast, end: .distantFuture))

        HStack(spacing: 10) {
            SummaryCard(title: "الأسبوع", amount: week.totalAmount.money(currency), quantity: week.totalQuantity)
            SummaryCard(title: "الشهر", amount: month.totalAmount.money(currency), quantity: month.totalQuantity)
            SummaryCard(title: "الإجمالي", amount: all.totalAmount.money(currency), quantity: all.totalQuantity)
        }
    }
}

struct SummaryCard: View {
    let title: String
    let amount: String
    let quantity: Double

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            Text(amount).font(.subheadline.bold().monospacedDigit())
                .minimumScaleFactor(0.6).lineLimit(1)
            Text("الكمية: \(quantity.quantityText)").font(.caption2).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(.secondarySystemGroupedBackground)))
    }
}

private struct EntryRow: View {
    let entry: Entry
    let currency: String

    var body: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 4) {
                Label(entry.quantity.quantityText, systemImage: "shippingbox")
                    .font(.subheadline)
                if !entry.note.isEmpty {
                    Text(entry.note).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
            }
            Spacer()
            Text(entry.amountReceived.money(currency))
                .font(.subheadline.bold().monospacedDigit())
                .foregroundStyle(entry.amountReceived > 0 ? Color.green : Color.secondary)
        }
        .contentShape(Rectangle())
    }
}
