import SwiftUI

struct EntryFormView: View {
    let client: Client
    let entry: Entry?

    @Environment(LedgerStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @AppStorage(AppSettings.currencyKey) private var currency = AppSettings.defaultCurrency

    @State private var date = Date.now
    @State private var quantityText = ""
    @State private var amountText = ""
    @State private var note = ""
    @State private var addAnother = false
    @FocusState private var focused: Field?

    enum Field { case quantity, amount, note }

    private var quantity: Double? { NumberParsing.double(quantityText) }
    private var amount: Decimal? { NumberParsing.decimal(amountText) }

    private var validationMessage: String? {
        guard let quantity else { return "الكمية غير صالحة" }
        guard let amount else { return "المبلغ غير صالح" }
        if quantity == 0 && amount == 0 && note.trimmed.isEmpty { return "أدخل كمية أو مبلغاً أو ملاحظة" }
        return nil
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    DatePicker("التاريخ", selection: $date, in: ...Date.now.addingTimeInterval(86_400 * 365),
                               displayedComponents: [.date])
                }
                Section("التفاصيل") {
                    LabeledContent("الكمية") {
                        TextField("0", text: $quantityText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .focused($focused, equals: .quantity)
                    }
                    LabeledContent("المبلغ المستلم (\(currency))") {
                        TextField("0", text: $amountText)
                            .keyboardType(.decimalPad)
                            .multilineTextAlignment(.trailing)
                            .focused($focused, equals: .amount)
                    }
                }
                Section("ملاحظات") {
                    TextField("اختياري", text: $note, axis: .vertical)
                        .lineLimit(2...5)
                        .focused($focused, equals: .note)
                }
                if entry == nil {
                    Section {
                        Toggle("إضافة قيد آخر بعد الحفظ", isOn: $addAnother)
                    }
                }
                if let message = validationMessage, !(quantityText.isEmpty && amountText.isEmpty && note.isEmpty) {
                    Text(message).font(.footnote).foregroundStyle(.red)
                }
            }
            .navigationTitle(entry == nil ? "قيد جديد — \(client.name)" : "تعديل القيد")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("إلغاء") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("حفظ", action: save).disabled(validationMessage != nil)
                }
                ToolbarItemGroup(placement: .keyboard) {
                    Spacer()
                    Button("تم") { focused = nil }
                }
            }
            .onAppear(perform: load)
        }
    }

    private func load() {
        if let entry {
            date = entry.date
            quantityText = entry.quantity == 0 ? "" : EntryRecord.encodeAmount(Decimal(entry.quantity))
            amountText = entry.amountReceived == 0 ? "" : EntryRecord.encodeAmount(entry.amountReceived)
            note = entry.note
        } else {
            focused = .quantity
        }
    }

    private func save() {
        guard validationMessage == nil, let quantity, let amount else { return }
        if let entry {
            store.updateEntry(entry, date: date, quantity: quantity, amount: amount, note: note)
            dismiss()
        } else {
            store.addEntry(to: client, date: date, quantity: quantity, amount: amount, note: note)
            if addAnother {
                quantityText = ""; amountText = ""; note = ""
                focused = .quantity
            } else {
                dismiss()
            }
        }
    }
}
