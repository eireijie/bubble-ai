import Foundation

/** One frame of a working bubble (web: RigOut in bubbleRig.ts). */
struct BubbleRigOut: Equatable {
  /** the look shown, and what the agent is doing (they differ while it cycles) */
  var state: BubbleState
  var primary: BubbleState
  /** the clip it plays now */
  var clip: String?
  /** the body's turn, and the spin on top (degrees) */
  var pose: BubblePose
  var spin: Double
  /** the body's place (body radii, y up), its squash about `anchor`, and its size against the usual */
  var pos: (x: Double, y: Double)
  var squash: (x: Double, y: Double)
  var anchor: Double
  var zoom: Double
  var face: BubbleExpr.FaceNow
  /** how shut the eyes are (blinks and lids) */
  var blink: Double
  /** the morph: nil when the body is a body */
  var morph: BubbleLooks.Core?
  /** back at rest: the bubble's own face may take over */
  var resting: Bool

  static func == (a: BubbleRigOut, b: BubbleRigOut) -> Bool {
    a.state == b.state && a.primary == b.primary && a.clip == b.clip && a.pose == b.pose && a.spin == b.spin && a.pos == b.pos && a.squash == b.squash && a.anchor == b.anchor
      && a.zoom == b.zoom && a.face == b.face && a.blink == b.blink && a.morph == b.morph && a.resting == b.resting
  }
}

/*
 * What a bubble does while its agent works (2026-12-20): one rig per bubble that plays the authored body moves of the
 * state it is in (BubbleWork: busy, writing the reply, done, stopped, ...), holds or plays the faces, and morphs the body
 * into a look (BubbleLooks) with the reference app's springs. The same rig as the web's bubbleRig.ts. Pure: no drawing,
 * no clock (time is passed in, in seconds).
 *
 * Moves: a clip is a few tracks (BubbleClips). Clips of a state play one after another (the busy ones in a shuffled
 * order that never repeats the one before), and a move into another clip, or another state, blends over 0.35 s on the ease
 * (0.4, 0, 0.2, 1). A state with a `next` (done, stopped, waking) goes there when its clips (or its hold) are over, and
 * back at rest the rig says so (`resting`) and the bubble's own face takes over.
 * Morph: the body shrinks into the dot of a look with a half turn (amount and turn: springs at 14 per s, which look
 * changes: 11 per s, all critically damped); the face is shown while it is less than half in.
 */
final class BubbleRig {
  /** how long a move into another clip or state takes (s), and its ease */
  static let blendS = 0.35
  static let blendEase: [Double] = [0.4, 0, 0.2, 1]
  /** the usual body size in a clip's zoom track: a clip's zoom is against this */
  private static let bodyZoom = 0.6
  /** how far into a clip the still picture (reduced motion) is taken, of its length */
  private static let stillAt = 0.8
  private static let d2r = Double.pi / 180

  /** a track's value at `t`: before the first key the first, after the last the last, between them eased by the key's own ease */
  static func sample(_ track: [[Double]], _ t: Double, _ n: Int) -> [Double]? {
    guard let first = track.first, let last = track.last else { return nil }
    if t <= first[0] { return Array(first[1...n]) }
    if t >= last[0] { return Array(last[1...n]) }
    var i = 0
    while i < track.count - 2 && track[i + 1][0] <= t { i += 1 }
    let a = track[i], b = track[i + 1]
    let e = BubbleExpr.cubic((t - a[0]) / max(b[0] - a[0], 1e-9), Array(a[(1 + n)..<(5 + n)]))
    return (0..<n).map { k in a[1 + k] + (b[1 + k] - a[1 + k]) * e }
  }

  /** names a clip may call a face by, and the faces they are */
  private static let alias: [String: BubbleExpr.Face] = ["thinking": .sad, "strange": .inspecting, "angry": .neutral, "inspect": .inspecting, "squint": .squinted, "idle": .neutral, "smile": .happy, "sleep": .sleepy]
  static func faceNamed(_ name: String) -> BubbleExpr.Face {
    let n = name.trimmingCharacters(in: .whitespaces).lowercased()
    return alias[n] ?? BubbleExpr.Face(rawValue: n) ?? .neutral
  }

  struct Move {
    var pose: BubblePose
    var pos: (x: Double, y: Double)
    var squash: (x: Double, y: Double)
    var zoom: Double
    static let rest = Move(pose: .rest, pos: (0, 0), squash: (1, 1), zoom: 1)
    func mix(_ b: Move, _ e: Double) -> Move {
      Move(pose: pose.mix(b.pose, e), pos: (pos.x + (b.pos.x - pos.x) * e, pos.y + (b.pos.y - pos.y) * e),
           squash: (squash.x + (b.squash.x - squash.x) * e, squash.y + (b.squash.y - squash.y) * e), zoom: zoom + (b.zoom - zoom) * e)
    }
  }

