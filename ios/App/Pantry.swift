import SwiftUI

nonisolated struct StockItem: Codable, Identifiable, Hashable, Sendable {
    var id: String, name: String, unit: String, amount: Double, reserved: Double, free: Double, lowAt: Double, low: Bool, pricePence: Int?, priceAmount: Double?
}
nonisolated struct RecipeItem: Codable, Hashable, Sendable { var name: String, unit: String, amount: Double }
nonisolated struct Recipe: Codable, Identifiable, Hashable, Sendable {
    var dishId: String, name: String, pricePence: Int, portions: Int?, costPerPortionPence: Int?, items: [RecipeItem]
    var id: String { dishId }
}
nonisolated struct Pantry: Codable, Sendable { var items: [StockItem], recipes: [Recipe] }
nonisolated struct RecipeDraft: Codable, Sendable { var portions: Int, items: [RecipeItem] }
nonisolated struct Estimate: Codable, Sendable {
    struct Item: Codable, Hashable, Sendable { var name: String, unit: String, needed: Double, free: Double, buy: Double, costPence: Int? }
    var items: [Item], menuPence: Int, costPence: Int?, buyPence: Int?, withoutRecipe: [String], withoutPrice: [String]
}

/// What a seller types. The server keeps only g, ml and each.
nonisolated enum Measure: String, CaseIterable, Identifiable {
    case g, kg, ml, litres, each
    var id: Self { self }
    var unit: String { switch self { case .g, .kg: "g"; case .ml, .litres: "ml"; case .each: "each" } }
    var times: Double { self == .kg || self == .litres ? 1000 : 1 }
    static func of(_ amount: Double, _ unit: String) -> Measure { allCases.last { $0.unit == unit && ($0.times == 1 || amount >= $0.times) } ?? .each }
}
nonisolated func measured(_ amount: Double, _ unit: String) -> String {
    let measure = Measure.of(amount, unit)
    return (amount / measure.times).formatted(.number.precision(.fractionLength(0...2))) + (measure == .each ? "" : " \(measure.rawValue)")
}

private struct AmountField: View {
    let title: String
    @Binding var value: Double?
    var body: some View { LabeledContent(title) { TextField("0", value: $value, format: .number).multilineTextAlignment(.trailing).keyboardType(.decimalPad).accessibilityLabel(title) } }
}

struct PantryView: View {
    @Environment(Session.self) private var session
    @State private var pantry: Pantry?
    @State private var sheet: Sheet?
    @State private var problem: String?

    enum Sheet: Identifiable {
        case item(StockItem?), recipe(Recipe)
        var id: String { switch self { case .item(let item): item?.id ?? "new"; case .recipe(let recipe): recipe.id } }
    }

    var body: some View {
        List {
            if let pantry {
                if pantry.recipes.contains(where: { !$0.items.isEmpty }) {
                    NavigationLink { PartyView(recipes: pantry.recipes) } label: { Label("Plan a party order", systemImage: "party.popper") }
                }
                Section("Recipes") {
                    if pantry.recipes.isEmpty { Text("Add a dish to your menu first.").foregroundStyle(.secondary) }
                    ForEach(pantry.recipes) { recipe in
                        Button { sheet = .recipe(recipe) } label: {
                            Label {
                                VStack(alignment: .leading) { Text(recipe.name); Text(summary(recipe)).font(.subheadline).foregroundStyle(.secondary) }
                            } icon: { Image(systemName: recipe.items.isEmpty ? "plus" : "frying.pan") }
                        }.tint(.primary)
                    }
                }
                Section("Stock") {
                    if pantry.items.isEmpty { Text("Recipes add their ingredients here.").foregroundStyle(.secondary) }
                    ForEach(pantry.items) { item in
                        Button { sheet = .item(item) } label: {
                            HStack {
                                if item.low { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.red).accessibilityLabel("Running low") }
                                VStack(alignment: .leading) { Text(item.name); if item.reserved > 0 { Text("\(measured(item.reserved, item.unit)) set aside for orders").font(.subheadline).foregroundStyle(.secondary) } }
                                Spacer()
                                Text(measured(item.amount, item.unit)).bold().foregroundStyle(item.low ? .red : .primary)
                            }
                        }.tint(.primary)
                    }
                    Button("Add an ingredient", systemImage: "plus") { sheet = .item(nil) }
                }
            }
        }.onPeach()
        .overlay { if pantry == nil { ProgressView() } }
        .navigationTitle("Stock and recipes")
        .task { await load() }.refreshable { await load() }
        .sheet(item: $sheet, onDismiss: { Task { await load() } }) {
            switch $0 {
            case .item(let item): ItemForm(item: item)
            case .recipe(let recipe): RecipeForm(recipe: recipe)
            }
        }
        .failure($problem)
    }
    private func summary(_ recipe: Recipe) -> String {
        if recipe.items.isEmpty { return "Add a recipe" }
        return recipe.costPerPortionPence.map { "Costs \(pounds($0)), sells for \(pounds(recipe.pricePence))" } ?? "Add pack prices to see the cost"
    }
    private func load() async { do { pantry = try await session.call("get_pantry") } catch { if !Task.isCancelled { problem = error.localizedDescription } } }
}

