package io.rularr.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavHostController
import io.rularr.app.data.BrowseEntry
import io.rularr.app.data.BrowseSources
import io.rularr.app.data.Genre
import io.rularr.app.data.Item
import io.rularr.app.data.ItemList
import io.rularr.app.data.Peer
import io.rularr.app.data.SeerrPage
import io.rularr.app.data.SeerrResult
import kotlinx.coroutines.delay

// Library (own + friends'), search, discover (Seerr) and the "everything for one network/studio/genre" grid

private data class Lib(val id: String, val name: String, val parentId: String, val type: String, val peer: String?)

@Composable
fun LibraryScreen(nav: NavHostController) {
    val app = LocalApp.current
    val api = app.api ?: return
    val me = app.me ?: return
    val tv = isTv()
    var libs by remember { mutableStateOf(listOf<Lib>()) }
    var current by remember { mutableStateOf<Lib?>(null) }
    var sort by remember { mutableStateOf("DateCreated") }
    var items by remember { mutableStateOf(listOf<Item>()) }
    var total by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(false) }
    val sorts = listOf("DateCreated" to "Recently added", "SortName" to "A–Z", "CommunityRating" to "Highest rated", "PremiereDate" to "Newest first")

    LaunchedEffect(Unit) {
        val out = mutableListOf<Lib>()
        runCatching { api.list("/UserViews?userId=${me.userId}", null) }.getOrDefault(emptyList())
            .filter { it.CollectionType in listOf("movies", "tvshows") }
            .forEach { out += Lib(it.Id, it.Name, it.Id, if (it.CollectionType == "tvshows") "Series" else "Movie", null) }
        app.loadPeers()
        app.peers.forEach { p -> p.libraries.filter { it.CollectionType in listOf("movies", "tvshows") }.forEach { l ->
            out += Lib("${p.id}:${l.Id}", "${l.Name} · ${p.name}", l.Id, if (l.CollectionType == "tvshows") "Series" else "Movie", p.id) } }
        libs = out
        current = out.firstOrNull()
    }
    suspend fun load(more: Boolean) {
        val lib = current ?: return
        if (more && loading) return
        loading = true
        val start = if (more) items.size else 0
        val q = mapOf("userId" to me.userId, "ParentId" to lib.parentId, "Recursive" to "true", "IncludeItemTypes" to lib.type,
            "SortBy" to if (sort == "SortName") "SortName" else "$sort,SortName", "SortOrder" to if (sort == "SortName") "Ascending" else "Descending",
            "StartIndex" to "$start", "Limit" to "120", "Fields" to "PrimaryImageAspectRatio,ProductionYear")
        runCatching { api.page(q, lib.peer) }.getOrNull()?.let { r ->
            items = if (more) (items + r.Items).distinctBy { it.key } else r.Items
            total = r.TotalRecordCount ?: items.size
        }
        loading = false
    }
    LaunchedEffect(current, sort) { items = emptyList(); load(false) }

    val w = Sizes.poster(tv)
    LazyVerticalGrid(GridCells.Adaptive(w + 16.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(Sizes.margin(tv)),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        item(span = { GridItemSpan(maxLineSpan) }) {
            // a plain row: a lazy one kept "Recently added" in view when the libraries arrived, pushing them off the left
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                libs.forEach { l -> Chip(l.name, current == l, "library-${l.id}") { current = l } }
                sorts.forEach { s -> Chip(L(s.second), sort == s.first, "sort-${s.first}") { sort = s.first } }
            }
        }
        if (loading && items.isEmpty()) item(span = { GridItemSpan(maxLineSpan) }) { Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { CircularProgressIndicator() } }
        itemsIndexed(items, { _, it -> it.key }) { i, it ->
            Box(contentAlignment = Alignment.TopCenter) { PosterCard(it) { x -> nav.openItem(x) } }
            // big libraries load a page at a time – the next one when the end comes into view
            if (i == items.size - 1 && items.size < total) LaunchedEffect(items.size) { load(true) }
        }
    }
}

