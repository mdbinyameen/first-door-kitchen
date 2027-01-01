import MapKit
import SwiftUI

struct OrdersView: View {
    @Environment(Session.self) private var session
    @State private var orders: [Order]?
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            List(orders ?? []) { order in
                NavigationLink(value: order.id) {
                    HStack(spacing: 16) {
                        FoodPicture(url: order.kitchenPhotoUrl).frame(width: 60, height: 60)
                        VStack(alignment: .leading) {
                            Text(order.kitchenName).font(.headline)
                            Text(order.statusText)
                            Text(order.time).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
            }.onPeach()
            .listStyle(.plain)
            .overlay {
                if orders == nil { ProgressView() }
                else if orders!.isEmpty { ContentUnavailableView("No orders yet", systemImage: "bag", description: Text("Find a kitchen in Nearby and place your first order.")) }
            }
            .navigationTitle("Orders").topIcons()
            .navigationDestination(for: String.self) { OrderView(orderId: $0) }
            .task { await load() }.refreshable { await load() }
            .failure($problem)
        }
    }
    private func load() async {
        do { let list: OrderList = try await session.call("list_my_orders"); orders = list.orders } catch is CancellationError {} catch { problem = error.localizedDescription }
    }
}

struct OrderView: View {
    @Environment(Session.self) private var session
    let orderId: String
    @State private var order: Order?
    @State private var payment: PaymentLink?
    @State private var problem: String?
    @State private var rating = 5
    @State private var comment = ""

    var body: some View {
        List {
            if let order {
                Section {
                    HStack(spacing: 16) {
                        FoodPicture(url: order.kitchenPhotoUrl).frame(width: 96, height: 96)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(order.statusText).font(.heading(28, .title))
                            Text(order.kitchenName)
                            Text(order.time)
                            if let time = order.answerTime { Text("Answer due by \(time). No answer cancels the order\(order.payment == "paid" ? " and refunds you" : "").").foregroundStyle(.secondary) }
                        }
                    }.accessibilityElement(children: .combine)
                    if order.progress > 0 { ProgressView(value: order.progress).animation(.easeInOut(duration: 0.6), value: order.progress).accessibilityHidden(true) }
                    if let reason = order.reason { Text("From the kitchen: \(reason)") }
                    if order.payment == "refunded" { Text("Your payment is being refunded.") }
                    if let link = PaymentLink(order) { Button(order.payWith == "online" ? "Pay \(pounds(order.totalPence))" : "Confirm order") { payment = link }.buttonStyle(.borderedProminent) }
                }
                if let pin = order.pin {
                    Section { LabeledContent("Your PIN") { Text(pin).font(.title.bold().monospacedDigit()).foregroundStyle(.primary).textSelection(.enabled) } } footer: {
                        Text("Give this to the seller when you have your food.\(order.paidInPerson.map { " Pay them \(pounds(order.totalPence)) \($0)." } ?? "")")
                    }
                }
                if let courier = order.courier { spot("Your delivery", courier.lat, courier.lng) }
                if let pickup = order.pickup {
                    Section("Collect from") {
                        Text(pickup.address).textSelection(.enabled)
                        spot(order.kitchenName, pickup.lat, pickup.lng)
                        Button("Get directions") {
                            let place = MKMapItem(location: CLLocation(latitude: pickup.lat, longitude: pickup.lng), address: nil)
                            place.name = order.kitchenName; place.openInMaps()
                        }
                    }
                }
                OrderItems(order: order)
                if !order.isOpen && order.collectFrom == nil { OrderAgain(order: order) }
                if ["awaiting_payment", "placed"].contains(order.status) {
                    ActionButton(title: "Cancel order", role: .destructive, problem: $problem) { self.order = try await session.call("cancel_order", ["orderId": orderId]) }
                }
                if order.status == "completed" && !order.reviewed {
                    Section("How was it?") {
                        Stepper("\(rating) out of 5", value: $rating, in: 1...5)
                        TextField("Tell others about the food", text: $comment, axis: .vertical)
                        ActionButton(title: "Post review", problem: $problem) {
                            try await session.run("review_order", ["orderId": orderId, "rating": rating, "comment": comment]); self.order = try await session.call("get_order", ["orderId": orderId])
                        }
                    }
                }
            }
        }.onPeach()
        .overlay { if order == nil { ProgressView() } }
        .navigationBarTitleDisplayMode(.inline)
        .task {
            // Checks for changes while this screen is visible. Remote push replaces this once Apple and Firebase keys exist.
            while !Task.isCancelled {
                do { order = try await session.call("get_order", ["orderId": orderId]) } catch { if order == nil && !Task.isCancelled { problem = error.localizedDescription } }
                if order?.isOpen == false { return }
                try? await Task.sleep(for: .seconds(8))
            }
        }
        .sheet(item: $payment) { SafariView(url: $0.url).ignoresSafeArea() }
        .failure($problem)
    }
    private func spot(_ title: String, _ lat: Double, _ lng: Double) -> some View {
        let point = CLLocationCoordinate2D(latitude: lat, longitude: lng)
        return Map(position: .constant(.region(.init(center: point, latitudinalMeters: 1200, longitudinalMeters: 1200)))) { Marker(title, coordinate: point) }
            .frame(height: 220).listRowInsets(EdgeInsets())
    }
}

/// Fills the basket from an old order, at today's prices.
private struct OrderAgain: View {
    @Environment(Session.self) private var session
    let order: Order
    @State private var menu: Kitchen?
    @State private var asking = false
    @State private var open = false
    @State private var problem: String?
    private var gone: [String] { order.items.filter { menu?.again(order)[$0.dishId] == nil }.map(\.name) }
    var body: some View {
        ActionButton(title: "Order again", problem: $problem) {
            let latest: Kitchen = try await session.call("get_kitchen", ["kitchenId": order.kitchenId])
            if latest.again(order).isEmpty { throw ApiError(message: "None of these dishes are on the menu now.") }
            menu = latest
            if gone.isEmpty && Basket.shared.isEmpty { start() } else { asking = true }
        }
        .alert("Start a new basket?", isPresented: $asking) {
            Button("Start new basket", action: start); Button("Not now", role: .cancel) {}
        } message: { Text([Basket.shared.isEmpty ? nil : "This replaces the food in your basket.", gone.isEmpty ? nil : "No longer on the menu: \(gone.joined(separator: ", "))."].compactMap(\.self).joined(separator: " ")) }
        .sheet(isPresented: $open) { BasketView() }
        .failure($problem)
    }
    private func start() {
        guard let menu else { return }
        Basket.shared.clear()
        for (dishId, count) in menu.again(order) { Basket.shared.set(dishId, count, from: menu) }
        open = true
    }
}

struct OrderItems: View {
    let order: Order
    var body: some View {
        Section("Items") {
            ForEach(order.items, id: \.dishId) { item in
                VStack(alignment: .leading) {
                    LabeledContent("\(item.quantity) × \(item.name)", value: pounds(item.quantity * item.pricePence))
                    Text(Allergens.summary(item.allergens, detail: item.allergenDetail)).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            if order.deliveryFeePence > 0 { LabeledContent("Delivery", value: pounds(order.deliveryFeePence)) }
            if let off = order.discountPence, off > 0 { LabeledContent(order.discountLabel ?? "Discount", value: pounds(-off)) }
            LabeledContent("Total", value: pounds(order.totalPence)).font(.headline)
            if let allergy = order.allergyNote { Text("Allergies: \(allergy)").bold() }
            if let note = order.note { Text("Note: \(note)") }
        }
    }
}
