import Observation
import XCTest
@testable import Wisp

/**
 * The chat's scroll bookkeeping. The 0.1.16 watchdog kills (0x8BADF00D) were a long chat re-measuring
 * its lazy list over and over on the main thread; these pin down the pieces that keep that from happening.
 */
final class ChatScrollTests: XCTestCase {
  // MARK: the ↓ button's "away" state

  /** Runs distances through the band watcher and the hysteresis, as the chat does, from a starting state. */
  private func awayStates(_ distances: [CGFloat], from start: Bool = false) -> [Bool] {
    var away = start
    return distances.map { d in
      away = ChatScroll.away(ChatScroll.band(d), was: away)
      return away
    }
  }

  func testBands() {
    XCTAssertEqual(ChatScroll.band(0), .near)
    XCTAssertEqual(ChatScroll.band(ChatScroll.awayOff - 1), .near)
    XCTAssertEqual(ChatScroll.band(ChatScroll.awayOff), .between)
    XCTAssertEqual(ChatScroll.band(ChatScroll.awayOn), .between)
    XCTAssertEqual(ChatScroll.band(ChatScroll.awayOn + 1), .far)
    // a negative distance (overscroll at the end) is still at the end
    XCTAssertEqual(ChatScroll.band(-40), .near)
  }

  func testAwayTurnsOnFarAndOffNear() {
    XCTAssertEqual(awayStates([0, 100, 300, 400, 300, 250, 200, 0]), [false, false, false, true, true, true, false, false])
  }

  func testInBetweenKeepsWhatItWas() {
    XCTAssertFalse(ChatScroll.away(.between, was: false))
    XCTAssertTrue(ChatScroll.away(.between, was: true))
  }

  /** The old single threshold was 320: a height wobbling around it flipped the button every frame. */
  func testWobbleAroundTheOldThresholdNeverFlips() {
    let wobble: [CGFloat] = Array(repeating: [310, 330], count: 20).flatMap { $0 }
    XCTAssertEqual(Set(awayStates(wobble, from: false)), [false])
    XCTAssertEqual(Set(awayStates(wobble, from: true)), [true])
  }

  func testWobbleAroundEitherThresholdFlipsAtMostOnce() {
    let aroundOn: [CGFloat] = Array(repeating: [ChatScroll.awayOn - 5, ChatScroll.awayOn + 5], count: 20).flatMap { $0 }
    let on = awayStates(aroundOn)
    XCTAssertEqual(zip(on, on.dropFirst()).filter { $0 != $1 }.count, 1, "on once, then stays on")
    XCTAssertTrue(on.last!)

    let aroundOff: [CGFloat] = Array(repeating: [ChatScroll.awayOff + 5, ChatScroll.awayOff - 5], count: 20).flatMap { $0 }
    let off = awayStates(aroundOff, from: true)
    XCTAssertEqual(zip(off, off.dropFirst()).filter { $0 != $1 }.count, 1, "off once, then stays off")
    XCTAssertFalse(off.last!)
  }

  // MARK: following a reply as it streams in

  private typealias Follow = ChatScroll.StreamFollow

  func testFirstChunkFollowsAtOnce() {
    var f = Follow()
    f.height = 1000
    XCTAssertEqual(f.chunk(at: 10), .now)
  }

  func testChunksInsideTheIntervalWaitForItsEnd() {
    var f = Follow()
    f.height = 1000
    XCTAssertEqual(f.chunk(at: 10), .now)
    f.height = 1020
    guard case .after(let wait) = f.chunk(at: 10.05) else { return XCTFail("a chunk 50 ms later waits") }
    XCTAssertEqual(wait, Follow.interval - 0.05, accuracy: 0.0001)
    XCTAssertEqual(f.chunk(at: 10 + Follow.interval), .now, "and follows when the interval is up")
  }

