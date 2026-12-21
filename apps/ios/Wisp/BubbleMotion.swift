import SwiftUI

/*
 * How bubbles move (2026-11-30, canvas "Agents that follow you and react", approved). The same
 * numbers and steps as the web's bubbleMath.ts and bubbleSequence.ts. The eyes themselves are
 * BubbleEyes.swift and how a face behaves is BubbleFace below (2026-12-20, after the reference app's).
 */

/** yaw (right +), pitch (up +), roll (clockwise +) in degrees */
struct BubblePose: Equatable {
  var yaw: Double
  var pitch: Double
  var roll: Double

  /** at rest: the reference app's rest rotation, turned up and to the right with the face rolled anticlockwise */
  static let rest = BubblePose(yaw: 33.293, pitch: 15.896, roll: -25.385)
  static let front = BubblePose(yaw: 0, pitch: 0, roll: 0)

  func mix(_ b: BubblePose, _ u: Double) -> BubblePose {
    BubblePose(yaw: yaw + (b.yaw - yaw) * u, pitch: pitch + (b.pitch - pitch) * u, roll: roll + (b.roll - roll) * u)
  }
}

enum BubbleMath {
  static let d2r = Double.pi / 180
  static let r2d = 180 / Double.pi
  static let tau = Double.pi * 2

  /** at or above this size a bubble is big: it idles and looks toward your finger */
  static let bigAt: CGFloat = 96
  /** per-frame easing at 60 fps: gaze and hold 0.86, pose 0.6 (`1 − k^(dt·60)`) */
  static func ease(_ base: Double, _ dt: Double) -> Double { 1 - pow(base, dt * 60) }

  static func clamp1(_ n: Double) -> Double { max(-1, min(1, n)) }
  static func clamp01(_ n: Double) -> Double { max(0, min(1, n)) }
  static func ss(_ u: Double) -> Double { let u = clamp01(u); return u * u * (3 - 2 * u) }

  /** how shut the eyes are `s` seconds into a blink (0.26 s in all) */
  static func blinkS(_ s: Double) -> Double {
    if s < 0 || s >= 0.26 { return 0 }
    if s < 0.095 { return ss(s / 0.095) }
    if s < 0.128 { return 1 }
    return 1 - ss((s - 0.128) / 0.13)
  }
  struct Face {
    /** the glass's bright centre (% of the box) and the rim's turn (degrees) */
    var glassX, glassY, rimTurn: Double
  }

  /** Where the glass's shine and rim go for a pose: yaw (right +) and pitch (up +) in degrees. */
  static func glassFor(yaw: Double, pitch: Double) -> Face {
    let fx = sin(yaw * d2r) * cos(pitch * d2r), fy = sin(pitch * d2r)
    return Face(glassX: 50 + fx * 16, glassY: 54 - fy * 14, rimTurn: yaw * 0.8)
  }

  /** a squashy hop `u` of the way through: height (fraction of the radius) and squash */
  static func bounce(_ u: Double) -> (lift: Double, sx: Double, sy: Double) {
    let air = sin(Double.pi * u)
    let ground = max(0, 1 - u / 0.15) + max(0, (u - 0.85) / 0.15)
    return (0.3 * air, 1 + 0.08 * ground - 0.04 * air, 1 - 0.1 * ground + 0.06 * air)
  }
  static func spinYaw(_ u: Double) -> Double { 360 * (1 - cos(Double.pi * clamp01(u))) / 2 }
  static func nodPitch(_ u: Double) -> Double { -16 * pow(sin(Double.pi * clamp01(u)), 2) }

  /** the three tiny bubbles `t` s into their float (nil: still); `spread` 1 = still apart where the bubble was. Fractions of its size. */
  static func dotAt(_ i: Int, _ t: Double?, spread: Double) -> (x: Double, y: Double, sx: Double, sy: Double) {
    let off = Double(1 - i) * 0.29 * spread
    guard let t else { return (off, 0, 1, 1) }
    let ph = tau * t / 1.2 - Double(i) * 0.95
    let v = cos(ph)
    return (off + sin(ph * 0.5 + Double(i)) * 0.015, -sin(ph) * 0.12, 1 - 0.07 * v, 1 + 0.07 * v)
  }
}

// MARK: the face

/**
 * How a bubble's face behaves (2026-12-20, after the reference app's, read from its renderer; the same numbers as
 * the web's bubbleFace.ts). A face is a pose of the body that BubbleEyes lays the eyes on. At rest it holds one pose
 * and is still: nothing drifts and nothing blinks. While it is playing (a tap, or a big bubble) it bridges to
 * the idle clips in 0.35 s and plays them in turn (B, B, D, B, A; just B for a small one): small authored turns with
 * their blinks. A blink is 0.26 s. Back to rest it bridges again. Times are ms.
 */
