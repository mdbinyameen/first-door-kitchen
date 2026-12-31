package com.firstdoorkitchen

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.time.LocalTime
import java.time.format.DateTimeFormatter

/** Offers extra or uncollected food to collect today. */
@Composable fun BagForm(dishes: List<Dish>, done: () -> Unit) {
    val now = remember { LocalTime.now(ukTime) }
    var name by rememberSaveable { mutableStateOf("Surprise bag") }
    var inside by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var count by rememberSaveable { mutableIntStateOf(1) }
    var cost by rememberSaveable { mutableStateOf("") }
    var usual by rememberSaveable { mutableStateOf("") }
    var from by rememberSaveable { mutableStateOf(now.format(DateTimeFormatter.ofPattern("HH:mm"))) }
    var until by rememberSaveable { mutableStateOf((if (now.hour < 21) now.plusHours(2) else LocalTime.of(23, 30)).format(DateTimeFormatter.ofPattern("HH:mm"))) }
    var safe by rememberSaveable { mutableStateOf(false) }
    Page {
        item {
            TextButton(done) { Text("Back") }
            Title("Sell food today")
            Quiet("For extra food, or an order nobody collected. Buyers pay and collect today, and you don't need to accept.")
            Field("Name", name) { name = it }
            Heading("What could be inside?")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                dishes.forEach { FilterChip(it.id in inside, { inside = if (it.id in inside) inside - it.id else inside + it.id }, { Text(it.name) }) }
            }
            Quiet("Choose every dish that might be in it. Buyers see all their allergens.")
            Counter("$count to sell", count, 1..100) { count = it }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Field("Usual price, £", usual, Modifier.weight(1f), keyboard = KeyboardType.Decimal) { usual = it }
                Field("Price today, £", cost, Modifier.weight(1f), keyboard = KeyboardType.Decimal) { cost = it }
            }
            Heading("Collect today")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Field("From", from, Modifier.weight(1f)) { from = it }
                Field("Until", until, Modifier.weight(1f)) { until = it }
            }
            Toggle("This food was kept safely and is safe to eat until collection ends", safe) { safe = it }
            Act("Put on sale", Modifier.fillMaxWidth(), enabled = safe && inside.isNotEmpty() && cost.isNotBlank() && usual.isNotBlank()) {
                Session.run(
                    "offer_bag", "name" to name, "dishIds" to inside, "count" to count, "pricePence" to pence(cost), "usualPence" to pence(usual),
                    "from" to from.trim(), "until" to until.trim(), "safeToEat" to safe,
                )
                done()
            }
        }
    }
}
