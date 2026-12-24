import XCTest
@testable import Wisp

/**
 * The faces, the working looks and the rig: the same numbers and behaviour as the web's bubbleExpr.test.ts,
 * bubbleWork.test.ts and bubbleLooks.test.ts.
 */
final class BubbleLooksTests: XCTestCase {
  typealias V = BubbleExpr.V
  typealias Face = BubbleExpr.Face

  private func box(_ o: [V]) -> (w: Double, h: Double, cx: Double, cy: Double) {
    let xs = o.map(\.x), ys = o.map(\.y)
    return (xs.max()! - xs.min()!, ys.max()! - ys.min()!, (xs.max()! + xs.min()!) / 2, (ys.max()! + ys.min()!) / 2)
  }
  private func local(_ i: Int, _ f: Face, blink: Double = 0) -> [V] { BubbleExpr.eyeLocal(i, .still(f), blink: blink) }

  // MARK: the face table (the reference app's numbers)

  func testTheFaceTableHasThePlainFaceAndEightExpressions() {
    XCTAssertEqual(Face.allCases.map(\.rawValue), ["neutral", "happy", "surprised", "sad", "sleepy", "squinted", "calm", "inspecting", "confused"])
    XCTAssertEqual(Set(BubbleExpr.faceTable.keys), Set(Face.allCases))
    XCTAssertEqual(BubbleExpr.eyeW, 0.26)
    XCTAssertEqual(BubbleExpr.eyeH, 0.57)
    XCTAssertEqual(BubbleExpr.halfStroke * 2, 0.261, accuracy: 1e-9)
  }

  func testEveryNumberOfEveryFace() {
    let t = BubbleExpr.faceTable
    XCTAssertEqual(t[.neutral], [.capsule(w: 0.26, h: 0.57, tilt: 0, off: V(0, 0)), .capsule(w: 0.26, h: 0.57, tilt: 0, off: V(0, 0))])
    let arch = BubbleExpr.EyeDef.arc(p: [V(0.16, -0.04), V(0, 0.12), V(-0.16, -0.04)], stroke: 0.261, off: V(0.03, 0.03))
    XCTAssertEqual(t[.happy], [arch, arch])
    XCTAssertEqual(t[.surprised], [.capsule(w: 0.42, h: 0.86, tilt: 0, off: V(0, 0.03)), .capsule(w: 0.42, h: 0.86, tilt: 0, off: V(0, 0.03))])
    XCTAssertEqual(t[.inspecting], [.capsule(w: 0.54, h: 0.54, tilt: 0, off: V(0.04, 0)), .capsule(w: 0.36, h: 0.36, tilt: 0, off: V(0.04, 0))])
    XCTAssertEqual(t[.sad], [.capsule(w: 0.26, h: 0.5, tilt: -28, off: V(-0.05, 0)), .capsule(w: 0.26, h: 0.5, tilt: -28, off: V(-0.05, 0))])
    let sleepy = BubbleExpr.EyeDef.curve(p: [V(-0.11, 0.025), V(0, -0.05), V(0.11, 0.025)], stroke: 0.26, off: V(0.01, 0))
    XCTAssertEqual(t[.sleepy], [sleepy, sleepy])
    XCTAssertEqual(t[.squinted], [.capsule(w: 0.26, h: 0.5, tilt: 90, off: V(0.01, 0)), .capsule(w: 0.26, h: 0.5, tilt: 90, off: V(0.01, 0))])
    XCTAssertEqual(t[.calm], [.oval(rx: 0.296, ry: 0.247, off: V(0.05, 0)), .oval(rx: 0.296, ry: 0.247, off: V(0.05, 0))])
    let confused = BubbleExpr.EyeDef.curve(p: [V(0.01, 0.16), V(-0.17, 0), V(0.01, -0.16)], stroke: 0.261, off: V(-0.1, 0))
    XCTAssertEqual(t[.confused], [confused, confused])
    // the arcs and bends are stroked the full 0.26 wide, not thin
    for f in [Face.happy, .sleepy, .confused] {
      switch t[f]![0] {
      case let .arc(_, stroke, _), let .curve(_, stroke, _): XCTAssertGreaterThanOrEqual(stroke, 0.26)
      default: XCTFail("\(f) is a line")
      }
    }
    XCTAssertEqual(BubbleExpr.blinks, [.neutral: true, .surprised: true, .inspecting: true, .calm: true, .happy: false, .sad: false, .sleepy: false, .squinted: false, .confused: false])
  }