enum BubbleFace {
  /**
   * The soft rainbow rim of a round bubble by its radius in points (web: bubbleFace.ts softRim): clear
   * inside, fading in from `from` to `to` of the radius, solid beyond. The fade is 12% of the radius and the
   * solid 4% of it (a big bubble keeps 84% and 96%), with a floor of 1.4pt of fade and 1.2pt of solid.
   */
  static func softRim(radius R: CGFloat) -> (from: CGFloat, to: CGFloat) {
    let solid = max(0.04 * R, 1.2), fade = max(0.12 * R, 1.4)
    return (1 - (solid + fade) / R, 1 - solid / R)
  }

  /** bubbles under this many points play only the quiet clip */
  static let compactBelow: CGFloat = 48

  /** an idle clip: keys (time s, pitch down, yaw right, roll anticlockwise) in the order the reference app writes rotations, and its blinks */
  struct Clip {
    var d: Double
    var keys: [(Double, Double, Double, Double)]
    var blinks: [Double]
  }
  static let clipB = Clip(d: 4, keys: [(0.9, 0, 0, 0), (1.6, 0.1, -8.7, -2.5), (2.5, 1, 5.7, 1.7), (3.45, 0, 0, 0)], blinks: [1.48, 3.46])
  static let clipD = Clip(d: 6, keys: [(0, -15.9, 33.3, 25.4), (0.6, -34.3, 16.9, 15.1), (1.1, -34.3, 16.9, 15.1), (1.95, -6.2, 3.1, 14.3), (2.65, -6.2, 3.1, 14.3), (3.9, 7.6, 40.4, 25.5), (4.8, 7.6, 40.4, 25.5), (5.65, -15.9, 33.3, 25.4)], blinks: [0.59, 2.07, 2.37, 4.25])
  static let clipA = Clip(d: 6, keys: [(0.5, 0, 0, 0), (1.4, -16.1, -32.7, -11), (1.8, -13.5, -31.7, -11.6), (2.75, 10.4, 13.6, 10.7), (2.9, 22.8, 5.3, 5.2), (4.1, -24.9, 31.8, 15.1), (5.75, 0, 360, 0)], blinks: [1.16, 4.0, 5.64])
  /** the reference app's idle order, and just the quiet clip for a small bubble */
  static let idleSeq = [clipB, clipB, clipD, clipB, clipA]
  static let idleCompact = [clipB]
  static let bridgeMs = 350.0
  static let blinkMs = 260.0

  /**
   * A clip's turn at `t` seconds: the body's pose and a spin on top of it. A key that goes more than half way round (clip A ends
   * in a full turn) is a spin: the pose goes the short way and the rest is `spin`, which is never slid off the rim (an eye going
   * round the edge is cut at the rim instead, BubbleRim).
   */
  static func clipTurn(_ c: Clip, _ t: Double) -> (pose: BubblePose, spin: Double) {
    let k = c.keys
    func one(_ i: Int) -> (Double, Double, Double) { (k[i].2, -k[i].1, -k[i].3) }
    func wraps(_ i: Int) -> Double { abs(k[i + 1].2 - k[i].2) > 180 ? ((k[i + 1].2 - k[i].2) / 360).rounded() : 0 }
    if t <= k[0].0 { let p = one(0); return (BubblePose(yaw: p.0, pitch: p.1, roll: p.2), 0) }
    let last = k.count - 1
    if t >= k[last].0 {
      var w = 0.0
      for i in 0..<last { w += wraps(i) }
      let p = one(last)
      return (BubblePose(yaw: p.0 - 360 * w, pitch: p.1, roll: p.2), 360 * w)
    }
    var i = 0
    while i < k.count - 2 && k[i + 1].0 <= t { i += 1 }
    let e = BubbleMath.ss((t - k[i].0) / (k[i + 1].0 - k[i].0))
    let w = wraps(i)
    let a = one(i), z = one(i + 1)
    var spin = 0.0
    for j in 0..<i { spin += 360 * wraps(j) }
    let yawEnd = z.0 - 360 * w
    return (BubblePose(yaw: a.0 + (yawEnd - a.0) * e, pitch: a.1 + (z.1 - a.1) * e, roll: a.2 + (z.2 - a.2) * e), spin + 360 * w * e)
  }
  /** a clip's pose (without any spin) at `t` seconds */
  static func clipPose(_ c: Clip, _ t: Double) -> BubblePose { clipTurn(c, t).pose }

