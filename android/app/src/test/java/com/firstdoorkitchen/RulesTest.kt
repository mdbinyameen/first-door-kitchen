package com.firstdoorkitchen

import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RulesTest {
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
    }
}