  func testEachEyeDrawsAtTheSizeTheTableSays() {
    let n = box(local(1, .neutral))
    XCTAssertEqual(n.w, 0.26, accuracy: 0.01)
    XCTAssertEqual(n.h, 0.57, accuracy: 0.01)
    let s = box(local(1, .surprised))
    XCTAssertEqual(s.w, 0.42, accuracy: 0.01)
    XCTAssertEqual(s.h, 0.86, accuracy: 0.01)
    XCTAssertEqual(box(local(0, .inspecting)).w, 0.54, accuracy: 0.01)
    XCTAssertEqual(box(local(1, .inspecting)).w, 0.36, accuracy: 0.01)
    let q = box(local(1, .squinted))
    XCTAssertGreaterThan(q.w, q.h)
    let sad = local(1, .sad)
    let top = sad.max { $0.y < $1.y }!, bottom = sad.min { $0.y < $1.y }!
    XCTAssertGreaterThan(abs(top.x - bottom.x), 0.01)
    let calm = box(local(1, .calm))
    XCTAssertEqual(calm.w, 0.592, accuracy: 0.01)
    XCTAssertEqual(calm.h, 0.494, accuracy: 0.01)
    for f in [Face.happy, .sleepy, .confused] { XCTAssertGreaterThanOrEqual(min(box(local(1, f)).w, box(local(1, f)).h), 0.25, "\(f)") }
    XCTAssertGreaterThan(box(local(1, .happy)).cy, 0)
    // the left eye is the right one turned over
    for f in Face.allCases where f != .inspecting {
      XCTAssertEqual(box(local(0, f)).cx, -box(local(1, f)).cx, accuracy: 1e-3)
      XCTAssertEqual(box(local(0, f)).cy, box(local(1, f)).cy, accuracy: 1e-3)
    }
  }

  func testABlinkShortensAPlainEyeToADashAndLeavesAHappyOneAlone() {
    let shut = box(local(1, .neutral, blink: 1))
    XCTAssertEqual(shut.h / shut.w, BubbleExpr.dash, accuracy: 0.01)
    XCTAssertEqual(box(local(1, .happy, blink: 1)).h, box(local(1, .happy)).h, accuracy: 1e-6)
    let calm = box(local(1, .calm, blink: 1))
    XCTAssertEqual(calm.h / calm.w, BubbleExpr.dash * (0.494 / 0.592), accuracy: 0.01)
  }

  func testChangingFaceTakes028sOnItsEase() {
    XCTAssertEqual(BubbleExpr.faceS, 0.28)
    XCTAssertEqual(BubbleExpr.faceEase, [0.4, 0.06, 0.18, 1])
    var m = BubbleExpr.FaceMotion(.neutral)
    m.set(.happy)
    XCTAssertEqual(m.now().mix, BubbleExpr.Mix(from: .neutral, to: .happy, u: 0))
    m.step(0.14)
    XCTAssertEqual(m.now().mix.u, BubbleExpr.cubic(0.5, BubbleExpr.faceEase), accuracy: 1e-6)
    XCTAssertGreaterThan(m.now().mix.u, 0.5)
    m.step(0.14)
    XCTAssertEqual(m.now().mix, .still(.happy))
    XCTAssertFalse(m.moving)
  }

  func testEveryFaceMorphsIntoEveryOtherWithoutAHoleOrAJump() {
    for a in Face.allCases {
      for b in Face.allCases {
        var prev: Double?
        for k in 0...10 {
          let o = BubbleExpr.eyeLocal(1, .init(from: a, to: b, u: Double(k) / 10))
          XCTAssertGreaterThan(o.count, 8)
          XCTAssertTrue(o.allSatisfy { $0.x.isFinite && $0.y.isFinite })
          let w = box(o).w
          if let prev { XCTAssertLessThan(abs(w - prev), 0.35, "\(a) to \(b)") }
          prev = w
        }
      }
    }
  }

  func testAChangeThroughABlinkAndAChangeThatWaitsForABlink() {
    XCTAssertEqual(BubbleExpr.throughBlinkS, 0.35)
    var m = BubbleExpr.FaceMotion(.neutral)
    m.set(.surprised, through: true)
    m.step(0.147)
    XCTAssertEqual(m.now().lids, 1, accuracy: 0.05)
    m.step(0.01)
    XCTAssertEqual(m.now().mix.to, .surprised)
    m.step(0.2)
    XCTAssertEqual(m.now().lids, 0)
    XCTAssertFalse(m.moving)
    var w = BubbleExpr.FaceMotion(.neutral)
    w.set(.happy, blinking: true)
    XCTAssertEqual(w.now().mix, .still(.neutral))
    XCTAssertTrue(w.moving)
    w.release()
    w.step(0.1)
    XCTAssertEqual(w.now().mix.to, .happy)
  }

