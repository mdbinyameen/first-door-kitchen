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

    @Test func firstSlotRespectsNoticeAndOpeningDays() throws {
        let kitchen = Kitchen(id: "k", name: "", about: "", cuisine: "", area: "", approximateLocation: Point(lat: 0, lng: 0), distanceKm: nil, openDays: [6], openFrom: "11:00", openTo: "20:00", noticeHours: 24,
                              offersDelivery: false, deliveryRadiusKm: 0, deliveryFeePence: 0, minimumOrderPence: 0, documentsProvided: true, rating: nil, reviewCount: 0, following: false, dishes: [], reviews: nil)
        let monday = try Date("2027-01-04T10:00:00Z", strategy: .iso8601)
        #expect(kitchen.firstSlot(after: monday) == (try Date("2027-01-09T11:00:00Z", strategy: .iso8601)))
        let fridayNight = try Date("2027-01-08T21:00:00Z", strategy: .iso8601)
        #expect(kitchen.firstSlot(after: fridayNight) == (try Date("2027-01-16T11:00:00Z", strategy: .iso8601)))
    }
}
