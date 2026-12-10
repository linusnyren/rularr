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
    private var playMethod = "Transcode"
    /// bumps when the tracks or the choice change – the player's Audio/Subtitles menus are rebuilt
    @Published var tracksVersion = 0
    /// iPhone/iPad: our track button shows with the player's own controls (visible at start, a tap toggles them)
    @Published var chromeVisible = true

    /// Skip intro/recap and Next episode – where they are comes from Rularr's /api/segments (Jellyfin's media segments
    /// or chapter names); "Next episode" shows from the end credits on (else the last 45 s) and counts down at the end
    enum SkipKind { case intro, recap }
    struct Segment: Decodable { var start: Double; var end: Double }
    struct Segments: Decodable { var intro: Segment?; var recap: Segment?; var credits: Segment?; var autoSkip: Bool? }
    /// "Always skip intro" (Settings): each intro/recap is jumped over once by itself – seeking back into it plays it
    private var autoSkipped: Set<String> = []
    @Published var skip: SkipKind?
    @Published var nextUp: Item?
    @Published var countdown: Int?
    private var segments: Segments?
    private var nextEp: Item?
    private var overlayObserver: Any?
    private var countdownTask: Task<Void, Never>?

    /// UI tests only (launch argument -rularr.playbackProbe YES): what the player really does – ready, time, picture
    /// size, audio, and the subtitle cues AVPlayer rendered – shown as text the test reads
    static let probing = UserDefaults.standard.bool(forKey: "rularr.playbackProbe")
    @Published var probe = "loading|stage=start"
    private let legible = LegibleCounter()
    private var probeTask: Task<Void, Never>?
    private var stage = "start"
    private var legibleGroup: AVMediaSelectionGroup?

    init(api: API, me: Me) {
        self.api = api; self.me = me
        // The app picks audio and subtitles itself (the user's Jellyfin settings). Left on, tvOS re-applies its own
        // criteria once the item is ready and switches our subtitle off again (seen on tvOS 27).
        player.appliesMediaSelectionCriteriaAutomatically = false
        if Self.probing {
            // independent of playback progress, so a stall or an early failure is visible too
            probeTask = Task { @MainActor [weak self] in
                while !Task.isCancelled { self?.updateProbe(); try? await Task.sleep(nanoseconds: 400_000_000) }
            }
        }
    }

    private var jf: String { API.jf(item?.peer) }

    func start(_ start: Item, fromBeginning: Bool = false) async {
        do {
            var it = try await api.item(start.Id, userId: me.userId, peer: start.peer)
            if it.isSeries, let next = try await nextEpisode(series: it) { it = next }
            item = it
            var ticks = fromBeginning ? 0 : (it.resumeTicks < (it.RunTimeTicks ?? 0) * 95 / 100 ? it.resumeTicks : 0)
            // UI tests against a real library: start at a given second, with a given subtitle (e.g. PGS → burned in)
            let d = UserDefaults.standard
            if let s = d.object(forKey: "rularr.autoplayStart") as? String, let sec = Double(s) { ticks = Int64(sec * 10_000_000) }
            if let s = d.object(forKey: "rularr.autoplaySubtitle") as? String, let idx = Int(s) {
                subIndex = idx >= 0 ? idx : nil
                audioIndex = preferredAudio(it)
                try await load(it, startTicks: ticks, keepChoices: true)
                return
            }
            try await load(it, startTicks: ticks)
        } catch { self.error = error.localizedDescription }
    }

    /// Another audio track or subtitle: restart the stream at the same position with the new choice (Jellyfin sends
    /// one audio track per stream, and image subtitles have to be burned in)
    func switchTracks(audio: Int?, subtitle: Int?) async {
        guard let it = item else { return }
        let at = ticks
        player.pause()
        await stopEncoding()
        audioIndex = audio
        subIndex = subtitle
        do { try await load(it, startTicks: at, keepChoices: true) } catch { self.error = error.localizedDescription }
    }

    var audioStreams: [MediaStream] { (item?.MediaStreams ?? []).filter { $0.kind == "Audio" } }
    var subtitleStreams: [MediaStream] { (item?.MediaStreams ?? []).filter { $0.kind == "Subtitle" } }
    var currentAudio: Int? { audioIndex ?? audioStreams.first(where: { $0.IsDefault == true })?.Index ?? audioStreams.first?.Index }
    var currentSubtitle: Int? { subIndex }

    private func nextEpisode(series: Item) async throws -> Item? {
        let up = try await api.list("/Shows/NextUp?userId=\(me.userId)&SeriesId=\(series.Id)&Limit=1", peer: series.peer)
        if let e = up.first { return e }
        return try await api.list("/Shows/\(series.Id)/Episodes?userId=\(me.userId)&Limit=1", peer: series.peer).first
    }

    private func playbackInfo(_ it: Item, burnImageSubs: Bool, directPlay: Bool) async throws -> (PlaybackInfoResponse, MediaSource) {
        var body: [String: Any] = [
            "UserId": me.userId, "MaxStreamingBitrate": Hardware.current.maxBitrate, "MediaSourceId": it.MediaSources?.first?.Id ?? it.Id,
            "EnableDirectPlay": directPlay, "EnableDirectStream": true, "EnableTranscoding": true,
            "AllowVideoStreamCopy": true, "AllowAudioStreamCopy": true, "AutoOpenLiveStream": true,
            "DeviceProfile": DeviceProfile.current(burnImageSubtitles: burnImageSubs),
        ]
        if let a = audioIndex { body["AudioStreamIndex"] = a }
        body["SubtitleStreamIndex"] = subIndex ?? -1
        let info: PlaybackInfoResponse = try await api.send("\(jf)/Items/\(it.Id)/PlaybackInfo?userId=\(me.userId)", body: body)
        guard let ms = info.MediaSources.first else { throw APIError(status: 0, message: info.ErrorCode ?? "No media source") }
        return (info, ms)
    }

    private func load(_ it: Item, startTicks: Int64, keepChoices: Bool = false) async throws {
        if !keepChoices {
            audioIndex = preferredAudio(it)
            subIndex = await preferredSubtitle(it)
        }
        // an image subtitle (PGS/DVD) can only be shown burned into the picture
        let chosen = it.MediaStreams?.first { $0.kind == "Subtitle" && $0.Index == subIndex }
        let burn = chosen?.isImageSubtitle ?? false
        stage = "playbackinfo"
        var (info, ms) = try await playbackInfo(it, burnImageSubs: burn, directPlay: true)
        // the Apple TV only shows subtitles inside an HLS stream (or mov_text inside an MP4) – if the file would be
        // played directly but the chosen subtitle is separate, ask for the stream instead
        if ms.TranscodingUrl == nil, subIndex != nil,
           let d = ms.MediaStreams?.first(where: { $0.kind == "Subtitle" && $0.Index == subIndex }), d.DeliveryMethod != "Embed" {
            (info, ms) = try await playbackInfo(it, burnImageSubs: burn, directPlay: false)
        }
        playSessionId = info.PlaySessionId ?? ""
        mediaSourceId = ms.Id
        tracksVersion += 1

        let url: URL
        if var tu = ms.TranscodingUrl {
            // a text subtitle delivered separately (ASS/SSA): Rularr adds it to the stream as WebVTT
            if let d = ms.MediaStreams?.first(where: { $0.kind == "Subtitle" && $0.Index == subIndex }),
               d.DeliveryMethod == "External", !d.isImageSubtitle {
                tu += "&RularrExternalSub=\(d.Index)"
            }
            playMethod = tu.contains("TranscodeReasons=ContainerNotSupported&") || tu.hasSuffix("TranscodeReasons=ContainerNotSupported") ? "DirectStream" : "Transcode"
            url = api.url(jf + tu)
        } else {
            playMethod = "DirectPlay"
            let token = me.streamToken ?? ""
            url = api.url("\(jf)/Videos/\(it.Id)/stream?static=true&MediaSourceId=\(ms.Id)&PlaySessionId=\(playSessionId)&ApiKey=\(token)")
        }
        // the session cookie goes along with every request of the stream (playlists, segments, subtitles)
        let cookies = HTTPCookieStorage.shared.cookies(for: api.baseURL) ?? []
        let asset = AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: cookies])
        let playerItem = AVPlayerItem(asset: asset)
        playerItem.externalMetadata = metadata(it)
        if Self.probing {
            legible.reset()
            let out = AVPlayerItemLegibleOutput()
            out.setDelegate(legible, queue: .main)
            playerItem.add(out)
        }
        stage = "item"
        player.replaceCurrentItem(with: playerItem)
        stage = "subtitle"
        if let si = subIndex { await selectSubtitle(asset, playerItem, stream: it.MediaStreams?.first { $0.Index == si }) }
        else if let group = try? await asset.loadMediaSelectionGroup(for: .legible) { playerItem.select(nil, in: group) }   // "Off" means off
        stage = "seek"
        if startTicks > 0 { await player.seek(to: CMTime(value: startTicks / 10_000, timescale: 1000)) }
        stage = "play"
        player.play()
        observe(playerItem)
        await report("", ticks: startTicks)
        loadExtras(it)
    }

    /// segments and the next episode for the buttons over the picture
    private func loadExtras(_ it: Item) {
        segments = nil; nextEp = nil; skip = nil; nextUp = nil; countdown = nil; autoSkipped = []
        countdownTask?.cancel()
        Task { @MainActor [weak self] in
            guard let self else { return }
            let q = it.peer.map { "?peer=\($0.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")" } ?? ""
            let sg: Segments? = try? await self.api.get("/api/segments/\(it.Id)\(q)")
            guard self.item?.Id == it.Id else { return }
            self.segments = sg
            if it.isEpisode, let sid = it.SeriesId,
               let eps = try? await self.api.list("/Shows/\(sid)/Episodes?userId=\(self.me.userId)", peer: it.peer),
               let i = eps.firstIndex(where: { $0.Id == it.Id }), i + 1 < eps.count, self.item?.Id == it.Id {
                self.nextEp = eps[i + 1]
            }
        }
    }

    private func updateOverlays() {
        let t = player.currentTime().seconds
        guard t.isFinite, countdown == nil else { return }
        func inside(_ s: Segment?) -> Bool { guard let s else { return false }; return t >= s.start && t < s.end - 1 }
        let k: SkipKind? = inside(segments?.intro) ? .intro : inside(segments?.recap) ? .recap : nil
        if let k, segments?.autoSkip == true, !autoSkipped.contains("\(k)") {
            autoSkipped.insert("\(k)")
            skip = k
            skipSegment()
            return
        }
        if k != skip { skip = k }
        var showNext = false
        if nextEp != nil, k == nil {
            let dur = Double(item?.RunTimeTicks ?? 0) / 10_000_000
            let left = dur - t
            showNext = dur > 0 && left > 0 && ((segments?.credits.map { t >= $0.start } ?? false) || left < 45)
        }
        let want = showNext ? nextEp : nil
        if want?.Id != nextUp?.Id { nextUp = want }
    }

    func skipSegment() {
        let s = skip == .intro ? segments?.intro : skip == .recap ? segments?.recap : nil
        guard let s else { return }
        skip = nil
        player.seek(to: CMTime(seconds: s.end, preferredTimescale: 1000), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func playNext() async {
        guard let n = nextEp else { return }
        countdownTask?.cancel(); countdown = nil; nextUp = nil
        await report("/Stopped")
        await stopEncoding()
        item = n
        do { try await load(n, startTicks: 0) } catch { self.error = error.localizedDescription }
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
        if overlayObserver == nil {
            overlayObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.5, preferredTimescale: 10), queue: .main) { [weak self] _ in
                Task { @MainActor in self?.updateOverlays() }
            }
        }
        if let e = endObserver { NotificationCenter.default.removeObserver(e) }
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: playerItem, queue: .main) { [weak self] _ in
            Task { @MainActor in await self?.ended() }
        }
    }

    private func updateProbe() {
        let hevc = Hardware.current.hevc ? "yes" : "no"
        guard let it = player.currentItem else {
            probe = "\(error != nil ? "failed" : "loading")|stage=\(stage)|hevc=\(hevc)|err=\((error ?? "").replacingOccurrences(of: "|", with: "/"))"
            return
        }
        let status = it.status == .readyToPlay ? "ready" : it.status == .failed ? "failed" : "loading"
        let size = it.presentationSize
        let audio = it.tracks.contains { $0.assetTrack?.mediaType == .audio && $0.isEnabled }
        let control = player.timeControlStatus == .playing ? "playing" : player.timeControlStatus == .paused ? "paused" : "waiting"
        let waiting = player.reasonForWaitingToPlay?.rawValue.replacingOccurrences(of: "AVPlayerWaiting", with: "") ?? ""
        let buffered = it.loadedTimeRanges.map { $0.timeRangeValue }.map { CMTimeGetSeconds(CMTimeRangeGetEnd($0)) }.max() ?? 0
        let logErr = it.errorLog()?.events.last.map { "\($0.errorStatusCode) \($0.errorComment ?? "")" } ?? ""
        let err = (it.error.map { "\(($0 as NSError).code) \($0.localizedDescription)" } ?? error ?? logErr).replacingOccurrences(of: "|", with: "/")
        let sel = legibleGroup.flatMap { it.currentMediaSelection.selectedMediaOption(in: $0)?.displayName } ?? "none"
        let subs = "sel=\(sel.replacingOccurrences(of: "|", with: "/"))|opts=\(legibleGroup?.options.count ?? -1)"
        probe = "\(status)|\(subs)|t=\(String(format: "%.1f", player.currentTime().seconds))|video=\(Int(size.width))x\(Int(size.height))" +
                "|audio=\(audio ? "yes" : "no")|cues=\(legible.count)|hevc=\(hevc)|hdr=\(Hardware.current.hdr ? "yes" : "no")|stage=\(stage)|ctl=\(control)\(waiting.isEmpty ? "" : ":" + waiting)" +
                "|buf=\(String(format: "%.1f", buffered))|text=\(legible.last)|cuelog=\(legible.log.joined(separator: ";").replacingOccurrences(of: "\n", with: " "))|err=\(err)"
    }

    private var ticks: Int64 { Int64(max(0, player.currentTime().seconds) * 10_000_000) }

    /// UI tests (-rularr.noReporting YES): play without telling Jellyfin – nothing lands in Continue watching
    private static let reporting = !UserDefaults.standard.bool(forKey: "rularr.noReporting")

    private func report(_ kind: String, ticks t: Int64? = nil) async {
        guard Self.reporting, let it = item else { return }
        await api.fire("\(jf)/Sessions/Playing\(kind)", body: [
            "ItemId": it.Id, "MediaSourceId": mediaSourceId, "PlaySessionId": playSessionId,
            "PositionTicks": t ?? ticks, "IsPaused": player.rate == 0, "CanSeek": true,
            "PlayMethod": playMethod, "AudioStreamIndex": audioIndex ?? -1, "SubtitleStreamIndex": subIndex ?? -1,
        ])
    }

    /// End of an episode → the next one in the series after a short countdown (its button plays it at once)
    private func ended() async {
        guard item != nil else { return }
        guard let n = nextEp else { await report("/Stopped"); await stopEncoding(); return }
        nextUp = n; skip = nil
        countdownTask?.cancel()
        countdownTask = Task { @MainActor [weak self] in
            for s in stride(from: 8, through: 1, by: -1) {
                self?.countdown = s
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                if Task.isCancelled { return }
            }
            await self?.playNext()
        }
    }

    func stop() async {
        countdownTask?.cancel()
        if let t = overlayObserver { player.removeTimeObserver(t); overlayObserver = nil }
        if let t = timeObserver { player.removeTimeObserver(t); timeObserver = nil }
        probeTask?.cancel()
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
        legibleGroup = group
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
        let text = subs.first { !$0.isImageSubtitle && $0.IsForced != true }
        if c.SubtitleMode == "Always" { return text?.Index }
        return nil
    }
}

