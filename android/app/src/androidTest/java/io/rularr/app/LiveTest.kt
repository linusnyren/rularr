package io.rularr.app

import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.rularr.app.data.Item
import io.rularr.app.ui.MainActivity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * Against a real Rularr (instrumentation arguments liveUrl, liveUser, livePass – never stored): sign in, then play a
 * handful of real titles 10 minutes in and check picture, sound and a moving clock for 20 s. Nothing is reported to
 * Jellyfin. Skipped without liveUrl.
 */
@RunWith(AndroidJUnit4::class)
class LiveTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val ins = InstrumentationRegistry.getInstrumentation()
    private val args = InstrumentationRegistry.getArguments()

    private fun shot(name: String) {
        val dir = File(ins.targetContext.getExternalFilesDir(null), "shots").apply { mkdirs() }
        ins.uiAutomation.takeScreenshot()?.compress(Bitmap.CompressFormat.PNG, 85, File(dir, "$name.png").outputStream())
    }
    private fun probe(): String = compose.onAllNodesWithTag("playback-probe", true).fetchSemanticsNodes().firstOrNull()
        ?.config?.let { c -> c[SemanticsProperties.Text].joinToString { it.text } } ?: ""

    @Test fun live() {
        val url = args.getString("liveUrl"); assumeTrue("liveUrl not set", !url.isNullOrEmpty())
        val base = Intent(ins.targetContext, MainActivity::class.java).putExtra("rularr.noReporting", true).putExtra("rularr.playbackProbe", true)

        // 1. sign in with the password (TV: switch from the code first)
        ActivityScenario.launch<MainActivity>(Intent(base).putExtra("rularr.server", url)).use {
            compose.waitUntil(30_000) { compose.onAllNodesWithTag("sign-in-username", true).fetchSemanticsNodes().isNotEmpty() ||
                compose.onAllNodesWithTag("pair-code", true).fetchSemanticsNodes().isNotEmpty() }
            if (compose.onAllNodesWithTag("sign-in-username", true).fetchSemanticsNodes().isEmpty())
                compose.onAllNodesWithTag("use-password", true).onFirst().performClick()
            compose.onAllNodesWithTag("sign-in-username", true).onFirst().performTextInput(args.getString("liveUser") ?: "")
            compose.onAllNodesWithTag("sign-in-password", true).onFirst().performTextInput(args.getString("livePass") ?: "")
            compose.onAllNodesWithTag("sign-in-button", true).onFirst().performClick()
            compose.waitUntil(40_000) { compose.onAllNodesWithTag("tab-home", true).fetchSemanticsNodes().isNotEmpty() }
        }

        // 2. the titles: films and the first episode of series with different video/audio/subtitles
        val state = (ins.targetContext.applicationContext as RularrApp).state
        val api = state.api!!; val me = state.me!!
        val cases: List<Item> = runBlocking {
            (args.getString("liveTitles")?.split(",")?.map { it.trim() } ?: listOf("Frost", "Grease", "Bamse", "Silicon Valley", "Richard Hammond")).mapNotNull { name ->
                val hit = runCatching { api.items(mapOf("userId" to me.userId, "searchTerm" to name, "IncludeItemTypes" to "Movie,Series", "Recursive" to "true", "Limit" to "3"), null) }
                    .getOrNull()?.firstOrNull() ?: return@mapNotNull null
                if (!hit.isSeries) hit
                else runCatching { api.list("/Shows/${hit.Id}/Episodes?userId=${me.userId}", null) }.getOrNull()
                    ?.firstOrNull { (it.ParentIndexNumber ?: 0) >= 1 }?.copy(SeriesName = hit.Name)
            }
        }
        println("LIVE titles: ${cases.size}")

        // 3. play each 10 minutes in
        var failures = 0
        cases.forEachIndexed { n, it ->
            val label = if (it.isEpisode) "${it.SeriesName} S${it.ParentIndexNumber}E${it.IndexNumber}" else it.Name
            val streams = it.MediaStreams.orEmpty()
            val what = "$label [" + listOfNotNull(streams.firstOrNull { s -> s.kind == "Video" }?.Codec, streams.firstOrNull { s -> s.kind == "Audio" }?.let { a -> "${a.Codec} ${a.Channels ?: ""}ch" }).joinToString(" / ") + "]"
            var last = ""; var ok = false
            ActivityScenario.launch<MainActivity>(Intent(base).putExtra("rularr.autoplay", it.Id).putExtra("rularr.autoplayStart", 600L)).use {
                val until = System.currentTimeMillis() + 120_000
                var shown = false
                while (System.currentTimeMillis() < until) {
                    last = probe()
                    if (last.startsWith("failed")) break
                    val t = Regex("t=([0-9.]+)").find(last)?.groupValues?.get(1)?.toDoubleOrNull() ?: 0.0
                    if (!shown && last.startsWith("ready") && t > 602) { shot("L%02d-%s".format(n + 1, label.replace(Regex("[^A-Za-z0-9]+"), "_"))); shown = true }
                    if (last.startsWith("ready") && t >= 620 && !last.contains("video=0x0") && last.contains("audio=yes")) { ok = true; break }
                    Thread.sleep(1000)
                }
            }
            println("LIVE ${if (ok) "OK  " else "FAIL"} $what: $last")
            if (!ok) failures++
        }
        println("live playback: $failures failed of ${cases.size}")
        assertEquals("live playback failures", 0, failures)
    }
}
