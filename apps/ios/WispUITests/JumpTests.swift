import XCTest

/**
 * Scrolling a long chat of very uneven messages: the ↓ button, the keyboard, reading back. Against
 * WispUITests/Fixtures/hub.py --history 240 (testAfterTheKeyboard also with --history 14).
 * testWhileAReplyStreams needs --stream and BUBBLE_STREAM=1, testAThread needs --thread 240 and BUBBLE_THREAD=1,
 * testShowEarlierKeepsYourPlace needs --thread 40 --paged and BUBBLE_PAGED=1, testANewMessageScrollsIn needs --arrive
 * and BUBBLE_ARRIVE=1; each of those runs only with its switch.
 * xcodebuild hands BUBBLE_STREAM to the tests as TEST_RUNNER_BUBBLE_STREAM=1 (the others the same way).
 * The keyboard tests need the simulator's on-screen keyboard (no hardware keyboard connected).
 */
@MainActor
final class JumpTests: XCTestCase {
  private let app = XCUIApplication()
  private var jump: XCUIElement { app.buttons["chat-jump"] }
  private var newest: XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'This is the newest message'")).firstMatch }

  private func openChat(atEnd: Bool = true) throws {
    let environment = ProcessInfo.processInfo.environment
    guard let hub = envVar("HUB", in: environment), hub.hasPrefix("http"),
          let token = envVar("TOKEN", in: environment), !token.isEmpty, !token.hasPrefix("$(") else {
      throw XCTSkip("Set BUBBLE_HUB and BUBBLE_TOKEN, pointing at WispUITests/Fixtures/hub.py --history 240.")
    }
    continueAfterFailure = false
    app.launchEnvironment["BUBBLE_HUB"] = hub
    app.launchEnvironment["BUBBLE_TOKEN"] = token
    app.launch()
    XCTAssertTrue(app.buttons["tab-chats"].waitForExistence(timeout: 30))
    app.buttons["tab-chats"].tap()
    let general = app.buttons.containing(NSPredicate(format: "label CONTAINS 'general'")).firstMatch
    XCTAssertTrue(general.waitForExistence(timeout: 10))
    general.tap()
    if atEnd { XCTAssertTrue(newest.waitForExistence(timeout: 15), "the chat opens at its end") }
  }

  private func scrollUp(_ swipes: Int) {
    for _ in 0..<swipes { app.swipeDown(velocity: .fast) }
    XCTAssertTrue(jump.waitForExistence(timeout: 5), "scrolled up, the button shows")
  }

