import SwiftUI

// What's coming: new episodes of the series you have (Rularr's /api/upcoming, from Sonarr's calendar) on Home,
// and on a series' page the next episode and announced seasons (TMDb through Seerr).

struct UpcomingEpisode: Decodable, Identifiable, Hashable {
    var seriesTitle: String?
    var tvdbId: Int?
    var tmdbId: Int?
    var season: Int
    var episode: Int
    var title: String?
    var airDateUtc: String?
    var hasFile: Bool?
    var poster: String?
    var fanart: String?
    var id: String { "\(tvdbId ?? 0)-\(season)-\(episode)" }
    var airDate: Date? { airDateUtc.flatMap { ISO8601DateFormatter.flexible.date(from: $0) ?? ISO8601DateFormatter().date(from: $0) } }
}

enum AirDate {
    /// "Today 21:00", "Tomorrow", "Fri 12 Dec" – in the TV's language
    static func text(_ d: Date?) -> String {
        guard let d else { return "" }
        let cal = Calendar.current
        let time = d.formatted(date: .omitted, time: .shortened)
        if cal.isDateInToday(d) { return L("Today %@", time) }
        if cal.isDateInTomorrow(d) { return L("Tomorrow %@", time) }
        if let days = cal.dateComponents([.day], from: cal.startOfDay(for: .now), to: cal.startOfDay(for: d)).day, days < 7, days > 0 {
            return d.formatted(.dateTime.weekday(.wide)) + " " + time
        }
        return d.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated))
    }
}

/// "Upcoming episodes" on Home – hidden when there are none (or no Sonarr)
struct UpcomingRow: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    @State private var episodes: [UpcomingEpisode] = []

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if episodes.isEmpty {
                Color.clear.frame(height: UI.s(1))
            } else {
                Row(title: L("Upcoming episodes")) { ForEach(episodes) { UpcomingCard(ep: $0) } }
            }
        }
        .task {
            struct R: Decodable { var episodes: [UpcomingEpisode] }
            guard let api = model.api, let r: R = try? await api.get("/api/upcoming") else { return }
            // one card per series: its next episode (a whole season dropping at once would fill the row)
            var seen = Set<Int>()
            episodes = r.episodes.filter { e in
                guard let t = e.tvdbId else { return true }
                return seen.insert(t).inserted
            }
        }
    }
}

struct UpcomingCard: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let ep: UpcomingEpisode

    var body: some View {
        let card = ZStack(alignment: .bottomLeading) {
            RemoteImage(url: (ep.fanart ?? ep.poster).flatMap(URL.init(string:))).frame(width: UI.s(440), height: UI.s(248))
            LinearGradient(colors: [.clear, .black.opacity(0.85)], startPoint: .center, endPoint: .bottom)
            VStack(alignment: .leading, spacing: UI.s(4)) {
                Text(ep.seriesTitle ?? "").font(.headline).lineLimit(1)
                Text("S\(ep.season):E\(ep.episode)\(ep.title.map { " · \($0)" } ?? "")").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                Label(AirDate.text(ep.airDate), systemImage: "calendar").font(.caption.bold()).foregroundStyle(Theme.accent)
            }
            .padding(UI.s(14))
        }
        .frame(width: UI.s(440), height: UI.s(248))
        Group {
            if let tmdb = ep.tmdbId {
                // the series' page: plays it if it's in the library, shows what's coming
                NavigationLink(value: Route.seerr("tv", tmdb)) { card }.cardButton()
            } else {
                Button {} label: { card }.cardButton()
            }
        }
        .accessibilityLabel("\(ep.seriesTitle ?? ""), S\(ep.season)E\(ep.episode), \(AirDate.text(ep.airDate))")
        .accessibilityIdentifier("upcoming-\(ep.id)")
    }
}

/// On a series' page: the next episode and seasons that are announced but not out yet
struct SeriesUpcoming: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    let tmdbId: String
    var inset: CGFloat = 90
    @State private var lines: [(String, String)] = []    // (what, when)

    var body: some View {
        VStack(alignment: .leading, spacing: UI.s(14)) {
            if !lines.isEmpty {
                Text(L("Coming up")).font(.title3.bold())
                ForEach(lines, id: \.0) { what, when in
                    HStack(spacing: UI.s(14)) {
                        Image(systemName: "calendar").foregroundStyle(Theme.accent)
                        Text(what)
                        Text(when).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .padding(.horizontal, inset)
        .task { await load() }
    }

    private func load() async {
        guard let api = model.api, model.seerr, let res = try? await api.data("/api/seerr/tv/\(tmdbId)"),
              let j = try? JSONSerialization.jsonObject(with: res.0) as? [String: Any] else { return }
        let day = DateFormatter(); day.dateFormat = "yyyy-MM-dd"
        var out: [(String, String)] = []
        if let n = j["nextEpisodeToAir"] as? [String: Any], let s = n["seasonNumber"] as? Int, let e = n["episodeNumber"] as? Int {
            let name = (n["name"] as? String).map { " · \($0)" } ?? ""
            out.append((L("Next episode") + ": S\(s):E\(e)\(name)", AirDate.text((n["airDate"] as? String).flatMap(day.date(from:)))))
        }
        let today = Calendar.current.startOfDay(for: .now)
        for s in (j["seasons"] as? [[String: Any]]) ?? [] {
            guard let n = s["seasonNumber"] as? Int, n > 0, let d = (s["airDate"] as? String).flatMap(day.date(from:)), d > today else { continue }
            out.append((s["name"] as? String ?? L("Season %d", n), L("premieres %@", d.formatted(date: .long, time: .omitted))))
        }
        lines = out
    }
}
