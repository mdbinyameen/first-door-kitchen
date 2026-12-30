import CoreLocation
import MapKit
import SwiftUI

struct BrowseView: View {
    @Environment(Session.self) private var session
    @AppStorage("postcode") private var postcode = ""
    @State private var typed = ""
    @State private var query = ""
    @State private var deliveryOnly = false
    @State private var avoid: Set<String> = []
    @State private var type: FoodType?
    @State private var diets: Set<String> = []
    @State private var kitchens: [Kitchen]?
    @State private var nextOffset: Int?
    @State private var onMap = false
    @State private var problem: String?
    @State private var path: [String] = []

    private struct Search: Equatable { var postcode: String, query: String, deliveryOnly: Bool, avoid: Set<String>, type: FoodType?, diets: Set<String> }

    private var search: Search { Search(postcode: postcode, query: query, deliveryOnly: deliveryOnly, avoid: avoid, type: type, diets: diets) }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if postcode.isEmpty { welcome } else { VStack(spacing: 0) { choices; if onMap { map } else { list } } }
            }
            .navigationTitle(postcode.isEmpty ? "" : "Near \(postcode)")
            .navigationDestination(for: String.self) { KitchenView(kitchenId: $0) }
            .toolbar {
                if !postcode.isEmpty {
                    Button(onMap ? "List" : "Map", systemImage: onMap ? "list.bullet" : "map") { onMap.toggle() }
                    Menu("Filters", systemImage: avoid.isEmpty && !deliveryOnly ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill") {
                        Toggle("Delivers to me", isOn: $deliveryOnly)
                        Menu("Avoid allergens") {
                            ForEach(Allergens.names, id: \.self) { name in
                                Toggle(name.capitalized, isOn: Binding(get: { avoid.contains(name) }, set: { if $0 { avoid.insert(name) } else { avoid.remove(name) } }))
                            }
                        }
                        Button("Change postcode") { typed = ""; kitchens = nil; postcode = "" }
                    }
                }
            }
            .task(id: search) {
                try? await Task.sleep(for: .milliseconds(300))
                if !Task.isCancelled { await load() }
            }
            .failure($problem)
        }
    }

    private var welcome: some View {
        VStack(alignment: .leading, spacing: 20) {
            HStack(spacing: 8) { ForEach(FoodType.allCases) { FoodPicture(url: nil, type: $0.rawValue).aspectRatio(1, contentMode: .fit) } }
            Text("Home-cooked food from around the corner").font(.largeTitle.bold())
            Text("Order meals, bakes, cakes, chaat and party food from registered home cooks near you.")
            TextField("Your postcode", text: $typed).textFieldStyle(.roundedBorder).textContentType(.postalCode)
                .textInputAutocapitalization(.characters).autocorrectionDisabled().submitLabel(.search).onSubmit(start)
            Button(action: start) { Text("Find kitchens").frame(maxWidth: .infinity) }.buttonStyle(.borderedProminent).controlSize(.large)
                .disabled(typed.trimmingCharacters(in: .whitespaces).isEmpty)
        }.padding(24)
    }
    private func start() { postcode = typed.trimmingCharacters(in: .whitespaces).uppercased() }

    private var choices: some View {
        VStack(spacing: 8) {
            row { ForEach(FoodType.allCases) { option in chip("\(option.emoji) \(option.label)", type == option) { type = type == option ? nil : option } } }
            row { ForEach(Diet.names, id: \.self) { name in chip(name.capitalized, diets.contains(name)) { diets.formSymmetricDifference([name]) } } }
        }.padding(.vertical, 8)
    }
    private func row(@ViewBuilder _ chips: () -> some View) -> some View {
        ScrollView(.horizontal, showsIndicators: false) { HStack(spacing: 8, content: chips).padding(.horizontal) }
    }
    private func chip(_ label: String, _ on: Bool, _ tap: @escaping () -> Void) -> some View {
        Toggle(label, isOn: Binding(get: { on }, set: { _ in tap() })).toggleStyle(.button).buttonStyle(.bordered).buttonBorderShape(.capsule)
    }

    private var list: some View {
        List {
            ForEach(kitchens ?? []) { kitchen in
                NavigationLink(value: kitchen.id) {
                    VStack(alignment: .leading, spacing: 10) {
                        let photos = kitchen.dishes.filter { $0.photoUrl != nil }.prefix(3)
                        if !photos.isEmpty { HStack(spacing: 6) { ForEach(photos) { FoodPicture(url: $0.smallPhotoUrl).frame(height: 110) } } }
                        HStack(alignment: .top, spacing: 14) {
                            FoodPicture(url: kitchen.smallPhotoUrl, type: kitchen.dishes.first?.category).frame(width: 60, height: 60)
                            VStack(alignment: .leading, spacing: 4) {
                            Text(kitchen.name).font(.title3.weight(.semibold))
                            Text(kitchen.dishes.prefix(3).map(\.name).joined(separator: ", ")).lineLimit(2)
                            Text(kitchen.practical).font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                    }.padding(.vertical, 6)
                }
            }
            if let nextOffset { ActionButton(title: "Show more kitchens", problem: $problem) { await load(from: nextOffset) } }
        }
        .listStyle(.plain)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Dish, cuisine or kitchen")
        .refreshable { await load() }
        .overlay {
            if kitchens == nil { ProgressView() }
            else if kitchens!.isEmpty { ContentUnavailableView("No kitchens match yet", systemImage: "fork.knife", description: Text("Try another dish, fewer filters or a nearby postcode.")) }
        }
    }

    private var map: some View {
        Map {
            ForEach(kitchens ?? []) { kitchen in
                let area = CLLocationCoordinate2D(latitude: kitchen.approximateLocation.lat, longitude: kitchen.approximateLocation.lng)
                MapCircle(center: area, radius: 600).foregroundStyle(Color.doorBlue.opacity(0.15))
                Annotation(kitchen.name, coordinate: area) {
                    Button { path.append(kitchen.id) } label: { FoodPicture(url: kitchen.smallPhotoUrl, type: kitchen.dishes.first?.category).frame(width: 44, height: 44).contentShape(.rect) }
                        .accessibilityLabel(kitchen.name)
                }
            }
        }.safeAreaInset(edge: .bottom) { Text("Areas are approximate. You get the address once your order is accepted.").font(.footnote).padding(10).background(.regularMaterial) }
    }

    private func load(from offset: Int = 0) async {
        let asked = search
        guard !postcode.isEmpty else { return }
        do {
            var input: [String: Any] = ["offset": offset, "postcode": postcode, "query": query, "deliveryOnly": deliveryOnly, "avoidAllergens": Array(avoid), "diets": Array(diets)]
            if let type { input["category"] = type.rawValue }
            let found: KitchenList = try await session.call("search_kitchens", input)
            guard asked == search else { return } // the filters changed while this loaded
            let shown = offset == 0 ? [] : kitchens ?? []
            kitchens = shown + found.kitchens.filter { new in !shown.contains { $0.id == new.id } }
            nextOffset = found.nextOffset
        } catch is CancellationError {} catch let error as URLError where error.code == .cancelled {} catch {
            problem = error.localizedDescription
            if kitchens == nil { typed = postcode; postcode = "" }
        }
    }
}

extension Kitchen {
    var practical: String {
        let parts = [distanceKm.map { "\($0.formatted()) km" }, offersDelivery ? "Pickup or delivery" : "Pickup only", rating.map { "\($0.formatted(.number.precision(.fractionLength(1)))) from \(reviewCount) reviews" }]
        return parts.compactMap(\.self).joined(separator: ", ")
    }
    var days: String {
        let names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
        return [1, 2, 3, 4, 5, 6, 0].filter(openDays.contains).map { names[$0] }.joined(separator: ", ")
    }
    /// The first moment this kitchen can take an order, in UK time.
    func firstSlot(after now: Date = .now) -> Date? { slot(onOrAfter: now.addingTimeInterval(Double(noticeHours) * 3600 + 300)) }
    private func slot(onOrAfter earliest: Date) -> Date? {
        var uk = Calendar(identifier: .gregorian); uk.timeZone = TimeZone(identifier: "Europe/London")!
        func at(_ time: String, _ day: Date) -> Date {
            let parts = time.split(separator: ":").compactMap { Int($0) }
            return uk.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: day)!
        }
        for offset in 0..<60 {
            let day = uk.date(byAdding: .day, value: offset, to: earliest)!
            guard openDays.contains(uk.component(.weekday, from: day) - 1) else { continue }
            let start = max(at(openFrom, day), offset == 0 ? earliest : .distantPast)
            if start <= at(openTo, day) { return start }
        }
        return nil
    }
}

