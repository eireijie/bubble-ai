import XCTest
@testable import Wisp

/** A clock the test turns by hand: nothing here waits for real. The other taught tests use it too. */
@MainActor
final class TeachClock {
  private(set) var now = 1_000_000.0
  private var sleepers: [(at: Double, order: Int, resume: CheckedContinuation<Void, Never>)] = []
  private var order = 0

  func sleep(_ ms: Double) async {
    await withCheckedContinuation { c in
      order += 1
      sleepers.append((now + ms, order, c))
    }
  }

  /** Lets everything that can go on without the clock do so. */
  private func settle() async { for _ in 0..<80 { await Task.yield() } }

  func advance(_ ms: Double = 0) async {
    let end = now + ms
    await settle()
    while let i = sleepers.indices.filter({ sleepers[$0].at <= end }).min(by: { (sleepers[$0].at, sleepers[$0].order) < (sleepers[$1].at, sleepers[$1].order) }) {
      let next = sleepers.remove(at: i)
      now = max(now, next.at)
      next.resume.resume()
      await settle()
    }
    now = end
  }

  func releaseAll() {
    let left = sleepers
    sleepers = []
    for s in left { s.resume.resume() }
  }
}

private let login = "https://shop.example/login"
private func box(_ name: String?, secret: Bool = false, role: String = "textbox", title: String? = nil) -> TeachBox {
  TeachBox(secret: secret, role: role, name: name, url: login, title: title)
}
private func element(_ role: String, _ name: String, url: String = login, selector: String? = nil, value: String? = nil) -> PageElement {
  PageElement(url: url, role: role, name: name, selector: selector, value: value)
}

/** A computer that answers after a moment with whatever has the focus then. */
@MainActor
private final class FakeTaughtComputer {
  enum Mode { case answers, never, old }
  struct Older: Error {}
  let clock = TeachClock()
  /** what has the focus on it now */
  var focus: TeachBox?
  /** what's at any point of it */
  var at: PageElement?
  var delay = 100.0
  var mode = Mode.answers
  var shots = 0
  var asked = 0
  var once: [@MainActor () async -> TeachBox?] = []

  private func focused() async throws -> TeachBox? {
    asked += 1
    if !once.isEmpty { return await once.removeFirst()() }
    switch mode {
    case .never: await clock.sleep(.infinity); return nil
    case .old: await clock.sleep(10_000); throw Older()
    case .answers: await clock.sleep(delay); return focus
    }
  }

  var sources: TeachSources {
    TeachSources(focused: { [self] in try await focused() },
                 inspect: { [self] _, _ in await clock.sleep(delay); return at },
                 picture: { [self] in shots += 1; return Data("\(shots)".utf8) },
                 size: { ScreenSize(width: 1280, height: 800) },
                 now: { [clock] in clock.now },
                 sleep: { [clock] in await clock.sleep($0) })
  }
}

/** Every word a recording holds. */
private func words(_ steps: [TeachStep]) -> String {
  steps.flatMap { [$0.text, $0.keys, $0.element?.name, $0.element?.url, $0.element?.title, $0.element?.selector, $0.element?.value].compactMap { $0 } }.joined(separator: "\n")
}
/** What a step came to, in a word. */
private func said(_ s: TeachStep) -> String { s.secret ? "secret" : (s.text ?? s.keys ?? "") }
private func at0(_ s: TeachStep) -> TeachStep { var s = s; s.at = 0; return s }

@MainActor
final class TeachRecorderTests: XCTestCase {
  private var pc: FakeTaughtComputer!
  private var rec: TeachRecorder!
  private var counts: [Int] = []

  override func setUp() async throws {
    pc = FakeTaughtComputer()
    counts = []
    rec = TeachRecorder(pc.sources, onCount: { [unowned self] in counts.append($0) })
  }

  override func tearDown() async throws {
    rec.stop()
    pc.clock.releaseAll()
    for _ in 0..<80 { await Task.yield() }
  }

  private func wait(_ ms: Double = 0) async { await pc.clock.advance(ms) }
  /** Typing as the screen reports it: that it began, then the characters in one piece. */
  private func type(_ text: String, after: Double = 120) async {
    rec.typing()
    await wait(after)
    rec.input(ScreenInput(kind: .type, text: text))
  }
  /** A click as the screen reports it: the button goes down, then up. */
  private func click(_ x: Double = 10, _ y: Double = 10) async {
    rec.press()
    rec.input(ScreenInput(kind: .click, x: x, y: y))
    await wait()
  }
  private func key(_ keys: String) { rec.input(ScreenInput(kind: .key, keys: keys)) }
  /** Finish the recording, letting whatever it waits on arrive. */
  private func finish() async -> TeachResult {
    let done = Task { await rec.finish() }
    await wait(30_000)
    return await done.value
  }
  private func steps() async -> [TeachStep] { await finish().steps }
  private func typed() async -> [TeachStep] { await steps().filter { $0.kind == .type } }
  private func all() async -> String { words(await steps()) }
  private func pictured() async -> [Bool] { await steps().map { $0.picture != nil } }

  // MARK: which box typing went to

