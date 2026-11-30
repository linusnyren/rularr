import Foundation
import Security

/// Keeps the sign-in (Rularr's session cookie) in the Keychain. tvOS has no guaranteed persistent local storage –
/// the cookie file can be purged when the Apple TV is low on space – but the Keychain survives, so you stay signed in.
enum SessionStore {
    private static let service = "io.rularr.tv.session"

    static func save(for server: URL) {
        guard let c = HTTPCookieStorage.shared.cookies(for: server)?.first(where: { $0.name == "mh_sid" }) else { return }
        let data = Data(c.value.utf8)
        let q = query(server)
        SecItemDelete(q as CFDictionary)
        var add = q
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }

    /// Put a saved session back into the cookie storage (before the first request)
    static func restore(for server: URL) {
        var q = query(server)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data,
              let value = String(data: d, encoding: .utf8), let host = server.host else { return }
        var props: [HTTPCookiePropertyKey: Any] = [.name: "mh_sid", .value: value, .domain: host, .path: "/",
                                                    .expires: Date().addingTimeInterval(60 * 60 * 24 * 90)]
        if server.scheme == "https" { props[.secure] = "TRUE" }
        if let c = HTTPCookie(properties: props) { HTTPCookieStorage.shared.setCookie(c) }
    }

    static func clear(for server: URL) { SecItemDelete(query(server) as CFDictionary) }

    private static func query(_ server: URL) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: (server.host ?? "") + ":" + String(server.port ?? 0)]
    }
}