private struct ItemForm: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    let item: StockItem?
    @State private var name = ""
    @State private var measure = Measure.kg
    @State private var amount: Double?
    @State private var low: Double?
    @State private var price: Double?
    @State private var pack: Double?
    @State private var problem: String?

    var body: some View {
        FormSheet(title: item?.name ?? "Add an ingredient", save: "Save", ready: !name.trimmingCharacters(in: .whitespaces).isEmpty && amount != nil, work: save) {
            Section {
                TextField("Name", text: $name)
                Picker("Measured in", selection: $measure) { ForEach(Measure.allCases) { Text($0.rawValue).tag($0) } }
                AmountField(title: "You have now", value: $amount)
                AmountField(title: "Warn me below", value: $low)
            }
            Section("Last pack you bought") {
                LabeledContent("Price") { TextField("£", value: $price, format: .currency(code: "GBP")).multilineTextAlignment(.trailing).keyboardType(.decimalPad) }
                AmountField(title: "Pack size", value: $pack)
            }
            if let item { ActionButton(title: "Remove", role: .destructive, problem: $problem) { try await session.run("remove_stock_item", ["itemId": item.id]); dismiss() } }
        }
        .failure($problem)
        .onAppear {
            guard let item, name.isEmpty else { return }
            name = item.name; let most = max(item.amount, item.priceAmount ?? 0); measure = .of(most > 0 ? most : 1000, item.unit)
            amount = item.amount / measure.times; low = item.lowAt > 0 ? item.lowAt / measure.times : nil
            price = item.pricePence.map { Double($0) / 100 }; pack = item.priceAmount.map { $0 / measure.times }
        }
    }
    private func save() async throws {
        var input: [String: Any] = ["name": name, "unit": measure.unit, "amount": (amount ?? 0) * measure.times, "lowAt": (low ?? 0) * measure.times]
        if let item { input["itemId"] = item.id }
        if let price { input["pricePence"] = pence(price) }
        if let pack { input["priceAmount"] = pack * measure.times }
        try await session.run("save_stock_item", input)
    }
}

private struct RecipeForm: View {
    struct Part: Identifiable {
        let id = UUID()
        var name = "", amount: Double?, measure = Measure.g
        init() {}
        init(_ item: RecipeItem) { name = item.name; measure = .of(item.amount, item.unit); amount = item.amount / measure.times }
    }
    @Environment(Session.self) private var session
    let recipe: Recipe
    @State private var portions = 10
    @State private var parts: [Part] = []
    @State private var drafted = false
    @State private var filled = false
    @State private var problem: String?

