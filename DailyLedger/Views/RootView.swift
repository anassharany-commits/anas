import SwiftUI

struct RootView: View {
    let persistenceNote: String?

    @Environment(LedgerStore.self) private var store
    @Environment(BackupCoordinator.self) private var backup
    @Environment(GoogleAuthService.self) private var auth
    @Environment(AppLock.self) private var lock

    @State private var restoreOffer: DriveFile?
    @State private var showPersistenceNote = false

    var body: some View {
        TabView {
            ClientListView()
                .tabItem { Label("العملاء", systemImage: "person.2.fill") }
            NavigationStack { ReportsView(fixedClient: nil) }
                .tabItem { Label("التقارير", systemImage: "chart.bar.xaxis") }
            SettingsView()
                .tabItem { Label("الإعدادات", systemImage: "gearshape.fill") }
        }
        .overlay {
            if lock.isLocked { AppLockView() }
        }
        .onAppear { showPersistenceNote = persistenceNote != nil }
        .alert("تنبيه", isPresented: $showPersistenceNote) {
            Button("حسناً", role: .cancel) {}
        } message: { Text(persistenceNote ?? "") }
        .alert("تعذّر الحفظ", isPresented: Binding(get: { store.lastError != nil },
                                                    set: { if !$0 { store.lastError = nil } })) {
            Button("حسناً", role: .cancel) {}
        } message: { Text(store.lastError ?? "") }
        .alert("النسخ الاحتياطي", isPresented: Binding(get: { backup.lastErrorMessage != nil && !lock.isLocked },
                                                        set: { if !$0 { backup.lastErrorMessage = nil } })) {
            Button("حسناً", role: .cancel) {}
        } message: { Text(backup.lastErrorMessage ?? "") }
        // جهاز جديد + قاعدة فارغة + نسخة سحابية موجودة ← اقتراح الاستعادة.
        .task(id: auth.isSignedIn) {
            guard auth.isSignedIn, store.isEmpty else { return }
            restoreOffer = await backup.initialRestoreCandidate()
        }
        .alert("وُجدت نسخة احتياطية على Google Drive",
               isPresented: Binding(get: { restoreOffer != nil }, set: { if !$0 { restoreOffer = nil } }),
               presenting: restoreOffer) { file in
            Button("استعادة البيانات") { Task { _ = await backup.restore(fromCloud: file) } }
            Button("ليس الآن", role: .cancel) {}
        } message: { file in
            Text("آخر تحديث: \(file.modifiedTime?.formatted(date: .abbreviated, time: .shortened) ?? "غير معروف"). هل تريد استعادة بياناتك؟")
        }
    }
}

struct AppLockView: View {
    @Environment(AppLock.self) private var lock

    var body: some View {
        ZStack {
            Rectangle().fill(.regularMaterial).ignoresSafeArea()
            VStack(spacing: 20) {
                Image(systemName: "lock.fill").font(.system(size: 48)).foregroundStyle(.tint)
                Text("ANAS مقفل").font(.title2.bold())
                Button("فتح القفل") { Task { await lock.unlock() } }
                    .buttonStyle(.borderedProminent)
            }
        }
        .task { await lock.unlock() }
    }
}

/// شارة صغيرة تبيّن حالة النسخ الاحتياطي في كل الشاشات.
struct SyncStatusBadge: View {
    @Environment(BackupCoordinator.self) private var backup

    var body: some View {
        Image(systemName: backup.status.systemImage)
            .foregroundStyle(backup.status.tint)
            .symbolEffect(.pulse, isActive: backup.status == .uploading || backup.status == .savingLocally)
            .accessibilityLabel(backup.status.title)
    }
}
