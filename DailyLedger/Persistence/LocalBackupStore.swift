import Foundation

struct LocalBackupInfo: Identifiable, Hashable, Sendable {
    let url: URL
    let date: Date
    let size: Int
    var id: URL { url }
    var isPreRestore: Bool { url.lastPathComponent.contains("pre-restore") }
}

/// نسخ احتياطية JSON على الجهاز نفسه تعمل دون اتصال.
/// - `latest.json`: أحدث نسخة دائماً، وهي ما يُرفع إلى Google Drive.
/// - `backup-yyyy-MM-dd_HH.json`: سجل تاريخي (نسخة واحدة لكل ساعة)، يُحتفظ بآخر 72.
final class LocalBackupStore: @unchecked Sendable {
    let directory: URL
    private let historyLimit: Int
    private let fm = FileManager.default
    private let writeOptions: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]

    init(directory: URL = URL.applicationSupportDirectory.appending(path: "Backups", directoryHint: .isDirectory),
         historyLimit: Int = 72) {
        self.directory = directory
        self.historyLimit = historyLimit
        try? fm.createDirectory(at: directory, withIntermediateDirectories: true,
                                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    }

    var latestURL: URL { directory.appending(path: "latest.json") }

    /// كتابة ذرّية: إما أن يُكتب الملف كاملاً أو يبقى السابق كما هو.
    func write(_ data: Data, date: Date = .now) throws {
        try data.write(to: latestURL, options: writeOptions)
        let name = "backup-\(Self.stamp(date, format: "yyyy-MM-dd_HH")).json"
        try data.write(to: directory.appending(path: name), options: writeOptions)
        prune()
    }

    /// نسخة مؤرشفة لا تمس `latest.json` (تُستخدم قبل الاستعادة كشبكة أمان).
    func archive(_ data: Data, tag: String, date: Date = .now) throws {
        let name = "backup-\(Self.stamp(date, format: "yyyy-MM-dd_HH-mm-ss"))-\(tag).json"
        try data.write(to: directory.appending(path: name), options: writeOptions)
        prune()
    }

    func latestData() -> Data? {
        try? Data(contentsOf: latestURL)
    }

    func read(_ info: LocalBackupInfo) throws -> Data {
        try Data(contentsOf: info.url)
    }

    func history() -> [LocalBackupInfo] {
        let keys: [URLResourceKey] = [.contentModificationDateKey, .fileSizeKey]
        let urls = (try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys)) ?? []
        return urls
            .filter { $0.lastPathComponent.hasPrefix("backup-") && $0.pathExtension == "json" }
            .compactMap { url in
                let values = try? url.resourceValues(forKeys: Set(keys))
                return LocalBackupInfo(url: url,
                                       date: values?.contentModificationDate ?? .distantPast,
                                       size: values?.fileSize ?? 0)
            }
            .sorted { $0.date > $1.date }
    }

    private func prune() {
        let all = history()
        guard all.count > historyLimit else { return }
        for item in all.dropFirst(historyLimit) {
            try? fm.removeItem(at: item.url)
        }
    }

    private static func stamp(_ date: Date, format: String) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = format
        return f.string(from: date)
    }
}
