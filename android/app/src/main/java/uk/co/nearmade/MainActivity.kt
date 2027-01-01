package uk.co.nearmade

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import kotlinx.coroutines.delay
import kotlinx.serialization.Serializable

@Serializable data object Nearby
@Serializable data object Orders
@Serializable data object Selling
@Serializable data object Account
@Serializable data object Notifications
@Serializable data class KitchenPage(val id: String)
@Serializable data object BasketPage
@Serializable data class OrderPage(val id: String)
@Serializable data class SellerOrderPage(val id: String)

class MainActivity : ComponentActivity() {
    private var fromAlert by mutableStateOf(false)
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); fromAlert = intent.action == Alerts.OPEN }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) fromAlert = intent.action == Alerts.OPEN
        setContent { NearmadeTheme { Main(fromAlert) { fromAlert = false } } }
    }
}

@Composable private fun Main(fromAlert: Boolean, onAlertShown: () -> Unit) {
    val nav = rememberNavController()
    val context = LocalContext.current
    val askForAlerts = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {}
    val here by nav.currentBackStackEntryAsState()
    val nearby = here?.destination?.hasRoute(Nearby::class) != false
    val shopping = here?.destination?.let { it.hasRoute(Nearby::class) || it.hasRoute(KitchenPage::class) } == true
    val token by Session.token.collectAsStateWithLifecycle()
    val updates by Session.updates.collectAsStateWithLifecycle()
    val waiting = if (token == null) 0 else updates.orEmpty().count { it.state == "todo" }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(token) {
        Session.updates.value = null
        if (token != null && Alerts.start(context) && Build.VERSION.SDK_INT >= 33) askForAlerts.launch(Manifest.permission.POST_NOTIFICATIONS)
        // Keeps the list fresh while it is on screen. Alerts cover the rest of the time.
        if (token != null) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { while (true) { try { Session.loadUpdates() } catch (_: ApiException) {}; delay(30_000) } }
    }
    LaunchedEffect(fromAlert) { if (fromAlert) { nav.navigate(Notifications) { launchSingleTop = true }; onAlertShown() } }
    val onTab = here?.destination?.let { it.hasRoute(Nearby::class) || it.hasRoute(Orders::class) || it.hasRoute(Selling::class) } == true
    val icons: @Composable () -> Unit = {
        BadgedBox({ if (waiting > 0) Badge { Text("$waiting") } }) {
            RoundButton(R.drawable.ic_notifications, if (waiting > 0) "Notifications, $waiting to do" else "Notifications") { nav.navigate(Notifications) { launchSingleTop = true } }
        }
        RoundButton(R.drawable.ic_person, "Account") { nav.navigate(Account) { launchSingleTop = true } }
    }
    Scaffold(contentWindowInsets = WindowInsets.systemBars.only(WindowInsetsSides.Horizontal), topBar = {
        // Nearby and a kitchen draw their own top, up to the edge of the screen.
        if (onTab && !nearby) Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 20.dp, vertical = 4.dp), Arrangement.spacedBy(8.dp, Alignment.End)) { icons() }
        else if (!shopping) Spacer(Modifier.fillMaxWidth().statusBarsPadding())
    }, bottomBar = {
        Column {
        Basket.current?.takeIf { shopping }?.let { basket ->
            Button({ nav.navigate(BasketPage) }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).heightIn(min = 56.dp), shape = wide) {
                Icon(painterResource(R.drawable.ic_shopping_basket), null)
                Text("View basket (${basket.size})", Modifier.weight(1f).padding(horizontal = 12.dp)); Text(pounds(basket.subtotalPence), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
            }
        }
        NavigationBar {
            listOf(Triple(Nearby, "Nearby", R.drawable.ic_restaurant), Triple(Orders, "Orders", R.drawable.ic_receipt_long), Triple(Selling, "My kitchen", R.drawable.ic_skillet)).forEach { (route, label, icon) ->
                val selected = here?.destination?.hasRoute(route::class) == true
                NavigationBarItem(selected, {
                    nav.navigate(route) { popUpTo(nav.graph.findStartDestination().id) { saveState = true }; launchSingleTop = true; restoreState = true }
                }, icon = { Icon(painterResource(icon), null) }, label = { Text(label) }, colors = NavigationBarItemDefaults.colors(
                    selectedIconColor = MaterialTheme.colorScheme.onPrimaryContainer, indicatorColor = MaterialTheme.colorScheme.primaryContainer, selectedTextColor = MaterialTheme.colorScheme.primary))
            }
        }
        }
    }) { space ->
        NavHost(nav, Nearby, Modifier.padding(space).imePadding()) {
            composable<Nearby> { BrowseScreen(icons) { nav.navigate(KitchenPage(it)) } }
            composable<KitchenPage> { entry -> KitchenScreen(entry.toRoute<KitchenPage>().id) { nav.popBackStack() } }
            composable<BasketPage> { BasketScreen({ nav.popBackStack() }) { nav.navigate(OrderPage(it)) { popUpTo<BasketPage> { inclusive = true } } } }
            composable<Orders> { SignedIn("See your orders") { OrdersScreen { nav.navigate(OrderPage(it)) } } }
            composable<OrderPage> { entry -> OrderScreen(entry.toRoute<OrderPage>().id) { nav.navigate(BasketPage) } }
            composable<Selling> { SignedIn("Sell from your kitchen") { SellerScreen { nav.navigate(SellerOrderPage(it)) } } }
            composable<SellerOrderPage> { entry -> SellerOrderScreen(entry.toRoute<SellerOrderPage>().id) }
            composable<Account> { SignedIn("Your account") { AccountScreen() } }
            composable<Notifications> { SignedIn("Your notifications") { NotificationsScreen { u ->
                when (u.opens) {
                    "order" -> nav.navigate(OrderPage(u.orderId!!))
                    "kitchenOrder" -> nav.navigate(SellerOrderPage(u.orderId!!))
                    else -> nav.navigate(Selling) { popUpTo(nav.graph.findStartDestination().id) { saveState = true }; launchSingleTop = true }
                }
            } } }
        }
    }
}

