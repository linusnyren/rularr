import SwiftUI

@main
struct RularrTVApp: App {
    @StateObject private var model = AppModel()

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
            } else if model.me == nil {
                SetupView()
            } else {
                MainView()
            }
        }
        .tint(Theme.accent)
    }
}

enum Theme {
    static let accent = Color(red: 0.898, green: 0.627, blue: 0.051)
    static let background = Color(red: 0.047, green: 0.051, blue: 0.063)
}

struct MainView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        TabView {
            HomeView().tabItem { Text(L("Home")) }
            LibraryView().tabItem { Text(L("Library")) }
            SearchView().tabItem { Image(systemName: "magnifyingglass") }
            if model.seerr { DiscoverView().tabItem { Text(L("Discover")) } }
            SettingsView().tabItem { Image(systemName: "gearshape") }
        }
    }
}