  func testOnTheEggAndTheDropTwoEyesThatWouldTouchShrinkTogether() {
    func gap(_ form: BubbleForm) -> Double {
      let o = BubbleEyes.outlines(form, pose: .front, expr: .still(.confused))
      return Double(o[1]!.map(\.x).min()! - o[0]!.map(\.x).max()!)
    }
    XCTAssertGreaterThanOrEqual(gap(.egg), 0.011)
    XCTAssertGreaterThanOrEqual(gap(.drop), 0.011)
    XCTAssertLessThan(gap(.round), 0)
    let plain = BubbleEyes.outlines(.egg, pose: .front, expr: .still(.neutral))[1]!
    let w = Double(plain.map(\.x).max()! - plain.map(\.x).min()!)
    XCTAssertGreaterThan(w, BubbleEyes.spec(.egg).w * 0.9)
    XCTAssertLessThanOrEqual(w, BubbleEyes.spec(.egg).w + 1e-6)
  }

  // MARK: which look each kind of work gets

  func testEveryKindOfWorkHasItsLook() {
    XCTAssertEqual(Set(BubbleWork.kindState.keys), Set(BubbleWork.Kind.allCases))
    let want: [BubbleWork.Kind: BubbleState] = [
      .plan: .thinking, .tasks: .working, .find: .searching, .webSearch: .searching, .memoryRead: .searching,
      .approval: .waiting, .help: .waiting, .command: .working, .edit: .writing, .memoryWrite: .writing, .routine: .working,
      .post: .working, .delegate: .working, .discuss: .working, .read: .reading, .browse: .reading, .computer: .working, .other: .working,
    ]
    XCTAssertEqual(BubbleWork.kindState, want)
    XCTAssertEqual(BubbleWork.Kind.allCases.map(\.rawValue).sorted(), ["approval", "browse", "command", "computer", "delegate", "discuss", "edit", "find", "help", "memory-read", "memory-write", "other", "plan", "post", "read", "routine", "tasks", "web-search"])
  }

  func testToolNamesGiveTheirLooks() {
    XCTAssertEqual(BubbleWork.state(tool: nil), .thinking)
    XCTAssertEqual(BubbleWork.state(tool: "TodoWrite"), .thinking)
    XCTAssertEqual(BubbleWork.state(tool: "Grep"), .searching)
    XCTAssertEqual(BubbleWork.state(tool: "WebSearch"), .searching)
    XCTAssertEqual(BubbleWork.state(tool: "mcp__wisp__memory_search"), .searching)
    XCTAssertEqual(BubbleWork.state(tool: "approval_request"), .waiting)
    XCTAssertEqual(BubbleWork.state(tool: "computer_ask_human"), .waiting)
    // a command it is waiting on, against a plain command
    for t in ["BashOutput", "KillShell", "await", "wait", "mcp__codex__wait_for", "check_command", "command_status"] { XCTAssertEqual(BubbleWork.state(tool: t), .waiting, t) }
    XCTAssertEqual(BubbleWork.state(tool: "Bash"), .working)
    XCTAssertEqual(BubbleWork.state(tool: "Edit"), .writing)
    XCTAssertEqual(BubbleWork.state(tool: "mcp__wisp__memory_remember"), .writing)
    // posting, handing off and discussing are busy moves: there is no shoot-off look
    XCTAssertEqual(BubbleWork.state(tool: "mcp__wisp__chat_send"), .working)
    XCTAssertEqual(BubbleWork.state(tool: "task_delegate"), .working)
    XCTAssertEqual(BubbleWork.state(tool: "discussion_start"), .working)
    XCTAssertNil(BubbleState(rawValue: "sending"))
    XCTAssertEqual(BubbleWork.state(tool: "Read"), .reading)
    XCTAssertEqual(BubbleWork.state(tool: "WebFetch"), .reading)
    XCTAssertEqual(BubbleWork.state(tool: "computer_click"), .working)
    XCTAssertEqual(BubbleWork.state(tool: "something_else"), .working)
    // writing the reply wins over a tool
    XCTAssertEqual(BubbleWork.state(tool: "WebSearch", writing: true), .streaming)
    XCTAssertEqual(BubbleWork.toolKey("mcp__github__create_issue"), "create_issue")
    XCTAssertEqual(BubbleWork.toolKey("warren.Memory_Search"), "memory_search")
  }

