import SwiftUI
import SwiftData

struct ClientListView: View {
    @Environment(LedgerStore.self) private var store
    @Query(sort: \Client.name) private var clients: [Client]
    @AppStorage(AppSettings.currencyKey) private var currency = AppSettings.defaultCurrency

    @State private var search = ""
    @State private var sort: SortMode = .recent
    @State private var showingAdd = false
    @State private var pendingDelete: Client?

    enum SortMode: String, CaseIterable, Identifiable {
        case recent, name, amount
        var id: String { rawValue }
        var title: String {
            switch self {
            case .recent: return "آخر نشاط"
            case .name: return "الاسم"
            case .amount: return "مبلغ هذا الشهر"
            }
        }
    }

    private var monthInterval: DateInterval { ReportService.currentInterval(.monthly) }

    private var visibleClients: [Client] {
        let filtered = search.trimmed.isEmpty ? clients : clients.filter {
            $0.name.localizedStandardContains(search) || $0.phone.contains(NumberParsing.normalize(search))
        }
        switch sort {
        case .name: return filtered
        case .recent: return filtered.sorted { $0.updatedAt > $1.updatedAt }
        case .amount:
            let interval = monthInterval
            let totals = Dictionary(uniqueKeysWithValues: filtered.map { c in
                (c.id, ReportService.summary(for: c.entries.map(EntryValue.init), in: interval).totalAmount)
            })
            return filtered.sorted { (totals[$0.id] ?? 0) > (totals[$1.id] ?? 0) }
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                if clients.isEmpty {
                    ContentUnavailableView {
                        Label("لا يوجد عملاء بعد", systemImage: "person.2")
                    } description: {
                        Text("أضف أول عميل لتبدأ تسجيل اليوميات والحسابات.")
                    } actions: {
                        Button("إضافة عميل") { showingAdd = true }.buttonStyle(.borderedProminent)
                    }
                } else {
                    List {
                        ForEach(visibleClients) { client in
                            NavigationLink(value: client) {
                                ClientRow(client: client, currency: currency, month: monthInterval)
                            }
                            .swipeActions {
                                Button(role: .destructive) { pendingDelete = client } label: {
                                    Label("حذف", systemImage: "trash")
                                }
                            }
                        }
                    }
                    .overlay {
                        if visibleClients.isEmpty { ContentUnavailableView.search(text: search) }
                    }
                }
            }
            .navigationTitle("العملاء")
            .navigationDestination(for: Client.self) { ClientDetailView(client: $0) }
            .searchable(text: $search, prompt: "ابحث بالاسم أو رقم الهاتف")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { SyncStatusBadge() }
                ToolbarItemGroup(placement: .primaryAction) {
                    Menu {
                        Picker("الترتيب", selection: $sort) {
                            ForEach(SortMode.allCases) { Text($0.title).tag($0) }
                        }
                    } label: { Label("ترتيب", systemImage: "arrow.up.arrow.down") }
                    Button { showingAdd = true } label: { Label("عميل جديد", systemImage: "plus") }
                }
            }
            .sheet(isPresented: $showingAdd) { ClientFormView(client: nil) }
            .confirmationDialog("حذف العميل وكل قيوده؟",
                                isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
                                titleVisibility: .visible,
                                presenting: pendingDelete) { client in
                Button("حذف \(client.name)", role: .destructive) { store.deleteClient(client) }
            } message: { client in
                Text("سيُحذف \(client.entries.count) قيداً. يمكنك الاسترجاع لاحقاً من النسخ الاحتياطية.")
            }
        }
    }
}

private struct ClientRow: View {
    let client: Client
    let currency: String
    let month: DateInterval

    var body: some View {
        let values = client.entries.map(EntryValue.init)
        let monthSummary = ReportService.summary(for: values, in: month)
        let lastDate = client.entries.map(\.date).max()

        HStack(spacing: 12) {
            Text(String(client.name.prefix(1)))
                .font(.headline)
                .frame(width: 40, height: 40)
                .background(Circle().fill(Color.accentColor.opacity(0.15)))
            VStack(alignment: .leading, spacing: 4) {
                Text(client.name).font(.headline)
                if let lastDate {
                    Text("آخر قيد: \(lastDate.formatted(.relative(presentation: .named)))")
                        .font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("لا توجد قيود").font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 4) {
                Text(monthSummary.totalAmount.money(currency)).font(.subheadline.monospacedDigit().bold())
                Text("هذا الشهر").font(.caption2).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
    }
}

struct ClientFormView: View {
    let client: Client?
    @Environment(LedgerStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var phone = ""
    @State private var notes = ""

    var body: some View {
        NavigationStack {
            Form {
                Section("بيانات العميل") {
                    TextField("الاسم", text: $name)
                        .textContentType(.name)
                    TextField("رقم الهاتف (اختياري)", text: $phone)
                        .keyboardType(.phonePad)
                        .textContentType(.telephoneNumber)
                }
                Section("ملاحظات") {
                    TextField("ملاحظات عامة عن العميل", text: $notes, axis: .vertical)
                        .lineLimit(3...6)
                }
            }
            .navigationTitle(client == nil ? "عميل جديد" : "تعديل العميل")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("إلغاء") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("حفظ") {
                        if let client {
                            store.updateClient(client, name: name, phone: phone, notes: notes)
                        } else {
                            store.addClient(name: name, phone: phone, notes: notes)
                        }
                        dismiss()
                    }
                    .disabled(name.trimmed.isEmpty)
                }
            }
            .onAppear {
                guard let client else { return }
                name = client.name
                phone = client.phone
                notes = client.notes
            }
        }
    }
}
