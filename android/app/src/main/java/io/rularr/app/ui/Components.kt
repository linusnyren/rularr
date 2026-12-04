package io.rularr.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil.ImageLoader
import coil.compose.AsyncImage
import io.rularr.app.data.Api
import io.rularr.app.data.Item
import io.rularr.app.data.MediaRequest
import io.rularr.app.data.SeerrResult

/** Images through Rularr with the session cookie (Coil on the app's own HTTP client) */
@Composable
fun RemoteImage(url: String?, modifier: Modifier = Modifier, crop: Boolean = true) {
    val app = LocalApp.current
    val ctx = LocalContext.current
    val loader = remember(app.api) { ImageLoader.Builder(ctx).okHttpClient { app.api?.http ?: okhttp3.OkHttpClient() }.crossfade(true).build() }
    Box(modifier.background(Theme.card)) {
        if (url != null) AsyncImage(url, null, loader, Modifier.fillMaxSize(), contentScale = if (crop) ContentScale.Crop else ContentScale.Fit)
    }
}

/** A horizontal row of cards with a title; D-pad left/right on the TV, swipe on the phone */
@Composable
fun CardRow(title: String, content: LazyListScope.() -> Unit) {
    val tv = isTv()
    Column(Modifier.padding(top = if (tv) 18.dp else 12.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = Sizes.margin(tv)))
        LazyRow(
            contentPadding = PaddingValues(horizontal = Sizes.margin(tv), vertical = if (tv) 14.dp else 8.dp),
            horizontalArrangement = Arrangement.spacedBy(if (tv) 18.dp else 10.dp), content = content,
        )
    }
}

@Composable
fun ProgressBar(value: Float, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(2.dp)).background(Color.White.copy(alpha = 0.25f))) {
        Box(Modifier.fillMaxWidth(value.coerceIn(0f, 1f)).height(4.dp).background(Theme.accent))
    }
}

/** A focusable/tappable card */
@Composable
fun Tile(onClick: () -> Unit, modifier: Modifier = Modifier, tag: String? = null, content: @Composable androidx.compose.foundation.layout.BoxScope.() -> Unit) {
    val tv = isTv()
    Box(modifier.tvFocus(tv).clip(RoundedCornerShape(8.dp)).clickable(onClick = onClick).let { if (tag != null) it.testTag(tag) else it }) { content() }
}

@Composable
fun CardTitle(text: String, width: androidx.compose.ui.unit.Dp) {
    Text(text, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis,
        textAlign = TextAlign.Center, modifier = Modifier.width(width).padding(top = 6.dp))
}

/** 2:3 poster of a library title */
@Composable
fun PosterCard(item: Item, open: (Item) -> Unit) {
    val api = LocalApp.current.api ?: return
    val w = Sizes.poster(isTv())
    Column {
        Tile({ open(item) }, Modifier.size(w, w * 1.5f), tag = "poster-${item.Id}") {
            RemoteImage(api.poster(item), Modifier.fillMaxSize())
            if (api.poster(item) == null) Text(item.displayTitle, Modifier.align(Alignment.Center).padding(8.dp), textAlign = TextAlign.Center)
            if (item.progress > 0) ProgressBar(item.progress, Modifier.align(Alignment.BottomCenter).padding(6.dp))
        }
        CardTitle(item.displayTitle, w)
    }
}

/** 16:9 card: continue watching (plays), with the episode under the series name */
@Composable
fun WideCard(item: Item, play: (Item) -> Unit) {
    val api = LocalApp.current.api ?: return
    val w = Sizes.wide(isTv())
    Tile({ play(item) }, Modifier.size(w, w * 9 / 16), tag = "resume-${item.Id}") {
        RemoteImage(api.thumb(item), Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.85f)))))
        Column(Modifier.align(Alignment.BottomStart).padding(10.dp)) {
            Text(item.displayTitle, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (item.isEpisode) Text("S${item.ParentIndexNumber ?: 0}:E${item.IndexNumber ?: 0} · ${item.Name}",
                style = MaterialTheme.typography.bodySmall, color = Color.LightGray, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (item.progress > 0) ProgressBar(item.progress, Modifier.padding(top = 6.dp))
        }
    }
}

/** A Seerr title (discover/search): poster from TMDb, badge when requested or in the library */
@Composable
fun SeerrCard(item: SeerrResult, open: (SeerrResult) -> Unit) {
    val w = Sizes.poster(isTv())
    Column {
        Tile({ open(item) }, Modifier.size(w, w * 1.5f), tag = "seerr-${item.id}") {
            RemoteImage(Api.tmdb(item.posterPath), Modifier.fillMaxSize())
            if (item.posterPath == null) Text(item.displayTitle, Modifier.align(Alignment.TopCenter).padding(8.dp), textAlign = TextAlign.Center,
                style = MaterialTheme.typography.bodySmall)
            val s = item.mediaInfo?.status ?: 0
            if (s >= 2) Badge(if (s >= 5) L("In the library") else L("Requested"), if (s >= 5) Color(0xFF2E7D32) else Theme.accent, Modifier.align(Alignment.TopStart).padding(6.dp))
        }
        CardTitle(item.displayTitle, w)
    }
}