  func testWhatWentIntoANamedBoxThatIsntPrivateIsKeptWithTheBox() async {
    pc.focus = box("Search orders", title: "Orders")
    await type("red lamp")
    await wait(1000)
    let out = await typed()
    XCTAssertEqual(out.map(at0), [TeachStep(at: 0, kind: .type, text: "red lamp", element: PageElement(url: login, title: "Orders", role: "textbox", name: "Search orders"))])
  }

  func testAPasswordBoxReachedByAClickKeepsOnlyTheBox() async {
    pc.at = element("textbox", "Password", selector: "#password")
    await click()
    pc.focus = box("Password", secret: true)
    await type("hunter2!x")
    await wait(1000)
    let out = await steps()
    XCTAssertFalse(words(out).contains("hunter2"))
    XCTAssertEqual(out.map(\.kind), [.click, .type])
    XCTAssertEqual(at0(out[1]), TeachStep(at: 0, kind: .type, element: PageElement(url: login, role: "textbox", name: "Password"), secret: true))
  }

  func testTheEmailIsKeptAndNotThePasswordReachedByTabFromIt() async {
    pc.focus = box("Email")
    await type("sam@example.com")
    await wait(1000)
    key("Tab")
    pc.focus = box("Password", secret: true)
    await type("hunter2!x")
    key("Enter")
    let out = await steps()
    XCTAssertFalse(words(out).contains("hunter2"))
    XCTAssertEqual(out.map(said), ["sam@example.com", "Tab", "secret", "Enter"])
    XCTAssertEqual(out[0].element?.name, "Email")
    XCTAssertEqual(out[2].element?.name, "Password")
  }

  func testTheWordsAloneDecideWhenTheAnswersComeAfterTheTypingTheTabAndTheEnter() async {
    pc.delay = 5000
    pc.focus = box("Email")
    await type("sam@example.com")
    key("Tab")
    await type("letmein")
    key("Enter")
    // by the time they're asked, the page has moved on
    pc.focus = box("Search")
    let out = await steps()
    XCTAssertFalse(words(out).contains("letmein"))
    XCTAssertEqual(out.map(said), ["sam@example.com", "Tab", "secret", "Enter"])
    XCTAssertNil(out[0].element)
  }

  func testTextThatLooksLikeAPasswordIsDroppedWhenTheAnswerIsLate() async {
    pc.delay = 5000
    pc.focus = box("Name")
    await type("s3cretpw")
    await click()
    let out = await typed()
    XCTAssertEqual(out.map(at0).first, TeachStep(at: 0, kind: .type, secret: true))
  }

  func testALateAnswerThatNamesAPasswordBoxCountsAgainstTheTyping() async {
    pc.delay = 500
    pc.focus = box("New password", secret: true)
    await type("swordfish")
    key("Tab")
    let out = await typed()
    XCTAssertEqual(out.first?.secret, true)
    let kept = await all()
    XCTAssertFalse(kept.contains("swordfish"))
  }

  func testAnswersThatComeOutOfOrderStayWithTheTypingTheyWereAbout() async {
    pc.once = [{ [pc] in await pc!.clock.sleep(3000); return box("Email") }]
    await type("sam@example.com")
    key("Tab")
    pc.focus = box("Password", secret: true)
    await type("hunter2!x")
    await wait(5000)
    let out = await typed()
    XCTAssertEqual(out.map(said), ["sam@example.com", "secret"])
    XCTAssertEqual(out.last?.element?.name, "Password")
    let kept = await all()
    XCTAssertFalse(kept.contains("hunter2"))
  }

  func testTheWordsDecideWhenNoAnswerEverComesWithoutWaitingForever() async {
    pc.mode = .never
    await type("red lamp")
    key("Tab")
    await type("Xy7!kq9z")
    let out = await typed()
    XCTAssertEqual(out.map(said), ["red lamp", "secret"])
    let kept = await all()
    XCTAssertFalse(kept.contains("Xy7!kq9z"))
  }

  func testAnOlderComputerIsNotAskedAgainAfterItsFirstError() async {
    pc.mode = .old
    await type("red lamp")
    await wait(11_000)
    key("Tab")
    await type("Xy7!kq9z")
    key("Tab")
    await type("more words")
    await wait(1000)
    XCTAssertLessThanOrEqual(pc.asked, 2)
    let before = pc.asked
    key("Tab")
    await type("still no question")
    await wait(1000)
    XCTAssertEqual(pc.asked, before)
    let out = await typed()
    XCTAssertEqual(out.map(said), ["red lamp", "secret", "more words", "still no question"])
  }

  func testPiecesTypedIntoOneBoxMakeOneStepAskedAboutAgainAfterAPause() async {
    pc.focus = box("Search")
    for piece in ["red ", "la", "mp"] { await type(piece) }
    XCTAssertEqual(pc.asked, 1)
    await wait(2000)
    XCTAssertEqual(pc.asked, 2)
    let out = await typed()
    XCTAssertEqual(out.map(said), ["red lamp"])
    XCTAssertEqual(counts.last, 1)
  }

  func testOnceABoxIsPrivateEverythingStaysSoUntilTheFocusMovesOn() async {
    pc.focus = box("Password", secret: true)
    await type("hun")
    await wait(200)
    // the same box, whatever a later answer says
    pc.focus = box("Note")
    for piece in ["ter", "2!", "x"] { await type(piece) }
    await wait(2000)
    key("Tab")
    await type("thanks")
    await wait(1000)
    let out = await steps()
    for part in ["hun", "ter2", "2!x"] { XCTAssertFalse(words(out).contains(part), part) }
    XCTAssertEqual(out.map(said), ["secret", "Tab", "thanks"])
  }

