import SwiftUI

/// Movies and series – own libraries and friends' shared ones
struct LibraryView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    struct Lib: Hashable, Identifiable { var id: String; var name: String; var parentId: String; var type: String; var peer: String? }
    @State private var libs: [Lib] = []
    @State private var current: Lib?
    @State private var items: [Item] = []
    @State private var sort = "DateCreated"
    @State private var loading = false
    @State private var total = 0
    private let page = 120

    private let sorts: [(String, String)] = [("DateCreated", "Recently added"), ("SortName", "A–Z"), ("CommunityRating", "Highest rated"), ("PremiereDate", "Newest first")]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: UI.s(30)) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: UI.s(20)) {
                            ForEach(libs) { l in
                                Chip(title: l.name, selected: current == l) { current = l; Task { await load() } }
                            }
                            Divider().frame(height: UI.s(40))
                            ForEach(sorts, id: \.0) { s in
                                Chip(title: L(s.1), selected: sort == s.0) { sort = s.0; Task { await load() } }
                            }
                        }
                        .padding(.horizontal, UI.s(90)).padding(.vertical, UI.s(20))
                    }
                    if loading && items.isEmpty { ProgressView().frame(maxWidth: .infinity) }
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: UI.s(240), maximum: UI.s(240)), spacing: UI.s(50))],   // as many as fit: 6 on the TV
                          spacing: UI.s(60)) {
                        ForEach(items) { it in
                            // big libraries load a page at a time – the next one when the last row comes into view
                            PosterCard(item: it).onAppear { if it.id == items.last?.id, items.count < total { Task { await load(more: true) } } }
                        }
                    }
                    .padding(.horizontal, UI.s(90))
                }
            }
            .rularrDestinations()
        }
        .task { if libs.isEmpty { await loadLibs() } }
    }

    private func loadLibs() async {
        guard let api = model.api, let me = model.me else { return }
        var out: [Lib] = []
        if let views = try? await api.list("/UserViews?userId=\(me.userId)", peer: nil) {
            for v in views where ["movies", "tvshows"].contains(v.CollectionType ?? "") {
                out.append(Lib(id: v.Id, name: v.Name, parentId: v.Id, type: v.CollectionType == "tvshows" ? "Series" : "Movie", peer: nil))
            }
        }
        await model.loadPeers()
        for p in model.peers {
            for l in p.libraries where ["movies", "tvshows"].contains(l.CollectionType ?? "") {
                // library ids are derived from the folder path and can be the same on two servers → key by peer too
                out.append(Lib(id: "\(p.id):\(l.Id)", name: "\(l.Name) · \(p.name)", parentId: l.Id, type: l.CollectionType == "tvshows" ? "Series" : "Movie", peer: p.id))
            }
        }
        libs = out
        current = out.first
        await load()
    }

    private func load(more: Bool = false) async {
        guard let api = model.api, let me = model.me, let lib = current, !(more && loading) else { return }
        loading = true
        defer { loading = false }
        if !more { items = []; total = 0 }
        let order = sort == "SortName" ? "Ascending" : "Descending"
        let q = ["userId": me.userId, "ParentId": lib.parentId, "Recursive": "true", "IncludeItemTypes": lib.type,
                 "SortBy": sort == "SortName" ? "SortName" : "\(sort),SortName", "SortOrder": order,
                 "StartIndex": String(items.count), "Limit": String(page), "Fields": "PrimaryImageAspectRatio,ProductionYear"]
        guard let r: ItemList = try? await api.get("\(API.jf(lib.peer))/Items?" + api.qs(q)) else { return }
        let fresh = r.Items.map { var i = $0; i.peer = lib.peer; return i }
        let seen = Set(items.map(\.id))
        items += fresh.filter { !seen.contains($0.id) }
        total = r.TotalRecordCount ?? items.count
    }
}