@Composable fun Page(state: LazyListState = rememberLazyListState(), top: Dp = 20.dp, footer: @Composable () -> Unit = {}, content: LazyListScope.() -> Unit) = Column {
    LazyColumn(Modifier.weight(1f), state, contentPadding = PaddingValues(20.dp, top, 20.dp, 20.dp), content = content)
    footer()
}

/**
 * Loads now and then every [everySeconds] while the screen is visible.
 */
@Composable fun Refresh(vararg keys: Any?, everySeconds: Int? = null, load: suspend () -> Unit) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var problem by remember { mutableStateOf<String?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var attempt by remember { mutableStateOf(0) }
    LaunchedEffect(attempt, *keys) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            do {
                try { load(); loaded = true } catch (e: ApiException) { if (!loaded) problem = e.message }
                everySeconds?.let { delay(it * 1000L) }
            } while (everySeconds != null)
        }
    }
    // Nothing is on screen yet, so closing the message tries again instead of leaving a spinner.
    Problem(problem) { problem = null; if (!loaded) attempt++ }
}

@Composable fun SignedIn(title: String, content: @Composable () -> Unit) {
    val token by Session.token.collectAsStateWithLifecycle()
    if (token != null) return content()
    var isNew by rememberSaveable { mutableStateOf(false) }
    var name by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var sentTo by rememberSaveable { mutableStateOf<String?>(null) }
    Page {
        item {
            Title(title)
            if (isNew) Field("Name", name) { name = it }
            Field("Email", email, keyboard = KeyboardType.Email) { email = it }
            Field("Password", password, keyboard = KeyboardType.Password) { password = it }
            if (isNew) Quiet("Use at least 10 characters.")
            Act(if (isNew) "Create account" else "Sign in", enabled = email.isNotBlank() && password.isNotEmpty() && (!isNew || name.isNotBlank())) {
                Session.signIn(email, password, name.takeIf { isNew })
            }
            if (!isNew) {
                Act("Forgot password?", Modifier.padding(top = 8.dp), enabled = email.isNotBlank(), quiet = true) { Session.forgotPassword(email); sentTo = email.trim() }
                sentTo?.let { Text("If $it has an account, we sent a link to choose a new password. Check your spam folder too.", Modifier.padding(top = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }) }
            }
            TextButton({ isNew = !isNew }) { Text(if (isNew) "I already have an account" else "Create an account") }
        }
    }
}

