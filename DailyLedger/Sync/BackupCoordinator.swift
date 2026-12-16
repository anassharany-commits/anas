import Foundation
import SwiftUI
import UIKit
import BackgroundTasks

/// العقل المدبّر للنسخ الاحتياطي:
///
/// 1. كل تعديل يُحفظ فوراً في SwiftData (المصدر الأساسي).
/// 2. بعد مهلة قصيرة (تجميع التعديلات المتتالية) تُكتب لقطة JSON محلية ذرّياً.
/// 3. تُعلَّم اللقطة "بانتظار الرفع" (علامة محفوظة على القرص تنجو من إغلاق التطبيق).
/// 4. تُرفع إلى Google Drive فوراً إن توفّر الاتصال والحساب، وإلا تنتظر:
///    عودة الشبكة، فتح التطبيق، الانتقال للخلفية، أو مهمة BGTask دورية.
/// 5. عند الفشل: إعادة محاولة بتأخير أُسّي (10ث، 20ث، 40ث … حتى 10 دقائق).
@MainActor
@Observable
final class BackupCoordinator {

    enum Status: Equatable {
        case idle, savingLocally, uploading, upToDate, waitingForNetwork, notSignedIn
        case failed(String)

        var title: String {
            switch self {
            case .idle: return "جاهز"
            case .savingLocally: return "جارٍ الحفظ محلياً…"
            case .uploading: return "جارٍ الرفع إلى Google Drive…"
            case .upToDate: return "النسخة السحابية محدّثة"
            case .waitingForNetwork: return "محفوظ محلياً — بانتظار الاتصال"
            case .notSignedIn: return "محفوظ محلياً — لم يُربط حساب Google"
            case .failed(let msg): return msg
            }
        }

        var systemImage: String {
            switch self {
            case .idle: return "checkmark.circle"
            case .savingLocally, .uploading: return "arrow.triangle.2.circlepath"
            case .upToDate: return "checkmark.icloud.fill"
            case .waitingForNetwork: return "icloud.slash"
            case .notSignedIn: return "person.crop.circle.badge.exclamationmark"
            case .failed: return "exclamationmark.icloud.fill"
            }
        }

        var tint: Color {
            switch self {
            case .upToDate: return .green
            case .savingLocally, .uploading, .idle: return .blue
            case .waitingForNetwork, .notSignedIn: return .orange
            case .failed: return .red
            }
        }
    }

    /// مشتق من مُعرّف التطبيق حتى يطابق ما في Info.plist أياً كان الـ Bundle ID.
    static let backgroundTaskID = (Bundle.main.bundleIdentifier ?? "com.example.dailyledger") + ".backup-sync"
    static let latestCloudName = "ledger-latest.json"
    private static let cloudArchiveLimit = 60

    // حالة مرئية للواجهة
    private(set) var status: Status = .idle
    private(set) var lastLocalBackup: Date?
    private(set) var lastCloudBackup: Date?
    private(set) var hasPendingUpload: Bool
    var lastErrorMessage: String?

    // التبعيات
    @ObservationIgnored private let localStore: LocalBackupStore
    @ObservationIgnored private let drive: GoogleDriveClient
    @ObservationIgnored private let auth: GoogleAuthService
    @ObservationIgnored private let network: NetworkMonitor
    @ObservationIgnored private let makeSnapshot: @MainActor () throws -> BackupSnapshot
    @ObservationIgnored private let applySnapshot: @MainActor (BackupSnapshot) throws -> Void
    @ObservationIgnored private let defaults = UserDefaults.standard

    // حالة داخلية
    @ObservationIgnored private var debounceTask: Task<Void, Never>?
    @ObservationIgnored private var retryTask: Task<Void, Never>?
    @ObservationIgnored private var isUploading = false
    @ObservationIgnored private var needsAnotherPass = false
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var retryAttempt = 0
    @ObservationIgnored private var isRestoring = false

    private enum Keys {
        static let pending = "backup.pending"
        static let lastLocal = "backup.lastLocal"
        static let lastCloud = "backup.lastCloud"
        static let localHash = "backup.localHash"
        static let uploadedHash = "backup.uploadedHash"
        static let lastPruneDay = "backup.lastPruneDay"
        static let offeredInitialRestore = "backup.offeredInitialRestore"
        static let localIsEmpty = "backup.localIsEmpty"
        static let driveIDCache = "drive.fileIDs"
    }

    init(localStore: LocalBackupStore,
         drive: GoogleDriveClient,
         auth: GoogleAuthService,
         network: NetworkMonitor,
         makeSnapshot: @escaping @MainActor () throws -> BackupSnapshot,
         applySnapshot: @escaping @MainActor (BackupSnapshot) throws -> Void) {
        self.localStore = localStore
        self.drive = drive
        self.auth = auth
        self.network = network
        self.makeSnapshot = makeSnapshot
        self.applySnapshot = applySnapshot
        self.hasPendingUpload = defaults.bool(forKey: Keys.pending)
        self.lastLocalBackup = defaults.object(forKey: Keys.lastLocal) as? Date
        self.lastCloudBackup = defaults.object(forKey: Keys.lastCloud) as? Date

        network.onBecameOnline = { [weak self] in
            Task { await self?.flushPending() }
        }
    }