@Composable
fun SearchScreen(nav: NavHostController) {
    val app = LocalApp.current
    val api = app.api ?: return
    val me = app.me ?: return
    var query by remember { mutableStateOf("") }
    var mine by remember { mutableStateOf(listOf<Item>()) }
    var friends by remember { mutableStateOf(listOf<Pair<Peer, List<Item>>>()) }
    var requestable by remember { mutableStateOf(listOf<SeerrResult>()) }
    LaunchedEffect(query) {
        if (query.length < 2) { mine = emptyList(); friends = emptyList(); requestable = emptyList(); return@LaunchedEffect }
        delay(400)
        val q = mapOf("userId" to me.userId, "searchTerm" to query, "IncludeItemTypes" to "Movie,Series", "Recursive" to "true", "Limit" to "40")
        mine = runCatching { api.items(q, null) }.getOrDefault(emptyList())
        friends = app.peers.mapNotNull { p -> runCatching { api.items(q, p.id) }.getOrNull()?.takeIf { it.isNotEmpty() }?.let { p to it } }
        if (app.seerr) requestable = runCatching { api.get<SeerrPage>("/api/seerr/search?query=${io.rularr.app.data.Api.enc(query)}").results
            .filter { it.mediaType == "movie" || it.mediaType == "tv" } }.getOrDefault(emptyList())
    }
    val tv = isTv()
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 40.dp)) {
        item {
            OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().padding(Sizes.margin(tv)).testTag("search-field"),
                leadingIcon = { Icon(Icons.Filled.Search, null) }, label = { Text(L("Search")) }, singleLine = true)
        }
        if (mine.isNotEmpty()) item { CardRow(L("In the library")) { items(mine, { it.key }) { PosterCard(it) { i -> nav.openItem(i) } } } }
        friends.forEach { (p, list) -> item { CardRow(L("At %s", p.name)) { items(list, { it.key }) { PosterCard(it) { i -> nav.openItem(i) } } } } }
        if (requestable.isNotEmpty()) item { CardRow(L("Available to request")) { items(requestable, { it.id }) { SeerrCard(it) { s -> nav.openSeerr(s.mediaType ?: "movie", s.id) } } } }
        item {
            val text = when {
                query.length < 2 -> L(if (app.seerr) "Search your library, your friends' libraries and everything you can request." else "Search your library and your friends' libraries.")
                mine.isEmpty() && friends.isEmpty() && requestable.isEmpty() -> L("No results.")
                else -> null
            }
            if (text != null) Text(text, Modifier.padding(Sizes.margin(tv)), color = Color.Gray)
        }
    }
}

