import AVKit
import VideoToolbox
import SwiftUI

/// Plays an item through Rularr with Apple's own player – Dolby Vision, HDR10+, Atmos and subtitles natively.
/// Same device profile as Safari in the web app; progress is reported to Jellyfin (own or friend's server).
@MainActor
final class Playback: ObservableObject {
    let player = AVPlayer()
    @Published var error: String?
    @Published var item: Item?

    private var api: API
    private var me: Me
    private var playSessionId = ""
    private var mediaSourceId = ""
    private var audioIndex: Int?
    private var subIndex: Int?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var lastReport = Date.distantPast

    init(api: API, me: Me) { self.api = api; self.me = me }

    private var jf: String { API.jf(item?.peer) }

    func start(_ start: Item, fromBeginning: Bool = false) async {
        do {
            var it = try await api.item(start.Id, userId: me.userId, peer: start.peer)
            if it.isSeries, let next = try await nextEpisode(series: it) { it = next }
            item = it
            let ticks = fromBeginning ? 0 : (it.resumeTicks < (it.RunTimeTicks ?? 0) * 95 / 100 ? it.resumeTicks : 0)
            try await load(it, startTicks: ticks)
        } catch { self.error = error.localizedDescription }
    }

    private func nextEpisode(series: Item) async throws -> Item? {
        let up = try await api.list("/Shows/NextUp?userId=\(me.userId)&SeriesId=\(series.Id)&Limit=1", peer: series.peer)
        if let e = up.first { return e }
        return try await api.list("/Shows/\(series.Id)/Episodes?userId=\(me.userId)&Limit=1", peer: series.peer).first
    }

