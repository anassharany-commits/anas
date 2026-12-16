import SwiftUI
import SwiftData

struct SettingsView: View {
    @Environment(BackupCoordinator.self) private var backup
    @Environment(GoogleAuthService.self) private var auth
    @Environment(NetworkMonitor.self) private var network
    @Environment(AppLock.self) private var lock
    @AppStorage(AppSettings.currencyKey) private var currency = AppSettings.defaultCurrency

    @Query private var clients: [Client]
    @Query private var entries: [Entry]

    @State private var signInError: String?
    @State private var isSigningIn = false

    var body: some View {
        @Bindable var lock = lock

        NavigationStack {
            Form {
                Section {
                    if auth.isSignedIn {
                        LabeledContent("الحساب", value: auth.email ?? "")
                        Button("تسجيل الخروج", role: .destructive) { auth.signOut() }
                    } else {
                        Button {
                            Task {
                                isSigningIn = true
                                defer { isSigningIn = false }
                                do {
                                    try await auth.signIn()
                                    await backup.accountDidChange()
                                } catch {
                                    signInError = error.localizedDescription
                                }
                            }
                        } label: {
                            HStack {
                                Label("ربط حساب Google", systemImage: "person.badge.key")
                                if isSigningIn { Spacer(); ProgressView() }
                            }
                        }
                        .disabled(isSigningIn || !network.isOnline)
                    }
                } header: {
                    Text("حساب Google")
                } footer: {
                    Text("يُحفظ النسخ في مجلد مخفي خاص بالتطبيق داخل Google Drive، ولا يصل التطبيق إلى أي ملفات أخرى لديك.")
                }

                Section("حالة النسخ الاحتياطي") {
                    HStack {
                        Image(systemName: backup.status.systemImage).foregroundStyle(backup.status.tint)
                        Text(backup.status.title)
                    }
                    LabeledContent("الاتصال", value: network.isOnline ? "متصل" : "غير متصل")
                    LabeledContent("آخر نسخة محلية", value: backup.lastLocalBackup?.formatted(.relative(presentation: .named)) ?? "—")
                    LabeledContent("آخر رفع إلى Drive", value: backup.lastCloudBackup?.formatted(.relative(presentation: .named)) ?? "—")
                    if backup.hasPendingUpload {
                        Label("توجد تعديلات بانتظار الرفع", systemImage: "clock.arrow.circlepath")
                            .foregroundStyle(.orange)
                    }
                    Button {
                        Task { await backup.backupNow() }
                    } label: {
                        Label("نسخ احتياطي الآن", systemImage: "arrow.clockwise.icloud")
                    }
                    .disabled(backup.status == .uploading || backup.status == .savingLocally)
                }

                Section("الاستعادة") {
                    NavigationLink { RestoreView() } label: {
                        Label("استعادة من نسخة احتياطية", systemImage: "clock.arrow.2.circlepath")
                    }
                }

                Section("التفضيلات") {
                    Picker("العملة", selection: $currency) {
                        ForEach(AppSettings.currencies, id: \.self) { code in
                            Text("\(Locale.current.localizedString(forCurrencyCode: code) ?? code) (\(code))").tag(code)
                        }
                    }
                    Toggle("قفل التطبيق بـ Face ID / رمز الجهاز", isOn: $lock.isEnabled)
                }

                Section("إحصاءات") {
                    LabeledContent("عدد العملاء", value: "\(clients.count)")
                    LabeledContent("عدد القيود", value: "\(entries.count)")
                }
            }
            .navigationTitle("الإعدادات")
            .alert("تعذّر تسجيل الدخول",
                   isPresented: Binding(get: { signInError != nil }, set: { if !$0 { signInError = nil } })) {
                Button("حسناً", role: .cancel) {}
            } message: { Text(signInError ?? "") }
        }
    }
}

struct RestoreView: View {
    @Environment(BackupCoordinator.self) private var backup
    @Environment(GoogleAuthService.self) private var auth
    @Environment(NetworkMonitor.self) private var network
    @Environment(\.dismiss) private var dismiss

    @State private var cloudFiles: [DriveFile] = []
    @State private var localFiles: [LocalBackupInfo] = []
    @State private var isLoading = false
    @State private var loadError: String?
    @State private var pending: Source?
    @State private var isRestoring = false

    enum Source: Identifiable {
        case cloud(DriveFile), local(LocalBackupInfo)
        var id: String {
            switch self {
            case .cloud(let f): return "c-\(f.id)"
            case .local(let l): return "l-\(l.url.lastPathComponent)"
            }
        }
    }

    var body: some View {
        List {
            Section {
                if !auth.isSignedIn {
                    Text("اربط حساب Google من الإعدادات لعرض النسخ السحابية.").foregroundStyle(.secondary)
                } else if !network.isOnline {
                    Text("لا يوجد اتصال بالإنترنت.").foregroundStyle(.secondary)
                } else if isLoading {
                    ProgressView()
                } else if let loadError {
                    Text(loadError).foregroundStyle(.red)
                } else if cloudFiles.isEmpty {
                    Text("لا توجد نسخ سحابية بعد.").foregroundStyle(.secondary)
                } else {
                    ForEach(cloudFiles) { file in
                        Button { pending = .cloud(file) } label: {
                            BackupRow(title: file.name == BackupCoordinator.latestCloudName ? "أحدث نسخة" : file.name,
                                      date: file.modifiedTime, size: file.byteCount)
                        }
                    }
                }
            } header: {
                Text("Google Drive")
            }

            Section {
                if localFiles.isEmpty {
                    Text("لا توجد نسخ محلية.").foregroundStyle(.secondary)
                }
                ForEach(localFiles) { info in
                    Button { pending = .local(info) } label: {
                        BackupRow(title: info.isPreRestore ? "قبل آخر استعادة" : "نسخة محلية",
                                  date: info.date, size: info.size)
                    }
                }
            } header: {
                Text("على هذا الجهاز")
            } footer: {
                Text("يُحتفظ بنسخة لكل ساعة نشاط (آخر ٧٢ نسخة) وتعمل دون إنترنت.")
            }
        }
        .navigationTitle("الاستعادة")
        .disabled(isRestoring)
        .overlay { if isRestoring { ProgressView("جارٍ الاستعادة…").padding().background(.regularMaterial, in: .rect(cornerRadius: 12)) } }
        .task { await load() }
        .refreshable { await load() }
        .confirmationDialog("استبدال كل البيانات الحالية بهذه النسخة؟",
                            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
                            titleVisibility: .visible,
                            presenting: pending) { source in
            Button("استعادة", role: .destructive) {
                Task {
                    isRestoring = true
                    let ok: Bool
                    switch source {
                    case .cloud(let f): ok = await backup.restore(fromCloud: f)
                    case .local(let l): ok = backup.restore(fromLocal: l)
                    }
                    isRestoring = false
                    if ok { dismiss() }
                }
            }
        } message: { _ in
            Text("سيُحفظ نسخة من بياناتك الحالية تلقائياً قبل الاستعادة، يمكنك الرجوع إليها من القائمة المحلية.")
        }
    }

    private func load() async {
        localFiles = backup.localHistory()
        guard auth.isSignedIn, network.isOnline else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            cloudFiles = try await backup.cloudBackups()
            loadError = nil
        } catch {
            loadError = error.localizedDescription
        }
    }
}

private struct BackupRow: View {
    let title: String
    let date: Date?
    let size: Int?

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(.primary)
                Text(date?.formatted(date: .abbreviated, time: .shortened) ?? "—")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if let size {
                Text(Int64(size).formatted(.byteCount(style: .file))).font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}
