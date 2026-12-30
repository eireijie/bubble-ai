import XCTest
@testable import Wisp

/** Who gives an agent's computer back, and when (the web's control.test.ts, for one app on a phone). */
@MainActor
final class ControlKeeperTests: XCTestCase {
  private struct Refused: Error {}
  private var clock = 0.0
  private var timers: [(id: Int, at: Double, fn: @MainActor () -> Void)] = []
  private var nextTimer = 0
  /** what the server says: who has which screen */
  private var has: [String: ScreenId] = [:]
  private var asked: [(screen: ScreenId, take: Bool, how: ControlKeeper.How)] = []
  private var refuse = false
  /** it's open on another device: a page that closes here gives nothing back */
  private var kept = false
  /** control is of every screen there */
  private var whole = false
  /** answers wait here until let through */
  private var hold: CheckedContinuation<Void, Never>?
  private var holding = false
  private var keeper: ControlKeeper!
  private let scout = ScreenId(computerId: "c1", agentId: "scout"), atlas = ScreenId(computerId: "c1", agentId: "atlas"), other = ScreenId(computerId: "c2")

  override func setUp() async throws {
    clock = 0; timers = []; has = [:]; asked = []; refuse = false; hold = nil; holding = false; kept = false; whole = false
    keeper = ControlKeeper(
      request: { [self] screen, take, how in
        asked.append((screen, take, how))
        if holding { await withCheckedContinuation { hold = $0 } }
        if refuse { throw Refused() }
        if how != .using, !(how == .closed && kept) { has[screen.computerId] = take ? screen : nil }
        keeper.refresh()
      },
      mine: { [self] in whole ? has[$0.computerId] != nil : has[$0.computerId] == $0 },
      now: { [self] in clock },
      later: { [self] s, fn in
        nextTimer += 1
        let id = nextTimer
        timers.append((id, clock + s, fn))
        return { self.timers.removeAll { $0.id == id } }
      })
  }

  private func pass(_ s: Double) async {
    let until = clock + s
    while let next = timers.filter({ $0.at <= until }).min(by: { $0.at < $1.at }) {
      timers.removeAll { $0.id == next.id }
      clock = next.at
      next.fn()
    }
    clock = until
    for _ in 0..<20 { await Task.yield() }
  }

  func testAViewThatClosesGivesBackWhatItTookAMomentLaterWithoutSayingItsDone() async throws {
    let v = keeper.join(scout)
    try await v.take()
    v.leave()
    await pass(0.5)
    XCTAssertEqual(asked.count, 1)
    await pass(0.2)
    XCTAssertEqual(asked.map(\.take), [true, false])
    XCTAssertEqual(asked[1].how, .closed)
    XCTAssertNil(has["c1"])
  }

  func testOnlyPressingHandBackSaysItsDone() async throws {
    let v = keeper.join(scout)
    try await v.take()
    try await v.handBack()
    XCTAssertEqual(asked[1].how, .pressed)
    v.leave()
    await pass(5)
    XCTAssertEqual(asked.count, 2)
  }

  func testWhatItDidntTakeIsLeftAlone() async {
    has["c1"] = scout // taken on the Mac
    let v = keeper.join(scout)
    v.leave()
    await pass(5)
    XCTAssertEqual(asked.count, 0)
    keeper.seen(false)
    await pass(10)
    XCTAssertNotNil(has["c1"])
  }

  func testAViewBuiltInItsPlaceKeepsItAndGivesItBackLater() async throws {
    let first = keeper.join(scout)
    try await first.take()
    first.leave()
    let second = keeper.join(scout)
    await pass(1)
    XCTAssertEqual(asked.count, 1)
    second.leave()
    await pass(1)
    XCTAssertEqual(asked.map(\.take), [true, false])
  }

  func testAViewOfAnotherScreenOrComputerDoesntKeepIt() async throws {
    let v = keeper.join(scout)
    _ = keeper.join(atlas); _ = keeper.join(other)
    try await v.take()
    v.leave()
    await pass(1)
    XCTAssertEqual(asked.last?.take, false)
  }

