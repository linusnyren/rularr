package io.rularr.app.play

import android.app.Activity
import android.view.KeyEvent
import android.view.WindowManager
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Subtitles
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import io.rularr.app.data.Item
import io.rularr.app.ui.L
import io.rularr.app.ui.LocalApp
import io.rularr.app.ui.RButton
import io.rularr.app.ui.tvFocus
import kotlinx.coroutines.delay

/**
 * Full screen player: Media3's own controls (touch on the phone, D-pad on the TV – play/pause, seek, the remote's
 * media keys) plus our audio/subtitle button, which asks Rularr for a new stream with that choice. Back closes.
 */
@androidx.annotation.OptIn(UnstableApi::class)
@Composable
fun PlayerScreen(id: String, peer: String?, fromStart: Boolean, close: () -> Unit) {
    val app = LocalApp.current
    val ctx = LocalContext.current
    val playback = remember { Playback(ctx, app) }
    var controls by remember { mutableStateOf(true) }
    var menu by remember { mutableStateOf(false) }
    var playerView by remember { mutableStateOf<PlayerView?>(null) }
    val actionFocus = remember { FocusRequester() }

    LaunchedEffect(id) { playback.start(Item(Id = id, peer = peer), fromStart) }
    DisposableEffect(Unit) {
        val activity = ctx as Activity
        // a phone turns to landscape for the film (a tablet or TV stays as it is)
        val turn = !app.isTv && ctx.resources.configuration.smallestScreenWidthDp < 600
        if (turn) activity.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        val win = activity.window
        win.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val insets = WindowCompat.getInsetsController(win, win.decorView)
        insets.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        insets.hide(WindowInsetsCompat.Type.systemBars())
        onDispose {
            insets.show(WindowInsetsCompat.Type.systemBars())
            win.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            if (turn) activity.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            playback.release()
        }
    }
    BackHandler { close() }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        AndroidView({ c ->
            PlayerView(c).apply {
                player = playback.player
                keepScreenOn = true
                setShowSubtitleButton(false)       // ours below knows every track, also those not in the stream
                setControllerVisibilityListener(PlayerView.ControllerVisibilityListener { v -> controls = v == android.view.View.VISIBLE })
                isFocusable = true
                requestFocus()
                playerView = this
            }
        }, Modifier.fillMaxSize().testTag("player"))

        if (controls && (playback.audioStreams.size > 1 || playback.subtitleStreams.isNotEmpty())) {
            FilledTonalIconButton({ menu = true }, Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(16.dp).tvFocus(app.isTv).testTag("player-tracks")) {
                Icon(Icons.Filled.Subtitles, L("Audio and subtitles"))
            }
        }
        // Skip intro / Next episode – on the TV the button takes the remote's focus while it's there (OK = press it)
        val label = when {
            playback.skip == Playback.SkipKind.INTRO -> L("Skip intro")
            playback.skip == Playback.SkipKind.RECAP -> L("Skip recap")
            playback.nextUp != null -> playback.countdown?.let { L("Next episode in %d s", it) } ?: L("Next episode")
            else -> null
        }
        if (label != null) {
            Button(
                { if (playback.skip != null) playback.skipSegment() else playback.playNext() },
                Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(end = 24.dp, bottom = if (controls) 110.dp else 32.dp)
                    .focusRequester(actionFocus).tvFocus(app.isTv).testTag("player-action"),
                colors = ButtonDefaults.buttonColors(containerColor = Color.White.copy(alpha = 0.92f), contentColor = Color.Black),
            ) { Text(label, fontWeight = FontWeight.Bold) }
        }
        val showing = label != null
        LaunchedEffect(showing) {
            if (!app.isTv) return@LaunchedEffect
            if (showing) runCatching { actionFocus.requestFocus() } else playerView?.requestFocus()
        }
        playback.error?.let { e ->
            Column(Modifier.align(Alignment.Center).background(Color.Black.copy(alpha = 0.8f)).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(L("Couldn't play"), style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                Text(e, color = Color.Gray)
                RButton(L("Close"), primary = true) { close() }
            }
        }
        if (Playback.PROBING) Probe(playback)
    }

    if (menu) AlertDialog(
        onDismissRequest = { menu = false },
        confirmButton = { TextButton({ menu = false }) { Text(L("Close")) } },
        title = { Text(L("Audio and subtitles")) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (playback.audioStreams.size > 1) {
                    Text(L("Audio"), fontWeight = FontWeight.Bold)
                    playback.audioStreams.forEach { a ->
                        Choice(a.title, a.Index == playback.currentAudio) { menu = false; if (a.Index != playback.currentAudio) playback.switchTracks(a.Index, playback.currentSubtitle) }
                    }
                }
                if (playback.subtitleStreams.isNotEmpty()) {
                    Text(L("Subtitles"), fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 10.dp))
                    Choice(L("Off"), playback.currentSubtitle == null) { menu = false; if (playback.currentSubtitle != null) playback.switchTracks(playback.currentAudio, null) }
                    playback.subtitleStreams.forEach { s ->
                        Choice(if (s.isImageSubtitle) L("%s (burned in)", s.title) else s.title, s.Index == playback.currentSubtitle) {
                            menu = false; if (s.Index != playback.currentSubtitle) playback.switchTracks(playback.currentAudio, s.Index)
                        }
                    }
                }
            }
        },
    )
}

@Composable
private fun Choice(title: String, selected: Boolean, pick: () -> Unit) {
    TextButton(pick, Modifier.tvFocus(LocalApp.current.isTv)) {
        if (selected) Icon(Icons.Filled.Check, null) else Box(Modifier.padding(12.dp))
        Text(" $title", color = Color.White)
    }
}

/** UI tests: what the player really does, as text the test reads (like the Apple TV app's playback probe) */
@Composable
private fun Probe(p: Playback) {
    var text by remember { mutableStateOf("loading") }
    // on the real main thread with real time, not the frame clock: under Compose's test clock an effect's delay can
    // stand still while something on screen keeps Compose busy (seen with the Skip intro button)
    LaunchedEffect(Unit) { kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
        while (true) {
            val pl = p.player
            val state = when { p.error != null -> "failed"; pl.playbackState == androidx.media3.common.Player.STATE_READY -> "ready"; else -> "loading" }
            val v = pl.videoSize
            val audio = pl.currentTracks.groups.any { it.type == androidx.media3.common.C.TRACK_TYPE_AUDIO && it.isSelected }
            val subs = pl.currentTracks.groups.any { it.type == androidx.media3.common.C.TRACK_TYPE_TEXT && it.isSelected }
            text = "$state|t=%.1f|video=${v.width}x${v.height}|audio=${if (audio) "yes" else "no"}|sub=${if (subs) "on" else "off"}|playing=${pl.isPlaying}|err=${p.error ?: ""}".format(pl.currentPosition / 1000.0)
            delay(400)
        }
    } }
    Text(text, Modifier.testTag("playback-probe").background(Color.Black.copy(alpha = 0.7f)).padding(4.dp), style = MaterialTheme.typography.labelSmall)
}