/// Full-screen player
struct PlayerScreen: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @StateObject private var holder = Holder()
    let item: Item
    var fromBeginning = false

    final class Holder: ObservableObject { @Published var playback: Playback? }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let p = holder.playback { PlayerHost(playback: p, close: { dismiss() }) }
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

/// Observes the playback (errors, track changes) for the player view
private struct PlayerHost: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @ObservedObject var playback: Playback
    let close: () -> Void

    var body: some View {
        PlayerController(playback: playback, version: playback.tracksVersion, skip: playback.skip,
                         nextLabel: playback.nextUp.map { _ in playback.countdown.map { L("Next episode in %d s", $0) } ?? L("Next episode") },
                         close: close).ignoresSafeArea()
        if Playback.probing {
            Text(playback.probe).font(.caption2).padding(UI.s(8)).background(.black.opacity(0.7))
                .accessibilityIdentifier("playback-probe")
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        if let e = playback.error {
            VStack(spacing: UI.s(20)) { Text(L("Couldn't play")).font(.title2.bold()); Text(e).foregroundStyle(.secondary); Button(L("Close"), action: close) }
        }
        #if !os(tvOS)
        TouchPlayerChrome(playback: playback, close: close)
        #endif
    }
}

#if !os(tvOS)
/// iPhone/iPad: the player has no transport-bar menus, so the same audio/subtitle choices (every track in the file,
/// picking one restarts the stream where you are) sit in a button over the picture – plus a way out.
private struct TouchPlayerChrome: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @ObservedObject var playback: Playback
    let close: () -> Void

    var body: some View {
        VStack {
            HStack {
                Spacer()
                if playback.audioStreams.count > 1 || !playback.subtitleStreams.isEmpty {
                    Menu {
                        if playback.audioStreams.count > 1 {
                            Section(L("Audio")) {
                                ForEach(playback.audioStreams, id: \.Index) { a in
                                    Button { if a.Index != playback.currentAudio { Task { await playback.switchTracks(audio: a.Index, subtitle: playback.currentSubtitle) } } } label: {
                                        if a.Index == playback.currentAudio { Label(a.DisplayTitle ?? a.Language ?? "\(a.Index)", systemImage: "checkmark") }
                                        else { Text(a.DisplayTitle ?? a.Language ?? "\(a.Index)") }
                                    }
                                }
                            }
                        }
                        if !playback.subtitleStreams.isEmpty {
                            Section(L("Subtitles")) {
                                Button { if playback.currentSubtitle != nil { Task { await playback.switchTracks(audio: playback.currentAudio, subtitle: nil) } } } label: {
                                    if playback.currentSubtitle == nil { Label(L("Off"), systemImage: "checkmark") } else { Text(L("Off")) }
                                }
                                ForEach(playback.subtitleStreams, id: \.Index) { s in
                                    let name = s.DisplayTitle ?? s.Language ?? "\(s.Index)"
                                    let title = s.isImageSubtitle ? L("%@ (burned in)", name) : name
                                    Button { if s.Index != playback.currentSubtitle { Task { await playback.switchTracks(audio: playback.currentAudio, subtitle: s.Index) } } } label: {
                                        if s.Index == playback.currentSubtitle { Label(title, systemImage: "checkmark") } else { Text(title) }
                                    }
                                }
                            }
                        }
                    } label: {
                        Image(systemName: "captions.bubble").font(.system(size: 17, weight: .semibold))
                            .frame(width: 44, height: 44)
                            .background(.ultraThinMaterial, in: Circle())
                    }
                    .accessibilityLabel(L("Audio and subtitles"))
                    .accessibilityIdentifier("player-tracks")
                }
            }
            .buttonStyle(.plain)
            .foregroundStyle(.white)
            // in the player's top row, left of its volume button
            .padding(.trailing, 64).padding(.top, 2)
            .opacity(playback.chromeVisible ? 1 : 0)
            .allowsHitTesting(playback.chromeVisible)
            Spacer()
            // Skip intro / Next episode: always visible while they apply, above the player's own controls
            HStack {
                Spacer()
                if playback.skip != nil {
                    Button(playback.skip == .intro ? L("Skip intro") : L("Skip recap")) { playback.skipSegment() }
                        .accessibilityIdentifier("player-skip")
                } else if playback.nextUp != nil {
                    Button(playback.countdown.map { L("Next episode in %d s", $0) } ?? L("Next episode")) { Task { await playback.playNext() } }
                        .accessibilityIdentifier("player-next")
                }
            }
            .buttonStyle(.borderedProminent)
            .tint(.white.opacity(0.9))
            .foregroundStyle(.black)
            .padding(.trailing, 20).padding(.bottom, 96)
        }
        .animation(.easeInOut(duration: 0.25), value: playback.chromeVisible)
    }
}
#endif