  struct Clip {
    var name: String
    var d: Double
    var at: (Double) -> (move: Move, spin: Double)
    /** the face it plays at `t` (nil: none of its own) */
    var face: (Double) -> BubbleExpr.Face?
    var lids: (Double) -> Double
    var blinks: [Double]
  }

  nonisolated(unsafe) private static let clips: [String: Clip] = {
    var out: [String: Clip] = [:]
    for (name, k) in [("B", BubbleFace.clipB), ("D", BubbleFace.clipD)] {
      out[name] = Clip(name: name, d: k.d, at: { t in
        let r = BubbleFace.clipTurn(k, t)
        return (Move(pose: r.pose, pos: (0, 0), squash: (1, 1), zoom: 1), r.spin)
      }, face: { _ in nil }, lids: { _ in 0 }, blinks: k.blinks)
    }
    for (name, k) in BubbleClips.all {
      let faces = k.expr.filter { $0.1 != "blink" }
      let blinks = k.expr.filter { $0.1 == "blink" }.map(\.0)
      out[name] = Clip(name: name, d: k.d, at: { t in
        let r = sample(k.rot, t, 3), p = sample(k.pos, t, 2), s = sample(k.squash, t, 2), z = sample(k.zoom, t, 1)
        // a clip writes its turn as pitch down, yaw right, roll anticlockwise
        let pose = r.map { BubblePose(yaw: $0[1], pitch: -$0[0], roll: -$0[2]) } ?? BubblePose(yaw: 0, pitch: 0, roll: 0)
        return (Move(pose: pose, pos: p.map { ($0[0], $0[1]) } ?? (0, 0), squash: s.map { ($0[0], $0[1]) } ?? (1, 1), zoom: z.map { $0[0] / bodyZoom } ?? 1), 0)
      }, face: { t in
        var f: BubbleExpr.Face?
        for (at, v) in faces {
          if at <= t + 1e-9 { f = faceNamed(v) } else { break }
        }
        return f
      }, lids: { t in sample(k.lids, t, 1)?[0] ?? 0 }, blinks: blinks)
    }
    return out
  }()
  static func clip(_ name: String) -> Clip? { clips[name] }
  /** the anchor a clip squashes about: 0 the middle, -1 the bottom edge */
  private static func anchorOf(_ name: String) -> Double { BubbleClips.all[name]?.anchor ?? 0 }

  /** a small seeded random (the busy clips' order); the same numbers as the web's */
  private struct Seeded {
    var t: UInt32
    init(_ seed: Int) { t = UInt32(truncatingIfNeeded: Int32(truncatingIfNeeded: seed)) }
    mutating func next() -> Double {
      t = t &+ 1831565813
      var e = (t ^ (t >> 15)) &* (t | 1)
      e ^= e &+ ((e ^ (e >> 7)) &* (e | 61))
      return Double(e ^ (e >> 14)) / 4294967296
    }
  }

  private(set) var state = BubbleState.idle
  private var rnd: Seeded
  private let size: Double
  private var still: Bool
  /** time in the state and in its clip (s), the clip, and the clips still to play */
  private var stateT = 0.0
  private var clip: Clip?
  private var clipT = 0.0
  private var clipName: String?
  /** the clips still to play of each state, and the one it played last: a look that comes round again plays another clip */
  private var bags: [BubbleState: [String]] = [:]
  private var lasts: [BubbleState: String?] = [:]
  /** what the agent is doing (the state asked for); `state` is the look shown, which cycles while it works */
  private(set) var primary = BubbleState.idle
  private var holdT = 0.0
  private var order = 0
  /** the clip the shown look is on (or last started) */
  var last: String? { lasts[state] ?? nil }
  /** the clip a state played last */
  func last(of s: BubbleState) -> String? { lasts[s] ?? nil }
  /** the move the clip started blending from, and how far along the blend is (s) */
  private var from = Move.rest
  private var blendT = BubbleRig.blendS
  private var move = Move.rest
  private var anchor = 0.0
  private var face = BubbleExpr.FaceMotion()
  private var held: BubbleExpr.Face?
  private var blinkAt = -1e9
  private var blinked = 0
  private var time = 0.0
  // the morph
  private var amount = BubbleLooks.Spring(BubbleLooks.omegaAmount, 0)
  private var swap = BubbleLooks.Spring(BubbleLooks.omegaSwap, 1)
  private var spin = BubbleLooks.Spring(BubbleLooks.omegaSpin, 0)
  private var kind: BubbleLooks.Morph?
  private var outgoing: BubbleLooks.Morph?
  private var kindAt = 0.0
  private var outAt = 0.0
  private var turned = false
  private var half = 0.0
  private var dir = 1.0
  private var target: BubbleLooks.Morph?
  /** the body's turn when the morph began (to the nearest whole turn) */
  private var capture: BubblePose?
  private(set) var resting = true

