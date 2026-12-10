package io.rularr.app.play

import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import io.rularr.app.data.Api
import io.rularr.app.data.AppState
import io.rularr.app.data.Item
import io.rularr.app.data.MediaSource
import io.rularr.app.data.MediaStream
import io.rularr.app.data.PlaybackInfoResponse
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * Plays an item through Rularr with ExoPlayer: a file directly when the device can (MKV with its own subtitles
 * included), else Jellyfin's HLS. Progress is reported to Jellyfin (own or friend's), the next episode follows,
 * another audio track or subtitle restarts the stream where you are (Jellyfin sends one audio track per stream).
 * Same rules as the Apple TV app's Playback.
 */
class Playback(context: Context, private val app: AppState) {
    private val api: Api = app.api!!
    private val me = app.me!!
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    val player: ExoPlayer = ExoPlayer.Builder(context)
        .setRenderersFactory(DefaultRenderersFactory(context).setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER))
        .setMediaSourceFactory(DefaultMediaSourceFactory(OkHttpDataSource.Factory(api.http)))
        .build()

    var item by mutableStateOf<Item?>(null); private set
    var error by mutableStateOf<String?>(null); private set
    var tracksVersion by mutableIntStateOf(0); private set
    private var audioIndex: Int? = null
    private var subIndex: Int? = null
    private var playSessionId = ""
    private var mediaSourceId = ""
    private var playMethod = "Transcode"
    private var reporter: Job? = null
    private var jf = "/jf"

    // Skip intro/recap and Next episode (same rules as the Apple apps and the web): positions from Rularr's
    // /api/segments (Jellyfin's media segments or chapter names); "Next episode" from the end credits on (else the
    // last 45 s), and at the end a short countdown
    enum class SkipKind { INTRO, RECAP }
    @Serializable data class Segment(val start: Double, val end: Double)
    @Serializable data class Segments(val intro: Segment? = null, val recap: Segment? = null, val credits: Segment? = null, val autoSkip: Boolean = false)
    /** "Always skip intro" (Settings): each intro/recap is jumped over once by itself – seeking back into it plays it */
    private val autoSkipped = mutableSetOf<SkipKind>()
    var skip by mutableStateOf<SkipKind?>(null); private set
    var nextUp by mutableStateOf<Item?>(null); private set
    var countdown by mutableStateOf<Int?>(null); private set
    private var segments: Segments? = null
    private var nextEp: Item? = null
    private var countdownJob: Job? = null
    private var overlayJob: Job? = null

    val audioStreams get() = item?.MediaStreams.orEmpty().filter { it.kind == "Audio" }
    val subtitleStreams get() = item?.MediaStreams.orEmpty().filter { it.kind == "Subtitle" }
    val currentAudio get() = audioIndex ?: audioStreams.firstOrNull { it.IsDefault == true }?.Index ?: audioStreams.firstOrNull()?.Index
    val currentSubtitle get() = subIndex

    init {
        player.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_ENDED) scope.launch { ended() } }
            override fun onIsPlayingChanged(isPlaying: Boolean) { updateOverlays() }
            override fun onPlayerError(e: PlaybackException) { error = e.errorCodeName + ": " + (e.cause?.message ?: e.message) }
        })
    }

    fun start(start: Item, fromBeginning: Boolean) = scope.launch {
        try {
            var it = api.item(start.Id, me.userId, start.peer)
            if (it.isSeries) nextEpisode(it)?.let { e -> it = e }
            item = it
            jf = Api.jf(it.peer)
            val r = it.RunTimeTicks ?: 0
            val ticks = AUTOPLAY_START?.let { s -> s * 10_000_000 } ?: if (fromBeginning || it.resumeTicks >= r * 95 / 100) 0 else it.resumeTicks
            load(it, ticks)
        } catch (e: Exception) { error = e.message ?: e.toString() }
    }

    fun switchTracks(audio: Int?, subtitle: Int?) = scope.launch {
        val it = item ?: return@launch
        val at = player.currentPosition * 10_000
        stopEncoding()
        audioIndex = audio; subIndex = subtitle
        try { load(it, at, keepChoices = true) } catch (e: Exception) { error = e.message }
    }

    private suspend fun nextEpisode(series: Item): Item? =
        api.list("/Shows/NextUp?userId=${me.userId}&SeriesId=${series.Id}&Limit=1", series.peer).firstOrNull()
            ?: api.list("/Shows/${series.Id}/Episodes?userId=${me.userId}&Limit=1", series.peer).firstOrNull()

    private suspend fun playbackInfo(it: Item, burn: Boolean, directPlay: Boolean): Pair<PlaybackInfoResponse, MediaSource> {
        val body = buildJsonObject {
            put("UserId", me.userId)
            put("MaxStreamingBitrate", MAX_BITRATE)
            put("MediaSourceId", it.MediaSources?.firstOrNull()?.Id ?: it.Id)
            put("EnableDirectPlay", directPlay); put("EnableDirectStream", true); put("EnableTranscoding", true)
            put("AllowVideoStreamCopy", true); put("AllowAudioStreamCopy", true); put("AutoOpenLiveStream", true)
            put("DeviceProfile", DeviceProfile.build(app.isTv, MAX_BITRATE, burn))
            audioIndex?.let { a -> put("AudioStreamIndex", a) }
            put("SubtitleStreamIndex", subIndex ?: -1)
        }
        val info: PlaybackInfoResponse = api.send("$jf/Items/${it.Id}/PlaybackInfo?userId=${me.userId}", body)
        val ms = info.MediaSources.firstOrNull() ?: throw Exception(info.ErrorCode ?: "No media source")
        return info to ms
    }

    private suspend fun load(it: Item, startTicks: Long, keepChoices: Boolean = false) {
        if (!keepChoices) { audioIndex = preferredAudio(it); subIndex = preferredSubtitle(it) }
        val chosen = it.MediaStreams?.firstOrNull { s -> s.kind == "Subtitle" && s.Index == subIndex }
        var (info, ms) = playbackInfo(it, burn = false, directPlay = true)
        // an image subtitle (PGS/DVD) in a stream Jellyfin converts: only possible burned into the picture
        if (ms.TranscodingUrl != null && chosen?.isImageSubtitle == true) {
            val again = playbackInfo(it, burn = true, directPlay = true); info = again.first; ms = again.second
        }
        playSessionId = info.PlaySessionId ?: ""
        mediaSourceId = ms.Id
        tracksVersion++

        val subs = mutableListOf<MediaItem.SubtitleConfiguration>()
        val url: String
        val tu = ms.TranscodingUrl
        if (tu != null) {
            playMethod = if (Regex("TranscodeReasons=ContainerNotSupported(&|$)").containsMatchIn(tu)) "DirectStream" else "Transcode"
            url = api.url(jf + tu)
        } else {
            playMethod = "DirectPlay"
            url = api.url("$jf/Videos/${it.Id}/stream?static=true&MediaSourceId=${ms.Id}&PlaySessionId=$playSessionId&ApiKey=${me.streamToken ?: ""}")
        }
        // a text subtitle Jellyfin delivers as its own file: given to ExoPlayer alongside the video
        ms.MediaStreams?.firstOrNull { s -> s.kind == "Subtitle" && s.Index == subIndex && s.DeliveryMethod == "External" && s.DeliveryUrl != null }?.let { s ->
            subs += MediaItem.SubtitleConfiguration.Builder(Uri.parse(api.url(jf + s.DeliveryUrl)))
                .setMimeType(mimeFor(s)).setLanguage(s.Language).setLabel(s.title)
                .setSelectionFlags(C.SELECTION_FLAG_DEFAULT or C.SELECTION_FLAG_FORCED).build()
        }
        val media = MediaItem.Builder().setUri(url)
            .apply { if (tu != null) setMimeType(MimeTypes.APPLICATION_M3U8) }
            .setSubtitleConfigurations(subs)
            .setMediaMetadata(MediaMetadata.Builder().setTitle(if (it.isEpisode) "${it.SeriesName ?: ""} – ${it.Name}" else it.Name).setDescription(it.Overview).build())
            .build()
        applySubtitleChoice(chosen)
        player.setMediaItem(media, startTicks / 10_000)
        player.prepare()
        player.playWhenReady = true
        startReporting()
        report("", startTicks)
        loadExtras(it)
    }

    /** segments and the next episode, for the buttons over the picture */
    private fun loadExtras(it: Item) {
        segments = null; nextEp = null; skip = null; nextUp = null; countdown = null; autoSkipped.clear()
        countdownJob?.cancel()
        scope.launch {
            val q = it.peer?.let { p -> "?peer=" + java.net.URLEncoder.encode(p, "UTF-8") } ?: ""
            val sg = runCatching { api.get<Segments>("/api/segments/${it.Id}$q") }.getOrNull()
            if (item?.Id != it.Id) return@launch
            segments = sg
            if (it.isEpisode && it.SeriesId != null) {
                val eps = runCatching { api.list("/Shows/${it.SeriesId}/Episodes?userId=${me.userId}", it.peer) }.getOrDefault(emptyList())
                val i = eps.indexOfFirst { e -> e.Id == it.Id }
                if (i >= 0 && i + 1 < eps.size && item?.Id == it.Id) nextEp = eps[i + 1]
            }
        }
        if (overlayJob == null) overlayJob = scope.launch { while (isActive) { updateOverlays(); delay(500) } }
    }

    private fun updateOverlays() {
        if (countdown != null) return
        val t = player.currentPosition / 1000.0
        fun inside(s: Segment?) = s != null && t >= s.start && t < s.end - 1
        val k = when { inside(segments?.intro) -> SkipKind.INTRO; inside(segments?.recap) -> SkipKind.RECAP; else -> null }
        if (k != null && segments?.autoSkip == true && autoSkipped.add(k)) { skip = k; skipSegment(); return }
        if (k != skip) skip = k
        var showNext = false
        if (nextEp != null && k == null) {
            val dur = (item?.RunTimeTicks ?: 0L) / 10_000_000.0
            val left = dur - t
            showNext = dur > 0 && left > 0 && ((segments?.credits?.let { c -> t >= c.start } ?: false) || left < 45)
        }
        val want = if (showNext) nextEp else null
        if (want?.Id != nextUp?.Id) nextUp = want
    }

    fun skipSegment() {
        val s = when (skip) { SkipKind.INTRO -> segments?.intro; SkipKind.RECAP -> segments?.recap; null -> null } ?: return
        skip = null
        player.seekTo((s.end * 1000).toLong())
    }

    fun playNext() = scope.launch {
        val n = nextEp ?: return@launch
        countdownJob?.cancel(); countdown = null; nextUp = null
        report("/Stopped"); stopEncoding()
        item = n
        try { load(n, 0) } catch (e: Exception) { error = e.message }
    }

    /** our choice, also for a subtitle inside a file played directly: on (its language) or off */
    private fun applySubtitleChoice(s: MediaStream?) {
        val b = player.trackSelectionParameters.buildUpon()
        if (s == null) b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
        else {
            b.setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).setPreferredTextLanguage(s.Language)
                .setSelectUndeterminedTextLanguage(true).setIgnoredTextSelectionFlags(0)
        }
        val audio = item?.MediaStreams?.firstOrNull { a -> a.kind == "Audio" && a.Index == currentAudio }
        audio?.Language?.let { b.setPreferredAudioLanguage(it) }
        player.trackSelectionParameters = b.build()
    }

    private fun mimeFor(s: MediaStream) = when ((s.Codec ?: "").lowercase()) {
        "ass", "ssa" -> MimeTypes.TEXT_SSA
        "vtt", "webvtt" -> MimeTypes.TEXT_VTT
        else -> MimeTypes.APPLICATION_SUBRIP
    }

    private fun startReporting() {
        reporter?.cancel()
        reporter = scope.launch { while (isActive) { delay(10_000); report("/Progress") } }
    }

    private suspend fun report(kind: String, ticks: Long? = null) {
        if (!REPORTING) return
        val it = item ?: return
        api.fire("$jf/Sessions/Playing$kind", body = buildJsonObject {
            put("ItemId", it.Id); put("MediaSourceId", mediaSourceId); put("PlaySessionId", playSessionId)
            put("PositionTicks", ticks ?: (player.currentPosition * 10_000)); put("IsPaused", !player.isPlaying); put("CanSeek", true)
            put("PlayMethod", playMethod); put("AudioStreamIndex", currentAudio ?: -1); put("SubtitleStreamIndex", subIndex ?: -1)
        })
    }

    /** end of an episode → the next one in the series after a short countdown (its button plays it at once) */
    private suspend fun ended() {
        if (item == null) return
        val n = nextEp
        if (n == null) { report("/Stopped"); stopEncoding(); return }
        nextUp = n; skip = null
        countdownJob?.cancel()
        countdownJob = scope.launch {
            for (s in 8 downTo 1) { countdown = s; delay(1000) }
            playNext()
        }
    }

    fun release() {
        reporter?.cancel()
        val pos = player.currentPosition * 10_000
        val a = api; val id = playSessionId
        // reporting the stop must outlive the player screen
        CoroutineScope(Dispatchers.IO).launch {
            if (REPORTING) report("/Stopped", pos)
            a.fire("$jf/Videos/ActiveEncodings?deviceId=${app.deviceId}&playSessionId=$id", method = "DELETE")
        }
        player.release()
        scope.cancel()
    }

    private suspend fun stopEncoding() = api.fire("$jf/Videos/ActiveEncodings?deviceId=${app.deviceId}&playSessionId=$playSessionId", method = "DELETE")

    // choices (same rules as the web app)
    private fun preferredAudio(it: Item): Int? {
        val audio = it.MediaStreams.orEmpty().filter { s -> s.kind == "Audio" }
        if (audio.size < 2) return null
        val def = audio.firstOrNull { s -> s.IsDefault == true } ?: audio[0]
        val codec = (def.Codec ?: "").lowercase()
        if (codec != "truehd" && !codec.startsWith("dts")) return null
        return audio.firstOrNull { s -> (s.Codec ?: "").lowercase() == "eac3" && s.Language == def.Language && ((s.DisplayTitle ?: "") + (s.Profile ?: "")).contains("Atmos") }?.Index
    }

    @Serializable private data class Cfg(val Configuration: C? = null) { @Serializable data class C(val SubtitleMode: String? = null, val SubtitleLanguagePreference: String? = null) }

    /** the user's subtitle language (Jellyfin profile) – nothing if it's missing */
    private suspend fun preferredSubtitle(it: Item): Int? {
        val c = runCatching { api.get<Cfg>("/jf/Users/${me.userId}").Configuration }.getOrNull() ?: return null
        val lang = c.SubtitleLanguagePreference?.takeIf { l -> l.isNotEmpty() } ?: return null
        if (c.SubtitleMode == "None" || c.SubtitleMode != "Always") return null
        return it.MediaStreams.orEmpty().firstOrNull { s -> s.kind == "Subtitle" && s.Language == lang && s.IsForced != true }?.Index
    }

    companion object {
        const val MAX_BITRATE = 120_000_000
        /** UI tests: play without telling Jellyfin */
        var REPORTING = true
        /** UI tests: show what the player does as text (the playback probe) */
        var PROBING = false
        /** UI tests against a real library: open the player on this item, at this second */
        var AUTOPLAY: String? = null
        var AUTOPLAY_START: Long? = null
    }
}
