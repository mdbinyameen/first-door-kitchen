package com.firstdoorkitchen

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.serialization.Serializable

/** Food from one kitchen, because each order goes to one kitchen. */
@Serializable data class Basket(val kitchen: Kitchen, val counts: Map<String, Int>) {
    val dishes: List<Dish> get() = kitchen.dishes.filter { it.id in counts }
    val size: Int get() = counts.values.sum()
    val subtotalPence: Int get() = dishes.sumOf { it.pricePence * counts.getValue(it.id) }

    fun with(dishId: String, count: Int): Basket? = copy(counts = if (count == 0) counts - dishId else counts + (dishId to count)).takeIf { it.counts.isNotEmpty() }

    /** Takes new prices and drops dishes that have left the menu. */
    fun updated(latest: Kitchen): Basket? = Basket(latest, counts.filterKeys { id -> latest.dishes.any { it.id == id } }).takeIf { it.counts.isNotEmpty() }

    companion object {
        private var kept by mutableStateOf<Basket?>(null)
        var current: Basket?
            get() = kept
            set(value) { kept = value; Session.basket = value }

        fun start() { kept = Session.basket }
    }
}
