package com.firstdoorkitchen

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Button
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale
import kotlinx.coroutines.delay

private fun Context.pay(order: Order) { order.paymentUrl?.let { CustomTabsIntent.Builder().build().launchUrl(this, it.toUri()) } }
private fun Context.showMap(lat: Double, lng: Double, label: String) {
    val place = "geo:$lat,$lng?q=$lat,$lng(${android.net.Uri.encode(label)})".toUri()
    try { startActivity(Intent(Intent.ACTION_VIEW, place)) }
    catch (e: ActivityNotFoundException) { CustomTabsIntent.Builder().build().launchUrl(this, "https://www.google.com/maps/search/?api=1&query=$lat,$lng".toUri()) }
}

@Composable fun BrowseScreen(onKitchen: (String) -> Unit) {
    var postcode by rememberSaveable { mutableStateOf(Session.postcode) }
    var typed by rememberSaveable { mutableStateOf("") }
    if (postcode.isEmpty()) return Page {
        item {
            Row(Modifier.padding(bottom = 20.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                foodTypes.forEach { FoodPicture(null, Modifier.weight(1f).aspectRatio(1f), it.first) }
            }
            Text("Home-cooked food from around the corner", style = MaterialTheme.typography.displaySmall, fontWeight = FontWeight.Bold)
            Text("Order meals, bakes, cakes, chaat and party food from registered home cooks near you.", Modifier.padding(vertical = 12.dp))
            Field("Your postcode", typed) { typed = it.uppercase() }
            Act("Find kitchens", enabled = typed.isNotBlank()) {
                Session.run("search_kitchens", "postcode" to typed.trim())
                Session.postcode = typed.trim(); postcode = typed.trim()
            }
        }
    }

    var query by rememberSaveable { mutableStateOf("") }
    var delivers by rememberSaveable { mutableStateOf(false) }
    var avoid by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var type by rememberSaveable { mutableStateOf<String?>(null) }
    var diets by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var kitchens by remember { mutableStateOf<List<Kitchen>?>(null) }
    var nextOffset by remember { mutableStateOf<Int?>(null) }
    suspend fun load(offset: Int) {
        fun filters() = arrayOf("postcode" to postcode, "query" to query, "deliveryOnly" to delivers, "avoidAllergens" to avoid, "category" to type, "diets" to diets)
        val asked = filters()
        val found = Session.call<KitchenList>("search_kitchens", *asked, "offset" to offset)
        if (!asked.contentEquals(filters())) return // the filters changed while this loaded
        kitchens = if (offset == 0) found.kitchens else (kitchens.orEmpty() + found.kitchens).distinctBy { it.id }
        nextOffset = found.nextOffset
    }
    Refresh(postcode, query, delivers, avoid, type, diets) {
        delay(300)
        load(0)
    }
    Page {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) { Title("Near $postcode", Modifier.weight(1f)); TextButton({ Session.postcode = ""; postcode = "" }) { Text("Change") } }
            Field("Dish, cuisine or kitchen", query) { query = it }
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                foodTypes.forEach { (key, emoji, label) -> FilterChip(type == key, { type = if (type == key) null else key }, { Text("$emoji $label") }) }
            }
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                dietNames.forEach { name -> FilterChip(name in diets, { diets = if (name in diets) diets - name else diets + name }, { Text(name.capital()) }) }
                FilterChip(delivers, { delivers = !delivers }, { Text("Delivers to me") })
                allergenNames.forEach { name -> FilterChip(name in avoid, { avoid = if (name in avoid) avoid - name else avoid + name }, { Text("No $name") }) }
            }
        }
        val found = kitchens
        if (found == null) item { Waiting() }
        else if (found.isEmpty()) item { Heading("No kitchens match yet"); Quiet("Try another dish, fewer filters or a nearby postcode.") }
        else items(found.size, { found[it].id }) { index ->
            val k = found[index]
            Column(Modifier.fillMaxWidth().clickable { onKitchen(k.id) }.padding(vertical = 14.dp), Arrangement.spacedBy(10.dp)) {
                val photos = k.dishes.filter { it.photoUrl != null }.take(3)
                if (photos.isNotEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { photos.forEach { FoodPicture(it.smallPhotoUrl, Modifier.weight(1f).height(110.dp)) } }
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    FoodPicture(k.smallPhotoUrl, Modifier.size(60.dp), k.dishes.firstOrNull()?.category)
                    Column {
                        Text(k.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                        Text(k.dishes.take(3).joinToString { it.name }, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Quiet(k.practical)
                    }
                }
            }
            HorizontalDivider()
        }
        nextOffset?.let { next -> item { Act("Show more kitchens", Modifier.padding(vertical = 14.dp), quiet = true) { load(next) } } }
    }
}