  /** the reference app's cubic-bezier (0.4, 0, 0.2, 1) */
  static func bezier(_ t: Double) -> Double {
    let x1 = 0.4, y1 = 0.0, x2 = 0.2, y2 = 1.0
    let c = max(0, min(1, t))
    var u = c
    for _ in 0..<8 {
      let m = 1 - u
      let x = 3 * m * m * u * x1 + 3 * m * u * u * x2 + u * u * u - c
      let dx = 3 * m * m * x1 + 6 * m * u * (x2 - x1) + 3 * u * u * (1 - x2)
      if abs(x) < 1e-6 || abs(dx) < 1e-6 { break }
      u = max(0, min(1, u - x / dx))
    }
    let m = 1 - u
    return 3 * m * m * u * y1 + 3 * m * u * u * y2 + u * u * u
  }

  /** how shut the eyes are `ms` after a blink began (0.26 s: close over 95 ms, hold two frames, open over 131 ms) */
  static func blinkAt(_ ms: Double) -> Double { BubbleMath.blinkS(ms / 1000) }

  /** how far the body turns toward a pointer two widths away: yaw, pitch (degrees) */
  static let gazeBall = (yaw: 18.0, pitch: 14.0), gazeOther = (yaw: 26.0, pitch: 19.0)

  enum Mode { case rest, enter, clip, leave }

  struct State {
    var mode = Mode.rest
    var from = BubblePose.rest
    var t0 = 0.0
    var seq: Int
    var clipT0 = 0.0
    var fired = 0
    var blinkT0 = -1e9
    var playUntil = 0.0
    var pose = BubblePose.rest
    var out = BubblePose.rest
    /** the clip's own spin (degrees), added after the rim slide */
    var spin = 0.0

    /** a face at rest; each starts the sequence at its own clip so a row of bubbles never moves together */
    init(now: Double, rand: () -> Double = { Double.random(in: 0..<1) }) {
      seq = Int(rand() * Double(BubbleFace.idleSeq.count)) % BubbleFace.idleSeq.count
      t0 = now; clipT0 = now
    }

    /** a tap: it plays for 1.6 s, facing the screen and blinking */
    mutating func tap(_ now: Double) { playUntil = now + 1600 }

    /** start from where a sequence left it: it bridges back to rest from there */
    mutating func from(_ now: Double, pose p: BubblePose) {
      mode = .leave; from = p; t0 = now; pose = p; out = p
    }

    /** one step: `playing` (big, or tapped), `look` the pointer's gaze (nothing on a phone), `form` for the gaze's reach */
    mutating func step(_ now: Double, playing: Bool, look: (Double, Double)? = nil, form: BubbleForm = .round, compact: Bool = false) {
      let want = playing || now < playUntil
      if mode != .clip { spin = 0 }
      let seqList = compact ? BubbleFace.idleCompact : BubbleFace.idleSeq
      if want && (mode == .rest || mode == .leave) { mode = .enter; from = pose; t0 = now }
      else if !want && (mode == .enter || mode == .clip) { mode = .leave; from = pose; t0 = now }
      switch mode {
      case .enter:
        let e = BubbleFace.bezier((now - t0) / BubbleFace.bridgeMs)
        pose = from.mix(BubbleFace.clipPose(seqList[seq % seqList.count], 0), e)
        if now - t0 >= BubbleFace.bridgeMs { mode = .clip; clipT0 = now; fired = 0 }
      case .clip:
        var c = seqList[seq % seqList.count]
        while (now - clipT0) / 1000 >= c.d {
          clipT0 += c.d * 1000
          seq = (seq + 1) % seqList.count
          fired = 0
          c = seqList[seq % seqList.count]
        }
        let t = (now - clipT0) / 1000
        let turn = BubbleFace.clipTurn(c, t)
        pose = turn.pose
        spin = turn.spin
        while fired < c.blinks.count && t >= c.blinks[fired] { blinkT0 = now; fired += 1 }
      case .leave:
        let e = BubbleFace.bezier((now - t0) / BubbleFace.bridgeMs)
        pose = from.mix(.rest, e)
        if now - t0 >= BubbleFace.bridgeMs { mode = .rest; pose = .rest }
      case .rest:
        pose = .rest
      }
      out = pose
      if let look, want {
        let g = BubbleEyes.spec(form).ball ? BubbleFace.gazeBall : BubbleFace.gazeOther
        out = BubblePose(yaw: pose.yaw + g.yaw * look.0, pitch: pose.pitch + g.pitch * look.1, roll: pose.roll)
      }
    }

    /** how shut the eyes are now (0 open ... 1 shut) */
    func blinkClosed(_ now: Double) -> Double { BubbleFace.blinkAt(now - blinkT0) }

    /** still turning or blinking (a resting face sleeps until a tap) */
    func moving(_ now: Double) -> Bool { mode != .rest || now - blinkT0 < BubbleFace.blinkMs + 20 }
  }
}

