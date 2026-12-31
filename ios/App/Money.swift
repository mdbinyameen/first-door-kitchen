import SwiftUI

nonisolated struct Bill: Codable, Sendable {
    struct Line: Codable, Hashable, Sendable { var name: String, unit: String, amount: Double?, pricePence: Int, forCooking: Bool }
    var shop: String?
    var day: String?
    var items: [Line]
    var totalPence: Int?
    var addsUp: Bool?
}
nonisolated struct Money: Codable, Sendable {
    struct Dish: Codable, Hashable, Sendable { var name: String, portions: Int, salesPence: Int, ingredientsPence: Int? }
    struct Cost: Codable, Identifiable, Hashable, Sendable { var id: String, day: String, kind: String, note: String, pence: Int }
    var month: String, orderCount: Int, salesPence: Int, commissionPence: Int, costsPence: Int, profitPence: Int, dishes: [Dish], costs: [Cost]
}

/// Days as the server writes them, such as 2027-01-31, always on the UK calendar.
private enum Day {
    static let style = Date.ISO8601FormatStyle(timeZone: TimeZone(identifier: "Europe/London")!).year().month().day()
    static func text(_ date: Date) -> String { date.formatted(style) }
    static func date(_ text: String?) -> Date? { text.flatMap { try? Date($0, strategy: style) } }
}

struct MoneyView: View {
    @Environment(Session.self) private var session
    @State private var back = 0
    @State private var money: Money?
    @State private var problem: String?
    @State private var sheet: Sheet?
    enum Sheet: Identifiable { case bill, cost; var id: Self { self } }
    private var date: Date { Calendar.current.date(byAdding: .month, value: -back, to: .now)! }

    var body: some View {
        List {
            if let money {
                Section {
                    LabeledContent("Sales, \(money.orderCount) \(money.orderCount == 1 ? "order" : "orders")", value: pounds(money.salesPence))
                    LabeledContent("Commission", value: pounds(-money.commissionPence))
                    LabeledContent("Your costs", value: pounds(-money.costsPence))
                    LabeledContent(money.profitPence < 0 ? "Loss" : "Profit", value: pounds(money.profitPence)).font(.title3.bold())
                } header: { Text(date, format: .dateTime.month(.wide).year()) } footer: { Text("Before tax and Stripe's card fees.") }
                Section { Button("Scan a bill", systemImage: "doc.viewfinder") { sheet = .bill }; Button("Add a cost", systemImage: "plus") { sheet = .cost } }
                if !money.dishes.isEmpty {
                    Section("By dish") {
                        ForEach(money.dishes, id: \.self) { dish in
                            LabeledContent { Text(pounds(dish.salesPence)) } label: {
                                Text("\(dish.portions) × \(dish.name)")
                                Text(dish.ingredientsPence.map { "Ingredients about \(pounds($0))" } ?? "Add its recipe and pack prices to see the cost")
                            }
                        }
                    }
                }
                if !money.costs.isEmpty {
                    Section("Costs") {
                        ForEach(money.costs) { cost in
                            LabeledContent { Text(pounds(cost.pence)) } label: {
                                Text(cost.note.isEmpty ? cost.kind.capitalizedFirst : cost.note)
                                Text("\(Day.date(cost.day)?.formatted(.dateTime.day().month()) ?? cost.day), \(cost.kind)")
                            }
                        }.onDelete { places in
                            let gone = places.map { money.costs[$0].id }
                            Task { do { for id in gone { try await session.run("remove_cost", ["costId": id]) } } catch { problem = error.localizedDescription }; await load() }
                        }
                    }
                }
            }
        }.onPeach()
        .overlay { if money == nil { ProgressView() } }
        .navigationTitle("Money")
        .toolbar {
            Button("Earlier month", systemImage: "chevron.left") { back += 1 }
            Button("Later month", systemImage: "chevron.right") { back -= 1 }.disabled(back == 0)
        }
        .task(id: back) { await load() }.refreshable { await load() }
        .sheet(item: $sheet, onDismiss: { Task { await load() } }) { if $0 == .bill { BillForm() } else { CostForm() } }
        .failure($problem)
    }
    private func load() async {
        do { money = try await session.call("get_money", ["month": String(Day.text(date).prefix(7))]) } catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }
}

