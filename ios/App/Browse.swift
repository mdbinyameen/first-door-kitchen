import CoreLocation
import MapKit
import SwiftUI

struct FoodFilter: Equatable {
    enum Method { case any, delivery, ready }
    var method = Method.any
    private(set) var day: Date?
    mutating func select(_ method: Method) {
        self.method = method
        if method == .ready { day = nil }
    }
    mutating func choose(_ date: Date?) {
        day = date
        if date != nil && method == .ready { method = .any }
    }
}

struct BrowseView: View {
    @Environment(Session.self) private var session
    @AppStorage("postcode") private var postcode = ""
    @AppStorage("nearMe") private var nearMe = false
    @State private var here: Point?
    @State private var typed = ""
    @State private var query = ""
    @State private var filter = FoodFilter()
    @State private var pickingDay = false
    @State private var chosen = Date.now
    private var deliveryOnly: Bool { filter.method == .delivery }
    private var readyNow: Bool { filter.method == .ready }
    @State private var favourites = false
    @State private var avoid: Set<String> = []
    @State private var type: FoodType?
    @State private var diets: Set<String> = []
    @State private var kitchens: [Kitchen]?
    @State private var nextOffset: Int?
    @State private var onMap = false
    @State private var problem: String?
    @State private var path: [String] = []

    private struct Search: Equatable { var nearMe: Bool, postcode: String, query: String, filter: FoodFilter, favourites: Bool, avoid: Set<String>, type: FoodType?, diets: Set<String> }

