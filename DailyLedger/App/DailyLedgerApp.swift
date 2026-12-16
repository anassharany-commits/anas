import SwiftUI
import SwiftData
import GoogleSignIn

@main
struct DailyLedgerApp: App {
    private let env = AppEnvironment.shared
    @Environment(\.scenePhase) private var scenePhase

    init() {
        // BGTaskScheduler يشترط التسجيل قبل انتهاء الإقلاع.
        AppEnvironment.shared.backup.registerBackgroundTask()
    }

    var body: some Scene {
        WindowGroup {
            RootView(persistenceNote: env.persistenceNote)
                .environment(env.store)
                .environment(env.backup)
                .environment(env.auth)
                .environment(env.network)
                .environment(env.lock)
                .modelContainer(env.container)
                .onOpenURL { GIDSignIn.sharedInstance.handle($0) }
                .task { await env.start() }
        }
        .onChange(of: scenePhase) { _, phase in
            env.backup.handleScenePhase(phase)
            if phase == .background { env.lock.lockIfNeeded() }
        }
    }
}
