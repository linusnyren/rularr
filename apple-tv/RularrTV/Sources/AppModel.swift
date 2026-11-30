import Foundation
import Network
import SwiftUI

/// Localized text: English keys, Swedish in sv.lproj (follows the Apple TV's language).
func L(_ key: String) -> String { NSLocalizedString(key, comment: "") }
func L(_ key: String, _ args: CVarArg...) -> String { String(format: NSLocalizedString(key, comment: ""), arguments: args) }

@MainActor
final class AppModel: ObservableObject {
    @Published var api: API?
    @Published var me: Me?
    @Published var peers: [Peer] = []
    @Published var checking = true
    /// The server couldn't be reached at start (not the same as being signed out)
    @Published var unreachable: String?
    /// why the last start didn't sign in by itself (UI tests' probe)
    var restoreResult = ""

    private let serverKey = "rularr.server"

    init() {
        if let s = UserDefaults.standard.string(forKey: serverKey), let u = URL(string: s) {
            // UI tests start signed out (launch argument -rularr.signedOut YES)
            if UserDefaults.standard.bool(forKey: "rularr.signedOut") {
                SessionStore.clear(for: u)
                HTTPCookieStorage.shared.cookies?.forEach { HTTPCookieStorage.shared.deleteCookie($0) }
            }
            SessionStore.restore(for: u)
            api = API(baseURL: u)
            Task { await restore() }
        } else {
            checking = false
        }
    }

    var serverURL: URL? { api?.baseURL }
    var seerr: Bool { me?.features?.seerr ?? false }

    func use(server: URL) {
        api = API(baseURL: server)
        UserDefaults.standard.set(server.absoluteString, forKey: serverKey)
    }

    /// An existing session (cookie) still valid?
    func restore() async {
        defer { checking = false }
        guard let api else { return }
        unreachable = nil
        do {
            let m: Me = try await api.get("/api/me")
            signedIn(m)
        } catch let e as APIError where e.status == 401 || e.status == 403 {
            restoreResult = "server \(e.status) (session: \(SessionStore.lastRestore), cookies: \((HTTPCookieStorage.shared.cookies(for: api.baseURL) ?? []).map(\.name).joined(separator: ",")))"
            SessionStore.clear(for: api.baseURL)                 // signed out on the server – show the sign-in code
        } catch {
            restoreResult = "network: \(error.localizedDescription)"
            unreachable = error.localizedDescription              // offline, server restarting … – offer to retry
        }
    }

    func retry() async {
        checking = true
        await restore()
    }

    func signedIn(_ m: Me) {
        me = m
        unreachable = nil
        if let api { SessionStore.save(for: api.baseURL) }
        Task { await loadPeers() }
    }

    func loadPeers() async {
        guard let api, me?.features?.sharing == true else { peers = []; return }
        peers = (try? await api.get("/api/fed/peers", as: [Peer].self)) ?? []
    }

    func signIn(username: String, password: String) async throws {
        guard let api else { return }
        let m: Me = try await api.send("/api/login", body: ["username": username, "password": password, "client": "Rularr TV", "device": deviceName])
        signedIn(m)
    }

    func signOut() async {
        await api?.fire("/api/logout")
        if let api { SessionStore.clear(for: api.baseURL) }
        HTTPCookieStorage.shared.cookies?.forEach { HTTPCookieStorage.shared.deleteCookie($0) }
        me = nil
    }

    func forgetServer() async {
        await signOut()
        UserDefaults.standard.removeObject(forKey: serverKey)
        unreachable = nil
        api = nil
    }

    var deviceName: String { "Apple TV" }
    var deviceId: String {
        if let id = UserDefaults.standard.string(forKey: "rularr.deviceId") { return id }
        let id = "rularr-tv-" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "").prefix(16)
        UserDefaults.standard.set(id, forKey: "rularr.deviceId")
        return id
    }
}

/// Finds Rularr servers on the home network (Bonjour, _rularr._tcp – announced by mdns.js)
@MainActor
final class Discovery: ObservableObject {
    struct Found: Identifiable, Hashable { var name: String; var url: URL; var id: String { url.absoluteString } }
    @Published var servers: [Found] = []
    private var browser: NWBrowser?

    func start() {
        let b = NWBrowser(for: .bonjourWithTXTRecord(type: "_rularr._tcp", domain: nil), using: .tcp)
        b.browseResultsChangedHandler = { [weak self] results, _ in
            var found: [Found] = []
            for r in results {
                guard case let .service(name, _, _, _) = r.endpoint else { continue }
                if case let .bonjour(txt) = r.metadata, let s = txt.dictionary["url"], let u = URL(string: s) {
                    found.append(Found(name: name, url: u))
                }
            }
            Task { @MainActor in self?.servers = found }
        }
        b.start(queue: .main)
        browser = b
    }

    func stop() { browser?.cancel(); browser = nil }
}
