package io.rularr.app.data

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

// Jellyfin items as Rularr passes them through (/jf or /peer/<id>/jf). Field names follow Jellyfin's JSON, like the
// Apple TV app's Models.swift.

@Serializable
data class UserData(
    val PlaybackPositionTicks: Long? = null,
    val PlayedPercentage: Double? = null,
    val Played: Boolean? = null,
    val IsFavorite: Boolean? = null,
    val UnplayedItemCount: Int? = null,
)

@Serializable
data class MediaStream(
    val Index: Int,
    @SerialName("Type") val kind: String = "",
    val Codec: String? = null,
    val Language: String? = null,
    val DisplayTitle: String? = null,
    val IsDefault: Boolean? = null,
    val IsForced: Boolean? = null,
    val IsExternal: Boolean? = null,
    val Channels: Int? = null,
    val Profile: String? = null,
    val VideoRangeType: String? = null,
    val Width: Int? = null,
    val DeliveryMethod: String? = null,
    val DeliveryUrl: String? = null,
) {
    val isImageSubtitle get() = (Codec ?: "").lowercase() in IMAGE_CODECS
    val title get() = DisplayTitle ?: Language ?: "$Index"
    companion object { val IMAGE_CODECS = setOf("pgssub", "pgs", "dvdsub", "dvbsub", "vobsub", "hdmv_pgs_subtitle", "dvd_subtitle") }
}

@Serializable
data class MediaSource(
    val Id: String,
    val MediaStreams: List<MediaStream>? = null,
    val TranscodingUrl: String? = null,
    val SupportsDirectPlay: Boolean? = null,
    val Container: String? = null,
)

@Serializable
data class Person(
    val Id: String,
    val Name: String,
    val Role: String? = null,
    @SerialName("Type") val kind: String? = null,
    val PrimaryImageTag: String? = null,
)

@Serializable data class NameRef(val Name: String)

@Serializable
data class Item(
    val Id: String,
    val Name: String = "",
    @SerialName("Type") val kind: String = "",
    val SeriesId: String? = null,
    val SeriesName: String? = null,
    val SeasonId: String? = null,
    val ParentIndexNumber: Int? = null,
    val IndexNumber: Int? = null,
    val ProductionYear: Int? = null,
    val Overview: String? = null,
    val OfficialRating: String? = null,
    val CommunityRating: Double? = null,
    val RunTimeTicks: Long? = null,
    val ChildCount: Int? = null,
    val Genres: List<String>? = null,
    val Studios: List<NameRef>? = null,
    val People: List<Person>? = null,
    val ProviderIds: Map<String, String>? = null,
    val ImageTags: Map<String, String>? = null,
    val BackdropImageTags: List<String>? = null,
    val ParentBackdropItemId: String? = null,
    val ParentBackdropImageTags: List<String>? = null,
    val SeriesPrimaryImageTag: String? = null,
    val UserData: UserData? = null,
    val MediaStreams: List<MediaStream>? = null,
    val MediaSources: List<MediaSource>? = null,
    val CollectionType: String? = null,
    /** set when the item comes from a friend's Rularr (library sharing) – not part of Jellyfin's JSON */
    val peer: String? = null,
) {
    val key get() = (peer ?: "") + ":" + Id
    val isSeries get() = kind == "Series"
    val isEpisode get() = kind == "Episode"
    val displayTitle get() = if (isEpisode) SeriesName ?: Name else Name
    val resumeTicks get() = UserData?.PlaybackPositionTicks ?: 0L
    val progress: Float
        get() {
            val p = UserData?.PlayedPercentage
            if (p != null && p > 0) return (p / 100).toFloat()
            val r = RunTimeTicks ?: return 0f
            return if (r > 0 && resumeTicks > 0) resumeTicks.toFloat() / r else 0f
        }
}

@Serializable data class ItemList(val Items: List<Item> = emptyList(), val TotalRecordCount: Int? = null)

@Serializable
data class PlaybackInfoResponse(val MediaSources: List<MediaSource> = emptyList(), val PlaySessionId: String? = null, val ErrorCode: String? = null)

// Rularr's own API
@Serializable
data class Me(
    val name: String,
    val userId: String,
    val isAdmin: Boolean = false,
    val deviceId: String? = null,
    val streamToken: String? = null,
    val features: Features? = null,
) {
    @Serializable data class Features(val seerr: Boolean? = null, val sharing: Boolean? = null)
}

@Serializable data class PairStart(val pairId: String, val code: String, val expiresIn: Int? = null)

@Serializable
data class Peer(val id: String, val name: String, val online: Boolean? = null, val libraries: List<Library> = emptyList()) {
    @Serializable data class Library(val Id: String, val Name: String, val CollectionType: String? = null)
}

