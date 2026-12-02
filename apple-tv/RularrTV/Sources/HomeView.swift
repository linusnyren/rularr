import SwiftUI

struct HomeView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    @State private var resume: [Item] = []
    @State private var latest: [Item] = []
    @State private var friends: [(Peer, [Item])] = []
    @State private var trending: [SeerrResult] = []
    /// "Popular on …" – which services is decided by the Rularr server, not the app
    @State private var services: [(HomeServiceRow, [SeerrResult])] = []
    @State private var playing: Item?
    @State private var path = NavigationPath()

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: UI.s(10)) {
                    if let hero = resume.first ?? latest.first { Hero(item: hero, play: { playing = $0 }) }
                    if !resume.isEmpty {
                        Row(title: L("Continue watching")) { ForEach(resume) { WideCard(item: $0, play: { playing = $0 }) } }
                    }
                    UpcomingRow()
                    if model.seerr { RequestsRow() }
                    if !latest.isEmpty {
                        Row(title: L("New in the library")) { ForEach(latest) { PosterCard(item: $0) } }
                    }
                    ForEach(friends, id: \.0.id) { peer, items in
                        Row(title: L("From %@", peer.name)) { ForEach(items) { PosterCard(item: $0) } }
                    }
                    if !trending.isEmpty {
                        Row(title: L("Trending")) { ForEach(trending) { SeerrCard(item: $0) } }
                    }
                    ForEach(services, id: \.0.path) { row, items in
                        Row(title: row.title) {
                            ForEach(items) { SeerrCard(item: $0) }
                            NavigationLink(value: Route.browse(BrowseEntry(name: row.name, path: row.path, mediaType: row.mediaType))) {
                                VStack(spacing: UI.s(14)) {
                                    Image(systemName: "square.grid.3x3").font(.system(size: UI.s(44)))
                                    Text(L("See all")).font(.headline)
                                }
                                .frame(width: UI.s(220), height: UI.s(330))
                            }
                            .cardButton()
                        }
                    }
                }
                .padding(.bottom, UI.s(80))
            }
            .ignoresSafeArea()          // the banner runs edge to edge; rows pad themselves
            .rularrDestinations()
        }
        .fullScreenCover(item: $playing) { PlayerScreen(item: $0) }
        .task { await load() }
    }

    private func load() async {
        guard let api = model.api, let me = model.me else { return }
        let fields = "PrimaryImageAspectRatio,ProductionYear,Overview,Genres,CommunityRating,OfficialRating,RunTimeTicks"
        async let r = api.list("/UserItems/Resume?userId=\(me.userId)&Limit=16&MediaTypes=Video&Fields=\(fields)", peer: nil)
        async let n = api.list("/Shows/NextUp?userId=\(me.userId)&Limit=12&Fields=\(fields)", peer: nil)
        async let l = api.items(["userId": me.userId, "IncludeItemTypes": "Movie,Series", "Recursive": "true", "SortBy": "DateCreated",
                                  "SortOrder": "Descending", "Limit": "24", "Fields": fields], peer: nil)
        let res = (try? await r) ?? [], next = (try? await n) ?? []
        let seen = Set(res.map { $0.SeriesId ?? $0.Id })
        resume = res + next.filter { !seen.contains($0.SeriesId ?? $0.Id) }
        latest = (try? await l) ?? []
        await model.loadPeers()
        var f: [(Peer, [Item])] = []
        for p in model.peers {
            var items: [Item] = []
            for lib in p.libraries {
                items += (try? await api.items(["userId": me.userId, "ParentId": lib.Id, "Recursive": "true", "IncludeItemTypes": "Movie,Series",
                                                "SortBy": "DateCreated", "SortOrder": "Descending", "Limit": "20", "Fields": fields], peer: p.id)) ?? []
            }
            if !items.isEmpty { f.append((p, items)) }
        }
        friends = f
        if model.seerr, let page: SeerrPage = try? await api.get("/api/seerr/discover/trending") {
            trending = page.results.filter { $0.mediaType == "movie" || $0.mediaType == "tv" }
        }
        // the streaming-service rows: the server says which (an older server without them just gives none)
        if model.seerr, let home: HomeServices = try? await api.get("/api/seerr/home") {
            var out: [(HomeServiceRow, [SeerrResult])] = []
            for row in home.rows {
                guard let page: SeerrPage = try? await api.get("\(row.path)?page=1"), !page.results.isEmpty else { continue }
                out.append((row, page.results.map { var r = $0; if r.mediaType == nil { r.mediaType = row.mediaType }; return r }))
            }
            services = out
        }
    }
}

/// A "Popular on …" row as the Rularr server describes it
struct HomeServiceRow: Decodable {
    var title: String       // already in the user's language
    var name: String        // the service, for the "see all" page
    var mediaType: String
    var path: String        // Rularr API path, paged with ?page=
}
struct HomeServices: Decodable {
    var rows: [HomeServiceRow]
}

/// Big banner: backdrop, logo (or title), facts, overview, Play/More info
struct Hero: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    let item: Item
    let play: (Item) -> Void

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            Color.clear.frame(height: UI.s(820)).overlay { RemoteImage(url: model.api?.backdrop(item)) }.clipped()
            LinearGradient(colors: [Theme.background, Theme.background.opacity(0.35), .clear], startPoint: .bottom, endPoint: .center)
            LinearGradient(colors: [Theme.background.opacity(0.75), .clear], startPoint: .leading, endPoint: .center)
            VStack(alignment: .leading, spacing: UI.s(18)) {
                Text(item.resumeTicks > 0 ? L("CONTINUE WATCHING") : L("NEW IN THE LIBRARY"))
                    .font(.caption.bold()).tracking(3).foregroundStyle(Theme.accent)
                if let logo = model.api?.logo(item) {
                    AsyncImage(url: logo) { phase in
                        if case .success(let img) = phase { img.resizable().aspectRatio(contentMode: .fit) }
                        else { Text(item.displayTitle).font(.system(size: UI.s(64), weight: .bold)) }
                    }
                    .frame(maxWidth: UI.s(700), maxHeight: UI.s(200), alignment: .leading)
                } else {
                    Text(item.displayTitle).font(.system(size: UI.s(64), weight: .bold))
                }
                Text(facts).foregroundStyle(.secondary)
                if let o = item.Overview { Text(o).lineLimit(3).frame(maxWidth: UI.s(900), alignment: .leading) }
                FitRow(spacing: UI.s(24)) {
                    Button { play(item) } label: { Label(item.resumeTicks > 0 ? L("Resume") : L("Play"), systemImage: "play.fill") }
                        .accessibilityIdentifier("hero-play")
                    NavigationLink(value: Route.item(item)) { Label(L("More info"), systemImage: "info.circle") }
                        .accessibilityIdentifier("hero-info")
                }
            }
            .padding(.horizontal, UI.s(90)).padding(.bottom, UI.s(60))
        }
        .frame(height: UI.s(820))
        // up from a card far to the right in the first row lands here too (the buttons sit on the left)
        .tvFocusSection()
    }

    private var facts: String {
        [item.ProductionYear.map(String.init), item.OfficialRating, runtime(item.RunTimeTicks),
         item.CommunityRating.map { String(format: "★ %.1f", $0) }].compactMap { $0 }.joined(separator: "  ·  ")
    }
}
