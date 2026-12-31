import SafariServices
import SwiftUI

extension Color {
    // SwiftUI resolves colours on background threads, so none of this may belong to the main actor.
    nonisolated static func adaptive(_ light: UInt32, _ dark: UInt32) -> Color {
        @Sendable func rgb(_ hex: UInt32) -> UIColor { UIColor(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1) }
        return Color(uiColor: UIColor { @Sendable in $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) })
    }
    static let doorBlue = adaptive(0x0B5D8A, 0x6BB8E0)
    static let step = adaptive(0xDCE6EC, 0x26343F)
}

struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

struct PaymentLink: Identifiable {
    let id: String, url: URL
    init?(_ order: Order) {
        guard let link = order.paymentUrl.flatMap(URL.init(string:)) else { return nil }
        id = order.id; url = link
    }
}

extension View {
    func failure(_ message: Binding<String?>) -> some View {
        alert("That didn't work", isPresented: Binding(get: { message.wrappedValue != nil }, set: { if !$0 { message.wrappedValue = nil } })) {
            Button("OK") {}
        } message: { Text(message.wrappedValue ?? "") }
    }
}

struct ActionButton: View {
    let title: String
    var role: ButtonRole?
    @Binding var problem: String?
    let work: () async throws -> Void
    @State private var busy = false
    @State private var done = 0
    @State private var failed = 0

    var body: some View {
        Button(role: role) {
            busy = true
            Task {
                do { try await work(); done += 1 } catch is CancellationError {} catch { failed += 1; problem = error.localizedDescription }
                busy = false
            }
        } label: { if busy { ProgressView().frame(maxWidth: .infinity) } else { Text(title).frame(maxWidth: .infinity) } }
        .sensoryFeedback(.success, trigger: done).sensoryFeedback(.error, trigger: failed)
        .disabled(busy)
    }
}
