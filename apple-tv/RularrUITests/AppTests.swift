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

    func testWalkthrough() {
        launch()

        // 1. sign in with a password (the default on iPhone/iPad – no code to approve on "the phone")
        let user = app.textFields["sign-in-username"]
        XCTAssertTrue(user.waitForExistence(timeout: 30), "password sign-in not shown")
        shot("01-sign-in")
        user.tap(); user.typeText("demo")
        let pass = app.secureTextFields["sign-in-password"]
        pass.tap(); pass.typeText("demo")
        app.buttons["sign-in-button"].tap()

        // 2. home: banner, rows, the server's "Popular on …" rows
        XCTAssertTrue(app.staticTexts["Continue watching"].waitForExistence(timeout: 40), "home not shown")
        sleep(3)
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
            }
        }
    }
}
