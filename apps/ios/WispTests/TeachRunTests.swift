import XCTest
@testable import Wisp

/** A phone sends a whole line at once: what's asked about its box has to be answered before it goes. */
@MainActor
final class TeachRunTests: XCTestCase {
  /** the computer: which box has the focus, and answers that take a moment */
  private final class Desk { var box = TeachBox(secret: true, role: "textbox", name: "Password", url: "https://shop.test/in"); var slow = 60; var log: [String] = [] }
  private let desk = Desk()

  private func started(patience: Double = 4) -> TeachRun {
    let desk = desk
    return TeachRun(TeachSources(focused: {
      let now = desk.box
      try await Task.sleep(for: .milliseconds(desk.slow))
      desk.log.append("said")
      return now
    }, inspect: { _, _ in
      try await Task.sleep(for: .milliseconds(desk.slow))
      desk.log.append("looked")
      return PageElement(url: "https://shop.test/in", role: "button", name: "Sign in")
    }, picture: { Data([1]) }, size: { ScreenSize(width: 100, height: 100) }), patience: patience)
  }

  func testAnOrdinaryWordInAPasswordBoxIsntKeptEvenWithEnterRightBehindIt() async throws {
    let r = started()
    _ = await r.beforeTyping("sunshine")
    desk.log.append("typed")
    XCTAssertEqual(desk.log, ["said", "typed"])
    // Enter leaves the box: whatever is asked from here on is about the next page
    _ = await r.before(ScreenInput(kind: .key, keys: "Enter"))
    desk.box = TeachBox(role: "document", url: "https://shop.test/home")
    let done = await r.finish(computerId: "c1")
    let made = try XCTUnwrap(done)
    XCTAssertEqual(made.recording.steps.map(\.kind), [.fill, .key])
    XCTAssertEqual(made.recording.steps[0].secret, true)
    let sent = String(decoding: try JSONEncoder().encode(made.recording), as: UTF8.self)
    XCTAssertFalse(sent.contains("sunshine"))
  }

  func testATapWaitsUntilWhatsThereIsKnown() async throws {
    let r = started()
    _ = await r.before(ScreenInput(kind: .click, x: 10, y: 10))
    desk.log.append("tapped")
    XCTAssertEqual(desk.log, ["looked", "tapped"])
    let made = await r.finish(computerId: "c1")
    XCTAssertEqual(made?.recording.steps.first?.on?.name, "Sign in")
    XCTAssertEqual(made?.recording.on.computerId, "c1")
  }

  func testAComputerThatDoesntAnswerHoldsNothingUpForLong() async {
    desk.slow = 5000
    let r = started(patience: 0.1)
    let from = Date()
    _ = await r.before(ScreenInput(kind: .click, x: 10, y: 10))
    XCTAssertLessThan(Date().timeIntervalSince(from), 2)
    r.recorder.stop()
  }

  func testNothingDoneIsSaidAndRecordingGoesOn() async {
    let r = started()
    let made = await r.finish(computerId: "c1")
    XCTAssertNil(made)
    XCTAssertEqual(r.problem, "Nothing was recorded.")
    XCTAssertFalse(r.finishing)
    XCTAssertFalse(r.recorder.state().paused)
  }

  func testASecondLineIsAskedAboutAfreshBecauseThePageMayHaveMovedOn() async throws {
    let r = started()
    desk.box = TeachBox(role: "textbox", name: "Phone number", url: "https://shop.test/in")
    _ = await r.beforeTyping("5550101234")
    // the form jumps to the next box by itself: no tap and no key says so
    desk.box = TeachBox(secret: true, role: "textbox", name: "Verification code", url: "https://shop.test/in")
    _ = await r.beforeTyping("sunshine")
    _ = await r.before(ScreenInput(kind: .key, keys: "Enter"))
    let done = await r.finish(computerId: "c1")
    let sent = String(decoding: try JSONEncoder().encode(XCTUnwrap(done).recording), as: UTF8.self)
    XCTAssertFalse(sent.contains("sunshine"))
  }

  func testTwoLinesIntoOneBoxAreOneStep() async throws {
    let r = started()
    desk.box = TeachBox(role: "textbox", name: "Comment", url: "https://shop.test/in")
    _ = await r.beforeTyping("Leave it ")
    _ = await r.beforeTyping("by the door")
    let done = await r.finish(computerId: "c1")
    XCTAssertEqual(try XCTUnwrap(done).recording.steps.map(\.text), ["Leave it by the door"])
  }

  func testAStepsPictureIsTakenThenNotTheLiveOneWhichMayBeOld() async {
    let desk = desk
    let r = TeachRun(TeachSources(focused: { desk.box }, picture: { Data("old".utf8) }, size: { ScreenSize(width: 100, height: 100) }), photograph: { Data("now".utf8) })
    _ = await r.before(ScreenInput(kind: .click, x: 10, y: 10))
    let made = await r.finish(computerId: "c1")
    XCTAssertEqual(made?.pictures.values.map { String(decoding: $0, as: UTF8.self) }, ["now"])
  }

  func testNoPictureRatherThanAnOldOne() async {
    struct Failed: Error {}
    let desk = desk
    let r = TeachRun(TeachSources(focused: { desk.box }, picture: { Data("old".utf8) }, size: { ScreenSize(width: 100, height: 100) }), photograph: { throw Failed() })
    _ = await r.before(ScreenInput(kind: .click, x: 10, y: 10))
    let made = await r.finish(computerId: "c1")
    XCTAssertEqual(made?.recording.steps.count, 1)
    XCTAssertEqual(made?.pictures.count, 0)
  }

  func testWhatDidntHappenIsntKeptAndTryingAgainDoesntDoubleIt() async throws {
    let r = started()
    desk.box = TeachBox(role: "textbox", name: "Search", url: "https://shop.test/in")
    r.didntHappen(await r.beforeTyping("hello"))
    _ = await r.beforeTyping("hello")
    let done = await r.finish(computerId: "c1")
    XCTAssertEqual(try XCTUnwrap(done).recording.steps.map(\.text), ["hello"])
  }

  func testDoneWaitsForALineThatsStillGoing() async throws {
    let r = started()
    desk.box = TeachBox(role: "textbox", name: "Search", url: "https://shop.test/in")
    let doing = Task { _ = await r.beforeTyping("hello") }
    let done = await r.finish(computerId: "c1", after: doing)
    XCTAssertEqual(try XCTUnwrap(done).recording.steps.map(\.text), ["hello"])
  }
}