@Composable fun KitchenScreen(id: String, onOrdered: (String) -> Unit) {
    var kitchen by remember { mutableStateOf<Kitchen?>(null) }
    var basket by rememberSaveable { mutableStateOf(emptyMap<String, Int>()) }
    var checkingOut by rememberSaveable { mutableStateOf(false) }
    var reporting by rememberSaveable { mutableStateOf(false) }
    var report by rememberSaveable { mutableStateOf("") }
    val token by Session.token.collectAsStateWithLifecycle()
    Refresh(id) { kitchen = Session.call("get_kitchen", "kitchenId" to id) }
    val k = kitchen ?: return Waiting()
    if (checkingOut) return SignedIn("Sign in to order") { Checkout(k, basket, { checkingOut = false }) { basket = emptyMap(); checkingOut = false; onOrdered(it) } }
    Page(footer = {
        if (basket.isNotEmpty()) Button({ checkingOut = true }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp)) {
            Text("Choose a time, ${pounds(k.dishes.sumOf { it.pricePence * (basket[it.id] ?: 0) })}")
        }
    }) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                FoodPicture(k.smallPhotoUrl, Modifier.size(96.dp), k.dishes.firstOrNull()?.category)
                Column { Title(k.name); Text(k.cuisine) }
            }
            Text(k.about, Modifier.padding(vertical = 12.dp))
            Text("Open ${k.days}, ${k.openFrom} to ${k.openTo}. Order ${k.noticeHours} hours ahead.")
            Text(if (k.offersDelivery) "Pickup, or delivery for ${pounds(k.deliveryFeePence)}." else "Pickup only, around ${k.area}.")
            if (token != null) Act(if (k.following) "Unfollow" else "Follow for last calls", Modifier.padding(top = 8.dp), quiet = true) {
                Session.run("follow_kitchen", "kitchenId" to id, "follow" to !k.following); kitchen = k.copy(following = !k.following)
            }
            Heading("Menu")
        }
        items(k.dishes.size, { k.dishes[it].id }) { index ->
            val dish = k.dishes[index]
            val count = basket[dish.id] ?: 0
            Column(Modifier.padding(vertical = 10.dp)) {
                if (dish.photoUrl != null) FoodPicture(dish.photoUrl, Modifier.fillMaxWidth().height(190.dp))
                Line(dish.name, pounds(dish.pricePence))
                Text(dish.description)
                if (dish.diets.isNotEmpty()) Text(dish.dietText, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Medium)
                Quiet("Ingredients: ${dish.ingredients}")
                Text(allergenSummary(dish.allergens, dish.allergenDetail), fontWeight = FontWeight.Medium)
                if (count == 0) OutlinedButton({ basket = basket + (dish.id to 1) }) { Text("Add") }
                else Counter("$count in basket", count, 0..dish.portionsPerDay) { basket = if (it == 0) basket - dish.id else basket + (dish.id to it) }
            }
            HorizontalDivider()
        }
        item {
            if (k.reviews.isNotEmpty()) Heading("Reviews")
            k.reviews.forEach { Text("${it.rating} out of 5", fontWeight = FontWeight.SemiBold); if (it.comment.isNotEmpty()) Text(it.comment) }
            Quiet("The seller has provided registration, hygiene and insurance references. Allergen answers come from the seller, and home kitchens carry a cross-contamination risk.")
            if (token != null) TextButton({ reporting = !reporting }) { Text("Report a problem") }
            if (reporting) {
                Field("What happened?", report, lines = 3) { report = it }
                Act("Send report", enabled = report.isNotBlank(), quiet = true) { Session.run("report_kitchen", "kitchenId" to id, "reason" to report); report = ""; reporting = false }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun Checkout(k: Kitchen, basket: Map<String, Int>, onBack: () -> Unit, onOrdered: (String) -> Unit) {
    val context = LocalContext.current
    val first = remember { k.firstSlot() }
    var day by rememberSaveable { mutableStateOf((first?.toLocalDate() ?: LocalDate.now(ukTime)).toString()) }
    var time by rememberSaveable { mutableStateOf(first?.format(DateTimeFormatter.ofPattern("HH:mm")) ?: k.openFrom) }
    var picking by rememberSaveable { mutableStateOf(false) }
    var delivery by rememberSaveable { mutableStateOf(false) }
    var address by rememberSaveable { mutableStateOf("") }
    var postcode by rememberSaveable { mutableStateOf(Session.postcode) }
    var allergy by rememberSaveable { mutableStateOf("") }
    var note by rememberSaveable { mutableStateOf("") }
    var chosenWay by rememberSaveable { mutableStateOf("online") }
    val chosen = k.dishes.filter { it.id in basket }
    val total = chosen.sumOf { it.pricePence * basket.getValue(it.id) } + if (delivery) k.deliveryFeePence else 0
    val ways = k.accepts.filter { it == "online" || total <= k.payInPersonUpToPence }
    val payWith = if (chosenWay in ways) chosenWay else ways.firstOrNull()
    Page {
        item {
            TextButton(onBack) { Text("Back to menu") }
            Title("Checkout")
            chosen.forEach { Line("${basket[it.id]} × ${it.name}", pounds(it.pricePence * basket.getValue(it.id))); Quiet(allergenSummary(it.allergens, it.allergenDetail)) }
            if (k.offersDelivery) Toggle("Deliver to me for ${pounds(k.deliveryFeePence)}", delivery) { delivery = it }
            if (delivery) { Field("Address", address) { address = it }; Field("Postcode", postcode) { postcode = it.uppercase() } }
            Heading("When")
            OutlinedButton({ picking = true }, Modifier.fillMaxWidth()) { Text(LocalDate.parse(day).format(DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.UK))) }
            Field("Time, such as 18:30", time) { time = it }
            Quiet("${k.days}, ${k.openFrom} to ${k.openTo} UK time, with ${k.noticeHours} hours' notice.")
            Heading("For the cook")
            Field("Any allergies?", allergy, lines = 2) { allergy = it }
            Quiet("The cook must confirm they can meet your allergies before accepting. Home kitchens carry a cross-contamination risk.")
            Field("Note", note, lines = 2) { note = it }
            Heading("Pay")
            Column(Modifier.selectableGroup()) {
                ways.forEach { way ->
                    Row(Modifier.fillMaxWidth().selectable(way == payWith, role = Role.RadioButton) { chosenWay = way }.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(way == payWith, null); Text(when (way) { "online" -> "Online now"; "cash" -> "In cash to the seller"; else -> "By card to the seller" }, Modifier.padding(start = 12.dp))
                    }
                }
            }
            Line("Total", pounds(total))
            if (payWith == null) Text("This kitchen can't take this order right now.")
            Act(if (payWith == "online") "Continue to payment" else "Continue", enabled = payWith != null) {
                val at = try { LocalDate.parse(day).atTime(LocalTime.parse(time.trim())) } catch (e: DateTimeParseException) { throw ApiException("Enter the time like 18:30.") }
                val order = Session.call<Order>(
                    "place_order", "kitchenId" to k.id, "items" to chosen.map { mapOf("dishId" to it.id, "quantity" to basket[it.id]) },
                    "fulfilment" to if (delivery) "delivery" else "pickup", "payWith" to payWith, "dueAt" to at.atZone(ukTime).toInstant(),
                    "deliveryAddress" to address.takeIf { delivery }, "deliveryPostcode" to postcode.takeIf { delivery },
                    "allergyNote" to allergy.ifBlank { null }, "note" to note.ifBlank { null },
                )
                context.pay(order); onOrdered(order.id)
            }
        }
    }
    if (picking) {
        val picker = rememberDatePickerState(LocalDate.parse(day).atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli())
        DatePickerDialog({ picking = false }, {
            TextButton({ picker.selectedDateMillis?.let { day = Instant.ofEpochMilli(it).atOffset(ZoneOffset.UTC).toLocalDate().toString() }; picking = false }) { Text("Choose day") }
        }) { DatePicker(picker) }
    }
}

@Composable fun OrdersScreen(onOrder: (String) -> Unit) {
    var orders by remember { mutableStateOf<List<Order>?>(null) }
    Refresh(everySeconds = 15) { orders = Session.call<OrderList>("list_my_orders").orders }
    val list = orders ?: return Waiting()
    Page {
        item { Title("Orders"); if (list.isEmpty()) Quiet("Find a kitchen in Nearby and place your first order.") }
        items(list.size, { list[it].id }) {
            val order = list[it]
            Row(Modifier.fillMaxWidth().clickable { onOrder(order.id) }.padding(vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                FoodPicture(order.kitchenPhotoUrl, Modifier.size(60.dp))
                Column { Text(order.kitchenName, fontWeight = FontWeight.SemiBold); Text(order.statusText); Quiet(shortTime(order.dueAt)) }
            }
        }
    }
}

@Composable fun OrderScreen(id: String) {
    val context = LocalContext.current
    var order by remember { mutableStateOf<Order?>(null) }
    var rating by rememberSaveable { mutableIntStateOf(5) }
    var comment by rememberSaveable { mutableStateOf("") }
    val reload = suspend { order = Session.call("get_order", "orderId" to id) }
    Refresh(id, everySeconds = 8) { reload() }
    val o = order ?: return Waiting()
    Page {
        item {
            Row(Modifier.semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                FoodPicture(o.kitchenPhotoUrl, Modifier.size(96.dp))
                Column { Title(o.statusText); Text(o.kitchenName); Text(shortTime(o.dueAt)) }
            }
            if (o.progress > 0) LinearProgressIndicator({ o.progress }, Modifier.fillMaxWidth().padding(vertical = 16.dp).clearAndSetSemantics {})
            o.reason?.let { Text("From the kitchen: $it") }
            if (o.payment == "refunded") Text("Your payment is being refunded.")
            if (o.paymentUrl != null) Button({ context.pay(o) }, Modifier.fillMaxWidth().padding(top = 16.dp)) { Text(if (o.payWith == "online") "Pay ${pounds(o.totalPence)}" else "Confirm order") }
            o.pin?.let {
                Heading("Your PIN"); Text(it, style = MaterialTheme.typography.headlineLarge)
                Text("Give this to the seller when you have your food." + (o.paidInPerson?.let { how -> " Pay them ${pounds(o.totalPence)} $how." } ?: ""))
            }
            o.courier?.let { Button({ context.showMap(it.lat, it.lng, "Your delivery") }, Modifier.fillMaxWidth().padding(top = 16.dp)) { Text("See your delivery on the map") } }
            o.pickup?.let {
                Heading("Collect from"); Text(it.address)
                OutlinedButton({ context.showMap(it.lat, it.lng, o.kitchenName) }) { Text("Get directions") }
            }
            OrderItems(o)
            if (o.status == "awaiting_payment" || o.status == "placed") Act("Cancel order", quiet = true) { order = Session.call("cancel_order", "orderId" to id) }
            if (o.status == "completed" && !o.reviewed) {
                Heading("How was it?")
                Counter("$rating out of 5", rating, 1..5) { rating = it }
                Field("Tell others about the food", comment, lines = 2) { comment = it }
                Act("Post review") { Session.run("review_order", "orderId" to id, "rating" to rating, "comment" to comment); reload() }
            }
        }
    }
}

@Composable fun OrderItems(o: Order) {
    Heading("Items")
    o.items.forEach { Line("${it.quantity} × ${it.name}", pounds(it.quantity * it.pricePence)); Quiet(allergenSummary(it.allergens, it.allergenDetail)) }
    if (o.deliveryFeePence > 0) Line("Delivery", pounds(o.deliveryFeePence))
    Line("Total", pounds(o.totalPence))
    o.allergyNote?.let { Text("Allergies: $it", fontWeight = FontWeight.Bold) }
    o.note?.let { Text("Note: $it") }
}