    var body: some View {
        FormSheet(title: recipe.name, save: "Save recipe", ready: !parts.isEmpty && parts.allSatisfy { !$0.name.trimmingCharacters(in: .whitespaces).isEmpty && ($0.amount ?? 0) > 0 }, work: save) {
            Section {
                Stepper("Makes \(portions) portions", value: $portions, in: 1...1000)
                ActionButton(title: "Suggest a recipe", problem: $problem) {
                    let draft: RecipeDraft = try await session.call("draft_recipe", ["dishId": recipe.dishId, "portions": portions])
                    parts = draft.items.map(Part.init); drafted = true
                }
            } footer: { Text(drafted ? "These amounts are estimates. Check each one before you save." : "Claude, an AI service, suggests amounts from this dish's name, description and ingredients.") }
            Section {
                ForEach($parts) { $part in
                    HStack {
                        TextField("Name", text: $part.name)
                        TextField("Amount", value: $part.amount, format: .number).keyboardType(.decimalPad).multilineTextAlignment(.trailing).frame(width: 70)
                        Picker("Unit", selection: $part.measure) { ForEach(Measure.allCases) { Text($0.rawValue).tag($0) } }.labelsHidden()
                    }
                }.onDelete { parts.remove(atOffsets: $0) }
                Button("Add an ingredient", systemImage: "plus") { parts.append(Part()) }
            } header: { Text("Ingredients") } footer: { Text("If this adds something new, update the dish's ingredients and allergens too. Buyers rely on them.") }
        }
        .failure($problem)
        .onAppear { if !filled { filled = true; portions = recipe.portions ?? 10; parts = recipe.items.map(Part.init) } }
    }
    private func save() async throws {
        let items = parts.map { ["name": $0.name.trimmingCharacters(in: .whitespaces), "unit": $0.measure.unit, "amount": ($0.amount ?? 0) * $0.measure.times] as [String: Any] }
        try await session.run("save_recipe", ["dishId": recipe.dishId, "portions": portions, "items": items])
    }
}

private struct PartyView: View {
    @Environment(Session.self) private var session
    let recipes: [Recipe]
    @State private var wanted: [String: Int] = [:]
    @State private var made: Estimate?
    @State private var problem: String?

    var body: some View {
        Form {
            Section("How many portions of each?") {
                ForEach(recipes) { recipe in
                    LabeledContent(recipe.name) {
                        TextField("0", value: Binding(get: { wanted[recipe.id] }, set: { wanted[recipe.id] = $0; made = nil }), format: .number).multilineTextAlignment(.trailing).keyboardType(.numberPad).accessibilityLabel(recipe.name)
                    }
                }
                ActionButton(title: "Work it out", problem: $problem) {
                    made = try await session.call("estimate_order", ["dishes": wanted.filter { $0.value > 0 }.map { ["dishId": $0.key, "portions": $0.value] as [String: Any] }])
                }.disabled(!wanted.values.contains { $0 > 0 })
            }
            if let made {
                Section {
                    LabeledContent("Menu price", value: pounds(made.menuPence))
                    LabeledContent("Ingredients cost", value: made.costPence.map(pounds) ?? "Not known yet")
                    LabeledContent("You need to spend", value: made.buyPence.map(pounds) ?? "Not known yet")
                    if !made.withoutRecipe.isEmpty { Text("No recipe yet: \(made.withoutRecipe.joined(separator: ", "))") }
                    if !made.withoutPrice.isEmpty { Text("No pack price yet: \(made.withoutPrice.joined(separator: ", "))") }
                } header: { Text("Money") } footer: { Text("Estimates only. Gas, packaging and your time are not included.") }
                list("Buy", made.items.filter { $0.buy > 0 })
                list("Already have enough", made.items.filter { $0.buy <= 0 })
            }
        }.onPeach()
        .navigationTitle("Plan a party order").failure($problem)
    }
    @ViewBuilder private func list(_ title: String, _ items: [Estimate.Item]) -> some View {
        if !items.isEmpty { Section(title) { ForEach(items, id: \.name) { LabeledContent($0.name, value: measured($0.buy > 0 ? $0.buy : $0.needed, $0.unit)) } } }
    }
}
