import XCTest
@testable import Wisp

@MainActor
final class MarkMotionTests: XCTestCase {
  func testEaseMatchesCSSEndpointsAndLinear() {
    XCTAssertEqual(Ease.linear(0.37), 0.37, accuracy: 1e-9)
    for e in [Ease.ease, .easeIn, .easeOut, .easeInOut, Ease(0.3, 0.6, 0.25, 1)] {
      XCTAssertEqual(e(0), 0)
      XCTAssertEqual(e(1), 1)
    }
    // ease-in-out is symmetric around the middle
    XCTAssertEqual(Ease.easeInOut(0.5), 0.5, accuracy: 1e-4)
    XCTAssertEqual(Ease.easeInOut(0.2) + Ease.easeInOut(0.8), 1, accuracy: 1e-4)
  }

  func testTrackSamplesKeyframesAndHasNoFill() {
    let track = MarkTrack(start: 10, duration: 1, keys: [MarkKey(0, [0]), MarkKey(0.5, [100]), MarkKey(1, [0])])
    XCTAssertNil(track.sample(9.99))
    XCTAssertEqual(track.sample(10.25)?[0] ?? -1, 50, accuracy: 1e-6)
    XCTAssertEqual(track.sample(10.5)?[0] ?? -1, 100, accuracy: 1e-6)
    XCTAssertNil(track.sample(11))
  }

  func testLoopRepeatsAndEndsAfterItsIterations() {
    var loop = MarkTrack(start: 0, duration: 2, iterations: .infinity, keys: [MarkKey(0, [0]), MarkKey(1, [360])])
    XCTAssertEqual(loop.sample(5)?[0] ?? -1, 180, accuracy: 1e-6)
    XCTAssertFalse(loop.end.isFinite)
    // finishing lets the turn it is on complete
    loop.iterations = 3
    XCTAssertEqual(loop.end, 6)
    XCTAssertNil(loop.sample(6.01))
  }

  func testNothingPlaysAtRest() {
    let mark = MarkMotion(size: 40)
    XCTAssertFalse(mark.running)
    XCTAssertEqual(mark.pose(at: .infinity), MarkPose())
  }

  func testReducedMotionMovesOnlyFade() {
    let mark = MarkMotion(size: 40)
    mark.launch(reduced: true)
    let t = MarkMotion.now() + 0.1
    let pose = mark.pose(at: t)
    XCTAssertEqual(pose.offset, .zero)
    XCTAssertEqual(pose.rotation, 0)
    XCTAssertEqual(pose.scaleX, 1)
    XCTAssertLessThan(pose.opacity, 1)
    mark.jolly(reduced: true)
    XCTAssertEqual(mark.pose(at: MarkMotion.now() + 0.3).rotation, 0)
    mark.reset()
  }

  func testPullGrowsOnlyWhileDragging() {
    let mark = MarkMotion(size: 28)
    mark.setPull(32, dragging: true, reduced: false)
    XCTAssertEqual(mark.base.grow, 0.5, accuracy: 1e-6)
    XCTAssertGreaterThan(mark.base.rotation, 0)
    // let go: it can shrink with the list but never grow back
    mark.setPull(60, dragging: false, reduced: false)
    XCTAssertEqual(mark.base.grow, 0.5, accuracy: 1e-6)
    mark.setPull(10, dragging: false, reduced: false)
    XCTAssertLessThan(mark.base.grow, 0.5)
  }
}

/** The face on a sphere and the steps around a message: the same numbers as the web's bubbleMath.ts and bubbleSequence.ts. */
final class BubbleMotionTests: XCTestCase {
  func testTheGlassShineAndRimTurnWithTheFace() {
    let f = BubbleMath.glassFor(yaw: 0, pitch: 0)
    XCTAssertEqual(f.glassX, 50, accuracy: 1e-9)
    XCTAssertEqual(f.glassY, 54, accuracy: 1e-9)
    let right = BubbleMath.glassFor(yaw: 28, pitch: 0)
    XCTAssertGreaterThan(right.glassX, 50)
    XCTAssertEqual(right.rimTurn, 22.4, accuracy: 1e-9)
    XCTAssertLessThan(BubbleMath.glassFor(yaw: 0, pitch: 14).glassY, 54)
  }

  func testItRestsAsTheReferenceAppsRestRotation() {
    XCTAssertEqual(BubblePose.rest.yaw, 33.293, accuracy: 1e-3)
    XCTAssertEqual(BubblePose.rest.pitch, 15.896, accuracy: 1e-3)
    XCTAssertEqual(BubblePose.rest.roll, -25.385, accuracy: 1e-3)
  }

  private func run(_ s: BubbleSeq?, _ from: Double, _ to: Double, _ sig: BubbleSeq.Signals) -> BubbleSeq? {
    var s = s, t = from
    while let cur = s, t < to { t = min(to, t + 1.0 / 60); s = cur.step(t, sig) }
    return s
  }

