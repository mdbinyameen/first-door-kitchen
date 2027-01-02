import SwiftUI

extension Kitchen {
    var isPreview: Bool { id.hasPrefix("preview-") }
}

extension KitchenList {
    func examples(for type: FoodType) -> [Kitchen] {
        Array(kitchens.lazy.filter { $0.isPreview && $0.dishes.first?.category == type.rawValue }.prefix(3))
    }
}

struct PreviewButton: View {
    var type: FoodType = .meals
    var seller = false
    @State private var showing = false

    var body: some View {
        Button(seller ? "Preview a seller’s kitchen" : "Explore example kitchens", systemImage: "eye") {
            showing = true
        }
        .accessibilityHint("Opens fictional kitchens. Ordering is unavailable.")
        .sheet(isPresented: $showing) {
            NavigationStack {
                List {
                    KitchenExamples(type: type)
                }
                .onPeach()
                .navigationTitle("Kitchen preview")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("Done") { showing = false } }
            }
        }
    }
}

/// Examples have their own data and destinations. They never enter the nearby list or basket.
struct KitchenExamples: View {
    @Environment(Session.self) private var session
    let type: FoodType
    var inline = false
    @State private var choice: FoodType?
    @State private var catalog: KitchenList?
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("Preview only · Closed to orders", systemImage: "eye").font(.headline)
            Text("These kitchens, star ratings, reviews and offers are fictional.").font(.subheadline)
            if inline { Text(type.label).font(.headline) }
        }.foregroundStyle(Color.onTurmeric).listRowBackground(Color.turmeric)
        if !inline {
            Picker("Food type", selection: Binding(get: { choice ?? type }, set: { choice = $0 })) {
                ForEach(FoodType.allCases) { category in Text(category.label).tag(category) }
            }
        }
        if let catalog {
            let examples = catalog.examples(for: choice ?? type)
            if examples.isEmpty { Text("No examples available for this category.") }
            ForEach(examples) { kitchen in
                ExampleLink(kitchen: kitchen)
            }
        } else if let problem {
            Text(problem)
            Button("Retry preview") { self.problem = nil }
        } else {
            ProgressView("Loading examples…").task {
                do { catalog = try await session.call("preview_kitchens") }
                catch { if !Task.isCancelled { problem = error.localizedDescription } }
            }
        }
    }
}

private struct ExampleLink: View {
    let kitchen: Kitchen
    @State private var showing = false
    var body: some View {
        Button { showing = true } label: { ExampleCard(kitchen: kitchen) }
            .buttonStyle(.plain)
            .accessibilityHint("View the fictional menu and reviews.")
            .sheet(isPresented: $showing) { ExampleMenu(kitchen: kitchen) }
    }
}

private struct ExampleCard: View {
    let kitchen: Kitchen
    var disclosure = true

    var body: some View {
        HStack(spacing: 12) {
            FoodPicture(url: nil, type: kitchen.dishes.first?.category).frame(width: 78, height: 78)
            VStack(alignment: .leading, spacing: 6) {
                Text("Example · Closed").font(.subheadline.bold()).foregroundStyle(Color.beetroot)
                Text(kitchen.name).font(.heading(20, .title3))
                Text(kitchen.dishes.map(\.name).joined(separator: " · ")).font(.subheadline)
                if let rating = kitchen.rating {
                    Label("\(rating.formatted()) · \(kitchen.reviewCount) fictional reviews", systemImage: "star.fill")
                        .font(.subheadline.weight(.medium))
                }
                if let offer = kitchen.offers?.first {
                    Label("Example offer · \(offer.label)", systemImage: "tag").font(.subheadline)
                }
            }
            Spacer(minLength: 0)
            if disclosure { Image(systemName: "chevron.right").foregroundStyle(Color.detail).accessibilityHidden(true) }
        }.padding(.vertical, 6).contentShape(.rect)
    }
}

private struct ExampleMenu: View {
    @Environment(\.dismiss) private var dismiss
    let kitchen: Kitchen

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ExampleCard(kitchen: kitchen, disclosure: false)
                    Text(kitchen.about)
                }
                Section("Example menu") {
                    ForEach(kitchen.dishes) { dish in
                        VStack(alignment: .leading, spacing: 6) {
                            LabeledContent(dish.name, value: pounds(dish.pricePence)).font(.headline)
                            Text(dish.description)
                            Text("Ingredients: \(dish.ingredients)").foregroundStyle(Color.detail)
                            AllergenLine(answers: dish.allergens, detail: dish.allergenDetail)
                        }.font(.subheadline).padding(.vertical, 4)
                    }
                }
                Section("How sellers set up a kitchen") {
                    Text("Choose opening days, notice and pickup or delivery. Set prices, list ingredients and answer all 14 allergen questions for each dish.")
                    Label("\(kitchen.days) · \(kitchen.openFrom) to \(kitchen.openTo)", systemImage: "clock")
                    Label("\(kitchen.noticeHours) hours’ notice", systemImage: "calendar")
                    Label(kitchen.offersDelivery ? "Pickup or delivery · \(pounds(kitchen.deliveryFeePence)) delivery fee" : "Pickup only", systemImage: "bag")
                    if kitchen.minimumOrderPence > 0 { LabeledContent("Minimum order", value: pounds(kitchen.minimumOrderPence)) }
                }
                Section("Fictional offers and rewards") {
                    Text("Sellers can create offers and reward repeat orders with a stamp card.")
                    ForEach(kitchen.offers ?? [], id: \.self) { offer in Label(offer.label, systemImage: "tag") }
                    if let card = kitchen.stampCard { Label(card.progress, systemImage: "checkmark.seal") }
                }
                Section("Fictional reviews") {
                    ForEach(Array((kitchen.reviews ?? []).enumerated()), id: \.offset) { _, review in
                        VStack(alignment: .leading, spacing: 6) {
                            Label("\(review.rating) out of 5", systemImage: "star.fill").bold()
                            Text(review.comment)
                        }
                    }
                }
            }.onPeach()
                .navigationTitle("Preview · Closed to orders").navigationBarTitleDisplayMode(.inline)
                .toolbar { Button("Done") { dismiss() } }
        }
    }
}
