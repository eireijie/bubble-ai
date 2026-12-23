import XCTest

/**
 * A long saved draft in the message box of a long chat, put through what made 0.1.17 hang and get killed
 * (0x8BADF00D in TextKit 2's caret walk and in the chat's lazy list): the keyboard, typing, going to the
 * background and back, light and dark, turning the phone. After each step the app must still answer.
 * Against WispUITests/Fixtures/hub.py --history 240. The keyboard steps need the on-screen keyboard.
 */
@MainActor
final class ComposerStressTests: XCTestCase {
  private let app = XCUIApplication()
  /** one paragraph of ~30k characters, then a few short lines */
  private let draft = String(repeating: "The venue has a step-free entrance, a room for thirty, and catering from next door. ", count: 360)
    + "\n\nLine one\nLine two\nEnd of the long draft"

  override func tearDown() {
    XCUIDevice.shared.orientation = .portrait
    XCUIDevice.shared.appearance = .light
    super.tearDown()
  }

  private func openChat() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let hub = envVar("HUB", in: environment), hub.hasPrefix("http"),
          let token = envVar("TOKEN", in: environment), !token.isEmpty, !token.hasPrefix("$(") else {
      throw XCTSkip("Set BUBBLE_HUB and BUBBLE_TOKEN, pointing at WispUITests/Fixtures/hub.py --history 240.")
    }
    continueAfterFailure = false
    app.launchEnvironment["BUBBLE_HUB"] = hub
    app.launchEnvironment["BUBBLE_TOKEN"] = token
    // the saved drafts (ComposerDrafts, JSON in UserDefaults), handed in as a launch argument: a plist <hex> value
    let drafts = try JSONSerialization.data(withJSONObject: ["c1": ["text": draft, "at": 0]])
    app.launchArguments += ["-wisp.drafts", "<" + drafts.map { String(format: "%02x", $0) }.joined() + ">"]
    app.launch()
    XCTAssertTrue(app.buttons["tab-chats"].waitForExistence(timeout: 30))
    app.buttons["tab-chats"].tap()
    let general = app.buttons.containing(NSPredicate(format: "label CONTAINS 'general'")).firstMatch
    XCTAssertTrue(general.waitForExistence(timeout: 10))
    general.tap()
  }

  private var field: XCUIElement { app.textViews["composer-field"] }

  /** The app is in front and answers: a query only returns once its main thread is idle. */
  private func assertAnswers(_ what: String) {
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "\(what): the app isn't in front")
    let start = Date()
    XCTAssertTrue(field.waitForExistence(timeout: 10), "\(what): the message box is gone")
    XCTAssertTrue(app.buttons["chat-back"].isHittable, "\(what): the chat doesn't answer")
    XCTAssertLessThan(Date().timeIntervalSince(start), 8, "\(what): the app took too long to answer")
  }

  func testALongDraftSurvivesTheKeyboardTheBackgroundAndTurning() throws {
    try openChat()
    XCTAssertTrue(field.waitForExistence(timeout: 15))
    XCTAssertTrue((field.value as? String ?? "").hasPrefix("The venue has a step-free entrance"), "the saved draft is in the box")
    // 8 lines at most: the box doesn't grow over the chat
    XCTAssertLessThan(field.frame.height, 200)
    assertAnswers("opened")

    field.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
    field.typeText(" and more")
    assertAnswers("typed")

    for round in 0..<3 {
      XCUIDevice.shared.press(.home)
      XCTAssertTrue(app.wait(for: .runningBackgroundSuspended, timeout: 15) || app.state == .runningBackground, "round \(round): went to the background")
      app.activate()
      assertAnswers("round \(round): back from the background")
    }

    for appearance: XCUIDevice.Appearance in [.dark, .light, .dark] {
      XCUIDevice.shared.appearance = appearance
      assertAnswers("appearance \(appearance.rawValue)")
    }

    XCUIDevice.shared.orientation = .landscapeLeft
    assertAnswers("landscape")
    XCUIDevice.shared.orientation = .portrait
    assertAnswers("portrait")

    // read back through the chat and come back, then the keyboard and the background once more
    for _ in 0..<8 { app.swipeDown(velocity: .fast) }
    for _ in 0..<12 { app.swipeUp(velocity: .fast) }
    field.tap()
    XCUIDevice.shared.press(.home)
    app.activate()
    assertAnswers("after reading back")
    XCTAssertTrue((field.value as? String ?? "").contains("and more"), "what was typed is still there")
  }

  /**
   * In a long draft, after emoji, "@no" still finds Nova and fills her in where the caret is (the tap puts it
   * somewhere in the middle of the draft), and typing carries on right after her: UTF-16 and Character counts agree.
   */
  func testAMentionAtTheEndOfALongDraft() throws {
    try openChat()
    XCTAssertTrue(field.waitForExistence(timeout: 15))
    field.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
    field.typeText(" 👨‍👩‍👧 ok @no")
    let picker = app.descendants(matching: .any)["mention-picker"]
    XCTAssertTrue(picker.waitForExistence(timeout: 5), "the mention list shows")
    app.buttons.containing(NSPredicate(format: "label CONTAINS 'Nova'")).firstMatch.tap()
    let filled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS '👨‍👩‍👧 ok @nova '"), object: field)
    XCTAssertEqual(XCTWaiter.wait(for: [filled], timeout: 5), .completed, "the handle replaced what was typed, at the caret: …\(String((field.value as? String ?? "").suffix(120)))")
    field.typeText("hi")
    let value = field.value as? String ?? ""
    XCTAssertTrue(value.contains("👨‍👩‍👧 ok @nova hi"), "typing carries on right after it")
    XCTAssertFalse(value.contains("@no@nova") || value.contains("@nova va"), "nothing typed was left behind")
    XCTAssertTrue(value.hasSuffix("End of the long draft"), "the rest of the draft is untouched")
    assertAnswers("after the mention")
  }
}