@Serializable
data class Ratings(val imdb: Imdb? = null, val rt: RT? = null) {
    @Serializable data class Imdb(val rating: Double, val votes: Int = 0)
    @Serializable data class RT(val critics: Int? = null, val audience: Int? = null)
}

// Seerr (discover, search, requests)
@Serializable
data class SeerrResult(
    val id: Int,
    val mediaType: String? = null,
    val title: String? = null,
    val name: String? = null,
    val posterPath: String? = null,
    val backdropPath: String? = null,
    val overview: String? = null,
    val releaseDate: String? = null,
    val firstAirDate: String? = null,
    val voteAverage: Double? = null,
    val mediaInfo: SeerrMediaInfo? = null,
) {
    val displayTitle get() = title ?: name ?: ""
    val year get() = (releaseDate ?: firstAirDate ?: "").take(4)
}
@Serializable data class SeerrMediaInfo(val status: Int? = null, val jellyfinMediaId: String? = null)
@Serializable data class SeerrPage(val results: List<SeerrResult> = emptyList(), val totalPages: Int? = null)

@Serializable data class HomeServiceRow(val title: String, val name: String, val mediaType: String, val path: String)
@Serializable data class HomeServices(val rows: List<HomeServiceRow> = emptyList())
@Serializable data class BrowseSource(val id: Int, val name: String)
@Serializable data class BrowseSources(val networks: List<BrowseSource> = emptyList(), val studios: List<BrowseSource> = emptyList())
@Serializable data class Genre(val id: Int, val name: String)

/** something to browse: a network, studio or genre (Rularr API path, paged with ?page=) */
@Serializable data class BrowseEntry(val name: String, val path: String, val mediaType: String)

@Serializable
data class UpcomingEpisode(
    val seriesTitle: String? = null,
    val tvdbId: Int? = null,
    val season: Int = 0,
    val episode: Int = 0,
    val title: String? = null,
    val airDateUtc: String? = null,
    val poster: String? = null,
    val fanart: String? = null,
)

/** Radarr/Sonarr's "1.02:03:04" (days.hh:mm:ss) or "00:12:34" */
fun parseTimeLeft(s: String): Long? {
    val dayParts = s.split(".")
    val days = if (dayParts.size > 1) dayParts[0].toLongOrNull() ?: 0 else 0
    val hms = dayParts.last().split(":").mapNotNull { it.toDoubleOrNull() }
    return if (hms.size == 3) days * 86400 + (hms[0] * 3600 + hms[1] * 60 + hms[2]).toLong() else null
}

@Serializable data class RequestPage(val results: List<MediaRequest> = emptyList())

@Serializable
data class MediaRequest(
    val id: Int,
    val status: Int = 0,          // 1 waiting for approval, 2 approved, 3 declined, 4 failed, 5 done
    val type: String = "movie",
    val media: Media,
    val title: String? = null,
    val posterPath: String? = null,
) {
    @Serializable data class Media(val tmdbId: Int, val status: Int? = null, val jellyfinMediaId: String? = null, val downloadStatus: List<Transfer>? = null)
    @Serializable data class Transfer(val size: Double? = null, val sizeLeft: Double? = null, val timeLeft: String? = null, val estimatedCompletionTime: String? = null)

    enum class Phase { Waiting, Approved, Coming, Partly, Ready, Declined, Failed }
    val phase: Phase
        get() = when {
            media.status == 5 -> Phase.Ready
            status == 3 -> Phase.Declined
            status == 4 -> Phase.Failed
            !media.downloadStatus.isNullOrEmpty() -> Phase.Coming
            media.status == 4 -> Phase.Partly
            status == 1 -> Phase.Waiting
            else -> Phase.Approved
        }
    /** seconds until everything on its way has arrived – the slowest transfer (Radarr/Sonarr's estimate) */
    val secondsLeft: Long?
        get() {
            val now = System.currentTimeMillis() / 1000
            val secs = media.downloadStatus.orEmpty().mapNotNull { t ->
                t.estimatedCompletionTime?.let { runCatching { java.time.OffsetDateTime.parse(it).toEpochSecond() - now }.getOrNull() }
                    ?: t.timeLeft?.let(::parseTimeLeft)
            }.maxOrNull()
            return secs?.takeIf { it > 30 }
        }
    /** 0…1 over everything on its way for this title */
    val progress: Float?
        get() {
            val t = media.downloadStatus ?: return null
            val size = t.sumOf { it.size ?: 0.0 }; val left = t.sumOf { it.sizeLeft ?: 0.0 }
            return if (size > 0) (1 - left / size).toFloat().coerceIn(0f, 1f) else null
        }
}
