package io.rularr.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.ui.platform.testTag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import io.rularr.app.data.Api
import io.rularr.app.data.Item
import io.rularr.app.data.MediaRequest
import io.rularr.app.data.Ratings
import io.rularr.app.data.RequestPage
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add

/** Backdrop with gradients and the title's text on top – shared by both detail pages */
@Composable
private fun Header(backdrop: String?, content: @Composable () -> Unit) {
    val tv = isTv()
    Box(Modifier.fillMaxWidth().height(if (tv) 440.dp else 420.dp)) {
        RemoteImage(backdrop, Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Theme.background.copy(alpha = 0.6f), Theme.background))))
        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(listOf(Theme.background.copy(alpha = 0.85f), Color.Transparent))))
        Column(Modifier.align(Alignment.BottomStart).padding(horizontal = Sizes.margin(tv), vertical = 12.dp).widthIn(max = 700.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp)) { content() }
    }
}

@Composable
fun RatingsRow(r: Ratings?, tmdb: Double?) {
    val parts = listOfNotNull(r?.imdb?.let { "IMDb %.1f".format(it.rating) }, r?.rt?.critics?.let { "🍅 $it %" }, r?.rt?.audience?.let { "🍿 $it %" },
        tmdb?.takeIf { r?.imdb == null && it > 0 }?.let { "★ %.1f".format(it) })
    if (parts.isNotEmpty()) Text(parts.joinToString("   "), color = Theme.accent, fontWeight = FontWeight.Bold)
}

