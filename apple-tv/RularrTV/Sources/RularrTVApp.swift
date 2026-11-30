import SwiftUI

@main
struct RularrTVApp: App {
    @StateObject private var model = AppModel()

    init() {
        // posters and backdrops: a roomy cache so rows don't reload while scrolling (tvOS may purge the disk part)
        URLCache.shared = URLCache(memoryCapacity: 64 << 20, diskCapacity: 256 << 20)
    }

    var body: some Scene {
        WindowGroup {
            Root()
                .environmentObject(model)
                .preferredColorScheme(.dark)
        }
    }
}

struct Root: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Group {
            if model.checking {
                ProgressView()
            } else if let err = model.unreachable, model.me == nil {
                Unreachable(message: err)
            } else if model.me == nil {
                SetupView()
            } else {
                MainView()
            }
        }
        // UI tests against a real library: the titles to play, or why there are none (on top of every screen)
        .overlay { if LiveCasesProbe.enabled { LiveCasesProbe() } }
    }
}

/// The saved server didn't answer – keep the sign-in and offer to try again
struct Unreachable: View {
    @EnvironmentObject var model: AppModel
    let message: String

    var body: some View {
        VStack(alignment: .leading, spacing: 30) {
            Brand()
            Text(L("Can't reach Rularr")).font(.title2.bold())
            Text(model.serverURL?.absoluteString ?? "").foregroundStyle(.secondary)
            Text(message).foregroundStyle(.secondary).frame(maxWidth: 1100, alignment: .leading)
            HStack(spacing: 30) {
                Button(L("Try again")) { Task { await model.retry() } }
                Button(L("Other server")) { Task { await model.forgetServer() } }
            }
        }
        .padding(90)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

enum Theme {
    static let accent = Color(red: 0.898, green: 0.627, blue: 0.051)
    static let background = Color(red: 0.047, green: 0.051, blue: 0.063)
}

struct MainView: View {
    @EnvironmentObject var model: AppModel
    /// UI tests: -rularr.autoplay <item id> opens the player on that title right away
    @State private var autoplay: Item? = UserDefaults.standard.string(forKey: "rularr.autoplay").map { Item(Id: $0, Name: "", kind: "Movie") }

    var body: some View {
        TabView {
            Tab(L("Home"), systemImage: "house") { HomeView() }
            Tab(L("Library"), systemImage: "square.grid.2x2") { LibraryView() }
            Tab(L("Search"), systemImage: "magnifyingglass", role: .search) { SearchView() }
            if model.seerr { Tab(L("Discover"), systemImage: "sparkles") { DiscoverView() } }
            Tab(L("Settings"), systemImage: "gearshape") { SettingsView() }
        }
        .fullScreenCover(item: $autoplay) { PlayerScreen(item: $0) }
    }
}