  /** `size` the bubble's size in points (it shapes the zoom); `still` reduced motion: end states, no morph */
  init(size: CGFloat, seed: Int = 1, still: Bool = false) {
    self.size = Double(size)
    self.still = still
    rnd = Seeded(seed)
  }

  /** the pose it starts from (where the bubble's own face is) */
  func begin(_ pose: BubblePose) {
    move = Move(pose: pose, pos: (0, 0), squash: (1, 1), zoom: 1)
    from = move
    blendT = Self.blendS
  }

  /**
   * What the agent is doing. A working state leads: it shows that look now (unless it is already on it) and, as long as the
   * work goes on, goes round the other looks every `cycleHold` s, with the springy morph between (a busy or writing-the-reply
   * primary stays on its look and keeps changing clips). Anything else is shown as it is.
   */
  func setState(_ s: BubbleState) {
    guard s != primary else { return }
    primary = s
    if BubbleWork.isWorking(s) {
      // already on that look: the hold goes on
      if BubbleWork.lookOf(s) != state { enter(BubbleWork.lookOf(s)) }
      return
    }
    enter(s)
  }

  private func enter(_ s: BubbleState) {
    state = s
    stateT = 0
    holdT = 0
    resting = false
    order = 0
    let look = BubbleWork.look(s)
    held = look.face
    startClip(blend: true)
    morphTo(look.morph)
    if still { _ = settle() }
  }

  /** the work goes on and the reduced-motion end state is not asked for */
  private var cycling: Bool { BubbleWork.isWorking(primary) && !still }

  private func morphTo(_ k: BubbleLooks.Morph?) {
    let was = kind
    if let k, k != was {
      if was != nil && amount.x > 0.02 {
        outgoing = was
        outAt = kindAt
        swap.x = still ? 1 : 0
      } else {
        outgoing = nil
        swap.x = 1
      }
      swap.v = 0
      swap.t = 1
      kind = k
      kindAt = time
    }
    target = k
    let on = k != nil
    amount.t = on ? 1 : 0
    if on != turned {
      if on && !still { dir = rnd.next() < 0.5 ? 1 : -1 }
      if !still {
        half += Double.pi * dir
        spin.t = half
      }
      turned = on
    }
  }

  /** the next clip of the state: in order for the ones that end (done), shuffled for the ones that go round */
  private func nextClip() -> String? {
    let look = BubbleWork.look(state)
    if look.clips.isEmpty { return nil }
    if look.next != nil && look.hold == nil { return order < look.clips.count ? look.clips[order] : nil }
    var bag = bags[state] ?? []
    if bag.isEmpty {
      var b = look.clips
      var i = b.count - 1
      while i > 0 {
        let j = Int((rnd.next() * Double(i + 1)).rounded(.down))
        b.swapAt(i, j)
        i -= 1
      }
      let before = lasts[state] ?? nil
      if let k = b.firstIndex(where: { $0 != before }), k > 0 { b.swapAt(0, k) }
      bag = b
    }
    let next = bag.isEmpty ? nil : bag.removeFirst()
    bags[state] = bag
    return next
  }

  private func startClip(blend: Bool) {
    let name = nextClip()
    lasts[state] = .some(name)
    clip = name.flatMap { Self.clips[$0] }
    clipName = clip == nil ? nil : name
    clipT = 0
    blinked = 0
    anchor = name.map(Self.anchorOf) ?? 0
    if blend {
      from = move
      blendT = 0
    }
  }

  private var blinkOn: Bool { time - blinkAt < 0.26 }

  /** where its clip is (the body at the clip's own time), blended in from where the last one ended */
  private func pose() -> (move: Move, spin: Double) {
    let target: (move: Move, spin: Double) = clip.map { $0.at(clipT) } ?? (Move.rest, 0)
    if blendT >= Self.blendS { return target }
    return (from.mix(target.move, BubbleExpr.cubic(blendT / Self.blendS, Self.blendEase)), target.spin)
  }

  /** how long a clip plays: a working look's clips no longer than `clipCap` */
  private func length(_ c: Clip) -> Double { BubbleWork.isWorking(state) ? min(c.d, BubbleWork.clipCap) : c.d }

