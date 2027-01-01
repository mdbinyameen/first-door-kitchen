import SwiftUI

struct KitchenWork {
    let waiting: [Order]
    let today: [Order]
    let other: [Order]
    var packing: [Order] { today.filter { ["accepted", "cooking", "ready"].contains($0.status) } }
    struct Portion: Identifiable {
        let id: String, name: String
        var count: Int
    }
    var portions: [Portion] {
        let items = packing.filter { $0.status != "ready" }.flatMap(\.items)
        return Dictionary(grouping: items, by: \.dishId).compactMap { id, items in
            guard let first = items.first else { return nil }
            return Portion(id: id, name: first.name, count: items.reduce(0) { $0 + $1.quantity })
        }.sorted { $0.name < $1.name }
    }
    init(_ orders: [Order], now: Date = .now) {
        let active = orders.filter { $0.isOpen && $0.status != "awaiting_payment" }
        waiting = active.filter { $0.status == "placed" }.sorted { ($0.answerBy ?? $0.dueAt) < ($1.answerBy ?? $1.dueAt) }
        let agreed = active.filter { $0.status != "placed" }
        today = agreed.filter { UKDay.calendar.isDate($0.due, inSameDayAs: now) }
        other = agreed.filter { !UKDay.calendar.isDate($0.due, inSameDayAs: now) }
    }
}

struct KitchenOrders: View {
    let work: KitchenWork
    var body: some View {
        if !work.waiting.isEmpty {
            Section("Needs an answer (\(work.waiting.count))") {
                ForEach(work.waiting) { order in
                    NavigationLink { KitchenOrderPage(orderId: order.id) } label: { NewOrder(order: order) }
                        .listRowBackground(Color.turmeric)
                }
            }
        }
        Section("Today (\(work.today.count))") {
            if work.today.isEmpty { Text("No confirmed orders due today.").foregroundStyle(.secondary) }
            else {
                if !work.packing.isEmpty {
                    NavigationLink { PackingList(work: work) } label: { Label("Prep and packing", systemImage: "checklist") }
                }
                ForEach(work.today) { SellerOrderLink(order: $0) }
            }
        }
        NavigationLink { WeeklySchedule(work: work) } label: { Label("Next seven days", systemImage: "calendar") }
        if !work.other.isEmpty {
            Section("Other open orders") { ForEach(work.other) { SellerOrderLink(order: $0) } }
        }
        NavigationLink { KitchenHistory() } label: { Label("Order history", systemImage: "clock.arrow.circlepath") }
    }
}

private struct SellerOrderLink: View {
    let order: Order
    var body: some View {
        NavigationLink { KitchenOrderPage(orderId: order.id) } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(order.time).font(.headline)
                Text(order.items.map { "\($0.quantity) × \($0.name)" }.joined(separator: ", "))
                Text((order.fulfilment == "delivery" ? "Delivery" : "Pickup") + " · " + order.statusText).foregroundStyle(.secondary)
                if order.allergyNote != nil { Label("Allergy note", systemImage: "exclamationmark.triangle.fill").font(.subheadline.bold()) }
            }
        }
    }
}

private struct PackingList: View {
    let work: KitchenWork
    var body: some View {
        List {
            Section("Accepted and cooking") {
                if work.portions.isEmpty { Text("All packed.") }
                ForEach(work.portions) { portion in LabeledContent(portion.name, value: "\(portion.count)") }
                if !work.portions.isEmpty {
                    ShareLink(item: work.portions.map { "\($0.count) × \($0.name)" }.joined(separator: "\n")) {
                        Label("Share prep list", systemImage: "square.and.arrow.up")
                    }
                }
            }
            Section("Pack by order") {
                ForEach(work.packing) { order in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(order.buyerName ?? "Customer").font(.headline)
                        if let allergy = order.allergyNote { Label("Allergy note: \(allergy)", systemImage: "exclamationmark.triangle.fill").bold() }
                        if let note = order.note { Text(note) }
                        SellerOrderLink(order: order)
                    }
                }
            }
        }.onPeach().navigationTitle("Prep and packing")
    }
}

private struct KitchenHistory: View {
    @Environment(Session.self) private var session
    @State private var orders: [Order] = []
    @State private var offset = 0
    @State private var more = true
    @State private var loading = false
    @State private var problem: String?
    var body: some View {
        List {
            ForEach(orders) { SellerOrderLink(order: $0) }
            if loading { ProgressView() }
            else if more { Button("Show more orders") { Task { await load() } } }
            else if orders.isEmpty { ContentUnavailableView("No orders yet", systemImage: "bag") }
        }.onPeach().navigationTitle("Order history")
            .task { if orders.isEmpty { await load() } }
            .refreshable { await load(reset: true) }.failure($problem)
    }
    private func load(reset: Bool = false) async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let start = reset ? 0 : offset
            let list: OrderList = try await session.call("list_kitchen_orders", ["includeFinished": true, "offset": start])
            let previous = reset ? [] : orders
            let ids = Set(previous.map(\.id))
            orders = previous + list.orders.filter { !ids.contains($0.id) }
            offset = start + list.orders.count
            more = list.orders.count == 200
        } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }
}

extension Order {
    /// Keep buyer names, notes, addresses and PINs out of shared labels.
    var packingLabel: String {
        var lines = [kitchenName, "Order " + String(id.suffix(8)), (fulfilment == "delivery" ? "Delivery" : "Pickup") + " · " + time]
        for item in items {
            lines.append("\n\(item.quantity) × \(item.name)")
            lines.append(Allergens.summary(item.allergens, detail: item.allergenDetail))
        }
        return lines.joined(separator: "\n")
    }
}

struct PackingLabel: View {
    let order: Order
    var body: some View {
        Section("Packing label") {
            Text(order.packingLabel).textSelection(.enabled)
            ShareLink(item: order.packingLabel) { Label("Share label", systemImage: "square.and.arrow.up") }
            Button("Print label", systemImage: "printer") {
                let printController = UIPrintInteractionController.shared
                let formatter = UISimpleTextPrintFormatter(text: order.packingLabel)
                formatter.font = .systemFont(ofSize: 15)
                printController.printFormatter = formatter
                printController.present(animated: true)
            }
        }
    }
}

extension KitchenWork {
    struct Day: Identifiable {
        let id: Date, orders: [Order]
        var portions: Int { orders.flatMap(\.items).reduce(0) { $0 + $1.quantity } }
    }
    func week(from now: Date = .now) -> [Day] {
        let byDay = Dictionary(grouping: today + other) { UKDay.start(0, from: $0.due) }
        return (0..<7).map {
            let date = UKDay.start($0, from: now)
            return Day(id: date, orders: byDay[date] ?? [])
        }
    }
}

private struct WeeklySchedule: View {
    let work: KitchenWork
    var body: some View {
        List {
            Text("Confirmed orders still to finish, in UK time.").foregroundStyle(.secondary)
            ForEach(work.week()) { day in
                if day.orders.isEmpty {
                    LabeledContent(UKDay.label(day.id), value: "No orders")
                } else {
                    DisclosureGroup {
                        ForEach(day.orders) { SellerOrderLink(order: $0) }
                    } label: {
                        VStack(alignment: .leading) {
                            Text(UKDay.label(day.id)).font(.headline)
                            Text("Orders \(day.orders.count) · Portions \(day.portions)").foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }.onPeach().navigationTitle("Next seven days")
    }
}