  func testATakeStillOnItsWayWhenTheViewClosesGoesBack() async throws {
    let v = keeper.join(scout)
    holding = true
    let taking = Task { try await v.take() }
    await pass(0)
    v.leave()
    holding = false
    hold?.resume()
    try await taking.value
    await pass(1)
    XCTAssertEqual(asked.map(\.take), [true, false])
    XCTAssertNil(has["c1"])
  }

  func testNothingIsSaidOnceSomeoneElseHasIt() async throws {
    let v = keeper.join(scout)
    try await v.take()
    has["c1"] = nil
    keeper.refresh()
    v.leave()
    await pass(1)
    XCTAssertEqual(asked.count, 1)
  }

  func testATakeThatsRefusedLeavesNothingToGiveBack() async {
    let v = keeper.join(scout)
    refuse = true
    do { try await v.take(); XCTFail("it was refused") } catch {}
    refuse = false
    v.leave()
    await pass(1)
    XCTAssertEqual(asked.count, 1)
  }

  func testTheAppPutAwayLetsGoAfterFiveSecondsAndNotWhenItsBackSooner() async throws {
    let v = keeper.join(scout)
    try await v.take()
    keeper.seen(false)
    await pass(4)
    keeper.seen(true)
    await pass(10)
    XCTAssertNotNil(has["c1"])
    keeper.seen(false)
    await pass(5.1)
    XCTAssertEqual(asked.last?.take, false)
    XCTAssertEqual(asked.last?.how, .closed)
    // and the page still open doesn't give back again what it no longer has
    keeper.seen(true)
    v.leave()
    await pass(5)
    XCTAssertEqual(asked.count, 2)
  }

  func testATakeAnsweredAfterTheAppWasPutAwayForGoodGoesBack() async throws {
    let v = keeper.join(scout)
    holding = true
    let taking = Task { try await v.take() }
    await pass(0)
    keeper.seen(false)
    await pass(6)
    holding = false
    hold?.resume()
    try await taking.value
    await pass(1)
    XCTAssertNil(has["c1"])
  }

  func testTheServerHearsNowAndThenThatYoureUsingItAndOnlyWhileItsYours() async throws {
    let v = keeper.join(scout)
    v.used()
    await pass(1)
    XCTAssertEqual(asked.count, 0)
    try await v.take()
    v.used(); v.used()
    await pass(1)
    XCTAssertEqual(asked.count, 1)
    await pass(15)
    v.used(); v.used()
    await pass(1)
    XCTAssertEqual(asked.map(\.take), [true, true])
  }

  func testSayingYoureUsingItNeverTakesItAgainOnceYouHandedItBack() async throws {
    let v = keeper.join(scout)
    try await v.take()
    await pass(20)
    holding = true
    v.used()
    await pass(0)
    let going = Task { try await v.handBack() }
    await pass(0)
    // on its way back: nothing more is said
    v.used()
    holding = false
    hold?.resume()
    try await going.value
    await pass(1)
    XCTAssertEqual(asked.map(\.take), [true, true, false])
    XCTAssertNil(has["c1"])
  }

  func testGivingItBackAfterATaskWasShownDoesntSayHandBackWasPressed() async throws {
    let v = keeper.join(scout)
    try await v.take()
    try await v.giveBack()
    // nor that the page is gone: the server would keep it for the page that's still open
    XCTAssertEqual(asked.last?.how, .over)
    XCTAssertNil(has["c1"])
  }

  // MARK: the server's rules