    private func load(_ it: Item, startTicks: Int64) async throws {
        audioIndex = preferredAudio(it)
        subIndex = await preferredSubtitle(it)
        var body: [String: Any] = [
            "UserId": me.userId, "MaxStreamingBitrate": Hardware.current.maxBitrate, "MediaSourceId": it.MediaSources?.first?.Id ?? it.Id,
            "EnableDirectPlay": true, "EnableDirectStream": true, "EnableTranscoding": true,
            "AllowVideoStreamCopy": true, "AllowAudioStreamCopy": true, "AutoOpenLiveStream": true,
            "DeviceProfile": deviceProfile(),
        ]
        if let a = audioIndex { body["AudioStreamIndex"] = a }
        body["SubtitleStreamIndex"] = subIndex ?? -1
        let info: PlaybackInfoResponse = try await api.send("\(jf)/Items/\(it.Id)/PlaybackInfo?userId=\(me.userId)", body: body)
        guard let ms = info.MediaSources.first else { throw APIError(status: 0, message: info.ErrorCode ?? "No media source") }
        playSessionId = info.PlaySessionId ?? ""
        mediaSourceId = ms.Id

        let url: URL
        if let tu = ms.TranscodingUrl {
            url = api.url(jf + tu)
        } else {
            let token = me.streamToken ?? ""
            url = api.url("\(jf)/Videos/\(it.Id)/stream?static=true&MediaSourceId=\(ms.Id)&PlaySessionId=\(playSessionId)&ApiKey=\(token)")
        }
        // the session cookie goes along with every request of the stream (playlists, segments, subtitles)
        let cookies = HTTPCookieStorage.shared.cookies(for: api.baseURL) ?? []
        let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: cookies])
        let playerItem = AVPlayerItem(asset: asset)
        playerItem.externalMetadata = metadata(it)
        player.replaceCurrentItem(with: playerItem)
        if let si = subIndex { await selectSubtitle(asset, playerItem, stream: it.MediaStreams?.first { $0.Index == si }) }
        if startTicks > 0 { await player.seek(to: CMTime(value: startTicks / 10_000, timescale: 1000)) }
        player.play()
        observe(playerItem)
        await report("", ticks: startTicks)
    }

    private func metadata(_ it: Item) -> [AVMetadataItem] {
        func meta(_ id: AVMetadataIdentifier, _ v: String) -> AVMetadataItem {
            let m = AVMutableMetadataItem(); m.identifier = id; m.value = v as NSString; m.extendedLanguageTag = "und"; return m
        }
        var out = [meta(.commonIdentifierTitle, it.isEpisode ? "\(it.SeriesName ?? "") – \(it.Name)" : it.Name)]
        if let o = it.Overview { out.append(meta(.commonIdentifierDescription, o)) }
        return out
    }

    private func observe(_ playerItem: AVPlayerItem) {
        if let t = timeObserver { player.removeTimeObserver(t) }
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 10, preferredTimescale: 1), queue: .main) { [weak self] _ in
            Task { @MainActor in await self?.report("/Progress") }
        }
        if let e = endObserver { NotificationCenter.default.removeObserver(e) }
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: playerItem, queue: .main) { [weak self] _ in
            Task { @MainActor in await self?.ended() }
        }
    }

    private var ticks: Int64 { Int64(max(0, player.currentTime().seconds) * 10_000_000) }

    private func report(_ kind: String, ticks t: Int64? = nil) async {
        guard let it = item else { return }
        await api.fire("\(jf)/Sessions/Playing\(kind)", body: [
            "ItemId": it.Id, "MediaSourceId": mediaSourceId, "PlaySessionId": playSessionId,
            "PositionTicks": t ?? ticks, "IsPaused": player.rate == 0, "CanSeek": true,
            "PlayMethod": "Transcode", "AudioStreamIndex": audioIndex ?? -1, "SubtitleStreamIndex": subIndex ?? -1,
        ])
    }

    /// End of an episode → the next one in the series
    private func ended() async {
        guard let it = item else { return }
        await report("/Stopped")
        await stopEncoding()
        if it.isEpisode, let sid = it.SeriesId,
           let eps = try? await api.list("/Shows/\(sid)/Episodes?userId=\(me.userId)", peer: it.peer),
           let i = eps.firstIndex(where: { $0.Id == it.Id }), i + 1 < eps.count {
            item = eps[i + 1]
            try? await load(eps[i + 1], startTicks: 0)
        }
    }

    func stop() async {
        if let t = timeObserver { player.removeTimeObserver(t); timeObserver = nil }
        if let e = endObserver { NotificationCenter.default.removeObserver(e); endObserver = nil }
        await report("/Stopped")
        player.pause()
        await stopEncoding()
        player.replaceCurrentItem(with: nil)
    }

    private func stopEncoding() async {
        await api.fire("\(jf)/Videos/ActiveEncodings?deviceId=\(me.deviceId ?? "")&playSessionId=\(playSessionId)", method: "DELETE")
    }

    // MARK: - choices (same rules as the web app)

    /// Prefer the Atmos track (Dolby Digital Plus) over TrueHD/DTS – then Atmos reaches the soundbar/receiver
    private func preferredAudio(_ it: Item) -> Int? {
        let audio = (it.MediaStreams ?? []).filter { $0.kind == "Audio" }
        guard audio.count > 1 else { return nil }
        let def = audio.first { $0.IsDefault == true } ?? audio[0]
        let codec = (def.Codec ?? "").lowercased()
        guard codec == "truehd" || codec.hasPrefix("dts") else { return nil }
        let atmos = audio.first { ($0.Codec ?? "").lowercased() == "eac3" && $0.Language == def.Language && (($0.DisplayTitle ?? "") + ($0.Profile ?? "")).contains("Atmos") }
        return atmos?.Index
    }

    /// Turn on the chosen subtitle explicitly – AVPlayer doesn't always auto-select an HLS rendition marked DEFAULT/FORCED
    private func selectSubtitle(_ asset: AVURLAsset, _ playerItem: AVPlayerItem, stream: MediaStream?) async {
        guard let group = try? await asset.loadMediaSelectionGroup(for: .legible) else { return }
        // Rularr marks the chosen rendition DEFAULT+FORCED for the Apple TV, so forced ones must not be filtered out
        let opts = group.options
        func lang(_ s: String?) -> String? {
            guard let s, !s.isEmpty else { return nil }
            return Locale(identifier: s).language.languageCode?.identifier(.alpha2) ?? s
        }
        let want = lang(stream?.Language)
        let pick = group.defaultOption
            ?? opts.first { $0.displayName == stream?.DisplayTitle }
            ?? opts.first { want != nil && lang($0.extendedLanguageTag) == want }
            ?? opts.first
        if let pick { playerItem.select(pick, in: group) }
    }

    /// The user's subtitle language (Jellyfin profile) – nothing if it's missing (not the file's default, often Chinese)
    private func preferredSubtitle(_ it: Item) async -> Int? {
        struct Cfg: Decodable { var Configuration: C?; struct C: Decodable { var SubtitleMode: String?; var SubtitleLanguagePreference: String? } }
        guard let u: Cfg = try? await api.get("/jf/Users/\(me.userId)"), let c = u.Configuration,
              let lang = c.SubtitleLanguagePreference, !lang.isEmpty, c.SubtitleMode != "None" else { return nil }
        let subs = (it.MediaStreams ?? []).filter { $0.kind == "Subtitle" && $0.Language == lang }
        let image = ["pgssub", "pgs", "dvdsub", "dvbsub", "vobsub"]
        let text = subs.first { !image.contains(($0.Codec ?? "").lowercased()) && $0.IsForced != true }
        if c.SubtitleMode == "Always" { return text?.Index }
        return nil
    }

    private func deviceProfile() -> [String: Any] {
        let hw = Hardware.current
        // Apple TV 4K (every generation, incl. the 1st from 2017): HEVC, HDR10, Dolby Vision 5/8, 4K60.
        // HDR10+ plays as its HDR10 base on boxes without HDR10+. Apple TV HD: H.264 up to 1080p, SDR only.
        let ranges = hw.hevc ? "SDR|HDR10|HDR10Plus|HLG|DOVI|DOVIWithHDR10|DOVIWithHLG|DOVIWithSDR|DOVIWithHDR10Plus" : "SDR"
        let video = hw.hevc ? "hevc,h264" : "h264"
        var codecProfiles: [[String: Any]] = [
            ["Type": "Video", "Codec": "h264", "Conditions": [
                ["Condition": "LessThanEqual", "Property": "VideoLevel", "Value": hw.hevc ? "52" : "42", "IsRequired": false],
                ["Condition": "EqualsAny", "Property": "VideoRangeType", "Value": "SDR", "IsRequired": false],
                ["Condition": "LessThanEqual", "Property": "Width", "Value": String(hw.maxWidth), "IsRequired": false],
            ]],
        ]
        if hw.hevc {
            codecProfiles.insert(["Type": "Video", "Codec": "hevc", "Conditions": [
                ["Condition": "EqualsAny", "Property": "VideoRangeType", "Value": ranges, "IsRequired": false],
                ["Condition": "LessThanEqual", "Property": "Width", "Value": String(hw.maxWidth), "IsRequired": false],
            ]], at: 0)
        }
        return [
            "MaxStreamingBitrate": hw.maxBitrate, "MaxStaticBitrate": hw.maxBitrate,
            "DirectPlayProfiles": [["Container": "mp4,m4v,mov", "Type": "Video", "VideoCodec": video, "AudioCodec": "aac,mp3,ac3,eac3,alac,flac"]],
            "TranscodingProfiles": [[
                "Container": "mp4", "Type": "Video", "Protocol": "hls", "Context": "Streaming",
                "VideoCodec": video, "AudioCodec": "alac,eac3,ac3,aac,mp3,flac",
                "MaxAudioChannels": "8", "MinSegments": "2", "BreakOnNonKeyFrames": true,
            ]],
            "ContainerProfiles": [],
            "CodecProfiles": codecProfiles,
            // text subtitles as HLS renditions (the Apple TV shows them and lists them in its menu)
            "SubtitleProfiles": [["Format": "vtt", "Method": "Hls"]] + ["pgssub", "dvdsub", "dvbsub", "vobsub"].map { ["Format": $0, "Method": "External"] },
        ]
    }
}