  private func assertAtEnd(_ what: String) {
    let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: jump)
    XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 4), .completed, "\(what): the button is still there, so the chat is not at its end")
    XCTAssertTrue(newest.isHittable, "\(what): the newest message is on screen")
  }

  /** Anywhere inside the circle counts, not only the drawn chevron. */
  func testATapAnywhereOnTheCircleJumps() throws {
    try openChat()
    for (name, x, y) in [("top", 0.5, 0.12), ("bottom", 0.5, 0.88), ("left", 0.12, 0.5), ("right", 0.88, 0.5), ("middle", 0.5, 0.5)] {
      scrollUp(3)
      jump.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).tap()
      assertAtEnd("tap at the \(name)")
    }
  }

  /** One tap reaches the end from far up, with every older message built on the way. */
  func testOneTapReachesTheEndFromFarUp() throws {
    try openChat()
    for swipes in [2, 6, 12] {
      scrollUp(swipes)
      jump.tap()
      assertAtEnd("after \(swipes) swipes")
    }
  }

  /**
   * Up, back to the end by hand, and up again. With a lazy list, replies of very uneven length could hang the app
   * for good here: SwiftUI re-estimating row heights in a loop.
   */
  func testScrollingUpAgainDoesNotHang() throws {
    try openChat()
    for _ in 0..<3 {
      scrollUp(3)
      for _ in 0..<6 { app.swipeUp(velocity: .fast) }
      assertAtEnd("swiped back by hand")
    }
  }

  /** The message box, a drag that puts the keyboard away, and the button still working (the lazy list hung here). */
  func testAfterTheKeyboard() throws {
    try openChat()
    try typeThenDragAway()
    XCTAssertTrue(jump.waitForExistence(timeout: 5))
    jump.tap()
    assertAtEnd("after the keyboard")
  }

  /** The keyboard comes up under the newest message, not over it; reading further up, the chat stays where it was. */
  func testTheKeyboardDoesNotCoverTheNewestMessage() throws {
    try openChat()
    try openKeyboard()
    sleep(1)
    XCTAssertTrue(newest.isHittable && newest.frame.maxY < app.keyboards.firstMatch.frame.minY, "the newest message is above the keyboard")
    // by hand, up and away from the end, then the message box again: nothing is pulled back to the end
    for _ in 0..<4 { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)), withVelocity: .fast, thenHoldForDuration: 0) }
    XCTAssertTrue(jump.waitForExistence(timeout: 5), "scrolled up")
    try openKeyboard()
    sleep(1)
    XCTAssertFalse(newest.exists && newest.isHittable, "still reading further up")
  }

  private func openKeyboard() throws {
    let field = app.textViews.firstMatch.exists ? app.textViews.firstMatch : app.textFields.firstMatch
    field.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
    try XCTSkipUnless(app.keyboards.firstMatch.frame.minY < app.windows.firstMatch.frame.maxY - 100, "No on-screen keyboard: a hardware keyboard is connected to this simulator.")
  }

  private func typeThenDragAway() throws {
    try openKeyboard()
    // a drag down the list scrolls it and takes the keyboard with it
    for _ in 0..<4 { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)), withVelocity: .fast, thenHoldForDuration: 0) }
  }

  /** The same in a long thread: it opens at its end, takes the keyboard, scrolls away and back. */
  func testAThread() throws {
    try XCTSkipUnless(envVar("THREAD") == "1", "Run hub.py with --thread 240 and set BUBBLE_THREAD=1.")
    try openChat()
    openThread()
    let reply = text("This is the newest reply")
    for _ in 0..<2 {
      try typeThenDragAway()
      for _ in 0..<8 { app.swipeUp(velocity: .fast) }
      XCTAssertTrue(reply.waitForExistence(timeout: 5) && reply.isHittable, "back at the newest reply")
    }
  }

  /** "Show earlier messages" adds them above: what you were reading stays where it was. In a chat and in a thread. */
  func testShowEarlierKeepsYourPlace() throws {
    try XCTSkipUnless(envVar("PAGED") == "1", "Run hub.py with --thread 40 --paged and set BUBBLE_PAGED=1.")
    try openChat()
    // --history 240 pages as 80 and then 60s: the oldest of the first page is message 160
    showEarlier(keeping: "Message 160:")
    jump.tap()
    assertAtEnd("after loading earlier")
  }

  /** The same in a thread of 80 pages or more: run hub.py with --thread 140 --paged and set BUBBLE_PAGED_THREAD=1. */
  func testShowEarlierKeepsYourPlaceInAThread() throws {
    try XCTSkipUnless(envVar("PAGED_THREAD") == "1", "Run hub.py with --thread 140 --paged and set BUBBLE_PAGED_THREAD=1.")
    try openChat()
    openThread()
    // --thread 140 pages as 80 (replies 60 to 139) and then the rest
    showEarlier(keeping: "Reply 60:")
  }

  private func showEarlier(keeping marker: String) {
    let more = app.buttons["Show earlier messages"]
    for _ in 0..<60 where !(more.exists && more.isHittable) { app.swipeDown(velocity: .fast) }
    XCTAssertTrue(more.isHittable, "scrolled back to the button")
    // let the fling and the bounce finish
    sleep(2)
    let kept = text(marker)
    let before = kept.frame.minY
    more.tap()
    sleep(2)
    XCTAssertEqual(kept.frame.minY, before, accuracy: 2, "what was on screen stayed put")
  }

  private func text(_ words: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
  }

  private func openThread() {
    let link = app.buttons.matching(NSPredicate(format: "label CONTAINS 'replies'")).firstMatch
    XCTAssertTrue(link.waitForExistence(timeout: 10))
    link.tap()
    XCTAssertTrue(text("This is the newest reply").waitForExistence(timeout: 15), "the thread opens at its end")
  }

  /** A search result from far back is built, scrolled to and on screen. */
  func testJumpingToASearchResult() throws {
    try openChat()
    app.buttons["chat-more"].tap()
    app.buttons["Search in chat"].tap()
    let box = app.textFields["chat-search"]
    XCTAssertTrue(box.waitForExistence(timeout: 5))
    box.tap()
    box.typeText("Message 12:")
    let result = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Message 12:'")).firstMatch
    XCTAssertTrue(result.waitForExistence(timeout: 5))
    result.tap()
    // the sheet's own result matches too until it has gone
    XCTAssertTrue(box.waitForNonExistence(timeout: 5))
    sleep(1)
    let found = text("Message 12:")
    XCTAssertTrue(found.waitForExistence(timeout: 8) && found.isHittable, "the message is on screen")
    XCTAssertTrue(jump.waitForExistence(timeout: 5))
    jump.tap()
    assertAtEnd("after a search result")
  }

  func testWhileAReplyStreams() throws {
    try XCTSkipUnless(envVar("STREAM") == "1", "Run hub.py with --stream and set BUBBLE_STREAM=1.")
    try openChat(atEnd: false)
    let said = NSPredicate(format: "label CONTAINS 'Still writing'")
    let writing = app.descendants(matching: .any).matching(said).firstMatch
    XCTAssertTrue(writing.waitForExistence(timeout: 15))
    for round in 0..<3 {
      scrollUp(3)
      jump.tap()
      // only that it lands: in a reply this long the list's height estimates can end the following again
      XCTAssertTrue(writing.waitForExistence(timeout: 4), "round \(round): the reply being written is there")
      // the reply is several elements, the early ones far above: any of them on screen will do
      let window = app.windows.firstMatch.frame
      XCTAssertTrue(app.descendants(matching: .any).matching(said).allElementsBoundByIndex.contains { $0.frame.intersects(window) }, "round \(round): and on screen")
    }
  }

  /** Scrolled up and back down by hand while a reply is written: the chat keeps up with it again. */
  func testBackAtTheEndByHandFollowsTheReplyAgain() throws {
    try XCTSkipUnless(envVar("STREAM") == "1", "Run hub.py with --stream and set BUBBLE_STREAM=1.")
    try openChat(atEnd: false)
    XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Still writing'")).firstMatch.waitForExistence(timeout: 15))
    scrollUp(2)
    for _ in 0..<12 where jump.exists { app.swipeUp(velocity: .fast) }
    app.swipeUp(velocity: .fast)
    app.swipeUp(velocity: .fast)
    assertGone(jump)
    // left behind, the growing reply would push the end away and bring the button back
    XCTAssertFalse(jump.waitForExistence(timeout: 12), "the chat stays with the reply")
  }

  /** A new message lands at the end, whether you're there or reading back. */
  func testANewMessageScrollsIn() throws {
    try XCTSkipUnless(envVar("ARRIVE") == "1", "Run hub.py with --arrive and set BUBBLE_ARRIVE=1.")
    try openChat(atEnd: false)
    XCTAssertTrue(text("Arrived 1").waitForExistence(timeout: 20))
    sleep(1)
    XCTAssertTrue(text("Arrived 1").isHittable, "at the end: it's on screen")
    scrollUp(3)
    XCTAssertTrue(text("Arrived 2").waitForExistence(timeout: 20))
    assertGone(jump)
    XCTAssertTrue(text("Arrived 2").isHittable, "and the chat went to it")
  }

  /** After reading far back and returning by hand, a new message still lands at the end. */
  func testANewMessageAfterReadingBack() throws {
    try XCTSkipUnless(envVar("ARRIVE") == "long", "Run hub.py with --history 240 --arrive --every 40 and set BUBBLE_ARRIVE=long.")
    try openChat(atEnd: false)
    XCTAssertTrue(newest.waitForExistence(timeout: 10))
    scrollUp(8)
    for _ in 0..<16 { app.swipeUp(velocity: .fast) }
    for i in 1...6 where !text("Arrived \(i)").exists {
      XCTAssertTrue(text("Arrived \(i)").waitForExistence(timeout: 45))
      sleep(1)
      XCTAssertTrue(text("Arrived \(i)").isHittable, "message \(i) is on screen")
      assertGone(jump)
      return
    }
    XCTFail("every message had arrived before the chat was back at its end")
  }

  private func assertGone(_ element: XCUIElement) {
    let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
    XCTAssertEqual(XCTWaiter.wait(for: [gone], timeout: 5), .completed)
  }

  /** Press and hold opens the menu over the message where it is, and a drag from the left edge goes back. */
  func testHoldAndSwipeBack() throws {
    try openChat()
    // scroll away and back a little, so the row's place on screen isn't the one it was laid out at
    scrollUp(3)
    jump.tap()
    assertAtEnd("before holding")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6)), withVelocity: .slow, thenHoldForDuration: 0.3)
    sleep(2)
    let bubble = text("Message 237:")
    let before = bubble.frame
    bubble.press(forDuration: 0.8)
    XCTAssertTrue(app.buttons["Copy"].waitForExistence(timeout: 5), "the menu opened")
    sleep(2)
    let lifted = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Message 237:'")).allElementsBoundByIndex.map(\.frame)
    XCTAssertTrue(lifted.contains { abs($0.minY - before.minY) < 12 && abs($0.minX - before.minX) < 12 }, "it lifts where it is: \(before) \(lifted)")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.07)).tap()
    assertGone(app.buttons["Copy"])
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.5)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)), withVelocity: .fast, thenHoldForDuration: 0)
    XCTAssertTrue(app.buttons["tab-chats"].waitForExistence(timeout: 5), "swiped back to the chats")
  }

  func testTwoQuickTaps() throws {
    try openChat()
    scrollUp(8)
    let middle = jump.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    middle.doubleTap()
    assertAtEnd("two quick taps")
  }
}