  private let busy = BubbleSeq.Signals(working: true, streaming: false, tool: "WebSearch", progress: "1")
  private let writing = BubbleSeq.Signals(working: true, streaming: true, tool: nil, progress: "2")

  func testYouSendItPopsInAndGoesStraightIntoTheLookForWhatItIsDoing() {
    var s: BubbleSeq? = .work(0)
    XCTAssertEqual(BubbleSeq.work(0).lookAt(0).state, .thinking)
    XCTAssertEqual(BubbleSeq.work(0).lookAt(0).appear, 0)
    s = run(s, 0, 0.1, .init())
    XCTAssertEqual(s?.phase, .turn)
    s = run(s, 0.1, 1, busy)
    XCTAssertEqual(s?.phase, .work)
    XCTAssertEqual(s?.look, .searching)
    XCTAssertEqual(s?.chatState, .working)
    XCTAssertEqual(s?.lookAt(1).state, .searching)
  }

  func testItChangesLookAsTheWorkDoesAndWritesTheReplyLast() {
    var s: BubbleSeq? = .work(0)
    s = run(s, 0, 1, .init(working: true, streaming: false, tool: nil, progress: "0"))
    XCTAssertEqual(s?.look, .thinking)
    s = run(s, 1, 2, .init(working: true, streaming: false, tool: "Read", progress: "1"))
    XCTAssertEqual(s?.look, .reading)
    s = run(s, 2, 3, .init(working: true, streaming: false, tool: "Edit", progress: "2"))
    XCTAssertEqual(s?.look, .writing)
    s = run(s, 3, 5, writing)
    XCTAssertEqual(s?.look, .streaming)
    // words streaming in is not the reply landing: the avatar stays
    XCTAssertEqual(s?.chatState, .working)
  }

  func testItCelebratesForFiveAndAHalfSecondsWhenTheReplyLandsAndTheAvatarIsGoneAtOnce() {
    var s = run(.work(0), 0, 5, busy)
    s = BubbleSeq.land(s, 5)
    XCTAssertNil(s?.chatState)
    s = run(s, 5, 5.05, .init())
    XCTAssertEqual(s?.phase, .done)
    XCTAssertEqual(s?.lookAt(5.05).state, .finished)
    s = run(s, 5.05, 5 + BubbleSeq.duration(.work, .done) - 0.2, .init())
    XCTAssertEqual(s?.phase, .done)
    XCTAssertNil(run(s, 10.3, 10.7, .init()))
  }

  func testAReplyThatLandsBeforeItGotGoingStillPopsInAndWorksForAMoment() {
    var s = run(.work(0), 0, 0.1, .init())
    s = BubbleSeq.land(s, 0.1)
    s = run(s, 0.1, 0.3, .init())
    XCTAssertEqual(s?.phase, .work)
    s = run(s, 0.3, 0.55, .init())
    XCTAssertEqual(s?.phase, .done)
  }

  func testItSlumpsWithASadFaceWhenTheWorkStopsWithNoReplyForThreeSeconds() {
    var s = run(.work(0), 0, 3, busy)
    s = run(s, 3, 4.5, .init())
    XCTAssertEqual(s?.phase, .failed)
    XCTAssertEqual(s?.lookAt(4.5).state, .failed)
    s = run(s, 4.5, 6.9, .init())
    XCTAssertEqual(s?.phase, .failed)
    XCTAssertNil(run(s, 6.9, 7.9, .init()))
    // a run that fails slumps too
    let f = run(run(.work(0), 0, 2, busy), 2, 2.1, .init(working: true, streaming: false, failed: true))
    XCTAssertEqual(f?.phase, .failed)
  }

  func testItDozesOffWhenItHasSatOnOneThingForTwoMinutes() {
    var s = run(.work(0), 0, 100, busy)
    XCTAssertEqual(s?.look, .searching)
    s = run(s, 100, 125, busy)
    XCTAssertEqual(s?.look, .drowsy)
    // anything new wakes it
    s = run(s, 125, 126, .init(working: true, streaming: false, tool: "WebSearch", progress: "2"))
    XCTAssertEqual(s?.look, .searching)
  }

  func testItWaitsForTheWorkToStartThenGivesUpAndAnIncomingMessageHops() {
    var s = run(.work(0), 0, BubbleSeq.startGrace - 1, .init())
    XCTAssertEqual(s?.phase, .work)
    s = run(s, BubbleSeq.startGrace - 1, BubbleSeq.startGrace + 4, .init())
    XCTAssertNil(s)
    let hi = BubbleSeq.land(nil, 0)
    XCTAssertEqual(hi.kind, .incoming)
    XCTAssertEqual(run(hi, 0, 0.3, .init())?.phase, .hop)
    XCTAssertNil(run(hi, 0, 6, .init()))
    XCTAssertEqual(BubbleSeq.look(.back, kind: .incoming, u: 1, e: 0.45).pose, .rest)
  }