    private var search: Search { Search(nearMe: nearMe, postcode: postcode, query: query, filter: filter, favourites: favourites && session.signedIn, avoid: avoid, type: type, diets: diets) }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if !placed { welcome } else { VStack(spacing: 0) { choices; if onMap { map } else { list } }.background(Color.peach) }
            }
            .toolbarBackground(placed ? Color.turmeric : .clear, for: .navigationBar).toolbarBackground(placed ? .visible : .hidden, for: .navigationBar)
            .basketBar()
            .navigationTitle(nearMe ? "Near you" : placed ? "Near \(postcode)" : "")
            .navigationDestination(for: String.self) { KitchenView(kitchenId: $0, preferredDay: filter.day) }
            .topIcons()
            .toolbar {
                if placed { ToolbarItemGroup(placement: .topBarLeading) {
                    Button(onMap ? "List" : "Map", systemImage: onMap ? "list.bullet" : "map") { onMap.toggle() }
                    Menu("Filters", systemImage: avoid.isEmpty && !deliveryOnly ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill") {
                        Toggle("Delivers to me", isOn: Binding(get: { deliveryOnly }, set: { filter.select($0 ? .delivery : .any) }))
                        Menu("Avoid allergens") {
                            ForEach(Allergens.names, id: \.self) { name in
                                Toggle(name.capitalized, isOn: Binding(get: { avoid.contains(name) }, set: { if $0 { avoid.insert(name) } else { avoid.remove(name) } }))
                            }
                        }
                        Button("Change area") { typed = ""; kitchens = nil; here = nil; nearMe = false; postcode = "" }
                    }
                } }
            }
            .sheet(isPresented: $pickingDay) {
                NavigationStack {
                    Form {
                        DatePicker("Order for", selection: $chosen, in: UKDay.start(0)...UKDay.start(90), displayedComponents: .date)
                            .datePickerStyle(.graphical).environment(\.timeZone, UKDay.zone)
                        Button("Show kitchens for this day") { filter.choose(chosen); pickingDay = false }
                        Button("Any day") { filter.choose(nil); pickingDay = false }
                    }.onPeach().navigationTitle("Choose a day")
                }
            }
            .task(id: search) {
                try? await Task.sleep(for: .milliseconds(300))
                if !Task.isCancelled { await load() }
            }
            .failure($problem)
        }
    }

    private var placed: Bool { nearMe || !postcode.isEmpty }

    private var welcome: some View {
        ScrollView { VStack(alignment: .leading, spacing: 0) {
            table
            VStack(alignment: .leading, spacing: 16) {
            Text("Home-cooked food from around the corner").font(.heading(34, .largeTitle)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            Text("Order meals, bakes, cakes, chaat and party food from registered home cooks near you.")
            ActionButton(title: "Use my location", problem: $problem) { here = try await Here.find(); nearMe = true }.mainButton()
            Text("Or enter a postcode").foregroundStyle(.secondary)
            TextField("Your postcode", text: $typed).textFieldStyle(.roundedBorder).textContentType(.postalCode)
                .textInputAutocapitalization(.characters).autocorrectionDisabled().submitLabel(.search).onSubmit(start)
            Button(action: start) { Text("Find kitchens").frame(maxWidth: .infinity) }.buttonStyle(.bordered).controlSize(.large)
                .disabled(typed.trimmingCharacters(in: .whitespaces).isEmpty)
            }.padding(24)
        } }.ignoresSafeArea(edges: .top).background(Color.peach)
    }
    /// The first thing a new buyer sees: a table of food, drawn, because no seller's photo belongs here.
    private var table: some View {
        Color.turmeric.frame(height: 380)
            .overlay(alignment: .topTrailing) { dish(.meals, 300).offset(x: 70, y: 0) }
            .overlay(alignment: .topLeading) { dish(.chaat, 190).offset(x: -50, y: 70) }
            .overlay(alignment: .bottomLeading) { dish(.cakes, 140).offset(x: 28, y: 6) }
            .overlay(alignment: .bottomTrailing) { dish(.bakery, 150).offset(x: -24, y: 20) }
            .clipped().accessibilityHidden(true)
    }
    private func dish(_ type: FoodType, _ size: CGFloat) -> some View { Image(type.picture).resizable().scaledToFit().frame(width: size, height: size) }
    private func start() { postcode = typed.trimmingCharacters(in: .whitespaces).uppercased() }

    private var choices: some View {
        VStack(spacing: 8) {
            HStack(spacing: 0) { ForEach(FoodType.allCases) { option in
                let on = type == option
                Button { type = on ? nil : option } label: {
                    VStack(spacing: 4) {
                        dish(option, 56).padding(4).background(on ? Color.beetroot : .clear, in: .circle)
                        Text(option.short).font(.footnote.weight(on ? .bold : .medium)).foregroundStyle(on ? Color.beetroot : .primary)
                    }.frame(maxWidth: .infinity).contentShape(.rect)
                }.buttonStyle(.plain).accessibilityLabel(option.label).accessibilityAddTraits(on ? .isSelected : [])
            } }.padding(.horizontal, 12)
            row {
                chip("Ready now · pickup", readyNow) { filter.select(readyNow ? .any : .ready) }
                chip("Delivery", deliveryOnly) { filter.select(deliveryOnly ? .any : .delivery) }
                chip(filter.day.map(UKDay.label) ?? "Any day", filter.day != nil) { chosen = filter.day ?? .now; pickingDay = true }
                if session.signedIn { chip("Favourites", favourites) { favourites.toggle() } }
                ForEach(Diet.names, id: \.self) { name in chip(name.capitalized, diets.contains(name)) { diets.formSymmetricDifference([name]) } }
            }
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
                        FoodPicture(url: kitchen.bannerUrl, type: kitchen.dishes.first?.category, corner: 24).frame(height: 170)
                        Text(kitchen.name).font(.heading(20, .title3))
                        Text(kitchen.dishes.prefix(3).map(\.name).joined(separator: ", ")).lineLimit(1).foregroundStyle(.secondary)
                        if let dish = kitchen.dishes.first(where: { $0.bag != nil }), let bag = dish.bag { Text("Ready now: \(dish.name), \(pounds(dish.pricePence)). Collect \(bag.times)").font(.subheadline.weight(.medium)).foregroundStyle(Color.beetroot) }
                        KitchenFacts(kitchen: kitchen, all: false)
                    }.padding(.vertical, 6)
                }.navigationLinkIndicatorVisibility(.hidden).listRowBackground(Color.peach).listRowSeparator(.hidden)
            }
            if let nextOffset { ActionButton(title: "Show more kitchens", problem: $problem) { await load(from: nextOffset) } }
        }
        .listStyle(.plain).onPeach()
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Dish, cuisine or kitchen")
        .refreshable { here = nil; await load() }
        .overlay { emptyResults }
    }

    @ViewBuilder private var emptyResults: some View {
        if kitchens == nil { ProgressView() }
        else if kitchens?.isEmpty == true {
            ContentUnavailableView {
                Label(readyNow ? "No food ready for pickup" : search.favourites ? "No favourites match" : "No kitchens match", systemImage: "fork.knife")
            } description: {
                Text(search.favourites ? "Tap the heart on a kitchen to save it here." : "Try another day, dish or area.")
            } actions: {
                Button(avoid.isEmpty ? "Clear search and filters" : "Reset search, keep allergen filters") {
                    filter = FoodFilter(); type = nil; diets = []; query = ""; favourites = false
                }
                Button("Change area") { typed = postcode; kitchens = nil; here = nil; nearMe = false; postcode = "" }
            }.background(Color.peach)
        }
    }

    private var map: some View {
        Map {
            ForEach(kitchens ?? []) { kitchen in
                let area = CLLocationCoordinate2D(latitude: kitchen.approximateLocation.lat, longitude: kitchen.approximateLocation.lng)
                MapCircle(center: area, radius: 600).foregroundStyle(Color.beetroot.opacity(0.15))
                Annotation(kitchen.name, coordinate: area) {
                    Button { path.append(kitchen.id) } label: { FoodPicture(url: kitchen.smallPhotoUrl, type: kitchen.dishes.first?.category).frame(width: 44, height: 44).contentShape(.rect) }
                        .accessibilityLabel(kitchen.name)
                }
            }
        }.overlay { emptyResults }.safeAreaInset(edge: .bottom) { Text("Areas are approximate. You get the address once your order is accepted.").font(.footnote).padding(10).background(.regularMaterial) }
    }

    private func load(from offset: Int = 0) async {
        let asked = search
        guard placed else { return }
        do {
            if nearMe && here == nil { here = try await Here.find() }
            var input: [String: Any] = ["offset": offset, "query": query, "deliveryOnly": deliveryOnly, "readyNow": readyNow, "favourites": asked.favourites, "radiusKm": asked.favourites ? 50 : 8, "avoidAllergens": Array(avoid), "diets": Array(diets)]
            if nearMe, let here { input["lat"] = here.lat; input["lng"] = here.lng } else { input["postcode"] = postcode }
            if let day = asked.filter.day { input["day"] = UKDay.key(day) }
            if let type { input["category"] = type.rawValue }
            let found: KitchenList = try await session.call("search_kitchens", input)
            guard asked == search else { return } // the filters changed while this loaded
            let shown = offset == 0 ? [] : kitchens ?? []
            kitchens = shown + found.kitchens.filter { new in !shown.contains { $0.id == new.id } }
            nextOffset = found.nextOffset
        } catch is CancellationError {} catch let error as URLError where error.code == .cancelled {} catch {
            problem = error.localizedDescription
            if kitchens == nil { typed = postcode; nearMe = false; postcode = "" }
        }
    }
}

