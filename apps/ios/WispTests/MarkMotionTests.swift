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
}
