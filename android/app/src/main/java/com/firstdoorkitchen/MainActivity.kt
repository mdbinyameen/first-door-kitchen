package com.firstdoorkitchen

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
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
@Serializable data class KitchenPage(val id: String)
@Serializable data object BasketPage
@Serializable data class OrderPage(val id: String)
@Serializable data class SellerOrderPage(val id: String)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent { FirstDoorTheme { Main() } }
    }
}

@Composable private fun Main() {
    val nav = rememberNavController()
    val here by nav.currentBackStackEntryAsState()
    val shopping = here?.destination?.let { it.hasRoute(Nearby::class) || it.hasRoute(KitchenPage::class) } == true
    Scaffold(bottomBar = {
        Column {
        Basket.current?.takeIf { shopping }?.let { basket ->
            Button({ nav.navigate(BasketPage) }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).heightIn(min = 52.dp)) {
                Icon(painterResource(R.drawable.ic_shopping_basket), null)
                Text("View basket (${basket.size})", Modifier.weight(1f).padding(horizontal = 12.dp)); Text(pounds(basket.subtotalPence))
            }
        }
        NavigationBar {
            listOf(Triple(Nearby, "Nearby", R.drawable.ic_restaurant), Triple(Orders, "Orders", R.drawable.ic_receipt_long), Triple(Selling, "My kitchen", R.drawable.ic_skillet), Triple(Account, "Account", R.drawable.ic_person)).forEach { (route, label, icon) ->
                val selected = here?.destination?.hasRoute(route::class) == true
                NavigationBarItem(selected, {
                    nav.navigate(route) { popUpTo(nav.graph.findStartDestination().id) { saveState = true }; launchSingleTop = true; restoreState = true }
                }, icon = { Icon(painterResource(icon), null) }, label = { Text(label) })
            }
        }
        }
    }) { space ->
        NavHost(nav, Nearby, Modifier.padding(space).imePadding()) {
            composable<Nearby> { BrowseScreen { nav.navigate(KitchenPage(it)) } }
            composable<KitchenPage> { entry -> KitchenScreen(entry.toRoute<KitchenPage>().id) }
            composable<BasketPage> { BasketScreen({ nav.popBackStack() }) { nav.navigate(OrderPage(it)) { popUpTo<BasketPage> { inclusive = true } } } }
            composable<Orders> { SignedIn("See your orders") { OrdersScreen { nav.navigate(OrderPage(it)) } } }
            composable<OrderPage> { entry -> OrderScreen(entry.toRoute<OrderPage>().id) }
            composable<Selling> { SignedIn("Sell from your kitchen") { SellerScreen { nav.navigate(SellerOrderPage(it)) } } }
            composable<SellerOrderPage> { entry -> SellerOrderScreen(entry.toRoute<SellerOrderPage>().id) }
            composable<Account> { SignedIn("Your account") { AccountScreen() } }
        }
    }
}

@Composable fun Page(footer: @Composable () -> Unit = {}, content: LazyListScope.() -> Unit) = Column {
    LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(20.dp), content = content)
    footer()
}

/**
 * Loads now and then every [everySeconds] while the screen is visible.
 * Remote push replaces the repeat once a Firebase key exists.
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
            TextButton({ isNew = !isNew }) { Text(if (isNew) "I already have an account" else "Create an account") }
        }
    }
}

@Composable private fun AccountScreen() {
    var notices by remember { mutableStateOf<List<Notice>>(emptyList()) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    var email by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    Refresh { notices = Session.call<NoticeList>("list_notifications").notifications }
    Page {
        item { Title("Account"); Heading("Updates"); if (notices.isEmpty()) Quiet("Order updates and last calls from kitchens you follow appear here.") }
        items(notices.size, { notices[it].id }) { Column(Modifier.padding(vertical = 8.dp)) { Text(notices[it].title, fontWeight = FontWeight.SemiBold); Text(notices[it].body) } }
        item {
            TextButton({ Session.signOut() }) { Text("Sign out") }
            TextButton({ deleting = !deleting }) { Text("Delete account") }
            if (deleting) {
                Text("This removes your details and closes your kitchen if you have one. It can't be undone.")
                Field("Email", email, keyboard = KeyboardType.Email) { email = it }
                Field("Password", password, keyboard = KeyboardType.Password) { password = it }
                Act("Delete account", enabled = email.isNotBlank() && password.isNotEmpty(), quiet = true) { Session.deleteAccount(email, password) }
            }
        }
    }
}