  func testAPauseFindsOutThatTheTypingWentOnIntoAPrivateBox() async {
    pc.focus = box("Card holder")
    await type("Sam ")
    await wait(2000)
    pc.focus = box("Card number", secret: true)
    await type("4242424242")
    await wait(2000)
    let kept = await all()
    XCTAssertFalse(kept.contains("4242"))
    let out = await typed()
    XCTAssertEqual(out.first?.secret, true)
    XCTAssertEqual(out.first?.element?.name, "Card number")
  }

  func testTextThatWasAlreadyQuietForAWhileIsAskedAboutAsSoonAsItArrives() async {
    pc.focus = box("Card holder")
    rec.typing()
    await wait(200)
    // the page moved on into the card number by itself
    pc.focus = box("Card number", secret: true)
    await wait(1500)
    rec.input(ScreenInput(kind: .type, text: "Sam 4242424242"))
    key("Tab")
    let kept = await all()
    XCTAssertFalse(kept.contains("4242"))
  }

  func testBackspaceWorksIntoTheWordsKeptAndNothingOfItIntoAPrivateBox() async {
    pc.focus = box("Search")
    await type("red lampp")
    key("Backspace")
    await type("s")
    key("shift+Backspace")
    await wait(1000)
    key("Tab")
    pc.focus = box("Password", secret: true)
    await type("abc")
    key("Backspace")
    await type("d!")
    await wait(1000)
    let out = await steps()
    XCTAssertEqual(out.map(said), ["red lamp", "Tab", "secret"])
  }

  func testEveryBackspaceIsNotAQuestionOfItsOwn() async {
    pc.focus = box("Search")
    await type("red lamp")
    await wait(1000)
    let asked = pc.asked
    for _ in 0..<4 {
      key("Backspace")
      await wait(100)
    }
    XCTAssertEqual(pc.asked, asked)
  }

  func testBackspaceWhereNothingWasTypedIsAKey() async {
    await click()
    key("Backspace")
    let out = await steps()
    XCTAssertEqual(out.map(\.kind), [.click, .key])
  }

  func testAKeyThatMovesInTheBoxStartsANewStepWhichStaysPrivate() async {
    pc.focus = box("Password", secret: true)
    await type("abc")
    key("Home")
    pc.focus = nil
    await type("zz")
    await wait(1000)
    let out = await steps()
    XCTAssertEqual(out.map(said), ["secret", "Home", "secret"])
    XCTAssertFalse(words(out).contains("zz"))
  }

  func testABoxStaysPrivateAfterAWordIsDeletedInItWhereOnlyTheClickSaidItWas() async {
    pc.mode = .old
    pc.at = element("textbox", "", selector: "#password")
    await click()
    await wait(200)
    await type("oops")
    key("ctrl+Backspace")
    await type("letmein")
    key("alt+shift+Left")
    await type("again")
    let out = await steps()
    for part in ["oops", "letmein", "again"] { XCTAssertFalse(words(out).contains(part), part) }
    XCTAssertTrue(out.filter { $0.kind == .type }.allSatisfy(\.secret))
  }

  func testLockKeysAreLeftOutAndTypingGoesOnIntoTheSameStep() async {
    pc.focus = box("Search")
    await type("red ")
    key("CapsLock")
    await type("LAMP")
    await wait(1000)
    let out = await steps()
    XCTAssertEqual(out.map(said), ["red LAMP"])
  }

  func testACodeBoxsCodeIsPrivateAndSoAreSixDigitsWhereNothingCanTell() async {
    pc.focus = box("Verification code", secret: true)
    await type("493021")
    await wait(1000)
    key("Tab")
    pc.focus = nil
    await type("118822")
    let out = await steps()
    XCTAssertFalse(words(out).contains("493021"))
    XCTAssertFalse(words(out).contains("118822"))
    XCTAssertEqual(out.filter(\.secret).count, 2)
  }

  func testACardNumberIsNeverKeptWhateverItsBoxIsCalled() async {
    pc.focus = box("Number")
    await type("4242 4242 4242 4242")
    await wait(1000)
    let kept = await all()
    XCTAssertFalse(kept.contains("4242 4242"))
  }

  func testTypingIntoThePageItselfIsJudgedByItsWords() async {
    pc.focus = box(nil, role: "document")
    await type("j")
    key("Tab")
    await type("g1tmpass!")
    await wait(1000)
    let out = await typed()
    XCTAssertEqual(out.map(said), ["j", "secret"])
    XCTAssertNil(out.first?.element)
  }