  func testTheStateTable() {
    let s = BubbleWork.states
    XCTAssertEqual(s[.thinking]?.morph, .thinking)
    XCTAssertEqual(s[.writing]?.morph, .writing)
    // the rest keep the face: no rings, no circling dots
    for st in [BubbleState.reading, .working, .searching, .waiting] {
      XCTAssertNil(s[st]?.morph)
      XCTAssertEqual(s[st]?.clips, ["busyA", "busyB", "busyC", "busyD", "busyE", "busyF"])
    }
    XCTAssertEqual(s[.streaming], .init(clips: ["writeA", "writeB", "writeC"]))
    // done: the two celebration clips in order (5.5 s), happy; failed: the slump with a sad face (3 s)
    XCTAssertEqual(s[.finished], .init(clips: ["doneB", "doneA"], face: .happy, next: .idle))
    XCTAssertEqual(BubbleClips.doneB.d + BubbleClips.doneA.d, 5.5, accuracy: 1e-9)
    XCTAssertEqual(s[.failed], .init(clips: ["stopB"], next: .idle))
    XCTAssertEqual(BubbleClips.stopB.d, 3)
    XCTAssertEqual(BubbleClips.stopB.expr[0].0, 0)
    XCTAssertEqual(BubbleClips.stopB.expr[0].1, "sad")
    // stuck: drowsy after two minutes, the sleepy face of its clip
    XCTAssertEqual(BubbleWork.stuckAfter, 120)
    XCTAssertEqual(s[.drowsy]?.clips, ["stopC"])
    XCTAssertEqual(BubbleClips.stopC.expr[0].1, "sleepy")
    // waking: surprised for 1.6 s; listening calm; sleeping sleepy
    XCTAssertEqual(s[.waking], .init(clips: ["B"], face: .surprised, next: .idle, hold: 1.6))
    XCTAssertEqual(BubbleWork.wakingFor, 1.6)
    XCTAssertEqual(s[.listening]?.face, .calm)
    XCTAssertEqual(s[.sleeping]?.face, .sleepy)
    XCTAssertEqual(s[.curious]?.face, .inspecting)
    XCTAssertTrue(BubbleClips.stopA.expr.contains { $0.1 == "confused" })
    XCTAssertEqual(s[.annoyed]?.face, .squinted)
    XCTAssertEqual(BubbleWork.faceFor, [.finished: .happy, .failed: .sad, .drowsy: .sleepy, .listening: .calm, .sleeping: .sleepy, .waking: .surprised, .curious: .inspecting, .confused: .confused, .annoyed: .squinted])
    XCTAssertEqual(Set(s.keys), Set(BubbleState.allCases))
    // the moods that hold a face
    XCTAssertEqual(BubbleWork.face(for: .listening), .calm)
    XCTAssertEqual(BubbleWork.face(for: .asleep), .sleepy)
    XCTAssertEqual(BubbleWork.face(for: .error), .confused)
    XCTAssertNil(BubbleWork.face(for: .awake))
  }

  func testEveryClipsFacesAreFaces() {
    XCTAssertEqual(BubbleRig.faceNamed("strange"), .inspecting)
    XCTAssertEqual(BubbleRig.faceNamed("inspect"), .inspecting)
    XCTAssertEqual(BubbleRig.faceNamed("nonsense"), .neutral)
    XCTAssertEqual(BubbleClips.all.count, 14)
    for (_, c) in BubbleClips.all {
      for (_, f) in c.expr where f != "blink" { XCTAssertTrue(Face.allCases.map(\.rawValue).contains(BubbleRig.faceNamed(f).rawValue)) }
    }
  }

  // MARK: the five looks (the reference app's numbers)

  private func full(_ kind: BubbleLooks.Morph, _ clock: Double = 1) -> BubbleLooks.MorphIn {
    .init(amount: 1, kind: kind, outgoing: nil, swap: 1, clock: clock, outClock: 0, still: false)
  }
  private func discs(_ parts: [BubbleLooks.Part]) -> [(x: Double, y: Double, r: Double)] {
    parts.compactMap { if case let .disc(x, y, r, _) = $0 { (x, y, r) } else { nil } }
  }
  private func rings(_ parts: [BubbleLooks.Part]) -> [(r: Double, w: Double)] {
    parts.compactMap { if case let .ring(r, w, _) = $0 { (r, w) } else { nil } }
  }

  func testTheSpringsAreCriticallyDamped() {
    XCTAssertEqual(BubbleLooks.omegaAmount, 14)
    XCTAssertEqual(BubbleLooks.omegaSwap, 11)
    XCTAssertEqual(BubbleLooks.springHz, 120)
    XCTAssertEqual(BubbleLooks.springMaxDt, 0.1)
    var s = BubbleLooks.Spring(14, 0)
    s.t = 1
    var top = 0.0
    for _ in 0..<120 { s.step(1.0 / 60); top = max(top, s.x) }
    XCTAssertLessThanOrEqual(top, 1 + 1e-6)
    XCTAssertGreaterThan(s.x, 0.999)
    var q = BubbleLooks.Spring(14, 0)
    q.t = 1
    for _ in 0..<20 { q.step(1.0 / 60) }
    XCTAssertGreaterThan(q.x, 0.9)
  }

  func testTheBodyShrinksToADotOfTheLooksSize() {
    XCTAssertEqual(BubbleLooks.dotR, [.thinking: 22, .searching: 19, .waiting: 19, .writing: 17])
    XCTAssertEqual(BubbleLooks.mark, 114.2705, accuracy: 1e-9)
    for k in BubbleLooks.Morph.allCases { XCTAssertEqual(BubbleLooks.core(full(k), size: 400).scale, BubbleLooks.dotR[k]! / BubbleLooks.mark, accuracy: 0.05) }
    var none = full(.thinking)
    none.amount = 0
    XCTAssertEqual(BubbleLooks.core(none, size: 40).scale, 1)
  }

