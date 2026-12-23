import XCTest

/**
 * What killed 0.1.17 on a phone (four 0x8BADF00D reports in six minutes on 2026-12-22): a long chat froze, and iOS
 * ended the app once it was left. The simulator has no watchdog, so the app times its own main thread (HangMeter)
 * and these fail on a stall. Against WispUITests/Fixtures/hub.py --history 240 --real, and with --stream too and
 * BUBBLE_STREAM=1 (as TEST_RUNNER_BUBBLE_STREAM=1) for the ones with a reply being written.
 */
@MainActor
final class FreezeTests: XCTestCase {
  private let app = XCUIApplication()
  private var hub = ""
  /** iOS gives an app 10 seconds to answer when it's left. Some of this is the test itself: each question it asks, and the first keyboard, takes a second or more of the app's main thread (ChatOpenTests measures without it) */
  private let limit = 5000
  private let draft = String(repeating: "The venue has a step-free entrance, a room for thirty, and catering from next door. 👩‍💻 ", count: 700)

  private func open(draft: String? = nil) throws {
    let environment = ProcessInfo.processInfo.environment
    guard let hub = envVar("HUB", in: environment), hub.hasPrefix("http"),
          let token = envVar("TOKEN", in: environment), !token.isEmpty, !token.hasPrefix("$(") else {
      throw XCTSkip("Set BUBBLE_HUB and BUBBLE_TOKEN, pointing at WispUITests/Fixtures/hub.py --history 240 --real.")
    }
    self.hub = hub
    continueAfterFailure = false
    app.launchEnvironment = ["BUBBLE_HUB": hub, "BUBBLE_TOKEN": token, "BUBBLE_HANGS": "1"]
    if let draft {
      let drafts = try JSONSerialization.data(withJSONObject: ["c1": ["text": draft, "at": 0]])
      app.launchArguments += ["-wisp.drafts", "<" + drafts.map { String(format: "%02x", $0) }.joined() + ">"]
    }
    app.launch()
    XCTAssertTrue(app.buttons["tab-chats"].waitForExistence(timeout: 30))
    _ = worst()
    app.buttons["tab-chats"].tap()
    let general = app.buttons.containing(NSPredicate(format: "label CONTAINS 'general'")).firstMatch
    XCTAssertTrue(general.waitForExistence(timeout: 10))
    general.tap()
    // hands off while it opens: every question a test asks reads the whole screen on the app's main thread
    sleep(5)
    assertNoFreeze("opened the chat")
    XCTAssertTrue(field.waitForExistence(timeout: 20))
    // the rest is worth knowing even if one step fails
    continueAfterFailure = true
    _ = worst()
  }

  private var field: XCUIElement { app.descendants(matching: .any)["composer-field"] }

  /** The longest the main thread went without answering since last asked, in milliseconds. */
  private func worst() -> Int {
    let done = expectation(description: "asked the hub")
    let box = Box()
    URLSession.shared.dataTask(with: URL(string: hub + "/hang")!) { data, _, _ in
      box.worst = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Int] }?["worst"] ?? -1
      done.fulfill()
    }.resume()
    wait(for: [done], timeout: 10)
    return box.worst
  }
  private final class Box: @unchecked Sendable { var worst = -1 }

  private func assertNoFreeze(_ what: String) {
    let ms = worst()
    print("FREEZE \(what): \(ms) ms")
    XCTAssertGreaterThanOrEqual(ms, 0, "\(what): the hub didn't answer")
    XCTAssertLessThan(ms, limit, "\(what): the app didn't answer for \(ms) ms")
    XCTAssertEqual(app.state, .runningForeground, "\(what): the app is gone")
    _ = worst()
  }

  /** Leaves the app and comes back, as in the reports. */
  private func leaveAndComeBack(_ times: Int) {
    for i in 0..<times {
      XCUIDevice.shared.press(.home)
      if i % 2 == 0 { usleep(1_500_000) }
      app.activate()
      XCTAssertTrue(app.wait(for: .runningForeground, timeout: 15))
    }
  }

  func testOpeningTypingAndLeaving() throws {
    try open(draft: draft)
    field.tap()
    field.typeText("and one more thing")
    assertNoFreeze("typed into the long draft")
    leaveAndComeBack(8)
    assertNoFreeze("left and came back 8 times")
    XCUIDevice.shared.orientation = .landscapeLeft
    XCUIDevice.shared.press(.home)
    app.activate()
    XCUIDevice.shared.orientation = .portrait
    assertNoFreeze("turned, left and came back")
  }

  func testReadingBackThenLeaving() throws {
    try open()
    for _ in 0..<25 { app.swipeDown(velocity: .fast) }
    assertNoFreeze("read far back")
    leaveAndComeBack(4)
    assertNoFreeze("left and came back while reading back")
    field.tap()
    field.typeText("hello")
    assertNoFreeze("typed while reading back")
    for _ in 0..<30 { app.swipeUp(velocity: .fast) }
    leaveAndComeBack(4)
    assertNoFreeze("back at the end, left and came back")
    app.buttons["chat-back"].tap()
    let general = app.buttons.containing(NSPredicate(format: "label CONTAINS 'general'")).firstMatch
    for _ in 0..<5 {
      XCTAssertTrue(general.waitForExistence(timeout: 10))
      general.tap()
      XCTAssertTrue(app.buttons["chat-back"].waitForExistence(timeout: 10))
      app.buttons["chat-back"].tap()
    }
    XCTAssertTrue(general.waitForExistence(timeout: 10))
    assertNoFreeze("in and out of the chat")
  }

  func testLeavingWhileAReplyIsWritten() throws {
    try XCTSkipUnless(envVar("STREAM") == "1", "Run hub.py with --stream and set BUBBLE_STREAM=1.")
    try open(draft: draft)
    field.tap()
    field.typeText("typing while it writes")
    assertNoFreeze("typed while it writes")
    for _ in 0..<4 { app.swipeDown(velocity: .fast) }
    leaveAndComeBack(10)
    assertNoFreeze("left and came back 10 times while it writes")
    for _ in 0..<6 { app.swipeUp(velocity: .fast) }
    sleep(20)
    assertNoFreeze("20 seconds of following it")
  }
}
