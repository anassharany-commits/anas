import Foundation
import SwiftData

enum PersistenceController {
    struct Result {
        let container: ModelContainer
        /// رسالة تُعرض للمستخدم إن اضطررنا لعزل قاعدة بيانات تالفة.
        let recoveryNote: String?
    }

    static var storeDirectory: URL {
        URL.applicationSupportDirectory.appending(path: "Store", directoryHint: .isDirectory)
    }

    static func makeContainer(inMemory: Bool = false) -> Result {
        let schema = Schema([Client.self, Entry.self])

        if inMemory {
            let config = ModelConfiguration(schema: schema, isStoredInMemoryOnly: true)
            // swiftlint:disable:next force_try
            return Result(container: try! ModelContainer(for: schema, configurations: [config]), recoveryNote: nil)
        }

        let fm = FileManager.default
        try? fm.createDirectory(at: storeDirectory,
                                withIntermediateDirectories: true,
                                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        let storeURL = storeDirectory.appending(path: "Ledger.store")
        let config = ModelConfiguration(schema: schema, url: storeURL)

        do {
            return Result(container: try ModelContainer(for: schema, configurations: [config]), recoveryNote: nil)
        } catch {
            // لا نُسقط التطبيق: نعزل الملفات التالفة جانباً ونبدأ بقاعدة جديدة،
            // ثم يستعيد المستخدم من النسخ الاحتياطية المحلية أو السحابية.
            let quarantine = URL.applicationSupportDirectory
                .appending(path: "Store-corrupt-\(Int(Date().timeIntervalSince1970))", directoryHint: .isDirectory)
            try? fm.moveItem(at: storeDirectory, to: quarantine)
            try? fm.createDirectory(at: storeDirectory, withIntermediateDirectories: true)
            do {
                let container = try ModelContainer(for: schema, configurations: [config])
                return Result(container: container,
                              recoveryNote: "تعذّر فتح قاعدة البيانات فتم عزلها بأمان. استعد بياناتك من الإعدادات ← الاستعادة.")
            } catch {
                fatalError("تعذّر إنشاء قاعدة البيانات: \(error)")
            }
        }
    }
}