  private func body(_ ask: ControlAsk) throws -> [String: AnyHashable] {
    try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(ask)) as? [String: AnyHashable])
  }

  func testWhatTheServerHearsOfEach() throws {
    XCTAssertEqual(try body(ControlAsk(scout, take: true, how: .pressed)), ["take": true, "agent": "scout"])
    // using it takes nothing back that ran out or was handed back elsewhere
    XCTAssertEqual(try body(ControlAsk(scout, take: true, how: .using)), ["take": true, "agent": "scout", "still": true])
    XCTAssertEqual(try body(ControlAsk(scout, take: false, how: .pressed)), ["take": false])
    XCTAssertEqual(try body(ControlAsk(scout, take: false, how: .over)), ["take": false, "note": "The computer is yours again."])
    // closed here: kept while it's open on another device
    XCTAssertEqual(try body(ControlAsk(scout, take: false, how: .closed)), ["take": false, "note": "The computer is yours again.", "left": true])
    XCTAssertEqual(try body(ControlAsk(take: false, agent: "scout", note: "Signed in")), ["take": false, "note": "Signed in"])
  }

  func testControlOfTheWholeComputerIsOfEveryScreenUnlessItWasToSignIn() {
    func holds(_ screen: String?, signin: Bool = false, of agentId: String?, own: Bool = true) -> Bool { ControlKeeper.holds(ownScreens: own, screen: screen, signin: signin, agentId: agentId) }
    XCTAssertTrue(holds(nil, of: "scout"))
    XCTAssertTrue(holds(nil, of: nil))
    XCTAssertTrue(holds("scout", of: "scout"))
    XCTAssertFalse(holds("scout", of: "bex"))
    XCTAssertFalse(holds("scout", of: nil))
    XCTAssertTrue(holds(nil, signin: true, of: nil))
    XCTAssertFalse(holds(nil, signin: true, of: "scout"))
    XCTAssertTrue(holds("scout", of: nil, own: false))
  }

  func testUsingItIsSaidAsThatAndNotAsATake() async throws {
    let v = keeper.join(scout)
    try await v.take()
    await pass(20)
    v.used()
    await pass(1)
    XCTAssertEqual(asked.map(\.how), [.pressed, .using])
  }

  func testWhatTheServerKeepsForAnotherDeviceIsGivenBackByTheNextPageHere() async throws {
    kept = true
    let v = keeper.join(scout)
    try await v.take()
    v.leave()
    await pass(1)
    XCTAssertEqual(asked.map(\.how), [.pressed, .closed])
    XCTAssertNotNil(has["c1"])
    kept = false
    let again = keeper.join(scout)
    again.leave()
    await pass(1)
    XCTAssertEqual(asked.count, 3)
    XCTAssertNil(has["c1"])
  }

  func testAPageStillOpenAfterTheAppWasAwayGivesBackWhatTheServerKept() async throws {
    kept = true
    let v = keeper.join(scout)
    try await v.take()
    keeper.seen(false)
    await pass(6)
    keeper.seen(true)
    XCTAssertNotNil(has["c1"])
    kept = false
    v.leave()
    await pass(1)
    XCTAssertNil(has["c1"])
  }

  func testOnceItsGoneNoLaterPageGivesItBack() async throws {
    kept = true
    let v = keeper.join(scout)
    try await v.take()
    v.leave()
    await pass(1)
    has["c1"] = nil
    keeper.refresh()
    has["c1"] = scout // taken again on the Mac
    keeper.refresh()
    let later = keeper.join(scout)
    later.leave()
    await pass(1)
    XCTAssertEqual(asked.count, 2)
  }

  func testThePageAnAppIsSignedInOnGivesControlBack() async {
    let shared = ScreenId(computerId: "c1")
    has["c1"] = shared // the server gave it, with the sign-in
    keeper.signingIn(shared)
    let v = keeper.join(shared)
    v.leave()
    await pass(1)
    XCTAssertEqual(asked.map(\.how), [.closed])
    XCTAssertNil(has["c1"])
  }

  func testTheWholeComputerStaysWithAnotherPageOfItThatShowsYouInControl() async throws {
    whole = true
    let all = keeper.join(ScreenId(computerId: "c1"))
    try await all.take()
    let one = keeper.join(scout)
    all.leave()
    await pass(1)
    XCTAssertEqual(asked.count, 1)
    one.leave()
    await pass(1)
    XCTAssertEqual(asked.last?.how, .closed)
  }
}