  func testSendingAgainWhileItWorksKeepsTheSequenceAndAfterItLandsStartsOver() {
    var working = BubbleSeq.work(0)
    working.phase = .work
    XCTAssertEqual(BubbleSeq.sendAgain(working, 5).startedAt, 0)
    var done = BubbleSeq.work(0)
    done.phase = .done
    XCTAssertEqual(BubbleSeq.sendAgain(done, 5).phase, .turn)
    XCTAssertEqual(BubbleSeq.sendAgain(done, 5).startedAt, 5)
    XCTAssertEqual(BubbleSeq.land(done, 6), done)
  }

  func testTheActiveAvatarPopsFromHalfSizeIn180ms() {
    XCTAssertEqual(BubbleFx.pop(0).s, 0.5, accuracy: 1e-9)
    XCTAssertEqual(BubbleFx.pop(0).op, 0, accuracy: 1e-9)
    XCTAssertEqual(BubbleFx.pop(BubbleFx.popS).s, 1, accuracy: 1e-9)
    XCTAssertGreaterThan(BubbleFx.pop(0.09).s, 0.5)
    XCTAssertLessThan(BubbleFx.pop(0.09).s, 1)
    XCTAssertEqual(BubbleFx.dotPx(24), 24 * 0.26, accuracy: 1e-9)
    XCTAssertEqual(BubbleFx.dotPx(10), 5)
  }

  // MARK: the face, the same numbers as the web's bubbleFace.test.ts

  private func fixed(_ v: Double) -> () -> Double { { v } }

  func testAtRestItIsStillAndNeverBlinks() {
    var f = BubbleFace.State(now: 0, rand: fixed(0.3))
    var blinks = 0
    for t in stride(from: 0.0, to: 60000, by: 16) {
      f.step(t, playing: false)
      XCTAssertEqual(f.out, BubblePose.rest)
      if f.blinkClosed(t) > 0 { blinks += 1 }
    }
    XCTAssertEqual(blinks, 0)
    XCTAssertFalse(f.moving(1000))
  }

  func testPlayingBridgesIn350msThenPlaysTheClipsInTurnAndBlinksWhereTheyDo() {
    var f = BubbleFace.State(now: 0, rand: fixed(0))
    var starts: [Double] = []
    var last = -1e9
    for t in stride(from: 0.0, through: BubbleFace.bridgeMs + 4200, by: 1000.0 / 120) {
      f.step(t, playing: true, compact: true)
      if f.blinkT0 != last && f.blinkT0 > 0 { last = f.blinkT0; starts.append(f.blinkT0) }
    }
    // the quiet clip (4 s) blinks at 1.48 s and 3.46 s into itself
    XCTAssertEqual(starts.count, 2)
    XCTAssertEqual((starts[0] - BubbleFace.bridgeMs) / 1000, 1.48, accuracy: 0.05)
    XCTAssertEqual((starts[1] - starts[0]) / 1000, 1.98, accuracy: 0.05)
    XCTAssertEqual(BubbleFace.idleSeq.map(\.d), [4, 4, 6, 4, 6])
  }

  func testABlinkIsTheReferenceAppsTwoSixtyMilliseconds() {
    XCTAssertEqual(BubbleFace.blinkAt(0), 0)
    XCTAssertGreaterThan(BubbleFace.blinkAt(40), 0.1)
    XCTAssertEqual(BubbleFace.blinkAt(100), 1)
    XCTAssertEqual(BubbleFace.blinkAt(125), 1)
    XCTAssertLessThan(BubbleFace.blinkAt(200), 1)
    XCTAssertEqual(BubbleFace.blinkAt(BubbleFace.blinkMs + 1), 0)
    let held = (0..<260).filter { BubbleFace.blinkAt(Double($0)) == 1 }.count
    XCTAssertTrue((30...40).contains(held))
  }

  func testItReturnsToRestIn350msWhenItStopsPlaying() {
    var f = BubbleFace.State(now: 0, rand: fixed(0))
    for t in stride(from: 0.0, through: 2000, by: 16) { f.step(t, playing: true) }
    f.step(2016, playing: false)
    XCTAssertEqual(f.mode, .leave)
    for t in stride(from: 2016.0, through: 2016 + BubbleFace.bridgeMs + 20, by: 16) { f.step(t, playing: false) }
    XCTAssertEqual(f.mode, .rest)
    XCTAssertEqual(f.out, BubblePose.rest)
  }