@Composable
fun DiscoverScreen(nav: NavHostController) {
    val app = LocalApp.current
    val api = app.api ?: return
    var lists by remember { mutableStateOf(listOf<Pair<String, List<SeerrResult>>>()) }
    var networks by remember { mutableStateOf(listOf<BrowseEntry>()) }
    var studios by remember { mutableStateOf(listOf<BrowseEntry>()) }
    var movieGenres by remember { mutableStateOf(listOf<BrowseEntry>()) }
    var tvGenres by remember { mutableStateOf(listOf<BrowseEntry>()) }
    val requests = rememberRequests()
    LaunchedEffect(Unit) {
        lists = listOf("trending" to "Trending", "movies" to "Popular movies", "tv" to "Popular series", "upcoming" to "Upcoming movies", "upcomingtv" to "Upcoming series")
            .mapNotNull { (key, title) ->
                runCatching { api.get<SeerrPage>("/api/seerr/discover/$key").results }.getOrNull()
                    ?.map { if (it.mediaType == null) it.copy(mediaType = if (key.startsWith("tv") || key == "upcomingtv") "tv" else "movie") else it }
                    ?.let { title to it }
            }
        movieGenres = runCatching { api.get<List<Genre>>("/api/seerr/genres/movie") }.getOrDefault(emptyList()).map { BrowseEntry(it.name, "/api/seerr/browse/moviegenre/${it.id}", "movie") }
        tvGenres = runCatching { api.get<List<Genre>>("/api/seerr/genres/tv") }.getOrDefault(emptyList()).map { BrowseEntry(it.name, "/api/seerr/browse/tvgenre/${it.id}", "tv") }
    }
    // networks/studios take Rularr a moment the first time – on their own
    LaunchedEffect(Unit) {
        runCatching { api.get<BrowseSources>("/api/seerr/browse") }.getOrNull()?.let { s ->
            networks = s.networks.map { BrowseEntry(it.name, "/api/seerr/browse/network/${it.id}", "tv") }
            studios = s.studios.map { BrowseEntry(it.name, "/api/seerr/browse/studio/${it.id}", "movie") }
        }
    }
    val open = { s: SeerrResult -> nav.openSeerr(s.mediaType ?: "movie", s.id) }
    LazyColumn(Modifier.fillMaxSize().testTag("discover-list"), contentPadding = PaddingValues(vertical = 16.dp)) {
        if (requests.isNotEmpty()) item { CardRow(L("Your requests")) { items(requests, { it.id }) { RequestCard(it) { r -> openRequest(nav, r) } } } }
        lists.take(3).forEach { (t, l) -> item { CardRow(L(t)) { items(l, { it.id }) { SeerrCard(it, open) } } } }
        if (networks.isNotEmpty()) item { Chips(L("Series by network"), networks, "network", nav) }
        lists.drop(3).forEach { (t, l) -> item { CardRow(L(t)) { items(l, { it.id }) { SeerrCard(it, open) } } } }
        if (studios.isNotEmpty()) item { Chips(L("Films by studio"), studios, "studio", nav) }
        if (movieGenres.isNotEmpty()) item { Chips(L("Film genres"), movieGenres, "moviegenre", nav) }
        if (tvGenres.isNotEmpty()) item { Chips(L("Series genres"), tvGenres, "tvgenre", nav) }
    }
}

@Composable
private fun Chips(title: String, entries: List<BrowseEntry>, kind: String, nav: NavHostController) {
    val tv = isTv()
    Column(Modifier.padding(top = 14.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = Sizes.margin(tv)))
        LazyRow(contentPadding = PaddingValues(horizontal = Sizes.margin(tv), vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            itemsIndexed(entries, { _, e -> e.path }) { n, e -> Chip(e.name, false, "browse-$kind-$n") { nav.browse(e) } }
        }
    }
}

@Composable
fun BrowseGridScreen(nav: NavHostController, entry: BrowseEntry) {
    val api = LocalApp.current.api ?: return
    val tv = isTv()
    var items by remember { mutableStateOf(listOf<SeerrResult>()) }
    var page by remember { mutableIntStateOf(0) }
    var pages by remember { mutableIntStateOf(1) }
    var loading by remember { mutableStateOf(false) }
    suspend fun more() {
        if (loading || page >= pages || page >= 20) return
        loading = true
        runCatching { api.get<SeerrPage>("${entry.path}?page=${page + 1}") }.getOrNull()?.let { p ->
            page += 1; pages = p.totalPages ?: page
            items = (items + p.results.map { if (it.mediaType == null) it.copy(mediaType = entry.mediaType) else it }).distinctBy { it.id }
        }
        loading = false
    }
    LaunchedEffect(Unit) { more() }
    val w = Sizes.poster(tv)
    LazyVerticalGrid(GridCells.Adaptive(w + 16.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(Sizes.margin(tv)),
        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        item(span = { GridItemSpan(maxLineSpan) }) { Text(entry.name, fontSize = 30.sp, fontWeight = FontWeight.Bold) }
        if (items.isEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                if (loading || page == 0) CircularProgressIndicator() else Text(L("Nothing here right now."), color = Color.Gray)
            }
        }
        itemsIndexed(items, { _, it -> it.id }) { i, it ->
            Box(contentAlignment = Alignment.TopCenter) { SeerrCard(it) { s -> nav.openSeerr(s.mediaType ?: entry.mediaType, s.id) } }
            if (i == items.size - 1) LaunchedEffect(items.size) { more() }
        }
    }
}

