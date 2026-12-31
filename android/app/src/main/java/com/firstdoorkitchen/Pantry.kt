package com.firstdoorkitchen

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.math.BigDecimal
import java.math.RoundingMode
import kotlinx.serialization.Serializable

@Serializable data class StockItem(
    val id: String, val name: String, val unit: String, val amount: Double, val reserved: Double, val free: Double,
    val lowAt: Double, val low: Boolean, val pricePence: Int? = null, val priceAmount: Double? = null,
)
@Serializable data class RecipeItem(val name: String, val unit: String, val amount: Double)
@Serializable data class Recipe(
    val dishId: String, val name: String, val pricePence: Int, val portions: Int? = null, val costPerPortionPence: Int? = null, val items: List<RecipeItem>,
)
@Serializable data class Pantry(val items: List<StockItem>, val recipes: List<Recipe>)
@Serializable data class RecipeDraft(val portions: Int, val items: List<RecipeItem>)
@Serializable data class EstimateItem(val name: String, val unit: String, val needed: Double, val free: Double, val buy: Double, val costPence: Int? = null)
@Serializable data class Estimate(
    val items: List<EstimateItem>, val menuPence: Int, val costPence: Int? = null, val buyPence: Int? = null, val withoutRecipe: List<String>, val withoutPrice: List<String>,
)