  func testTypingAfterAClickOnABoxInspectCallsPrivateIsKeptOutHoweverLateThatAnswerIs() async {
    pc.delay = 4000
    pc.at = element("textbox", "", selector: #"input[name="password"]"#)
    await click()
    await type("letmein")
    await wait(100)
    key("Enter")
    let out = await steps()
    XCTAssertFalse(words(out).contains("letmein"))
    XCTAssertEqual(out[1].kind, .type)
    XCTAssertTrue(out[1].secret)
  }

  func testABoxInspectCalledPrivateIsNamedByTheLabelItHasWhenTypedIn() async {
    pc.at = element("textbox", "", selector: "#password")
    await click()
    await wait(200)
    pc.focus = box("Your sign-in word", secret: true)
    await type("letmein")
    await wait(200)
    let out = await steps()
    XCTAssertTrue(out[1].secret)
    XCTAssertEqual(out[1].element?.name, "Your sign-in word")
  }

  func testALinkAboutPasswordsIsNotAPasswordBox() async {
    pc.at = element("link", "Forgot password?")
    await click()
    pc.focus = nil
    await type("sam@example.com")
    await wait(1000)
    let out = await typed()
    XCTAssertEqual(out.map(said), ["sam@example.com"])
  }

  // MARK: what a click keeps

  func testWhatInspectSaysIsInABoxIsNeverKeptAndTheBoxIsNamedByItsLabelOnceTypedIn() async {
    pc.at = element("textbox", "hunter2!x", url: "\(login)?token=abc#x", selector: "#pw", value: "hunter2!x")
    await click()
    pc.focus = nil
    let kept = await all()
    XCTAssertFalse(kept.contains("hunter2"))
    XCTAssertFalse(kept.contains("token=abc"))
    let first = await steps()
    XCTAssertEqual(first[0].element, PageElement(url: login, role: "textbox", name: "", selector: "#pw"))
    pc.at = element("textbox", "Email", selector: "#email")
    await click()
    pc.focus = box("Email")
    await type("sam@example.com")
    await wait(1000)
    let out = await steps()
    XCTAssertEqual(out[1].element?.name, "Email")
    XCTAssertEqual(out[1].element?.selector, "#email")
  }

  func testAButtonKeepsItsNameButNotOneThatHoldsAKey() async {
    pc.at = element("button", "Export CSV")
    await click()
    await wait(200)
    pc.at = element("div", "sk-abcdefghij0123456789")
    await click()
    let out = await steps()
    XCTAssertEqual(out.map { $0.element?.name }, ["Export CSV", ""])
  }

  // MARK: pictures

  private let card = "4242 4242 4242 4242"

  func testNoPictureIsTakenAfterAPrivateBoxUntilThePageIsAnotherOne() async {
    pc.at = element("textbox", "Card number")
    await click()
    pc.focus = box("Card number", secret: true)
    await type(card)
    await wait(1000)
    pc.at = element("textbox", "Name on card")
    await click()
    pc.focus = box("Name on card")
    await type("Sam Rivera")
    await wait(1000)
    pc.at = element("button", "Pay")
    await click()
    await wait(200)
    // the next page: what was on the card one is gone
    pc.at = element("link", "Receipt", url: "https://shop.example/thanks")
    await wait(1000)
    await click()
    await wait(1000)
    await click()
    // card, its typing, name, its typing, Pay, the first of the next page, the one after
    let shots = await pictured()
    XCTAssertEqual(shots, [true, false, false, false, false, false, true])
    let kept = await all()
    XCTAssertFalse(kept.contains("4242"))
  }

  func testNoPictureForAClickMadeBeforeTheAnswerSaidTheBoxWasPrivate() async {
    pc.delay = 2000
    pc.focus = box("Card number", secret: true)
    await type(card)
    pc.at = element("button", "Pay")
    await click()
    let shots = await pictured()
    XCTAssertEqual(shots, [false, false])
  }

  func testNoPictureForTheEnterThatSendsIt() async {
    pc.focus = box("Password", secret: true)
    await type("hunter2!x")
    key("Enter")
    let shots = await pictured()
    XCTAssertEqual(shots, [false, false])
  }

  func testNoPictureAfterAPasteIntoAPrivateBoxAndWhatWasPastedIsNeverRead() async {
    pc.focus = box("Card number", secret: true)
    key("Tab")
    key("cmd+v")
    await wait(200)
    pc.at = element("button", "Pay")
    await click()
    await click()
    let shots = await pictured()
    XCTAssertEqual(shots, [false, false, false, false])
    let out = await steps()
    XCTAssertEqual(at0(out[1]), TeachStep(at: 0, kind: .key, keys: "cmd+v"))
  }

  func testAClickIntoAPrivateBoxCountsAsFillingItSinceTheBrowserMayOfferWhatItSaved() async {
    pc.at = element("textbox", "Card number")
    await click()
    await wait(200)
    pc.at = element("button", "Pay")
    await click()
    let shots = await pictured()
    XCTAssertEqual(shots, [true, false])
  }

  func testEnterTakesAPictureAndShiftEnterNone() async {
    pc.focus = box("Note")
    await type("first line")
    key("shift+Enter")
    await type("second line")
    key("Enter")
    let shots = await pictured()
    XCTAssertEqual(shots, [false, false, false, true])
  }

  func testOnlyTheNextPictureIsLeftOutWhereThereAreNoAddresses() async {
    pc.focus = nil
    await type("4242424242424242")
    await click()
    await click()
    let shots = await pictured()
    XCTAssertEqual(shots, [false, false, true])
  }

  func testItSaysHowBigTheScreenWas() async {
    await click(640, 400)
    let out = await finish()
    XCTAssertEqual(out.screen, ScreenSize(width: 1280, height: 800))
  }

  // MARK: ending

  func testLeavingWhileTypingForgetsEverything() async {
    pc.delay = 1000
    pc.focus = box("Password", secret: true)
    await type("hunter2!x")
    rec.stop()
    await wait(30_000)
    let out = await rec.finish()
    XCTAssertEqual(out.steps, [])
    rec.input(ScreenInput(kind: .click, x: 1, y: 1))
    let again = await rec.finish()
    XCTAssertEqual(again.steps, [])
  }

  func testItCanFinishAgainAsWhenSavingFailed() async {
    pc.focus = box("Search")
    await type("red lamp")
    let first = await finish()
    let second = await finish()
    XCTAssertEqual(first, second)
    await type(" green")
    let out = await typed()
    XCTAssertEqual(out.map(said), ["red lamp", " green"])
  }

  func testMoreThanTheServerTakesInOneStepIsSplit() async {
    pc.focus = box("Notes")
    await type(String(repeating: "a ", count: 3000))
    await wait(1000)
    let out = await typed()
    XCTAssertEqual(out.map { $0.text?.count }, [5000, 1000])
  }

  // MARK: pausing

  func testNothingDoneWhilePausedIsKeptAndTheTimeStandsStill() async {
    pc.focus = box("Search")
    await type("red")
    await wait(1000)
    rec.pause()
    await wait(60_000)
    pc.at = element("button", "Delete everything")
    await click()
    pc.focus = box("Note")
    await type("do not keep this")
    key("Tab")
    key("cmd+a")
    await wait(1000)
    XCTAssertEqual(rec.state().steps, 1)
    XCTAssertTrue(rec.state().paused)
    rec.resume()
    XCTAssertFalse(rec.state().paused)
    await wait(500)
    key("Enter")
    let out = await steps()
    XCTAssertEqual(out.map(\.kind), [.type, .key])
    XCTAssertFalse(words(out).contains("do not keep"))
    XCTAssertFalse(words(out).contains("Delete everything"))
    // the minute it was paused isn't counted
    XCTAssertLessThan(out[1].at - out[0].at, 3000)
  }

  func testNoPictureShowsACardTypedInWhilePaused() async {
    pc.at = element("textbox", "Card number")
    rec.pause()
    await click()
    pc.focus = box("Card number", secret: true)
    await type(card)
    await wait(1000)
    rec.resume()
    pc.at = element("button", "Pay")
    await click()
    pc.at = element("button", "Next", url: "https://shop.example/thanks")
    await click()
    await wait(200)
    await click()
    let shots = await pictured()
    XCTAssertEqual(shots, [false, false, true])
    let kept = await all()
    XCTAssertFalse(kept.contains("4242"))
  }

  func testABoxBegunWhilePausedStartsAStepOfItsOwn() async {
    rec.pause()
    pc.focus = box("Search")
    await type("skip me ")
    rec.resume()
    await type("keep me")
    await wait(1000)
    let out = await typed()
    XCTAssertEqual(out.map(said), ["keep me"])
  }

  func testTheWholeOfABoxIsJudgedButOnlyWhatWasTypedWhileRecordingIsKept() async {
    pc.focus = box("Search")
    await type("red ")
    rec.pause()
    await type("hidden words ")
    rec.resume()
    await type("lamp")
    await wait(1000)
    let out = await typed()
    XCTAssertEqual(out.map(said), ["red lamp"])
    let kept = await all()
    XCTAssertFalse(kept.contains("hidden words"))
  }

  func testAPartKeptBeforeAPauseThatLooksLikeAPasswordIsPrivateWhateverWasTypedAfter() async {
    pc.focus = nil
    await type("Xy7!kq9z")
    rec.pause()
    for _ in 0..<8 { key("Backspace") }
    await type("lamp")
    rec.resume()
    let out = await typed()
    XCTAssertEqual(out.first?.secret, true)
    let kept = await all()
    XCTAssertFalse(kept.contains("Xy7"))
  }

  // MARK: undo

  func testUndoTakesBackTheLastStepAndTheOneBeforeIt() async {
    await click()
    key("Tab")
    key("Enter")
    XCTAssertEqual(rec.state().steps, 3)
    rec.undo()
    rec.undo()
    XCTAssertEqual(rec.state().steps, 1)
    XCTAssertEqual(counts.last, 1)
    let out = await steps()
    XCTAssertEqual(out.map(\.kind), [.click])
    rec.undo()
    rec.undo()
    XCTAssertEqual(rec.state().steps, 0)
  }

  func testUndoTakesBackTypingThatIsStillGoingOn() async {
    pc.focus = box("Search")
    await type("red lamp")
    rec.undo()
    XCTAssertEqual(rec.state().steps, 0)
    await type("desk")
    await wait(1000)
    let out = await typed()
    XCTAssertEqual(out.map(said), ["desk"])
  }

  func testNoPictureAfterAPrivateBoxThatWasTakenBack() async {
    pc.at = element("textbox", "Card number")
    await click()
    pc.focus = box("Card number", secret: true)
    await type(card)
    await wait(500)
    rec.undo()
    rec.undo()
    pc.at = element("button", "Pay")
    await click()
    let shots = await pictured()
    XCTAssertEqual(shots, [false])
  }

  func testPicturesTakenBackCountAgain() async {
    for _ in 0..<45 { await click() }
    for _ in 0..<10 { rec.undo() }
    await click()
    let shots = await pictured()
    XCTAssertEqual(shots.filter { $0 }.count, 36)
  }

  // MARK: marking what matters

  func testTheLastThingDoneIsMarkedNeverANoteOrSomethingSaidAndUnmarkedAgain() async {
    await click()
    rec.say("this is the report")
    XCTAssertTrue(rec.note("always last month"))
    XCTAssertTrue(rec.state().markable)
    XCTAssertFalse(rec.state().marked)
    rec.important()
    XCTAssertTrue(rec.state().marked)
    let marked = await steps()
    XCTAssertEqual(marked.map(\.important), [true, false, false])
    rec.important()
    XCTAssertFalse(rec.state().marked)
    let unmarked = await steps()
    XCTAssertFalse(unmarked.contains(where: \.important))
  }

  func testWordsAloneCannotBeMarked() {
    rec.say("hello")
    rec.important()
    XCTAssertEqual(rec.state().steps, 1)
    XCTAssertFalse(rec.state().markable)
    XCTAssertFalse(rec.state().marked)
  }

  func testTheMarkStaysOnTypingLongEnoughToBeSplit() async {
    pc.focus = box("Notes")
    await type(String(repeating: "a ", count: 3000))
    rec.important()
    await wait(1000)
    let out = await typed()
    XCTAssertEqual(out.map(\.important), [true, true])
  }

  // MARK: notes and words said

  func testANoteGoesAfterTheLastStep() async {
    await click()
    XCTAssertTrue(rec.note("  Use last month  "))
    let out = await steps()
    XCTAssertEqual(out.map(\.kind), [.click, .note])
    XCTAssertEqual(out.last?.text, "Use last month")
  }

  func testAnEmptyNoteOrOneThatHoldsAKeyIsNotAdded() async {
    XCTAssertFalse(rec.note("   "))
    XCTAssertFalse(rec.note("password: swordfish"))
    XCTAssertFalse(rec.note("sk-abcdefghij0123456789"))
    let out = await steps()
    XCTAssertEqual(out, [])
  }

  func testSomethingSaidThatHoldsASecretKeepsOnlyThatSomethingWasSaid() async {
    rec.say("the card is 4242 4242 4242 4242")
    rec.say("then I press send")
    let out = await steps()
    XCTAssertEqual(out.map(at0), [TeachStep(at: 0, kind: .say, secret: true), TeachStep(at: 0, kind: .say, text: "then I press send")])
  }

  func testNothingSaidWhilePausedIsHeard() async {
    rec.pause()
    rec.say("not this")
    rec.resume()
    let out = await steps()
    XCTAssertEqual(out, [])
  }

  // MARK: the most it can hold

  func testItStopsAt500StepsUntilOneIsTakenBack() async {
    for _ in 0..<499 { key("Tab") }
    XCTAssertFalse(rec.state().full)
    key("Tab")
    XCTAssertEqual(rec.state().steps, 500)
    XCTAssertTrue(rec.state().full)
    key("Tab")
    await click()
    rec.say("too late")
    XCTAssertFalse(rec.note("too late"))
    XCTAssertEqual(rec.state().steps, 500)
    rec.undo()
    XCTAssertFalse(rec.state().full)
    key("Enter")
    XCTAssertEqual(rec.state().steps, 500)
    XCTAssertTrue(rec.state().full)
  }

  func testTheTypingThatFilledItCanFinish() async {
    for _ in 0..<499 { key("Tab") }
    pc.focus = box("Search")
    await type("red ")
    XCTAssertTrue(rec.state().full)
    await type("lamp")
    await wait(1000)
    await click()
    let out = await steps()
    XCTAssertEqual(out.count, 500)
    XCTAssertEqual(out.last?.kind, .type)
    XCTAssertEqual(out.last?.text, "red lamp")
  }

  func testPrivateBoxesAreStillWatchedOnceItIsFull() async {
    for _ in 0..<500 { key("Tab") }
    pc.focus = box("Password", secret: true)
    await type("hunter2!x")
    await wait(1000)
    rec.undo()
    pc.at = element("button", "Sign in")
    await click()
    let out = await steps()
    XCTAssertNil(out.last?.picture)
    XCTAssertFalse(words(out).contains("hunter2"))
  }

  // MARK: what the bar says

  func testWhatIsBeingTypedIsNeverShownBeforeItIsKnownToBeFine() async {
    pc.delay = 3000
    pc.focus = box("Password", secret: true)
    await type("hunter2!x")
    XCTAssertEqual(rec.state().last?.typing, true)
    XCTAssertEqual(rec.state().last.map { at0($0.step) }, TeachStep(at: 0, kind: .type))
    XCTAssertFalse("\(rec.state())".contains("hunter2"))
    await wait(10_000)
    XCTAssertEqual(rec.state().last?.typing, false)
    XCTAssertEqual(rec.state().last?.step.secret, true)
    XCTAssertEqual(rec.state().last?.step.element?.name, "Password")
    XCTAssertFalse("\(rec.state())".contains("hunter2"))
  }

  func testItSaysTypingUntilTheBoxIsLeftThenWhatWentInAndWhere() async {
    pc.focus = box("Search")
    await type("red lamp")
    await wait(2000)
    XCTAssertEqual(rec.state().last?.typing, true)
    XCTAssertFalse("\(rec.state())".contains("red lamp"))
    key("Tab")
    await wait(200)
    XCTAssertEqual(rec.state().last?.typing, false)
    XCTAssertEqual(rec.state().last?.step.keys, "Tab")
    rec.undo()
    XCTAssertEqual(rec.state().last?.typing, false)
    XCTAssertEqual(rec.state().last?.step.text, "red lamp")
    XCTAssertEqual(rec.state().last?.step.element?.name, "Search")
  }

  func testWhatWasClickedIsNamedOnceTheComputerSays() async {
    pc.at = element("button", "Export CSV")
    var changes = 0
    let own = TeachRecorder(pc.sources, onChange: { changes += 1 })
    own.press()
    own.input(ScreenInput(kind: .click, x: 10, y: 10))
    XCTAssertNil(own.state().last?.step.element)
    await wait(200)
    XCTAssertEqual(own.state().last?.step.element?.name, "Export CSV")
    XCTAssertGreaterThan(changes, 1)
    own.stop()
  }

  // MARK: scrolling

  func testScrollingOnTheSameWayIsOneStep() async {
    func scroll(_ d: TaughtStep.Direction) { rec.input(ScreenInput(kind: .scroll, x: 10, y: 10, direction: d)) }
    for _ in 0..<6 { scroll(.down) }
    scroll(.up)
    scroll(.up)
    await click()
    scroll(.up)
    let out = await steps()
    XCTAssertEqual(out.map { $0.direction?.rawValue ?? $0.kind.rawValue }, ["down", "up", "click", "up"])
  }
}

/** What the recorder keeps as the recording that's sent (web fromComputer.test.ts). */
@MainActor
final class TeachRecordingMadeTests: XCTestCase {
  private let page = "https://shop.example/login?next=%2Forders#top"
  private let screen = ScreenSize(width: 1280, height: 800)
  private let picture = Data([0xFF, 0xD8])
  private func element(_ role: String, _ name: String, selector: String? = nil, title: String? = nil, path: [String]? = nil, secret: Bool? = nil) -> PageElement {
    PageElement(url: page, title: title, role: role, name: name, selector: selector, path: path, secret: secret)
  }
  private func target(role: String, name: String? = nil, selector: String? = nil, window: String? = nil, path: [String]? = nil, at: (Double, Double)? = nil) -> TaughtTarget {
    TaughtTarget(window: window, url: login, role: role, name: name, path: path, selector: selector, part: at.map { ScreenRect(x: $0.0, y: $0.1, width: 0, height: 0) })
  }
  private func place(_ x: Double, _ y: Double) -> TaughtTarget { TaughtTarget(part: ScreenRect(x: x, y: y, width: 0, height: 0)) }
  private func made(_ steps: [TeachStep]) -> [TaughtStep] { TaughtFromRecorder.steps(steps, screen: screen).steps }