  func testATapPlaysItFor1600msThenItRestsAgain() {
    var f = BubbleFace.State(now: 0, rand: fixed(0))
    f.tap(1000)
    for t in stride(from: 1000.0, through: 2400, by: 16) { f.step(t, playing: false) }
    XCTAssertNotEqual(f.mode, .rest)
    for t in stride(from: 2400.0, through: 3500, by: 16) { f.step(t, playing: false) }
    XCTAssertEqual(f.mode, .rest)
  }

  func testAFromASequenceBridgesBackToRest() {
    var f = BubbleFace.State(now: 0, rand: fixed(0))
    f.from(100, pose: .front)
    f.step(100 + BubbleFace.bridgeMs / 2, playing: false)
    XCTAssertGreaterThan(f.out.yaw, 0)
    XCTAssertLessThan(f.out.yaw, BubblePose.rest.yaw)
    f.step(100 + BubbleFace.bridgeMs + 1, playing: false)
    XCTAssertEqual(f.out, BubblePose.rest)
  }

  func testTheGazeIsSmallerOnABallAndAdaptsToADrop() {
    XCTAssertEqual(BubbleFace.gazeBall.yaw, 18); XCTAssertEqual(BubbleFace.gazeOther.yaw, 26)
    var ball = BubbleFace.State(now: 0, rand: fixed(0)), cap = ball
    for t in stride(from: 0.0, through: 3000, by: 16) {
      ball.step(t, playing: true, look: (1, 1), form: .round)
      cap.step(t, playing: true, look: (1, 1), form: .capsule)
    }
    XCTAssertEqual(ball.out.yaw - ball.pose.yaw, 18, accuracy: 0.001)
    XCTAssertEqual(cap.out.pitch - cap.pose.pitch, 19, accuracy: 0.001)
  }

  private let frameMs = 1000.0 / 60

  /** where the front of the face points, in radii: what carries the eyes */
  private func front(_ f: BubbleFace.State) -> (x: Double, y: Double, z: Double) {
    let yaw = (f.out.yaw + f.spin) * Double.pi / 180, pitch = f.out.pitch * Double.pi / 180
    return (sin(yaw) * cos(pitch), sin(pitch), cos(yaw) * cos(pitch))
  }

  /** one frame on, and the eyes didn't jump: the fastest turn stays under 0.12 of the radius and 5 degrees of lean a frame */
  private func smoothStep(_ f: inout BubbleFace.State, _ t: Double, playing: Bool, file: StaticString = #filePath, line: UInt = #line) {
    let a = front(f), roll = f.out.roll
    f.step(t, playing: playing)
    let b = front(f)
    XCTAssertLessThan(hypot(hypot(b.x - a.x, b.y - a.y), b.z - a.z), 0.12, "moved at \(t) ms", file: file, line: line)
    XCTAssertLessThan(abs(f.out.roll - roll), 5, "rolled at \(t) ms", file: file, line: line)
  }

  /** a face that has been playing until `at` seconds after its first clip began (`rand` picks that clip), and the time then */
  private func played(_ rand: Double, until at: Double) -> (BubbleFace.State, Double) {
    var f = BubbleFace.State(now: 0, rand: fixed(rand)), t = 0.0
    while f.mode != .clip { t += frameMs; f.step(t, playing: true) }
    let began = f.clipT0
    while t < began + at * 1000 { t += frameMs; f.step(t, playing: true) }
    return (f, t)
  }

  func testTheFaceNeverJumpsInAFrameThroughTwoRoundsOfTheIdleOrder() {
    var f = BubbleFace.State(now: 0, rand: fixed(0))
    var clips = [f.seq]
    for t in stride(from: 0.0, through: 50_000, by: frameMs) {
      smoothStep(&f, t, playing: true)
      if f.seq != clips.last { clips.append(f.seq) }
    }
    XCTAssertEqual(clips, [0, 1, 2, 3, 4, 0, 1, 2, 3, 4, 0])
  }

  func testNoPauseIsAddedWhereOneClipEndsAsTheNextStarts() {
    var f = BubbleFace.State(now: 0, rand: fixed(0))
    var turned: [Bool] = []
    for t in stride(from: 0.0, through: 50_000, by: frameMs) {
      let was = f
      f.step(t, playing: true)
      guard f.seq != was.seq else { continue }
      // either way it goes from the moment the clip ended: straight into the next, or into the turn to it
      let ended = was.clipT0 + BubbleFace.idleSeq[was.seq].d * 1000
      XCTAssertEqual(f.mode == .clip ? f.clipT0 : f.t0, ended, "at \(t) ms")
      turned.append(f.mode == .enter)
    }
    // B to B, B to D, D to B, B to A, A to B, twice over: only the joins with D turn
    XCTAssertEqual(turned, [false, true, true, false, false, false, true, true, false, false])
  }