/** What a seller types. The server keeps only g, ml and each. */
enum class Measure(val label: String, val unit: String, val times: Int) {
    G("g", "g", 1), Kg("kg", "g", 1000), Ml("ml", "ml", 1), L("litres", "ml", 1000), Each("each", "each", 1);
    companion object { fun of(amount: Double, unit: String) = entries.last { it.unit == unit && (it.times == 1 || amount >= it.times) } }
}
fun plain(amount: Double): String = BigDecimal(amount).setScale(2, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
fun measured(amount: Double, unit: String): String = Measure.of(amount, unit).let { plain(amount / it.times) + if (it == Measure.Each) "" else " ${it.label}" }
fun toUnits(text: String, measure: Measure): Double =
    text.trim().replace(',', '.').toDoubleOrNull()?.takeIf { it.isFinite() && it >= 0 }?.times(measure.times) ?: throw ApiException("Enter amounts like 500 or 1.5.")

@Composable private fun Units(measure: Measure, among: List<Measure> = Measure.entries, onChange: (Measure) -> Unit) = Box {
    var open by remember { mutableStateOf(false) }
    TextButton({ open = true }, Modifier.width(80.dp).heightIn(min = 48.dp)) { Text(measure.label) }
    DropdownMenu(open, { open = false }) { among.forEach { DropdownMenuItem({ Text(it.label) }, { onChange(it); open = false }) } }
}

@Composable fun PantryScreen(done: () -> Unit) {
    var pantry by remember { mutableStateOf<Pantry?>(null) }
    var open by rememberSaveable { mutableStateOf("") } // "party", "item:", "item:<id>" or "recipe:<dish id>"
    Refresh(open) { pantry = Session.call("get_pantry") }
    BackHandler { if (open.isEmpty()) done() else open = "" }
    val p = pantry ?: return Waiting()
    val saved: (Pantry) -> Unit = { pantry = it; open = "" }
    when {
        open == "party" -> return PartyScreen(p.recipes) { open = "" }
        open.startsWith("item:") -> return ItemForm(p.items.find { it.id == open.removePrefix("item:") }, { open = "" }, saved)
        open.startsWith("recipe:") -> p.recipes.find { it.dishId == open.removePrefix("recipe:") }?.let { return RecipeForm(it, { open = "" }, saved) }
    }
    Page {
        item {
            TextButton(done) { Text("Back") }
            Title("Stock and recipes")
            if (p.recipes.any { it.items.isNotEmpty() }) OutlinedButton({ open = "party" }, Modifier.padding(top = 8.dp)) { Text("Plan a party order") }
            Heading("Recipes")
            if (p.recipes.isEmpty()) Quiet("Add a dish to your menu first.")
        }
        items(p.recipes.size, { "recipe" + p.recipes[it].dishId }) {
            val r = p.recipes[it]
            Row(Modifier.fillMaxWidth().clickable { open = "recipe:${r.dishId}" }.padding(vertical = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                Icon(painterResource(if (r.items.isEmpty()) R.drawable.ic_add else R.drawable.ic_skillet), null)
                Column(Modifier.weight(1f)) {
                    Text(r.name, fontWeight = FontWeight.Medium)
                    Quiet(if (r.items.isEmpty()) "Add a recipe" else r.costPerPortionPence?.let { cost -> "Costs ${pounds(cost)}, sells for ${pounds(r.pricePence)}" } ?: "Add pack prices to see the cost")
                }
                Icon(painterResource(R.drawable.ic_chevron_right), null)
            }
            HorizontalDivider()
        }
        item { Heading("Stock"); if (p.items.isEmpty()) Quiet("Recipes add their ingredients here.") }
        items(p.items.size, { p.items[it].id }) {
            val s = p.items[it]
            Row(Modifier.fillMaxWidth().clickable { open = "item:${s.id}" }.padding(vertical = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                if (s.low) Icon(painterResource(R.drawable.ic_warning), "Running low", tint = MaterialTheme.colorScheme.error)
                Column(Modifier.weight(1f)) {
                    Text(s.name, fontWeight = FontWeight.Medium)
                    if (s.reserved > 0) Quiet("${measured(s.reserved, s.unit)} set aside for orders")
                }
                Text(measured(s.amount, s.unit), fontWeight = FontWeight.SemiBold, color = if (s.low) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
            }
            HorizontalDivider()
        }
        item { OutlinedButton({ open = "item:" }, Modifier.padding(top = 12.dp)) { Text("Add an ingredient") } }
    }
}

@Composable private fun ItemForm(item: StockItem?, back: () -> Unit, saved: (Pantry) -> Unit) {
    var name by rememberSaveable { mutableStateOf(item?.name.orEmpty()) }
    var measure by rememberSaveable { mutableStateOf(item?.let { Measure.of(maxOf(it.amount, it.priceAmount ?: 0.0).takeIf { most -> most > 0 } ?: 1000.0, it.unit) } ?: Measure.Kg) }
    fun shown(amount: Double?) = amount?.let { plain(it / measure.times) }.orEmpty()
    var amount by rememberSaveable { mutableStateOf(shown(item?.amount)) }
    var low by rememberSaveable { mutableStateOf(shown(item?.lowAt?.takeIf { it > 0 })) }
    var price by rememberSaveable { mutableStateOf(item?.pricePence?.let(::price).orEmpty()) }
    var pack by rememberSaveable { mutableStateOf(shown(item?.priceAmount)) }
    val unit = if (measure == Measure.Each) "" else " (${measure.label})"
    Page {
        item {
            TextButton(back) { Text("Back") }
            Title(item?.name ?: "Add an ingredient")
            Field("Name", name) { name = it }
            Row(verticalAlignment = Alignment.CenterVertically) { Text("Measured in", Modifier.weight(1f)); Units(measure) { measure = it } }
            Field("You have now$unit", amount, keyboard = KeyboardType.Decimal) { amount = it }
            Field("Warn me below$unit", low, keyboard = KeyboardType.Decimal) { low = it }
            Heading("Last pack you bought")
            Field("Price in pounds", price, keyboard = KeyboardType.Decimal) { price = it }
            Field("Pack size$unit", pack, keyboard = KeyboardType.Decimal) { pack = it }
            Act("Save", Modifier.padding(top = 12.dp), enabled = name.isNotBlank() && amount.isNotBlank()) {
                saved(Session.call("save_stock_item", "itemId" to item?.id, "name" to name, "unit" to measure.unit, "amount" to toUnits(amount, measure),
                    "lowAt" to if (low.isBlank()) 0 else toUnits(low, measure), "pricePence" to price.ifBlank { null }?.let(::pence), "priceAmount" to pack.ifBlank { null }?.let { toUnits(it, measure) }))
            }
            if (item != null) Act("Remove", Modifier.padding(top = 8.dp), quiet = true) { saved(Session.call("remove_stock_item", "itemId" to item.id)) }
        }
    }
}

private data class Part(val name: String, val amount: String, val measure: Measure)
private fun RecipeItem.part() = Measure.of(amount, unit).let { Part(name, plain(amount / it.times), it) }

@Composable private fun RecipeForm(recipe: Recipe, back: () -> Unit, saved: (Pantry) -> Unit) {
    var portions by rememberSaveable { mutableIntStateOf(recipe.portions ?: 10) }
    var parts by remember { mutableStateOf(recipe.items.map { it.part() }) }
    var drafted by remember { mutableStateOf(false) }
    Page {
        item {
            TextButton(back) { Text("Back") }
            Title(recipe.name)
            Counter("Makes $portions portions", portions, 1..1000) { portions = it }
            Act("Suggest a recipe", quiet = true) { parts = Session.call<RecipeDraft>("draft_recipe", "dishId" to recipe.dishId, "portions" to portions).items.map { it.part() }; drafted = true }
            Quiet(if (drafted) "These amounts are estimates. Check each one before you save." else "Claude, an AI service, suggests amounts from this dish's name, description and ingredients.")
            Heading("Ingredients")
        }
        items(parts.size) { i ->
            val part = parts[i]
            fun set(changed: Part) { parts = parts.toMutableList().also { it[i] = changed } }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Field("Name", part.name, Modifier.weight(1f)) { set(part.copy(name = it)) }
                Field("Amount", part.amount, Modifier.width(92.dp), keyboard = KeyboardType.Decimal) { set(part.copy(amount = it)) }
                Units(part.measure) { set(part.copy(measure = it)) }
                IconButton({ parts = parts.filterIndexed { at, _ -> at != i } }) { Icon(painterResource(R.drawable.ic_delete), "Remove ${part.name}") }
            }
        }
        item {
            OutlinedButton({ parts = parts + Part("", "", Measure.G) }) { Text("Add an ingredient") }
            Text("If this adds something new, update the dish's ingredients and allergens too. Buyers rely on them.", Modifier.padding(vertical = 12.dp))
            Act("Save recipe", enabled = parts.isNotEmpty() && parts.all { it.name.isNotBlank() && it.amount.isNotBlank() }) {
                saved(Session.call("save_recipe", "dishId" to recipe.dishId, "portions" to portions, "items" to parts.map { mapOf("name" to it.name.trim(), "unit" to it.measure.unit, "amount" to toUnits(it.amount, it.measure)) }))
            }
        }
    }
}

@Composable private fun PartyScreen(recipes: List<Recipe>, back: () -> Unit) {
    var wanted by rememberSaveable { mutableStateOf(emptyMap<String, String>()) }
    var made by remember { mutableStateOf<Estimate?>(null) }
    Page {
        item { TextButton(back) { Text("Back") }; Title("Plan a party order"); Quiet("How many portions of each?") }
        items(recipes.size, { recipes[it].dishId }) {
            val r = recipes[it]
            Field(r.name, wanted[r.dishId].orEmpty(), keyboard = KeyboardType.Number) { text -> wanted = wanted + (r.dishId to text); made = null }
        }
        item {
            Act("Work it out", Modifier.padding(vertical = 8.dp), enabled = wanted.values.any { it.isNotBlank() }) {
                made = Session.call("estimate_order", "dishes" to wanted.filterValues { it.isNotBlank() }.map { (dish, text) ->
                    mapOf("dishId" to dish, "portions" to (text.trim().toIntOrNull() ?: throw ApiException("Enter whole portions, like 50."))) })
            }
            made?.let { e ->
                Heading("Money")
                Line("Menu price", pounds(e.menuPence)); Line("Ingredients cost", e.costPence?.let(::pounds) ?: "Not known yet"); Line("You need to spend", e.buyPence?.let(::pounds) ?: "Not known yet")
                if (e.withoutRecipe.isNotEmpty()) Quiet("No recipe yet: ${e.withoutRecipe.joinToString()}")
                if (e.withoutPrice.isNotEmpty()) Quiet("No pack price yet: ${e.withoutPrice.joinToString()}")
                Quiet("Estimates only. Gas, packaging and your time are not included.")
                listOf("Buy" to e.items.filter { it.buy > 0 }, "Already have enough" to e.items.filter { it.buy <= 0 }).forEach { (title, items) ->
                    if (items.isNotEmpty()) Heading(title)
                    items.forEach { Line(it.name, measured(if (it.buy > 0) it.buy else it.needed, it.unit)) }
                }
            }
        }
    }
}
