import Foundation
import SwiftUI
import Testing
@testable import FirstDoorKitchen

struct RulesTests {
    @Test func coloursResolveOffTheMainThread() async {
        await Task.detached { _ = UIColor(Color.adaptive(0x0B5D8A, 0x6BB8E0)).resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark)) }.value
    }

    @Test func unansweredAllergensNeverReadAsFree() {
        #expect(Allergens.summary([:], detail: "").hasPrefix("Not known: celery"))
        var answers = Dictionary(uniqueKeysWithValues: Allergens.names.map { ($0, "does_not_contain") })
        #expect(Allergens.summary(answers, detail: "") == "Seller lists none of the 14 allergens.")
        answers["mustard"] = "may_contain"
        #expect(Allergens.summary(answers, detail: "") == "May contain mustard.")
        answers["mustard"] = "does_not_contain"
        answers["milk"] = "contains"; answers["nuts"] = "may_contain"
        #expect(Allergens.summary(answers, detail: "Almond") == "Contains milk. May contain nuts. Almond")
    }

    @Test func improvedPhotosKeepTheirShapeAndDropTheirLocation() async throws {
        let picture = UIGraphicsImageRenderer(size: CGSize(width: 2000, height: 1000)).image { UIColor.brown.setFill(); $0.fill(CGRect(x: 0, y: 0, width: 2000, height: 1000)) }
        let tagged = NSMutableData()
        let writer = CGImageDestinationCreateWithData(tagged, "public.jpeg" as CFString, 1, nil)!
        CGImageDestinationAddImage(writer, picture.cgImage!, [kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 51.5]] as CFDictionary)
        CGImageDestinationFinalize(writer)
        let made = try await PhotoPolish.versions(of: tagged as Data)
        for data in [made.plain, made.better] {
            let source = CGImageSourceCreateWithData(data as CFData, nil)!
            let details = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as! [CFString: Any]
            #expect(details[kCGImagePropertyPixelWidth] as? Int == 1280 && details[kCGImagePropertyPixelHeight] as? Int == 640)
            #expect(details[kCGImagePropertyGPSDictionary] == nil)
        }
        await #expect(throws: ApiError.self) { try await PhotoPolish.versions(of: Data("not a photo".utf8)) }
    }

    @Test func amountsReadTheWaySellersBuyThem() {
        #expect([measured(5000, "g"), measured(999.5, "g"), measured(1250, "ml"), measured(12, "each")] == ["5 kg", "999.5 g", "1.25 litres", "12"])
    }

    @Test func basketAddsUpAndFollowsTheMenu() {
        func dish(_ id: String, _ price: Int) -> Dish { Dish(id: id, name: id, description: "", pricePence: price, ingredients: "", allergens: [:], allergenDetail: "", portionsPerDay: 10, active: true, photoUrl: nil, smallPhotoUrl: nil, category: "meals", diets: []) }
        func kitchen(_ id: String, _ dishes: [Dish]) -> Kitchen {
            Kitchen(id: id, name: "", about: "", cuisine: "", area: "", approximateLocation: Point(lat: 0, lng: 0), distanceKm: nil, openDays: [6], openFrom: "11:00", openTo: "20:00", noticeHours: 24,
                    offersDelivery: false, deliveryRadiusKm: 0, deliveryFeePence: 0, minimumOrderPence: 0, accepts: ["online"], payInPersonUpToPence: 0, documentsProvided: true, rating: nil, reviewCount: 0, following: false, dishes: dishes, reviews: nil, photoUrl: nil, smallPhotoUrl: nil)
        }
        let basket = Basket(saved: nil), first = kitchen("k", [dish("a", 500), dish("b", 300)])
        basket.set("a", 2, from: first); basket.set("b", 1, from: first)
        #expect(basket.size == 3 && basket.subtotalPence == 1300 && basket.takes(dish("b", 300), from: "k") && !basket.takes(dish("b", 300), from: "other"))
        basket.update(kitchen("k", [dish("a", 600)]))
        #expect(basket.subtotalPence == 1200)
        #expect(Basket().size == 2)
        basket.set("c", 1, from: kitchen("other", [dish("c", 100)]))
        #expect(basket.counts == ["c": 1])
        func item(_ id: String) -> Order.Item { .init(dishId: id, name: id, quantity: 2, pricePence: 100, allergens: [:], allergenDetail: "") }
        let old = Order(id: "o", kitchenId: "k", kitchenName: "", status: "completed", payment: "paid", payWith: "cash", pin: nil, fulfilment: "pickup", dueAt: "", items: [item("a"), item("gone")], subtotalPence: 0, deliveryFeePence: 0, totalPence: 0, buyerName: nil, deliveryAddress: nil, reviewed: true, kitchenPhotoUrl: nil, answerBy: nil, collectFrom: nil)
        #expect(first.again(old) == ["a": 2])
        var early = dish("x", 100), late = dish("y", 100)
        early.bag = Bag(from: "2027-07-01T16:00:00.000Z", until: "2027-07-01T18:00:00.000Z", usualPence: 300, left: 2)
        late.bag = Bag(from: "2027-07-01T17:00:00.000Z", until: "2027-07-01T19:00:00.000Z", usualPence: 300, left: 2)
        #expect(!basket.takes(early, from: "other"))
        basket.clear()
        #expect(Basket().isEmpty)
        basket.set("x", 1, from: kitchen("k", [early, late])); basket.set("y", 1, from: kitchen("k", [early, late]))
        #expect(basket.collect?.times == "18:00 to 19:00")
        basket.clear()
    }

    @Test func firstSlotRespectsNoticeAndOpeningDays() throws {
        let kitchen = Kitchen(id: "k", name: "", about: "", cuisine: "", area: "", approximateLocation: Point(lat: 0, lng: 0), distanceKm: nil, openDays: [6], openFrom: "11:00", openTo: "20:00", noticeHours: 24,
                              offersDelivery: false, deliveryRadiusKm: 0, deliveryFeePence: 0, minimumOrderPence: 0, accepts: ["online"], payInPersonUpToPence: 0, documentsProvided: true, rating: nil, reviewCount: 0, following: false, dishes: [], reviews: nil, photoUrl: nil, smallPhotoUrl: nil)
        let monday = try Date("2027-01-04T10:00:00Z", strategy: .iso8601)
        #expect(kitchen.firstSlot(after: monday) == (try Date("2027-01-09T11:00:00Z", strategy: .iso8601)))
        let fridayNight = try Date("2027-01-08T21:00:00Z", strategy: .iso8601)
        #expect(kitchen.firstSlot(after: fridayNight) == (try Date("2027-01-16T11:00:00Z", strategy: .iso8601)))
    }

    @Test func locationIsRoundedBeforeItLeavesThePhone() {
        let place = Here.rounded(51.58431, -0.02162)
        #expect(place.lat == 51.58 && place.lng == -0.02)
    }
}