/** A poke (a tap on a bubble): spin, then a bounce, then a nod, in turn. */
enum BubblePoke: Int, CaseIterable {
  case spin, bounce, nod
  var duration: Double { switch self { case .spin: 0.9; case .bounce: 0.62; case .nod: 0.5 } }
}

// MARK: the pop of the active avatar

/**
 * The pop of the active avatar (2026-12-15, board "Chat bubbles: smaller, and one avatar only while working"): under your
 * message it grows from half size and fades in over 180 ms. The same numbers as the web's bubbleFx.ts; the working looks
 * themselves are BubbleLooks and BubbleRig (2026-12-20).
 */
enum BubbleFx {
  static let popS = 0.18

  private static func cl(_ v: Double) -> Double { max(0, min(1, v)) }
  private static func out(_ p: Double) -> Double { 1 - (1 - p) * (1 - p) }

  /** the pop `q` seconds in: the body's scale and opacity */
  static func pop(_ q: Double) -> (s: Double, op: Double) {
    let e = out(cl(q / popS))
    return (0.5 + 0.5 * e, e)
  }

  /** a small glass dot's laid-out size (pt) in a bubble `size` pt across */
  static func dotPx(_ size: CGFloat) -> CGFloat { max(5, size * 0.26) }
}

// MARK: around a message

/**
 * You send: the bubble is the avatar under your message (it pops in, 0.18 s) and goes into the look for what the agent
 * does (thinking, searching, busy, writing the reply ... BubbleWork), changing look as the work does, for as long as it
 * really works. When the reply lands it celebrates (the two "done" clips, 5.5 s, with a happy face), and then rests. Work
 * that stops with no reply, or a run that fails, slumps with a sad face (3 s). A run that sits on one thing for two
 * minutes dozes off. An agent messaging you: it faces you, hops with happy eyes, holds them, rests.
 * The same steps as the web's bubbleSequence.ts.
 */
struct BubbleSeq: Equatable {
  enum Phase: String { case turn, work, done, failed, hop, happy, neutral, back }
  enum Kind { case work, incoming }

  var kind: Kind
  var phase: Phase
  var at: Double
  var startedAt: Double
  var sawWork = false
  var workSeen: Double
  var landed = false
  /** what it is doing now (the look), and how long it has been on the same thing (the progress key, when it last changed) */
  var look = BubbleState.thinking
  var progress = ""
  var progressAt: Double

  struct Signals {
    /** a run of this agent here is going, and it has started writing its reply */
    var working = false
    var streaming = false
    /** the tool it is on (nil: none yet) */
    var tool: String? = nil
    /** a count of what it has done so far (tool calls and text), so a run that sits still can be told from one that goes on */
    var progress: String? = nil
    /** the run failed */
    var failed = false
  }

  static let startGrace = 15.0
  static let stopGrace = 1.2
  /** once it is clearly working, how soon the avatar may go into its look (s) */
  static let turnMin = 0.18
  static let workingPhases: Set<Phase> = [.turn, .work]
  private static let holds: Set<Phase> = [.work]

  static func duration(_ kind: Kind, _ p: Phase) -> Double {
    switch kind {
    case .work:
      switch p {
      case .turn: 0.18
      case .work: 0.2
      case .done: 5.5
      case .failed: 3
      default: 0
      }
    case .incoming:
      switch p {
      case .turn: 0.12
      case .hop: 0.62
      case .happy: 3
      case .neutral: 1.2
      case .back: 0.45
      default: 0
      }
    }
  }

  static func work(_ now: Double) -> BubbleSeq { BubbleSeq(kind: .work, phase: .turn, at: now, startedAt: now, workSeen: now, progressAt: now) }
  static func incoming(_ now: Double) -> BubbleSeq { BubbleSeq(kind: .incoming, phase: .turn, at: now, startedAt: now, workSeen: now, landed: true, progressAt: now) }

  /** you sent again: still working keeps going, finishing up starts over */
  static func sendAgain(_ s: BubbleSeq?, _ now: Double) -> BubbleSeq {
    if var s, s.kind == .work, workingPhases.contains(s.phase) { s.landed = false; return s }
    return work(now)
  }
  /** its reply landed; a bubble that isn't working gets the incoming hop */
  static func land(_ s: BubbleSeq?, _ now: Double) -> BubbleSeq {
    if var s, s.kind == .work, workingPhases.contains(s.phase) { s.landed = true; return s }
    if let s, s.kind == .incoming, s.phase != .back { return s }
    if let s, s.kind == .work { return s }
    return incoming(now)
  }

