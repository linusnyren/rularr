import SwiftUI

/// Remote image with a quiet placeholder
struct RemoteImage: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let url: URL?
    var contentMode: ContentMode = .fill

    var body: some View {
        AsyncImage(url: url, transaction: Transaction(animation: .easeOut(duration: 0.25))) { phase in
            switch phase {
            case .success(let img): img.resizable().aspectRatio(contentMode: contentMode)
            default: Rectangle().fill(Color.white.opacity(0.06))
            }
        }
    }
}

/// Poster card (2:3) – focusable, lifts like the system's own cards
struct PosterCard: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    let item: Item
    var width: CGFloat = UI.s(220)

    var body: some View {
        VStack(spacing: 0) {
        NavigationLink(value: Route.item(item)) {
            ZStack(alignment: .bottomLeading) {
                RemoteImage(url: model.api?.poster(item))
                    .frame(width: width, height: width * 1.5)
                if item.progress > 0 && item.progress < 0.97 { ProgressBar(value: item.progress).padding(UI.s(8)) }
                if item.UserData?.Played == true {
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).padding(UI.s(10))
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                }
            }
            .frame(width: width, height: width * 1.5)
        }
        .cardButton()
        .accessibilityLabel(item.displayTitle)
        .accessibilityIdentifier("poster-\(item.Id)")
        CardTitle(text: item.displayTitle, width: width)
        }
    }
}

/// Wide card for continue watching: plays right away
struct WideCard: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    let item: Item
    let play: (Item) -> Void

    var body: some View {
        Button { play(item) } label: {
            ZStack(alignment: .bottomLeading) {
                RemoteImage(url: model.api?.thumb(item)).frame(width: UI.s(440), height: UI.s(248))
                LinearGradient(colors: [.clear, .black.opacity(0.8)], startPoint: .center, endPoint: .bottom)
                VStack(alignment: .leading, spacing: UI.s(4)) {
                    Text(item.displayTitle).font(.headline).lineLimit(1)
                    if item.isEpisode {
                        Text("S\(item.ParentIndexNumber ?? 0):E\(item.IndexNumber ?? 0) · \(item.Name)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    if item.progress > 0 { ProgressBar(value: item.progress) }
                }
                .padding(UI.s(14))
            }
            .frame(width: UI.s(440), height: UI.s(248))
        }
        .cardButton()
        .accessibilityIdentifier("wide-\(item.Id)")
    }
}

struct ProgressBar: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let value: Double
    var body: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(.white.opacity(0.25))
                Capsule().fill(Theme.accent).frame(width: g.size.width * max(0, min(1, value)))
            }
        }
        .frame(height: UI.s(6))
    }
}

/// A titled horizontal row
struct Row<Content: View>: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let title: String
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: UI.s(18)) {
            Text(title).font(.title3.bold()).padding(.leading, UI.s(90))
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: UI.s(40)) { content() }
                    .padding(.horizontal, UI.s(90))
                    .padding(.vertical, UI.s(30))
            }
            // the whole row is one target for up/down: from any card you reach the row above or below, even when
            // there's no card straight above (a shorter row, or a long row scrolled far to the right)
            .tvFocusSection()
        }
    }
}

/// A Seerr title (requestable)
struct SeerrCard: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let item: SeerrResult
    var width: CGFloat = UI.s(220)

    var body: some View {
        VStack(spacing: 0) {
        NavigationLink(value: Route.seerr(item.mediaType ?? "movie", item.id)) {
            ZStack(alignment: .topLeading) {
                if item.posterPath == nil {
                    // no poster: show the title instead of an empty card
                    Text(item.displayTitle).font(UI.isTV ? .headline : .caption.bold()).multilineTextAlignment(.center).padding(UI.s(16)).padding(.top, UI.isTV ? 0 : 20)   // under the "Requested" badge
                        .frame(width: width, height: width * 1.5, alignment: UI.isTV ? .center : .top).background(Color.white.opacity(0.08))
                } else {
                    RemoteImage(url: API.tmdb(item.posterPath)).frame(width: width, height: width * 1.5)
                }
                if let s = item.mediaInfo?.status, s >= 2 {
                    Text(s >= 5 ? L("Available") : L("Requested")).font(.caption2.bold())
                        .padding(.horizontal, UI.s(10)).padding(.vertical, UI.s(4))
                        .background(s >= 5 ? Color.green : Theme.accent, in: Capsule()).foregroundStyle(.black).padding(UI.s(10))
                }
            }
            .frame(width: width, height: width * 1.5)
        }
        .cardButton()
        .accessibilityLabel(item.displayTitle)
        .accessibilityIdentifier("seerr-\(item.id)")
        CardTitle(text: item.displayTitle, width: width)
        }
    }
}

/// Navigation destinations
enum Route: Hashable {
    case item(Item)
    case seerr(String, Int)
    case person(String, String?)       // name, TMDb id
    case browse(BrowseEntry)           // a network, studio or genre to browse
}

extension View {
    /// The common navigation destinations for every tab
    func rularrDestinations() -> some View {
        navigationDestination(for: Route.self) { r in
            Group {
                switch r {
                case .item(let i): DetailView(item: i)
                case .seerr(let type, let id): SeerrDetailView(type: type, tmdbId: id)
                case .person(let name, let tmdb): PersonView(name: name, tmdbId: tmdb)
                case .browse(let e): BrowseGridView(entry: e)
                }
            }
            .modifier(BackGoesBack())
        }
    }
}

/// Menu/Back on a page you've gone into always goes back one page. Left to the system, a press while the page has
/// nothing focused yet (still loading) went to tvOS instead – and that leaves the app for the Home Screen.
struct BackGoesBack: ViewModifier {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @Environment(\.dismiss) private var dismiss
    func body(content: Content) -> some View {
        content.onTVMenu { dismiss() }
    }
}

func runtime(_ ticks: Int64?) -> String? {
    guard let t = ticks, t > 0 else { return nil }
    let m = Int(t / 600_000_000)
    return m >= 60 ? "\(m / 60) h \(m % 60) min" : "\(m) min"
}

/// A choice in a row of options (library, sort, season). Plain system button so it stays legible with Liquid Glass
/// (tvOS 26) and the older look (Apple TV HD, Apple TV 4K 1st generation); the chosen one gets an accent dot.
struct Chip: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let title: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: UI.s(12)) {
                if selected { Circle().fill(Theme.accent).frame(width: UI.s(12), height: UI.s(12)) }
                Text(title)
            }
        }
        .accessibilityLabel(title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// The title under a poster: far enough below that the focused (lifted, scaled) card never covers it
struct CardTitle: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let text: String
    let width: CGFloat
    var body: some View {
        Text(text).font(.caption).lineLimit(1).frame(width: width)
            .padding(.top, width * 0.12 + 14)     // the card grows ~10 % when focused, plus its shadow
    }
}
