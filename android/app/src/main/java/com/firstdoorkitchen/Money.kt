package com.firstdoorkitchen

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import java.time.DateTimeException
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable

@Serializable data class BillLine(val name: String, val unit: String, val amount: Double? = null, val pricePence: Int, val forCooking: Boolean)
@Serializable data class Bill(val shop: String? = null, val day: String? = null, val items: List<BillLine>, val totalPence: Int? = null, val addsUp: Boolean? = null)
@Serializable data class DishMoney(val name: String, val portions: Int, val salesPence: Int, val ingredientsPence: Int? = null)
@Serializable data class Cost(val id: String, val day: String, val kind: String, val note: String, val pence: Int)
@Serializable data class Money(
    val month: String, val orderCount: Int, val salesPence: Int, val commissionPence: Int, val costsPence: Int, val profitPence: Int, val dishes: List<DishMoney>, val costs: List<Cost>,
)

private val dayFormat = DateTimeFormatter.ofPattern("d/M/uuuu", Locale.UK)
private fun isoDay(text: String) = try { LocalDate.parse(text.trim(), dayFormat).toString() } catch (e: DateTimeException) { throw ApiException("Enter the date like 31/12/2026.") }
private fun shownDay(iso: String?) = (iso?.let(LocalDate::parse) ?: LocalDate.now(ukTime)).format(dayFormat)

@Composable fun MoneyScreen(done: () -> Unit) {
    var money by remember { mutableStateOf<Money?>(null) }
    var month by rememberSaveable { mutableStateOf(YearMonth.now(ukTime).toString()) }
    var open by rememberSaveable { mutableStateOf("") } // "bill" or "cost"
    var problem by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Refresh(month, open) { money = Session.call("get_money", "month" to month) }
    BackHandler { if (open.isEmpty()) done() else open = "" }
    if (open == "bill") return BillForm { open = "" }
    if (open == "cost") return CostForm { open = "" }
    val m = money ?: return Waiting()
    val shown = YearMonth.parse(month)
    Problem(problem) { problem = null }
    Page {
        item {
            TextButton(done) { Text("Back") }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Title(shown.format(DateTimeFormatter.ofPattern("MMMM uuuu", Locale.UK)), Modifier.weight(1f))
                TextButton({ month = shown.minusMonths(1).toString() }) { Text("Earlier") }
                if (shown < YearMonth.now(ukTime)) TextButton({ month = shown.plusMonths(1).toString() }) { Text("Later") }
            }
            Line("Sales, ${m.orderCount} ${if (m.orderCount == 1) "order" else "orders"}", pounds(m.salesPence)); Line("Commission", pounds(-m.commissionPence)); Line("Your costs", pounds(-m.costsPence))
            HorizontalDivider(Modifier.padding(vertical = 4.dp))
            Line(if (m.profitPence < 0) "Loss" else "Profit", pounds(m.profitPence))
            Quiet("Before tax and Stripe's card fees.")
            Row(Modifier.padding(top = 12.dp), Arrangement.spacedBy(8.dp)) { OutlinedButton({ open = "bill" }) { Text("Scan a bill") }; OutlinedButton({ open = "cost" }) { Text("Add a cost") } }
            if (m.dishes.isNotEmpty()) Heading("By dish")
            m.dishes.forEach { d ->
                Line("${d.portions} × ${d.name}", pounds(d.salesPence))
                Quiet(d.ingredientsPence?.let { "Ingredients about ${pounds(it)}" } ?: "Add its recipe and pack prices to see the cost")
            }
            if (m.costs.isNotEmpty()) Heading("Costs")
        }
        items(m.costs.size, { m.costs[it].id }) {
            val c = m.costs[it]
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) { Text(c.note.ifEmpty { c.kind.capital() }); Quiet("${LocalDate.parse(c.day).format(DateTimeFormatter.ofPattern("d MMM", Locale.UK))}, ${c.kind}") }
                Text(pounds(c.pence), fontWeight = FontWeight.Medium)
                IconButton({ scope.launch { try { Session.run("remove_cost", "costId" to c.id); money = Session.call("get_money", "month" to month) } catch (e: ApiException) { problem = e.message } } }) {
                    Icon(painterResource(R.drawable.ic_delete), "Remove ${c.note.ifEmpty { c.kind }}")
                }
            }
        }
    }
}

