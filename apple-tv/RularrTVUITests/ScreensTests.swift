import XCTest

/// Walks through the app with the Siri Remote against the mock server (apple-tv/ci/mock-server.js) and attaches a
/// screenshot of every screen. Run by .github/workflows/tvos.yml; the screenshots end up as a build artifact.
final class ScreensTests: XCTestCase {
    let app = XCUIApplication()
    let remote = XCUIRemote.shared

    override func setUp() {
        continueAfterFailure = true
    }

    private func launch(language: String, server: String? = nil) {
        let server = server ?? ProcessInfo.processInfo.environment["MOCK_URL"] ?? "http://127.0.0.1:8585"
        // the server is preset (UserDefaults argument domain), so the app goes straight to the sign-in code
        app.launchArguments = ["-rularr.server", server, "-rularr.signedOut", "YES",
                               "-AppleLanguages", "(\(language))", "-AppleLocale", language == "sv" ? "sv_SE" : "en_US"]
        app.launch()
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private var focused: XCUIElement { app.descendants(matching: .any).element(matching: NSPredicate(format: "hasFocus == true")) }

    /// Move the focus to an element with the remote's arrows (by comparing positions), like a person would
    @discardableResult
    private func focus(_ target: XCUIElement, steps: Int = 30) -> Bool {
        guard target.waitForExistence(timeout: 10) else { return false }
        for _ in 0..<steps {
            if target.hasFocus { return true }
            let f = focused
            guard f.exists else { remote.press(.down); usleep(400_000); continue }
            let a = f.frame, b = target.frame
            if b.minY >= a.maxY - 4 { remote.press(.down) }
            else if b.maxY <= a.minY + 4 { remote.press(.up) }
            else if b.midX > a.midX { remote.press(.right) }
            else { remote.press(.left) }
            usleep(450_000)
        }
        return target.hasFocus
    }

    private func select(_ target: XCUIElement, _ what: String) {
        XCTAssertTrue(focus(target), "could not focus \(what)")
        remote.press(.select)
    }

    /// A tab by its title (the search tab's place in the bar is up to tvOS)
    private func tab(_ name: String) -> XCUIElement { app.tabBars.buttons[name].firstMatch }

    func testWalkthrough() {
        launch(language: "en")

        // 1. sign in with a code (the mock approves it after a few seconds)
        XCTAssertTrue(app.staticTexts["482913"].waitForExistence(timeout: 30), "sign-in code not shown")
        shot("01-sign-in-code")

        // 2. home
        XCTAssertTrue(app.staticTexts["Continue watching"].waitForExistence(timeout: 40), "home not shown")
        sleep(4)
        shot("02-home")
        focus(app.buttons["poster-p1"])                              // a title in the friend's row
        sleep(2)
        shot("03-home-rows")
        // "Popular on …" rows below – which services comes from the server
        let serviceRow = app.staticTexts["Popular on Fjord+"]
        for _ in 0..<14 where !serviceRow.exists { remote.press(.down); usleep(700_000) }
        XCTAssertTrue(serviceRow.waitForExistence(timeout: 10), "streaming-service rows from the server missing")
        sleep(2)
        shot("03b-home-services")
        // up from far down always reaches the banner, row by row
        // (the banner isn't there at all while it's scrolled away – ask whether it exists before asking about focus)
        let onBanner = { [app] in ["hero-play", "hero-info"].contains { app.buttons[$0].exists && app.buttons[$0].hasFocus } }
        for _ in 0..<16 where !onBanner() { remote.press(.up); usleep(700_000) }
        XCTAssertTrue(onBanner(), "couldn't move up to the banner")

        // 3. details of the banner's movie: ratings, cast
        select(app.buttons["hero-info"], "More info")
        XCTAssertTrue(app.buttons["detail-play"].waitForExistence(timeout: 15), "details not shown")
        sleep(4)
        shot("04-details")
        focus(app.buttons["person-person1"])
        sleep(2)
        shot("05-details-cast")
        remote.press(.menu); sleep(3)

        // 4. playback (resume from the hero banner)
        select(app.buttons["hero-play"], "Resume")
        sleep(8)
        shot("06-player")
        sleep(4)
        shot("07-player-later")
        // the player's controls with Rularr's Audio and Subtitles menus (every track in the file)
        remote.press(.select); sleep(2)
        shot("07b-player-controls")
        remote.press(.menu); sleep(2)
        remote.press(.menu); sleep(2)
        if !app.buttons["hero-play"].exists { remote.press(.menu); sleep(2) }

        // 5. library, then a series from it: seasons and episodes
        select(tab("Library"), "Library")
        sleep(4)
        shot("08-library")
        if focus(app.buttons["Shows"].firstMatch) {
            remote.press(.select); sleep(3)
            select(app.buttons["poster-s1"], "Fjord Station")
            if app.buttons["detail-play"].waitForExistence(timeout: 15) {
                sleep(4)
                shot("09-series")
                focus(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'episode-'")).firstMatch)
                sleep(2)
                shot("10-series-episodes")
                remote.press(.menu); sleep(3)
            } else { XCTFail("series details not shown") }
        } else { XCTFail("Shows tab not focusable") }

        // 6. the other tabs
        for (t, name) in [("Search", "11-search"), ("Discover", "12-discover"), ("Settings", "13-settings")] {
            select(tab(t), t)
            sleep(4)
            shot(name)
            // Discover starts with your requests (the mock has one on its way, one waiting, one looking, one ready)
            if t == "Discover" {
                XCTAssertTrue(app.buttons["request-1"].waitForExistence(timeout: 20), "Your requests row missing")
                focus(app.buttons["request-1"]); sleep(2)
                shot("12b-your-requests")
                // more to discover: a TV network's series, as a grid that pages
                // the network row is further down – rows below the screen don't exist until scrolled to
                let network = app.buttons["browse-network-0"]
                for _ in 0..<12 where !network.exists { remote.press(.down); usleep(700_000) }
                XCTAssertTrue(network.waitForExistence(timeout: 10), "no networks to browse")
                let name = network.label
                select(network, "first network")
                XCTAssertTrue(app.staticTexts[name].waitForExistence(timeout: 15), "network page didn't open")
                sleep(3)
                shot("12c-browse-network")
                // Back goes back to Discover – it used to leave the app for the Apple TV Home Screen
                remote.press(.menu); sleep(2)
                XCTAssertEqual(app.state, .runningForeground, "Back on a network page left the app")
                XCTAssertTrue(network.waitForExistence(timeout: 10), "Back on a network page didn't return to Discover")
                // …also when pressed at once, while the page is still loading
                select(network, "first network again")
                remote.press(.menu); sleep(2)
                XCTAssertEqual(app.state, .runningForeground, "Back while a network page loads left the app")
                XCTAssertTrue(network.waitForExistence(timeout: 10), "Back while a network page loads didn't return to Discover")
            }
        }
    }

    func testSwedish() {
        launch(language: "sv")
        XCTAssertTrue(app.staticTexts["Logga in med telefonen"].waitForExistence(timeout: 30), "Swedish sign-in not shown")
        XCTAssertTrue(app.staticTexts["Fortsätt titta"].waitForExistence(timeout: 40), "Swedish home not shown")
        sleep(4)
        shot("14-home-swedish")
    }

    /// A saved server that doesn't answer: say so and offer to retry – don't throw the user back to sign-in
    func testUnreachable() {
        launch(language: "en", server: "http://127.0.0.1:9")
        XCTAssertTrue(app.staticTexts["Can't reach Rularr"].waitForExistence(timeout: 60), "unreachable screen not shown")
        XCTAssertTrue(app.buttons["Try again"].exists)
        shot("15-unreachable")
    }

    /// Plays every format saved by codec-check.sh (as Jellyfin + Rularr send it to an Apple TV) in the real app, several
    /// rounds: the picture and the clock must move, there must be sound, and AVPlayer must render the subtitle.
    func testCodecs() throws {
        let env = ProcessInfo.processInfo.environment
        let server = env["MOCK_URL"] ?? "http://127.0.0.1:8585"
        guard let data = try? Data(contentsOf: URL(string: server + "/codec/cases.json")!),
              let all = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]], !all.isEmpty else {
            throw XCTSkip("no codec streams on the mock server (CODEC_DIR)")
        }
        let variant = env["CODEC_VARIANT"] ?? "4k"
        let rounds = max(1, Int(env["CODEC_ROUNDS"] ?? "2") ?? 2)
        let cases = all.filter { ($0["variant"] as? String) == variant }
        XCTAssertFalse(cases.isEmpty, "no \(variant) streams")

        // sign in once (the session is kept in the Keychain for the launches below)
        launch(language: "en")
        XCTAssertTrue(app.staticTexts["Continue watching"].waitForExistence(timeout: 60), "sign-in failed")
        app.terminate()

        var failures: [String] = []
        for round in 1...rounds {
            for c in cases {
                guard let id = c["id"] as? String else { continue }
                let label = c["label"] as? String ?? id
                let wantSub = c["sub"] as? Bool ?? false
                let hevcCopy = (c["out"] as? String ?? "").hasPrefix("hevc")
                var last = "", shown = false, ok = false
                // a second try when it only sat waiting (a slow CI machine not getting the transcode going in time);
                // anything that actually failed counts straight away
                for attempt in 1...2 {
                    app.launchArguments = ["-rularr.server", server, "-rularr.autoplay", id, "-rularr.playbackProbe", "YES",
                                           "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
                    app.launch()
                    let probe = app.staticTexts["playback-probe"]
                    if probe.waitForExistence(timeout: 30) {
                        let deadline = Date().addingTimeInterval(45)
                        while Date() < deadline {
                            last = probe.label
                            let p = Probe(last)
                            if p.failed { break }
                            // a screenshot while the subtitle is on screen (first round)
                            if !shown, p.playing, p.t >= 1.0, !wantSub || p.cues > 0 {
                                // attachment names are cut at the first dot – keep the extension with a dash
                                if round == 1 { shot("c-\(variant)-" + label.replacingOccurrences(of: ".", with: "-").replacingOccurrences(of: " ", with: "_")) }
                                shown = true
                            }
                            if p.playing, p.t >= 3.0, p.hasVideo, p.audio, !wantSub || p.cues > 0 {
                                // subtitle sync: every test file's first cue starts at 0.5 s – it must show within 0.5 s
                                if wantSub, let first = p.firstCueTime, abs(first - 0.5) > 0.5 {
                                    last += " | OUT OF SYNC: first cue at \(first) s, should be 0.5 s"
                                    break
                                }
                                ok = true; break
                            }
                            // HEVC on a simulator without an HEVC decoder: no point waiting
                            if hevcCopy, p.fields["hevc"] == "no", Date() > deadline.addingTimeInterval(-35) { break }
                            usleep(700_000)
                        }
                    } else { last = "player never appeared" }
                    if ok || attempt == 2 || Probe(last).failed || last.contains("OUT OF SYNC")
                        || (hevcCopy && Probe(last).fields["hevc"] == "no") { break }
                    print("retrying \(label) after: \(last)")
                    app.terminate()
                }
                // what was on screen when it didn't pass (first round)
                if !ok && round == 1 { shot("c-\(variant)-FAIL-" + label.replacingOccurrences(of: ".", with: "-").replacingOccurrences(of: " ", with: "_")) }
                if !ok && hevcCopy && Probe(last).fields["hevc"] == "no" {
                    // the simulator has no HEVC decoder (every Apple TV 4K has one) – not the app's fault
                    print("skipped (simulator can't decode HEVC): \(label)")
                } else if !ok {
                    failures.append("round \(round) \(label): \(last)")
                    XCTFail("round \(round) \(label): \(last)")
                }
                app.terminate()
            }
        }
        print("codec playback: \(failures.count) failed of \(cases.count * rounds)")
    }
}


extension ScreensTests {
    /// Search, open a result, go back – and get back to the search field for a new search (it used to get stuck)
    func testSearchAgain() {
        let server = ProcessInfo.processInfo.environment["MOCK_URL"] ?? "http://127.0.0.1:8585"
        launch(language: "en")
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 60), "not signed in")
        app.terminate()
        app.launchArguments = ["-rularr.server", server, "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-rularr.searchQuery", "Fjord"]
        app.launch()
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 30), "not signed in after restart")
        select(tab("Search"), "Search tab")
        XCTAssertTrue(app.buttons["poster-s1"].waitForExistence(timeout: 15), "no search results")
        sleep(2)
        shot("17-search-results")
        select(app.buttons["poster-s1"], "a search result")
        XCTAssertTrue(app.buttons["detail-play"].waitForExistence(timeout: 15), "title page didn't open")
        shot("18-search-title")
        remote.press(.menu); sleep(2)
        shot("19-search-back")
        // back on the results: the search field must be reachable again (swipe up), for a new search
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.exists, "search field gone after going back")
        var reached = field.hasFocus
        for _ in 0..<8 where !reached { remote.press(.up); usleep(600_000); reached = field.hasFocus || app.keyboards.firstMatch.exists }
        shot("20-search-field-again")
        XCTAssertTrue(reached, "can't get back to the search field after opening a title")
    }
}

