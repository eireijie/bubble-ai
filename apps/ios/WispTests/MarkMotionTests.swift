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
    XCTAssertEqual(f.eyes[0].x, 0.347, accuracy: 0.002)
    XCTAssertEqual(f.eyes[1].x, 0.653, accuracy: 0.002)
    XCTAssertEqual(f.eyes[0].y, 0.504, accuracy: 0.002)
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

  func testNothingPointsAtAPhoneBubbleSoItDriftsAndBlinks() {
    var f = BubbleFace.State(now: 0, rand: fixed(0))
    // the first drift comes at 0.5 s at the earliest
    XCTAssertEqual(f.nextGl, BubbleFace.drift.minMs)
    var seed = 0.07
    let rand = { () -> Double in seed = (seed * 7919 + 0.137).truncatingRemainder(dividingBy: 1); return seed }
    var targets: [(Double, Double)] = []
    for _ in 0..<60 {
      let t = f.nextGl + 1
      f.step(t, rand: rand)
      let gap = f.nextGl - t
      XCTAssertGreaterThanOrEqual(gap, BubbleFace.drift.minMs)
      XCTAssertLessThanOrEqual(gap, BubbleFace.drift.maxMs)
      targets.append((f.lx.target, f.ly.target))
      XCTAssertLessThanOrEqual(abs(f.lx.target - BubbleFace.restLook.lx), BubbleFace.drift.x + 1e-9)
      XCTAssertLessThanOrEqual(abs(f.ly.target - BubbleFace.restLook.ly), BubbleFace.drift.y + 1e-9)
    }
    // it wanders, both ways, and a drift is done in under 0.2 s
    XCTAssertGreaterThan(Set(targets.map { String(format: "%.3f", $0.0) }).count, 20)
    XCTAssertTrue(targets.contains { $0.0 > BubbleFace.restLook.lx } && targets.contains { $0.0 < BubbleFace.restLook.lx })
    XCTAssertEqual(f.mode, .rest)
  }

  func testABlinkIsOneSquareDipToDashesAboutTwoFramesLong() {
    var f = BubbleFace.State(now: 0, rand: fixed(0))
    f.step(f.nextBl + 1, rand: fixed(1))
    let t0 = f.blT
    XCTAssertEqual(f.nextBl - t0, BubbleFace.blink.maxMs, accuracy: 0.001)
    XCTAssertEqual(f.blinkClosed(t0 - 1), 0)
    XCTAssertEqual(f.blinkClosed(t0), 1)
    XCTAssertEqual(f.blinkClosed(t0 + BubbleFace.blink.ms - 1), 1)
    XCTAssertEqual(f.blinkClosed(t0 + BubbleFace.blink.ms), 0)
    XCTAssertLessThanOrEqual(BubbleFace.blink.ms, 40)
    XCTAssertTrue(f.moving(t0 + 10))
    XCTAssertFalse(f.moving(t0 + BubbleFace.blink.ms + 400))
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
    XCTAssertEqual(f.blinkClosed(5160 + 10), 1, accuracy: 1e-9)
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

/**
 * "The eyes fit every shape and stay clear of the rainbow rim" (web: bubbleFit.test.ts): each shape's
 * real outline (BubbleForm.parts, with the same corner rules as the painter) against both pills'
 * edges, at every pose the face can take. Distances are fractions of the bubble's size.
 */
@MainActor
final class BubbleFitTests: XCTestCase {
  private typealias Pt = (x: Double, y: Double)
  private let sizes: [CGFloat] = [24, 30, 40, 52, 60, 80, 96, 100, 150, 400]
  /** the eyes at 24pt: the nominal (near, facing you) pill and the narrowest one in any pose, in pt. all six shapes reach 3pt */
  private let minNominal = 3.0
  private let minNarrowest = 2.2
  private let slop = 0.004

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

  private func eyeEdges(_ shape: BubbleForm, _ size: CGFloat, lx: Double, ly: Double, tw: Double) -> [Pt] {
    let fit = shape.fit(size: size)
    let lz = sqrt(max(0, 1 - lx * lx - ly * ly))
    let k = BubbleFace.gainLook(g: fit.g, gr: fit.gr, lx: lx, ly: ly, lz: lz, tw: tw)
    var out: [Pt] = []
    for e in BubbleFace.pillEyes(lx: k.lx, ly: k.ly, tw: k.tw, open: 1, lz: k.lz) where BubbleFace.opacity(e.z) >= 0.05 {
      let mid = BubbleFace.reachClamp(e.x * BubbleFace.radius, e.y * BubbleFace.radius, fit.reach)
      let rr = BubbleFace.w * BubbleFace.radius * fit.s / 2, half = BubbleFace.l * BubbleFace.radius * fit.s / 2 - rr
      for i in 0..<40 {
        let a = Double(i) / 40 * 2 * .pi
        let u = rr * cos(a), v = (sin(a) >= 0 ? half : -half) + rr * sin(a)
        out.append((fit.cx + mid.x * fit.s + e.a * u + e.c * v, fit.cy + mid.y * fit.s + e.b * u + e.d * v))
      }
    }
    return out
  }

  /** rest, facing you, the full turn each way (the web's pointer lean is 0.5 at most) and round the circle, the rest's twist on top, and the idle glance's reach */
  private var poses: [(name: String, lx: Double, ly: Double, tw: Double)] {
    let rest = BubbleFace.restLook
    var p: [(String, Double, Double, Double)] = [("rest", rest.lx, rest.ly, rest.tw), ("facing you", 0, 0, 0),
      ("glance", rest.lx + 0.06, rest.ly + 0.05, rest.tw), ("glance", rest.lx + 0.06, rest.ly - 0.05, rest.tw),
      ("glance", rest.lx - 0.06, rest.ly + 0.05, rest.tw), ("glance", rest.lx - 0.06, rest.ly - 0.05, rest.tw)]
    for (n, x, y) in [("left", -0.5, 0.0), ("right", 0.5, 0), ("up", 0, 0.5), ("down", 0, -0.5)] {
      p.append(("full turn \(n)", x, y, 0))
      p.append(("full turn \(n), rest twist", x, y, rest.tw))
    }
    for i in 0..<12 { let a = Double(i) * .pi / 6; p.append(("turn \(i * 30)", 0.5 * cos(a), 0.5 * sin(a), 0)) }
    return p
  }

  /** the gap this layout was fitted with at a size: between two fitted sizes, the lower of the two */
  private func fittedGap(_ shape: BubbleForm, _ size: CGFloat) -> Double {
    let f = shape.faceFits, at = BubbleFace.fitAt
    if size <= at[0] { return f[0].gap }
    if size >= at[2] { return f[2].gap }
    let i = size < at[1] ? 0 : 1
    return min(f[i].gap, f[i + 1].gap)
  }

  func testEveryShapeIsListedAndFitted() {
    XCTAssertEqual(BubbleForm.allCases.count, 6)
    for shape in BubbleForm.allCases {
      let polys = shape.parts.map(outline)
      for f in shape.faceFits {
        XCTAssertGreaterThanOrEqual(f.s, 0.8, "\(shape)")
        XCTAssertLessThanOrEqual(f.s, 1, "\(shape)")
        XCTAssertGreaterThanOrEqual(f.g, 0.25, "\(shape)")
        XCTAssertGreaterThanOrEqual(f.gap, 0.03, "\(shape)")
        XCTAssertLessThanOrEqual(f.gap, 0.08, "\(shape)")
        XCTAssertTrue(inside(polys[0], f.cx, f.cy), "the face's middle is inside the body: \(shape)")
      }
    }
  }

  func testBothEyesStayClearOfTheRimOnEveryShapeSizeAndPose() {
    for shape in BubbleForm.allCases {
      let polys = shape.parts.map(outline)
      for size in sizes {
        var worst = Double.infinity
        var where_ = ""
        for p in poses {
          for pt in eyeEdges(shape, size, lx: p.lx, ly: p.ly, tw: p.tw) {
            let r = room(shape, size, polys, pt.x, pt.y)
            if r < worst { worst = r; where_ = p.name }
          }
        }
        XCTAssertGreaterThanOrEqual(worst, fittedGap(shape, size) - slop, "\(shape) at \(size)pt, worst at: \(where_)")
      }
    }
  }

  func testEyesAt24ptAreWideEnoughOnEveryShapeInEveryPose() {
    for shape in BubbleForm.allCases {
      let f = shape.fit(size: 24)
      let nominal = BubbleFace.w * BubbleFace.radius * f.s * 24
      XCTAssertGreaterThanOrEqual(nominal, minNominal, "\(shape): eye at 24pt facing you")
      var narrowest = Double.infinity
      for p in poses {
        let lz = sqrt(max(0, 1 - p.lx * p.lx - p.ly * p.ly))
        let k = BubbleFace.gainLook(g: f.g, gr: f.gr, lx: p.lx, ly: p.ly, lz: lz, tw: p.tw)
        for e in BubbleFace.pillEyes(lx: k.lx, ly: k.ly, tw: k.tw, open: 1, lz: k.lz) where BubbleFace.opacity(e.z) >= 0.05 {
          narrowest = min(narrowest, hypot(e.a, e.b) * nominal)
        }
      }
      XCTAssertGreaterThanOrEqual(narrowest, minNarrowest, "\(shape): narrowest eye at 24pt")
    }
  }

  func testTheFaceEasesWithTheSizeAndTheRimHasNoJump() {
    let big = BubbleFace.softRim(radius: 75)
    XCTAssertEqual(big.from, 0.84, accuracy: 1e-6)
    XCTAssertEqual(big.to, 0.96, accuracy: 1e-6)
    var lastRim = BubbleFace.softRim(radius: 12)
    XCTAssertLessThan(1 - lastRim.from, 0.24)
    var r: CGFloat = 12.5
    while r <= 200 {
      let s = BubbleFace.softRim(radius: r)
      XCTAssertLessThan(abs(s.from - lastRim.from), 0.03)
      lastRim = s
      r += 0.5
    }
    for shape in BubbleForm.allCases {
      var prev = shape.fit(size: 12)
      for px in 13...400 {
        let f = shape.fit(size: CGFloat(px))
        XCTAssertLessThan(abs(f.cx - prev.cx), 0.007, "\(shape) at \(px)")
        XCTAssertLessThan(abs(f.cy - prev.cy), 0.007, "\(shape) at \(px)")
        XCTAssertLessThan(abs(f.s - prev.s), 0.015, "\(shape) at \(px)")
        XCTAssertLessThan(abs(f.g - prev.g), 0.03, "\(shape) at \(px)")
        prev = f
      }
    }
  }

  func testGainsAreTheBoardsFaceAtOneAndASpinStillGoesRound() {
    let base = BubbleFace.poseToLook(yaw: 20, pitch: 10, roll: 5)
    let same = BubbleFace.gainLook(g: 1, gr: 1, lx: base.lx, ly: base.ly, lz: base.lz, tw: base.tw)
    XCTAssertEqual(same.lx, base.lx, accuracy: 1e-9)
    let half = BubbleFace.gainLook(g: 0.5, gr: 1, lx: 0.3, ly: 0, lz: sqrt(1 - 0.09), tw: 0)
    XCTAssertEqual(asin(half.lx), asin(0.3) * 0.5, accuracy: 1e-4)
    let side = BubbleFace.gainLook(g: 0.3, gr: 0.3, lx: 1, ly: 0, lz: 0, tw: 10)
    XCTAssertEqual(side.lx, 1, accuracy: 1e-9)
    XCTAssertEqual(side.tw, 10, accuracy: 1e-9)
    let back = BubbleFace.gainPose(g: 0.3, gr: 0.3, yaw: 120, pitch: 0, roll: 0)
    XCTAssertEqual(back.yaw, 120, accuracy: 1e-6)
  }

  func testEyesStayOnTheBodyThroughASpinANodAndAPoke() {
    for shape in BubbleForm.allCases {
      let polys = shape.parts.map(outline)
      for size in [CGFloat(24), 52, 150] {
        let f = shape.fit(size: size)
        for yaw in stride(from: -180.0, through: 180, by: 10) {
          for pitch in [-18.0, 0, 18, 30] {
            let gp = BubbleFace.gainPose(g: f.g, gr: f.gr, yaw: yaw, pitch: pitch, roll: 0)
            let k = BubbleFace.poseToLook(yaw: gp.yaw, pitch: gp.pitch, roll: gp.roll)
            for e in BubbleFace.pillEyes(lx: k.lx, ly: k.ly, tw: k.tw, open: 1, lz: k.lz) where BubbleFace.opacity(e.z) >= 0.3 {
              let mid = BubbleFace.reachClamp(e.x * BubbleFace.radius, e.y * BubbleFace.radius, f.reach)
              let r = room(shape, size, polys, f.cx + mid.x * f.s, f.cy + mid.y * f.s)
              XCTAssertGreaterThanOrEqual(r, 0, "\(shape) \(size)pt yaw \(yaw) pitch \(pitch)")
            }
          }
        }
      }
    }
  }

  func testTheCheckCatchesTheOldLayout() {
    // the board's face and rest pose on every shape: round at 52pt dips under the gap
    var worst = Double.infinity
    let polys = BubbleForm.round.parts.map(outline)
    for p in poses {
      for e in BubbleFace.pillEyes(lx: p.lx, ly: p.ly, tw: p.tw) where BubbleFace.opacity(e.z) >= 0.05 {
        worst = min(worst, room(.round, 52, polys, 0.5 + e.x * BubbleFace.radius, 0.5 + e.y * BubbleFace.radius))
      }
    }
    XCTAssertLessThan(worst, 0.08)
  }
}
