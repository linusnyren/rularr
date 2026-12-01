import SwiftUI

// More to discover: series by TV network, films by studio, and by genre – through Rularr's /api/seerr/browse/…
// (TMDb ids, the same ones Seerr's own sliders use). Networks and studios are shown by name only – no logos.

struct BrowseEntry: Hashable, Identifiable {
    var id: String { path }
    let name: String
    let path: String        // Rularr API path, paged with &page=
    let mediaType: String   // movie | tv – the results don't always say
}

enum Browse {
    static let networks: [BrowseEntry] = [
        ("Netflix", 213), ("Disney+", 2739), ("Prime Video", 1024), ("Apple TV+", 2552), ("HBO", 49), ("Hulu", 453),
        ("Paramount+", 4330), ("Peacock", 3353), ("BBC One", 4), ("AMC", 174), ("Showtime", 67), ("Starz", 318),
    ].map { BrowseEntry(name: $0.0, path: "/api/seerr/browse/network/\($0.1)", mediaType: "tv") }

    static let studios: [BrowseEntry] = [
        ("Disney", 2), ("Pixar", 3), ("Marvel Studios", 420), ("Lucasfilm", 1), ("Warner Bros.", 174), ("Universal", 33),
        ("Paramount", 4), ("Sony Pictures", 34), ("20th Century Studios", 127928), ("DreamWorks", 521), ("A24", 41077),
        ("Studio Ghibli", 10342),
    ].map { BrowseEntry(name: $0.0, path: "/api/seerr/browse/studio/\($0.1)", mediaType: "movie") }
}

/// A row of names to browse by (network, studio, genre)
struct BrowseChips: View {
    let title: String
    let entries: [BrowseEntry]

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            Text(title).font(.title3.bold()).padding(.leading, 90)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 24) {
                    ForEach(entries) { e in
                        NavigationLink(value: Route.browse(e)) { Text(e.name).padding(.horizontal, 12) }
                            .accessibilityIdentifier("browse-\(e.name)")
                    }
                }
                .padding(.horizontal, 90).padding(.vertical, 24)
            }
        }
    }
}

/// Everything for one network/studio/genre – a poster grid that loads more as you scroll
struct BrowseGridView: View {
    @EnvironmentObject var model: AppModel
    let entry: BrowseEntry
    @State private var items: [SeerrResult] = []
    @State private var page = 0
    @State private var totalPages = 1
    @State private var loading = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 30) {
                Text(entry.name).font(.system(size: 52, weight: .bold)).padding(.horizontal, 90).padding(.top, 40)
                if items.isEmpty && loading { ProgressView().frame(maxWidth: .infinity) }
                if items.isEmpty && !loading && page > 0 { Text(L("Nothing here right now.")).foregroundStyle(.secondary).padding(.horizontal, 90) }
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(240), spacing: 50), count: 6), spacing: 40) {
                    ForEach(items) { it in
                        SeerrCard(item: it).onAppear { if it.id == items.last?.id { Task { await loadMore() } } }
                    }
                }
                .padding(.horizontal, 90)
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
