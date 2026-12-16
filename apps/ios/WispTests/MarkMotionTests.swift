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
  func testFacingYouPutsTheEyesWhereTheyAlwaysWere() {
    let f = BubbleMath.projectFace(yaw: 0, pitch: 0)
    XCTAssertEqual(f.eyes[0].x, 0.365, accuracy: 0.002)
    XCTAssertEqual(f.eyes[1].x, 0.635, accuracy: 0.002)
    XCTAssertEqual(f.eyes[0].y, 0.465, accuracy: 0.002)
    XCTAssertEqual(f.glassX, 50, accuracy: 1e-9)
    XCTAssertEqual(f.wear.a, 1, accuracy: 1e-9)
    XCTAssertEqual(f.wear.tx, 0, accuracy: 1e-9)
  }

  func testTurningSlidesSqueezesAndFades() {
    let right = BubbleMath.projectFace(yaw: 28, pitch: 0)
    XCTAssertGreaterThan(right.eyes[0].x, BubbleMath.eyeRest[0].x)
    XCTAssertLessThan(right.eyes[1].sx, right.eyes[0].sx)
    XCTAssertEqual(right.rimTurn, 22.4, accuracy: 1e-9)
    let back = BubbleMath.projectFace(yaw: 180, pitch: 0)
    XCTAssertEqual(back.eyes[0].opacity, 0)
    XCTAssertEqual(back.wearOpacity, 0)
    // the wear matrix carries each resting eye onto where it went
    let f = BubbleMath.projectFace(yaw: 28, pitch: 14, roll: 16)
    for i in 0..<2 {
      let p = CGPoint(x: BubbleMath.eyeRest[i].x, y: BubbleMath.eyeRest[i].y).applying(f.wear)
      XCTAssertEqual(p.x, f.eyes[i].x, accuracy: 1e-9)
      XCTAssertEqual(p.y, f.eyes[i].y, accuracy: 1e-9)
    }
  }

  private func run(_ s: BubbleSeq?, _ from: Double, _ to: Double, _ sig: BubbleSeq.Signals) -> BubbleSeq? {
    var s = s, t = from
    while let cur = s, t < to { t = min(to, t + 1.0 / 60); s = cur.step(t, sig) }
    return s
  }

  func testYouSendItPopsSplitsAndReFormsHappyWhenTheReplyLands() {
    let busy = BubbleSeq.Signals(working: true, streaming: false)
    let writing = BubbleSeq.Signals(working: true, streaming: true)
    let idle = BubbleSeq.Signals()
    // nothing shows yet that it works: the whole 0.9 s turn plays, with the avatar's pop
    var s = run(.work(0), 0, 0.5, idle)
    XCTAssertEqual(s?.phase, .turn)
    XCTAssertEqual(BubbleSeq.work(0).lookAt(0.05).fx?.kind, .pop)
    s = run(s, 0.5, 1, idle)
    XCTAssertEqual(s?.phase, .dots)
    s = run(s, 1, 10, busy)
    XCTAssertEqual(s?.phase, .dots)
    XCTAssertEqual(s?.chatState, .working)
    XCTAssertEqual(s?.lookAt(10).fx?.kind, .split)
    // words streaming in is not the reply landing: the dots keep going
    s = run(s, 10, 12, writing)
    XCTAssertEqual(s?.phase, .dots)
    s = BubbleSeq.land(s, 12)
    XCTAssertNil(s?.chatState)
    s = run(s, 12, 12.05, idle)
    XCTAssertEqual(s?.phase, .form)
    XCTAssertEqual(s?.lookAt(12.3).fx?.kind, .form)
    XCTAssertTrue(s!.lookAt(12.3).happy)
    s = run(s, 12.05, 12 + BubbleSeq.duration(.work, .form) + 0.1, idle)
    XCTAssertEqual(s?.phase, .happy)
    s = run(s, 12.8, 14, idle)
    XCTAssertEqual(s?.phase, .neutral)
    XCTAssertFalse(s!.lookAt(14).happy)
    s = run(s, 14, 30, idle)
    XCTAssertNil(s)
  }

  func testClearlyWorkingSplitsWithoutWaitingOutTheTurn() {
    let s = run(.work(0), 0, 0.7, .init(working: true, streaming: false))
    XCTAssertEqual(s?.phase, .dots)
  }

  func testTheWorkingLookMatchesTheBoard() {
    // pop: from half size in 180 ms
    XCTAssertEqual(BubbleFx.at(.pop, 0).sx, 0.5, accuracy: 1e-9)
    XCTAssertEqual(BubbleFx.at(.pop, 0.18).sx, 1, accuracy: 1e-9)
    // split: the body shrinks to 0.4 and fades, the dots 0.36 apart
    let f = BubbleFx.at(.split, 5)
    XCTAssertEqual(f.sx, 0.4, accuracy: 1e-9)
    XCTAssertEqual(f.body, 0, accuracy: 1e-9)
    XCTAssertEqual(f.dots?.count, 3)
    XCTAssertEqual(f.dots![0].x, 0.5 - 0.36, accuracy: 1e-9)
    XCTAssertEqual(f.dots![2].x, 0.5 + 0.36, accuracy: 1e-9)
    // the wave: one round in 1.05 s, never more than 0.08 up
    XCTAssertEqual(BubbleFx.at(.split, 1.0).dots![0].y, BubbleFx.at(.split, 1.0 + 1.05).dots![0].y, accuracy: 1e-9)
    for q in stride(from: 0.3, to: 4, by: 0.05) { for d in BubbleFx.at(.split, q).dots! { XCTAssertGreaterThanOrEqual(d.y, 0.5 - 0.08 - 1e-9); XCTAssertLessThanOrEqual(d.y, 0.5 + 1e-9) } }
    // still dots (Reduce Motion): side by side, level, whole
    let still = BubbleFx.splitDots(1, nil)
    XCTAssertEqual(still.map(\.y), [0.5, 0.5, 0.5])
    XCTAssertEqual(still.map(\.op), [1, 1, 1])
    // form: 650 ms, happy, squash and stretch ending at rest
    let f0 = BubbleFx.at(.form, 0)
    XCTAssertTrue(f0.happy)
    XCTAssertEqual(f0.sx, 0.45, accuracy: 1e-9)
    XCTAssertEqual(BubbleFx.at(.form, 0.3 * BubbleFx.formS).sx, 1.14, accuracy: 1e-9)
    XCTAssertEqual(BubbleFx.at(.form, 0.3 * BubbleFx.formS).sy, 0.84, accuracy: 1e-9)
    let end = BubbleFx.at(.form, BubbleFx.formS)
    XCTAssertEqual(end.sx, 1, accuracy: 1e-9)
    XCTAssertEqual(end.sy, 1, accuracy: 1e-9)
    XCTAssertEqual(end.body, 1, accuracy: 1e-9)
    // merge: no joy
    XCTAssertFalse(BubbleFx.at(.merge, 0.1).happy)
  }

  func testStoppingWithoutAReplyRestsAndAnIncomingMessageHops() {
    var s = run(.work(0), 0, 3, .init(working: true, streaming: false))
    s = run(s, 3, 6, .init())
    XCTAssertNil(s)
    let hi = BubbleSeq.land(nil, 0)
    XCTAssertEqual(hi.kind, .incoming)
    XCTAssertEqual(run(hi, 0, 0.3, .init())?.phase, .hop)
    XCTAssertNil(run(hi, 0, 6, .init()))
  }

  // MARK: the pill face (board B), the same numbers as the web's bubbleFace.test.ts

  private func restPills() -> [BubbleFace.Pill] {
    BubbleFace.pillEyes(lx: BubbleFace.restLook.lx, ly: BubbleFace.restLook.ly, tw: BubbleFace.restLook.tw)
  }
  private func fixed(_ v: Double) -> () -> Double { { v } }

  func testPillsAtRestMatchTheApprovedBoard() {
    let p = restPills()
    // the board's own engine: the near eye's centre as a fraction of the glass's radius, and its matrix
    XCTAssertEqual(p[0].x * BubbleFace.radius, 0.0504, accuracy: 0.001)
    XCTAssertEqual(p[0].y * BubbleFace.radius, -0.1587, accuracy: 0.001)
    XCTAssertEqual(p[0].a, 0.8375, accuracy: 0.0001)
    XCTAssertEqual(p[0].b, -0.4818, accuracy: 0.0001)
    XCTAssertEqual(p[0].c, 0.5366, accuracy: 0.0001)
    XCTAssertEqual(p[0].d, 0.8142, accuracy: 0.0001)
    // the far eye narrows to about 64%
    XCTAssertEqual(hypot(p[1].a, p[1].b), 0.64, accuracy: 0.05)
    XCTAssertGreaterThan(p[1].x, p[0].x)
    XCTAssertLessThan(p[1].y, p[0].y)
  }

  func testRestPoseCarriesTheSameLookBothWays() {
    let k = BubbleFace.poseToLook(yaw: BubblePose.rest.yaw, pitch: BubblePose.rest.pitch, roll: BubblePose.rest.roll)
    XCTAssertEqual(k.lx, BubbleFace.restLook.lx, accuracy: 1e-9)
    XCTAssertEqual(k.ly, BubbleFace.restLook.ly, accuracy: 1e-9)
    XCTAssertEqual(k.tw, BubbleFace.restLook.tw, accuracy: 1e-9)
    let via = BubbleFace.pillEyes(lx: k.lx, ly: k.ly, tw: k.tw, lz: k.lz)
    XCTAssertEqual(via[0].x, restPills()[0].x, accuracy: 1e-9)
    // a spin takes the pills round the back
    let back = BubbleFace.poseToLook(yaw: 180, pitch: 0, roll: 0)
    for e in BubbleFace.pillEyes(lx: back.lx, ly: back.ly, tw: back.tw, lz: back.lz) { XCTAssertLessThan(e.z, 0) }
  }

  func testBlinkSquashesThePills() {
    let open = BubbleFace.pillEyes(lx: 0, ly: 0, tw: 0)[0]
    let shut = BubbleFace.pillEyes(lx: 0, ly: 0, tw: 0, open: BubbleFace.open(forBlink: 1))[0]
    XCTAssertEqual(hypot(shut.c, shut.d), 0.12 * hypot(open.c, open.d), accuracy: 1e-3)
  }

  func testNothingPointsAtAPhoneBubbleSoItRestsGlancesAndBlinks() {
    var f = BubbleFace.State(now: 0, rand: fixed(0))
    XCTAssertEqual(f.nextGl, 1500)
    f.step(1501, rand: fixed(1))
    // a glance: the next one 3-6 s on, looking back 0.6-1.2 s on, and a blink 150 ms long
    XCTAssertEqual(f.nextGl, 1501 + 6000, accuracy: 0.001)
    XCTAssertEqual(f.glBack, 1501 + 1200, accuracy: 0.001)
    XCTAssertEqual(f.nextBl, 1501 + 7000, accuracy: 0.001)
    XCTAssertEqual(f.blinkClosed(1501 + 75), 1, accuracy: 1e-9)
    XCTAssertEqual(f.blinkClosed(1501 + 151), 0)
    XCTAssertEqual(f.mode, .rest)
    // it looks back
    f.step(1501 + 1300, rand: fixed(0.5))
    XCTAssertEqual(f.cur(1501 + 1300 + 600).lx, BubbleFace.restLook.lx, accuracy: 1e-3)
  }

  func testTurnToFaceYouTakes290msAndBackToRest370ms() {
    var f = BubbleFace.State(now: 0, rand: fixed(0.5))
    f.turnTo(100, 0, -0.02)
    XCTAssertEqual(f.lx.value(100 + 290), 0, accuracy: 1e-9)
    // ease-out: more than half the way after half the time
    XCTAssertLessThan(f.lx.value(100 + 145), BubbleFace.restLook.lx / 2)
    f.toRest(1000)
    XCTAssertEqual(f.ly.value(1000 + 370), BubbleFace.restLook.ly, accuracy: 1e-9)
    XCTAssertEqual(f.lx.value(1000 + 200), BubbleFace.restLook.lx, accuracy: 1e-9)
    // the roll comes last
    XCTAssertEqual(f.tw.value(1000 + 303), BubbleFace.restLook.tw, accuracy: 1e-9)
  }

  func testATapFacesTheScreenBlinksAndGoesBack() {
    var f = BubbleFace.State(now: 0, rand: fixed(0.5))
    f.tap(5000)
    XCTAssertEqual(f.mode, .script)
    XCTAssertEqual(f.lx.value(5000 + 290), 0, accuracy: 1e-9)
    XCTAssertEqual(f.blinkClosed(5160 + 75), 1, accuracy: 1e-9)
    XCTAssertEqual(f.nextEvent(5500), 6600)
    // held while it faces you
    f.step(5500, rand: fixed(0.5))
    XCTAssertEqual(f.mode, .script)
    f.step(6700, rand: fixed(0.5))
    XCTAssertEqual(f.mode, .rest)
    XCTAssertEqual(f.ly.value(6700 + 370), BubbleFace.restLook.ly, accuracy: 1e-9)
  }

  func testItSleepsWhenNothingMovesAndSaysWhenToWake() {
    var f = BubbleFace.State(now: 0, rand: fixed(0.5))
    XCTAssertFalse(f.moving(10))
    XCTAssertEqual(f.nextEvent(10), min(f.nextBl, f.nextGl))
    f.step(3600, look: (-0.1, 0.1), rand: fixed(0.5))
    XCTAssertTrue(f.moving(3601))
    XCTAssertFalse(f.moving(6000))
  }
}
