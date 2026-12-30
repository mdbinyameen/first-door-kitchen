import SafariServices
import SwiftUI

extension Color {
    // SwiftUI resolves colours on background threads, so none of this may belong to the main actor.
    nonisolated static func adaptive(_ light: UInt32, _ dark: UInt32) -> Color {
        @Sendable func rgb(_ hex: UInt32) -> UIColor { UIColor(red: CGFloat(hex >> 16 & 255) / 255, green: CGFloat(hex >> 8 & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1) }
        return Color(uiColor: UIColor { @Sendable in $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) })
    }
    static let doorBlue = adaptive(0x0B5D8A, 0x6BB8E0)
    static let hallLight = Color(red: 1, green: 0.80, blue: 0.36)
    static let step = adaptive(0xDCE6EC, 0x26343F)
}

private let paints: [Color] = [0x0B5D8A, 0x1F5B45, 0xA32A22, 0xC2820A, 0x5B2A4E, 0x2B6F77].map { Color.adaptive($0, $0) }

/// A kitchen's front door. `open` swings it from shut (0) to wide open (1).
struct DoorView: View {
    let kitchenId: String
    var open = 0.0
    private var paint: Color { paints[kitchenId.utf8.reduce(0) { ($0 + Int($1)) % paints.count }] }

    var body: some View {
        GeometryReader { space in
            let w = space.size.width, h = space.size.height
            ZStack(alignment: .leading) {
                Rectangle().fill(Color.hallLight)
                ZStack {
                    Rectangle().fill(paint)
                    VStack(spacing: h * 0.06) {
                        UnevenRoundedRectangle(topLeadingRadius: w * 0.3, topTrailingRadius: w * 0.3).fill(Color.hallLight.opacity(0.85)).frame(height: h * 0.2)
                        ForEach(0..<2, id: \.self) { _ in
                            HStack(spacing: w * 0.1) { ForEach(0..<2, id: \.self) { _ in Rectangle().strokeBorder(.black.opacity(0.22), lineWidth: max(1, w * 0.025)) } }
                        }
                    }
                    .padding(w * 0.13)
                    Circle().fill(Color.hallLight).frame(width: w * 0.09).offset(x: w * 0.4, y: h * 0.06)
                }
                .scaleEffect(x: 1 - 0.72 * open, anchor: .leading)
            }
            .overlay(Rectangle().strokeBorder(.white, lineWidth: max(1.5, w * 0.045)))
        }
        .aspectRatio(0.56, contentMode: .fit)
        .accessibilityHidden(true)
    }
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

    var body: some View {
        Button(role: role) {
            busy = true
            Task {
                do { try await work() } catch is CancellationError {} catch { problem = error.localizedDescription }
                busy = false
            }
        } label: { if busy { ProgressView().frame(maxWidth: .infinity) } else { Text(title).frame(maxWidth: .infinity) } }
        .disabled(busy)
    }
}
