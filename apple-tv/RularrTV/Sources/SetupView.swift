import SwiftUI

/// First start: find the server (Bonjour or typed address), then sign in with a code approved on the phone
/// (Jellyfin Quick Connect via Rularr) – or with username and password.
struct SetupView: View {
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
        VStack(alignment: .leading, spacing: 36) {
            Brand()
            Text(L("Choose your Rularr server")).font(.title2.bold())
            if discovery.servers.isEmpty {
                HStack(spacing: 16) { ProgressView(); Text(L("Looking for Rularr on your network…")).foregroundStyle(.secondary) }
            }
            ForEach(discovery.servers) { s in
                Button { model.use(server: s.url) } label: {
                    HStack { Image(systemName: "server.rack"); Text(s.name).bold(); Spacer(); Text(s.url.host ?? "").foregroundStyle(.secondary) }
                        .frame(width: 900)
                }
            }
            HStack(spacing: 20) {
                TextField(L("Or type the address, e.g. 192.168.1.2:8585"), text: $address)
                    .frame(width: 900)
                Button(L("Connect")) { connectTyped() }
            }
            if !error.isEmpty { Text(error).foregroundStyle(.red) }
        }
        .padding(80)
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
    var body: some View {
        HStack(spacing: 18) {
            ZStack {
                Circle().stroke(Theme.accent, lineWidth: 8).frame(width: 64, height: 64)
                Image(systemName: "play.fill").foregroundStyle(Theme.accent).font(.system(size: 24))
            }
            Text("Rularr").font(.system(size: 56, weight: .bold))
        }
    }
}

struct SignInView: View {
    @EnvironmentObject var model: AppModel
    @State private var code = ""
    @State private var pairId = ""
    @State private var status = ""
    @State private var usePassword = false
    @State private var username = ""
    @State private var password = ""
    @State private var poll: Task<Void, Never>?

    var body: some View {
        HStack(alignment: .top, spacing: 120) {
            VStack(alignment: .leading, spacing: 30) {
                Brand()
                Text(model.serverURL?.host ?? "").foregroundStyle(.secondary)
                if usePassword {
                    TextField(L("Username"), text: $username).frame(width: 700)
                    SecureField(L("Password"), text: $password).frame(width: 700)
                    Button(L("Sign in")) { Task { await signInWithPassword() } }
                } else {
                    Text(L("Sign in with your phone")).font(.title2.bold())
                    Text(L("Open Rularr on your phone, choose “Sign in on TV” in the menu and enter this code:"))
                        .foregroundStyle(.secondary).frame(width: 800, alignment: .leading)
                    Text(code.isEmpty ? "······" : code)
                        .font(.system(size: 110, weight: .heavy, design: .monospaced)).tracking(18)
                        .foregroundStyle(Theme.accent)
                }
                if !status.isEmpty { Text(status).foregroundStyle(.secondary) }
                HStack(spacing: 30) {
                    Button(usePassword ? L("Use a code instead") : L("Use password instead")) { usePassword.toggle() }
                    Button(L("Other server")) { Task { await model.forgetServer() } }
                }
            }
            Spacer()
        }
        .padding(100)
        .task { await startPairing() }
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