  /** A burst of chunks (one per token) follows at most once per interval. */
  func testABurstFollowsAtMostOncePerInterval() {
    var f = Follow()
    var follows: [Double] = []
    var height: CGFloat = 1000
    for tick in 0..<200 {
      let now = Double(tick) * 0.01 // 100 chunks a second for 2 s
      height += 4
      f.height = height
      if f.chunk(at: now) == .now { follows.append(now) }
    }
    XCTAssertLessThanOrEqual(follows.count, Int(2 / Follow.interval) + 1)
    XCTAssertGreaterThanOrEqual(follows.count, Int(2 / Follow.interval) - 1, "but it still keeps up")
    for (a, b) in zip(follows, follows.dropFirst()) { XCTAssertGreaterThanOrEqual(b - a, Follow.interval - 0.0001) }
  }

  func testNothingNewBelowNoFollow() {
    var f = Follow()
    f.height = 1000
    XCTAssertEqual(f.chunk(at: 10), .now)
    XCTAssertEqual(f.chunk(at: 11), .skip, "same height: the end is already in view")
    XCTAssertFalse(f.looping)
    f.height = 1040
    XCTAssertEqual(f.chunk(at: 12), .now)
  }

  /** The lazy list flipping between two estimates: the follow stops instead of chasing it. */
  func testAHeightComingBackStopsFollowing() {
    var f = Follow()
    var t = 0.0
    func next(_ h: CGFloat) -> Follow.Decision { f.height = h; t += 1; return f.chunk(at: t) }
    XCTAssertEqual(next(3172), .now)
    XCTAssertEqual(next(3594), .now)
    XCTAssertEqual(next(3649), .now)
    XCTAssertEqual(next(3594), .skip, "a height that comes back is the loop")
    XCTAssertTrue(f.looping)
    XCTAssertEqual(next(3649), .skip, "and it stays stopped")
    XCTAssertEqual(next(9999), .skip, "even for a new height, until something real happens")
    f.reset()
    XCTAssertEqual(next(3594), .now, "a new message, a send or ↓ starts it again")
  }

  func testOscillatingHeightsFollowOnlyAFewTimes() {
    var f = Follow()
    var follows = 0
    for i in 0..<1000 {
      f.height = i.isMultiple(of: 2) ? 3594 : 3649
      if f.chunk(at: Double(i)) == .now { follows += 1 }
    }
    XCTAssertLessThanOrEqual(follows, 2)
  }

  func testOldHeightsAreForgotten() {
    var f = Follow()
    var t = 0.0
    f.height = 100; XCTAssertEqual(f.chunk(at: t), .now)
    for h in 1...Follow.remembered { t += 1; f.height = CGFloat(1000 + h); XCTAssertEqual(f.chunk(at: t), .now) }
    t += 1; f.height = 100
    XCTAssertEqual(f.chunk(at: t), .now, "a height from long ago is not a loop")
  }

  func testNoFollowWhileAway() {
    var f = Follow()
    f.height = 1000
    f.away = true
    XCTAssertEqual(f.chunk(at: 10), .skip)
    f.away = false
    XCTAssertEqual(f.chunk(at: 10), .now)
  }

  func testScrollingYourselfHoldsUntilYouAreBackAtTheEnd() {
    var f = Follow()
    var t = 0.0
    func next() -> Follow.Decision { f.height += 30; t += 1; return f.chunk(at: t) }
    f.height = 1000
    XCTAssertEqual(next(), .now)
    f.userScrolled()
    XCTAssertEqual(next(), .skip, "dragging: hands off")
    f.scrollStopped(distance: 200)
    XCTAssertEqual(next(), .skip, "stopped short of the end: still hands off")
    f.scrollStopped(distance: Follow.atEnd)
    XCTAssertEqual(next(), .now, "back at the end: following again")
    f.userScrolled()
    f.reset()
    XCTAssertEqual(next(), .now, "the ↓ button or a new message also ends the hold")
  }

  func testDistanceFromTheEnd() {
    XCTAssertEqual(ChatScroll.distance(contentHeight: 2000, offsetY: 1200, containerHeight: 800), 0)
    XCTAssertEqual(ChatScroll.distance(contentHeight: 2000, offsetY: 700, containerHeight: 800), 500)
    // a bottom content inset is part of what can be scrolled to
    XCTAssertEqual(ChatScroll.distance(contentHeight: 2000, offsetY: 1234, containerHeight: 800, bottomInset: 34), 0)
  }
}