  func testThinkingIsTheMiddleOfThreeDotsPulsingInAWave() {
    let d = discs(BubbleLooks.core(full(.thinking), size: 400).parts)
    XCTAssertEqual(d.count, 2)
    XCTAssertEqual(d.map { abs($0.x) }, [62, 62])
    let a = discs(BubbleLooks.core(full(.thinking, 1.233), size: 400).parts)
    XCTAssertGreaterThan(a[0].r, a[1].r + 3)
    let b = discs(BubbleLooks.core(full(.thinking, 1.233 + 1.4), size: 400).parts)
    XCTAssertEqual(a[0].r, b[0].r, accuracy: 1e-6)
  }

  func testSearchingSendsThreeRingsOut() {
    XCTAssertEqual(rings(BubbleLooks.parts(.searching, 1, 0.2, 19)).count, 3)
    for k in 0..<26 {
      for r in rings(BubbleLooks.parts(.searching, 1, Double(k) / 10, 19)) {
        XCTAssertGreaterThanOrEqual(r.r, 19 - 1e-9)
        XCTAssertLessThanOrEqual(r.r, 104 + 1e-9)
        XCTAssertLessThanOrEqual(r.w, 3.4 + 1e-9)
      }
    }
    func one(_ t: Double) -> Double { rings(BubbleLooks.parts(.searching, 1, t, 19))[0].r }
    XCTAssertLessThan(one(0.1), one(0.5))
    XCTAssertLessThan(one(0.5), one(1.0))
  }

  func testWaitingIsFiveDotsCircling() {
    let m = BubbleLooks.core(full(.waiting, 0.5), size: 400)
    XCTAssertEqual(m.parts.count, 5)
    XCTAssertEqual(discs(m.parts).count, 5)
    for p in discs(BubbleLooks.parts(.waiting, 1, 0.7, 19)) { XCTAssertEqual(hypot(p.x, p.y / 0.42), 52, accuracy: 1e-4) }
    XCTAssertNotEqual(discs(BubbleLooks.parts(.waiting, 1, 0.7, 19))[0].x, discs(BubbleLooks.parts(.waiting, 1, 0.8, 19))[0].x, accuracy: 0.01)
  }

  func testWritingIsAPencilScribbling() {
    let m = BubbleLooks.core(full(.writing, 1), size: 400)
    XCTAssertTrue(m.parts.contains { if case .pencil = $0 { true } else { false } })
    XCTAssertTrue(m.parts.contains { if case .ink = $0 { true } else { false } })
    XCTAssertEqual(BubbleLooks.pen(0).x, -54, accuracy: 1e-6)
    XCTAssertEqual(BubbleLooks.pen(2500 * 0.68 - 1).x, 64, accuracy: 0.5)
    XCTAssertLessThan(BubbleLooks.pen(2500 * 0.99).x, -40)
    XCTAssertGreaterThan(BubbleLooks.pen(1000).rot, 15)
    XCTAssertGreaterThan(BubbleLooks.ink(1000).count, 5)
    XCTAssertLessThanOrEqual(BubbleLooks.ink(1600).count, 64)
    XCTAssertGreaterThan(abs(BubbleLooks.core(full(.writing, 0.3), size: 400).dx), 0)
  }

  func testTheGroupZoomsInForSmallBubblesOnly() {
    XCTAssertEqual(BubbleLooks.zoomOf, [.thinking: 1.5, .searching: 1.14, .waiting: 1.14, .writing: 1.18])
    XCTAssertEqual(BubbleLooks.core(full(.thinking), size: 24).zoom, 1.5, accuracy: 1e-6)
    XCTAssertEqual(BubbleLooks.core(full(.thinking), size: 44).zoom, 1.5, accuracy: 1e-6)
    XCTAssertGreaterThan(BubbleLooks.core(full(.thinking), size: 90).zoom, 1)
    XCTAssertLessThan(BubbleLooks.core(full(.thinking), size: 90).zoom, 1.5)
    XCTAssertEqual(BubbleLooks.core(full(.thinking), size: 134).zoom, 1, accuracy: 1e-6)
  }

  func testItNeverSpinsNoClipTurnsMoreThanHalfACircleAndNoStateHasAHalfTurn() {
    for (name, c) in BubbleClips.all {
      for k in c.rot { for v in k[1...3] { XCTAssertLessThan(abs(v), 180, name) } }
    }
    let r = rig(seed: 4)
    for st in [BubbleState.thinking, .searching, .waiting, .writing, .working, .streaming] {
      r.setState(st)
      for _ in 0..<(60 * 14) { XCTAssertLessThan(abs(r.step(1.0 / 60).spin), 1e-6, "\(st)") }
    }
    XCTAssertEqual(BubbleWork.clipCap, 5)
    XCTAssertEqual(BubbleClips.busyA.d, 3.5)
    XCTAssertEqual(BubbleClips.busyB.d, 3.3)
    XCTAssertEqual(BubbleClips.busyF.d, 3.5)
    XCTAssertEqual(BubbleClips.writeC.d, 1.3)
  }

