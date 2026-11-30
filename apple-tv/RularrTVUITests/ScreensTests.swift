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
}