  func testSigningInIsOneStepForEachBoxWithNothingOfThePassword() {
    let out = made([
      TeachStep(at: 100, kind: .click, x: 640, y: 200, element: element("textbox", "Email", selector: "#email", title: "Sign in")),
      TeachStep(at: 900, kind: .type, text: "sam@example.com", element: element("textbox", "Email", selector: "#email")),
      TeachStep(at: 1500, kind: .key, keys: "Tab"),
      TeachStep(at: 1900, kind: .type, element: element("textbox", "Password", secret: true), secret: true),
      TeachStep(at: 2500, kind: .key, keys: "Enter"),
    ])
    XCTAssertEqual(out, [
      TaughtStep(id: "s1", at: 100, kind: .click, on: target(role: "textbox", name: "Email", selector: "#email", window: "Sign in", at: (0.5, 0.25))),
      TaughtStep(id: "s2", at: 900, kind: .fill, on: target(role: "textbox", name: "Email", selector: "#email"), text: "sam@example.com"),
      TaughtStep(id: "s3", at: 1500, kind: .key, keys: "Tab"),
      TaughtStep(id: "s4", at: 1900, kind: .fill, on: target(role: "textbox", name: "Password"), secret: true),
      TaughtStep(id: "s5", at: 2500, kind: .key, keys: "Enter"),
    ])
  }

