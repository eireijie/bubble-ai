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

  func testYouSendItWorksTypesAndCelebrates() {
    let busy = BubbleSeq.Signals(working: true, streaming: false)
    let writing = BubbleSeq.Signals(working: true, streaming: true)
    let idle = BubbleSeq.Signals()
    var s = run(.work(0), 0, 10, busy)
    XCTAssertEqual(s?.phase, .dots)
    XCTAssertEqual(s?.chatState, .working)
    s = run(s, 10, 11, writing)
    XCTAssertEqual(s?.phase, .typing)
    XCTAssertEqual(s?.chatState, .typing)
    s = BubbleSeq.land(s, 11)
    s = run(s, 11, 11.2, idle)
    XCTAssertEqual(s?.phase, .spin)
    XCTAssertTrue(s!.lookAt(11.2).happy)
    s = run(s, 11.2, 30, idle)
    XCTAssertNil(s)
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