  func testStoppingDuringTheFullTurnFinishesTheTurnThenRests() {
    // clip A ends in a full turn, from 4.1 to 5.75 s
    for at in [4.15, 4.6, 4.9, 5.2, 5.6] {
      var (f, t) = played(0.9, until: at)
      XCTAssertGreaterThan(abs(f.spin.remainder(dividingBy: 360)), 0.5, "part way round at \(at) s")
      let stop = t
      var round = f.spin
      while f.mode != .rest && t < stop + 3000 {
        t += frameMs
        smoothStep(&f, t, playing: false)
        if f.mode == .clip { round = f.spin }
        // the view goes on drawing for as long as it takes
        if f.mode != .rest { XCTAssertTrue(f.moving(t)) }
      }
      XCTAssertEqual(round, 360, accuracy: 0.5, "the turn is done before it leaves, stopped at \(at) s")
      XCTAssertEqual(f.mode, .rest)
      XCTAssertEqual(f.out, BubblePose.rest)
      XCTAssertEqual(t - stop, (5.75 - at) * 1000 + BubbleFace.bridgeMs, accuracy: 60)
    }
  }

  func testStoppingAnywhereElseLeavesAtOnce() {
    // in a quiet clip, in D, in A before its turn and after it, and on the turn from B to D
    for (rand, at) in [(0.0, 2.0), (0.4, 3.0), (0.9, 2.0), (0.9, 4.0), (0.9, 5.9), (0.2, 4.2)] {
      var (f, t) = played(rand, until: at)
      let was = f.out
      t += frameMs
      f.step(t, playing: false)
      XCTAssertEqual(f.mode, .leave, "clip \(rand) at \(at) s")
      XCTAssertEqual(f.out, was, "it turns back from where it was")
      XCTAssertEqual(f.spin.truncatingRemainder(dividingBy: 360), 0)
      let left = t
      while f.mode != .rest && t < left + 1000 { t += frameMs; f.step(t, playing: false) }
      XCTAssertEqual(t - left, BubbleFace.bridgeMs, accuracy: 20)
    }
  }

  func testALongGapBetweenStepsLeavesNothingBehind() {
    // playing, then an hour with no step: it is at the start of the first clip it had to turn to, and blinks there as ever
    var (f, _) = played(0, until: 1)
    f.step(3_600_000, playing: true)
    XCTAssertEqual(f.mode, .clip)
    XCTAssertEqual(f.seq, 2)
    XCTAssertEqual(f.clipT0, 3_600_000)
    XCTAssertEqual(f.fired, 0)
    for t in stride(from: 3_600_000, through: 3_605_000, by: frameMs) { smoothStep(&f, t, playing: true) }
    XCTAssertEqual(f.fired, BubbleFace.clipD.blinks.count)
    // stopped part way round, then a minute with no step: it turns back to rest
    var (g, t) = played(0.9, until: 4.9)
    t += 60_000
    g.step(t, playing: false)
    XCTAssertEqual(g.mode, .leave)
    // and a tap right then plays it again from where it is, with no jump
    var tapped = g
    tapped.tap(t)
    smoothStep(&tapped, t + frameMs, playing: false)
    XCTAssertEqual(tapped.mode, .enter)
    g.step(t + BubbleFace.bridgeMs + 1, playing: false)
    XCTAssertEqual(g.mode, .rest)
    XCTAssertEqual(g.out, BubblePose.rest)
  }
}

/**
 * "The eyes fit every shape and stay clear of the rainbow rim" (web: bubbleFit.test.ts): each shape's
 * real outline (BubbleForm.parts, with the same corner rules as the painter) against both pills'
 * edges, at every pose the face can take. Distances are fractions of the bubble's size.
 */
@MainActor
final class BubbleFitTests: XCTestCase {
  private typealias Pt = (x: Double, y: Double)
  private let sizes: [CGFloat] = [24, 26, 30, 40, 52, 80, 150, 400]

