import Observation
import os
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

  /** The keyboard or a taller message box hides the end only if the list was at it, and only by making it shorter. */
  func testGettingShorterHidesTheEnd() {
    let open = ChatScroll.Viewport(height: 640, atEnd: true)
    let away = ChatScroll.Viewport(height: 640, atEnd: false)
    XCTAssertTrue(ChatScroll.Viewport(height: 330, atEnd: false).hidesEnd(was: open), "the keyboard came up")
    XCTAssertFalse(ChatScroll.Viewport(height: 330, atEnd: false).hidesEnd(was: away), "reading further up")
    XCTAssertFalse(ChatScroll.Viewport(height: 640, atEnd: true).hidesEnd(was: ChatScroll.Viewport(height: 330, atEnd: true)), "the keyboard went away")
    XCTAssertFalse(ChatScroll.Viewport(height: 640, atEnd: false).hidesEnd(was: open), "scrolling up")
  }

  func testANewMessageFollowsAtTheEndOrWhenItIsYours() {
    XCTAssertTrue(ChatScroll.follows(away: false, mine: false))
    XCTAssertTrue(ChatScroll.follows(away: true, mine: true))
    XCTAssertFalse(ChatScroll.follows(away: true, mine: false))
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
    XCTAssertEqual(awayStates([0, 50, 150, 250, 150, 110, 50, 0]), [false, false, false, true, true, true, false, false])
  }

  func testInBetweenKeepsWhatItWas() {
    XCTAssertFalse(ChatScroll.away(.between, was: false))
    XCTAssertTrue(ChatScroll.away(.between, was: true))
  }

  /** With one threshold, a height wobbling around it flipped the button every frame. */
  func testWobbleBetweenTheThresholdsNeverFlips() {
    let wobble: [CGFloat] = Array(repeating: [150, 170], count: 20).flatMap { $0 }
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

  /** Back by hand until the ↓ button goes away counts as back at the end, even if short of `atEnd`. */
  func testBackByHandUntilTheButtonGoesFollowsAgain() {
    var f = Follow()
    var t = 0.0
    func next() -> Follow.Decision { f.height += 30; t += 1; return f.chunk(at: t) }
    f.height = 1000
    XCTAssertEqual(next(), .now)
    f.userScrolled()
    f.away = true
    XCTAssertEqual(next(), .skip, "reading back: hands off")
    f.away = false
    f.scrollStopped(distance: 60)
    XCTAssertEqual(next(), .now, "back until the button went away: following again, though short of atEnd")

    // the button showed before the drag began (you were already up), then you came back down
    f.away = true
    f.userScrolled()
    f.away = false
    f.scrollStopped(distance: ChatScroll.awayOff - 1)
    XCTAssertEqual(next(), .now)

    // still between: the button would still show, so still hands off
    f.userScrolled()
    f.away = true
    f.scrollStopped(distance: 150)
    XCTAssertEqual(next(), .skip, "stopped where the button still shows: still hands off")
  }

  /** A small scroll up that never brought the ↓ button out keeps the hold, so it isn't pulled back. */
  func testASmallScrollUpKeepsTheHold() {
    var f = Follow()
    var t = 0.0
    func next() -> Follow.Decision { f.height += 30; t += 1; return f.chunk(at: t) }
    f.height = 1000
    XCTAssertEqual(next(), .now)
    f.userScrolled()
    f.scrollStopped(distance: 60)
    XCTAssertEqual(next(), .skip, "nudged up a little: hands off")
    f.reset()
    XCTAssertFalse(f.leftTheEnd)
  }

  /** While the scroll came to rest the reply grew past `atEnd`: it still counts as back at the end (it used to be left behind for good). */
  func testTheReplyGrowingWhileTheScrollStopsStillFollows() {
    var f = Follow()
    f.height = 1000
    f.userScrolled(offset: 0, distance: 400)
    f.scrolled(offset: 390, distance: 10)
    f.scrollStopped(offset: 400, distance: 90)
    XCTAssertFalse(f.held, "it got to the end; the end moved on")
    // from the end back up, further than `atEnd`: that's reading, however little it is
    f.userScrolled(offset: 400, distance: 0)
    f.scrollStopped(offset: 340, distance: 60)
    XCTAssertTrue(f.held, "scrolled back up from the end")
    // to the end and up again in one drag
    f.userScrolled(offset: 340, distance: 60)
    f.scrolled(offset: 400, distance: 0)
    f.scrollStopped(offset: 300, distance: 100)
    XCTAssertTrue(f.held, "passed the end, then went back up")
  }

  /** What a working agent's picture shows changes with what it does, not with every word it writes. */
  @MainActor func testStreamedWordsDoNotRedrawAgentPictures() {
    let store = Store()
    store.applyLive(runId: "r1", agentId: "a1", channelId: "c1", threadId: nil, type: "text", text: "Hi")
    XCTAssertEqual(store.workState("a1"), .streaming)
    let redrawn = OSAllocatedUnfairLock(initialState: false)
    withObservationTracking { _ = store.workState("a1") } onChange: { redrawn.withLock { $0 = true } }
    store.applyLive(runId: "r1", agentId: "a1", channelId: "c1", threadId: nil, type: "text", text: " there")
    XCTAssertFalse(redrawn.withLock { $0 }, "more words, same picture")
    store.clearLive(agent: "a1")
    XCTAssertTrue(redrawn.withLock { $0 })
    XCTAssertEqual(store.workState("a1"), .thinking)
  }

  func testDistanceFromTheEnd() {
    XCTAssertEqual(ChatScroll.distance(contentHeight: 2000, offsetY: 1200, containerHeight: 800), 0)
    XCTAssertEqual(ChatScroll.distance(contentHeight: 2000, offsetY: 700, containerHeight: 800), 500)
    // measured on an iPhone 17 Pro: at the end, the list under a 146-point header, with its 16 points of padding left
    XCTAssertEqual(ChatScroll.distance(contentHeight: 2962, offsetY: 2202, containerHeight: 598, topInset: 146), 16)
    XCTAssertLessThanOrEqual(16, ChatScroll.StreamFollow.atEnd)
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

/** Which of a chat's messages are built into its (plain, not lazy) list. */
final class MessageWindowTests: XCTestCase {
  private func list(_ range: Range<Int>) -> [Message] {
    range.map { Message(id: "m\($0)", channelId: "c1", author: Actor(kind: .user, id: "u1"), body: "", parts: [], createdAt: String(format: "2026-10-01T00:%06d", $0 + 1000)) }
  }
  private let page = MessageWindow.page

  func testHoldsTheNewestPageAsNewOnesArrive() {
    let window = MessageWindow()
    XCTAssertEqual(window.start(list(0..<5)), 0)
    XCTAssertEqual(window.start(list(0..<200)), 200 - page)
    XCTAssertEqual(window.start(list(0..<201)), 201 - page)
  }

  func testPinnedKeepsWhatIsBuilt() {
    var window = MessageWindow()
    window.pin(list(0..<200))
    XCTAssertEqual(window.start(list(0..<210)), 200 - page, "new ones don't drop the oldest built one")
    // older ones loaded above: the same message is still the oldest built one
    XCTAssertEqual(window.start(list(-60..<210)), 260 - page)
    window.release()
    XCTAssertEqual(window.start(list(0..<210)), 210 - page)
  }

  func testGrowsAPageAtATimeToTheStart() {
    var window = MessageWindow()
    let all = list(0..<(page * 2 + 5))
    window.grow(all)
    XCTAssertEqual(window.start(all), 5)
    window.grow(all)
    XCTAssertEqual(window.start(all), 0)
  }

  func testRevealBuildsAroundAMessage() {
    var window = MessageWindow()
    let all = list(0..<300)
    XCTAssertFalse(window.isMissing("m299", in: all))
    XCTAssertTrue(window.isMissing("m100", in: all))
    XCTAssertFalse(window.isMissing("gone", in: all))
    window.reveal("m100", in: all)
    XCTAssertEqual(window.range(all), (100 - page)..<(100 + page * 2))
    XCTAssertFalse(window.isMissing("m100", in: all))
    XCTAssertTrue(window.isMissing("m299", in: all), "the end isn't built any more")
    XCTAssertFalse(window.reachesEnd)
    window.release()
    XCTAssertTrue(window.reachesEnd)
    XCTAssertEqual(window.built(all), page)
  }

  /** Reading all the way back and down again never holds more than `most` pages: that is what the app measures when it's left. */
  func testReadingBackAndForthHoldsABoundedNumber() {
    var window = MessageWindow()
    let all = list(0..<1000)
    var ups = 0
    while window.start(all) > 0 {
      let before = window.range(all)
      window.grow(all)
      XCTAssertEqual(window.start(all), max(0, before.lowerBound - page))
      window.trimLater(all)
      XCTAssertLessThanOrEqual(window.built(all), page * MessageWindow.most)
      XCTAssertTrue(window.range(all).contains(before.lowerBound), "what's on screen stays")
      ups += 1
      if ups > 100 { return XCTFail("never got to the start") }
    }
    var downs = 0
    while !window.reachesEnd {
      let before = window.range(all)
      window.growLater(all)
      window.trimEarlier(all)
      XCTAssertLessThanOrEqual(window.built(all), page * MessageWindow.most)
      XCTAssertTrue(window.range(all).contains(before.upperBound - 1), "what's on screen stays")
      downs += 1
      if downs > 100 { return XCTFail("never got to the end") }
    }
    XCTAssertEqual(window.end(all), 1000)
    XCTAssertFalse(window.holdsTooMuch(all))
  }

  /** Back after a long while: the reload brought eighty long replies, and only the newest few pages are built. */
  func testAReloadedListIsStillBounded() {
    var window = MessageWindow()
    var all = list(0..<20)
    window.pin(all)
    all = list(20..<100)
    for i in all.indices { all[i].body = String(repeating: "x", count: 6000) }
    XCTAssertLessThanOrEqual(window.built(all), 2 * (MessageWindow.most + 2))
    XCTAssertEqual(window.end(all), 80)
    // reading far back, then a reload with only newer ones: the place is gone, so it's the newest page again
    window.reveal("m30", in: all)
    XCTAssertFalse(window.reachesEnd)
    let newer = list(200..<280)
    window.fit(newer)
    XCTAssertTrue(window.reachesEnd)
    XCTAssertEqual(window.built(newer), page)
  }

  /** However long a reply gets, only so much of it is built at once: its start, or its newest part while it's written. */
  func testAnEndlessMessageIsShownInParts() {
    let pieces = MarkdownText.pieces(String(repeating: String(repeating: "word ", count: 200) + "\n\n", count: 1000))
    let first = MarkdownText.shown(pieces, upTo: MarkdownText.mostShown, newest: false)
    XCTAssertEqual(first.lowerBound, 0)
    XCTAssertLessThan(pieces[first].reduce(0) { $0 + $1.text.utf8.count }, MarkdownText.mostShown + 1)
    XCTAssertGreaterThan(first.count, 10)
    let last = MarkdownText.shown(pieces, upTo: MarkdownText.mostShown, newest: true)
    XCTAssertEqual(last.upperBound, pieces.count)
    XCTAssertEqual(MarkdownText.shown(pieces, upTo: .max, newest: false), 0..<pieces.count)
    XCTAssertEqual(MarkdownText.shown(MarkdownText.pieces("hi"), upTo: 1, newest: false), 0..<1)
  }

  /** Long messages fill a page sooner, and one longer than a page is a page of its own. */
  func testAPageIsBoundedByItsText() {
    var all = list(0..<100)
    for i in 0..<100 { all[i].body = String(repeating: "x", count: 3000) }
    XCTAssertLessThan(MessageWindow().built(all), 5)
    all[99].body = String(repeating: "x", count: 200_000)
    XCTAssertEqual(MessageWindow().built(all), 1)
    XCTAssertEqual(MessageWindow.back(from: 99, in: all), 96)
    XCTAssertEqual(MessageWindow.forward(from: 0, in: all), 3)
  }

  /** the oldest built message is deleted: the next one takes its place, not the newest page */
  func testDeletingTheOldestBuiltKeepsThePlace() {
    var window = MessageWindow()
    var all = list(0..<200)
    window.reveal("m100", in: all)
    let start = window.start(all)
    all.remove(at: start)
    XCTAssertEqual(window.start(all), start)
  }

  func testEmptyList() {
    var window = MessageWindow()
    window.pin([])
    window.grow([])
    XCTAssertEqual(window.start([]), 0)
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
