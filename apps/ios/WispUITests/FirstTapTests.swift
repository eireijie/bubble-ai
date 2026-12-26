import XCTest

/** The first tap after the app opens does what it says: your picture opens your settings. Against hub.py --quiet. */
@MainActor
final class FirstTapTests: XCTestCase {
  private let app = XCUIApplication()

  private func open(after wait: TimeInterval) throws {
    guard let hub = envVar("HUB"), hub.hasPrefix("http"), let token = envVar("TOKEN"), !token.isEmpty else { throw XCTSkip("Set BUBBLE_HUB and BUBBLE_TOKEN, pointing at WispUITests/Fixtures/hub.py --quiet.") }
    app.launchEnvironment["BUBBLE_HUB"] = hub
    app.launchEnvironment["BUBBLE_TOKEN"] = token
    app.launch()
    let picture = app.buttons["home-initials"]
    XCTAssertTrue(picture.waitForExistence(timeout: 30))
    Thread.sleep(forTimeInterval: wait)
    // by place, as a finger does
    picture.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    XCTAssertTrue(app.buttons["profile-settings-you"].waitForExistence(timeout: 5), "one tap, \(wait) s after it showed")
    app.terminate()
  }

  func testAsSoonAsItShows() throws { for _ in 0..<3 { try open(after: 0) } }
  func testAMomentLater() throws { for _ in 0..<3 { try open(after: 1.5) } }
}