@Composable private fun NotificationsScreen(onOpen: (Update) -> Unit) {
    val updates by Session.updates.collectAsStateWithLifecycle()
    var all by rememberSaveable { mutableStateOf(false) }
    Refresh(everySeconds = 15) { Session.loadUpdates() }
    val list = updates ?: return Waiting()
    val todo = list.filter { it.state == "todo" }
    val doing = list.filter { it.state == "doing" }
    val past = list - todo.toSet() - doing.toSet()
    Page {
        item {
            Title("Notifications")
            Row(Modifier.fillMaxWidth().padding(vertical = 16.dp), Arrangement.spacedBy(10.dp)) {
                Tally("todo", todo.size, "To do", Modifier.weight(1f)); Tally("doing", doing.size, "In progress", Modifier.weight(1f))
                Tally("done", past.count { it.state == "done" }, "Done", Modifier.weight(1f))
            }
        }
        if (todo.isNotEmpty()) { item { Heading("To do") }; items(todo.size, { todo[it].id }) { UpdateRow(todo[it], onOpen) } }
        if (doing.isNotEmpty()) { item { Heading("In progress") }; items(doing.size, { doing[it].id }) { UpdateRow(doing[it], onOpen) } }
        if (past.isNotEmpty()) {
            val shown = if (all) past else past.take(5)
            item { Heading("Earlier") }; items(shown.size, { shown[it].id }) { UpdateRow(shown[it], onOpen) }
            if (past.size > shown.size) item { TextButton({ all = true }) { Text("Show all ${past.size}") } }
        }
    }
}

@Composable private fun AccountScreen() {
    var deleting by rememberSaveable { mutableStateOf(false) }
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    Page {
        item {
            Title("Account")
            TextButton({ Session.signOut() }) { Icon(painterResource(R.drawable.ic_logout), null); Text("Sign out", Modifier.padding(start = 12.dp)) }
            TextButton({ deleting = !deleting }) { Icon(painterResource(R.drawable.ic_delete), null); Text("Delete account", Modifier.padding(start = 12.dp)) }
            if (deleting) {
                Text("This removes your details and closes your kitchen if you have one. It can't be undone.")
                Field("Email", email, keyboard = KeyboardType.Email) { email = it }
                Field("Password", password, keyboard = KeyboardType.Password) { password = it }
                Act("Delete account", enabled = email.isNotBlank() && password.isNotEmpty(), quiet = true) { Session.deleteAccount(email, password) }
            }
        }
    }
}

/** Colour, picture and words together, so nothing depends on seeing colour. */
private fun look(state: String): Triple<Int, Color, Color> = when (state) {
    "todo" -> Triple(R.drawable.ic_error, Color(0xFFFFB74D), Color(0xFF3A2100))
    "doing" -> Triple(R.drawable.ic_timer, Color(0xFF8CCBF0), Color(0xFF00304A))
    "done" -> Triple(R.drawable.ic_check_circle, Color(0xFF8FD6A0), Color(0xFF05391A))
    "stopped" -> Triple(R.drawable.ic_cancel, Color(0xFFC9CED3), Color(0xFF2B3136))
    else -> Triple(R.drawable.ic_campaign, Color(0xFFC9CED3), Color(0xFF2B3136))
}

@Composable private fun Tally(state: String, count: Int, label: String, modifier: Modifier) {
    val (icon, back, front) = look(state)
    Column(modifier.background(back, RoundedCornerShape(20.dp)).padding(14.dp).clearAndSetSemantics { contentDescription = "$count $label" }) {
        Icon(painterResource(icon), null, tint = front)
        Text("$count", color = front, style = MaterialTheme.typography.headlineMedium, fontWeight = FontWeight.Bold)
        Text(label, color = front, style = MaterialTheme.typography.labelLarge, maxLines = 1)
    }
}

@Composable private fun UpdateRow(u: Update, onOpen: (Update) -> Unit) {
    val (icon, back, front) = look(u.state)
    Row(
        Modifier.fillMaxWidth().then(if (u.opens != null) Modifier.clickable { onOpen(u) } else Modifier).padding(vertical = 10.dp).semantics(mergeDescendants = true) {},
        Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
    ) {
        Icon(painterResource(icon), null, Modifier.background(back, CircleShape).padding(8.dp), tint = front)
        Column(Modifier.weight(1f)) {
            Text(u.title, fontWeight = FontWeight.SemiBold)
            if (u.state == "news") Quiet(u.label)
            u.dueAt?.let { Quiet(shortTime(it)) }
        }
        Column(horizontalAlignment = Alignment.End) {
            u.amountPence?.let { Text(pounds(it) + if (u.payWith == "cash") " cash" else if (u.payWith == "card") " card" else "", fontWeight = FontWeight.Medium) }
            if (u.state != "news") Text(u.label, Modifier.widthIn(max = 130.dp).background(back, RoundedCornerShape(50)).padding(horizontal = 10.dp, vertical = 4.dp), color = front, style = MaterialTheme.typography.labelMedium, textAlign = TextAlign.Center)
        }
    }
}
