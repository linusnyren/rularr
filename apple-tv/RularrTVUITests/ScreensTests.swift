import XCTest

/// Walks through the app with the Siri Remote against the mock server (apple-tv/ci/mock-server.js) and attaches a
/// screenshot of every screen. Run by .github/workflows/tvos.yml; the screenshots end up as a build artifact.
final class ScreensTests: XCTestCase {
    let app = XCUIApplication()
    let remote = XCUIRemote.shared

    override func setUp() {
        continueAfterFailure = true
        let server = ProcessInfo.processInfo.environment["MOCK_URL"] ?? "http://127.0.0.1:8585"
        // the server is preset (UserDefaults argument domain), so the app goes straight to the sign-in code
        app.launchArguments = ["-rularr.server", server, "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
    }

    private func shot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func press(_ b: XCUIRemote.Button, _ times: Int = 1, wait: UInt32 = 1) {
        for _ in 0..<times { remote.press(b); sleep(wait) }
    }

    func testWalkthrough() {
        app.launch()

        // 1. sign in with a code (the mock approves it after a few seconds)
        XCTAssertTrue(app.staticTexts["482913"].waitForExistence(timeout: 30), "sign-in code not shown")
        shot("01-sign-in-code")

        // 2. home
        XCTAssertTrue(app.staticTexts["Continue watching"].waitForExistence(timeout: 40), "home not shown")
        sleep(4)
        shot("02-home")
        press(.down, 2, wait: 2)
        shot("03-home-rows")
        press(.down, 2, wait: 2)
        shot("04-home-friends")
        press(.up, 4, wait: 1)

        // 3. details: hero → More info
        press(.right)
        press(.select, wait: 4)
        shot("05-details")
        press(.down, 2, wait: 2)
        shot("06-details-cast")
        press(.menu, wait: 3)

        // 4. playback from the hero (resume)
        press(.left)
        press(.select, wait: 6)
        shot("07-player")
        sleep(5)
        shot("08-player-subtitles")
        press(.menu, wait: 2)
        press(.menu, wait: 3)

        // 5. the other tabs
        press(.up, 3)
        press(.right, wait: 4)
        shot("09-library")
        press(.right, wait: 3)
        shot("10-search")
        press(.right, wait: 4)
        shot("11-discover")
        press(.right, wait: 3)
        shot("12-settings")
    }
}