@Composable
fun Badge(text: String, color: Color, modifier: Modifier = Modifier) {
    Text(text, modifier.clip(RoundedCornerShape(50)).background(color).padding(horizontal = 8.dp, vertical = 2.dp),
        style = MaterialTheme.typography.labelSmall, color = Color.Black, fontWeight = FontWeight.Bold)
}

/** "12 min" / "1 h 5 min" / "2 d 3 h" */
fun MediaRequest.timeLeftText(): String? = secondsLeft?.let { s ->
    val m = (s / 60).toInt()
    when { m >= 1440 -> "${m / 1440} d ${(m % 1440) / 60} h"; m >= 60 -> "${m / 60} h ${m % 60} min"; else -> "${maxOf(1, m)} min" }
}

fun MediaRequest.statusText(): String = when (phase) {
    MediaRequest.Phase.Ready -> L("Ready to watch")
    MediaRequest.Phase.Partly -> L("Partly available")
    MediaRequest.Phase.Declined -> L("Declined")
    MediaRequest.Phase.Failed -> L("Failed")
    MediaRequest.Phase.Waiting -> L("Waiting for approval")
    MediaRequest.Phase.Approved -> L("Looking for it")
    MediaRequest.Phase.Coming -> L("On its way") + (progress?.let { " ${(it * 100).toInt()} %" } ?: "")
}

@Composable
fun RequestCard(r: MediaRequest, open: (MediaRequest) -> Unit) {
    val w = Sizes.poster(isTv())
    Column {
        Tile({ open(r) }, Modifier.size(w, w * 1.5f), tag = "request-${r.id}") {
            RemoteImage(Api.tmdb(r.posterPath), Modifier.fillMaxSize())
            if (r.posterPath == null) Text(r.title ?: "", Modifier.align(Alignment.TopCenter).padding(8.dp), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall)
            Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.9f)))).padding(6.dp)) {
                val dot = when (r.phase) { MediaRequest.Phase.Ready -> Color(0xFF4CAF50); MediaRequest.Phase.Coming -> Theme.accent
                    MediaRequest.Phase.Declined, MediaRequest.Phase.Failed -> Color.Red; else -> Color.Gray }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(7.dp).clip(CircleShape).background(dot)); Spacer(Modifier.width(5.dp))
                    Text(r.statusText(), style = MaterialTheme.typography.labelSmall, maxLines = 2)
                }
                r.progress?.let { if (r.phase == MediaRequest.Phase.Coming) ProgressBar(it, Modifier.padding(top = 4.dp)) }
                if (r.phase == MediaRequest.Phase.Coming) r.timeLeftText()?.let {
                    Text(L("%s left", it), style = MaterialTheme.typography.labelSmall, color = Color.LightGray, modifier = Modifier.padding(top = 2.dp))
                }
            }
        }
        CardTitle(r.title ?: "", w)
    }
}

@Composable
fun Chip(title: String, selected: Boolean, tag: String? = null, onClick: () -> Unit) {
    FilterChip(selected, onClick, { Text(title) }, Modifier.tvFocus(isTv(), RoundedCornerShape(8.dp), 1.04f).let { if (tag != null) it.testTag(tag) else it })
}

@Composable
fun RButton(text: String, icon: ImageVector? = null, primary: Boolean = false, tag: String? = null, enabled: Boolean = true, onClick: () -> Unit) {
    val m = Modifier.tvFocus(isTv(), RoundedCornerShape(50), 1.05f).let { if (tag != null) it.testTag(tag) else it }
    if (primary) Button(onClick, m, enabled = enabled) { ButtonContent(text, icon) }
    else TextButton(onClick, m, enabled = enabled, colors = ButtonDefaults.textButtonColors(contentColor = Color.White)) { ButtonContent(text, icon) }
}

@Composable
private fun ButtonContent(text: String, icon: ImageVector?) {
    if (icon != null) { Icon(icon, null, Modifier.size(20.dp)); Spacer(Modifier.width(6.dp)) }
    Text(text)
}

fun runtime(ticks: Long?): String? {
    val m = ((ticks ?: return null) / 600_000_000).toInt()
    return if (m <= 0) null else if (m >= 60) "${m / 60} h ${m % 60} min" else "$m min"
}