@Composable private fun CostForm(back: () -> Unit) {
    var kind by rememberSaveable { mutableStateOf("gas") }
    var cost by rememberSaveable { mutableStateOf("") }
    var day by rememberSaveable { mutableStateOf(shownDay(null)) }
    var note by rememberSaveable { mutableStateOf("") }
    Page {
        item {
            TextButton(back) { Text("Back") }; Title("Add a cost")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) { listOf("gas", "packaging", "travel", "groceries", "other").forEach { FilterChip(kind == it, { kind = it }, { Text(it.capital()) }) } }
            Field("Cost in pounds", cost, keyboard = KeyboardType.Decimal) { cost = it }
            Field("Date", day) { day = it }; Field("Note, if you like", note) { note = it }
            Act("Save", Modifier.padding(top = 12.dp), enabled = cost.isNotBlank()) { Session.run("add_cost", "day" to isoDay(day), "kind" to kind, "note" to note, "pence" to pence(cost)); back() }
        }
    }
}

private data class Bought(val name: String, val amount: String, val measure: Measure, val price: String)

@Composable private fun BillForm(back: () -> Unit) {
    var photo by remember { mutableStateOf<ByteArray?>(null) }
    var bill by remember { mutableStateOf<Bill?>(null) }
    var lines by remember { mutableStateOf(emptyList<Bought>()) }
    var shop by rememberSaveable { mutableStateOf("") }
    var day by rememberSaveable { mutableStateOf(shownDay(null)) }
    Page {
        item {
            TextButton(back) { Text("Back") }; Title("Scan a bill")
            PhotoField("Photo of the bill", null, photo, polish = false) { photo = it }
            Act("Read the bill", Modifier.padding(top = 8.dp), enabled = photo != null, quiet = bill != null) {
                val read = Session.call<Bill>("read_bill", "photo" to photo!!.base64())
                bill = read; shop = read.shop.orEmpty(); read.day?.let { day = shownDay(it) }
                lines = read.items.filter { it.forCooking }.map { i -> Measure.of(i.amount ?: 0.0, i.unit).let { Bought(i.name, i.amount?.let { a -> plain(a / it.times) }.orEmpty(), it, price(i.pricePence)) } }
            }
            Quiet("Cover any names or card numbers first. The photo goes to Claude, an AI service, to be read. We don't keep it.")
            bill?.let {
                if (it.addsUp == false) Text("The lines don't add up to the bill's total of ${pounds(it.totalPence ?: 0)}. Check for a missed or wrong line.", Modifier.padding(vertical = 8.dp), fontWeight = FontWeight.Bold)
                Field("Shop", shop) { text -> shop = text }; Field("Date", day) { text -> day = text }
                Heading("Check each line")
                val home = it.items.filter { i -> !i.forCooking }
                if (home.isNotEmpty()) Quiet("Left out: ${home.joinToString { i -> i.name }}")
            }
        }
        items(lines.size) { i ->
            val line = lines[i]
            fun set(changed: Bought) { lines = lines.toMutableList().also { it[i] = changed } }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Field("Name", line.name, Modifier.weight(1f)) { set(line.copy(name = it)) }
                IconButton({ lines = lines.filterIndexed { at, _ -> at != i } }) { Icon(painterResource(R.drawable.ic_delete), "Remove ${line.name}") }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Field(if (line.amount.isBlank()) "How much?" else "Amount", line.amount, Modifier.weight(1f), keyboard = KeyboardType.Decimal) { set(line.copy(amount = it)) }
                Units(line.measure) { set(line.copy(measure = it)) }
                Field("Paid, in pounds", line.price, Modifier.weight(1f), keyboard = KeyboardType.Decimal) { set(line.copy(price = it)) }
            }
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
        }
        if (bill != null) item {
            Act("Add to stock and costs", enabled = lines.isNotEmpty() && lines.all { it.name.isNotBlank() && it.amount.isNotBlank() && it.price.isNotBlank() }) {
                Session.run("save_bill", "day" to isoDay(day), "shop" to shop, "items" to lines.map { mapOf("name" to it.name.trim(), "unit" to it.measure.unit, "amount" to toUnits(it.amount, it.measure), "pricePence" to pence(it.price)) })
                back()
            }
        }
    }
}
