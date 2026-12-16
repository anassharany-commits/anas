import Foundation
import LocalAuthentication

/// قفل اختياري بـ Face ID / Touch ID / رمز الجهاز عند العودة للتطبيق.
@MainActor
@Observable
final class AppLock {
    private(set) var isLocked: Bool
    var isEnabled: Bool {
        didSet { UserDefaults.standard.set(isEnabled, forKey: "appLock.enabled") }
    }

    init() {
        let enabled = UserDefaults.standard.bool(forKey: "appLock.enabled")
        isEnabled = enabled
        isLocked = enabled
    }

    func lockIfNeeded() {
        if isEnabled { isLocked = true }
    }

    func unlock() async {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            // لا يوجد رمز مرور على الجهاز: لا يمكن فرض القفل.
            isLocked = false
            return
        }
        if (try? await context.evaluatePolicy(.deviceOwnerAuthentication,
                                              localizedReason: "افتح ANAS")) == true {
            isLocked = false
        }
    }
}