extension Kitchen {
    struct MenuSection: Identifiable { let id: String, dishes: [Dish] }
    /// The menu in parts, ready-now food first.
    var sections: [MenuSection] {
        ([MenuSection(id: "Ready now", dishes: dishes.filter { $0.bag != nil })]
            + FoodType.allCases.map { type in MenuSection(id: type.label, dishes: dishes.filter { $0.bag == nil && $0.category == type.rawValue }) }).filter { !$0.dishes.isEmpty }
    }
    /// A kitchen without its own picture shows its food instead.
    var bannerUrl: URL? { photoUrl ?? dishes.lazy.compactMap(\.photoUrl).first }
    var practical: String {
        let parts = [distanceKm.map { "\($0.formatted()) km" }, offersDelivery ? "Pickup or delivery" : "Pickup only", rating.map { "\($0.formatted(.number.precision(.fractionLength(1)))) from \(reviewCount) reviews" }]
        return parts.compactMap(\.self).joined(separator: ", ")
    }
    var days: String {
        let names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
        return [1, 2, 3, 4, 5, 6, 0].filter(openDays.contains).map { names[$0] }.joined(separator: ", ")
    }
    /// The first moment this kitchen can take an order, in UK time.
    func firstSlot(after now: Date = .now, preferredDay: Date? = nil) -> Date? {
        let earliest = now.addingTimeInterval(Double(noticeHours) * 3600 + 300)
        return slot(onOrAfter: max(earliest, preferredDay.map { UKDay.start(0, from: $0) } ?? earliest))
    }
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
    let preferredDay: Date?
    @State private var kitchen: Kitchen?
    @State private var replacing: Dish?
    @State private var onScreen: Set<String> = []
    @State private var tapped: String?
    @State private var pastTabs = false
    @State private var problem: String?
    @State private var reporting = false
    @State private var report = ""