/**
 * The follower's waiting follow. A chat that goes off screen (or switches conversation) drops it, so a late
 * follow can't scroll a chat no one sees: navigation can keep the old chat alive.
 */
extension ChatScrollTests {
  private final class Clock { var now: Double = 10 }

  /** A follower that has just followed once and now has a follow waiting for the interval to end. */
  @MainActor private func waiting(_ clock: Clock, _ follows: @escaping @MainActor () -> Void) -> StreamFollower {
    let follower = StreamFollower(clock: { clock.now })
    follower.state.height = 1000
    follower.chunk(follow: follows)
    follower.state.height = 1040
    clock.now += 0.02
    follower.chunk(follow: follows)
    return follower
  }

  /** Lets the waiting follow's interval (0.16 s left) pass on the real clock. */
  @MainActor private func letTheIntervalPass(_ clock: Clock) async throws {
    clock.now += 1
    try await Task.sleep(for: .seconds(ChatScroll.StreamFollow.interval * 3))
  }

  @MainActor func testAWaitingFollowFiresWhenTheIntervalEnds() async throws {
    let clock = Clock()
    var count = 0
    let follower = waiting(clock) { count += 1 }
    XCTAssertEqual(count, 1, "the first chunk follows at once")
    XCTAssertTrue(follower.hasPending, "the second waits for the interval")
    try await letTheIntervalPass(clock)
    XCTAssertEqual(count, 2, "and follows when it ends")
    XCTAssertFalse(follower.hasPending)
  }

  @MainActor func testCancelStopsAWaitingFollow() async throws {
    let clock = Clock()
    var count = 0
    let follower = waiting(clock) { count += 1 }
    XCTAssertTrue(follower.hasPending)
    follower.cancel()
    XCTAssertFalse(follower.hasPending)
    try await letTheIntervalPass(clock)
    XCTAssertEqual(count, 1, "a cancelled follow never scrolls")
  }

  @MainActor func testCancelKeepsWhatTheFollowerLearned() {
    let clock = Clock()
    let follower = waiting(clock) {}
    let before = follower.state
    follower.cancel()
    XCTAssertEqual(follower.state, before, "only the waiting follow goes")
  }

  @MainActor func testResetAlsoStopsAWaitingFollow() async throws {
    let clock = Clock()
    var count = 0
    let follower = waiting(clock) { count += 1 }
    follower.reset()
    XCTAssertFalse(follower.hasPending)
    try await letTheIntervalPass(clock)
    XCTAssertEqual(count, 1)
  }
}

/** A streamed word redraws the reply being written, not the chat's whole list of messages. */
@MainActor
final class LiveSlotsTests: XCTestCase {
  private final class Flag: @unchecked Sendable { var on = false }

  private func text(_ store: Store, run: String, _ words: String, thread: String? = nil) {
    store.applyLive(runId: run, agentId: "a1", channelId: "c1", threadId: thread, type: "text", text: words)
  }

  func testWordsDoNotChangeWhichRunsAreWriting() {
    let store = Store(loadSession: false, persistToken: { _ in })
    text(store, run: "r1", "Hi")
    XCTAssertEqual(store.streamingIds(in: "c1", thread: nil), ["r1"])

    let listChanged = Flag()
    withObservationTracking { _ = store.streamingIds(in: "c1", thread: nil) } onChange: { listChanged.on = true }
    let lengthChanged = Flag()
    withObservationTracking { _ = store.liveLength(in: "c1", thread: nil) } onChange: { lengthChanged.on = true }

    text(store, run: "r1", " there")
    XCTAssertEqual(store.liveRuns["r1"]?.text, "Hi there")
    XCTAssertEqual(store.liveLength(in: "c1", thread: nil), 8)
    XCTAssertTrue(lengthChanged.on, "what follows the words still hears them")
    XCTAssertFalse(listChanged.on, "the list of runs did not change, so a chat's list is not told to redraw")
  }