  func testTheFaceShowsUntilHalfInAndTheBodyIsRoundFrom062() {
    func at(_ a: Double) -> BubbleLooks.Core { var m = full(.thinking); m.amount = a; return BubbleLooks.core(m, size: 40) }
    XCTAssertTrue(at(0.4).face)
    XCTAssertFalse(at(0.5).face)
    // it fades out over the last 0.2 of that, since no turn hides it
    XCTAssertEqual(at(0.2).faceOp, 1, accuracy: 1e-9)
    XCTAssertEqual(at(0.4).faceOp, 0.5, accuracy: 1e-9)
    XCTAssertEqual(at(0.5).faceOp, 0, accuracy: 1e-9)
    XCTAssertEqual(at(0.62).round, 1, accuracy: 1e-6)
    XCTAssertLessThan(at(0.1).round, 0.2)
    // a still frame (reduced motion) has no pulse and a fixed picture
    var a = full(.thinking, 0.3), b = full(.thinking, 1.1)
    a.still = true
    b.still = true
    XCTAssertEqual(BubbleLooks.core(a, size: 40).parts, BubbleLooks.core(b, size: 40).parts)
    XCTAssertEqual(BubbleLooks.core(a, size: 40).dy, 0)
  }

  // MARK: the rig

  private func rig(_ size: CGFloat = 40, seed: Int = 3) -> BubbleRig {
    let r = BubbleRig(size: size, seed: seed)
    r.begin(.rest)
    return r
  }
  @discardableResult private func run(_ r: BubbleRig, _ s: Double) -> BubbleRigOut {
    var o = r.step(0)
    for _ in 0..<Int((s * 60).rounded()) { o = r.step(1.0 / 60) }
    return o
  }

  func testThinkingShrinksIntoTheMiddleDotWithoutTurning() {
    let r = rig()
    r.setState(.thinking)
    XCTAssertEqual(run(r, 0.05).morph?.face, true)
    let o = run(r, 0.8)
    XCTAssertEqual(o.morph!.scale, 22 / BubbleLooks.mark, accuracy: 0.05)
    XCTAssertEqual(o.morph?.face, false)
    XCTAssertEqual(o.spin, 0, accuracy: 1e-6)
    XCTAssertTrue([o.pose.yaw, o.pose.pitch, o.pose.roll].allSatisfy { abs($0) < 1 })
  }

  func testChangingLookSwapsAndEndingTheWorkBringsTheBodyBack() {
    let r = rig()
    r.setState(.thinking)
    run(r, 1)
    r.setState(.writing)
    XCTAssertGreaterThan(run(r, 0.05).morph?.parts.count ?? 0, 0)
    XCTAssertEqual(run(r, 1).morph!.scale, 17 / BubbleLooks.mark, accuracy: 0.05)
    r.setState(.idle)
    XCTAssertNil(run(r, 2).morph)
    XCTAssertTrue(run(r, 1).resting)
    XCTAssertEqual(run(r, 0).spin, 0, accuracy: 1e-6)
  }

  func testBusyClipsRotateAndALookThatComesRoundAgainPlaysAnotherClip() {
    let r = rig(seed: 7)
    r.setState(.working)
    var seen: [String] = []
    var last: String?
    for _ in 0..<(60 * 60 * 3) {
      let o = r.step(1.0 / 60)
      if o.state == .working, let c = r.last(of: .working), c != last {
        seen.append(c)
        last = c
      }
    }
    XCTAssertGreaterThanOrEqual(seen.count, 6)
    for i in 1..<seen.count { XCTAssertNotEqual(seen[i], seen[i - 1]) }
    XCTAssertGreaterThanOrEqual(Set(seen).count, 5)
    XCTAssertEqual(BubbleRig.blendS, 0.35)
  }

  func testDoneIsHappyThroughTheTwoClipsThenRest() {
    let r = rig()
    r.setState(.finished)
    let early = run(r, 0.3)
    XCTAssertEqual(early.anchor, -1)
    XCTAssertNotEqual(early.squash.x, 1)
    XCTAssertEqual(run(r, 0.2).face.mix.to, .happy)
    XCTAssertEqual(run(r, 4.9).state, .finished)
    XCTAssertEqual(run(r, 0.2).state, .idle)
    let o = run(r, 1)
    XCTAssertTrue(o.resting)
    XCTAssertEqual(o.face.mix.to, .neutral)
  }

