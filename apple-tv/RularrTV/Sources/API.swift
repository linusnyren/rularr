import Foundation

/// Talks to Rularr exactly like the web app does: a session cookie (mh_sid) and the same endpoints.
/// Jellyfin is reached through Rularr – /jf for our own library, /peer/<id>/jf for a friend's.
struct APIError: LocalizedError {
    let status: Int
    let message: String
    /// Rularr's messages are Swedish; shown in the TV's language (Localizable.strings has the English ones)
    var errorDescription: String? { NSLocalizedString(message, comment: "") }
}

final class API {
    var baseURL: URL
    private let session: URLSession
    private let decoder = JSONDecoder()

    init(baseURL: URL) {
        self.baseURL = baseURL
        let cfg = URLSessionConfiguration.default
        cfg.httpCookieStorage = HTTPCookieStorage.shared
        cfg.httpShouldSetCookies = true
        cfg.timeoutIntervalForRequest = 30
        // the Apple TV's languages: Rularr picks Swedish or English texts from Seerr/TMDb by them
        cfg.httpAdditionalHeaders = ["Accept-Language": Locale.preferredLanguages.prefix(4).enumerated()
            .map { $0.offset == 0 ? $0.element : "\($0.element);q=\(String(format: "%.1f", 1 - Double($0.offset) * 0.2))" }
            .joined(separator: ", ")]
        session = URLSession(configuration: cfg)
    }

    func url(_ path: String) -> URL { URL(string: path, relativeTo: baseURL)!.absoluteURL }
    static func jf(_ peer: String?) -> String { peer.map { "/peer/\($0)/jf" } ?? "/jf" }

    func data(_ path: String, method: String = "GET", body: Any? = nil, raw: Data? = nil, headers: [String: String] = [:]) async throws -> (Data, HTTPURLResponse) {
        var req = URLRequest(url: url(path))
        req.httpMethod = method
        if let raw {
            req.httpBody = raw
        } else if let body {
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else { throw APIError(status: 0, message: "No response") }
        if http.statusCode >= 400 {
            let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw APIError(status: http.statusCode, message: msg ?? "HTTP \(http.statusCode)")
        }
        return (data, http)
    }

    func get<T: Decodable>(_ path: String, as: T.Type = T.self) async throws -> T {
        let (d, _) = try await data(path)
        return try decoder.decode(T.self, from: d)
    }

    func send<T: Decodable>(_ path: String, method: String = "POST", body: Any? = nil, as: T.Type = T.self) async throws -> T {
        let (d, _) = try await data(path, method: method, body: body)
        return try decoder.decode(T.self, from: d)
    }

    /// Any JSON (objects, arrays, plain values) – for the settings screens, which don't know the shape in advance
    func json(_ path: String, method: String = "GET", body: Any? = nil) async throws -> Any {
        let (d, _) = try await data(path, method: method, body: body)
        if d.isEmpty { return NSNull() }
        return (try? JSONSerialization.jsonObject(with: d, options: [.fragmentsAllowed])) ?? (String(data: d, encoding: .utf8) ?? "")
    }

    /// application/x-www-form-urlencoded (qBittorrent, Bazarr)
    func form(_ path: String, fields: [(String, String)]) async throws {
        var c = URLComponents()
        c.queryItems = fields.map { URLQueryItem(name: $0.0, value: $0.1) }
        let body = (c.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
        _ = try await data(path, method: "POST", raw: Data(body.utf8), headers: ["Content-Type": "application/x-www-form-urlencoded"])
    }

    func fire(_ path: String, method: String = "POST", body: Any? = nil) async {
        _ = try? await data(path, method: method, body: body)
    }

    // MARK: - Jellyfin through Rularr

    func items(_ query: [String: String], peer: String?) async throws -> [Item] {
        var list: ItemList = try await get(API.jf(peer) + "/Items?" + qs(query))
        for i in list.Items.indices { list.Items[i].peer = peer }
        return list.Items
    }

    func item(_ id: String, userId: String, peer: String?) async throws -> Item {
        var it: Item = try await get(API.jf(peer) + "/Items/\(id)?userId=\(userId)")
        it.peer = peer
        return it
    }

    func list(_ path: String, peer: String?) async throws -> [Item] {
        var list: ItemList = try await get(API.jf(peer) + path)
        for i in list.Items.indices { list.Items[i].peer = peer }
        return list.Items
    }

    /// An image through Rularr (cookie-authenticated like the rest of the session)
    func image(_ id: String, _ type: String = "Primary", width: Int = 400, tag: String? = nil, peer: String?) -> URL {
        var path = API.jf(peer) + "/Items/\(id)/Images/\(type)?fillWidth=\(width)&quality=90"
        if let tag { path += "&tag=\(tag)" }
        return url(path)
    }

    func poster(_ i: Item, width: Int = 400) -> URL? {
        if let t = i.ImageTags?["Primary"], !i.isEpisode { return image(i.Id, tag: t, peer: i.peer) }
        if let s = i.SeriesId, let t = i.SeriesPrimaryImageTag { return image(s, tag: t, peer: i.peer) }
        if let t = i.ImageTags?["Primary"] { return image(i.Id, width: width, tag: t, peer: i.peer) }
        return nil
    }

    func backdrop(_ i: Item, width: Int = 1920) -> URL? {
        if let t = i.BackdropImageTags?.first { return image(i.Id, "Backdrop", width: width, tag: t, peer: i.peer) }
        if let p = i.ParentBackdropItemId, let t = i.ParentBackdropImageTags?.first { return image(p, "Backdrop", width: width, tag: t, peer: i.peer) }
        return nil
    }

    func thumb(_ i: Item) -> URL? {
        if i.isEpisode, let t = i.ImageTags?["Primary"] { return image(i.Id, width: 700, tag: t, peer: i.peer) }
        return backdrop(i, width: 700) ?? poster(i)
    }

    func logo(_ i: Item) -> URL? {
        let id = i.isEpisode ? (i.SeriesId ?? i.Id) : i.Id
        if i.isEpisode { return image(id, "Logo", width: 800, peer: i.peer) }
        guard let t = i.ImageTags?["Logo"] else { return nil }
        return image(id, "Logo", width: 800, tag: t, peer: i.peer)
    }

    static func tmdb(_ path: String?, size: String = "w500") -> URL? {
        guard let path, !path.isEmpty else { return nil }
        return URL(string: "https://image.tmdb.org/t/p/\(size)\(path)")
    }

    func qs(_ q: [String: String]) -> String {
        var c = URLComponents()
        c.queryItems = q.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        return c.percentEncodedQuery ?? ""
    }
}