  /** the work stopped without a reply: no sign of it for a while (or never, long after you sent) */
  private func stopped(_ now: Double, _ sig: Signals) -> Bool {
    if sig.failed { return true }
    if sig.working { return false }
    return sawWork ? now - workSeen >= Self.stopGrace : now - startedAt >= Self.startGrace
  }

  /** nil: stay (a hold); .some(nil): the end */
  private func after(_ now: Double, _ sig: Signals) -> Phase?? {
    if kind == .incoming {
      let order: [Phase] = [.turn, .hop, .happy, .neutral, .back]
      guard let i = order.firstIndex(of: phase), i < order.count - 1 else { return .some(nil) }
      return .some(order[i + 1])
    }
    switch phase {
    case .turn: return .some(.work)
    case .work: return landed ? .some(.done) : stopped(now, sig) ? .some(.failed) : nil
    default: return .some(nil)
    }
  }

  /** the look for what the agent is doing, and a run that has sat on one thing too long dozes off */
  private func lookFor(_ now: Double, _ sig: Signals) -> BubbleSeq {
    let p = sig.progress ?? ""
    let pAt = p != progress ? now : progressAt
    let idle = sig.working && now - pAt >= BubbleWork.stuckAfter
    var l: BubbleState = !sig.working && !sig.streaming ? look : idle ? .drowsy : BubbleWork.state(tool: sig.tool, writing: sig.streaming)
    #if DEBUG
    if let w = BubbleWork.debugWork, sig.working { l = w }
    #endif
    var s = self
    s.look = l
    s.progress = p
    s.progressAt = pAt
    return s
  }

  /** moved on to `now`; nil when it's over and the bubble is back at rest */
  func step(_ now: Double, _ sig: Signals) -> BubbleSeq? {
    var cur = self
    if sig.working {
      cur.sawWork = true
      cur.workSeen = now
      cur = cur.lookFor(now, sig)
    } else if Self.workingPhases.contains(cur.phase) && cur.kind == .work {
      cur = cur.lookFor(now, sig)
    }
    for _ in 0..<16 {
      // clearly working: no need to wait out the whole turn
      let d = cur.kind == .work && cur.phase == .turn && cur.sawWork ? Self.turnMin : Self.duration(cur.kind, cur.phase)
      let end = cur.at + d
      if now < end { return cur }
      guard let next = cur.after(now, sig) else { return cur }
      guard let phase = next else { return nil }
      // a hold that ends starts its next step now; a timed one at the moment it was due
      cur.at = Self.holds.contains(cur.phase) ? max(end, now) : end
      cur.phase = phase
    }
    return cur
  }

  /** whether the avatar shows under your message: working, and the reply hasn't landed */
  enum ChatState { case working }
  var chatState: ChatState? {
    guard kind == .work, !landed, Self.workingPhases.contains(phase) else { return nil }
    return .working
  }

  struct Look {
    /** an agent working: the state its bubble is in (BubbleWork); the rig does the rest */
    var state: BubbleState?
    /** the active avatar pops in rather than just appearing (only its own bubble does), this far (s) into the step */
    var appear: Double?
    var pose: BubblePose
    var happy = false
    var bounce: Double?
    var bob = 0.0
    var blink = 0.0
  }

  static func look(_ p: Phase, kind: Kind = .work, u: Double, e: Double, look: BubbleState = .thinking) -> Look {
    let ss = BubbleMath.ss
    if kind == .work {
      switch p {
      case .turn: return Look(state: look, appear: e, pose: .front)
      case .work: return Look(state: look, pose: .front)
      case .done: return Look(state: .finished, pose: .front)
      default: return Look(state: .failed, pose: .front)
      }
    }
    switch p {
    case .turn: return Look(pose: .rest.mix(.front, ss(u)))
    case .hop: return Look(pose: BubblePose(yaw: 0, pitch: 6, roll: 0), happy: true, bounce: min(1, u))
    case .happy:
      // an agent messaging you sways and bobs
      let w = sin(BubbleMath.tau * e / 1.6)
      return Look(pose: BubblePose(yaw: 6 * w, pitch: 5, roll: 9 * w), happy: true, bob: max(0, sin(BubbleMath.tau * e / 0.8)) * (1 - min(1, u)))
    case .neutral: return Look(pose: .front)
    case .back: return Look(pose: .front.mix(.rest, ss(u)))
    default: return Look(pose: .front)
    }
  }