  func testTypingThatWentInPiecesIsOneStepUntilTheBoxIsAnother() {
    let out = made([
      TeachStep(at: 100, kind: .type, text: "red ", element: element("searchbox", "Search")),
      TeachStep(at: 200, kind: .type, text: "lamp", element: element("searchbox", "Search")),
      TeachStep(at: 300, kind: .key, keys: "ctrl+alt+@"),
      TeachStep(at: 400, kind: .type, text: "desk", element: element("searchbox", "Another box")),
      TeachStep(at: 500, kind: .key, keys: "Backspace"),
    ])
    XCTAssertEqual(out, [
      TaughtStep(id: "s1", at: 100, kind: .fill, on: target(role: "searchbox", name: "Search"), text: "red lamp@"),
      TaughtStep(id: "s4", at: 400, kind: .fill, on: target(role: "searchbox", name: "Another box"), text: "des"),
    ])
  }

  func testWhatThePointerDoesIsPlacedAsFractionsOfTheScreen() {
    let path = (0..<20).map { "level \($0)" }
    let out = made([
      TeachStep(at: 100, kind: .doubleClick, x: 10, y: 790),
      TeachStep(at: 200, kind: .rightClick, x: 1290, y: 400, element: element("link", "Reports", path: path)),
      TeachStep(at: 300, kind: .drag, x: 100, y: 100, toX: 640, toY: 400),
      TeachStep(at: 400, kind: .scroll, x: 300, y: 300, direction: .down),
      TeachStep(at: 500, kind: .note, text: "Always use last month"),
    ])
    XCTAssertEqual(out, [
      TaughtStep(id: "s1", at: 100, kind: .doubleClick, on: place(0.0078125, 0.9875)),
      TaughtStep(id: "s2", at: 200, kind: .rightClick, on: target(role: "link", name: "Reports", path: Array(path.prefix(12)), at: (1, 0.5))),
      TaughtStep(id: "s3", at: 300, kind: .drag, on: place(0.078125, 0.125), to: place(0.5, 0.5)),
      TaughtStep(id: "s4", at: 400, kind: .scroll, on: place(0.234375, 0.375), direction: .down),
      TaughtStep(id: "s5", at: 500, kind: .note, text: "Always use last month"),
    ])
    XCTAssertNil(TaughtFromRecorder.steps([TeachStep(at: 0, kind: .click, x: 640, y: 200)], screen: nil).steps[0].on)
  }