/// Search: own library, friends' libraries and everything requestable (Seerr)
struct SearchView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    /// UI tests: -rularr.searchQuery <text> starts with that search (typing into tvOS's search keyboard from a test
    /// isn't possible on every tvOS version)
    @State private var query = UserDefaults.standard.string(forKey: "rularr.searchQuery") ?? ""
    @State private var mine: [Item] = []
    @State private var friends: [(Peer, [Item])] = []
    @State private var requestable: [SeerrResult] = []
    @State private var task: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: UI.s(10)) {
                    if !mine.isEmpty { Row(title: L("In the library")) { ForEach(mine) { PosterCard(item: $0) } } }
                    ForEach(friends, id: \.0.id) { p, items in Row(title: L("At %@", p.name)) { ForEach(items) { PosterCard(item: $0) } } }
                    if !requestable.isEmpty { Row(title: L("Available to request")) { ForEach(requestable) { SeerrCard(item: $0) } } }
                    if query.count < 2 {
                        Label(L(model.seerr ? "Search your library, your friends' libraries and everything you can request."
                                            : "Search your library and your friends' libraries."), systemImage: "magnifyingglass")
                            .foregroundStyle(.secondary).padding(UI.s(90))
                    }
                    if query.count > 1 && mine.isEmpty && requestable.isEmpty && friends.isEmpty {
                        Text(L("No results.")).foregroundStyle(.secondary).padding(UI.s(90))
                    }
                }
            }
            .searchable(text: $query)
            .task { if !query.isEmpty { await search(query) } }
            .onChange(of: query) { _, q in
                task?.cancel()
                task = Task { try? await Task.sleep(nanoseconds: 400_000_000); if !Task.isCancelled { await search(q) } }
            }
            .rularrDestinations()
        }
    }

    private func search(_ q: String) async {
        guard let api = model.api, let me = model.me, q.count > 1 else { mine = []; friends = []; requestable = []; return }
        let query = ["userId": me.userId, "searchTerm": q, "IncludeItemTypes": "Movie,Series", "Recursive": "true", "Limit": "40"]
        mine = (try? await api.items(query, peer: nil)) ?? []
        var f: [(Peer, [Item])] = []
        for p in model.peers { if let r = try? await api.items(query, peer: p.id), !r.isEmpty { f.append((p, r)) } }
        friends = f
        if model.seerr, let page: SeerrPage = try? await api.get("/api/seerr/search?" + api.qs(["query": q])) {
            requestable = page.results.filter { $0.mediaType == "movie" || $0.mediaType == "tv" }
        }
    }
}

/// Seerr: popular, trending and upcoming – request with one click
struct DiscoverView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    @State private var lists: [(String, [SeerrResult])] = []
    @State private var networks: [BrowseEntry] = []
    @State private var studios: [BrowseEntry] = []
    @State private var movieGenres: [BrowseEntry] = []
    @State private var tvGenres: [BrowseEntry] = []

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: UI.s(10)) {
                    RequestsRow()
                    ForEach(lists.prefix(3), id: \.0) { title, items in Row(title: L(title)) { ForEach(items) { SeerrCard(item: $0) } } }
                    if !networks.isEmpty { BrowseChips(title: L("Series by network"), entries: networks, kind: "network") }
                    ForEach(lists.dropFirst(3), id: \.0) { title, items in Row(title: L(title)) { ForEach(items) { SeerrCard(item: $0) } } }
                    if !studios.isEmpty { BrowseChips(title: L("Films by studio"), entries: studios, kind: "studio") }
                    if !movieGenres.isEmpty { BrowseChips(title: L("Film genres"), entries: movieGenres, kind: "moviegenre") }
                    if !tvGenres.isEmpty { BrowseChips(title: L("Series genres"), entries: tvGenres, kind: "tvgenre") }
                }
                .padding(.vertical, UI.s(40))
            }
            .rularrDestinations()
        }
        .task { if lists.isEmpty { await load() } }
        // networks/studios take Rularr a moment the first time – load them on their own
        .task { if networks.isEmpty, let api = model.api { (networks, studios) = await Browse.load(api) } }
    }

    private func load() async {
        guard let api = model.api else { return }
        var out: [(String, [SeerrResult])] = []
        for (key, title) in [("trending", "Trending"), ("movies", "Popular movies"), ("tv", "Popular series"),
                             ("upcoming", "Upcoming movies"), ("upcomingtv", "Upcoming series")] {
            if let p: SeerrPage = try? await api.get("/api/seerr/discover/\(key)") {
                out.append((title, p.results.map { var r = $0; if r.mediaType == nil { r.mediaType = key.hasPrefix("tv") || key == "upcomingtv" ? "tv" : "movie" }; return r }))
            }
        }
        lists = out
        struct Genre: Decodable { var id: Int; var name: String }
        if let g: [Genre] = try? await api.get("/api/seerr/genres/movie") {
            movieGenres = g.map { BrowseEntry(name: $0.name, path: "/api/seerr/browse/moviegenre/\($0.id)", mediaType: "movie") }
        }
        if let g: [Genre] = try? await api.get("/api/seerr/genres/tv") {
            tvGenres = g.map { BrowseEntry(name: $0.name, path: "/api/seerr/browse/tvgenre/\($0.id)", mediaType: "tv") }
        }
    }
}