    // MARK: - نقاط الدخول

    /// يُستدعى بعد كل حفظ ناجح في المخزن.
    func dataDidChange() {
        guard !isRestoring else { return }
        generation += 1
        setPending(true)
        debounceTask?.cancel()
        debounceTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(1200))
            guard !Task.isCancelled else { return }
            await self?.backupNow()
        }
    }

    /// عند الإقلاع: يتحقق إن كانت هناك تعديلات لم تُنسخ (مثلاً أُغلق التطبيق قبل اكتمال النسخ).
    func reconcileOnLaunch() async {
        if let snapshot = try? makeSnapshot(), let hash = try? BackupCodec.contentHash(snapshot) {
            if hash != defaults.string(forKey: Keys.localHash) {
                await backupNow()
                return
            }
            if hash != defaults.string(forKey: Keys.uploadedHash) {
                setPending(true)
            }
        }
        await flushPending()
    }

    /// لقطة محلية فورية ثم محاولة رفع.
    func backupNow() async {
        debounceTask?.cancel()
        debounceTask = nil
        status = .savingLocally
        do {
            let snapshot = try makeSnapshot()
            let hash = try BackupCodec.contentHash(snapshot)
            // الترميز والكتابة خارج الخيط الرئيسي حتى لا تتأثر سلاسة الواجهة.
            try await Task.detached(priority: .utility) { [localStore] in
                try localStore.write(try BackupCodec.encode(snapshot))
            }.value
            defaults.set(hash, forKey: Keys.localHash)
            defaults.set(snapshot.clients.isEmpty, forKey: Keys.localIsEmpty)
            lastLocalBackup = .now
            defaults.set(lastLocalBackup, forKey: Keys.lastLocal)
            if hash != defaults.string(forKey: Keys.uploadedHash) { setPending(true) }
        } catch {
            status = .failed("تعذّر إنشاء النسخة المحلية")
            lastErrorMessage = error.localizedDescription
            return
        }
        await flushPending()
    }

    /// يرفع أحدث نسخة محلية إن وُجد ما ينتظر الرفع.
    func flushPending() async {
        guard hasPendingUpload else {
            if case .failed = status {} else { status = auth.isSignedIn ? .upToDate : .notSignedIn }
            return
        }
        guard auth.isSignedIn else { status = .notSignedIn; return }
        guard network.isOnline else { status = .waitingForNetwork; return }
        guard !isUploading else { needsAnotherPass = true; return }
        // حماية حرجة: تثبيت جديد (أو حساب جديد) بقاعدة فارغة يجب ألا يكتب فوق نسخة سحابية موجودة.
        // لا نرفع بيانات فارغة إلا إذا سبق لهذا التثبيت أن رفع بيانات (أي أن المستخدم حذفها عمداً).
        if defaults.bool(forKey: Keys.localIsEmpty) && defaults.string(forKey: Keys.uploadedHash) == nil {
            setPending(false)
            status = .upToDate
            return
        }
        guard let data = localStore.latestData() else { await backupNow(); return }

        isUploading = true
        status = .uploading
        retryTask?.cancel()
        let startedGeneration = generation
        let hash = defaults.string(forKey: Keys.localHash)

        do {
            try await drive.upload(data, named: Self.latestCloudName)
            try await drive.upload(data, named: Self.dailyArchiveName(for: .now))
            retryAttempt = 0
            lastErrorMessage = nil
            lastCloudBackup = .now
            defaults.set(lastCloudBackup, forKey: Keys.lastCloud)
            defaults.set(hash, forKey: Keys.uploadedHash)
            // إن حدث تعديل أثناء الرفع تبقى العلامة مرفوعة وتُعالج الدورة التالية.
            if generation == startedGeneration { setPending(false) }
            status = hasPendingUpload ? .uploading : .upToDate
            await pruneCloudArchivesIfNeeded()
        } catch {
            handleUploadError(error)
        }

        isUploading = false
        if needsAnotherPass {
            needsAnotherPass = false
            await flushPending()
        }
    }

    /// بعد ربط حساب (قد يكون مختلفاً عن السابق): ننسى ما رُفع سابقاً ونرفع البيانات الحالية.
    func accountDidChange() async {
        defaults.removeObject(forKey: Keys.uploadedHash)
        defaults.removeObject(forKey: Keys.driveIDCache)
        defaults.removeObject(forKey: Keys.offeredInitialRestore)
        retryAttempt = 0
        setPending(true)
        await backupNow()
    }

    // MARK: - الاستعادة

    func cloudBackups() async throws -> [DriveFile] {
        try await drive.listBackups()
    }

    func localHistory() -> [LocalBackupInfo] {
        localStore.history()
    }

    /// يقترح الاستعادة مرة واحدة فقط عند أول تشغيل على جهاز جديد بقاعدة فارغة.
    func initialRestoreCandidate() async -> DriveFile? {
        guard auth.isSignedIn, network.isOnline, !defaults.bool(forKey: Keys.offeredInitialRestore) else { return nil }
        guard let files = try? await drive.listBackups() else { return nil }
        defaults.set(true, forKey: Keys.offeredInitialRestore)
        return files.first { $0.name == Self.latestCloudName }
    }

    func restore(fromCloud file: DriveFile) async -> Bool {
        do {
            let data = try await drive.download(fileID: file.id)
            return restore(try BackupCodec.decode(data))
        } catch {
            lastErrorMessage = "فشلت الاستعادة: \(error.localizedDescription)"
            return false
        }
    }

    func restore(fromLocal info: LocalBackupInfo) -> Bool {
        do {
            return restore(try BackupCodec.decode(try localStore.read(info)))
        } catch {
            lastErrorMessage = "فشلت الاستعادة: \(error.localizedDescription)"
            return false
        }
    }

    private func restore(_ snapshot: BackupSnapshot) -> Bool {
        // شبكة أمان: أرشفة البيانات الحالية قبل استبدالها.
        if let current = try? makeSnapshot(), current.entryCount > 0 || !current.clients.isEmpty,
           let data = try? BackupCodec.encode(current) {
            try? localStore.archive(data, tag: "pre-restore")
        }
        isRestoring = true
        defer { isRestoring = false }
        do {
            try applySnapshot(snapshot)
        } catch {
            lastErrorMessage = "فشلت الاستعادة ولم يتغير شيء: \(error.localizedDescription)"
            return false
        }
        generation += 1
        Task { await backupNow() }
        return true
    }

    // MARK: - دورة حياة التطبيق والخلفية

    func handleScenePhase(_ phase: ScenePhase) {
        switch phase {
        case .active:
            Task { await flushPending() }
        case .background:
            let token = BackgroundTaskToken()
            token.begin()
            Task {
                if debounceTask != nil { await backupNow() } else { await flushPending() }
                scheduleBackgroundSync()
                token.end()
            }
        default:
            break
        }
    }

    /// يجب استدعاؤها قبل انتهاء الإقلاع (من init الخاص بالتطبيق).
    func registerBackgroundTask() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.backgroundTaskID, using: .main) { [weak self] task in
            MainActor.assumeIsolated {
                guard let self else { task.setTaskCompleted(success: false); return }
                let work = Task {
                    await self.flushPending()
                    self.scheduleBackgroundSync()
                    task.setTaskCompleted(success: !self.hasPendingUpload)
                }
                task.expirationHandler = { work.cancel() }
            }
        }
    }

    func scheduleBackgroundSync() {
        guard hasPendingUpload else { return }
        let request = BGAppRefreshTaskRequest(identifier: Self.backgroundTaskID)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    // MARK: - داخلي

    private func setPending(_ value: Bool) {
        hasPendingUpload = value
        defaults.set(value, forKey: Keys.pending)
    }

    private func handleUploadError(_ error: Error) {
        if let urlError = error as? URLError,
           [.notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .timedOut].contains(urlError.code) {
            status = .waitingForNetwork
        } else if error is GoogleAuthService.AuthError {
            status = .notSignedIn
            return
        } else {
            status = .failed("فشل الرفع — البيانات آمنة محلياً")
            lastErrorMessage = error.localizedDescription
        }
        if let drive = error as? DriveError, drive.status == 401 || drive.status == 403 { return }

        retryAttempt += 1
        guard retryAttempt <= 6 else { return }   // بعدها ننتظر حدثاً جديداً (شبكة/فتح التطبيق)
        let delay = min(pow(2.0, Double(retryAttempt)) * 5, 600)
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            await self?.flushPending()
        }
    }

    private func pruneCloudArchivesIfNeeded() async {
        let today = Self.dayString(.now)
        guard defaults.string(forKey: Keys.lastPruneDay) != today else { return }
        guard let files = try? await drive.listBackups() else { return }
        let archives = files
            .filter { $0.name != Self.latestCloudName }
            .sorted { $0.name > $1.name }
        for old in archives.dropFirst(Self.cloudArchiveLimit) {
            try? await drive.delete(fileID: old.id)
        }
        defaults.set(today, forKey: Keys.lastPruneDay)
    }

    static func dailyArchiveName(for date: Date) -> String {
        "ledger-\(dayString(date)).json"
    }

    private static func dayString(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }
}

/// يمنح التطبيق ~30 ثانية لإكمال النسخ عند الانتقال إلى الخلفية.
@MainActor
private final class BackgroundTaskToken {
    private var id: UIBackgroundTaskIdentifier = .invalid

    func begin() {
        id = UIApplication.shared.beginBackgroundTask(withName: "ledger-backup") { [weak self] in
            MainActor.assumeIsolated { self?.end() }
        }
    }

    func end() {
        guard id != .invalid else { return }
        UIApplication.shared.endBackgroundTask(id)
        id = .invalid
    }
}
