import SwiftUI

nonisolated struct Offer: Codable, Hashable, Sendable {
    var label: String, lastDay: String
    var until: String { "until " + Self.day(lastDay) }
    /// Such as "5 January", from the server's 2027-01-05.
    static func day(_ iso: String) -> String {
        let style = Date.ISO8601FormatStyle(timeZone: UKDay.zone).year().month().day()
        return (try? Date(iso, strategy: style))?.formatted(Date.FormatStyle(locale: Locale(identifier: "en_GB"), timeZone: UKDay.zone).day().month(.wide)) ?? iso
    }
}
nonisolated struct SellerOffer: Codable, Identifiable, Hashable, Sendable { var id: String, label: String, code: String?, lastDay: String, orderLimit: Int, ordersLeft: Int }
nonisolated struct StampCard: Codable, Hashable, Sendable {
    var needed: Int, percent: Int
    /// Missing when nobody is signed in.
    var stamps: Int?
    var progress: String {
        guard let stamps else { return "\(needed) completed orders earn \(percent)% off the next one." }
        return stamps >= needed ? "Your stamp card is full: \(percent)% off your next order." : "\(max(0, stamps)) of \(needed) stamps. A full card takes \(percent)% off your next order."
    }
}
nonisolated struct Price: Codable, Hashable, Sendable { var subtotalPence: Int, deliveryFeePence: Int, discountPence: Int, discountLabel: String?, codeNote: String?, totalPence: Int }

/// What the seller gives away: offers, voucher codes, a stamp card, and an invite for other cooks.
struct OffersView: View {
    @Environment(Session.self) private var session
    @State private var kitchen: Kitchen?
    @State private var adding = false
    @State private var problem: String?
    var body: some View {
        List {
            if let kitchen {
                Section {
                    ForEach(kitchen.sellerOffers ?? []) { offer in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(offer.code.map { "\($0): \(offer.label)" } ?? offer.label).font(.headline)
                            Text("Until \(Offer.day(offer.lastDay)). \(offer.ordersLeft) of \(offer.orderLimit) orders left. \(offer.code == nil ? "Every buyer gets it." : "Only for buyers with the code, once each.")").font(.subheadline).foregroundStyle(.secondary)
                            ActionButton(title: "End \(offer.code ?? offer.label) now", role: .destructive, problem: $problem) { try await session.run("end_offer", ["offerId": offer.id]); await load() }.buttonStyle(.borderless)
                        }
                    }
                    Button("Add an offer or code", systemImage: "plus") { adding = true }
                } header: { Text("Offers and codes") } footer: {
                    Text("You pay for what you give away. Commission is taken on the reduced price. Each order gets one discount, whichever saves the buyer most. Food that is ready now is left out.")
                }
                StampSettings(card: kitchen.stampCard, problem: $problem) { await load() }.id(kitchen.stampCard)
                if let code = kitchen.inviteCode {
                    Section {
                        LabeledContent("Your code") { Text(code).monospaced().textSelection(.enabled) }
                        ShareLink(item: "Sell your home cooking on Nearmade. Use my invite code \(code) when you set up your kitchen.") { Label("Share my invite", systemImage: "square.and.arrow.up") }
                    } header: { Text("Invite another cook") } footer: { Text("When a cook you invite completes their first order, you get 10 more orders without commission.") }
                }
            }
        }.onPeach()
        .overlay { if kitchen == nil { ProgressView() } }
        .navigationTitle("Offers and rewards")
        .task { await load() }.refreshable { await load() }
        .sheet(isPresented: $adding, onDismiss: { Task { await load() } }) { OfferForm(delivers: kitchen?.offersDelivery == true) }
        .failure($problem)
    }
    private func load() async {
        do { kitchen = try await session.call("get_my_kitchen") } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }
}

private struct StampSettings: View {
    @Environment(Session.self) private var session
    let card: StampCard?
    @Binding var problem: String?
    let reload: () async -> Void
    @State private var needed: Int
    @State private var percent: Int
    init(card: StampCard?, problem: Binding<String?>, reload: @escaping () async -> Void) {
        self.card = card; _problem = problem; self.reload = reload
        _needed = State(initialValue: card?.needed ?? 5); _percent = State(initialValue: card?.percent ?? 10)
    }
    var body: some View {
        Section {
            Stepper("\(needed) orders fill a card", value: $needed, in: 2...20)
            Stepper("A full card takes \(percent)% off", value: $percent, in: 5...50, step: 5)
            ActionButton(title: card == nil ? "Turn on the stamp card" : "Save the stamp card", problem: $problem) {
                try await session.run("set_stamp_card", ["on": true, "ordersNeeded": needed, "percent": percent]); await reload()
            }.disabled(card?.needed == needed && card?.percent == percent)
            if card != nil { ActionButton(title: "Turn off the stamp card", role: .destructive, problem: $problem) { try await session.run("set_stamp_card", ["on": false]); await reload() } }
        } header: { Text(card == nil ? "Stamp card, off" : "Stamp card, on") } footer: { Text("It rewards buyers who come back. Only orders placed after you turn it on earn stamps.") }
    }
}

private struct OfferForm: View {
    @Environment(Session.self) private var session
    let delivers: Bool
    @State private var kind = "percent"
    @State private var percent = 10
    @State private var limit = 20
    @State private var lastDay = UKDay.start(7)
    @State private var code = ""
    private var cleanCode: String { String(code.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.prefix(20)) }
    var body: some View {
        FormSheet(title: "Add an offer or code", save: "Start offer", ready: cleanCode.isEmpty || cleanCode.count >= 3, work: {
            var input: [String: Any] = ["kind": kind, "lastDay": UKDay.key(lastDay), "orderLimit": limit]
            if kind == "percent" { input["percent"] = percent }
            if !cleanCode.isEmpty { input["code"] = cleanCode }
            try await session.run("create_offer", input)
        }) {
            Section {
                Picker("Offer", selection: $kind) {
                    Text("Money off").tag("percent"); Text("Buy one, get one free").tag("bogof")
                    if delivers { Text("Free delivery").tag("free_delivery") }
                }
                if kind == "percent" { Stepper("\(percent)% off the food", value: $percent, in: 10...50, step: 5) }
            } footer: { if kind == "bogof" { Text("For every two of the same dish, one is free.") } }
            Section {
                Stepper("Ends after \(limit) orders", value: $limit, in: 5...1000, step: 5)
                DatePicker("Last day", selection: $lastDay, in: UKDay.start(0)...UKDay.start(365), displayedComponents: .date).environment(\.timeZone, UKDay.zone)
            }
            Section { TextField("Voucher code, if you want one", text: $code).textInputAutocapitalization(.characters).autocorrectionDisabled() } footer: {
                Text(cleanCode.isEmpty ? "Without a code, every buyer gets this offer." : "Only buyers who enter \(cleanCode) get it, once each.")
            }
        }
    }
}
