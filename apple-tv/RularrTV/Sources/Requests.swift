import SwiftUI

// Your requests (Seerr) with how far along they are – Rularr's /api/seerr/requests?mine=1, where Seerr reports the
// progress of each title from Radarr/Sonarr. Shown on Home, in Discover and on a requested title's page.

struct RequestPage: Decodable { var results: [MediaRequest] }

struct MediaRequest: Decodable, Identifiable, Hashable {
    var id: Int
    var status: Int                  // 1 waiting for approval, 2 approved, 3 declined, 4 failed, 5 done
    var type: String                 // movie | tv
    var createdAt: String?
    var seasons: [Int]?
    var media: Media
    var title: String?
    var year: String?
    var posterPath: String?

    struct Media: Decodable, Hashable {
        var tmdbId: Int
        var status: Int?             // 2 pending, 3 processing, 4 partly available, 5 available
        var jellyfinMediaId: String?
        var downloadStatus: [Transfer]?
    }
    struct Transfer: Decodable, Hashable {
        var title: String?
        var size: Double?
        var sizeLeft: Double?
        var timeLeft: String?
        var estimatedCompletionTime: String?
    }

    enum Phase { case waiting, approved, coming, partly, ready, declined, failed }
    var phase: Phase {
        if media.status == 5 { return .ready }
        if status == 3 { return .declined }
        if status == 4 { return .failed }
        if !(media.downloadStatus ?? []).isEmpty { return .coming }
        if media.status == 4 { return .partly }
        if status == 1 { return .waiting }
        return .approved
    }
    /// 0…1 over everything on its way for this title (several episodes add up)
    var progress: Double? {
        let t = media.downloadStatus ?? []
        let size = t.compactMap(\.size).reduce(0, +), left = t.compactMap(\.sizeLeft).reduce(0, +)
        guard size > 0 else { return nil }
        return max(0, min(1, 1 - left / size))
    }
    /// "12 min" / "1 h 5 min" – the slowest of what's on its way
    var timeLeft: String? {
        let secs = (media.downloadStatus ?? []).compactMap { t -> Double? in
            if let e = t.estimatedCompletionTime, let d = ISO8601DateFormatter.flexible.date(from: e) { return d.timeIntervalSinceNow }
            return t.timeLeft.flatMap(Self.parse)
        }.max()
        guard let s = secs, s > 30 else { return nil }
        let m = Int(s / 60)
        return m >= 60 ? "\(m / 60) h \(m % 60) min" : "\(max(1, m)) min"
    }
    /// Radarr/Sonarr's "1.02:03:04" or "00:12:34"
    private static func parse(_ s: String) -> Double? {
        let dayParts = s.split(separator: ".")
        let days = dayParts.count > 1 ? Double(dayParts[0]) ?? 0 : 0
        let hms = (dayParts.last ?? "").split(separator: ":").compactMap { Double($0) }
        guard hms.count == 3 else { return nil }
        return days * 86400 + hms[0] * 3600 + hms[1] * 60 + hms[2]
    }
    var statusText: String {
        switch phase {
        case .ready: return L("Ready to watch")
        case .partly: return L("Partly available")
        case .declined: return L("Declined")
        case .failed: return L("Failed")
        case .waiting: return L("Waiting for approval")
        case .approved: return L("Looking for it")
        case .coming:
            let pct = progress.map { " \(Int(($0 * 100).rounded())) %" } ?? ""
            return L("On its way") + pct
        }
    }
    var displayTitle: String { title ?? "" }
}

extension ISO8601DateFormatter {
    static let flexible: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
}

/// Keeps the user's requests fresh while visible (every 15 s – progress moves)
@MainActor
final class RequestsFeed: ObservableObject {
    @Published var items: [MediaRequest] = []
    func run(_ api: API) async {
        while !Task.isCancelled {
            if let p: RequestPage = try? await api.get("/api/seerr/requests?mine=1&take=20") {
                // on its way first, then waiting/looking, then what's ready (recent), declined/failed last
                let rank: (MediaRequest) -> Int = {
                    switch $0.phase { case .coming: 0; case .approved, .waiting, .partly: 1; case .ready: 2; case .failed, .declined: 3 }
                }
                items = p.results.sorted { rank($0) < rank($1) }
            }
            try? await Task.sleep(nanoseconds: 15_000_000_000)
        }
    }
}

/// A row of request cards (hidden when there are none)
struct RequestsRow: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    @StateObject private var feed = RequestsFeed()

    var body: some View {
        // always a view to hang the task on – an empty Group never appears, so it would never load anything
        VStack(alignment: .leading, spacing: 0) {
            if feed.items.isEmpty {
                Color.clear.frame(height: UI.s(1))
            } else {
                Row(title: L("Your requests")) { ForEach(feed.items) { RequestCard(request: $0) } }
            }
        }
        .task { if let api = model.api, model.seerr { await feed.run(api) } }
    }
}

struct RequestCard: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let request: MediaRequest
    var width: CGFloat = UI.s(220)

    private var route: Route {
        if request.phase == .ready, let id = request.media.jellyfinMediaId {
            return .item(Item(Id: id, Name: request.displayTitle, kind: request.type == "tv" ? "Series" : "Movie"))
        }
        return .seerr(request.type, request.media.tmdbId)
    }

    var body: some View {
        VStack(spacing: 0) {
        NavigationLink(value: route) {
            ZStack(alignment: .bottom) {
                if request.posterPath == nil {
                    Text(request.displayTitle).font(UI.isTV ? .headline : .caption.bold()).multilineTextAlignment(.center).padding(UI.s(16))
                        .frame(width: width, height: width * 1.5, alignment: UI.isTV ? .center : .top).background(Color.white.opacity(0.08))
                } else {
                    RemoteImage(url: API.tmdb(request.posterPath)).frame(width: width, height: width * 1.5)
                }
                RequestStatus(request: request).padding(UI.s(10))
                    .frame(maxWidth: .infinity)
                    .background(LinearGradient(colors: [.clear, .black.opacity(0.85)], startPoint: .top, endPoint: .bottom))
            }
            .frame(width: width, height: width * 1.5)
        }
        .cardButton()
        .accessibilityLabel("\(request.displayTitle), \(request.statusText)")
        .accessibilityIdentifier("request-\(request.id)")
        CardTitle(text: request.displayTitle, width: width)
        }
    }
}

/// Status line + progress bar (card and title page)
struct RequestStatus: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    let request: MediaRequest
    var body: some View {
        VStack(alignment: .leading, spacing: UI.s(6)) {
            HStack(spacing: UI.s(8)) {
                Circle().fill(color).frame(width: UI.s(10), height: UI.s(10))
                Text(request.statusText).font(.caption.bold()).lineLimit(2).minimumScaleFactor(0.8)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if request.phase == .coming {
                if let p = request.progress { ProgressBar(value: p) }
                if let t = request.timeLeft { Text(L("%@ left", t)).font(.caption2).foregroundStyle(.secondary) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    private var color: Color {
        switch request.phase {
        case .ready: return .green
        case .coming: return Theme.accent
        case .declined, .failed: return .red
        default: return .gray
        }
    }
}