struct PlayerController: UIViewControllerRepresentable {
    let playback: Playback
    let version: Int
    var skip: Playback.SkipKind? = nil
    var nextLabel: String? = nil
    var close: () -> Void = {}

    #if os(iOS)
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    /// iPhone/iPad: the player's own ✕ closes the player; a tap anywhere shows/hides our track button together with
    /// the player's controls (which fade after a few seconds)
    final class Coordinator: NSObject, AVPlayerViewControllerDelegate, UIGestureRecognizerDelegate {
        var parent: PlayerController
        private var hide: DispatchWorkItem?
        init(_ p: PlayerController) { parent = p }

        func playerViewController(_ vc: AVPlayerViewController,
                                  willEndFullScreenPresentationWithAnimationCoordinator c: UIViewControllerTransitionCoordinator) {
            c.animate(alongsideTransition: nil) { [parent] ctx in if !ctx.isCancelled { parent.close() } }
        }
        @objc func tapped() {
            let p = parent.playback
            p.chromeVisible.toggle()
            schedule()
        }
        func schedule() {
            hide?.cancel()
            guard parent.playback.chromeVisible else { return }
            let w = DispatchWorkItem { [parent] in parent.playback.chromeVisible = false }
            hide = w
            DispatchQueue.main.asyncAfter(deadline: .now() + 4, execute: w)
        }
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }
    #endif

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let vc = AVPlayerViewController()
        vc.player = playback.player
        #if os(tvOS)
        // "Match content": the TV switches to the film's frame rate and dynamic range (if the user turned it on)
        vc.appliesPreferredDisplayCriteriaAutomatically = true
        vc.transportBarCustomMenuItems = menus()
        vc.contextualActions = actions()
        #else
        vc.allowsPictureInPicturePlayback = true
        vc.canStartPictureInPictureAutomaticallyFromInline = true
        vc.delegate = context.coordinator
        let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped))
        tap.cancelsTouchesInView = false
        tap.delegate = context.coordinator
        vc.view.addGestureRecognizer(tap)
        context.coordinator.schedule()
        #endif
        return vc
    }

    func updateUIViewController(_ vc: AVPlayerViewController, context: Context) {
        #if os(iOS)
        context.coordinator.parent = self
        #endif
        #if os(tvOS)
        vc.transportBarCustomMenuItems = menus()
        vc.contextualActions = actions()
        #endif
    }

    #if os(tvOS)
    /// The Apple TV's own button over the picture (like "Skip intro" in Apple's apps) – one press of the remote
    private func actions() -> [UIAction] {
        let p = playback
        if let k = skip {
            return [UIAction(title: k == .intro ? L("Skip intro") : L("Skip recap"), image: UIImage(systemName: "forward.end")) { _ in p.skipSegment() }]
        }
        if let n = nextLabel {
            return [UIAction(title: n, image: UIImage(systemName: "forward.end.alt")) { _ in Task { await p.playNext() } }]
        }
        return []
    }
    #endif

    /// Every audio track and subtitle in the file – also the ones that aren't in the current stream (Jellyfin sends one
    /// audio track at a time) and image subtitles (burned in). Picking one restarts the stream where you are.
    private func menus() -> [UIMenuElement] {
        let p = playback
        var out: [UIMenuElement] = []
        let audio = p.audioStreams
        if audio.count > 1 {
            out.append(UIMenu(title: L("Audio"), image: UIImage(systemName: "speaker.wave.2"), children: audio.map { a in
                UIAction(title: a.DisplayTitle ?? a.Language ?? "\(a.Index)", state: a.Index == p.currentAudio ? .on : .off) { _ in
                    guard a.Index != p.currentAudio else { return }
                    Task { await p.switchTracks(audio: a.Index, subtitle: p.currentSubtitle) }
                }
            }))
        }
        let subs = p.subtitleStreams
        if !subs.isEmpty {
            let off = UIAction(title: L("Off"), state: p.currentSubtitle == nil ? .on : .off) { _ in
                guard p.currentSubtitle != nil else { return }
                Task { await p.switchTracks(audio: p.currentAudio, subtitle: nil) }
            }
            out.append(UIMenu(title: L("Subtitles"), image: UIImage(systemName: "captions.bubble"), children: [off] + subs.map { s in
                let name = s.DisplayTitle ?? s.Language ?? "\(s.Index)"
                return UIAction(title: s.isImageSubtitle ? L("%@ (burned in)", name) : name, state: s.Index == p.currentSubtitle ? .on : .off) { _ in
                    guard s.Index != p.currentSubtitle else { return }
                    Task { await p.switchTracks(audio: p.currentAudio, subtitle: s.Index) }
                }
            }))
        }
        return out
    }
}