struct KitchenView: View {
    @Environment(Session.self) private var session
    let kitchenId: String
    @State private var kitchen: Kitchen?
    @State private var basket: [String: Int] = [:]
    @State private var checkingOut = false
    @State private var problem: String?
    @State private var reporting = false
    @State private var report = ""

    var body: some View {
        List {
            if let kitchen {
                Section {
                    HStack(spacing: 16) {
                        FoodPicture(url: kitchen.smallPhotoUrl, type: kitchen.dishes.first?.category).frame(width: 96, height: 96)
                        VStack(alignment: .leading, spacing: 6) {
                            Text(kitchen.name).font(.title.bold())
                            Text(kitchen.cuisine)
                        }
                    }
                    Text(kitchen.about)
                    Text("Open \(kitchen.days), \(kitchen.openFrom) to \(kitchen.openTo). Order \(kitchen.noticeHours) hours ahead.")
                    Text(kitchen.offersDelivery ? "Pickup, or delivery for \(pounds(kitchen.deliveryFeePence))." : "Pickup only, around \(kitchen.area).")
                    if session.signedIn {
                        ActionButton(title: kitchen.following ? "Unfollow" : "Follow for last calls", problem: $problem) {
                            try await session.run("follow_kitchen", ["kitchenId": kitchenId, "follow": !kitchen.following]); await load()
                        }
                    }
                }
                Section("Menu") { ForEach(kitchen.dishes) { DishRow(dish: $0, count: count($0.id)) } }
                if let reviews = kitchen.reviews, !reviews.isEmpty {
                    Section("Reviews") { ForEach(reviews.indices, id: \.self) { i in
                        VStack(alignment: .leading) { Text("\(reviews[i].rating) out of 5").font(.headline); if !reviews[i].comment.isEmpty { Text(reviews[i].comment) } }
                    } }
                }
                Section {
                    if session.signedIn { Button("Report a problem", role: .destructive) { reporting = true } }
                } footer: { Text("The seller has provided registration, hygiene and insurance references. Allergen answers come from the seller, and home kitchens carry a cross-contamination risk.") }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .overlay { if kitchen == nil { ProgressView() } }
        .safeAreaInset(edge: .bottom) {
            if let kitchen, !basket.isEmpty {
                Button { checkingOut = true } label: { Text("Choose a time, \(pounds(subtotal(kitchen)))").frame(maxWidth: .infinity) }
                    .buttonStyle(.borderedProminent).controlSize(.large).padding()
            }
        }
        .sheet(isPresented: $checkingOut) { if let kitchen { SignedIn("Sign in to order") { CheckoutView(kitchen: kitchen, basket: $basket) } } }
        .alert("Report this kitchen", isPresented: $reporting) {
            TextField("What happened?", text: $report)
            Button("Send report") { Task { do { try await session.run("report_kitchen", ["kitchenId": kitchenId, "reason": report]); report = "" } catch { problem = error.localizedDescription } } }
            Button("Cancel", role: .cancel) {}
        }
        .task { await load() }
        .failure($problem)
    }
    private func count(_ dishId: String) -> Binding<Int> { Binding(get: { basket[dishId] ?? 0 }, set: { basket[dishId] = $0 == 0 ? nil : $0 }) }
    private func subtotal(_ k: Kitchen) -> Int { k.dishes.reduce(0) { $0 + $1.pricePence * (basket[$1.id] ?? 0) } }
    private func load() async {
        do { kitchen = try await session.call("get_kitchen", ["kitchenId": kitchenId]) } catch is CancellationError {} catch { problem = error.localizedDescription }
    }
}

private struct DishRow: View {
    let dish: Dish
    @Binding var count: Int
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if dish.photoUrl != nil { FoodPicture(url: dish.photoUrl).frame(height: 190) }
            HStack { Text(dish.name).font(.headline); Spacer(); Text(pounds(dish.pricePence)).monospacedDigit() }
            Text(dish.description)
            if !dish.diets.isEmpty { Label(dish.dietText, systemImage: "leaf").font(.subheadline.weight(.medium)) }
            Text("Ingredients: \(dish.ingredients)").font(.subheadline).foregroundStyle(.secondary)
            Text(Allergens.summary(dish.allergens, detail: dish.allergenDetail)).font(.subheadline.weight(.medium))
            Stepper(count == 0 ? "Add" : "\(count) in basket", value: $count, in: 0...dish.portionsPerDay)
        }.padding(.vertical, 4)
    }
}

