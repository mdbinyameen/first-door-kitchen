import AppIntents

// Siri, Shortcuts and Spotlight use these. Chat assistants use the MCP server, which has every feature.

struct FindHomeFood: AppIntent {
    static let title: LocalizedStringResource = "Find home-cooked food"
    static let description = IntentDescription("Finds home kitchens near a UK postcode.")
    @Parameter(title: "Dish or cuisine") var food: String?
    @Parameter(title: "Postcode") var postcode: String
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let found: KitchenList = try await Session.shared.call("search_kitchens", ["postcode": postcode, "query": food ?? ""])
        guard !found.kitchens.isEmpty else { return .result(dialog: "No kitchens match near \(postcode).") }
        let lines = found.kitchens.prefix(3).map { "\($0.name), \(($0.distanceKm ?? 0).formatted()) km: \($0.dishes.prefix(2).map { "\($0.name) \(pounds($0.pricePence))" }.joined(separator: ", "))" }
        return .result(dialog: "\(lines.joined(separator: ". "))")
    }
}

struct TrackMyOrder: AppIntent {
    static let title: LocalizedStringResource = "Track my food order"
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let list: OrderList = try await Session.shared.call("list_my_orders")
        guard let order = list.orders.first(where: \.isOpen) else { return .result(dialog: "You have no open orders.") }
        return .result(dialog: "\(order.kitchenName): \(order.statusText). Due \(order.due.formatted(date: .abbreviated, time: .shortened)).")
    }
}

struct CheckKitchenOrders: AppIntent {
    static let title: LocalizedStringResource = "Check my kitchen's orders"
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresAuthentication
    func perform() async throws -> some IntentResult & ProvidesDialog {
        let list: OrderList = try await Session.shared.call("list_kitchen_orders")
        let waiting = list.orders.count { $0.status == "placed" }
        guard let next = list.orders.first else { return .result(dialog: "No open orders.") }
        return .result(dialog: "\(list.orders.count) open, \(waiting) waiting for your answer. Next: \(next.items.map { "\($0.quantity) \($0.name)" }.joined(separator: ", ")), \(next.due.formatted(date: .abbreviated, time: .shortened)).")
    }
}

struct SendLastCall: AppIntent {
    static let title: LocalizedStringResource = "Send a last call"
    static let authenticationPolicy = IntentAuthenticationPolicy.requiresAuthentication
    @Parameter(title: "Message") var message: String
    func perform() async throws -> some IntentResult & ProvidesDialog {
        try await requestConfirmation(dialog: "Send \"\(message)\" to all your followers?")
        try await Session.shared.run("send_last_call", ["message": message])
        return .result(dialog: "Sent.")
    }
}

struct KitchenShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: FindHomeFood(), phrases: ["Find food with \(.applicationName)"], shortTitle: "Find food", systemImageName: "door.left.hand.open")
        AppShortcut(intent: TrackMyOrder(), phrases: ["Track my \(.applicationName) order"], shortTitle: "Track order", systemImageName: "bag")
        AppShortcut(intent: CheckKitchenOrders(), phrases: ["Check my kitchen in \(.applicationName)"], shortTitle: "Kitchen orders", systemImageName: "frying.pan")
        AppShortcut(intent: SendLastCall(), phrases: ["Send a last call with \(.applicationName)"], shortTitle: "Last call", systemImageName: "bell")
    }
}
