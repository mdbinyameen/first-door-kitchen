package uk.co.nearmade

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

internal fun showExampleCards(empty: Boolean, query: String, mode: SearchMode, day: String?, favourites: Boolean, diets: List<String>, avoid: List<String>) =
    empty && query.isBlank() && mode == SearchMode.Any && day == null && !favourites && diets.isEmpty() && avoid.isEmpty()

internal fun List<Kitchen>.examplesFor(category: String) = filter { k ->
    k.id.startsWith("preview-") && k.dishes.any { it.category == category }
}.take(3)

private const val disclaimer = "Fictional kitchens, ratings, reviews and offers. Closed for orders."

/** Examples stay local to this component. No navigation into live kitchen, map or basket screens. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun KitchenPreview(category: String? = null, inline: Boolean = false, seller: Boolean = false) {
    var open by rememberSaveable { mutableStateOf(false) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var section by rememberSaveable(category) { mutableStateOf(category ?: foodTypes.first().first) }
    var examples by remember { mutableStateOf<List<Kitchen>?>(null) }
    var retry by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    if (inline || open) LaunchedEffect(retry) {
        if (examples != null) return@LaunchedEffect
        failed = false
        try {
            examples = Session.call<KitchenList>("preview_kitchens").kitchens
        } catch (_: ApiException) { failed = true }
        catch (_: kotlinx.serialization.SerializationException) { failed = true }
    }
    val cards: @Composable (String) -> Unit = { type ->
        val items = examples?.examplesFor(type)
        when {
            failed -> TextButton({ retry++ }) { Text("Couldn’t load examples. Try again") }
            items == null -> Waiting()
            items.isEmpty() -> Quiet("No examples available for this category.")
            else -> items.forEach { k ->
                ExampleCard(k) { section = type; selected = k.id; open = true }
            }
        }
    }
    TextButton({ section = category ?: foodTypes.first().first; selected = null; open = true }) {
        Text(if (seller) "Preview how your kitchen could look" else "Explore example kitchens")
    }
    if (inline) {
        val type = foodTypes.firstOrNull { it.first == category } ?: foodTypes.first()
        Heading("Preview · ${type.third}")
        Quiet(disclaimer)
        cards(type.first)
    }
    if (!open) return
    val close = { open = false }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberBottomSheetState(SheetValue.Hidden, setOf(SheetValue.Hidden, SheetValue.Expanded))) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Title("Kitchen preview", Modifier.weight(1f))
                TextButton(close) { Text("Close") }
            }
            Text(disclaimer, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary)
            key(selected) {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 12.dp)) {
                    val kitchen = examples?.examplesFor(section)?.find { it.id == selected }
                    if (kitchen == null) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            foodTypes.forEach { (type, _, label) ->
                                FilterChip(section == type, { section = type }, { Text(label) })
                            }
                        }
                        cards(section)
                    } else {
                        TextButton({ selected = null }) { Text("Back to examples") }
                        ExampleMenu(kitchen)
                    }
                    Heading("How selling works")
                    Text("Add dish photos, prices and allergen answers. Choose collection hours, delivery options and how much notice you need.")
                    Text("Set daily portions, pause advance orders or list food to collect today. You can run offers, reward regulars and track sales and costs.", Modifier.padding(vertical = 10.dp))
                }
            }
        }
    }
}

@Composable private fun ExampleCard(k: Kitchen, open: () -> Unit) {
    val shape = RoundedCornerShape(18.dp)
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp).clip(shape).background(MaterialTheme.colorScheme.secondaryContainer)
        .clickable(role = Role.Button, onClickLabel = "View example menu", onClick = open).padding(12.dp), Arrangement.spacedBy(12.dp)) {
        FoodPicture(null, Modifier.size(76.dp), k.dishes.firstOrNull()?.category)
        Column(Modifier.weight(1f), Arrangement.spacedBy(5.dp)) {
            Text("Preview · Closed for orders", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
            Text(k.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            Text(k.dishes.joinToString { it.name })
            ExampleRating(k)
            k.offers.firstOrNull()?.let { OfferLabel("Example · ${it.label}") }
        }
    }
}

@Composable private fun ExampleRating(k: Kitchen) {
    k.rating?.let { Fact(R.drawable.ic_star, "Example rating $it / 5 · ${k.reviewCount} reviews") }
}

@Composable private fun ExampleMenu(k: Kitchen) {
    Title(k.name)
    Text(k.cuisine)
    ExampleRating(k)
    Text(k.about, Modifier.padding(vertical = 8.dp))
    Quiet("Example hours · ${k.days}, ${k.openFrom} to ${k.openTo} · ${k.noticeHours} hours’ notice")
    Quiet(if (k.offersDelivery) "Pickup or delivery · Delivery ${pounds(k.deliveryFeePence)}" else "Pickup only")
    if (k.minimumOrderPence > 0) Quiet("Minimum order · ${pounds(k.minimumOrderPence)}")
    Heading("Example menu")
    k.dishes.forEach { dish ->
        Line(dish.name, pounds(dish.pricePence))
        Quiet(dish.description)
        Text("Ingredients · ${dish.ingredients}", Modifier.padding(top = 6.dp))
        AllergenLine(dish.allergens, dish.allergenDetail)
    }
    k.offers.forEach { OfferLabel("Example · ${it.label} ${it.until}") }
    k.stampCard?.let { Text("Example stamp card · ${it.progress}") }
    if (k.reviews.isNotEmpty()) Heading("Fictional reviews")
    k.reviews.forEach {
        Fact(R.drawable.ic_star, "${it.rating} out of 5")
        Text(it.comment, Modifier.padding(bottom = 8.dp))
    }
}