  /** a part's outline as a polygon in the bubble's box (0...1) */
  private func outline(_ part: BubbleForm.Part) -> [Pt] {
    let r = part.rect
    let w = Double(r.width), h = Double(r.height)
    var rx = part.radii.x.map { $0 < 0 ? min(w, h) / 2 : Double($0) * w }
    var ry = part.radii.y.map { $0 < 0 ? min(w, h) / 2 : Double($0) * h }
    let f = min(1, w / max(rx[0] + rx[1], 1e-6), w / max(rx[3] + rx[2], 1e-6), h / max(ry[0] + ry[3], 1e-6), h / max(ry[1] + ry[2], 1e-6))
    rx = rx.map { $0 * f }; ry = ry.map { $0 * f }
    let l = Double(r.minX), t = Double(r.minY)
    var pts: [Pt] = []
    func arc(_ cx: Double, _ cy: Double, _ ax: Double, _ ay: Double, _ a0: Double, _ a1: Double) {
      for i in 0...48 { let a = a0 + (a1 - a0) * Double(i) / 48; pts.append((cx + ax * cos(a), cy + ay * sin(a))) }
    }
    let pi = Double.pi
    arc(l + rx[0], t + ry[0], rx[0], ry[0], pi, 1.5 * pi)
    arc(l + w - rx[1], t + ry[1], rx[1], ry[1], 1.5 * pi, 2 * pi)
    arc(l + w - rx[2], t + h - ry[2], rx[2], ry[2], 0, 0.5 * pi)
    arc(l + rx[3], t + h - ry[3], rx[3], ry[3], 0.5 * pi, pi)
    guard part.rotation != 0 else { return pts }
    let mx = l + w / 2, my = t + h / 2, a = part.rotation * pi / 180
    return pts.map { (mx + ($0.x - mx) * cos(a) - ($0.y - my) * sin(a), my + ($0.x - mx) * sin(a) + ($0.y - my) * cos(a)) }
  }
  private func inside(_ poly: [Pt], _ x: Double, _ y: Double) -> Bool {
    var c = false
    var j = poly.count - 1
    for i in 0..<poly.count {
      let a = poly[i], b = poly[j]
      if (a.y > y) != (b.y > y), x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x { c.toggle() }
      j = i
    }
    return c
  }
  private func edge(_ poly: [Pt], _ x: Double, _ y: Double) -> Double {
    var m = Double.infinity
    for i in 0..<poly.count {
      let a = poly[i], b = poly[(i + 1) % poly.count]
      let dx = b.x - a.x, dy = b.y - a.y
      let k = max(0, min(1, ((x - a.x) * dx + (y - a.y) * dy) / max(dx * dx + dy * dy, 1e-12)))
      m = min(m, hypot(x - a.x - k * dx, y - a.y - k * dy))
    }
    return m
  }

  /**
   * How far a point is inside the rim's inner edge, as a fraction of the bubble (negative: in the rim or
   * outside). Round has the soft rim (BubbleFace.softRim: clear to 84% of the radius and full at 96% on a big
   * bubble, thinner in proportion down to a floor in pt), taken at the middle of the fade; every other body a
   * hard ring (3% of the size between 1.2 and 2.4pt). The smaller balls of a double or cluster are kept out of altogether.
   */
  private func room(_ shape: BubbleForm, _ size: CGFloat, _ polys: [[Pt]], _ x: Double, _ y: Double) -> Double {
    let soft = BubbleFace.softRim(radius: size / 2)
    let rim = shape == .round ? 0.5 * (1 - Double(soft.from + soft.to) / 2) : Double(max(1.2, min(2.4, size * 0.03))) / Double(size)
    let d = edge(polys[0], x, y)
    var s = (inside(polys[0], x, y) ? d : -d) - rim
    for other in polys.dropFirst() { s = min(s, inside(other, x, y) ? -edge(other, x, y) : edge(other, x, y)) }
    return s
  }