/// A requestable title (Seerr)
struct SeerrDetailView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    let type: String
    let tmdbId: Int
    @State private var d: [String: Any] = [:]
    @State private var status: Int?
    @State private var message = ""
    @State private var ratings: Ratings?
    @State private var myRequest: MediaRequest?
    /// series: the seasons to request – none picked by default
    @State private var pickedSeasons = Set<Int>()
    @State private var libraryItem: Item?
    @State private var playing: Item?

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            RemoteImage(url: API.tmdb(d["backdropPath"] as? String, size: "original")).ignoresSafeArea()
            LinearGradient(colors: [Theme.background, Theme.background.opacity(0.6), .clear], startPoint: .bottom, endPoint: .top).ignoresSafeArea()
            LinearGradient(colors: [Theme.background.opacity(0.9), .clear], startPoint: .leading, endPoint: .center).ignoresSafeArea()
            VStack(alignment: .leading, spacing: UI.s(20)) {
                Text((d["title"] ?? d["name"]) as? String ?? "").font(.system(size: UI.s(60), weight: .bold))
                Text(facts).foregroundStyle(.secondary)
                RatingsView(ratings: ratings, tmdb: d["voteAverage"] as? Double)
                Text(d["overview"] as? String ?? "").lineLimit(5).frame(maxWidth: UI.s(1000), alignment: .leading)
                if let r = myRequest, r.phase != .ready {
                    RequestStatus(request: r).frame(width: UI.s(520))
                }
                // a series: the seasons still missing can always be requested – also when other seasons are already
                // requested or in the library (Seerr then marks the whole series as requested/partly available)
                if type == "tv", !requestableSeasons.isEmpty { seasonPicker }
                if type == "tv" { SeriesUpcoming(tmdbId: String(tmdbId), inset: 0) }
                HStack(spacing: UI.s(24)) {
                    if let it = libraryItem {
                        // it's in the library: play it right here instead of hunting for it
                        Button { playing = it } label: { Label(it.resumeTicks > 0 ? L("Resume") : L("Play"), systemImage: "play.fill") }
                            .accessibilityIdentifier("seerr-play")
                        NavigationLink(value: Route.item(it)) { Label(L("More info"), systemImage: "info.circle") }
                    }
                    if type == "tv", !requestableSeasons.isEmpty {
                        Button { Task { await request() } } label: { Label(L("Request"), systemImage: "plus") }
                            .disabled(pickedSeasons.isEmpty)
                            .accessibilityIdentifier("seerr-request")
                    } else if libraryItem != nil {
                        EmptyView()
                    } else if let s = status, s >= 5 {
                        Label(L("In the library"), systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    } else if let s = status, s >= 2 {
                        Label(L("Requested"), systemImage: "clock").foregroundStyle(Theme.accent)
                    } else {
                        Button { Task { await request() } } label: { Label(L("Request"), systemImage: "plus") }
                            .disabled(type == "tv" && !requestableSeasons.isEmpty && pickedSeasons.isEmpty)
                    }
                }
                if !message.isEmpty { Text(message).foregroundStyle(.secondary) }
            }
            .padding(UI.s(90))
        }
        .task { await load() }
        .task { await followRequest() }
        .fullScreenCover(item: $playing) { PlayerScreen(item: $0) }
    }

    /// The title in our own Jellyfin: by TMDb id (doesn't depend on Seerr being up to date), else Seerr's Jellyfin id
    private func findInLibrary(jellyfinId: String?) async {
        guard let api = model.api, let me = model.me else { return }
        let q = ["userId": me.userId, "Recursive": "true", "IncludeItemTypes": type == "tv" ? "Series" : "Movie",
                 "AnyProviderIdEquals": "Tmdb.\(tmdbId)", "Fields": "ProviderIds,MediaStreams", "Limit": "5"]
        if let hit = (try? await api.items(q, peer: nil))?.first(where: { $0.ProviderIds?["Tmdb"] == String(tmdbId) }) {
            libraryItem = hit; return
        }
        if let id = jellyfinId, let it = try? await api.item(id, userId: me.userId, peer: nil) { libraryItem = it }
    }

    /// my request for this title, refreshed while the page is open
    private func followRequest() async {
        guard let api = model.api, model.seerr else { return }
        while !Task.isCancelled {
            if let p: RequestPage = try? await api.get("/api/seerr/requests?mine=1&take=50") {
                myRequest = p.results.first { $0.media.tmdbId == tmdbId && $0.type == type }
            }
            try? await Task.sleep(nanoseconds: 15_000_000_000)
        }
    }

    /// Seasons that can still be requested (not in the library, not already requested), season 0 (extras) left out
    private var requestableSeasons: [(number: Int, name: String)] {
        let infoSeasons = ((d["mediaInfo"] as? [String: Any])?["seasons"] as? [[String: Any]]) ?? []
        var taken = Set(infoSeasons.compactMap { s -> Int? in ((s["status"] as? Int) ?? 0) >= 2 ? s["seasonNumber"] as? Int : nil })
        // seasons requested but not downloaded yet only show up in the requests (not declined = status 3)
        let requests = ((d["mediaInfo"] as? [String: Any])?["requests"] as? [[String: Any]]) ?? []
        for r in requests where (r["status"] as? Int) != 3 {
            for s in (r["seasons"] as? [[String: Any]]) ?? [] { if let n = s["seasonNumber"] as? Int { taken.insert(n) } }
        }
        return ((d["seasons"] as? [[String: Any]]) ?? []).compactMap { s in
            guard let n = s["seasonNumber"] as? Int, n > 0, !taken.contains(n) else { return nil }
            return (n, s["name"] as? String ?? L("Season %d", n))
        }
    }

    private var seasonPicker: some View {
        let seasons = requestableSeasons
        let all = !seasons.isEmpty && pickedSeasons.count == seasons.count
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: UI.s(18)) {
                if seasons.count > 1 {
                    Chip(title: L("All seasons"), selected: all) {
                        pickedSeasons = all ? [] : Set(seasons.map(\.number))
                    }
                }
                ForEach(seasons, id: \.number) { s in
                    Chip(title: s.name, selected: pickedSeasons.contains(s.number)) {
                        if pickedSeasons.contains(s.number) { pickedSeasons.remove(s.number) } else { pickedSeasons.insert(s.number) }
                    }
                }
            }
            .padding(.vertical, UI.s(12))
        }
        .frame(maxWidth: UI.s(1400), alignment: .leading)
    }

    private var facts: String {
        let year = String(((d["releaseDate"] ?? d["firstAirDate"]) as? String ?? "").prefix(4))
        var f = [year]
        if let r = d["runtime"] as? Int, r > 0 { f.append("\(r / 60) h \(r % 60) min") }
        if let n = d["numberOfSeasons"] as? Int { f.append(n == 1 ? L("1 season") : L("%d seasons", n)) }
        f.append(type == "tv" ? L("Series") : L("Movie"))
        return f.filter { !$0.isEmpty }.joined(separator: "  ·  ")
    }

    private func load() async {
        guard let api = model.api, let res = try? await api.data("/api/seerr/\(type)/\(tmdbId)"),
              let j = try? JSONSerialization.jsonObject(with: res.0) as? [String: Any] else { return }
        d = j
        status = (j["mediaInfo"] as? [String: Any])?["status"] as? Int
        await findInLibrary(jellyfinId: (j["mediaInfo"] as? [String: Any])?["jellyfinMediaId"] as? String)
        let imdb = ((j["externalIds"] as? [String: Any])?["imdbId"] as? String) ?? (j["imdbId"] as? String) ?? ""
        ratings = try? await api.get("/api/ratings?" + api.qs(["imdb": imdb, "tmdb": String(tmdbId), "type": type]))
    }

    private func request() async {
        guard let api = model.api else { return }
        do {
            var body: [String: Any] = ["mediaType": type, "mediaId": tmdbId]
            if type == "tv" { body["seasons"] = pickedSeasons.sorted() }
            _ = try await api.data("/api/seerr/request", method: "POST", body: body)
            status = max(status ?? 0, 2)
            pickedSeasons = []
            await load()      // Seerr's view again: the seasons just requested are no longer offered
            if let p: RequestPage = try? await api.get("/api/seerr/requests?mine=1&take=50") {
                myRequest = p.results.first { $0.media.tmdbId == tmdbId && $0.type == type }
            }
            message = L("Requested – it will show up in the library when it's ready")
        } catch { message = error.localizedDescription }
    }
}

