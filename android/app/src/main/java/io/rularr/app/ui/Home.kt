package io.rularr.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Apps
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import io.rularr.app.data.Api
import io.rularr.app.data.BrowseEntry
import io.rularr.app.data.HomeServiceRow
import io.rularr.app.data.HomeServices
import io.rularr.app.data.Item
import io.rularr.app.data.MediaRequest
import io.rularr.app.data.Peer
import io.rularr.app.data.RequestPage
import io.rularr.app.data.SeerrPage
import io.rularr.app.data.SeerrResult
import io.rularr.app.data.UpcomingEpisode
import kotlinx.coroutines.delay
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

private const val FIELDS = "PrimaryImageAspectRatio,ProductionYear,Overview,Genres,CommunityRating,OfficialRating,RunTimeTicks"

@Composable
fun HomeScreen(nav: NavHostController) {
    val app = LocalApp.current
    val api = app.api ?: return
    val me = app.me ?: return
    var resume by remember { mutableStateOf(listOf<Item>()) }
    var latest by remember { mutableStateOf(listOf<Item>()) }
    var friends by remember { mutableStateOf(listOf<Pair<Peer, List<Item>>>()) }
    var trending by remember { mutableStateOf(listOf<SeerrResult>()) }
    var services by remember { mutableStateOf(listOf<Pair<HomeServiceRow, List<SeerrResult>>>()) }
    var upcoming by remember { mutableStateOf(listOf<UpcomingEpisode>()) }
    val requests = rememberRequests()

    LaunchedEffect(me.userId) {
        val res = runCatching { api.list("/UserItems/Resume?userId=${me.userId}&Limit=16&MediaTypes=Video&Fields=$FIELDS", null) }.getOrDefault(emptyList())
        val next = runCatching { api.list("/Shows/NextUp?userId=${me.userId}&Limit=12&Fields=$FIELDS", null) }.getOrDefault(emptyList())
        val seen = res.map { it.SeriesId ?: it.Id }.toSet()
        resume = res + next.filter { (it.SeriesId ?: it.Id) !in seen }
        latest = runCatching { api.items(mapOf("userId" to me.userId, "IncludeItemTypes" to "Movie,Series", "Recursive" to "true", "SortBy" to "DateCreated",
            "SortOrder" to "Descending", "Limit" to "24", "Fields" to FIELDS), null) }.getOrDefault(emptyList())
        upcoming = runCatching { api.get<List<UpcomingEpisode>>("/api/upcoming") }.getOrDefault(emptyList())
        app.loadPeers()
        friends = app.peers.mapNotNull { p ->
            val items = p.libraries.flatMap { lib -> runCatching { api.items(mapOf("userId" to me.userId, "ParentId" to lib.Id, "Recursive" to "true",
                "IncludeItemTypes" to "Movie,Series", "SortBy" to "DateCreated", "SortOrder" to "Descending", "Limit" to "20", "Fields" to FIELDS), p.id) }.getOrDefault(emptyList()) }
            if (items.isEmpty()) null else p to items
        }
        if (app.seerr) {
            trending = runCatching { api.get<SeerrPage>("/api/seerr/discover/trending").results.filter { it.mediaType == "movie" || it.mediaType == "tv" } }.getOrDefault(emptyList())
            // the streaming-service rows: the server decides which
            val rows = runCatching { api.get<HomeServices>("/api/seerr/home").rows }.getOrDefault(emptyList())
            services = rows.mapNotNull { row ->
                val r = runCatching { api.get<SeerrPage>(row.path + "?page=1").results }.getOrDefault(emptyList())
                if (r.isEmpty()) null else row to r.map { if (it.mediaType == null) it.copy(mediaType = row.mediaType) else it }
            }
        }
    }

    val tv = isTv()
    val openSeerr = { s: SeerrResult -> nav.openSeerr(s.mediaType ?: "movie", s.id) }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 40.dp)) {
        (resume.firstOrNull() ?: latest.firstOrNull())?.let { hero -> item { Hero(hero, { nav.play(it) }, { nav.openItem(it) }) } }
        if (resume.isNotEmpty()) item { CardRow(L("Continue watching")) { items(resume, { it.key }) { WideCard(it) { i -> nav.play(i) } } } }
        if (upcoming.isNotEmpty()) item { CardRow(L("Upcoming episodes")) { items(upcoming, { "${it.tvdbId}-${it.season}-${it.episode}" }) { UpcomingCard(it) } } }
        if (app.seerr && requests.isNotEmpty()) item { CardRow(L("Your requests")) { items(requests, { it.id }) { RequestCard(it) { r -> openRequest(nav, r) } } } }
        if (latest.isNotEmpty()) item { CardRow(L("New in the library")) { items(latest, { it.key }) { PosterCard(it) { i -> nav.openItem(i) } } } }
        friends.forEach { (p, list) -> item { CardRow(L("From %s", p.name)) { items(list, { it.key }) { PosterCard(it) { i -> nav.openItem(i) } } } } }
        if (trending.isNotEmpty()) item { CardRow(L("Trending")) { items(trending, { it.id }) { SeerrCard(it, openSeerr) } } }
        services.forEach { (row, list) ->
            item {
                CardRow(row.title) {
                    items(list, { it.id }) { SeerrCard(it, openSeerr) }
                    item {
                        val w = Sizes.poster(tv)
                        Tile({ nav.browse(BrowseEntry(row.name, row.path, row.mediaType)) }, Modifier.size(w, w * 1.5f), tag = "see-all-${row.name}") {
                            Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                                Icon(Icons.Filled.Apps, null, Modifier.size(36.dp)); Text(L("See all"), fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            }
        }
    }
}

fun openRequest(nav: NavHostController, r: MediaRequest) {
    val id = r.media.jellyfinMediaId
    if (r.phase == MediaRequest.Phase.Ready && id != null) nav.navigate("item/-/$id") else nav.openSeerr(r.type, r.media.tmdbId)
}

/** my Seerr requests, refreshed every 15 s while visible (progress moves) */
@Composable
fun rememberRequests(take: Int = 20): List<MediaRequest> {
    val app = LocalApp.current
    var list by remember { mutableStateOf(listOf<MediaRequest>()) }
    LaunchedEffect(app.seerr) {
        val api = app.api ?: return@LaunchedEffect
        if (!app.seerr) return@LaunchedEffect
        while (true) {
            runCatching { api.get<RequestPage>("/api/seerr/requests?mine=1&take=$take").results }.getOrNull()?.let { r ->
                val rank = { m: MediaRequest -> when (m.phase) { MediaRequest.Phase.Coming -> 0; MediaRequest.Phase.Ready -> 2
                    MediaRequest.Phase.Failed, MediaRequest.Phase.Declined -> 3; else -> 1 } }
                list = r.sortedBy(rank)
            }
            delay(15_000)
        }
    }
    return list
}

/** the banner on top of Home: the first title to continue (or the newest) */
@Composable
private fun Hero(item: Item, play: (Item) -> Unit, info: (Item) -> Unit) {
    val api = LocalApp.current.api ?: return
    val tv = isTv()
    Box(Modifier.fillMaxWidth().height(if (tv) 400.dp else 340.dp)) {
        RemoteImage(api.backdrop(item), Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Theme.background.copy(alpha = 0.5f), Theme.background))))
        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(Theme.background.copy(alpha = 0.8f), Color.Transparent))))
        Column(Modifier.align(Alignment.BottomStart).padding(horizontal = Sizes.margin(tv), vertical = 16.dp).widthIn(max = 640.dp)) {
            Text(if (item.resumeTicks > 0) L("CONTINUE WATCHING") else L("NEW IN THE LIBRARY"), color = Theme.accent,
                style = MaterialTheme.typography.labelMedium, letterSpacing = 3.sp, fontWeight = FontWeight.Bold)
            Text(item.displayTitle, fontSize = if (tv) 40.sp else 30.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(facts(item), color = Color.Gray)
            item.Overview?.let { Text(it, maxLines = 3, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(vertical = 6.dp)) }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                RButton(if (item.resumeTicks > 0) L("Resume") else L("Play"), Icons.Filled.PlayArrow, primary = true, tag = "hero-play") { play(item) }
                RButton(L("More info"), Icons.Filled.Info, tag = "hero-info") { info(item) }
            }
        }
    }
}