  /**
   * How it looks at `now`. An agent messaging you: going happy or back to plain eyes blinks, and the eyes change shape
   * 0.11 s into the blink; its plain eyes blink once more at 0.9 s.
   */
  func lookAt(_ now: Double) -> Look {
    let d = Self.duration(kind, phase)
    let e = max(0, now - at)
    var l = Self.look(phase, kind: kind, u: d > 0 ? min(1, e / d) : 1, e: e, look: look)
    guard kind == .incoming else { return l }
    if phase == .hop {
      l.blink = BubbleMath.blinkS(e)
      if e < 0.11 { l.happy = false }
    } else if phase == .neutral {
      l.blink = max(BubbleMath.blinkS(e), BubbleMath.blinkS(e - 0.9))
      if e < 0.11 { l.happy = true }
    }
    return l
  }
}

/**
 * Every agent's sequence, by agent and chat, so its row, the chat's header and the small row under
 * your message all show the same step. Driven by the Store: you send, a run starts or writes, a
 * message lands. Bubbles read `current` while they draw; a light timer moves the steps on and tells
 * views when one changes.
 */
@MainActor @Observable
final class BubbleDirector {
  static let shared = BubbleDirector()

  /** "agentId|channelId" → the step it's on ("work.work"); what views watch, so they redraw only when a step changes */
  private(set) var steps: [String: String] = [:]
  /** the sequences themselves, moved on every tick (when it last saw work changes all the time; views don't need that) */
  @ObservationIgnored private var live: [String: BubbleSeq] = [:]
  @ObservationIgnored weak var store: Store?
  @ObservationIgnored private var timer: Timer?

  static func key(_ agentId: String, _ channelId: String) -> String { "\(agentId)|\(channelId)" }
  static var now: Double { Date().timeIntervalSinceReferenceDate }

  func signals(_ key: String) -> BubbleSeq.Signals {
    guard let store else { return .init() }
    let parts = key.split(separator: "|", maxSplits: 1).map(String.init)
    guard parts.count == 2 else { return .init() }
    let (agentId, channelId) = (parts[0], parts[1])
    let runs = store.liveRuns.values.filter { $0.agentId == agentId && $0.channelId == channelId }.sorted { $0.id < $1.id }
    // what it is doing: the tool it is on, or writing; and a count of what it has done, to tell a run that sits still
    if let r = runs.last {
      return .init(working: true, streaming: runs.contains { !$0.text.isEmpty }, tool: r.tool, progress: "\(r.calls)|\(r.text.isEmpty ? 0 : 1)|\(r.tool ?? "")")
    }
    // a run that hasn't said anything yet: the agent's status shows it's on it
    let busy = store.agent(agentId)?.status == .busy && store.activityChannel[agentId] == channelId
    return .init(working: busy, streaming: false, tool: nil, progress: "busy")
  }

  /** is something playing for this agent here (observed: a view reading it redraws when that changes) */
  func playing(_ key: String) -> Bool { steps[key] != nil }

  /** where its sequence is right now, moved on without saving (cheap enough to call every frame) */
  func current(_ key: String, _ now: Double) -> BubbleSeq? {
    guard let s = live[key] else { return nil }
    return s.step(now, signals(key))
  }

  func chatState(agent agentId: String, channel channelId: String) -> BubbleSeq.ChatState? {
    let k = Self.key(agentId, channelId)
    _ = steps[k]
    return live[k]?.chatState
  }

  /** you sent a message to this agent here */
  func sent(agent agentId: String, channel channelId: String, store: Store) {
    self.store = store
    let k = Self.key(agentId, channelId)
    set(k, BubbleSeq.sendAgain(current(k, Self.now), Self.now))
  }

  /** a run of this agent here showed up: if nothing is playing yet, it starts working */
  func runSeen(agent agentId: String, channel channelId: String, store: Store) {
    self.store = store
    let k = Self.key(agentId, channelId)
    if let s = current(k, Self.now), s.kind == .work, BubbleSeq.workingPhases.contains(s.phase) { return }
    set(k, .work(Self.now))
  }

  /** a message from this agent landed here; `inFront`: the chat is on screen */
  func landed(agent agentId: String, channel channelId: String, inFront: Bool, store: Store) {
    self.store = store
    let k = Self.key(agentId, channelId)
    let cur = current(k, Self.now)
    if cur == nil && inFront { return }
    set(k, BubbleSeq.land(cur, Self.now))
  }

  private static func sig(_ s: BubbleSeq?) -> String? { s.map { "\($0.kind).\($0.phase.rawValue).\($0.startedAt)" } }

  private func set(_ key: String, _ s: BubbleSeq) {
    live[key] = s
    publish(key)
    guard timer == nil else { return }
    timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
      MainActor.assumeIsolated { BubbleDirector.shared.tick() }
    }
  }

  private func publish(_ key: String) {
    let next = Self.sig(live[key])
    if steps[key] != next { steps[key] = next }
  }

  private func tick() {
    let now = Self.now
    for (k, s) in live {
      live[k] = s.step(now, signals(k))
      publish(k)
    }
    if live.isEmpty { timer?.invalidate(); timer = nil }
  }
}

