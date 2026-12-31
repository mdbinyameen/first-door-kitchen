package uk.co.nearmade

import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RulesTest {
    @Test fun basketAddsUpAndFollowsTheMenu() {
        fun dish(id: String, price: Int) = Dish(id, id, "", price, "", emptyMap(), "", 10, true)
        val kitchen = Kitchen("k", "", "", "", "", openDays = listOf(6), openFrom = "11:00", openTo = "20:00", noticeHours = 24, offersDelivery = false, deliveryRadiusKm = 0.0, deliveryFeePence = 0, minimumOrderPence = 0, reviewCount = 0, following = false, dishes = listOf(dish("a", 500), dish("b", 300)))
        val basket = Basket(kitchen, emptyMap()).with("a", 2)!!.with("b", 1)!!
        assertEquals(3, basket.size); assertEquals(1300, basket.subtotalPence)
        assertEquals(1200, basket.updated(kitchen.copy(dishes = listOf(dish("a", 600))))!!.subtotalPence)
        assertNull(basket.updated(kitchen.copy(dishes = emptyList())))
        assertNull(basket.with("a", 0)!!.with("b", 0))
        fun item(id: String) = OrderItem(id, id, 2, 100, emptyMap(), "")
        val old = Order("o", "k", "", "completed", "paid", fulfilment = "pickup", dueAt = "", items = listOf(item("a"), item("gone")), deliveryFeePence = 0, totalPence = 0, reviewed = true)
        assertEquals(mapOf("a" to 2), kitchen.again(old)!!.counts); assertNull(kitchen.again(old.copy(items = listOf(item("gone")))))
        val early = dish("x", 100).copy(bag = Bag("2027-07-01T16:00:00.000Z", "2027-07-01T18:00:00.000Z", 300, 2))
        val late = dish("y", 100).copy(bag = Bag("2027-07-01T17:00:00.000Z", "2027-07-01T19:00:00.000Z", 300, 2))
        assertTrue(basket.takes(dish("b", 300), "k")); assertTrue(!basket.takes(dish("b", 300), "other")); assertTrue(!basket.takes(early, "k"))
        assertEquals("18:00 to 19:00", Basket(kitchen.copy(dishes = listOf(early, late)), mapOf("x" to 1, "y" to 1)).collect!!.times)
    }

    @Test fun amountsReadTheWaySellersBuyThem() {
        assertEquals(listOf("5 kg", "999.5 g", "1.25 litres", "12"), listOf(measured(5000.0, "g"), measured(999.5, "g"), measured(1250.0, "ml"), measured(12.0, "each")))
        assertEquals(1500.0, toUnits("1,5", Measure.Kg), 0.0)
        assertEquals("Enter amounts like 500 or 1.5.", runCatching { toUnits("NaN", Measure.G) }.exceptionOrNull()?.message)
    }

    @Test fun unansweredAllergensNeverReadAsFree() {
        assertTrue(allergenSummary(emptyMap(), "").startsWith("Not known: celery"))
        val none = allergenNames.associateWith { "does_not_contain" }
        assertEquals("Seller lists none of the 14 allergens.", allergenSummary(none, ""))
        assertEquals("May contain mustard.", allergenSummary(none + ("mustard" to "may_contain"), ""))
        assertEquals("Contains milk. May contain nuts. Almond", allergenSummary(none + mapOf("milk" to "contains", "nuts" to "may_contain"), "Almond"))
    }

    @Test fun lightFixBrightensDarkPhotosWithinLimits() {
        val (gain, offset) = lightFix(IntArray(100) { 20 + it })
        assertEquals(1.5f, gain)
        assertEquals(-31.5f, offset)
        assertTrue(lightFix(IntArray(256) { it }).first < 1.05f)
    }

    @Test fun firstSlotRespectsNoticeAndOpeningDays() {
        val kitchen = Kitchen("k", "", "", "", "", openDays = listOf(6), openFrom = "11:00", openTo = "20:00", noticeHours = 24, offersDelivery = false,
            deliveryRadiusKm = 0.0, deliveryFeePence = 0, minimumOrderPence = 0, reviewCount = 0, following = false, dishes = emptyList())
        fun slot(now: String) = kitchen.firstSlot(ZonedDateTime.parse(now))!!.toInstant().toString()
        assertEquals("2027-01-09T11:00:00Z", slot("2027-01-04T10:00:00Z"))
        assertEquals("2027-01-16T11:00:00Z", slot("2027-01-08T21:00:00Z"))
        assertEquals(listOf("2027-01-09", "2027-01-16"), kitchen.nextDays(java.time.LocalDate.parse("2027-01-09"), 2).map { it.toString() })
    }

    @Test fun locationIsRoundedBeforeItLeavesThePhone() = assertEquals(51.58 to -0.02, rounded(51.58431, -0.02162))
}
