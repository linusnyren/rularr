import SwiftUI

// More to discover: series by TV network, films by studio, and by genre – through Rularr's /api/seerr/browse/….
// Which networks and studios comes from Rularr (from what's popular); they're shown by name only – no logos.

struct BrowseEntry: Hashable, Identifiable {
    var id: String { path }
    let name: String
    let path: String        // Rularr API path, paged with &page=
    let mediaType: String   // movie | tv – the results don't always say
}

/// The networks and studios worth browsing – worked out by Rularr from what's popular right now (no names built in)
enum Browse {
    struct Source: Decodable { var id: Int; var name: String }
    struct Sources: Decodable { var networks: [Source]; var studios: [Source] }

    static func load(_ api: API) async -> (networks: [BrowseEntry], studios: [BrowseEntry]) {
        guard let s: Sources = try? await api.get("/api/seerr/browse") else { return ([], []) }
        return (s.networks.map { BrowseEntry(name: $0.name, path: "/api/seerr/browse/network/\($0.id)", mediaType: "tv") },
                s.studios.map { BrowseEntry(name: $0.name, path: "/api/seerr/browse/studio/\($0.id)", mediaType: "movie") })
    }
}

/// A row of names to browse by (network, studio, genre)
struct BrowseChips: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let title: String
    let entries: [BrowseEntry]
    var kind = "x"

    var body: some View {
        VStack(alignment: .leading, spacing: UI.s(18)) {
            Text(title).font(.title3.bold()).padding(.leading, UI.s(90))
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: UI.s(24)) {
                    ForEach(Array(entries.enumerated()), id: \.1.id) { n, e in
                        NavigationLink(value: Route.browse(e)) { Text(e.name).padding(.horizontal, UI.s(12)) }
                            .accessibilityIdentifier("browse-\(kind)-\(n)")
                    }
                }
                .padding(.horizontal, UI.s(90)).padding(.vertical, UI.s(24))
            }
            .tvFocusSection()
        }
    }
}

/// Everything for one network/studio/genre – a poster grid that loads more as you scroll
struct BrowseGridView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    let entry: BrowseEntry
    @State private var items: [SeerrResult] = []
    @State private var page = 0
    @State private var totalPages = 1
    @State private var loading = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: UI.s(30)) {
                Text(entry.name).font(.system(size: UI.s(52), weight: .bold)).padding(.horizontal, UI.s(90)).padding(.top, UI.s(40))
                // something focusable while there are no posters yet: with nothing focused, Menu went to tvOS (and
                // left the app) instead of back to Discover
                if items.isEmpty && (loading || page == 0) { ProgressView().frame(maxWidth: .infinity).tvFocusable() }
                if items.isEmpty && !loading && page > 0 { Text(L("Nothing here right now.")).foregroundStyle(.secondary).padding(.horizontal, UI.s(90)).tvFocusable() }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: UI.s(240), maximum: UI.s(240)), spacing: UI.s(50))],   // as many as fit: 6 on the TV
                          spacing: UI.s(40)) {
                    ForEach(items) { it in
                        SeerrCard(item: it).onAppear { if it.id == items.last?.id { Task { await loadMore() } } }
                    }
                }
                .padding(.horizontal, UI.s(90))
            }
        }
        .task { if items.isEmpty { await loadMore() } }
    }

    private func loadMore() async {
        guard let api = model.api, !loading, page < totalPages, page < 20 else { return }
        loading = true
        defer { loading = false }
        struct Page: Decodable { var results: [SeerrResult]; var totalPages: Int? }
        guard let p: Page = try? await api.get("\(entry.path)?page=\(page + 1)") else { return }
        page += 1
        totalPages = p.totalPages ?? page
        let seen = Set(items.map(\.id))
        items += p.results.filter { !seen.contains($0.id) }.map { var r = $0; if r.mediaType == nil { r.mediaType = entry.mediaType }; return r }
    }
}
