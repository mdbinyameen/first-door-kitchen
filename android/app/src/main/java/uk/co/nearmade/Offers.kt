package uk.co.nearmade

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.serialization.Serializable

@Serializable data class Offer(val label: String, val lastDay: String) {
    val until: String get() = "until ${dayAndMonth(lastDay)}"
}
@Serializable data class SellerOffer(val id: String, val label: String, val code: String? = null, val lastDay: String, val orderLimit: Int, val ordersLeft: Int)
/** [stamps] is missing when nobody is signed in. */
@Serializable data class StampCard(val needed: Int, val percent: Int, val stamps: Int? = null) {
    val progress: String get() = when {
        stamps == null -> "$needed completed orders earn $percent% off the next one."
        stamps >= needed -> "Your stamp card is full: $percent% off your next order."
        else -> "${maxOf(0, stamps)} of $needed stamps. A full card takes $percent% off your next order."
    }
}
@Serializable data class Price(val subtotalPence: Int, val deliveryFeePence: Int, val discountPence: Int, val discountLabel: String? = null, val codeNote: String? = null, val totalPence: Int)

private fun dayAndMonth(iso: String) = LocalDate.parse(iso).format(DateTimeFormatter.ofPattern("d MMMM", Locale.UK))

/** What the seller gives away: offers, voucher codes, a stamp card, and an invite for other cooks. */
@Composable fun OffersScreen(done: () -> Unit) {
    var kitchen by remember { mutableStateOf<Kitchen?>(null) }
    var adding by rememberSaveable { mutableStateOf(false) }
    Refresh(adding) { kitchen = Session.call("get_my_kitchen") }
    BackHandler { if (adding) adding = false else done() }
    val k = kitchen ?: return Waiting()
    if (adding) return OfferForm(k) { adding = false }
    val context = LocalContext.current
    Page {
        item {
            TextButton(done) { Text("Back") }
            Title("Offers and rewards")
            Quiet("You pay for what you give away. Commission is taken on the reduced price. Each order gets one discount, whichever saves the buyer most. Food that is ready now is left out.")
            Heading("Offers and codes")
            if (k.sellerOffers.isEmpty()) Quiet("None running.")
            k.sellerOffers.forEach { o ->
                Column(Modifier.padding(vertical = 8.dp)) {
                    Text(o.code?.let { "$it: ${o.label}" } ?: o.label, fontWeight = FontWeight.SemiBold)
                    Quiet("Until ${dayAndMonth(o.lastDay)}. ${o.ordersLeft} of ${o.orderLimit} orders left.${if (o.code == null) " Every buyer gets it." else " Only for buyers with the code, once each."}")
                    Act("End ${o.code ?: o.label} now", quiet = true) { Session.run("end_offer", "offerId" to o.id); kitchen = Session.call("get_my_kitchen") }
                }
                HorizontalDivider()
            }
            Act("Add an offer or code", Modifier.padding(top = 8.dp)) { adding = true }
            StampSettings(k.stampCard) { kitchen = Session.call("get_my_kitchen") }
            k.inviteCode?.let { code ->
                Heading("Invite another cook")
                Text("Your code is $code. When a cook you invite completes their first order, you get 10 more orders without commission.")
                TextButton({ context.shareText("Invite a cook", "Sell your home cooking on Nearmade. Use my invite code $code when you set up your kitchen.") }) { Text("Share my invite") }
            }
        }
    }
}

@Composable private fun StampSettings(card: StampCard?, reload: suspend () -> Unit) {
    var needed by rememberSaveable { mutableIntStateOf(card?.needed ?: 5) }
    var percent by rememberSaveable { mutableIntStateOf(card?.percent ?: 10) }
    Heading("Stamp card")
    Quiet(if (card == null) "Off. Turn it on to reward buyers who come back. Only orders placed from then on earn stamps." else "On. ${card.copy(stamps = null).progress}")
    Counter("$needed orders fill a card", needed, 2..20) { needed = it }
    Counter("A full card takes $percent% off", percent, 5..50, 5) { percent = it }
    Act(if (card == null) "Turn on the stamp card" else "Save the stamp card", enabled = card == null || card.needed != needed || card.percent != percent) {
        Session.run("set_stamp_card", "on" to true, "ordersNeeded" to needed, "percent" to percent); reload()
    }
    if (card != null) Act("Turn off the stamp card", Modifier.padding(top = 8.dp), quiet = true) { Session.run("set_stamp_card", "on" to false); reload() }
}

@Composable private fun OfferForm(k: Kitchen, back: () -> Unit) {
    var kind by rememberSaveable { mutableStateOf("percent") }
    var percent by rememberSaveable { mutableIntStateOf(10) }
    var limit by rememberSaveable { mutableIntStateOf(20) }
    var lastDay by rememberSaveable { mutableStateOf(LocalDate.now(ukTime).plusDays(7).toString()) }
    var code by rememberSaveable { mutableStateOf("") }
    var choosing by rememberSaveable { mutableStateOf(false) }
    Page {
        item {
            TextButton(back) { Text("Back") }
            Title("Add an offer or code")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOfNotNull("percent" to "Money off", "bogof" to "Buy one, get one free", ("free_delivery" to "Free delivery").takeIf { k.offersDelivery }).forEach { (key, label) -> FilterChip(kind == key, { kind = key }, { Text(label) }) }
            }
            if (kind == "percent") Counter("$percent% off the food", percent, 10..50, 5) { percent = it }
            if (kind == "bogof") Quiet("For every two of the same dish, one is free.")
            Counter("Ends after $limit orders", limit, 5..1000, 5) { limit = it }
            TextButton({ choosing = true }) { Text("Last day: ${dayAndMonth(lastDay)}. Change") }
            Field("Voucher code, if you want one", code) { code = it.uppercase().filter { c -> c in 'A'..'Z' || c in '0'..'9' }.take(20) }
            Quiet(if (code.isEmpty()) "Without a code, every buyer gets this offer." else "Only buyers who enter $code get it, once each.")
            Act("Start offer", Modifier.padding(top = 12.dp), enabled = code.isEmpty() || code.length >= 3) {
                Session.run("create_offer", "kind" to kind, "percent" to percent.takeIf { kind == "percent" }, "lastDay" to lastDay, "orderLimit" to limit, "code" to code.ifEmpty { null })
                back()
            }
        }
    }
    if (choosing) ChooseDay(lastDay, 0, 365, { choosing = false }) { lastDay = it }
}