extension ScreensTests {
    /// Sign in, restart the app: it must still be signed in (the mock sets the same cookie as the real Rularr –
    /// persistent, SameSite=Lax). If not, the app says why (keychain, cookie, server answer).
    func testStaysSignedIn() {
        launch(language: "en")
        XCTAssertTrue(app.staticTexts["482913"].waitForExistence(timeout: 30), "sign-in code not shown")
        XCTAssertTrue(app.tabBars.firstMatch.waitForExistence(timeout: 40), "sign-in didn't complete")
        sleep(2)
        app.terminate()

        let server = ProcessInfo.processInfo.environment["MOCK_URL"] ?? "http://127.0.0.1:8585"
        app.launchArguments = ["-rularr.server", server, "-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-rularr.liveCases", "YES"]
        app.launch()
        if app.tabBars.firstMatch.waitForExistence(timeout: 20) { shot("16-still-signed-in"); return }
        let why = app.staticTexts["live-cases"]
        let reason = why.waitForExistence(timeout: 10) ? why.label : "(no reason shown)"
        shot("16-signed-out-after-restart")
        print("SIGNED OUT AFTER RESTART: \(reason)")
        XCTFail("not signed in after a restart: \(reason)")
    }
}

extension ScreensTests {
    /// Against a real Rularr (LIVE_URL): sign in with a TV code (approved once on the phone – the session is kept),
    /// let the app pick titles covering as many formats as possible, and play each a minute in, with a subtitle.
    /// Nothing is reported to Jellyfin (no Continue watching), and the 4K profile is pinned so the server only remuxes.
    func testLive() throws {
        let env = ProcessInfo.processInfo.environment
        guard let live = env["LIVE_URL"], !live.isEmpty else { throw XCTSkip("LIVE_URL not set") }
        var base = ["-rularr.server", live, "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                    "-rularr.noReporting", "YES", "-rularr.profile", env["LIVE_PROFILE"] ?? "4k"]
        if let title = env["LIVE_TITLE"], !title.isEmpty { base += ["-rularr.liveTitle", title] }

        // 1. signed in? otherwise show the code and wait for the phone
        app.launchArguments = base
        app.launch()
        let home = app.tabBars.firstMatch
        if !home.waitForExistence(timeout: 20) {
            let code = app.staticTexts.matching(NSPredicate(format: "label MATCHES '^[0-9]{6}$'")).firstMatch
            if code.waitForExistence(timeout: 30) {
                print("PAIR CODE: \(code.label) – approve it in Rularr on the phone: user menu → Sign in on TV")
                shot("L00-pair-code")
            }
            XCTAssertTrue(home.waitForExistence(timeout: 600), "not signed in (code not approved within 10 minutes)")
        }
        app.terminate()

        // 2. the titles
        app.launchArguments = base + ["-rularr.liveCases", "YES"]
        app.launch()
        let casesText = app.staticTexts["live-cases"]
        var json = ""
        let until = Date().addingTimeInterval(120)
        while Date() < until {
            if casesText.exists { json = casesText.label; if json.hasPrefix("[") || json.hasPrefix("error") { break } }
            sleep(2)
        }
        app.terminate()
        guard let cases = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [[String: Any]], !cases.isEmpty else {
            app.launch()
            sleep(8)
            shot("L00-no-titles")
            print("SCREEN: " + app.debugDescription.prefix(3000).replacingOccurrences(of: "\n", with: " / "))
            XCTFail("no titles from the library: '\(json.prefix(200))'"); return
        }
        print("LIVE titles: \(cases.count)")

        // 3. play each
        let rounds = max(1, Int(env["LIVE_ROUNDS"] ?? "1") ?? 1)
        var failures = 0
        for round in 1...rounds {
            for (n, c) in cases.enumerated() {
                guard let id = c["id"] as? String else { continue }
                let label = c["label"] as? String ?? id
                let sub = c["sub"] as? Int ?? -1
                let start = c["start"] as? Int ?? 0
                let what = "\(label) [\(c["video"] ?? "") / \(c["audio"] ?? "")\(sub >= 0 ? " / sub \(c["subCodec"] ?? "")" : "")]"
                app.launchArguments = base + ["-rularr.autoplay", id, "-rularr.playbackProbe", "YES",
                                              "-rularr.autoplayStart", String(start), "-rularr.autoplaySubtitle", String(sub)]
                app.launch()
                let probe = app.staticTexts["playback-probe"]
                var last = "", ok = false, shown = false
                if probe.waitForExistence(timeout: 40) {
                    // real files: allow time for the server to start the stream, and for dialogue to come
                    let deadline = Date().addingTimeInterval(120)
                    while Date() < deadline {
                        last = probe.label
                        let p = Probe(last)
                        if p.failed { break }
                        let moved = p.t >= Double(start) + 5
                        let subOk = sub < 0 || p.cues > 0 || (c["subCodec"] as? String ?? "").lowercased().hasSuffix("pgssub") || ["dvdsub", "dvbsub"].contains((c["subCodec"] as? String ?? "").lowercased())
                        if !shown, p.playing, p.t >= Double(start) + 2, (sub < 0 || p.cues > 0) {
                            if round == 1 { shot(String(format: "L%02d-", n + 1) + label.replacingOccurrences(of: ".", with: "-").replacingOccurrences(of: " ", with: "_")) }
                            shown = true
                        }
                        if p.playing, moved, p.hasVideo, p.audio, subOk, p.t >= Double(start) + 20 { ok = true; break }
                        usleep(1_000_000)
                    }
                    if ok && !shown && round == 1 { shot(String(format: "L%02d-", n + 1) + label.replacingOccurrences(of: ".", with: "-").replacingOccurrences(of: " ", with: "_")) }
                } else { last = "player never appeared" }
                print("LIVE \(ok ? "OK  " : "FAIL") \(what): \(last)")
                if !ok { failures += 1; XCTFail("round \(round) \(what): \(last)") }
                app.terminate()
            }
        }
        print("live playback: \(failures) failed of \(cases.count * rounds)")
    }
}

/// "ready|t=3.2|video=640x360|audio=yes|cues=1|text=…|err=" from the app's playback probe
private struct Probe {
    var fields: [String: String] = [:]
    var status = ""
    init(_ s: String) {
        let parts = s.components(separatedBy: "|")
        status = parts.first ?? ""
        for p in parts.dropFirst() { let kv = p.split(separator: "=", maxSplits: 1).map(String.init); if kv.count == 2 { fields[kv[0]] = kv[1] } }
    }
    var playing: Bool { status == "ready" }
    var failed: Bool { status == "failed" }
    var t: Double { Double(fields["t"] ?? "") ?? 0 }
    var cues: Int { Int(fields["cues"] ?? "") ?? 0 }
    var audio: Bool { fields["audio"] == "yes" }
    var hasVideo: Bool { !(fields["video"] ?? "0x0").hasPrefix("0x") }
    /// when the first subtitle cue appeared (item time), from the app's cue log "0.52@text;…"
    var firstCueTime: Double? { (fields["cuelog"] ?? "").split(separator: ";").first.flatMap { Double($0.split(separator: "@").first ?? "") } }
}