    var body: some View {
        ScrollViewReader { reader in page(reader) }
    }
    /// Moves with scrolling. A tap wins until the next scroll, because a short last section may not reach the top.
    private func tabs(_ sections: [Kitchen.MenuSection], _ reader: ScrollViewProxy) -> some View {
        let current = tapped ?? sections.first { $0.dishes.contains { onScreen.contains($0.id) } }?.id ?? sections.first?.id
        return ScrollViewReader { row in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(sections) { section in
                        Button { tapped = section.id; withAnimation { reader.scrollTo(section.dishes[0].id, anchor: UnitPoint(x: 0, y: 0.12)) } } label: {
                            Text(section.id).fontWeight(.medium).padding(.horizontal, 14).frame(minHeight: 44)
                                .foregroundStyle(section.id == current ? Color.onBeetroot : .primary).background(section.id == current ? Color.beetroot : Color.deepPeach, in: .capsule)
                        }.buttonStyle(.plain).accessibilityAddTraits(section.id == current ? .isSelected : []).id(section.id)
                    }
                }.padding(.horizontal)
            }.onChange(of: current) { withAnimation { row.scrollTo(current) } }
        }.sensoryFeedback(.selection, trigger: tapped)
    }
    private func page(_ reader: ScrollViewProxy) -> some View {
        let sections = kitchen?.sections ?? []
        return List {
            if let kitchen {
                Section {
                    FoodPicture(url: kitchen.bannerUrl, type: kitchen.dishes.first?.category, corner: 0).frame(height: 240).listRowInsets(EdgeInsets()).listRowSeparator(.hidden)
                    HStack {
                        VStack(alignment: .leading, spacing: 4) { Text(kitchen.name).font(.heading(28, .title)); Text(kitchen.cuisine).foregroundStyle(.secondary) }
                        Spacer()
                        if session.signedIn {
                            Button(kitchen.following ? "Remove from favourites" : "Add to favourites and get alerts", systemImage: kitchen.following ? "heart.fill" : "heart") {
                                Task { do { try await session.run("follow_kitchen", ["kitchenId": kitchenId, "follow": !kitchen.following]); await load() } catch { problem = error.localizedDescription } }
                            }.labelStyle(.iconOnly).buttonStyle(.bordered).buttonBorderShape(.circle).controlSize(.large).sensoryFeedback(.selection, trigger: kitchen.following)
                        }
                    }
                    Text(kitchen.about)
                    KitchenFacts(kitchen: kitchen, all: true)
                    if let card = kitchen.stampCard { Label(card.progress, systemImage: "checkmark.seal").fontWeight(.medium) }
                    if let hygiene = kitchen.hygieneRating { Text("Food hygiene rating from the Food Standards Agency: \(hygiene)").fontWeight(.semibold).frame(maxWidth: .infinity, alignment: .leading).listRowBackground(Color.deepPeach) }
                }
                if sections.isEmpty { ContentUnavailableView("No dishes available", systemImage: "fork.knife", description: Text("Check back later or try another kitchen.")) }
                if sections.count > 1 {
                    Section { tabs(sections, reader).onScrollVisibilityChange(threshold: 0.1) { pastTabs = !$0 }.listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
                }
                ForEach(sections) { section in Section(section.id) { ForEach(section.dishes) { dish in
                    DishRow(dish: dish, count: Basket.shared.count(dish.id, in: kitchenId)) {
                        if Basket.shared.count(dish.id, in: kitchenId) > 0 || Basket.shared.takes(dish, from: kitchenId) { Basket.shared.set(dish.id, $0, from: kitchen, preferredDay: preferredDay) } else { replacing = dish }
                    }
                    .id(dish.id)
                    .onScrollVisibilityChange(threshold: 0.6) { if $0 { onScreen.insert(dish.id) } else { onScreen.remove(dish.id) } }
                } } }
                if let reviews = kitchen.reviews, !reviews.isEmpty {
                    Section("Reviews") { ForEach(reviews.indices, id: \.self) { i in
                        VStack(alignment: .leading) { Text("\(reviews[i].rating) out of 5").font(.headline); if !reviews[i].comment.isEmpty { Text(reviews[i].comment) } }
                    } }
                }
                Section {
                    if session.signedIn { Button("Report a problem", role: .destructive) { reporting = true } }
                } footer: { Text((kitchen.hygieneRating != nil ? "The local council gives the hygiene rating, and the Food Standards Agency publishes it. " : "") + (kitchen.documentsProvided ? "The seller has provided registration, hygiene and insurance references. " : "") + "Allergen answers come from the seller, and home kitchens carry a cross-contamination risk.") }
            }
        }
        .onPeach()
        .onScrollPhaseChange { _, phase in if phase == .interacting { tapped = nil } }
        .overlay(alignment: .top) { if pastTabs && sections.count > 1 { tabs(sections, reader).padding(.vertical, 6).background(.bar) } }
        .navigationBarTitleDisplayMode(.inline)
        .overlay { if kitchen == nil { ProgressView() } }
        .basketBar()
        .alert("Start a new basket?", isPresented: Binding(get: { replacing != nil }, set: { if !$0 { replacing = nil } }), presenting: replacing) { dish in
            Button("Start new basket") { if let kitchen { Basket.shared.clear(); Basket.shared.set(dish.id, 1, from: kitchen, preferredDay: preferredDay) } }
            Button("Keep basket", role: .cancel) {}
        } message: { _ in Text(Basket.shared.kitchen?.id == kitchenId ? "Food that is ready now needs its own order." : "Your basket has food from \(Basket.shared.kitchen?.name ?? ""). Each order goes to one kitchen.") }
        .alert("Report this kitchen", isPresented: $reporting) {
            TextField("What happened?", text: $report)
            Button("Send: someone became ill") { send("illness") }
            Button("Send: allergy problem") { send("allergy") }
            Button("Send: something else") { send("other") }
            Button("Cancel", role: .cancel) {}
        }
        .task { await load() }
        .failure($problem)
    }
    private func send(_ kind: String) {
        Task { do { try await session.run("report_kitchen", ["kitchenId": kitchenId, "kind": kind, "reason": report]); report = "" } catch { problem = error.localizedDescription } }
    }
    private func load() async {
        do {
            let latest: Kitchen = try await session.call("get_kitchen", ["kitchenId": kitchenId])
            kitchen = latest; Basket.shared.update(latest)
        } catch is CancellationError {} catch { problem = error.localizedDescription }
    }
}