/// An actor or director: what they're in, in the library and elsewhere
struct PersonView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    let name: String
    let tmdbId: String?
    @State private var inLibrary: [Item] = []
    @State private var known: [SeerrResult] = []
    @State private var bio = ""
    @State private var photo: URL?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: UI.s(30)) {
                HStack(alignment: .top, spacing: UI.s(50)) {
                    RemoteImage(url: photo).frame(width: UI.s(300), height: UI.s(450)).clipShape(RoundedRectangle(cornerRadius: UI.s(16)))
                    VStack(alignment: .leading, spacing: UI.s(16)) {
                        Text(name).font(.system(size: UI.s(56), weight: .bold))
                        Text(bio).lineLimit(9).foregroundStyle(.secondary).frame(maxWidth: UI.s(1100), alignment: .leading)
                    }
                }
                .padding(.horizontal, UI.s(90)).padding(.top, UI.s(60))
                if !inLibrary.isEmpty { Row(title: L("In your library")) { ForEach(inLibrary) { PosterCard(item: $0) } } }
                if !known.isEmpty { Row(title: L("Known for")) { ForEach(known) { SeerrCard(item: $0) } } }
            }
        }
        .task { await load() }
    }

    private func load() async {
        guard let api = model.api, let me = model.me else { return }
        // the person in our own Jellyfin (by name – also when coming from a friend's title)
        let last = name.split(separator: " ").last.map(String.init) ?? name
        struct People: Decodable { var Items: [P]; struct P: Decodable { var Id: String; var Name: String; var ProviderIds: [String: String]?; var ImageTags: [String: String]? } }
        var tmdb = tmdbId
        if let r: People = try? await api.get("/jf/Persons?" + api.qs(["searchTerm": last, "Limit": "20", "userId": me.userId, "Fields": "ProviderIds"])),
           let p = r.Items.first(where: { $0.Name.folding(options: .diacriticInsensitive, locale: nil).lowercased() == name.folding(options: .diacriticInsensitive, locale: nil).lowercased() }) {
            if tmdb == nil { tmdb = p.ProviderIds?["Tmdb"] }
            if let t = p.ImageTags?["Primary"] { photo = api.image(p.Id, width: 600, tag: t, peer: nil) }
            inLibrary = (try? await api.items(["userId": me.userId, "PersonIds": p.Id, "Recursive": "true", "IncludeItemTypes": "Movie,Series",
                                              "SortBy": "ProductionYear,SortName", "SortOrder": "Descending"], peer: nil)) ?? []
        }
        guard model.seerr, let id = tmdb else { return }
        if let res = try? await api.data("/api/seerr/person/\(id)"), let j = try? JSONSerialization.jsonObject(with: res.0) as? [String: Any] {
            bio = j["biography"] as? String ?? ""
            if photo == nil { photo = API.tmdb(j["profilePath"] as? String, size: "h632") }
        }
        struct Credits: Decodable { var cast: [SeerrResult]? }
        if let c: Credits = try? await api.get("/api/seerr/person/\(id)/combined_credits") {
            known = Array((c.cast ?? []).filter { $0.posterPath != nil }.prefix(20))
        }
    }
}

