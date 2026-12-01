import Foundation
import Security

/// Keeps the sign-in (Rularr's session cookie) in the Keychain. tvOS has no guaranteed persistent local storage –
/// the cookie file can be purged when the Apple TV is low on space – but the Keychain survives, so you stay signed in.
enum SessionStore {
    private static let service = "io.rularr.tv.session"

    /// what happened last time (shown by the UI tests' probe when sign-in doesn't stick)
    static var lastSave = "never"
    static var lastRestore = "never"

    static func save(for server: URL) {
        guard let c = HTTPCookieStorage.shared.cookies(for: server)?.first(where: { $0.name == "mh_sid" }) else {
            lastSave = "no mh_sid cookie for \(server.host ?? "?") (have: \((HTTPCookieStorage.shared.cookies ?? []).map { "\($0.name)@\($0.domain)" }.joined(separator: ",")))"
            return
        }
        let data = Data(c.value.utf8)
        let q = query(server)
        SecItemDelete(q as CFDictionary)
        var add = q
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let st = SecItemAdd(add as CFDictionary, nil)
        // Fallback: without the keychain (an unsigned simulator build gets -34018) keep it in the app's own settings,
        // which tvOS keeps too – staying signed in matters more than where
        if st == errSecSuccess { UserDefaults.standard.removeObject(forKey: fallbackKey(server)) }
        else { UserDefaults.standard.set(c.value, forKey: fallbackKey(server)) }
        lastSave = st == errSecSuccess ? "ok" : "keychain \(st), kept in settings"
        UserDefaults.standard.set(lastSave, forKey: "rularr.lastSessionSave")
    }

    /// Put a saved session back into the cookie storage (before the first request)
    static func restore(for server: URL) {
        var q = query(server)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        let st = SecItemCopyMatching(q as CFDictionary, &out)
        let fromKeychain = st == errSecSuccess ? (out as? Data).flatMap { String(data: $0, encoding: .utf8) } : nil
        guard let value = fromKeychain ?? UserDefaults.standard.string(forKey: fallbackKey(server)), let host = server.host else {
            lastRestore = "keychain \(st) (last save: \(UserDefaults.standard.string(forKey: "rularr.lastSessionSave") ?? "none"))"
            return
        }
        lastRestore = fromKeychain != nil ? "restored" : "restored from settings"
        var props: [HTTPCookiePropertyKey: Any] = [.name: "mh_sid", .value: value, .domain: host, .path: "/",
                                                    .expires: Date().addingTimeInterval(60 * 60 * 24 * 90)]
        if server.scheme == "https" { props[.secure] = "TRUE" }
        if let c = HTTPCookie(properties: props) { HTTPCookieStorage.shared.setCookie(c) }
    }

    static func clear(for server: URL) {
        SecItemDelete(query(server) as CFDictionary)
        UserDefaults.standard.removeObject(forKey: fallbackKey(server))
    }

    private static func fallbackKey(_ server: URL) -> String { "rularr.session." + (server.host ?? "") + ":" + String(server.port ?? 0) }

    private static func query(_ server: URL) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: (server.host ?? "") + ":" + String(server.port ?? 0)]
    }
}
