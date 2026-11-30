import XCTest

/// Walks through the app with the Siri Remote against the mock server (apple-tv/ci/mock-server.js) and attaches a
/// screenshot of every screen. Run by .github/workflows/tvos.yml; the screenshots end up as a build artifact.
final class ScreensTests: XCTestCase {
    let app = XCUIApplication()
    let remote = XCUIRemote.shared

    override func setUp() {
        continueAfterFailure = true
    }

    private func launch(language: String) {
        let server = ProcessInfo.processInfo.environment["MOCK_URL"] ?? "http://127.0.0.1:8585"
        // the server is preset (UserDefaults argument domain), so the app goes straight to the sign-in code
        app.launchArguments = ["-rularr.server", server, "-AppleLanguages", "(\(language))", "-AppleLocale", language == "sv" ? "sv_SE" : "en_US"]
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

    private func tab(_ index: Int) -> XCUIElement { app.tabBars.buttons.element(boundBy: index) }

    func testWalkthrough() {
        launch(language: "en")

        // 1. sign in with a code (the mock approves it after a few seconds)
        XCTAssertTrue(app.staticTexts["482913"].waitForExistence(timeout: 30), "sign-in code not shown")
        shot("01-sign-in-code")

        // 2. home
        XCTAssertTrue(app.staticTexts["Continue watching"].waitForExistence(timeout: 40), "home not shown")
        sleep(4)
        shot("02-home")
        focus(app.staticTexts["Salt and Static"].firstMatch)       // a title in the friend's row
        sleep(2)
        shot("03-home-rows")

        // 3. details: a title with seasons, cast and ratings
        select(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Fjord Station'")).firstMatch, "Fjord Station")
        XCTAssertTrue(app.staticTexts["Cast"].waitForExistence(timeout: 15), "details not shown")
        sleep(3)
        shot("04-details")
        focus(app.staticTexts["Alva Lindqvist"].firstMatch)
        sleep(2)
        shot("05-details-episodes-cast")
        remote.press(.menu); sleep(2)

        // 4. playback (resume from the hero banner)
        focus(app.staticTexts["Continue watching"].firstMatch)
        select(app.buttons["Resume"].firstMatch, "Resume")
        sleep(8)
        shot("06-player")
        sleep(4)
        shot("07-player-later")
        remote.press(.menu); sleep(2)
        if app.buttons["Resume"].exists == false { remote.press(.menu); sleep(2) }

        // 5. the other tabs
        for (i, name) in [(1, "08-library"), (2, "09-search"), (3, "10-discover"), (4, "11-settings")] {
            select(tab(i), name)
            sleep(4)
            shot(name)
        }
    }

    func testSwedish() {
        launch(language: "sv")
        XCTAssertTrue(app.staticTexts["Logga in med telefonen"].waitForExistence(timeout: 30), "Swedish sign-in not shown")
        XCTAssertTrue(app.staticTexts["Fortsätt titta"].waitForExistence(timeout: 40), "Swedish home not shown")
        sleep(4)
        shot("12-home-swedish")
    }
}