  /** The whole path a streamed word takes: the chat screen reads who works where, so nothing there may look changed. */
  func testAStreamedWordDoesNotTouchWhatTheChatReads() {
    let store = Store(loadSession: false, persistToken: { _ in })
    func chunk(_ words: String, thread: String = "null") {
      store.handle(Data(#"{"type":"run_event","runId":"r1","agentId":"a1","channelId":"c1","threadId":\#(thread),"event":{"type":"text","text":"\#(words)"}}"#.utf8))
    }
    chunk("Hi")
    XCTAssertEqual(store.activity["a1"], "Writing…")
    XCTAssertEqual(store.activityChannel["a1"], "c1")

    let changed = Flag()
    withObservationTracking {
      _ = (store.activity, store.activityChannel, store.activityThread, store.activityPath, store.activitySteps, store.activityRun)
    } onChange: { changed.on = true }
    chunk(" there"); chunk(" again")
    XCTAssertEqual(store.liveRuns["r1"]?.text, "Hi there again")
    XCTAssertFalse(changed.on, "each of these redrew the whole message list, for every few words")

    chunk(" now in a thread", thread: #""t1""#)
    XCTAssertTrue(changed.on, "a real change is still seen")
    XCTAssertEqual(store.activityThread["a1"], "t1")
  }

  func testARunStartingOrEndingChangesTheSlots() {
    let store = Store(loadSession: false, persistToken: { _ in })
    text(store, run: "r2", "a")
    text(store, run: "r1", "b")
    text(store, run: "r3", "c", thread: "t1")
    XCTAssertEqual(store.streamingIds(in: "c1", thread: nil), ["r1", "r2"], "oldest first, as the chat shows them")
    XCTAssertEqual(store.streamingIds(in: "c1", thread: "t1"), ["r3"])
    XCTAssertEqual(store.streamingIds(in: "c1", thread: nil), store.streaming(in: "c1", thread: nil).map(\.id))

    let changed = Flag()
    withObservationTracking { _ = store.streamingIds(in: "c1", thread: nil) } onChange: { changed.on = true }
    store.clearLive(agent: "a1")
    XCTAssertTrue(changed.on)
    XCTAssertTrue(store.liveSlots.isEmpty)
  }
}

/** Times read straight from the hub's digits have to match what the formatters say. */
final class WireDateTests: XCTestCase {
  func testMatchesTheFormatters() throws {
    let frac = ISO8601DateFormatter(); frac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let plain = ISO8601DateFormatter()
    // every 17 days and a bit from 1970 to past 2100: leap years, month ends, the 2000 and 2100 centuries
    var t = 0.0
    while t < 4_200_000_000 {
      let d = Date(timeIntervalSince1970: t)
      XCTAssertEqual(Wire.utc(plain.string(from: d)), d)
      let read = try XCTUnwrap(Wire.utc(frac.string(from: d.addingTimeInterval(0.123))))
      XCTAssertEqual(read.timeIntervalSince1970, t + 0.123, accuracy: 0.0005)
      t += 1_500_007
    }
    for s in ["2024-02-29T00:00:00Z", "2100-02-28T23:59:59Z", "2000-02-29T12:00:00.000Z", "2026-12-31T23:59:59.999Z"] {
      XCTAssertEqual(try XCTUnwrap(Wire.utc(s)).timeIntervalSince1970, try XCTUnwrap(plain.date(from: s) ?? frac.date(from: s)).timeIntervalSince1970, accuracy: 0.0005, s)
    }
  }

  func testAnythingElseGoesToTheFormatters() {
    for s in ["", "2026-12-21", "2026-12-21T19:15:04", "2026-12-21T19:15:04+02:00", "2026-12-21T19:15:04.Z", "2026-13-01T00:00:00Z", "2026-02-29T00:00:00Z", "2026-12-21 19:15:04Z", "2026-12-21T19:1x:04Z", "2026-12-21T25:00:00Z"] {
      XCTAssertNil(Wire.utc(s), s)
    }
    XCTAssertEqual(Wire.date("2026-12-21T19:15:04+02:00"), Wire.date("2026-12-21T17:15:04Z"))
    XCTAssertNotNil(Wire.date("2026-12-21"))
  }
}