  func testABoxAComputerNamedAfterWhatsInItKeepsNoName() {
    let out = made([
      TeachStep(at: 100, kind: .click, x: 640, y: 400, element: element("textbox", "hunter2", selector: "#password")),
      TeachStep(at: 200, kind: .type, secret: true),
      TeachStep(at: 300, kind: .key, keys: "Enter"),
      TeachStep(at: 400, kind: .click, x: 640, y: 400, element: element("textbox", "Verification code", secret: true)),
      TeachStep(at: 500, kind: .type, secret: true),
      TeachStep(at: 600, kind: .click, x: 640, y: 400, element: element("textbox", "Name on card")),
      TeachStep(at: 700, kind: .type, text: "Sam Rivera"),
    ])
    let password = target(role: "textbox", selector: "#password", at: (0.5, 0.5))
    let code = target(role: "textbox", name: "Verification code", at: (0.5, 0.5))
    let card = target(role: "textbox", name: "Name on card", at: (0.5, 0.5))
    XCTAssertEqual(out, [
      TaughtStep(id: "s1", at: 100, kind: .click, on: password),
      TaughtStep(id: "s2", at: 200, kind: .fill, on: password, secret: true),
      TaughtStep(id: "s3", at: 300, kind: .key, keys: "Enter"),
      TaughtStep(id: "s4", at: 400, kind: .click, on: code),
      TaughtStep(id: "s5", at: 500, kind: .fill, on: code, secret: true),
      TaughtStep(id: "s6", at: 600, kind: .click, on: card),
      TaughtStep(id: "s7", at: 700, kind: .fill, on: card, text: "Sam Rivera"),
    ])
  }

