import SwiftUI

/// UI tests against a real library only (launch argument -rularr.liveCases YES): picks a handful of titles that
/// together cover as many formats as possible – video codec and HDR type, audio codec, subtitle format – and shows
/// them as JSON for the test, which then plays each one (ScreensTests.testLive). Invisible otherwise.
struct LiveCasesProbe: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    @State private var json = "loading"

    static var enabled: Bool { UserDefaults.standard.bool(forKey: "rularr.liveCases") }

    var body: some View {
        Text(json).font(.system(size: UI.s(9))).lineLimit(1)
            .accessibilityIdentifier("live-cases")
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
            .task(id: "\(model.checking)|\(model.me?.userId ?? "")") { await pick() }
    }

    private func pick() async {
        guard let api = model.api, let me = model.me else {
            json = model.checking ? "loading" : model.unreachable.map { "error: unreachable \($0)" }
                ?? "error: not signed in – \(model.restoreResult) – last save: \(SessionStore.lastSave)"
            return
        }
        json = "loading library"
        let items = (try? await api.items(["userId": me.userId, "Recursive": "true", "IncludeItemTypes": "Movie,Episode",
                                          "Fields": "MediaStreams,OriginalTitle", "Limit": "4000"], peer: nil)) ?? []
        func features(_ it: Item) -> Set<String> {
            var f = Set<String>()
            for s in it.MediaStreams ?? [] {
                let c = (s.Codec ?? "?").lowercased()
                switch s.kind {
                case "Video": f.insert("v:\(c)/\(s.VideoRangeType ?? "SDR")")
                case "Audio": f.insert("a:\(c)\((s.Channels ?? 2) > 6 ? "-7.1" : "")")
                case "Subtitle": f.insert("s:\(c)")
                default: break
                }
            }
            return f
        }
        // greedy: each pick adds the most formats not covered yet
        var covered = Set<String>(), picked: [(Item, Set<String>)] = []
        // without an HDR screen (the simulator) HDR titles would be tone-mapped by the server – a heavy 4K transcode
        let sdrOnly = !Hardware.current.hdr
        var pool = items.filter { it in
            guard (it.RunTimeTicks ?? 0) > 5 * 60 * 10_000_000 else { return false }
            let range = (it.MediaStreams ?? []).first { $0.kind == "Video" }?.VideoRangeType ?? "SDR"
            return !sdrOnly || range == "SDR"
        }.map { ($0, features($0)) }
        // -rularr.liveTitle <words>: just that title, with a subtitle in the user's language if it has one, 1 h in
        if let want = UserDefaults.standard.string(forKey: "rularr.liveTitle")?.lowercased(), !want.isEmpty,
           let it = items.first(where: { ($0.Name + " " + ($0.OriginalTitle ?? "")).lowercased().contains(want) }) {
            let subs = (it.MediaStreams ?? []).filter { $0.kind == "Subtitle" }
            let lang = UserDefaults.standard.string(forKey: "rularr.liveSubLang") ?? "swe"
            let s = subs.first { $0.Language == lang && !$0.isImageSubtitle } ?? subs.first { !$0.isImageSubtitle }
            let data = (try? JSONSerialization.data(withJSONObject: [["id": it.Id, "label": it.Name, "video": "", "audio": "",
                "sub": s?.Index ?? -1, "subCodec": s?.Codec ?? "", "start": 3600]])) ?? Data()
            json = String(data: data, encoding: .utf8) ?? "[]"
            return
        }
        while picked.count < 14, let best = pool.max(by: { $0.1.subtracting(covered).count < $1.1.subtracting(covered).count }),
              !best.1.subtracting(covered).isEmpty {
            picked.append(best); covered.formUnion(best.1)
            pool.removeAll { $0.0.Id == best.0.Id }
        }
        // a subtitle per title, so every subtitle format gets played once: image (burned in) > ASS > SRT > other text
        var subsDone = Set<String>()
        let order = ["pgssub", "dvdsub", "dvbsub", "ass", "ssa", "subrip", "mov_text", "webvtt"]
        var out: [[String: Any]] = []
        for (it, _) in picked {
            // burning an image subtitle into 4K means re-encoding the whole film on the server – only on ≤1080p titles
            let is4K = ((it.MediaStreams ?? []).first { $0.kind == "Video" }?.Width ?? 0) > 1920
            let subs = (it.MediaStreams ?? []).filter { $0.kind == "Subtitle" && !(is4K && $0.isImageSubtitle) }
            let choice = order.lazy.compactMap { c in subsDone.contains(c) ? nil : subs.first { ($0.Codec ?? "").lowercased() == c } }.first
                ?? subs.first { !$0.isImageSubtitle }
            if let c = choice?.Codec?.lowercased() { subsDone.insert(c) }
            let v = (it.MediaStreams ?? []).first { $0.kind == "Video" }
            let a = (it.MediaStreams ?? []).first { $0.kind == "Audio" && $0.IsDefault == true } ?? (it.MediaStreams ?? []).first { $0.kind == "Audio" }
            let run = Double(it.RunTimeTicks ?? 0) / 10_000_000
            out.append([
                "id": it.Id,
                "label": it.isEpisode ? "\(it.SeriesName ?? "") S\(it.ParentIndexNumber ?? 0)E\(it.IndexNumber ?? 0)" : it.Name,
                "video": "\(v?.Codec ?? "?") \(v?.VideoRangeType ?? "")", "audio": "\(a?.Codec ?? "?") \(a?.Channels ?? 0)ch",
                "sub": choice?.Index ?? -1, "subCodec": choice?.Codec ?? "",
                "start": Int(min(600, run * 0.3)),
            ])
        }
        let data = (try? JSONSerialization.data(withJSONObject: out)) ?? Data("[]".utf8)
        json = String(data: data, encoding: .utf8) ?? "[]"
    }
}