// MARK: the tiny glass bubbles

enum GlassDot {
  private static let rimHex = ["#ff7cc4", "#7fb0ff", "#6fe8c0", "#ffe27a", "#ff9c80", "#bf86ff", "#ff7cc4"]

  /** a tiny bubble in an agent's colour: tinted glass, a rainbow rim, a shine (the working dots and the unread dot) */
  static func draw(_ ctx: GraphicsContext, in r: CGRect, color hex: String) {
    let c = Color(hex: GhostColor.safe(hex, fallback: "#a59bff"))
    let circle = Path(ellipseIn: r)
    var g = ctx
    g.clip(to: circle)
    var fill = g
    fill.translateBy(x: r.midX, y: r.minY + r.height * 0.54)
    fill.scaleBy(x: r.width * 0.72, y: r.height * 0.72)
    fill.fill(Path(CGRect(x: -2, y: -2, width: 4, height: 4)), with: .radialGradient(
      Gradient(stops: [.init(color: c.opacity(0.5), location: 0), .init(color: c.opacity(0.66), location: 0.7), .init(color: c.opacity(0.82), location: 1)]),
      center: .zero, startRadius: 0, endRadius: 1))
    g.stroke(circle, with: .color(.white.opacity(0.3)), lineWidth: 2)
    ctx.drawLayer { layer in
      layer.fill(circle, with: .conicGradient(Gradient(colors: rimHex.map { Color(hex: $0) }), center: CGPoint(x: r.midX, y: r.midY), angle: .degrees(-70)))
      layer.blendMode = .destinationIn
      layer.fill(circle, with: .radialGradient(Gradient(stops: [.init(color: .clear, location: 0.62), .init(color: .black, location: 0.88)]),
        center: CGPoint(x: r.midX, y: r.midY), startRadius: 0, endRadius: r.width / 2))
    }
    var shine = ctx
    shine.clip(to: circle)
    shine.translateBy(x: r.minX + r.width * 0.34, y: r.minY + r.height * 0.26)
    shine.scaleBy(x: r.width * 0.30, y: r.height * 0.20)
    shine.fill(Path(ellipseIn: CGRect(x: -1, y: -1, width: 2, height: 2)), with: .radialGradient(
      Gradient(colors: [.white.opacity(0.95), .white.opacity(0)]), center: .zero, startRadius: 0, endRadius: 1))
  }
}

/** A tiny glass bubble in an agent's colour, as a view (the unread dot). */
struct GlassDotView: View {
  var color: String
  var size: CGFloat
  var body: some View {
    Canvas { ctx, sz in GlassDot.draw(ctx, in: CGRect(origin: .zero, size: sz), color: color) }
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }
}

/**
 * The parts of the working looks (BubbleLooks), drawn in a context whose origin is the bubble's top-left (web: paintParts in
 * bubbleLoop.ts): small glass dots in the agent's colour, the plain dot a shaped body turns into, rings, a pencil and its ink.
 * Rings, pencil and ink are lines in the agent's colour, lifted toward white in dark mode and deepened in light mode.
 */
enum BubbleParts {
  static func line(_ hex: String, dark: Bool) -> Color {
    let v = GhostColor.rgb(GhostColor.safe(hex, fallback: "#a59bff"))
    let c = dark ? v.map { ($0 * 0.78 + 255 * 0.22) / 255 } : v.map { $0 * 0.82 / 255 }
    return Color(red: c[0], green: c[1], blue: c[2])
  }

  /** a smooth line through points (Catmull-Rom as cubic segments) */
  static func smooth(_ e: [CGPoint]) -> Path {
    var p = Path()
    let n = e.count
    guard n >= 2 else { return p }
    p.move(to: e[0])
    if n == 2 { p.addLine(to: e[1]); return p }
    for r in 0..<(n - 1) {
      let i = e[max(r - 1, 0)], a = e[r], o = e[r + 1], s = e[min(r + 2, n - 1)]
      p.addCurve(to: o, control1: CGPoint(x: a.x + (o.x - i.x) / 6, y: a.y + (o.y - i.y) / 6), control2: CGPoint(x: o.x - (s.x - a.x) / 6, y: o.y - (s.y - a.y) / 6))
    }
    return p
  }