/// What this Apple TV can decode in hardware – decides what Rularr may send untouched
struct Hardware {
    let hevc: Bool
    /// The box *and* the connected TV can show HDR. If not, AVPlayer refuses an HDR-only stream ("Cannot open"),
    /// so we ask Jellyfin for SDR (it tone-maps). Apple TV 4K on an SDR TV, and the simulator, are like that.
    var hdr: Bool { AVPlayer.eligibleForHDRPlayback }
    let maxWidth: Int
    let maxBitrate: Int

    static let current: Hardware = {
        let hevc = VTIsHardwareDecodeSupported(kCMVideoCodecType_HEVC)
        // Apple TV HD (A8) has no HEVC decoder and tops out at 1080p; every Apple TV 4K does HEVC and 4K60
        return Hardware(hevc: hevc, maxWidth: hevc ? 4096 : 1920, maxBitrate: hevc ? 120_000_000 : 40_000_000)
    }()
}

/// The device profile sent to Jellyfin – RularrTV/Resources/DeviceProfile.json, shared with the codec check in CI
/// (apple-tv/ci/codec-check.js) so what is tested is exactly what the app asks for.
enum DeviceProfile {
    private static let all: [String: Any] = {
        guard let u = Bundle.main.url(forResource: "DeviceProfile", withExtension: "json"), let d = try? Data(contentsOf: u),
              let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return [:] }
        return j
    }()

    static func current(burnImageSubtitles: Bool) -> [String: Any] {
        // UI tests can pin the variant (-rularr.profile 4k): e.g. remux only, so a real server isn't asked to transcode
        let pinned = UserDefaults.standard.string(forKey: "rularr.profile")
        var p = (all[pinned ?? (Hardware.current.hevc ? "4k" : "hd")] as? [String: Any]) ?? [:]
        if !Hardware.current.hdr, var codecs = p["CodecProfiles"] as? [[String: Any]] {
            // no HDR on this screen: only SDR video may pass untouched
            for i in codecs.indices {
                guard var conds = codecs[i]["Conditions"] as? [[String: Any]] else { continue }
                for j in conds.indices where conds[j]["Property"] as? String == "VideoRangeType" { conds[j]["Value"] = "SDR" }
                codecs[i]["Conditions"] = conds
            }
            p["CodecProfiles"] = codecs
        }
        if burnImageSubtitles, let subs = p["SubtitleProfiles"] as? [[String: Any]] {
            // the user picked a PGS/DVD subtitle: burn it into the picture (the Apple TV can't draw image subtitles)
            p["SubtitleProfiles"] = subs.map { s -> [String: Any] in
                var s = s
                if MediaStream.imageCodecs.contains((s["Format"] as? String ?? "").lowercased()) { s["Method"] = "Encode" }
                return s
            }
        }
        return p
    }
}

/// Counts the subtitle cues AVPlayer actually rendered (UI tests – see Playback.probing)
final class LegibleCounter: NSObject, AVPlayerItemLegibleOutputPushDelegate {
    private(set) var count = 0
    private(set) var last = ""
    /// "itemTime@text" for the last few cues – to measure subtitle sync against the subtitle file
    private(set) var log: [String] = []
    func reset() { count = 0; last = ""; log = [] }
    func legibleOutput(_ output: AVPlayerItemLegibleOutput, didOutputAttributedStrings strings: [NSAttributedString],
                       nativeSampleBuffers nativeSamples: [Any], forItemTime itemTime: CMTime) {
        let s = strings.map(\.string).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        if !s.isEmpty {
            count += 1; last = s.replacingOccurrences(of: "|", with: "/")
            if last != log.last?.split(separator: "@", maxSplits: 1).last.map(String.init) {
                log.append(String(format: "%.2f@", itemTime.seconds) + last.prefix(40).replacingOccurrences(of: ";", with: ","))
                if log.count > 6 { log.removeFirst() }
            }
        }
    }
}