private struct DishRow: View {
    let dish: Dish, count: Int
    let change: (Int) -> Void
    @State private var details = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(dish.name).font(.heading(20, .title3))
                    if let bag = dish.bag {
                        Text("Usually \(pounds(bag.usualPence))").font(.subheadline).foregroundStyle(.secondary)
                        Text("Collect today, \(bag.times). \(bag.left) left").font(.subheadline.weight(.medium)).foregroundStyle(Color.beetroot)
                    }
                    if !dish.diets.isEmpty { Text(dish.dietText).font(.subheadline.weight(.medium)).foregroundStyle(Color.beetroot) }
                    Text(dish.description).font(.subheadline).foregroundStyle(.secondary)
                }.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                FoodPicture(url: dish.smallPhotoUrl, type: dish.category).frame(width: 112, height: 112)
            }
            AllergenLine(answers: dish.allergens, detail: dish.allergenDetail)
            if details { Text("Ingredients: \(dish.ingredients)").font(.subheadline).foregroundStyle(.secondary) }
            HStack {
                Text(pounds(dish.pricePence)).font(.title3.bold()).monospacedDigit()
                Button(details ? "Hide ingredients" : "Show ingredients", systemImage: "info.circle") { details.toggle() }.labelStyle(.iconOnly).buttonStyle(.borderless).font(.title3).frame(minWidth: 44, minHeight: 44, alignment: .leading)
                Spacer()
                if count > 0 { Amount(name: dish.name, count: count, most: dish.most, change: change) }
                else if dish.most == 0 { Text("Sold out").foregroundStyle(.secondary) }
                else { PlusButton(meaning: "Add \(dish.name) to basket") { change(1) } }
            }
        }
        .padding(.vertical, 4)
        .sensoryFeedback(.impact, trigger: count) { old, new in old == 0 && new == 1 }
    }
}

