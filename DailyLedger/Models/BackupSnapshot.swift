import Foundation
import CryptoKit

/// صورة كاملة ومستقلة عن SwiftData لكل البيانات، تُحفظ JSON محلياً وعلى Google Drive.
struct BackupSnapshot: Codable, Equatable, Sendable {
    static let currentSchemaVersion = 1

    var schemaVersion: Int
    var createdAt: Date
    var deviceID: String
    var appVersion: String
    var clients: [ClientRecord]

    var entryCount: Int { clients.reduce(0) { $0 + $1.entries.count } }
}

struct ClientRecord: Codable, Equatable, Sendable {
    var id: UUID
    var name: String
    var phone: String
    var notes: String
    var createdAt: Date
    var updatedAt: Date
    var entries: [EntryRecord]
}

struct EntryRecord: Codable, Equatable, Sendable {
    var id: UUID
    var date: Date
    var quantity: Double
    /// المبلغ يُخزَّن نصاً ("1250.75") حتى لا يفقد الدقة عبر JSON.
    var amountReceived: String
    var note: String
    var createdAt: Date
    var updatedAt: Date

    var amount: Decimal {
        Decimal(string: amountReceived, locale: Locale(identifier: "en_US_POSIX")) ?? 0
    }

    static func encodeAmount(_ value: Decimal) -> String {
        NSDecimalNumber(decimal: value).description(withLocale: Locale(identifier: "en_US_POSIX"))
    }
}

enum BackupError: LocalizedError {
    case unsupportedVersion(Int)
    case corrupted

    var errorDescription: String? {
        switch self {
        case .unsupportedVersion(let v):
            return "هذه النسخة (إصدار \(v)) أُنشئت بإصدار أحدث من التطبيق. حدّث التطبيق ثم أعد المحاولة."
        case .corrupted:
            return "ملف النسخة الاحتياطية تالف أو غير مقروء."
        }
    }
}

enum BackupCodec {
    static func encode(_ snapshot: BackupSnapshot) throws -> Data {
        try encoder.encode(snapshot)
    }

    static func decode(_ data: Data) throws -> BackupSnapshot {
        let snapshot: BackupSnapshot
        do { snapshot = try decoder.decode(BackupSnapshot.self, from: data) }
        catch { throw BackupError.corrupted }
        guard snapshot.schemaVersion <= BackupSnapshot.currentSchemaVersion else {
            throw BackupError.unsupportedVersion(snapshot.schemaVersion)
        }
        return snapshot
    }

    /// بصمة لمحتوى البيانات فقط (دون وقت الإنشاء) لاكتشاف التغيّر الحقيقي وتجنّب الرفع المكرر.
    static func contentHash(_ snapshot: BackupSnapshot) throws -> String {
        let sorted = snapshot.clients
            .sorted { $0.id.uuidString < $1.id.uuidString }
            .map { c -> ClientRecord in
                var c = c
                c.entries.sort { $0.id.uuidString < $1.id.uuidString }
                return c
            }
        let data = try encoder.encode(sorted)
        return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static var encoder: JSONEncoder {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        e.outputFormatting = [.sortedKeys]
        return e
    }

    private static var decoder: JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .iso8601
        return d
    }
}