  private func poses(_ form: BubbleForm, step: Double = 1.0 / 20, gazeEvery: Int = 3) -> [(String, BubblePose)] {
    var base: [(String, BubblePose)] = [("rest", .rest), ("facing you", .front)]
    for (id, c) in [("B", BubbleFace.clipB), ("D", BubbleFace.clipD), ("A", BubbleFace.clipA)] {
      for t in stride(from: 0.0, through: c.d + 1e-9, by: step) { base.append(("clip \(id) \(t)", BubbleFace.clipPose(c, t))) }
    }
    var out = base
    let g = BubbleEyes.spec(form).ball ? BubbleFace.gazeBall : BubbleFace.gazeOther
    for (i, b) in base.enumerated() where i % gazeEvery == 0 {
      for (gx, gy) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0), (1.0, 1.0), (-1.0, -1.0), (1.0, -1.0), (-1.0, 1.0)] {
        out.append(("\(b.0) + gaze \(gx),\(gy)", BubblePose(yaw: b.1.yaw + g.yaw * gx, pitch: b.1.pitch + g.pitch * gy, roll: b.1.roll)))
      }
    }
    for u in stride(from: 0.0, through: 1.0, by: 0.05) {
      for b in base.prefix(2) { out.append(("\(b.0) + nod \(u)", BubblePose(yaw: b.1.yaw, pitch: b.1.pitch + BubbleMath.nodPitch(u), roll: b.1.roll))) }
      // Send and working: rest to facing you, then the happy wobble
      out.append(("send \(u)", BubblePose(yaw: BubblePose.rest.yaw * (1 - u), pitch: BubblePose.rest.pitch * (1 - u), roll: BubblePose.rest.roll * (1 - u))))
      for w in [-1.0, 1.0] { out.append(("happy \(u) \(w)", BubblePose(yaw: 6 * w, pitch: 5, roll: 9 * w))) }
    }
    return out
  }
  private func calm(_ form: BubbleForm) -> [(String, BubblePose)] { poses(form).filter { !$0.0.contains("gaze") && !$0.0.hasPrefix("clip A") } }
  private func eyes(_ form: BubbleForm, _ pose: BubblePose, blink: Double = 0) -> [[Pt]] {
    BubbleEyes.outlines(form, pose: pose, blink: blink).compactMap { $0 }.map { $0.map { (Double($0.x), Double($0.y)) } }
  }
  private func width(_ pts: [Pt]) -> Double { pts.map(\.x).max()! - pts.map(\.x).min()! }
  private func height(_ pts: [Pt]) -> Double { pts.map(\.y).max()! - pts.map(\.y).min()! }

  func testEveryShapeIsListedAndHasItsOwnEyesAtTheReferenceAppsProportions() {
    XCTAssertEqual(BubbleForm.allCases.count, 6)
    // the reference app's table over how wide its body is, against ours over our own body's half-width
    let theirs: [BubbleForm: (Double, Double, Double, Double, Double)] = [
      .round: (0.2392, 0.5244, 0.52, 0.945, 0.5), .blob: (0.2392, 0.5244, 0.52, 0.945, 0.5), .squircle: (0.2392, 0.5244, 0.5632, 0.936, 0.5),
      .egg: (0.2392, 0.5244, 0.433664, 0.858, 0.44), .drop: (0.207792, 0.455544, 0.452608, 0.77, 0.41), .capsule: (0.2132, 0.4674, 0.587776, 0.998, 0.5),
    ]
    for (form, t) in theirs {
      let s = BubbleEyes.spec(form)
      XCTAssertEqual(s.w / t.4, t.0 / t.3, accuracy: 0.001)
      XCTAssertEqual(s.h / t.4, t.1 / t.3, accuracy: 0.001)
      XCTAssertEqual(s.gap / t.4, t.2 / t.3, accuracy: 0.001)
      XCTAssertGreaterThan(s.h / s.w, 2.1)
      XCTAssertLessThan(s.h / s.w, 2.3)
      XCTAssertGreaterThanOrEqual(s.w * 24, 2.5, "\(form) eye width at 24pt")
    }
  }

  func testEachEyeIsACapsuleFlatFacingYouAndTheTwoAreLevelAndEvenlySpaced() {
    for form in BubbleForm.allCases {
      let e = eyes(form, .front)
      XCTAssertEqual(e.count, 2)
      XCTAssertLessThanOrEqual(width(e[0]), BubbleEyes.spec(form).w + 1e-6)
      let mid = { (p: [Pt]) in ((p.map(\.x).max()! + p.map(\.x).min()!) / 2, (p.map(\.y).max()! + p.map(\.y).min()!) / 2) }
      XCTAssertEqual(mid(e[0]).1, mid(e[1]).1, accuracy: 1e-3)
      XCTAssertEqual(0.5 - mid(e[0]).0, mid(e[1]).0 - 0.5, accuracy: 1e-3)
    }
  }

  func testTheSquircleKeepsItsEyesFlatAndTheBallBendsThem() {
    let sq0 = width(eyes(.squircle, .front)[1]), sq30 = width(eyes(.squircle, BubblePose(yaw: 30, pitch: 0, roll: 0))[1])
    XCTAssertEqual(sq0, BubbleEyes.spec(.squircle).w, accuracy: 1e-4)
    XCTAssertEqual(sq30, BubbleEyes.spec(.squircle).w * cos(30 * Double.pi / 180), accuracy: 0.01)
    XCTAssertLessThan(width(eyes(.round, BubblePose(yaw: 40, pitch: 0, roll: 0))[1]), width(eyes(.round, .front)[1]))
  }

  func testABlinkClosesToADashAsWideAsBeforeAndFortyTwoPercentOfThatTall() {
    for form in BubbleForm.allCases {
      let open = eyes(form, .front)[1], shut = eyes(form, .front, blink: 1)[1]
      XCTAssertLessThan(height(shut), height(open) * 0.45)
      XCTAssertGreaterThan(width(shut), width(open) * 0.95)
      XCTAssertEqual(height(shut) / width(shut), BubbleEyes.dash, accuracy: 0.1)
    }
  }

  func testNoEyeEverTouchesTheRimInAnyPoseAtAnySizeAndTheGapIsKept() {
    for form in BubbleForm.allCases {
      let all = poses(form)
      for size in sizes {
        var worst = Double.infinity, where_ = ""
        for (name, pose) in all {
          let r = BubbleRim.eyeRoom(form, size, pose)
          if r < worst { worst = r; where_ = name }
        }
        XCTAssertGreaterThanOrEqual(worst, BubbleRim.eyeGap(size) * 0.85, "\(form) at \(size), worst at \(where_)")
      }
    }
  }

  func testTheDashOfABlinkAndTheHappyArchesStayOffTheRimToo() {
    for form in BubbleForm.allCases {
      for size in [CGFloat(24), 52, 150] {
        for (name, pose) in poses(form, step: 0.1, gazeEvery: 4) {
          XCTAssertGreaterThanOrEqual(BubbleRim.eyeRoom(form, size, pose, blink: 1), 0, "\(form) \(size) \(name) blink")
        }
        for (name, pose) in poses(form, step: 0.2, gazeEvery: 8) {
          XCTAssertGreaterThanOrEqual(BubbleRim.eyeRoom(form, size, pose, mode: .happy), 0, "\(form) \(size) \(name) happy")
        }
      }
    }
  }

  func testNothingWellClearIsMovedAndTheTurnIsNeverCut() {
    for form in BubbleForm.allCases {
      for size in [CGFloat(52), 150] {
        XCTAssertEqual(BubbleRim.shift(form, size, .front).x, 0)
        XCTAssertEqual(BubbleRim.shift(form, size, BubblePose(yaw: 8, pitch: 4, roll: 0)).y, 0)
      }
    }
  }

  func testEyesSlideSmoothlyAlongATurnAndFromOneSizeToTheNext() {
    for form in BubbleForm.allCases {
      for size in [CGFloat(24), 52, 150] {
        for dir in [(1.0, 0.0, 0.0), (-1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, -1.0, 0.0), (0.7, 0.7, 0.0), (-0.7, 0.7, -0.5), (0.7, -0.7, 0.5)] {
          var last: (x: Double, y: Double)?
          for a in stride(from: 0.0, through: 70, by: 0.25) {
            let s = BubbleRim.shift(form, size, BubblePose(yaw: dir.0 * a, pitch: dir.1 * a, roll: dir.2 * a))
            if let l = last { XCTAssertLessThan(hypot(s.x - l.x, s.y - l.y), 0.5 / Double(size) + 0.003, "\(form) \(size) \(dir) \(a)") }
            last = s
          }
        }
      }
      for p in [BubblePose.rest, BubblePose(yaw: 30, pitch: 20, roll: -10), BubblePose(yaw: -30, pitch: 15, roll: 0), BubblePose(yaw: 20, pitch: -20, roll: 0)] {
        var last: (x: Double, y: Double)?
        for size in stride(from: 24, through: 160, by: 1) {
          let s = BubbleRim.shift(form, CGFloat(size), p)
          if let l = last { XCTAssertLessThan(hypot(s.x - l.x, s.y - l.y), 0.012, "\(form) \(size)") }
          last = s
        }
      }
    }
  }

  func testEyesStayOnTheBodyAndTheClipIsTheRimsInnerEdge() {
    for form in BubbleForm.allCases {
      let poly = form.parts.map(outline)[0]
      for size in [CGFloat(24), 52, 150] {
        let clip = BubbleRim.clip(form, size)
        XCTAssertGreaterThan(clip.count, 30)
        for p in clip {
          XCTAssertTrue(inside(poly, Double(p.x), Double(p.y)), "\(form) \(size) clip")
          XCTAssertGreaterThanOrEqual(edge(poly, Double(p.x), Double(p.y)), BubbleRim.rimInset(form, size) - 1e-3, "\(form) \(size) clip in the rim")
        }
        for (name, pose) in poses(form, step: 0.5, gazeEvery: 8) {
          for o in BubbleRim.placed(form, size, pose) { if let o { for p in o { XCTAssertTrue(inside(poly, Double(p.x), Double(p.y)), "\(form) \(name)") } } }
        }
      }
    }
  }

  func testTheRimKeepsTheBigBubblesLookAndThinsTheSmallOnesSmoothly() {
    let big = BubbleFace.softRim(radius: 75)
    XCTAssertEqual(Double(big.from), 0.84, accuracy: 1e-6)
    XCTAssertEqual(Double(big.to), 0.96, accuracy: 1e-6)
    let small = BubbleFace.softRim(radius: 12)
    XCTAssertLessThan(1 - Double(small.from), 0.24)
    XCTAssertGreaterThan(1 - Double(small.from), 0.15)
    var lastRim = BubbleFace.softRim(radius: 12)
    for r in stride(from: 12.5, through: 200, by: 0.5) {
      let s = BubbleFace.softRim(radius: CGFloat(r))
      XCTAssertLessThan(abs(Double(s.from - lastRim.from)), 0.03)
      lastRim = s
    }
  }

  func testEyeWidthAt24ptOnEveryShape() {
    // printed for the PR table: eye width in pt at 24, 52 and 150
    for form in BubbleForm.allCases { print("EYEWIDTH \(form.rawValue) \(BubbleEyes.spec(form).w * 24) \(BubbleEyes.spec(form).w * 52) \(BubbleEyes.spec(form).w * 150)") }
  }
}