/// Allergens always keep their words: a picture alone could be misread.
struct AllergenLine: View {
    let answers: [String: String], detail: String
    var body: some View { Label(Allergens.summary(answers, detail: detail), systemImage: "exclamationmark.triangle.fill").font(.subheadline.weight(.medium)) }
}

/// Pictures and a few words. Screen readers hear the full meaning.
struct KitchenFacts: View {
    let kitchen: Kitchen, all: Bool
    var body: some View {
        let k = kitchen
        Flow {
            if k.paused == true { fact("hourglass", k.pausedUntilDay.map { "Back " + $0 } ?? "Busy today") }
            else if k.dishes.contains(where: { $0.bag == nil }), let slot = k.firstSlot() {
                fact("calendar", "Next opening " + UKDay.label(slot))
            }
            if let rating = k.rating.map({ $0.formatted(.number.precision(.fractionLength(1))) }) { fact("star.fill", "\(rating) (\(k.reviewCount))", "Rated \(rating) from \(k.reviewCount) reviews") }
            if !all, let hygiene = k.hygieneRating { fact("fork.knife", "FSA hygiene: \(hygiene)", "Food hygiene rating: \(hygiene)") }
            ForEach(k.offers ?? [], id: \.self) { fact("tag", all ? "\($0.label) \($0.until)" : $0.label, "Offer: \($0.label) \($0.until)") }
            if let km = k.distanceKm { fact("mappin", "\(km.formatted()) km", "\(km.formatted()) km away") }
            if !k.offersDelivery || all { fact("bag", "Pickup", "Pickup around \(k.area)") }
            if k.offersDelivery { fact("bicycle", k.deliveryFeePence == 0 ? "Free delivery" : "Delivery " + pounds(k.deliveryFeePence)) }
            if k.minimumOrderPence > 0 && k.dishes.contains(where: { $0.bag == nil }) { fact("basket", "Preorder minimum " + pounds(k.minimumOrderPence)) }
            if all {
                fact("calendar", k.days, "Open \(k.days)")
                fact("clock", "\(k.openFrom) to \(k.openTo)")
                fact("timer", "\(k.noticeHours) h ahead", "Order \(k.noticeHours) hours ahead")
                if k.accepts.contains("cash") { fact("banknote", "Cash", "Takes cash") }
                if k.accepts.contains("card") { fact("creditcard", "Card", "Takes card in person") }
            }
        }
    }
    private func fact(_ symbol: String, _ text: String, _ meaning: String? = nil) -> some View {
        HStack(spacing: 5) { Image(systemName: symbol); Text(text).lineLimit(1) }.font(.subheadline.weight(.medium)).padding(.trailing, 6)
            .accessibilityElement(children: .ignore).accessibilityLabel(meaning ?? text)
    }
}

/// Lays views out in rows, starting a new row when one is full.
struct Flow: Layout {
    var gap = 8.0
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let places = arrange(proposal.width ?? .infinity, subviews)
        return CGSize(width: places.map(\.maxX).max() ?? 0, height: places.map(\.maxY).max() ?? 0)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (place, view) in zip(arrange(bounds.width, subviews), subviews) { view.place(at: CGPoint(x: bounds.minX + place.minX, y: bounds.minY + place.minY), proposal: ProposedViewSize(place.size)) }
    }
    private func arrange(_ width: CGFloat, _ subviews: Subviews) -> [CGRect] {
        var x = 0.0, y = 0.0, row = 0.0
        return subviews.map { view in
            var size = view.sizeThatFits(.unspecified); size.width = min(size.width, width)
            if x > 0 && x + size.width > width { x = 0; y += row + gap; row = 0 }
            defer { x += size.width + gap; row = max(row, size.height) }
            return CGRect(origin: CGPoint(x: x, y: y), size: size)
        }
    }
}