  func testAPrivateBoxsStepKeepsNoWordAndNoPicture() {
    let out = TaughtFromRecorder.steps([
      TeachStep(at: 0, kind: .click, element: element("textbox", "Password", secret: true), picture: picture),
      TeachStep(at: 100, kind: .type, text: "hunter2", secret: true, picture: picture),
      TeachStep(at: 200, kind: .say, text: "the total is at the bottom"),
      TeachStep(at: 300, kind: .say, secret: true),
      TeachStep(at: 400, kind: .note, text: "Always last month"),
    ], screen: screen)
    XCTAssertEqual(out.steps.map(\.kind), [.click, .fill, .say, .say, .note])
    XCTAssertEqual(out.steps.map(\.text), [nil, nil, "the total is at the bottom", nil, "Always last month"])
    XCTAssertEqual(out.steps.map { $0.secret == true }, [false, true, false, true, false])
    XCTAssertEqual(Array(out.pictures.keys), ["s1"])
  }

  func testWhatWasMarkedStaysMarkedThroughPiecesThatAreJoined() {
    let out = made([
      TeachStep(at: 0, kind: .click, important: true),
      TeachStep(at: 100, kind: .type, text: "red ", element: element("textbox", "Search")),
      TeachStep(at: 200, kind: .type, text: "lamp", element: element("textbox", "Search"), important: true),
    ])
    XCTAssertEqual(out.map(\.id), ["s1", "s2"])
    XCTAssertEqual(out.map(\.text), [nil, "red lamp"])
    XCTAssertEqual(out.map(\.important), [true, true])
  }

  func testTheRecordingIsOnThatComputerWithNoNameAndAnEmptyPictureIsLeftOut() {
    let result = TeachResult(steps: [TeachStep(at: 0, kind: .click, picture: picture), TeachStep(at: 1, kind: .click, picture: Data())], screen: screen)
    let made = TaughtFromRecorder.recording(computerId: "pc", result: result, durationMs: 2500.4)
    XCTAssertEqual(made.recording.name, "")
    XCTAssertEqual(made.recording.on, Recording.On(kind: "computer", computerId: "pc"))
    XCTAssertEqual(made.recording.durationMs, 2500)
    XCTAssertEqual(made.pictures, ["s1": picture])
  }
}