private struct CostForm: View {
    @Environment(Session.self) private var session
    @State private var kind = "gas"
    @State private var cost: Double?
    @State private var day = Date.now
    @State private var note = ""
    var body: some View {
        FormSheet(title: "Add a cost", save: "Save", ready: (cost ?? 0) > 0, work: {
            try await session.run("add_cost", ["day": Day.text(day), "kind": kind, "note": note, "pence": pence(cost ?? 0)])
        }) {
            Picker("Type", selection: $kind) { ForEach(["gas", "packaging", "travel", "groceries", "other"], id: \.self) { Text($0.capitalizedFirst) } }
            LabeledContent("Cost") { TextField("£", value: $cost, format: .currency(code: "GBP")).multilineTextAlignment(.trailing).keyboardType(.decimalPad) }
            DatePicker("Date", selection: $day, in: ...Date.now, displayedComponents: .date)
            TextField("Note, if you like", text: $note)
        }
    }
}

private struct BillForm: View {
    struct Line: Identifiable {
        let id = UUID()
        var name: String, amount: Double?, measure: Measure, price: Double
        init(_ line: Bill.Line) {
            name = line.name; measure = .of(line.amount ?? 0, line.unit); price = Double(line.pricePence) / 100
            let times = measure.times; amount = line.amount.map { $0 / times }
        }
    }
    @Environment(Session.self) private var session
    @State private var photo: Data?
    @State private var bill: Bill?
    @State private var lines: [Line] = []
    @State private var shop = ""
    @State private var day = Date.now
    @State private var problem: String?

    var body: some View {
        FormSheet(title: "Scan a bill", save: "Add to stock and costs", ready: !lines.isEmpty && lines.allSatisfy { !$0.name.trimmingCharacters(in: .whitespaces).isEmpty && ($0.amount ?? 0) > 0 && $0.price > 0 }, work: save) {
            PhotoField(title: "Photo of the bill", current: nil, jpeg: $photo, polish: false)
            Section { ActionButton(title: "Read the bill", problem: $problem, work: read).disabled(photo == nil) } footer: {
                Text("Cover any names or card numbers first. The photo goes to Claude, an AI service, to be read. We don't keep it.")
            }
            if let bill {
                Section {
                    if bill.addsUp == false { Label("The lines don't add up to the bill's total of \(pounds(bill.totalPence ?? 0)). Check for a missed or wrong line.", systemImage: "exclamationmark.triangle.fill").bold() }
                    TextField("Shop", text: $shop)
                    DatePicker("Date", selection: $day, in: ...Date.now, displayedComponents: .date)
                }
                Section {
                    ForEach($lines) { $line in
                        VStack {
                            TextField("Name", text: $line.name)
                            HStack {
                                TextField("How much?", value: $line.amount, format: .number).keyboardType(.decimalPad).frame(width: 90)
                                Picker("Unit", selection: $line.measure) { ForEach(Measure.allCases) { Text($0.rawValue).tag($0) } }.labelsHidden()
                                Spacer()
                                TextField("Paid", value: $line.price, format: .currency(code: "GBP")).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                            }
                        }
                    }.onDelete { lines.remove(atOffsets: $0) }
                } header: { Text("Check each line") } footer: {
                    let home = bill.items.filter { !$0.forCooking }.map(\.name)
                    if !home.isEmpty { Text("Left out: \(home.joined(separator: ", "))") }
                }
            }
        }
        .failure($problem)
    }
    private func read() async throws {
        guard let photo else { return }
        let made: Bill = try await session.call("read_bill", ["photo": photo.base64EncodedString()])
        bill = made; shop = made.shop ?? ""; day = min(Day.date(made.day) ?? .now, .now); lines = made.items.filter(\.forCooking).map(Line.init)
    }
    private func save() async throws {
        let items = lines.map { ["name": $0.name.trimmingCharacters(in: .whitespaces), "unit": $0.measure.unit, "amount": ($0.amount ?? 0) * $0.measure.times, "pricePence": pence($0.price)] as [String: Any] }
        try await session.run("save_bill", ["day": Day.text(day), "shop": shop, "items": items])
    }
}
