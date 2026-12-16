import Foundation
import UIKit
import GoogleSignIn

/// تسجيل الدخول بحساب Google وطلب صلاحية drive.appdata فقط:
/// مجلد مخفي خاص بالتطبيق لا يرى غيره من ملفات المستخدم.
@MainActor
@Observable
final class GoogleAuthService {
    static let driveScope = "https://www.googleapis.com/auth/drive.appdata"

    enum AuthError: LocalizedError {
        case notSignedIn, noPresenter
        var errorDescription: String? {
            switch self {
            case .notSignedIn: return "لم يتم تسجيل الدخول بحساب Google."
            case .noPresenter: return "تعذّر عرض شاشة تسجيل الدخول."
            }
        }
    }

    private(set) var email: String?
    private(set) var displayName: String?
    private(set) var hasDriveAccess = false

    var isSignedIn: Bool { email != nil && hasDriveAccess }

    /// يستعيد الجلسة المحفوظة (في Keychain) دون أي واجهة؛ يعمل حتى دون اتصال.
    func restorePreviousSignIn() async {
        guard GIDSignIn.sharedInstance.hasPreviousSignIn() else { return }
        do {
            let user = try await GIDSignIn.sharedInstance.restorePreviousSignIn()
            apply(user)
        } catch {
            // دون اتصال قد يفشل التحديث؛ الجلسة تبقى في Keychain ونحاول لاحقاً.
            if let user = GIDSignIn.sharedInstance.currentUser { apply(user) }
        }
    }

    func signIn() async throws {
        guard let presenter = Self.topViewController() else { throw AuthError.noPresenter }
        let result = try await GIDSignIn.sharedInstance.signIn(withPresenting: presenter,
                                                               hint: nil,
                                                               additionalScopes: [Self.driveScope])
        var user = result.user
        if !(user.grantedScopes ?? []).contains(Self.driveScope) {
            user = try await user.addScopes([Self.driveScope], presenting: presenter).user
        }
        apply(user)
    }

    func signOut() {
        GIDSignIn.sharedInstance.signOut()
        apply(nil)
    }

    /// رمز وصول صالح (يُجدَّد تلقائياً عند انتهاء صلاحيته).
    func accessToken() async throws -> String {
        guard let user = GIDSignIn.sharedInstance.currentUser else { throw AuthError.notSignedIn }
        let fresh = try await user.refreshTokensIfNeeded()
        return fresh.accessToken.tokenString
    }

    private func apply(_ user: GIDGoogleUser?) {
        email = user?.profile?.email
        displayName = user?.profile?.name
        hasDriveAccess = (user?.grantedScopes ?? []).contains(Self.driveScope)
    }

    private static func topViewController() -> UIViewController? {
        let root = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow)?
            .rootViewController
        var top = root
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}