  /**
   * `bodyDot`: how much the plain dot a shaped body becomes shows (0: none), `bodyScale` how big the body is now.
   */
  static func draw(_ ctx: GraphicsContext, core: BubbleLooks.Core?, size s: CGFloat, color: String, dark: Bool, bodyDot: Double = 0, bodyScale: Double = 1, opacity: Double = 1) {
    guard let core else { return }
    let R = Double(s) / 2, zoom = core.zoom
    func len(_ v: Double) -> CGFloat { CGFloat(BubbleLooks.toRadii(v) * zoom * R) }
    func at(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: R + Double(len(x)), y: R + Double(len(y))) }
    var c = ctx
    c.opacity *= opacity
    var discs = 0
    for part in core.parts {
      guard case let .disc(x, y, r, op) = part, discs < 5 else { continue }
      discs += 1
      var d = c
      d.opacity *= op
      let dia = 2 * len(r), m = at(x, y)
      GlassDot.draw(d, in: CGRect(x: m.x - dia / 2, y: m.y - dia / 2, width: dia, height: dia), color: color)
    }
    if bodyDot > 0.01 {
      // the plain dot the shaped body becomes: as big as the body is now
      var d = c
      d.opacity *= bodyDot
      let dia = s * CGFloat(bodyScale), m = CGPoint(x: R + core.dx * zoom * R, y: R + core.dy * zoom * R)
      GlassDot.draw(d, in: CGRect(x: m.x - dia / 2, y: m.y - dia / 2, width: dia, height: dia), color: color)
    }
    let ink = line(color, dark: dark)
    for part in core.parts {
      switch part {
      case let .ring(r, w, op):
        let rr = len(r)
        c.stroke(Path(ellipseIn: CGRect(x: R - Double(rr), y: R - Double(rr), width: Double(rr) * 2, height: Double(rr) * 2)), with: .color(ink.opacity(op)), lineWidth: max(1.1, len(w)))
      case let .ink(pts, w, op):
        c.stroke(smooth(pts.map { at($0.x, $0.y) }), with: .color(ink.opacity(op)), style: StrokeStyle(lineWidth: max(1.1, len(w)), lineCap: .round, lineJoin: .round))
      case let .pencil(x, y, rot, op):
        let wd = len(30), ht = len(88)
        var p = c
        p.translateBy(x: at(x, y).x, y: at(x, y).y)
        p.rotate(by: .degrees(rot))
        p.opacity *= op
        let style = StrokeStyle(lineWidth: max(1.1, wd * 0.14), lineCap: .round, lineJoin: .round)
        p.stroke(Path(roundedRect: CGRect(x: -wd / 2, y: -ht / 2, width: wd, height: ht), cornerRadius: wd / 2), with: .color(ink), style: style)
        var nib = Path()
        nib.move(to: CGPoint(x: -wd / 2, y: ht / 2 - wd * 0.9))
        nib.addLine(to: CGPoint(x: wd / 2, y: ht / 2 - wd * 0.9))
        p.stroke(nib, with: .color(ink), style: style)
      case .disc: break
      }
    }
  }
}

// MARK: the active avatar under your message

/**
 * While an agent works on what you sent: its one active avatar under your last message, on the left
 * where the reply will land. It pops in and goes into the look for what its agent is doing (BubbleWork), and is
 * gone when the reply takes its place; nothing stays beside messages. Tap for its steps and Stop (the activity
 * pill's actions). Reduce Motion: the look's end state, still (BubbleRig.settle). Replaces the pill for agents
 * working right here.
 */
struct WorkingRows: View {
  @Environment(Store.self) private var store
  var channel: Channel
  @State private var open: Agent?

  var body: some View {
    // once its words show, the reply itself has taken its place
    let list = store.workingHere(channel).filter { a in
      !store.liveRuns.values.contains { $0.agentId == a.id && $0.channelId == channel.id && $0.threadId == nil && !$0.text.isEmpty }
    }
    ForEach(list) { a in
      Button { open = a } label: {
        AgentAvatar(agent: a, size: 24, showStatus: false, chat: channel.id, pop: true)
          .frame(width: 24, height: 24)
          .padding(.leading, 12)
          .padding(.vertical, 2)
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("\(a.name) \(ActivityText.phrase(store.activity[a.id])). Show what it's doing")
    }
    .sheet(item: $open) { AgentWorkSheet(agentId: $0.id, others: list.map(\.id), hereThread: nil) }
  }
}

extension Store {
  /**
   * Agents working at the top of this chat (shown in the small rows under your message): a run here,
   * a busy DM agent not yet placed, or one its bubble shows working after you sent.
   */
  func workingHere(_ channel: Channel) -> [Agent] {
    let director = BubbleDirector.shared
    return agents.filter { a in
      if director.chatState(agent: a.id, channel: channel.id) != nil { return true }
      guard a.status == .busy else { return false }
      if activityChannel[a.id] == channel.id { return activityThread[a.id] == nil }
      return activityChannel[a.id] == nil && dmAgent(channel)?.id == a.id
    }
  }
}
