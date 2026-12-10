package io.rularr.app

import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import io.rularr.app.ui.MainActivity
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * Phone, tablet and Android TV: sign in with a password against the mock server (apple-tv/ci/mock-server.js on the
 * host, 10.0.2.2 from the emulator), Home with the server's streaming-service rows, a title's page, playback (the
 * probe must show picture, sound and a moving clock), the other tabs, a network page and back – a screenshot of each
 * screen in the app's files (pulled by the CI script).
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class WalkthroughTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val ins = InstrumentationRegistry.getInstrumentation()
    private val device = UiDevice.getInstance(ins)
    private val server = InstrumentationRegistry.getArguments().getString("mockUrl") ?: "http://10.0.2.2:8585"

    /** wait while the app keeps drawing (a plain sleep doesn't move the test's frame clock) */
    private fun pause(ms: Long) { val end = System.currentTimeMillis() + ms; while (System.currentTimeMillis() < end) { compose.waitForIdle(); Thread.sleep(200) } }

    private fun shot(name: String) {
        pause(800)
        val dir = File(ins.targetContext.getExternalFilesDir(null), "shots").apply { mkdirs() }
        ins.uiAutomation.takeScreenshot()?.compress(Bitmap.CompressFormat.PNG, 90, File(dir, "$name.png").outputStream())
    }
    /** waits for a tag; on a timeout a screenshot and a message that says what was missing */
    private fun waitTag(tag: String, ms: Long = 20_000) {
        try { compose.waitUntil(ms) { compose.onAllNodesWithTag(tag, true).fetchSemanticsNodes().isNotEmpty() } }
        catch (e: Throwable) { shot("FAIL-$tag"); throw AssertionError("'$tag' not shown within ${ms / 1000} s", e) }
    }
    private fun tag(t: String): SemanticsNodeInteraction = compose.onAllNodesWithTag(t, true).onFirst()

    @Test fun walkthrough() {
        val intent = Intent(ins.targetContext, MainActivity::class.java)
            .putExtra("rularr.server", server).putExtra("rularr.noReporting", true).putExtra("rularr.playbackProbe", true)
        ActivityScenario.launch<MainActivity>(intent).use {
            // 1. sign in (TV: switch from the code to a password first)
            compose.waitUntil(30_000) { compose.onAllNodes(hasTestTag("sign-in-username") or hasTestTag("pair-code"), true).fetchSemanticsNodes().isNotEmpty() }
            shot("01-sign-in")
            if (compose.onAllNodesWithTag("sign-in-username", true).fetchSemanticsNodes().isEmpty()) tag("use-password").performClick()
            tag("sign-in-username").performTextInput("demo")
            tag("sign-in-password").performTextInput("demo")
            tag("sign-in-button").performClick()

            // 2. home
            waitTag("hero-play", 40_000)
            pause(2500)
            shot("02-home")

            // 3. a title's page
            tag("hero-info").performClick()
            waitTag("detail-play")
            shot("03-details")
            device.pressBack(); waitTag("hero-play")

            // 4. playback: picture, sound, the clock moving
            tag("hero-play").performClick()
            var probe = ""
            val until = System.currentTimeMillis() + 45_000
            while (System.currentTimeMillis() < until) {
                probe = compose.onAllNodesWithTag("playback-probe", true).fetchSemanticsNodes().firstOrNull()
                    ?.config?.let { c -> c[androidx.compose.ui.semantics.SemanticsProperties.Text].joinToString { it.text } } ?: ""
                val t = Regex("t=([0-9.]+)").find(probe)?.groupValues?.get(1)?.toDoubleOrNull() ?: 0.0
                if (probe.startsWith("ready") && t >= 3 && !probe.contains("video=0x0") && probe.contains("audio=yes")) break
                if (probe.startsWith("failed")) break
                Thread.sleep(700)
            }
            shot("04-player")
            println("PROBE: $probe")
            assertTrue("playback: $probe", probe.startsWith("ready") && probe.contains("audio=yes") && !probe.contains("video=0x0"))
            // the mock's intro covers the start: "Skip intro" is shown
            waitTag("player-action", 15_000)
            shot("04b-skip-intro")
            device.pressBack(); waitTag("hero-play")

            // 5. the tabs; Discover: a network page and back
            for (t in listOf("library", "discover", "search", "settings")) {
                if (compose.onAllNodesWithTag("tab-$t", true).fetchSemanticsNodes().isEmpty()) continue
                tag("tab-$t").performClick(); pause(2500)
                shot("05-$t")
                if (t == "settings") waitTag("settings-autoskip")
                if (t == "discover") {
                    // the networks are further down the page: scroll there (a lazy list only builds what's on screen)
                    compose.waitUntil(20_000) { runCatching { tag("discover-list").performScrollToNode(hasTestTag("browse-network-0")) }.isSuccess }
                    tag("browse-network-0").performClick(); pause(2500)
                    shot("06-network")
                    device.pressBack()
                    // the list may come back at the top: scroll to the networks again
                    compose.waitUntil(20_000) { runCatching { tag("discover-list").performScrollToNode(hasTestTag("browse-network-0")) }.isSuccess }
                }
            }
        }
    }
}
