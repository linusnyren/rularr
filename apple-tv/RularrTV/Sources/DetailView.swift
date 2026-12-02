import SwiftUI

/// A movie or series: backdrop, ratings, play, seasons/episodes, cast, similar
struct DetailView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    let item: Item
    @State private var full: Item?
    @State private var ratings: Ratings?
    @State private var seasons: [Item] = []
    @State private var season: String?
    @State private var episodes: [Item] = []
    @State private var similar: [Item] = []
    @State private var playing: Item?
    @State private var fromStart = false

    private var it: Item { full ?? item }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: UI.s(30)) {
                header
                if it.isSeries { seasonsView }
                if it.isSeries, let tmdb = it.ProviderIds?["Tmdb"] { SeriesUpcoming(tmdbId: tmdb) }
                let cast = (it.People ?? []).filter { $0.kind == "Actor" }.prefix(30)
                if !cast.isEmpty {
                    Row(title: L("Cast")) {
                        ForEach(Array(cast), id: \.Id) { p in
                            NavigationLink(value: Route.person(p.Name, nil)) {
                                VStack(spacing: UI.s(10)) {
                                    RemoteImage(url: p.PrimaryImageTag.flatMap { model.api?.image(p.Id, width: 300, tag: $0, peer: it.peer) })
                                        .frame(width: UI.s(170), height: UI.s(170)).clipShape(Circle())
                                    Text(p.Name).font(.caption).lineLimit(1)
                                    Text(p.Role ?? "").font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                                }
                                .frame(width: UI.s(200))
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("person-\(p.Id)")
                        }
                    }
                }
                if !similar.isEmpty { Row(title: L("Similar")) { ForEach(similar) { PosterCard(item: $0) } } }
            }
            .padding(.bottom, UI.s(80))
        }
        .ignoresSafeArea()
        .fullScreenCover(item: $playing) { PlayerScreen(item: $0, fromBeginning: fromStart) }
        .task { await load() }
    }

    private var header: some View {
        ZStack(alignment: .bottomLeading) {
            Color.clear.frame(height: UI.s(900)).overlay { RemoteImage(url: model.api?.backdrop(it)) }.clipped()
            LinearGradient(colors: [Theme.background, Theme.background.opacity(0.4), .clear], startPoint: .bottom, endPoint: .center)
            LinearGradient(colors: [Theme.background.opacity(0.8), .clear], startPoint: .leading, endPoint: .center)
            VStack(alignment: .leading, spacing: UI.s(18)) {
                if let logo = model.api?.logo(it) {
                    AsyncImage(url: logo) { phase in
                        if case .success(let img) = phase { img.resizable().aspectRatio(contentMode: .fit) }
                        else { Text(it.Name).font(.system(size: UI.s(60), weight: .bold)) }
                    }
                    .frame(maxWidth: UI.s(650), maxHeight: UI.s(180), alignment: .leading)
                } else {
                    Text(it.Name).font(.system(size: UI.s(60), weight: .bold))
                }
                Text(facts).foregroundStyle(.secondary)
                RatingsView(ratings: ratings, tmdb: it.CommunityRating)
                if let o = it.Overview { Text(o).lineLimit(4).frame(maxWidth: UI.s(1000), alignment: .leading) }
                if let g = it.Genres, !g.isEmpty { Text(g.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary) }
                FitRow(spacing: UI.s(24)) {
                    Button { fromStart = false; playing = it } label: {
                        Label(it.resumeTicks > 0 && !it.isSeries ? L("Resume") : L("Play"), systemImage: "play.fill")
                    }
                    .accessibilityIdentifier("detail-play")
                    if it.resumeTicks > 0 && !it.isSeries { Button(L("From the beginning")) { fromStart = true; playing = it } }
                    Button { Task { await toggleWatched() } } label: {
                        Label(it.UserData?.Played == true ? L("Watched") : L("Mark as watched"), systemImage: it.UserData?.Played == true ? "checkmark.circle.fill" : "checkmark.circle")
                    }
                    Button { Task { await toggleFavorite() } } label: {
                        Image(systemName: it.UserData?.IsFavorite == true ? "heart.fill" : "heart")
                    }
                }
            }
            .padding(.horizontal, UI.s(90)).padding(.bottom, UI.s(50))
        }
        .frame(height: UI.s(900))
    }

    private var facts: String {
        var f = [it.ProductionYear.map(String.init), it.OfficialRating, runtime(it.RunTimeTicks)]
        if it.isSeries, let c = it.ChildCount { f.append(c == 1 ? L("1 season") : L("%d seasons", c)) }
        if let s = it.Studios?.first?.Name { f.append(s) }
        return f.compactMap { $0 }.joined(separator: "  ·  ")
    }

    private var seasonsView: some View {
        VStack(alignment: .leading, spacing: UI.s(10)) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: UI.s(20)) {
                    ForEach(seasons) { s in
                        Chip(title: s.Name, selected: season == s.Id) { season = s.Id; Task { await loadEpisodes(s.Id) } }
                    }
                }
                .padding(.horizontal, UI.s(90)).padding(.vertical, UI.s(20))
            }
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: UI.s(40)) {
                    ForEach(episodes) { ep in
                        Button { fromStart = false; playing = ep } label: {
                            VStack(alignment: .leading, spacing: UI.s(8)) {
                                ZStack(alignment: .bottomLeading) {
                                    RemoteImage(url: ep.ImageTags?["Primary"].flatMap { model.api?.image(ep.Id, width: 600, tag: $0, peer: ep.peer) })
                                        .frame(width: UI.s(440), height: UI.s(248))
                                    if ep.progress > 0 { ProgressBar(value: ep.progress).padding(UI.s(10)) }
                                    if ep.UserData?.Played == true {
                                        Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).padding(UI.s(10))
                                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                                    }
                                }
                                .frame(width: UI.s(440), height: UI.s(248))
                                Text("\(ep.IndexNumber ?? 0). \(ep.Name)").font(.callout.bold()).lineLimit(1).frame(width: UI.s(440), alignment: .leading)
                                Text(ep.Overview ?? "").font(.caption2).foregroundStyle(.secondary).lineLimit(2).frame(width: UI.s(440), alignment: .leading)
                            }
                        }
                        .cardButton()
                        .accessibilityIdentifier("episode-\(ep.Id)")
                    }
                }
                .padding(.horizontal, UI.s(90)).padding(.vertical, UI.s(30))
            }
        }
    }

    private func load() async {
        guard let api = model.api, let me = model.me else { return }
        full = try? await api.item(item.Id, userId: me.userId, peer: item.peer)
        let type = it.isSeries ? "tv" : "movie"
        let imdb = it.ProviderIds?["Imdb"] ?? "", tmdb = it.ProviderIds?["Tmdb"] ?? ""
        if !imdb.isEmpty || !tmdb.isEmpty {
            ratings = try? await api.get("/api/ratings?" + api.qs(["imdb": imdb, "tmdb": tmdb, "type": type]))
        }
        if it.isSeries {
            seasons = (try? await api.list("/Shows/\(it.Id)/Seasons?userId=\(me.userId)", peer: it.peer)) ?? []
            let pick = seasons.first { ($0.UserData?.UnplayedItemCount ?? 0) > 0 && ($0.IndexNumber ?? 0) > 0 } ?? seasons.first { ($0.IndexNumber ?? 0) > 0 } ?? seasons.first
            if let p = pick { season = p.Id; await loadEpisodes(p.Id) }
        }
        similar = (try? await api.list("/Items/\(it.Id)/Similar?userId=\(me.userId)&Limit=16", peer: it.peer)) ?? []
    }

    private func loadEpisodes(_ seasonId: String) async {
        guard let api = model.api, let me = model.me else { return }
        episodes = (try? await api.list("/Shows/\(it.Id)/Episodes?userId=\(me.userId)&seasonId=\(seasonId)&Fields=Overview", peer: it.peer)) ?? []
    }

    private func toggleWatched() async {
        guard let api = model.api, let me = model.me else { return }
        let played = !(it.UserData?.Played ?? false)
        await api.fire("\(API.jf(it.peer))/UserPlayedItems/\(it.Id)?userId=\(me.userId)", method: played ? "POST" : "DELETE")
        full = try? await api.item(item.Id, userId: me.userId, peer: item.peer)
    }

    private func toggleFavorite() async {
        guard let api = model.api, let me = model.me else { return }
        let fav = !(it.UserData?.IsFavorite ?? false)
        await api.fire("\(API.jf(it.peer))/UserFavoriteItems/\(it.Id)?userId=\(me.userId)", method: fav ? "POST" : "DELETE")
        full = try? await api.item(item.Id, userId: me.userId, peer: item.peer)
    }
}

struct RatingsView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let ratings: Ratings?
    let tmdb: Double?

    var body: some View {
        HStack(spacing: UI.s(22)) {
            if let i = ratings?.imdb {
                HStack(spacing: UI.s(8)) {
                    Text("IMDb").font(.caption.weight(.heavy)).padding(.horizontal, UI.s(8)).padding(.vertical, UI.s(3)).background(Color.yellow, in: RoundedRectangle(cornerRadius: UI.s(5))).foregroundStyle(.black)
                    Text(String(format: "%.1f", i.rating)).bold()
                }
            }
            if let c = ratings?.rt?.critics { Label("\(c) %", systemImage: "seal.fill").foregroundStyle(c >= 60 ? .red : .green) }
            if let a = ratings?.rt?.audience { Label("\(a) %", systemImage: "popcorn.fill").foregroundStyle(.orange) }
            if ratings?.imdb == nil, let t = tmdb { Text(String(format: "★ %.1f", t)) }
        }
        .font(.callout)
    }
}
