import Foundation

// Jellyfin items as Rularr passes them through (/jf or /peer/<id>/jf). Field names follow Jellyfin's JSON.
struct ItemUserData: Codable, Hashable {
    var PlaybackPositionTicks: Int64?
    var PlayedPercentage: Double?
    var Played: Bool?
    var IsFavorite: Bool?
    var UnplayedItemCount: Int?
}

struct MediaStream: Codable, Hashable {
    var Index: Int
    var kind: String
    var Codec: String?
    var Language: String?
    var DisplayTitle: String?
    var IsDefault: Bool?
    var IsForced: Bool?
    var IsExternal: Bool?
    var Channels: Int?
    var Profile: String?
    var VideoRangeType: String?
    var Width: Int?
    var DeliveryMethod: String?          // PlaybackInfo: Hls, External, Encode (burned in), Embed
    enum CodingKeys: String, CodingKey {
        case Index, kind = "Type", Codec, Language, DisplayTitle, IsDefault, IsForced, IsExternal, Channels, Profile, VideoRangeType, Width, DeliveryMethod
    }
    static let imageCodecs = ["pgssub", "pgs", "dvdsub", "dvbsub", "vobsub", "hdmv_pgs_subtitle", "dvd_subtitle"]
    var isImageSubtitle: Bool { Self.imageCodecs.contains((Codec ?? "").lowercased()) }
}

struct MediaSource: Codable, Hashable {
    var Id: String
    var MediaStreams: [MediaStream]?
    var TranscodingUrl: String?
    var SupportsDirectPlay: Bool?
    var ETag: String?
    var DefaultAudioStreamIndex: Int?
    var DefaultSubtitleStreamIndex: Int?
}

struct Person: Codable, Hashable {
    var Id: String
    var Name: String
    var Role: String?
    var kind: String?
    var PrimaryImageTag: String?
    enum CodingKeys: String, CodingKey { case Id, Name, Role, kind = "Type", PrimaryImageTag }
}

struct NameRef: Codable, Hashable { var Name: String }
struct Trailer: Codable, Hashable { var Url: String }

struct Item: Codable, Hashable, Identifiable {
    var Id: String
    var Name: String
    var kind: String
    var SeriesId: String?
    var SeriesName: String?
    var SeasonId: String?
    var ParentIndexNumber: Int?
    var IndexNumber: Int?
    var ProductionYear: Int?
    var Overview: String?
    var OfficialRating: String?
    var CommunityRating: Double?
    var RunTimeTicks: Int64?
    var Status: String?
    var ChildCount: Int?
    var Genres: [String]?
    var Taglines: [String]?
    var Studios: [NameRef]?
    var People: [Person]?
    var ProviderIds: [String: String]?
    var ImageTags: [String: String]?
    var BackdropImageTags: [String]?
    var ParentBackdropItemId: String?
    var ParentBackdropImageTags: [String]?
    var SeriesPrimaryImageTag: String?
    var UserData: ItemUserData?
    var MediaStreams: [MediaStream]?
    var MediaSources: [MediaSource]?
    var RemoteTrailers: [Trailer]?
    var CollectionType: String?
    var OriginalTitle: String?
    /// Set when the item comes from a friend's Rularr (library sharing) – not part of Jellyfin's JSON.
    var peer: String?

    var id: String { (peer ?? "") + ":" + Id }
    var isSeries: Bool { kind == "Series" }
    var isEpisode: Bool { kind == "Episode" }
    var displayTitle: String { isEpisode ? (SeriesName ?? Name) : Name }
    var resumeTicks: Int64 { UserData?.PlaybackPositionTicks ?? 0 }
    var progress: Double {
        if let p = UserData?.PlayedPercentage, p > 0 { return p / 100 }
        guard let r = RunTimeTicks, r > 0, resumeTicks > 0 else { return 0 }
        return Double(resumeTicks) / Double(r)
    }

    enum CodingKeys: String, CodingKey {
        case Id, Name, kind = "Type", SeriesId, SeriesName, SeasonId, ParentIndexNumber, IndexNumber, ProductionYear, Overview,
             OfficialRating, CommunityRating, RunTimeTicks, Status, ChildCount, Genres, Taglines, Studios, People,
             ProviderIds, ImageTags, BackdropImageTags, ParentBackdropItemId, ParentBackdropImageTags,
             SeriesPrimaryImageTag, UserData, MediaStreams, MediaSources, RemoteTrailers, CollectionType, OriginalTitle
    }
}

struct ItemList: Codable { var Items: [Item]; var TotalRecordCount: Int? }

struct PlaybackInfoResponse: Codable {
    var MediaSources: [MediaSource]
    var PlaySessionId: String?
    var ErrorCode: String?
}

// Rularr's own API
struct Me: Codable {
    var name: String
    var userId: String
    var isAdmin: Bool
    var deviceId: String?
    var streamToken: String?
    var features: Features?
    struct Features: Codable { var seerr: Bool?; var sharing: Bool? }
}

struct PairStart: Codable { var pairId: String; var code: String; var expiresIn: Int? }

struct Peer: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var online: Bool?
    var libraries: [Library]
    struct Library: Codable, Hashable { var Id: String; var Name: String; var CollectionType: String? }
}

struct Ratings: Codable {
    var imdb: Imdb?
    var rt: RT?
    struct Imdb: Codable { var rating: Double; var votes: Int }
    struct RT: Codable { var critics: Int?; var audience: Int? }
}

// Seerr (discover, search, requests)
struct SeerrResult: Codable, Identifiable, Hashable {
    var id: Int
    var mediaType: String?
    var title: String?
    var name: String?
    var posterPath: String?
    var backdropPath: String?
    var overview: String?
    var releaseDate: String?
    var firstAirDate: String?
    var voteAverage: Double?
    var mediaInfo: SeerrMediaInfo?
    var displayTitle: String { title ?? name ?? "" }
    var year: String { String((releaseDate ?? firstAirDate ?? "").prefix(4)) }
}
struct SeerrMediaInfo: Codable, Hashable { var status: Int?; var jellyfinMediaId: String? }
struct SeerrPage: Codable { var results: [SeerrResult]; var totalResults: Int? }
