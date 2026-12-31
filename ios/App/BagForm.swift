import SwiftUI

/// Offers extra or uncollected food to collect today.
struct BagForm: View {
    @Environment(Session.self) private var session
    let dishes: [Dish]
    @State private var name = "Surprise bag"
    @State private var inside: Set<String> = []
    @State private var count = 1
    @State private var usual: Double?
    @State private var cost: Double?
    @State private var from = Date.now
    @State private var until = Date.now.addingTimeInterval(2 * 3600)
    @State private var safe = false

    var body: some View {
        FormSheet(title: "Sell food today", save: "Put on sale", ready: safe && !inside.isEmpty && usual != nil && cost != nil, work: save) {
            Section { TextField("Name", text: $name) } footer: { Text("For extra food, or an order nobody collected. Buyers pay and collect today, and you don't need to accept.") }
            Section {
                ForEach(dishes) { dish in Toggle(dish.name, isOn: Binding(get: { inside.contains(dish.id) }, set: { if $0 { inside.insert(dish.id) } else { inside.remove(dish.id) } })) }
            } header: { Text("What could be inside?") } footer: { Text("Choose every dish that might be in it. Buyers see all their allergens.") }
            Section {
                Stepper("\(count) to sell", value: $count, in: 1...100)
                price("Usual price", $usual); price("Price today", $cost)
            }
            Section("Collect today") {
                DatePicker("From", selection: $from, displayedComponents: .hourAndMinute)
                DatePicker("Until", selection: $until, displayedComponents: .hourAndMinute)
            }
            Section { Toggle("This food was kept safely and is safe to eat until collection ends", isOn: $safe) }
        }.environment(\.timeZone, TimeZone(identifier: "Europe/London")!)
    }
    private func price(_ label: String, _ value: Binding<Double?>) -> some View {
        LabeledContent(label) { TextField("£", value: value, format: .currency(code: "GBP")).multilineTextAlignment(.trailing).keyboardType(.decimalPad) }
    }
    private func save() async throws {
        func clock(_ date: Date) -> String { Order.clock(date.ISO8601Format(.init(includingFractionalSeconds: true))) }
        try await session.run("offer_bag", [
            "name": name, "dishIds": Array(inside), "count": count, "pricePence": pence(cost ?? 0), "usualPence": pence(usual ?? 0),
            "from": clock(from), "until": clock(until), "safeToEat": safe,
        ])
    }
}