  /** Move on `dt` s. */
  func step(_ dt: Double) -> BubbleRigOut {
    let d = min(0.1, max(0, dt))
    time += d
    stateT += d
    if blendT < Self.blendS { blendT = min(Self.blendS, blendT + d) }
    let look = BubbleWork.look(state)
    // the clip: on, and on to the next
    if clip != nil {
      clipT += d
      while let c = clip, clipT >= length(c) {
        let left = clipT - length(c)
        // a busy or writing-the-reply look visited in the round (the work is another kind) plays one clip and goes on
        if cycling && BubbleWork.isFamily(state) && !BubbleWork.isFamily(primary) {
          enter(BubbleWork.nextLook(state))
          break
        }
        if let next = look.next, look.hold == nil {
          order += 1
          if order >= look.clips.count {
            primary = next
            enter(next)
            break
          }
        }
        startClip(blend: false)
        clipT = left
        from = move
        blendT = 0
      }
    }
    if let next = look.next, let hold = look.hold, stateT >= hold {
      primary = next
      enter(next)
    }
    // working: it goes on to the next look when this one has had its time
    if cycling && !BubbleWork.isFamily(primary) {
      holdT += d
      if holdT >= BubbleWork.cycleHold { enter(BubbleWork.nextLook(state)) }
    }
    let cur = clip
    // blinks of the clip as it crosses them, and the face it wants (the one it holds, else the clip's own, else the plain one)
    if let cur {
      while blinked < cur.blinks.count && clipT >= cur.blinks[blinked] {
        blinkAt = time
        blinked += 1
      }
    }
    let want = held ?? cur?.face(clipT) ?? .neutral
    if want != face.face { face.set(want, blinking: blinkOn) }
    if !blinkOn { face.release() }
    face.step(d)
    // the morph
    drive(d)
    let (move, clipSpin) = pose()
    self.move = move
    let v = 1 - min(1, max(0, amount.x))
    let morphing = amount.x > 0 || !settled
    func whole(_ a: Double) -> Double { 360 * (a / 360 + 0.5).rounded(.down) }
    if morphing && capture == nil { capture = BubblePose(yaw: whole(move.pose.yaw), pitch: whole(move.pose.pitch), roll: whole(move.pose.roll)) }
    if !morphing { capture = nil }
    let S = capture ?? BubblePose(yaw: 0, pitch: 0, roll: 0)
    let yaw = S.yaw + (move.pose.yaw - S.yaw) * v
    // a turn of more than half a circle (some clips go right round) is a spin on top of the turn the body can really make
    let lim = ((yaw + 180).truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360) - 180
    let pose = BubblePose(yaw: lim, pitch: S.pitch + (move.pose.pitch - S.pitch) * v, roll: S.roll + (move.pose.roll - S.roll) * v)
    let tau = Double.pi * 2
    var halfTurn = (spin.x.truncatingRemainder(dividingBy: tau) + tau).truncatingRemainder(dividingBy: tau) / Self.d2r
    if !halfTurn.isFinite { halfTurn = 0 }
    let m = morphFrame()
    let lids = max(cur.map { $0.lids(clipT) } ?? 0, BubbleMath.blinkS(time - blinkAt))
    let faceNow = face.now()
    let blink = max(lids, faceNow.lids)
    let quiet = state == .idle && !morphingNow && blendT >= Self.blendS && !face.moving
    resting = quiet
    return BubbleRigOut(
      state: state, primary: primary, clip: clipName, pose: pose, spin: clipSpin + halfTurn + (yaw - lim),
      pos: (move.pos.x * v, move.pos.y * v),
      squash: (1 + (move.squash.x - 1) * v, 1 + (move.squash.y - 1) * v),
      anchor: anchor, zoom: move.zoom, face: faceNow, blink: blink, morph: m, resting: quiet)
  }

  private var morphingNow: Bool { amount.x > 0.001 || amount.t > 0 }
  private var settled: Bool { abs(amount.x - amount.t) < 0.001 && abs(spin.t - spin.x) < 0.01 && swap.x > 0.996 }

  private func drive(_ dt: Double) {
    if target == nil && amount.x < 0.004 {
      kind = nil
      outgoing = nil
    }
    if swap.x > 0.996 { outgoing = nil }
    if still {
      swap.x = 1
      spin.x = spin.t
      amount.x = amount.t
      return
    }
    amount.step(dt)
    swap.step(dt)
    spin.step(dt)
  }

  private func morphFrame() -> BubbleLooks.Core? {
    if kind == nil && amount.x < 0.001 { return nil }
    return BubbleLooks.core(.init(amount: amount.x, kind: kind, outgoing: outgoing, swap: swap.x, clock: time - kindAt, outClock: time - outAt, still: still), size: size)
  }

  /** the end state without any motion (reduced motion): every spring where it is going, the clip taken late in its length */
  @discardableResult func settle() -> BubbleRigOut {
    amount.snap()
    swap.snap()
    spin.snap()
    if let c = clip {
      clipT = min(c.d * Self.stillAt, c.d - 1e-3)
      blendT = Self.blendS
    }
    still = true
    drive(0)
    face.set(held ?? clip?.face(clipT) ?? .neutral)
    face.p = 1
    face.from = face.to
    return step(0)
  }
}
