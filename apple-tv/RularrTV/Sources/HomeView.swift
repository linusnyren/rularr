import SwiftUI

struct HomeView: View {
    @EnvironmentObject var model: AppModel
    @State private var resume: [Item] = []
    @State private var latest: [Item] = []
    @State private var friends: [(Peer, [Item])] = []
    @State private var trending: [SeerrResult] = []
    @State private var playing: Item?
    @State private var path = NavigationPath()

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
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
                }
                .padding(.bottom, 80)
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
    }
}

/// Big banner: backdrop, logo (or title), facts, overview, Play/More info
struct Hero: View {
    @EnvironmentObject var model: AppModel
    let item: Item
    let play: (Item) -> Void

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            RemoteImage(url: model.api?.backdrop(item)).frame(height: 820).clipped()
            LinearGradient(colors: [Theme.background, Theme.background.opacity(0.35), .clear], startPoint: .bottom, endPoint: .center)
            LinearGradient(colors: [Theme.background.opacity(0.75), .clear], startPoint: .leading, endPoint: .center)
            VStack(alignment: .leading, spacing: 18) {
                Text(item.resumeTicks > 0 ? L("CONTINUE WATCHING") : L("NEW IN THE LIBRARY"))
                    .font(.caption.bold()).tracking(3).foregroundStyle(Theme.accent)
                if let logo = model.api?.logo(item) {
                    AsyncImage(url: logo) { phase in
                        if case .success(let img) = phase { img.resizable().aspectRatio(contentMode: .fit) }
                        else { Text(item.displayTitle).font(.system(size: 64, weight: .bold)) }
                    }
                    .frame(maxWidth: 700, maxHeight: 200, alignment: .leading)
                } else {
                    Text(item.displayTitle).font(.system(size: 64, weight: .bold))
                }
                Text(facts).foregroundStyle(.secondary)
                if let o = item.Overview { Text(o).lineLimit(3).frame(width: 900, alignment: .leading) }
                HStack(spacing: 24) {
                    Button { play(item) } label: { Label(item.resumeTicks > 0 ? L("Resume") : L("Play"), systemImage: "play.fill") }
                        .accessibilityIdentifier("hero-play")
                    NavigationLink(value: Route.item(item)) { Label(L("More info"), systemImage: "info.circle") }
                        .accessibilityIdentifier("hero-info")
                }
            }
            .padding(.horizontal, 90).padding(.bottom, 60)
        }
        .frame(height: 820)
    }

    private var facts: String {
        [item.ProductionYear.map(String.init), item.OfficialRating, runtime(item.RunTimeTicks),
         item.CommunityRating.map { String(format: "★ %.1f", $0) }].compactMap { $0 }.joined(separator: "  ·  ")
    }
}