  func testFailedSlumpsWithASadFaceForThreeSeconds() {
    let r = rig()
    r.setState(.failed)
    let o = run(r, 1.5)
    XCTAssertEqual(o.face.mix.to, .sad)
    XCTAssertLessThan(o.pose.pitch, -15)
    XCTAssertLessThan(o.pos.y, -0.1)
    XCTAssertEqual(run(r, 1.4).state, .failed)
    XCTAssertEqual(run(r, 0.3).state, .idle)
  }

  func testDrowsyIsSleepyAndWakingIsSurprisedFor16s() {
    let d = rig()
    d.setState(.drowsy)
    XCTAssertEqual(run(d, 1).face.mix.to, .sleepy)
    XCTAssertEqual(run(d, 6).state, .drowsy)
    let w = rig()
    w.setState(.waking)
    XCTAssertEqual(run(w, 1.2).face.mix.to, .surprised)
    XCTAssertEqual(run(w, 0.6).state, .idle)
    XCTAssertEqual(run(w, 1).face.mix.to, .neutral)
    let l = rig()
    l.setState(.listening)
    XCTAssertEqual(run(l, 1).face.mix.to, .calm)
  }

  func testReducedMotionIsTheEndStateWithNoMorphAndNoMotion() {
    let r = BubbleRig(size: 40, still: true)
    r.begin(.rest)
    r.setState(.thinking)
    let o = r.settle()
    XCTAssertEqual(o.morph!.scale, 22 / BubbleLooks.mark, accuracy: 0.05)
    XCTAssertGreaterThan(o.morph?.parts.count ?? 0, 0)
    XCTAssertEqual(r.step(1).morph!.scale, o.morph!.scale, accuracy: 1e-6)
    let f = BubbleRig(size: 40, still: true)
    f.begin(.rest)
    f.setState(.finished)
    XCTAssertEqual(f.settle().face.mix, .still(.happy))
  }

  // MARK: the eyes stay off the rim (#251) for every face and every look

  func testEveryFaceAndEachHalfWayToAnotherKeepsItsGapToTheRim() {
    var poses: [BubblePose] = [.rest, .front]
    for y in [-40.0, 0, 40] { for p in [-20.0, 20] { poses.append(BubblePose(yaw: y, pitch: p, roll: y / 4)) } }
    for size in [CGFloat(24), 48, 132] {
      let g = BubbleRim.eyeGap(size)
      for form in BubbleForm.allCases {
        for f in Face.allCases {
          for pose in poses { XCTAssertGreaterThanOrEqual(BubbleRim.eyeRoom(form, size, pose, expr: .still(f)), g - 0.0015, "\(form) \(size) \(f) \(pose)") }
        }
        for (a, b) in [(Face.neutral, Face.happy), (.surprised, .sad), (.calm, .confused), (.inspecting, .sleepy), (.squinted, .surprised)] {
          for u in [0.3, 0.6] {
            for pose in poses.prefix(4) { XCTAssertGreaterThanOrEqual(BubbleRim.eyeRoom(form, size, pose, expr: .init(from: a, to: b, u: u)), g - 0.0015, "\(form) \(size) \(a)>\(b)") }
          }
        }
      }
    }
  }

  func testEveryLookKeepsTheEyesOffTheRimWheneverTheFaceShows() {
    let states: [BubbleState] = [.thinking, .searching, .reading, .working, .streaming, .waiting, .writing, .finished, .failed, .drowsy, .listening, .sleeping, .waking, .curious, .confused, .annoyed]
    for size in [CGFloat(24), 132] {
      let g = BubbleRim.eyeGap(size)
      for form in BubbleForm.allCases {
        for st in states {
          let r = BubbleRig(size: size, seed: 5)
          r.begin(.rest)
          r.setState(st)
          // sampled as the web's test does: steps of 1/8 s (each held to the rig's 0.1 s most)
          let secs = BubbleWork.look(st).next != nil ? 6 : 10
          for i in 0..<(secs * 8) {
            let o = r.step(1.0 / 8)
            // every third frame is checked, so the sweep stays quick (about 0.3 s apart over the whole state)
            if i % 3 != 0 { continue }
            if let m = o.morph, !m.face { continue }
            let room = BubbleRim.eyeRoom(form, size, o.pose, blink: o.blink, expr: o.face.mix)
            XCTAssertGreaterThanOrEqual(room, g - 0.0015, "\(form) \(size) \(st) step \(i)")
          }
        }
      }
    }
  }

  // MARK: while it works, it never holds one look (owner: cycle, never the same for 5-10 s)

