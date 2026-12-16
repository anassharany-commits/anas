import XCTest
import SwiftData
@testable import DailyLedger

final class BackupTests: XCTestCase {

    private func sampleSnapshot() -> BackupSnapshot {
        let t = Date(timeIntervalSince1970: 1_765_000_000)
        return BackupSnapshot(
            schemaVersion: 1, createdAt: t, deviceID: "test", appVersion: "1.0",
            clients: [
                ClientRecord(id: UUID(), name: "مؤسسة النور", phone: "0500000000", notes: "",
                             createdAt: t, updatedAt: t,
                             entries: [
                                EntryRecord(id: UUID(), date: t, quantity: 2.5,
                                            amountReceived: "1999.99", note: "دفعة أولى",
                                            createdAt: t, updatedAt: t)
                             ])
            ])
    }

    func testCodecRoundTripKeepsDecimalPrecision() throws {
        let original = sampleSnapshot()
        let decoded = try BackupCodec.decode(try BackupCodec.encode(original))
        XCTAssertEqual(decoded, original)
        XCTAssertEqual(decoded.clients[0].entries[0].amount, Decimal(string: "1999.99"))
    }

    func testContentHashIgnoresCreatedAt() throws {
        var a = sampleSnapshot()
        var b = a
        b.createdAt = .now
        XCTAssertEqual(try BackupCodec.contentHash(a), try BackupCodec.contentHash(b))
        a.clients[0].entries[0].amountReceived = "2000"
        XCTAssertNotEqual(try BackupCodec.contentHash(a), try BackupCodec.contentHash(b))
    }

    func testRejectsNewerSchema() throws {
        var s = sampleSnapshot()
        s.schemaVersion = 99
        let data = try JSONEncoder.iso.encode(s)
        XCTAssertThrowsError(try BackupCodec.decode(data))
    }

    @MainActor
    func testStoreSnapshotAndRestoreRoundTrip() throws {
        let container = PersistenceController.makeContainer(inMemory: true).container
        let store = LedgerStore(context: container.mainContext)
        var commits = 0
        store.onCommit = { commits += 1 }

        let client = try XCTUnwrap(store.addClient(name: "  عميل  ", phone: "", notes: ""))
        store.addEntry(to: client, date: .now, quantity: 3, amount: Decimal(string: "10.25")!, note: "")
        XCTAssertEqual(commits, 2)
        XCTAssertEqual(client.name, "عميل")

        let snapshot = try store.makeSnapshot()
        store.deleteClient(client)
        XCTAssertTrue(store.isEmpty)

        try store.restore(from: snapshot)
        let restored = try store.makeSnapshot()
        XCTAssertEqual(try BackupCodec.contentHash(restored), try BackupCodec.contentHash(snapshot))
    }

    func testLocalBackupStoreWritesLatestAndHistory() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let store = LocalBackupStore(directory: dir, historyLimit: 2)
        let data = try BackupCodec.encode(sampleSnapshot())

        try store.write(data, date: Date(timeIntervalSince1970: 0))
        try store.write(data, date: Date(timeIntervalSince1970: 3600))
        try store.write(data, date: Date(timeIntervalSince1970: 7200))

        XCTAssertEqual(store.latestData(), data)
        XCTAssertEqual(store.history().count, 2, "يجب حذف الأقدم عند تجاوز الحد")
    }
}

private extension JSONEncoder {
    static var iso: JSONEncoder {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        return e
    }
}
