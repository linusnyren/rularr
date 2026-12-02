import SwiftUI

/// First start: find the server (Bonjour or typed address), then sign in with a code approved on the phone
/// (Jellyfin Quick Connect via Rularr) – or with username and password.
struct SetupView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    @StateObject private var discovery = Discovery()
    @State private var address = ""
    @State private var error = ""

    var body: some View {
        ZStack {
            Theme.background.ignoresSafeArea()
            if model.api == nil {
                findServer
            } else {
                SignInView()
            }
        }
    }

    private var findServer: some View {
        VStack(alignment: .leading, spacing: UI.s(36)) {
            Brand()
            Text(L("Choose your Rularr server")).font(.title2.bold())
            if discovery.servers.isEmpty {
                HStack(spacing: UI.s(16)) { ProgressView(); Text(L("Looking for Rularr on your network…")).foregroundStyle(.secondary) }
            }
            ForEach(discovery.servers) { s in
                Button { model.use(server: s.url) } label: {
                    HStack { Image(systemName: "server.rack"); Text(s.name).bold(); Spacer(); Text(s.url.host ?? "").foregroundStyle(.secondary) }
                        .frame(maxWidth: UI.isTV ? UI.s(900) : .infinity)
                }
            }
            HStack(spacing: UI.s(20)) {
                TextField(L("Or type the address, e.g. 192.168.1.2:8585"), text: $address)
                    .frame(maxWidth: UI.isTV ? UI.s(900) : .infinity)
                Button(L("Connect")) { connectTyped() }
            }
            if !error.isEmpty { Text(error).foregroundStyle(.red) }
        }
        .frame(maxWidth: UI.isTV ? .infinity : 560)
        .padding(UI.isTV ? UI.s(80) : 24)
        .onAppear { discovery.start() }
        .onDisappear { discovery.stop() }
    }

    private func connectTyped() {
        var s = address.trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty else { return }
        if !s.contains("://") { s = "http://" + s }
        if let u = URL(string: s), u.host != nil {
            if u.port == nil && u.scheme == "http", var c = URLComponents(url: u, resolvingAgainstBaseURL: false) { c.port = 8585; model.use(server: c.url ?? u) }
            else { model.use(server: u) }
        } else { error = L("That doesn't look like an address") }
    }
}

struct Brand: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    var body: some View {
        HStack(spacing: UI.s(18)) {
            ZStack {
                Circle().stroke(Theme.accent, lineWidth: 8).frame(width: UI.s(64), height: UI.s(64))
                Image(systemName: "play.fill").foregroundStyle(Theme.accent).font(.system(size: UI.s(24)))
            }
            Text("Rularr").font(.system(size: UI.s(56), weight: .bold))
        }
    }
}

struct SignInView: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    @EnvironmentObject var model: AppModel
    @State private var code = ""
    @State private var pairId = ""
    @State private var status = ""
    /// the TV shows a code to approve on the phone; on the phone or iPad itself you just type your password
    @State private var usePassword = !UI.isTV && !UserDefaults.standard.bool(forKey: "rularr.codeSignIn")   // UI tests against a real server: sign in with a code
    @State private var username = ""
    @State private var password = ""
    @State private var poll: Task<Void, Never>?

    var body: some View {
        HStack(alignment: .top, spacing: UI.isTV ? UI.s(120) : 0) {
            VStack(alignment: .leading, spacing: UI.s(30)) {
                Brand()
                Text(model.serverURL?.host ?? "").foregroundStyle(.secondary)
                if usePassword {
                    TextField(L("Username"), text: $username).frame(maxWidth: UI.isTV ? UI.s(700) : .infinity).signInField(.username)
                        .accessibilityIdentifier("sign-in-username")
                    SecureField(L("Password"), text: $password).frame(maxWidth: UI.isTV ? UI.s(700) : .infinity).signInField(.password)
                        .accessibilityIdentifier("sign-in-password")
                    Button(L("Sign in")) { Task { await signInWithPassword() } }.accessibilityIdentifier("sign-in-button")
                } else {
                    Text(L("Sign in with your phone")).font(.title2.bold())
                    Text(L("Open Rularr on your phone, choose “Sign in on TV” in the menu and enter this code:"))
                        .foregroundStyle(.secondary).frame(maxWidth: UI.s(800), alignment: .leading)
                    Text(code.isEmpty ? "······" : code)
                        .font(.system(size: UI.s(110), weight: .heavy, design: .monospaced)).tracking(18)
                        .foregroundStyle(Theme.accent)
                }
                if !status.isEmpty { Text(status).foregroundStyle(.secondary) }
                HStack(spacing: UI.s(30)) {
                    Button(usePassword ? L("Use a code instead") : L("Use password instead")) { usePassword.toggle() }
                    Button(L("Other server")) { Task { await model.forgetServer() } }
                }
            }
            if UI.isTV { Spacer() }
        }
        .frame(maxWidth: UI.isTV ? .infinity : 520)     // a sensible form width on iPad / an unfolded Duo
        .padding(UI.isTV ? UI.s(100) : 24)
        .task { if !usePassword { await startPairing() } }
        .onChange(of: usePassword) { _, pw in if !pw && code.isEmpty { Task { await startPairing() } } }
        .onDisappear { poll?.cancel() }
    }

    private func startPairing() async {
        guard let api = model.api else { return }
        do {
            let p: PairStart = try await api.send("/api/tv/pair", body: ["deviceId": model.deviceId, "deviceName": model.deviceName])
            code = p.code; pairId = p.pairId; status = ""
            poll?.cancel()
            poll = Task { await waitForApproval() }
        } catch {
            status = L("Couldn't reach the server: %@", error.localizedDescription)
        }
    }

    private func waitForApproval() async {
        guard let api = model.api else { return }
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            do {
                let (data, resp) = try await api.data("/api/tv/pair/\(pairId)")
                if resp.statusCode == 200, let m = try? JSONDecoder().decode(Me.self, from: data) {
                    model.signedIn(m); return
                }
            } catch let e as APIError where e.status == 404 {
                await startPairing(); return          // code expired – get a new one
            } catch { }
        }
    }

    private func signInWithPassword() async {
        do { try await model.signIn(username: username, password: password) }
        catch { status = error.localizedDescription }
    }
}

extension View {
    /// Password managers and the keyboard on iPhone/iPad: no capitals or autocorrect in a username
    @ViewBuilder func signInField(_ type: UITextContentType) -> some View {
        #if os(tvOS)
        textContentType(type)
        #else
        textContentType(type).textInputAutocapitalization(.never).autocorrectionDisabled().textFieldStyle(.roundedBorder)
        #endif
    }
}