struct CheckoutView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    let kitchen: Kitchen
    @Binding var basket: [String: Int]
    @State private var delivery = false
    @State private var payWith = "online"
    @State private var due = Date.now
    @State private var address = ""
    @State private var postcode = UserDefaults.standard.string(forKey: "postcode") ?? ""
    @State private var allergy = ""
    @State private var note = ""
    @State private var payment: PaymentLink?
    @State private var problem: String?

    private var chosen: [Dish] { kitchen.dishes.filter { basket[$0.id] != nil } }
    private var total: Int { chosen.reduce(0) { $0 + $1.pricePence * basket[$1.id]! } + (delivery ? kitchen.deliveryFeePence : 0) }

    private var ways: [String] { kitchen.accepts.filter { $0 == "online" || total <= kitchen.payInPersonUpToPence } }

    var body: some View {
        NavigationStack {
            Form {
                Section("Your food") {
                    ForEach(chosen) { dish in
                        VStack(alignment: .leading) {
                            Text("\(basket[dish.id]!) × \(dish.name)")
                            Text(Allergens.summary(dish.allergens, detail: dish.allergenDetail)).font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
                Section {
                    if kitchen.offersDelivery { Picker("How", selection: $delivery) { Text("Pickup").tag(false); Text("Delivery").tag(true) }.pickerStyle(.segmented) }
                    DatePicker("When", selection: $due, in: Date.now...)
                    if delivery { TextField("Address", text: $address).textContentType(.streetAddressLine1); TextField("Postcode", text: $postcode).textContentType(.postalCode) }
                } footer: { Text("\(kitchen.days), \(kitchen.openFrom) to \(kitchen.openTo) UK time, with \(kitchen.noticeHours) hours' notice.") }
                Section {
                    TextField("Any allergies?", text: $allergy, axis: .vertical)
                    TextField("Note for the cook", text: $note, axis: .vertical)
                } footer: { Text("The cook must confirm they can meet your allergies before accepting. Home kitchens carry a cross-contamination risk.") }
                Section {
                    LabeledContent("Total", value: pounds(total)).font(.headline)
                    if ways.isEmpty { Text("This kitchen can't take this order right now.") }
                    else {
                        Picker("Pay", selection: $payWith) { ForEach(ways, id: \.self) { Text(["online": "Online now", "cash": "In cash to the seller"][$0] ?? "By card to the seller").tag($0) } }
                        ActionButton(title: payWith == "online" ? "Continue to payment" : "Continue", problem: $problem, work: place)
                    }
                }
            }
            .environment(\.timeZone, TimeZone(identifier: "Europe/London")!)
            .navigationTitle("Checkout").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close") { dismiss() } }
            .onAppear { due = kitchen.firstSlot() ?? .now }
            .onChange(of: ways, initial: true) { if !ways.contains(payWith) { payWith = ways.first ?? "online" } }
            .sheet(item: $payment, onDismiss: { basket = [:]; dismiss() }) { SafariView(url: $0.url).ignoresSafeArea() }
            .failure($problem)
        }
    }
    private func place() async throws {
        var input: [String: Any] = [
            "kitchenId": kitchen.id, "items": chosen.map { ["dishId": $0.id, "quantity": basket[$0.id]!] as [String: Any] },
            "fulfilment": delivery ? "delivery" : "pickup", "payWith": payWith, "dueAt": due.ISO8601Format(),
        ]
        if delivery { input["deliveryAddress"] = address; input["deliveryPostcode"] = postcode }
        if !allergy.trimmingCharacters(in: .whitespaces).isEmpty { input["allergyNote"] = allergy }
        if !note.trimmingCharacters(in: .whitespaces).isEmpty { input["note"] = note }
        payment = PaymentLink(try await session.call("place_order", input))
    }
}