struct BasketView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    private var basket: Basket { .shared }
    @State private var signingIn = false
    @State private var ordered = false
    @State private var delivery = false
    @State private var payWith = "online"
    @State private var due = Date.now
    @State private var address = ""
    @State private var postcode = UserDefaults.standard.string(forKey: "postcode") ?? ""
    @State private var allergy = ""
    @State private var allergyConsent = false
    private var hasAllergyNote: Bool { !allergy.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    @State private var note = ""
    @State private var payment: PaymentLink?
    @State private var problem: String?

    @State private var code = ""
    @State private var usedCode: String?
    @State private var price: Price?
    @State private var priceProblem: String?
    private struct Priced: Equatable { var counts: [String: Int], delivery: Bool, code: String?, signedIn: Bool }

    private var total: Int { price?.totalPence ?? basket.subtotalPence + (delivery ? basket.kitchen?.deliveryFeePence ?? 0 : 0) }
    private var ways: [String] { basket.kitchen.map { k in k.accepts.filter { $0 == "online" || total <= k.payInPersonUpToPence } } ?? [] }

    var body: some View {
        NavigationStack {
            Group {
                if let kitchen = basket.kitchen { form(kitchen) }
                else if !ordered { ContentUnavailableView("Your basket is empty", systemImage: "basket", description: Text("Add a dish from a kitchen near you.")) }
            }
            .navigationTitle("Your basket").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close") { dismiss() } }
            .sheet(item: $payment, onDismiss: { dismiss() }) { SafariView(url: $0.url).ignoresSafeArea() }
            .sheet(isPresented: $signingIn) { SignedIn("Sign in to order") { Color.clear.onAppear { signingIn = false } } }
            .failure($problem)
        }
        // The basket may be days old. If this fails, ordering still checks everything.
        .task { if let id = basket.kitchen?.id, let latest: Kitchen = try? await session.call("get_kitchen", ["kitchenId": id]) { basket.update(latest) } }
    }

    private func form(_ kitchen: Kitchen) -> some View {
        let collect = basket.collect
        let short = collect == nil ? kitchen.minimumOrderPence - basket.subtotalPence : 0
        return Form {
                Section {
                    ForEach(basket.dishes) { dish in
                        let count = basket.counts[dish.id]!
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 14) {
                                FoodPicture(url: dish.smallPhotoUrl, type: dish.category).frame(width: 64, height: 64)
                                VStack(alignment: .leading) { Text(dish.name).font(.headline); Text(pounds(dish.pricePence * count)).monospacedDigit() }.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                                Amount(name: dish.name, count: count, most: dish.most) { basket.set(dish.id, $0, from: kitchen) }
                            }
                            AllergenLine(answers: dish.allergens, detail: dish.allergenDetail)
                        }
                    }
                } header: { Text("From \(kitchen.name)") } footer: { if short > 0 { Text("The minimum order here is \(pounds(kitchen.minimumOrderPence)). Add \(pounds(short)) more.").foregroundStyle(.primary) } }
                if let collect {
                    Section { Label("Collect today, \(collect.times)", systemImage: "bag").bold() } footer: { Text("This food is already made and can't be changed or cancelled. Check its allergens before you order. Home kitchens carry a cross-contamination risk.") }
                } else {
                Section {
                    if kitchen.offersDelivery { Picker("How", selection: $delivery) { Text("Collect").tag(false); Text("Deliver, \(pounds(kitchen.deliveryFeePence))").tag(true) }.pickerStyle(.segmented) }
                    DatePicker("When", selection: $due, in: Date.now...)
                    if delivery { TextField("Address", text: $address).textContentType(.streetAddressLine1); TextField("Postcode", text: $postcode).textContentType(.postalCode) }
                } footer: { Text("\(kitchen.days), \(kitchen.openFrom) to \(kitchen.openTo) UK time, with \(kitchen.noticeHours) hours' notice.") }
                Section {
                    TextField("Any allergies?", text: $allergy, axis: .vertical)
                    if hasAllergyNote {
                        Toggle("I agree to Nearmade storing my allergy note and sharing it with this kitchen for my order.", isOn: $allergyConsent)
                    }
                    SwiftUI.Link("Privacy notice", destination: Session.base.appending(path: "privacy"))
                    TextField("Note for the cook", text: $note, axis: .vertical)
                } footer: { Text("The cook must confirm they can meet your allergies before accepting. Home kitchens carry a cross-contamination risk.") }
                }
                if collect == nil {
                    Section {
                        TextField("Voucher code", text: $code).textInputAutocapitalization(.characters).autocorrectionDisabled().disabled(usedCode != nil)
                        if usedCode == nil { Button("Use code") { usedCode = code }.disabled(code.trimmingCharacters(in: .whitespaces).count < 3) }
                        else { Button("Remove code") { usedCode = nil; code = "" } }
                    } footer: { if let text = priceProblem ?? price?.codeNote { Text(text).foregroundStyle(.primary) } }
                }
                if let price, price.discountPence > 0 {
                    Section("Price") {
                        LabeledContent("Food", value: pounds(price.subtotalPence))
                        if price.deliveryFeePence > 0 { LabeledContent("Delivery", value: pounds(price.deliveryFeePence)) }
                        LabeledContent(price.discountLabel ?? "Discount", value: pounds(-price.discountPence))
                        LabeledContent("Total", value: pounds(price.totalPence)).font(.headline)
                    }
                }
                Section {
                    if ways.isEmpty { Text("This kitchen can't take this order right now.") }
                    else {
                        Picker("Pay", selection: $payWith) { ForEach(ways, id: \.self) { Text(["online": "Online now", "cash": "In cash to the seller"][$0] ?? "By card to the seller").tag($0) } }
                    }
                }
            }
            .onPeach()
            .safeAreaInset(edge: .bottom) {
                if !ways.isEmpty { Group {
                    if session.signedIn { ActionButton(title: (payWith == "online" ? "Continue to payment, " : "Continue, ") + pounds(total), problem: $problem) { try await place(kitchen) } }
                    else { Button { signingIn = true } label: { Text("Sign in to order, \(pounds(total))").frame(maxWidth: .infinity) } }
                }.disabled(short > 0 || (collect == nil && hasAllergyNote && !allergyConsent)).mainButton().padding(.horizontal).padding(.vertical, 8) }
            }
            .environment(\.timeZone, TimeZone(identifier: "Europe/London")!)
            .onAppear { due = kitchen.firstSlot(preferredDay: basket.preferredDay) ?? .now }
            .onChange(of: allergy) { allergyConsent = false }
            .task(id: Priced(counts: basket.counts, delivery: delivery, code: usedCode, signedIn: session.signedIn)) { await findPrice(kitchen) }
            .onChange(of: ways, initial: true) { if !ways.contains(payWith) { payWith = ways.first ?? "online" } }
    }
    private func findPrice(_ kitchen: Kitchen) async {
        // Clearing a refused code runs this again, so its message stays until there is a price to show.
        price = nil
        do {
            try await Task.sleep(for: .milliseconds(300)) // one request for several quick taps
            var input: [String: Any] = ["kitchenId": kitchen.id, "items": basket.ordered, "fulfilment": delivery ? "delivery" : "pickup"]
            if let usedCode { input["code"] = usedCode; priceProblem = nil }
            price = try await session.call("price_order", input)
        } catch { if !Task.isCancelled { priceProblem = error.localizedDescription; usedCode = nil } }
    }
    private func place(_ kitchen: Kitchen) async throws {
        var input: [String: Any] = [
            "kitchenId": kitchen.id, "items": basket.ordered,
            "fulfilment": delivery ? "delivery" : "pickup", "payWith": payWith, "dueAt": basket.collect?.until ?? due.ISO8601Format(),
        ]
        if delivery { input["deliveryAddress"] = address; input["deliveryPostcode"] = postcode }
        if basket.collect == nil, hasAllergyNote {
            guard allergyConsent else { throw ApiError(message: "Please agree to share your allergy note or remove it.") }
            input["allergyNote"] = allergy
            input["allergyConsent"] = true
        }
        if !note.trimmingCharacters(in: .whitespaces).isEmpty { input["note"] = note }
        if let usedCode { input["code"] = usedCode }
        payment = PaymentLink(try await session.call("place_order", input))
        ordered = true; basket.clear()
    }
}