/// Full-screen player
struct PlayerScreen: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @StateObject private var holder = Holder()
    let item: Item
    var fromBeginning = false

    final class Holder: ObservableObject { @Published var playback: Playback? }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let p = holder.playback {
                PlayerController(player: p.player).ignoresSafeArea()
                if let e = p.error {
                    VStack(spacing: 20) { Text(L("Couldn't play")).font(.title2.bold()); Text(e).foregroundStyle(.secondary); Button(L("Close")) { dismiss() } }
                }
            }
        }
        .task {
            guard let api = model.api, let me = model.me, holder.playback == nil else { return }
            let p = Playback(api: api, me: me)
            holder.playback = p
            await p.start(item, fromBeginning: fromBeginning)
        }
        .onDisappear { if let p = holder.playback { Task { await p.stop() } } }
    }
}

struct PlayerController: UIViewControllerRepresentable {
    let player: AVPlayer
    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let vc = AVPlayerViewController()
        vc.player = player
        // "Match content": the TV switches to the film's frame rate and dynamic range (if the user turned it on)
        vc.appliesPreferredDisplayCriteriaAutomatically = true
        return vc
    }
    func updateUIViewController(_ vc: AVPlayerViewController, context: Context) {}
}

/// What this Apple TV can decode in hardware – decides what Rularr may send untouched
struct Hardware {
    let hevc: Bool
    let maxWidth: Int
    let maxBitrate: Int

    static let current: Hardware = {
        let hevc = VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC)
        // Apple TV HD (A8) has no HEVC decoder and tops out at 1080p; every Apple TV 4K does HEVC and 4K60
        return Hardware(hevc: hevc, maxWidth: hevc ? 4096 : 1920, maxBitrate: hevc ? 120_000_000 : 40_000_000)
    }()
}
