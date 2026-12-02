package io.rularr.app.ui

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.GridView
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import io.rularr.app.RularrApp
import io.rularr.app.data.Api
import io.rularr.app.data.BrowseEntry
import io.rularr.app.data.Item
import io.rularr.app.play.Playback
import io.rularr.app.play.PlayerScreen

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val state = (application as RularrApp).state
        // UI tests: -e rularr.server <url> starts signed out against that server; -e rularr.noReporting true
        intent.getStringExtra("rularr.server")?.let { if (intent.getBooleanExtra("rularr.keepSession", false)) state.use(it) else state.startFresh(it) }
        intent.getStringExtra("rularr.autoplay")?.let { Playback.AUTOPLAY = it; Playback.AUTOPLAY_START = intent.getLongExtra("rularr.autoplayStart", 0) }
        if (intent.getBooleanExtra("rularr.noReporting", false)) Playback.REPORTING = false
        if (intent.getBooleanExtra("rularr.playbackProbe", false)) Playback.PROBING = true
        setContent {
            RularrTheme {
                CompositionLocalProvider(LocalApp provides state) {
                    Box(Modifier.fillMaxSize().background(Theme.background)) { Root() }
                }
            }
        }
    }
}

@Composable
private fun Root() {
    val app = LocalApp.current
    when {
        app.checking -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        app.unreachable != null && app.me == null -> Unreachable()
        app.me == null -> SetupScreen()
        else -> Main()
    }
}

private data class TabDef(val route: String, val title: String, val icon: androidx.compose.ui.graphics.vector.ImageVector)

/** Navigation: phones get tabs at the bottom; the TV and wide screens (tablets, unfolded foldables) a rail on the left */
@Composable
private fun Main() {
    val app = LocalApp.current
    val nav = rememberNavController()
    val tabs = listOfNotNull(
        TabDef("home", L("Home"), Icons.Filled.Home),
        TabDef("library", L("Library"), Icons.Filled.GridView),
        TabDef("discover", L("Discover"), Icons.Filled.AutoAwesome).takeIf { app.seerr },
        TabDef("search", L("Search"), Icons.Filled.Search),
        TabDef("settings", L("Settings"), Icons.Filled.Settings),
    )
    val entry by nav.currentBackStackEntryAsState()
    val current = entry?.destination?.route
    val playing = current?.startsWith("play") == true
    val rail = app.isTv || LocalConfiguration.current.screenWidthDp >= 600
    fun go(r: String) = nav.navigate(r) { popUpTo(nav.graph.findStartDestination().id) { saveState = true }; launchSingleTop = true; restoreState = true }

    Scaffold(
        containerColor = Theme.background,
        bottomBar = {
            if (!rail && !playing) NavigationBar {
                tabs.forEach { t -> NavigationBarItem(current == t.route, { go(t.route) }, { Icon(t.icon, t.title) }, label = { Text(t.title) }, modifier = Modifier.testTag("tab-${t.route}")) }
            }
        },
    ) { pad ->
        Row(Modifier.fillMaxSize().padding(if (playing) androidx.compose.foundation.layout.PaddingValues() else pad)) {
            if (rail && !playing) NavigationRail(containerColor = Theme.background) {
                tabs.forEach { t -> NavigationRailItem(current == t.route, { go(t.route) }, { Icon(t.icon, t.title) }, label = { Text(t.title) },
                    modifier = Modifier.tvFocus(app.isTv).testTag("tab-${t.route}")) }
            }
            Graph(nav)
        }
    }
}

fun NavHostController.openItem(i: Item) = navigate("item/${i.peer ?: "-"}/${i.Id}")
fun NavHostController.openSeerr(type: String, id: Int) = navigate("seerr/$type/$id")
fun NavHostController.play(i: Item, fromStart: Boolean = false) = navigate("play/${i.peer ?: "-"}/${i.Id}?start=$fromStart")
fun NavHostController.browse(e: BrowseEntry) = navigate("browse?name=${Api.enc(e.name)}&path=${Api.enc(e.path)}&type=${e.mediaType}")

@Composable
private fun Graph(nav: NavHostController) {
    NavHost(nav, startDestination = "home") {
        composable("home") { HomeScreen(nav) }
        composable("library") { LibraryScreen(nav) }
        composable("discover") { DiscoverScreen(nav) }
        composable("search") { SearchScreen(nav) }
        composable("settings") { SettingsScreen() }
        composable("item/{peer}/{id}") { b ->
            DetailScreen(nav, b.arguments?.getString("id")!!, b.arguments?.getString("peer")?.takeIf { it != "-" })
        }
        composable("seerr/{type}/{id}") { b -> SeerrDetailScreen(nav, b.arguments?.getString("type")!!, b.arguments?.getString("id")!!.toInt()) }
        composable("browse?name={name}&path={path}&type={type}", listOf(navArgument("name") { type = NavType.StringType }, navArgument("path") { type = NavType.StringType }, navArgument("type") { type = NavType.StringType })) { b ->
            BrowseGridScreen(nav, BrowseEntry(b.arguments?.getString("name") ?: "", b.arguments?.getString("path") ?: "", b.arguments?.getString("type") ?: "movie"))
        }
        composable("play/{peer}/{id}?start={start}", listOf(navArgument("start") { type = NavType.BoolType; defaultValue = false })) { b ->
            PlayerScreen(b.arguments?.getString("id")!!, b.arguments?.getString("peer")?.takeIf { it != "-" }, b.arguments?.getBoolean("start") ?: false) { nav.popBackStack() }
        }
    }
    // UI tests: straight into the player (after the NavHost above has set its graph)
    androidx.compose.runtime.LaunchedEffect(Unit) { Playback.AUTOPLAY?.let { id -> Playback.AUTOPLAY = null; nav.navigate("play/-/$id") } }
}