  func testWhileItWorksNothingHoldsMoreThan5sNothingTwiceInARowAndItLeadsWithItsOwn() {
    let states: [BubbleState] = [.thinking, .searching, .reading, .working, .waiting, .writing, .streaming]
    for st in states {
      let r = rig(seed: 11)
      r.setState(st)
      // a look, or a clip of the busy and writing-the-reply looks, is one thing shown
      var shown: String?
      var since = 0
      var looks: [BubbleState] = []
      var things: [String] = []
      var longest = 0.0
      for i in 0...(90 * 60) {
        let o = r.step(1.0 / 60)
        XCTAssertEqual(o.primary, st, "\(st)")
        let thing = BubbleWork.isFamily(o.state) ? "\(o.state.rawValue):\(o.clip ?? "null")" : o.state.rawValue
        if thing != shown {
          shown = thing
          things.append(thing)
          if looks.last != o.state { looks.append(o.state) }
          since = i
        }
        longest = max(longest, Double(i - since) / 60)
      }
      XCTAssertEqual(looks.first, BubbleWork.lookOf(st), "\(st)")
      for i in 1..<things.count { XCTAssertNotEqual(things[i], things[i - 1], "\(st) at \(i)") }
      XCTAssertLessThanOrEqual(longest, BubbleWork.cycleHold + 0.1, "\(st)")
      XCTAssertLessThanOrEqual(longest, 5.1, "\(st)")
      if BubbleWork.isFamily(st) {
        // busy work and writing the reply stay in their own look and keep changing clips
        XCTAssertEqual(Set(looks), [BubbleWork.lookOf(st)], "\(st)")
        XCTAssertGreaterThanOrEqual(Set(things).count, 3, "\(st)")
      } else {
        // thinking and editing a file lead with their own look and go back to the face in between
        XCTAssertEqual(Set(looks), Set(BubbleWork.round(st)), "\(st)")
      }
    }
  }

  func testANewKindOfWorkLeadsAtOnceAndTheOrderGoesOnFromThere() {
    let r = rig(seed: 2)
    r.setState(.thinking)
    for _ in 0..<60 { r.step(1.0 / 60) }
    r.setState(.writing)
    XCTAssertEqual(r.step(0).state, .writing)
    XCTAssertEqual(BubbleWork.nextLook(.writing, of: .writing), .working)
    XCTAssertEqual(BubbleWork.round(.writing), [.writing, .working, .streaming])
    XCTAssertEqual(BubbleWork.round(.thinking), [.thinking, .working, .streaming])
    XCTAssertEqual(BubbleWork.round(.searching), [.working])
    XCTAssertEqual(BubbleWork.cycleHold, 5)
    XCTAssertEqual(BubbleWork.lookOf(.reading), .working)
    XCTAssertTrue(BubbleWork.isWorking(.reading))
    XCTAssertFalse(BubbleWork.isWorking(.finished))
  }

  func testTheEyesOnlyGoForTheThinkingDotsAndThePencil() {
    for kind in BubbleWork.Kind.allCases {
      for look in BubbleWork.round(BubbleWork.kindState[kind]!) where BubbleWork.look(look).morph != nil {
        XCTAssertTrue(look == .thinking || look == .writing, "\(kind) shows \(look)")
      }
    }
    // the pencil only while it really writes a file or a note
    XCTAssertEqual(BubbleWork.Kind.allCases.filter { BubbleWork.kindState[$0] == .writing }, [.memoryWrite, .edit])
  }

  func testReadingIsTheWorkingLookAndGoesOnWithTheClipItIsOn() {
    let r = rig(seed: 4)
    r.setState(.working)
    let c = run(r, 2).clip
    XCTAssertNotNil(c)
    r.setState(.reading)
    let o = r.step(0)
    XCTAssertEqual(o.state, .working)
    XCTAssertEqual(o.clip, c)
    XCTAssertTrue(BubbleWork.isFamily(.reading))
    XCTAssertFalse(BubbleWork.isFamily(.writing))
    XCTAssertEqual(BubbleWork.clipCap, 5)
  }

  func testDoneFailedAndDrowsyAreNotCycledAndReducedMotionKeepsItsEndState() {
    for st in [BubbleState.finished, .failed, .drowsy] {
      let r = rig(seed: 3)
      r.setState(st)
      for _ in 0..<(60 * 2) { XCTAssertEqual(r.step(1.0 / 60).state, st) }
    }
    let r = BubbleRig(size: 40, still: true)
    r.begin(.rest)
    r.setState(.thinking)
    r.settle()
    for _ in 0..<(60 * 20) { XCTAssertEqual(r.step(1.0 / 60).state, .thinking) }
  }

  func testTheMorphBetweenLooksIsTheSpringyOneTheBodyDoesNotJump() {
    let r = rig(seed: 5)
    r.setState(.thinking)
    var prev = r.step(1.0 / 60).morph?.scale ?? 1
    for _ in 0..<(60 * 12) {
      let s = r.step(1.0 / 60).morph?.scale ?? 1
      XCTAssertLessThan(abs(s - prev), 0.08)
      prev = s
    }
  }
}
