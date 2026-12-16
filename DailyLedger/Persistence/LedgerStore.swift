import Foundation
import SwiftData
import UIKit

/// نقطة الكتابة الوحيدة على البيانات. كل تعديل يُحفظ فوراً على القرص
/// ثم يُبلَّغ منسق النسخ الاحتياطي عبر `onCommit`.
@MainActor
@Observable
final class LedgerStore {
    @ObservationIgnored private let context: ModelContext
    @ObservationIgnored var onCommit: (@MainActor () -> Void)?
    var lastError: String?

    init(context: ModelContext) {
        self.context = context
    }

    var isEmpty: Bool {
        ((try? context.fetchCount(FetchDescriptor<Client>())) ?? 0) == 0
    }

    // MARK: - العملاء

    @discardableResult
    func addClient(name: String, phone: String, notes: String) -> Client? {
        let client = Client(name: name.trimmed, phone: phone.trimmed, notes: notes.trimmed)
        context.insert(client)
        return commit() ? client : nil
    }

    func updateClient(_ client: Client, name: String, phone: String, notes: String) {
        client.name = name.trimmed
        client.phone = phone.trimmed
        client.notes = notes.trimmed
        client.updatedAt = .now
        commit()
    }

    func deleteClient(_ client: Client) {
        context.delete(client)
        commit()
    }

    // MARK: - القيود

    func addEntry(to client: Client, date: Date, quantity: Double, amount: Decimal, note: String) {
        let entry = Entry(date: date, quantity: quantity, amountReceived: amount, note: note.trimmed)
        context.insert(entry)
        entry.client = client
        client.updatedAt = .now
        commit()
    }

    func updateEntry(_ entry: Entry, date: Date, quantity: Double, amount: Decimal, note: String) {
        entry.date = date
        entry.quantity = quantity
        entry.amountReceived = amount
        entry.note = note.trimmed
        entry.updatedAt = .now
        entry.client?.updatedAt = .now
        commit()
    }

    func deleteEntry(_ entry: Entry) {
        entry.client?.updatedAt = .now
        context.delete(entry)
        commit()
    }

    // MARK: - النسخ الاحتياطي

    func makeSnapshot() throws -> BackupSnapshot {
        let clients = try context.fetch(FetchDescriptor<Client>(sortBy: [SortDescriptor(\.name)]))
        let records = clients.map { c in
            ClientRecord(
                id: c.id, name: c.name, phone: c.phone, notes: c.notes,
                createdAt: c.createdAt, updatedAt: c.updatedAt,
                entries: c.entries
                    .sorted { $0.date < $1.date }
                    .map { e in
                        EntryRecord(id: e.id, date: e.date, quantity: e.quantity,
                                    amountReceived: EntryRecord.encodeAmount(e.amountReceived),
                                    note: e.note, createdAt: e.createdAt, updatedAt: e.updatedAt)
                    })
        }
        return BackupSnapshot(
            schemaVersion: BackupSnapshot.currentSchemaVersion,
            createdAt: .now,
            deviceID: UIDevice.current.identifierForVendor?.uuidString ?? "unknown",
            appVersion: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?",
            clients: records)
    }

    /// يستبدل كل البيانات بمحتوى النسخة. يتم في عملية حفظ واحدة؛ عند الفشل يُتراجع عن كل شيء.
    func restore(from snapshot: BackupSnapshot) throws {
        do {
            for client in try context.fetch(FetchDescriptor<Client>()) { context.delete(client) }
            for orphan in try context.fetch(FetchDescriptor<Entry>()) { context.delete(orphan) }

            for record in snapshot.clients {
                let client = Client(id: record.id, name: record.name, phone: record.phone,
                                    notes: record.notes, createdAt: record.createdAt, updatedAt: record.updatedAt)
                context.insert(client)
                for e in record.entries {
                    let entry = Entry(id: e.id, date: e.date, quantity: e.quantity, amountReceived: e.amount,
                                      note: e.note, createdAt: e.createdAt, updatedAt: e.updatedAt)
                    context.insert(entry)
                    entry.client = client
                }
            }
            try context.save()
            onCommit?()
        } catch {
            context.rollback()
            throw error
        }
    }

    // MARK: - داخلي

    @discardableResult
    private func commit() -> Bool {
        do {
            try context.save()
            onCommit?()
            return true
        } catch {
            context.rollback()
            lastError = "تعذّر حفظ التعديل: \(error.localizedDescription)"
            return false
        }
    }
}

extension String {
    var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