fun facts(i: Item): String = listOfNotNull(i.ProductionYear?.toString(), i.OfficialRating, runtime(i.RunTimeTicks),
    i.CommunityRating?.let { "★ %.1f".format(it) }).joinToString("  ·  ")

@Composable
private fun UpcomingCard(e: UpcomingEpisode) {
    val w = Sizes.wide(isTv())
    Tile({}, Modifier.size(w, w * 9 / 16)) {
        RemoteImage(e.fanart, Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.9f)))))
        Column(Modifier.align(Alignment.BottomStart).padding(10.dp)) {
            Text(e.seriesTitle ?: "", fontWeight = FontWeight.Bold, maxLines = 1)
            Text("S${e.season}:E${e.episode}" + (e.title?.let { " · $it" } ?: ""), style = MaterialTheme.typography.bodySmall, color = Color.LightGray, maxLines = 1)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.CalendarMonth, null, Modifier.size(14.dp), tint = Theme.accent)
                Text(" " + airDate(e.airDateUtc), style = MaterialTheme.typography.bodySmall, color = Theme.accent, fontWeight = FontWeight.Bold)
            }
        }
    }
}

/** "Today 21:00", "Tomorrow 21:00", "Friday 21:00", else the date */
fun airDate(s: String?): String {
    val d = runCatching { OffsetDateTime.parse(s).atZoneSameInstant(ZoneId.systemDefault()) }.getOrNull() ?: return ""
    val time = d.format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
    val days = java.time.temporal.ChronoUnit.DAYS.between(LocalDate.now(), d.toLocalDate())
    return when {
        days == 0L -> L("Today %s", time)
        days == 1L -> L("Tomorrow %s", time)
        days in 2..6 -> d.format(DateTimeFormatter.ofPattern("EEEE")) + " " + time
        else -> d.format(DateTimeFormatter.ofPattern("EEE d MMM"))
    }
}
