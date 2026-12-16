import Foundation
import SwiftData

/// عميل واحد وما يملكه من قيود يومية.
@Model
final class Client {
    @Attribute(.unique) var id: UUID
    var name: String
    var phone: String
    var notes: String
    var createdAt: Date
    var updatedAt: Date

    /// حذف العميل يحذف قيوده تلقائياً.
    @Relationship(deleteRule: .cascade, inverse: \Entry.client)
    var entries: [Entry] = []

    init(id: UUID = UUID(),
         name: String,
         phone: String = "",
         notes: String = "",
         createdAt: Date = .now,
         updatedAt: Date = .now) {
        self.id = id
        self.name = name
        self.phone = phone
        self.notes = notes
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

/// قيد يومي: تاريخ، كمية، مبلغ مستلم، ملاحظة.
@Model
final class Entry {
    @Attribute(.unique) var id: UUID
    var date: Date
    var quantity: Double
    /// Decimal لتفادي أخطاء التقريب في المبالغ المالية.
    var amountReceived: Decimal
    var note: String
    var createdAt: Date
    var updatedAt: Date
    var client: Client?

    init(id: UUID = UUID(),
         date: Date,
         quantity: Double,
         amountReceived: Decimal,
         note: String = "",
         createdAt: Date = .now,
         updatedAt: Date = .now) {
        self.id = id
        self.date = date
        self.quantity = quantity
        self.amountReceived = amountReceived
        self.note = note
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

extension EntryValue {
    init(_ entry: Entry) {
        self.init(date: entry.date,
                  quantity: entry.quantity,
                  amount: entry.amountReceived,
                  clientID: entry.client?.id,
                  clientName: entry.client?.name ?? "")
    }
}
