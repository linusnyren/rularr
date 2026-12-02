package io.rularr.app.play

import android.media.MediaCodecList
import android.media.MediaFormat
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/**
 * What this phone or TV tells Jellyfin it can play – worked out from the device's own decoders. ExoPlayer plays
 * MKV, MP4 and WebM directly (subtitles inside the file too, PGS included); what doesn't fit is turned into HLS by
 * Jellyfin: H.264 (or HEVC when there's a decoder) with AAC – or E-AC3/AC3 when the device can decode or pass them
 * through to a soundbar (most TVs).
 */
object DeviceProfile {
    private val decoders: Set<String> by lazy {
        MediaCodecList(MediaCodecList.ALL_CODECS).codecInfos.filter { !it.isEncoder }.flatMap { it.supportedTypes.toList() }
            .map { it.lowercase() }.toSet()
    }
    private fun has(mime: String) = mime in decoders

    val hevc get() = has(MediaFormat.MIMETYPE_VIDEO_HEVC)

    /** what the best decoder for a format really manages: largest picture and whether it does 10-bit (HEVC Main10) */
    private data class Caps(val width: Int, val height: Int, val tenBit: Boolean)
    private fun caps(mime: String): Caps? {
        var best: Caps? = null
        for (info in MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos) {
            if (info.isEncoder || info.supportedTypes.none { it.equals(mime, true) }) continue
            val c = runCatching { info.getCapabilitiesForType(mime) }.getOrNull() ?: continue
            val v = c.videoCapabilities ?: continue
            val w = v.supportedWidths.upper; val h = v.supportedHeights.upper
            val ten = c.profileLevels.any { it.profile == android.media.MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10 ||
                it.profile == android.media.MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10 }
            val cand = Caps(w, h, ten)
            if (best == null || w * h > best.width * best.height || (w * h == best.width * best.height && ten)) best = cand
        }
        return best
    }
    private val h264Caps by lazy { caps(MediaFormat.MIMETYPE_VIDEO_AVC) }
    private val hevcCaps by lazy { caps(MediaFormat.MIMETYPE_VIDEO_HEVC) }
    private val vp9 get() = has(MediaFormat.MIMETYPE_VIDEO_VP9)
    private val av1 get() = has("video/av01")
    private val ac3 get() = has(MediaFormat.MIMETYPE_AUDIO_AC3)
    private val eac3 get() = has(MediaFormat.MIMETYPE_AUDIO_EAC3)

    fun build(isTv: Boolean, maxBitrate: Int, burnImageSubtitles: Boolean): JsonObject {
        val video = listOfNotNull("h264", "hevc".takeIf { hevc }, "vp9".takeIf { vp9 }, "av1".takeIf { av1 }).joinToString(",")
        val dolby = listOfNotNull("eac3".takeIf { eac3 }, "ac3".takeIf { ac3 })
        val audio = (listOf("aac", "mp3", "opus", "vorbis", "flac") + dolby).joinToString(",")
        // HLS from Jellyfin: on a TV prefer Dolby (5.1 to the soundbar), on a phone AAC
        val hlsAudio = (if (isTv) dolby + "aac" else listOf("aac") + dolby).joinToString(",")
        val hlsVideo = listOfNotNull("hevc".takeIf { hevc }, "h264").joinToString(",")
        return buildJsonObject {
            put("MaxStreamingBitrate", maxBitrate)
            put("MaxStaticBitrate", maxBitrate)
            putJsonArray("DirectPlayProfiles") {
                addJsonObject { put("Container", "mkv,webm,mp4,m4v,mov"); put("Type", "Video"); put("VideoCodec", video); put("AudioCodec", audio) }
                addJsonObject { put("Container", "ts,mpegts"); put("Type", "Video"); put("VideoCodec", listOfNotNull("h264", "hevc".takeIf { hevc }).joinToString(",")); put("AudioCodec", audio) }
            }
            putJsonArray("TranscodingProfiles") {
                addJsonObject {
                    put("Container", "mp4"); put("Type", "Video"); put("Protocol", "hls"); put("Context", "Streaming")
                    put("VideoCodec", hlsVideo); put("AudioCodec", hlsAudio); put("MaxAudioChannels", if (isTv) "8" else "6")
                    put("MinSegments", "2"); put("BreakOnNonKeyFrames", true); put("SegmentLength", 6)
                }
            }
            putJsonArray("ContainerProfiles") {}
            // the limits of this device's decoders – beyond them Jellyfin converts (a cheap stick or the emulator lists
            // an HEVC decoder that can't do 4K or 10-bit)
            putJsonArray("CodecProfiles") {
                addJsonObject {
                    put("Type", "Video"); put("Codec", "h264")
                    putJsonArray("Conditions") {
                        addJsonObject { put("Condition", "LessThanEqual"); put("Property", "VideoBitDepth"); put("Value", "8"); put("IsRequired", false) }
                        addJsonObject { put("Condition", "NotEquals"); put("Property", "IsInterlaced"); put("Value", "true"); put("IsRequired", false) }
                        h264Caps?.let { c ->
                            addJsonObject { put("Condition", "LessThanEqual"); put("Property", "Width"); put("Value", "${c.width}"); put("IsRequired", false) }
                            addJsonObject { put("Condition", "LessThanEqual"); put("Property", "Height"); put("Value", "${c.height}"); put("IsRequired", false) }
                        }
                    }
                }
                hevcCaps?.let { c ->
                    addJsonObject {
                        put("Type", "Video"); put("Codec", "hevc")
                        putJsonArray("Conditions") {
                            addJsonObject { put("Condition", "LessThanEqual"); put("Property", "VideoBitDepth"); put("Value", if (c.tenBit) "10" else "8"); put("IsRequired", false) }
                            addJsonObject { put("Condition", "LessThanEqual"); put("Property", "Width"); put("Value", "${c.width}"); put("IsRequired", false) }
                            addJsonObject { put("Condition", "LessThanEqual"); put("Property", "Height"); put("Value", "${c.height}"); put("IsRequired", false) }
                        }
                    }
                }
            }
            putJsonArray("SubtitleProfiles") {
                // inside a file played directly ExoPlayer shows them all; in Jellyfin's HLS they come as WebVTT
                for (f in listOf("srt", "subrip", "ass", "ssa", "vtt", "webvtt", "mov_text", "tx3g"))
                    addJsonObject { put("Format", f); put("Method", "Embed") }
                for (f in listOf("pgssub", "dvdsub", "dvbsub", "vobsub"))
                    addJsonObject { put("Format", f); put("Method", if (burnImageSubtitles) "Encode" else "Embed") }
                addJsonObject { put("Format", "vtt"); put("Method", "Hls") }
                for (f in listOf("srt", "subrip", "ass", "ssa")) addJsonObject { put("Format", f); put("Method", "External") }
            }
        }
    }
}