struct SettingsView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    /// "Always skip intro" – stored for the user on the Rularr server, so it's the same in every app
    @State private var autoSkip = false
    @State private var prefsLoaded = false
    private struct Prefs: Decodable { var autoSkipIntro: Bool? }
    private var appVersion: String {
        let i = Bundle.main.infoDictionary
        return "\(i?["CFBundleShortVersionString"] as? String ?? "") (\(i?["CFBundleVersion"] as? String ?? ""))"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: UI.s(40)) {
            Brand()
            VStack(alignment: .leading, spacing: UI.s(12)) {
                Text(L("Signed in as %@", model.me?.name ?? "")).font(.title3)
                Text(model.serverURL?.absoluteString ?? "").foregroundStyle(.secondary)
                if !model.peers.isEmpty { Text(L("Friends' libraries: %@", model.peers.map(\.name).joined(separator: ", "))).foregroundStyle(.secondary) }
            }
            Toggle(L("Always skip intro"), isOn: $autoSkip)
                .accessibilityIdentifier("settings-autoskip")
                .disabled(!prefsLoaded)
                .onChange(of: autoSkip) { _, on in
                    guard prefsLoaded, let api = model.api else { return }
                    Task { let _: Prefs? = try? await api.send("/api/prefs", method: "PUT", body: ["autoSkipIntro": on]) }
                }
            Text(L("Settings for the server and the whole stack are in Rularr on your phone or computer.")).foregroundStyle(.secondary)
            Text(L("Rularr for Apple TV %@", appVersion)).font(.caption).foregroundStyle(.tertiary)
            HStack(spacing: UI.s(30)) {
                Button(L("Sign out")) { Task { await model.signOut() } }
                Button(L("Other server")) { Task { await model.forgetServer() } }
            }
        }
        .task {
            if let api = model.api, let p: Prefs = try? await api.get("/api/prefs") { autoSkip = p.autoSkipIntro ?? false }
            prefsLoaded = true
        }
        .padding(UI.s(90))
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
