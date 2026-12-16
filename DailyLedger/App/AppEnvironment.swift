import Foundation
import SwiftData

/// يجمع كل الخدمات ويربطها ببعضها مرة واحدة عند الإقلاع.
@MainActor
final class AppEnvironment {
    static let shared = AppEnvironment()

    let container: ModelContainer
    let store: LedgerStore
    let auth: GoogleAuthService
    let network: NetworkMonitor
    let backup: BackupCoordinator
    let lock: AppLock
    let persistenceNote: String?

    private init() {
        let persistence = PersistenceController.makeContainer()
        let store = LedgerStore(context: persistence.container.mainContext)
        let auth = GoogleAuthService()
        let network = NetworkMonitor()
        let drive = GoogleDriveClient(tokenProvider: { try await auth.accessToken() })
        let backup = BackupCoordinator(
            localStore: LocalBackupStore(),
            drive: drive,
            auth: auth,
            network: network,
            makeSnapshot: { try store.makeSnapshot() },
            applySnapshot: { try store.restore(from: $0) })

        store.onCommit = { [weak backup] in backup?.dataDidChange() }

        self.container = persistence.container
        self.persistenceNote = persistence.recoveryNote
        self.store = store
        self.auth = auth
        self.network = network
        self.backup = backup
        self.lock = AppLock()
    }

    func start() async {
        await auth.restorePreviousSignIn()
        await backup.reconcileOnLaunch()
    }
}