/** A movie or series in the library: play/resume, watched, favourite, seasons/episodes, cast, similar */
@Composable
fun DetailScreen(nav: NavHostController, id: String, peer: String?) {
    val app = LocalApp.current
    val api = app.api ?: return
    val me = app.me ?: return
    val scope = rememberCoroutineScope()
    var it by remember { mutableStateOf<Item?>(null) }
    var ratings by remember { mutableStateOf<Ratings?>(null) }
    var seasons by remember { mutableStateOf(listOf<Item>()) }
    var season by remember { mutableStateOf<String?>(null) }
    var episodes by remember { mutableStateOf(listOf<Item>()) }
    var similar by remember { mutableStateOf(listOf<Item>()) }
    suspend fun reload() { it = runCatching { api.item(id, me.userId, peer) }.getOrNull() }
    suspend fun loadEpisodes(sid: String, series: Item) {
        episodes = runCatching { api.list("/Shows/${series.Id}/Episodes?userId=${me.userId}&seasonId=$sid&Fields=Overview", peer) }.getOrDefault(emptyList())
    }
    LaunchedEffect(id) {
        reload()
        val i = it ?: return@LaunchedEffect
        val imdb = i.ProviderIds?.get("Imdb") ?: ""; val tmdb = i.ProviderIds?.get("Tmdb") ?: ""
        if (imdb.isNotEmpty() || tmdb.isNotEmpty())
            ratings = runCatching { api.get<Ratings>("/api/ratings?" + Api.qs(mapOf("imdb" to imdb, "tmdb" to tmdb, "type" to if (i.isSeries) "tv" else "movie"))) }.getOrNull()
        if (i.isSeries) {
            seasons = runCatching { api.list("/Shows/${i.Id}/Seasons?userId=${me.userId}", peer) }.getOrDefault(emptyList())
            val pick = seasons.firstOrNull { (it.UserData?.UnplayedItemCount ?: 0) > 0 && (it.IndexNumber ?: 0) > 0 } ?: seasons.firstOrNull { (it.IndexNumber ?: 0) > 0 } ?: seasons.firstOrNull()
            pick?.let { p -> season = p.Id; loadEpisodes(p.Id, i) }
        }
        similar = runCatching { api.list("/Items/${i.Id}/Similar?userId=${me.userId}&Limit=16", peer) }.getOrDefault(emptyList())
    }
    val item = it ?: return
    val tv = isTv()
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 40.dp)) {
        item {
            Header(api.backdrop(item)) {
                Text(item.Name, fontSize = if (tv) 40.sp else 30.sp, fontWeight = FontWeight.Bold)
                val f = listOfNotNull(item.ProductionYear?.toString(), item.OfficialRating, runtime(item.RunTimeTicks),
                    item.ChildCount?.takeIf { item.isSeries }?.let { if (it == 1) L("1 season") else L("%d seasons", it) }, item.Studios?.firstOrNull()?.Name)
                Text(f.joinToString("  ·  "), color = Color.Gray)
                RatingsRow(ratings, item.CommunityRating)
                item.Overview?.let { o -> Text(o, maxLines = 4, overflow = TextOverflow.Ellipsis) }
                item.Genres?.takeIf { g -> g.isNotEmpty() }?.let { g -> Text(g.joinToString(" · "), color = Color.Gray, style = MaterialTheme.typography.bodySmall) }
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val resume = item.resumeTicks > 0 && !item.isSeries
                    RButton(if (resume) L("Resume") else L("Play"), Icons.Filled.PlayArrow, primary = true, tag = "detail-play") { nav.play(item) }
                    if (resume) RButton(L("From the beginning")) { nav.play(item, fromStart = true) }
                    val played = item.UserData?.Played == true
                    RButton(if (played) L("Watched") else L("Mark as watched"), if (played) Icons.Filled.CheckCircle else Icons.Outlined.CheckCircle) {
                        scope.launch { api.fire("${Api.jf(peer)}/UserPlayedItems/${item.Id}?userId=${me.userId}", if (played) "DELETE" else "POST"); reload() }
                    }
                    val fav = item.UserData?.IsFavorite == true
                    RButton("", if (fav) Icons.Filled.Favorite else Icons.Filled.FavoriteBorder) {
                        scope.launch { api.fire("${Api.jf(peer)}/UserFavoriteItems/${item.Id}?userId=${me.userId}", if (fav) "DELETE" else "POST"); reload() }
                    }
                }
            }
        }
        if (item.isSeries && seasons.isNotEmpty()) {
            item {
                LazyRow(contentPadding = PaddingValues(horizontal = Sizes.margin(tv), vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(seasons, { it.Id }) { s -> Chip(s.Name, season == s.Id, "season-${s.Id}") { season = s.Id; scope.launch { loadEpisodes(s.Id, item) } } }
                }
            }
            item {
                LazyRow(contentPadding = PaddingValues(horizontal = Sizes.margin(tv), vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    items(episodes, { it.Id }) { ep -> EpisodeCard(ep) { nav.play(ep) } }
                }
            }
        }
        val cast = item.People.orEmpty().filter { p -> p.kind == "Actor" }.take(30)
        if (cast.isNotEmpty()) item {
            CardRow(L("Cast")) {
                items(cast, { p -> p.Id }) { p ->
                    Column(Modifier.width(96.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        RemoteImage(p.PrimaryImageTag?.let { t -> api.image(p.Id, width = 200, tag = t, peer = peer) }, Modifier.size(84.dp).clip(CircleShape))
                        Text(p.Name, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(p.Role ?: "", style = MaterialTheme.typography.labelSmall, color = Color.Gray, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
        if (similar.isNotEmpty()) item { CardRow(L("Similar")) { items(similar, { s -> s.key }) { s -> PosterCard(s) { x -> nav.openItem(x) } } } }
    }
}

@Composable
private fun EpisodeCard(ep: Item, play: () -> Unit) {
    val api = LocalApp.current.api ?: return
    val w = Sizes.wide(isTv())
    Column(Modifier.width(w)) {
        Tile(play, Modifier.size(w, w * 9 / 16), tag = "episode-${ep.Id}") {
            RemoteImage(ep.ImageTags?.get("Primary")?.let { api.image(ep.Id, width = 600, tag = it, peer = ep.peer) }, Modifier.fillMaxSize())
            if (ep.progress > 0) ProgressBar(ep.progress, Modifier.align(Alignment.BottomCenter).padding(8.dp))
            if (ep.UserData?.Played == true) Icon(Icons.Filled.CheckCircle, null, Modifier.align(Alignment.TopEnd).padding(8.dp), tint = Color(0xFF4CAF50))
        }
        Text("${ep.IndexNumber ?: 0}. ${ep.Name}", fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 6.dp))
        Text(ep.Overview ?: "", style = MaterialTheme.typography.bodySmall, color = Color.Gray, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

private fun JsonObject.str(k: String) = this[k]?.jsonPrimitive?.contentOrNull
private fun JsonObject.int(k: String) = this[k]?.jsonPrimitive?.intOrNull
private fun JsonObject.obj(k: String) = this[k] as? JsonObject
private fun JsonObject.arr(k: String) = (this[k] as? JsonArray)?.map { it.jsonObject }.orEmpty()

/** A requestable title (Seerr): request it (pick seasons for a series), or play it when it's already in the library */
@Composable
fun SeerrDetailScreen(nav: NavHostController, type: String, tmdbId: Int) {
    val app = LocalApp.current
    val api = app.api ?: return
    val me = app.me ?: return
    val scope = rememberCoroutineScope()
    var d by remember { mutableStateOf<JsonObject?>(null) }
    var status by remember { mutableStateOf<Int?>(null) }
    var ratings by remember { mutableStateOf<Ratings?>(null) }
    var libraryItem by remember { mutableStateOf<Item?>(null) }
    var myRequest by remember { mutableStateOf<MediaRequest?>(null) }
    var picked by remember { mutableStateOf(setOf<Int>()) }
    var message by remember { mutableStateOf("") }
    suspend fun refreshRequest() {
        myRequest = runCatching { api.get<RequestPage>("/api/seerr/requests?mine=1&take=50").results.firstOrNull { it.media.tmdbId == tmdbId && it.type == type } }.getOrNull()
    }
    LaunchedEffect(tmdbId) {
        val j = runCatching { api.obj("/api/seerr/$type/$tmdbId") }.getOrNull() ?: return@LaunchedEffect
        d = j
        status = j.obj("mediaInfo")?.int("status")
        // in our own Jellyfin? by TMDb id, else Seerr's Jellyfin id
        libraryItem = runCatching { api.items(mapOf("userId" to me.userId, "Recursive" to "true", "IncludeItemTypes" to if (type == "tv") "Series" else "Movie",
            "AnyProviderIdEquals" to "Tmdb.$tmdbId", "Fields" to "ProviderIds", "Limit" to "5"), null).firstOrNull { it.ProviderIds?.get("Tmdb") == "$tmdbId" } }.getOrNull()
            ?: j.obj("mediaInfo")?.str("jellyfinMediaId")?.let { runCatching { api.item(it, me.userId, null) }.getOrNull() }
        val imdb = j.obj("externalIds")?.str("imdbId") ?: j.str("imdbId") ?: ""
        ratings = runCatching { api.get<Ratings>("/api/ratings?" + Api.qs(mapOf("imdb" to imdb, "tmdb" to "$tmdbId", "type" to type))) }.getOrNull()
    }
    LaunchedEffect(tmdbId) { while (app.seerr) { refreshRequest(); delay(15_000) } }
    val j = d ?: return
    val tv = isTv()
    // seasons that can still be requested (not in the library, not already requested), extras left out
    // seasons in the library/on their way, plus seasons requested but not downloaded yet (only in the requests; 3 = declined)
    val taken = j.obj("mediaInfo")?.arr("seasons").orEmpty().filter { (it.int("status") ?: 0) >= 2 }.mapNotNull { it.int("seasonNumber") }.toSet() +
        j.obj("mediaInfo")?.arr("requests").orEmpty().filter { it.int("status") != 3 }.flatMap { r -> r.arr("seasons").mapNotNull { it.int("seasonNumber") } }
    val requestable = j.arr("seasons").mapNotNull { s -> s.int("seasonNumber")?.takeIf { it > 0 && it !in taken }?.let { it to (s.str("name") ?: L("Season %d", it)) } }
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 40.dp)) {
        item {
            Header(Api.tmdb(j.str("backdropPath"), "w1280")) {
                Text(j.str("title") ?: j.str("name") ?: "", fontSize = if (tv) 40.sp else 30.sp, fontWeight = FontWeight.Bold)
                val runtimeMin = j.int("runtime") ?: 0
                val f = listOfNotNull((j.str("releaseDate") ?: j.str("firstAirDate") ?: "").take(4).ifEmpty { null },
                    runtimeMin.takeIf { it > 0 }?.let { "${it / 60} h ${it % 60} min" },
                    j.int("numberOfSeasons")?.let { if (it == 1) L("1 season") else L("%d seasons", it) }, if (type == "tv") L("Series") else L("Movie"))
                Text(f.joinToString("  ·  "), color = Color.Gray)
                RatingsRow(ratings, j["voteAverage"]?.jsonPrimitive?.doubleOrNull)
                Text(j.str("overview") ?: "", maxLines = 5, overflow = TextOverflow.Ellipsis)
                myRequest?.takeIf { it.phase != MediaRequest.Phase.Ready }?.let { r ->
                    Text(r.statusText(), color = Theme.accent, fontWeight = FontWeight.Bold)
                    r.progress?.let { p -> ProgressBar(p, Modifier.width(260.dp)) }
                    r.timeLeftText()?.let { Text(L("%s left", it), color = Color.Gray, style = MaterialTheme.typography.bodySmall) }
                }
                // a series: the missing seasons can always be requested, also when others are requested or in the library
                if (type == "tv" && requestable.isNotEmpty()) {
                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (requestable.size > 1) item {
                            val all = picked.size == requestable.size
                            Chip(L("All seasons"), all, "season-all") { picked = if (all) emptySet() else requestable.map { it.first }.toSet() }
                        }
                        items(requestable, { it.first }) { (n, name) -> Chip(name, n in picked, "season-$n") { picked = if (n in picked) picked - n else picked + n } }
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val li = libraryItem
                    if (li != null) {
                        RButton(if (li.resumeTicks > 0) L("Resume") else L("Play"), Icons.Filled.PlayArrow, primary = true, tag = "seerr-play") { nav.play(li) }
                        RButton(L("More info"), Icons.Filled.Info) { nav.openItem(li) }
                    }
                    when {
                        type == "tv" && requestable.isNotEmpty() || li == null && (status ?: 0) < 2 -> RButton(L("Request"), Icons.Filled.Add, primary = li == null, tag = "seerr-request",
                            enabled = !(type == "tv" && requestable.isNotEmpty() && picked.isEmpty())) {
                            scope.launch {
                                try {
                                    api.raw("/api/seerr/request", "POST", buildJsonObject {
                                        put("mediaType", type); put("mediaId", tmdbId)
                                        if (type == "tv") putJsonArray("seasons") { picked.sorted().forEach { add(it) } }
                                    })
                                    status = maxOf(status ?: 0, 2); picked = emptySet(); refreshRequest()
                                    d = runCatching { api.obj("/api/seerr/$type/$tmdbId") }.getOrNull() ?: d   // the requested seasons drop out
                                    message = L("Requested – it will show up in the library when it's ready")
                                } catch (e: Exception) { message = e.message ?: e.toString() }
                            }
                        }
                        li != null -> {}
                        (status ?: 0) >= 5 -> Text("✓ " + L("In the library"), color = Color(0xFF4CAF50), fontWeight = FontWeight.Bold)
                        else -> RButton(L("Requested"), Icons.Filled.Schedule, enabled = false) {}
                    }
                }
                if (message.isNotEmpty()) Text(message, color = Color.Gray)
            }
        }
    }
}

@Composable
fun SettingsScreen() {
    val app = LocalApp.current
    val tv = isTv()
    Column(Modifier.fillMaxSize().padding(Sizes.margin(tv)), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Brand()
        Text(L("Signed in as %s", app.me?.name ?: ""), style = MaterialTheme.typography.titleMedium)
        Text(app.api?.baseUrl ?: "", color = Color.Gray)
        if (app.peers.isNotEmpty()) Text(L("Friends' libraries: %s", app.peers.joinToString(", ") { it.name }), color = Color.Gray)
        AutoSkipSetting(tv)
        Text(L("Settings for the server and the whole stack are in Rularr on your phone or computer."), color = Color.Gray)
        Text("Rularr for Android ${io.rularr.app.BuildConfig.VERSION_NAME}" + if (tv) " (TV)" else "", color = Color.DarkGray, style = MaterialTheme.typography.bodySmall)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            RButton(L("Sign out"), tag = "sign-out") { app.signOut() }
            RButton(L("Other server")) { app.forgetServer() }
        }
    }
}


@kotlinx.serialization.Serializable private data class Prefs(val autoSkipIntro: Boolean = false)

/** "Always skip intro" – stored for the user on the Rularr server, so it's the same in every app */
@Composable
private fun AutoSkipSetting(tv: Boolean) {
    val app = LocalApp.current
    val scope = rememberCoroutineScope()
    var on by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf<Boolean?>(null) }
    LaunchedEffect(Unit) { on = runCatching { app.api?.get<Prefs>("/api/prefs")?.autoSkipIntro }.getOrNull() ?: false }
    val set = { v: Boolean ->
        on = v
        scope.launch { runCatching { app.api?.send<Prefs>("/api/prefs", buildJsonObject { put("autoSkipIntro", kotlinx.serialization.json.JsonPrimitive(v)) }, method = "PUT") } }
        Unit
    }
    Row(
        Modifier.tvFocus(tv).clickable(enabled = on != null) { set(on != true) }.padding(vertical = 6.dp).testTag("settings-autoskip"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        androidx.compose.material3.Switch(checked = on == true, onCheckedChange = { set(it) }, enabled = on != null)
        Text(L("Always skip intro"))
    }
}
