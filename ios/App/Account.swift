import SwiftUI
import UserNotifications

struct PolicyLinks: View {
    var body: some View {
        SwiftUI.Link("Privacy notice", destination: Session.base.appending(path: "privacy"))
        SwiftUI.Link("Terms of use", destination: Session.base.appending(path: "terms"))
    }
}

struct AuthenticatorForm: View {
    @Environment(Session.self) private var session
    @State private var enable = true
    @State private var password = ""
    @State private var otp = ""
    @State private var secret: String?
    @State private var problem: String?
    @State private var result: String?

    var body: some View {
        Form {
            Picker("Authenticator", selection: $enable) {
                Text("Set up").tag(true)
                Text("Turn off").tag(false)
            }.pickerStyle(.segmented).onChange(of: enable) { clear(); result = nil }
            Text("Changing two-step sign-in signs you out on your other devices.").font(.footnote)
            if let result { Label(result, systemImage: "checkmark.circle") }
            if let secret {
                Section("Add a time-based key in your authenticator app") {
                    Text(secret).font(.body.monospaced()).textSelection(.enabled).privacySensitive()
                    Text("Keep this key private. Enter the code from your app to finish setup.")
                }
            } else {
                SecureField("Current password", text: $password).textContentType(.password)
            }
            if enable && secret == nil {
                ActionButton(title: "Get setup key", problem: $problem) {
                    result = nil
                    secret = try await session.setupMFA(password: password)
                    password = ""
                }.disabled(password.isEmpty)
            } else {
                TextField("Authenticator code", text: $otp).keyboardType(.numberPad).textContentType(.oneTimeCode)
                ActionButton(title: enable ? "Turn on two-step sign-in" : "Turn off two-step sign-in", problem: $problem) {
                    try await session.changeMFA(enable: enable, password: password, otp: otp)
                    result = enable ? "Two-step sign-in is on" : "Two-step sign-in is off"
                    clear()
                    await AppDelegate.configureAlerts()
                }.disabled(otp.count != 6 || (!enable && password.isEmpty))
            }
        }.onPeach().navigationTitle("Two-step sign-in").failure($problem)
    }
    private func clear() { secret = nil; password = ""; otp = "" }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        await MainActor.run { Session.shared.openInbox = true }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        await MainActor.run { Session.shared.signedIn ? [.banner, .sound] : [] }
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { try? await Session.shared.registerDevice(deviceToken) }
    }
    static func configureAlerts() async {
        let center = UNUserNotificationCenter.current()
        guard Session.shared.signedIn else {
            UIApplication.shared.unregisterForRemoteNotifications()
            center.removeAllDeliveredNotifications()
            return
        }
        if (try? await center.requestAuthorization(options: [.alert, .sound])) == true, Session.shared.signedIn {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }
}
