import XCTest

/// iPhone/iPad: signs in with a password against the mock server (apple-tv/ci/mock-server.js), goes through the tabs, a
/// title's page, a network page and back, and starts playback – a screenshot of every screen. Run by
/// .github/workflows/tvos.yml on an iPhone and an iPad simulator; the screenshots end up as a build artifact.
final class AppTests: XCTestCase {
    let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = true
    }

    private func launch(language: String = "en") {
        let server = ProcessInfo.processInfo.environment["MOCK_URL"] ?? "http://127.0.0.1:8585"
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

    /// A tab: in the tab bar on iPhone, in the tab bar or sidebar on iPad
    private func tab(_ name: String) -> XCUIElement {
        let inBar = app.tabBars.buttons[name].firstMatch
        return inBar.exists ? inBar : app.buttons[name].firstMatch
    }

    /// Back: in the navigation bar on most screens; iPhone Duo's inner display puts it in the column beside the
    /// status items instead (no navigation bar), so look for the button itself, and as a last resort swipe back
    private func goBack() {
        let inBar = app.navigationBars.buttons.firstMatch
        if inBar.exists && inBar.isHittable { inBar.tap(); return }
        let back = app.buttons.matching(NSPredicate(format: "identifier == 'BackButton' OR label == 'Back'")).firstMatch
        if back.exists && back.isHittable { back.tap(); return }
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
    }

    /// iOS's own prompts on top of the app – "Save Password?" after a password sign-in (newer simulators show it)
    /// belongs to the system, not the app: dismiss it wherever it is
    private func dismissSystemPrompts(for seconds: Int = 6, until done: () -> Bool = { false }) {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for _ in 0..<seconds {
            for host in [app, springboard] {
                for label in ["Not Now", "Inte nu"] {
                    let b = host.buttons[label].firstMatch
                    if b.exists && b.isHittable { b.tap(); sleep(1) }
                }
            }
            if done() { return }
            sleep(1)
        }
    }

    func testWalkthrough() {
        launch()

        // 1. sign in with a password (the default on iPhone/iPad – no code to approve on "the phone")
        let user = app.textFields["sign-in-username"]
        // a cold simulator sometimes misses the very first answer from the mock server ("Can't reach Rularr")
        for _ in 0..<3 where !user.waitForExistence(timeout: 20) {
            let retry = app.buttons["Try again"].firstMatch
            if retry.exists { retry.tap() } else { break }
        }
        XCTAssertTrue(user.waitForExistence(timeout: 15), "password sign-in not shown")
        shot("01-sign-in")
        user.tap(); user.typeText("demo")
        let pass = app.secureTextFields["sign-in-password"]
        pass.tap(); pass.typeText("demo")
        app.buttons["sign-in-button"].tap()
        dismissSystemPrompts(for: 8) { [app] in app.staticTexts["Continue watching"].exists && !app.buttons["Not Now"].exists }

        // 2. home: banner, rows, the server's "Popular on …" rows
        XCTAssertTrue(app.staticTexts["Continue watching"].waitForExistence(timeout: 40), "home not shown")
        sleep(3)
        dismissSystemPrompts(for: 3)       // the prompt can come a moment after home appears
        shot("02-home")
        for _ in 0..<6 where !app.staticTexts["Popular on Fjord+"].exists { app.swipeUp(); sleep(1) }
        XCTAssertTrue(app.staticTexts["Popular on Fjord+"].exists, "streaming-service rows missing")
        shot("03-home-services")
        for _ in 0..<6 { app.swipeDown() }
        sleep(3)            // a tap on a page that's still scrolling only stops the scroll

        // 3. a title's page
        let info = app.buttons["hero-info"]
        XCTAssertTrue(info.waitForExistence(timeout: 10), "banner's More info missing")
        info.tap()
        if !app.buttons["detail-play"].waitForExistence(timeout: 5) { info.tap() }
        XCTAssertTrue(app.buttons["detail-play"].waitForExistence(timeout: 15), "details not shown")
        sleep(3)
        shot("04-details")
        goBack(); sleep(2)

        // 4. playback, with the touch controls (close, audio/subtitles)
        app.buttons["hero-play"].tap()
        sleep(8)
        shot("05-player")
        // the mock server's intro covers the start: "Skip intro" is over the picture
        XCTAssertTrue(app.buttons["player-skip"].waitForExistence(timeout: 10), "no Skip intro button")
        app.tap(); sleep(1)
        shot("05b-player-controls")
        // the player's own ✕ (no second one of ours any more); the controls fade, so bring them back if needed
        let close = app.buttons.matching(NSPredicate(format: "label IN {'Close', 'Done'}")).firstMatch
        if close.waitForExistence(timeout: 5) {
            if !close.isHittable { app.tap(); sleep(1) }
            close.tap()
        } else { XCTFail("no way out of the player") }
        sleep(2)
        XCTAssertTrue(tab("Library").waitForExistence(timeout: 10), "the player's ✕ didn't close the player")

        // 5. the other tabs; Discover: a network page and back
        // Search last: on iOS 26 the tab bar folds into one button next to the search field while Search is open
        for (t, name) in [("Library", "06-library"), ("Discover", "08-discover"), ("Settings", "09-settings"), ("Search", "07-search")] {
            let b = tab(t)
            XCTAssertTrue(b.waitForExistence(timeout: 10), "\(t) tab missing")
            b.tap(); sleep(3)
            shot(name)
            if t == "Discover" {
                let network = app.buttons["browse-network-0"]
                for _ in 0..<8 where !(network.exists && network.isHittable) { app.swipeUp(); sleep(1) }
                sleep(2)
                XCTAssertTrue(network.exists, "no networks to browse")
                network.tap(); sleep(3)
                shot("08b-network")
                goBack(); sleep(2)
                XCTAssertTrue(network.waitForExistence(timeout: 10), "back from a network page didn't return to Discover")
                // a series with season 1 already requested: the other seasons can still be requested
                let series = app.buttons["seerr-503"].firstMatch
                for _ in 0..<6 where !(series.exists && series.isHittable) { app.swipeDown(); sleep(1) }
                if series.waitForExistence(timeout: 10) {
                    series.tap(); sleep(3)
                    shot("08c-series-more-seasons")
                    XCTAssertTrue(app.buttons["seerr-request"].waitForExistence(timeout: 10), "no Request button on a partly requested series")
                    XCTAssertTrue(app.buttons["Season 2"].exists, "season 2 not offered")
                    XCTAssertFalse(app.buttons["Season 1"].exists, "season 1 (already requested) offered again")
                    goBack(); sleep(2)
                } else { XCTFail("series card seerr-503 not found on Discover") }
            }
        }
    }

    /// Against the real Rularr (LIVE_URL, set by the Mac worker's --live jobs): sign in with a code approved in Rularr
    /// ("Sign in on TV"), let the app pick a handful of real titles (LiveCases.swift: different video/audio/subtitle
    /// formats), play each for 20 s and check picture, sound, the clock and subtitles. Nothing is reported to
    /// Jellyfin (-rularr.noReporting), so nothing lands in Continue watching.
    func testLive() throws {
        let env = ProcessInfo.processInfo.environment
        guard let live = env["LIVE_URL"], !live.isEmpty else { throw XCTSkip("LIVE_URL not set") }
        var base = ["-rularr.server", live, "-rularr.codeSignIn", "YES", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                    "-rularr.noReporting", "YES"]
        if let p = env["LIVE_PROFILE"], !p.isEmpty { base += ["-rularr.profile", p] }
        if let title = env["LIVE_TITLE"], !title.isEmpty { base += ["-rularr.liveTitle", title] }

        // 1. signed in? otherwise show the code and wait for it to be approved
        app.launchArguments = base
        app.launch()
        if !tab("Library").waitForExistence(timeout: 20) {
            let code = app.staticTexts.matching(NSPredicate(format: "label MATCHES '^[0-9]{6}$'")).firstMatch
            if code.waitForExistence(timeout: 30) {
                print("PAIR CODE: \(code.label) – approve it in Rularr: user menu → Sign in on TV")
                shot("L00-pair-code")
            }
            XCTAssertTrue(tab("Library").waitForExistence(timeout: 600), "not signed in (code not approved within 10 minutes)")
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
            XCTFail("no titles from the library: '\(json.prefix(200))'"); return
        }
        print("LIVE titles: \(cases.count)")

        // 3. play each
        var failures = 0
        for (n, c) in cases.enumerated() {
            guard let id = c["id"] as? String else { continue }
            let label = c["label"] as? String ?? id
            let sub = c["sub"] as? Int ?? -1
            let start = c["start"] as? Int ?? 0
            let subCodec = (c["subCodec"] as? String ?? "").lowercased()
            let what = "\(label) [\(c["video"] ?? "") / \(c["audio"] ?? "")\(sub >= 0 ? " / sub \(subCodec)" : "")]"
            app.launchArguments = base + ["-rularr.autoplay", id, "-rularr.playbackProbe", "YES",
                                          "-rularr.autoplayStart", String(start), "-rularr.autoplaySubtitle", String(sub)]
            app.launch()
            let probe = app.staticTexts["playback-probe"]
            var last = "", ok = false, shown = false
            if probe.waitForExistence(timeout: 40) {
                let deadline = Date().addingTimeInterval(120)
                while Date() < deadline {
                    last = probe.label
                    let p = Probe(last)
                    if p.failed { break }
                    // image subtitles are burned into the picture – no text cues to count
                    let subOk = sub < 0 || p.cues > 0 || ["pgssub", "dvdsub", "dvbsub"].contains(subCodec)
                    if !shown, p.playing, p.t >= Double(start) + 2, sub < 0 || p.cues > 0 {
                        shot(String(format: "L%02d-", n + 1) + label.replacingOccurrences(of: ".", with: "-").replacingOccurrences(of: " ", with: "_"))
                        shown = true
                    }
                    if p.playing, p.hasVideo, p.audio, subOk, p.t >= Double(start) + 20 { ok = true; break }
                    sleep(1)
                }
                if ok && !shown { shot(String(format: "L%02d-", n + 1) + label.replacingOccurrences(of: ".", with: "-").replacingOccurrences(of: " ", with: "_")) }
            } else { last = "player never appeared" }
            print("LIVE \(ok ? "OK  " : "FAIL") \(what): \(last)")
            if !ok { failures += 1; XCTFail("\(what): \(last)") }
            app.terminate()
        }
        print("live playback: \(failures) failed of \(cases.count)")
    }
}
