import SwiftUI

/*
 * How bubbles move (2026-11-30, canvas "Agents that follow you and react", approved). The same
 * numbers and steps as the web's bubbleMath.ts and bubbleSequence.ts.
 *
 * The face is two eyes on a sphere the size of the bubble, 16° either side of centre and 4° up.
 * Turning the face (yaw, pitch) slides the eyes across, squeezes them toward the edge and fades them
 * round the back; roll tips it. Small bubbles sit still in a rest pose until something happens; big
 * ones idle on their own and look toward your finger.
 */

/** yaw, pitch, roll in degrees */
struct BubblePose: Equatable {
  var yaw: Double
  var pitch: Double
  var roll: Double

  /** at rest: face turned up and to the right, rolled (BubbleFace.restLook) */
  static let rest: BubblePose = { let p = BubbleFace.lookToPose(lx: BubbleFace.restLook.lx, ly: BubbleFace.restLook.ly, tw: BubbleFace.restLook.tw); return BubblePose(yaw: p.yaw, pitch: p.pitch, roll: p.roll) }()
  static let front = BubblePose(yaw: 0, pitch: 0, roll: 0)
  static let tumble = BubblePose(yaw: -30, pitch: -26, roll: -28)
  static let lean = BubblePose(yaw: 9, pitch: 7, roll: 3)

  func mix(_ b: BubblePose, _ u: Double) -> BubblePose {
    BubblePose(yaw: yaw + (b.yaw - yaw) * u, pitch: pitch + (b.pitch - pitch) * u, roll: roll + (b.roll - roll) * u)
  }
}

enum BubbleMath {
  /** the look a pose means (for starting the face's own loop from where a sequence left it) */
  static func poseNow(_ p: BubblePose) -> (lx: Double, ly: Double, tw: Double) {
    let k = BubbleFace.poseToLook(yaw: p.yaw, pitch: p.pitch, roll: p.roll)
    return (k.lx, k.ly, k.tw)
  }
  static let d2r = Double.pi / 180
  static let r2d = 180 / Double.pi
  static let tau = Double.pi * 2

  /** at or above this size a bubble is big: it idles and looks toward your finger */
  static let bigAt: CGFloat = 96
  /** how far a big bubble turns toward the finger, and how long it holds after the finger lifts */
  static let followYaw = 24.0, followPitch = 18.0, holdSeconds = 2.5
  static let eyeLon = 18.2, eyeLat = -0.5, eyeW: CGFloat = 0.11, eyeH: CGFloat = 0.17
  private static let surface = 0.98
  /** per-frame easing at 60 fps: gaze and hold 0.86, pose 0.6 (`1 − k^(dt·60)`) */
  static func ease(_ base: Double, _ dt: Double) -> Double { 1 - pow(base, dt * 60) }

  static func clamp1(_ n: Double) -> Double { max(-1, min(1, n)) }
  static func clamp01(_ n: Double) -> Double { max(0, min(1, n)) }
  static func ss(_ u: Double) -> Double { let u = clamp01(u); return u * u * (3 - 2 * u) }

  static func keyed(_ keys: [(Double, Double)], _ t: Double) -> Double {
    for i in 1..<keys.count where t <= keys[i].0 {
      let a = keys[i - 1], b = keys[i]
      return a.1 + (b.1 - a.1) * ss((t - a.0) / (b.0 - a.0))
    }
    return keys[keys.count - 1].1
  }

  /** how shut the eyes are `s` seconds into a blink (0.26 s in all) */
  static func blinkS(_ s: Double) -> Double {
    if s < 0 || s >= 0.26 { return 0 }
    if s < 0.095 { return ss(s / 0.095) }
    if s < 0.128 { return 1 }
    return 1 - ss((s - 0.128) / 0.13)
  }
  static func blinkAt(_ list: [Double], _ t: Double) -> Double { list.reduce(0) { max($0, blinkS(t - $1)) } }
  static func nextBlinkIn() -> Double { 2.8 + Double.random(in: 0...1) * 3.7 }

  struct Clip {
    var d: Double
    var yaw, pitch, roll, s: [(Double, Double)]
    var blinks: [Double]
  }
  static let clipB = Clip(d: 4, yaw: [(0, 0), (1.6, -8.7), (2.5, 5.7), (3.46, 0), (4, 0)], pitch: [(0, 0), (1.6, 2.5), (2.9, -1.5), (4, 0)], roll: [(0, 0), (1.6, -2), (2.5, 1.5), (4, 0)], s: [(0, 1), (1.6, 1.05), (3.84, 1), (4, 1)], blinks: [1.48, 3.46])
  static let clipD = Clip(d: 6, yaw: [(0, 0), (0.7, 10), (2.2, 10), (2.6, 2), (3.6, 2), (4.1, -18), (5.3, -18), (6, 0)], pitch: [(0, 0), (0.7, 16), (2.2, 16), (2.6, 4), (3.6, 4), (4.1, -5), (5.3, -5), (6, 0)], roll: [(0, 0), (0.7, 6), (2.2, 6), (2.6, 5), (3.6, 5), (4.1, -7), (5.3, -7), (6, 0)], s: [(0, 1), (3, 1.03), (6, 1)], blinks: [0.59, 2.07, 2.37, 4.25])
  /** B, D, B, B, looping */
  static let idleList = [clipB, clipD, clipB, clipB]
  static let idleTotal = idleList.reduce(0) { $0 + $1.d }
  static func idleAt(_ t: Double) -> (clip: Clip, t: Double) {
    var u = (t.truncatingRemainder(dividingBy: idleTotal) + idleTotal).truncatingRemainder(dividingBy: idleTotal)
    for c in idleList {
      if u < c.d { return (c, u) }
      u -= c.d
    }
    return (clipB, 0)
  }

  private static func rot(_ v: (Double, Double, Double), _ cy: Double, _ sy: Double, _ cp: Double, _ sp: Double) -> (Double, Double, Double) {
    let x1 = v.0 * cy + v.2 * sy, z1 = -v.0 * sy + v.2 * cy
    return (x1, v.1 * cp + z1 * sp, -v.1 * sp + z1 * cp)
  }
  private static func onSphere(_ lonDeg: Double, _ latDeg: Double, _ cy: Double, _ sy: Double, _ cp: Double, _ sp: Double) -> (x: Double, y: Double, z: Double) {
    let lon = lonDeg * d2r, lat = latDeg * d2r
    let n = rot((sin(lon) * cos(lat), sin(lat), cos(lon) * cos(lat)), cy, sy, cp, sp)
    return (0.5 + n.0 * 0.5 * surface, 0.5 - n.1 * 0.5 * surface, n.2)
  }

  struct Eye {
    /** centre in the face box, fractions of the bubble */
    var x, y: Double
    /** foreshortening against its size facing you */
    var sx, sy: Double
    var angle: Double
    var opacity: Double
  }
  struct Face {
    var eyes: [Eye]
    /** the glass's bright centre (% of the box) and the rim's turn (degrees) */
    var glassX, glassY, rimTurn: Double
    /** carries the mouth and face wear with the eyes (fractions of the box) */
    var wear: CGAffineTransform
    var wearOpacity: Double
  }

  static let eyeRest: [(x: Double, y: Double)] = [-1.0, 1.0].map { s in let p = onSphere(s * eyeLon, eyeLat, 1, 0, 1, 0); return (p.x, p.y) }
  private static let mouthLat = asin((0.5 - 0.62) / (0.5 * surface)) * r2d
  private static func fade(_ z: Double) -> Double { clamp01(z / 0.18) }

  /** The face turned by yaw (right +) and pitch (up +), tipped by roll (clockwise +); roll 0 when the body turns instead. */
  static func projectFace(yaw: Double, pitch: Double, roll: Double = 0) -> Face {
    let cy = cos(yaw * d2r), sy = sin(yaw * d2r), cp = cos(pitch * d2r), sp = sin(pitch * d2r)
    let cr = cos(roll * d2r), sr = sin(roll * d2r)
    func tip(_ x: Double, _ y: Double) -> (Double, Double) { (0.5 + (x - 0.5) * cr - (y - 0.5) * sr, 0.5 + (x - 0.5) * sr + (y - 0.5) * cr) }
    let lat = eyeLat * d2r
    let eyes: [Eye] = [-1.0, 1.0].map { side in
      let lon = side * eyeLon * d2r
      let c = onSphere(side * eyeLon, eyeLat, cy, sy, cp, sp)
      let tH = rot((cos(lon), 0, -sin(lon)), cy, sy, cp, sp)
      let tV = rot((-sin(lon) * sin(lat), cos(lat), -cos(lon) * sin(lat)), cy, sy, cp, sp)
      let (x, y) = tip(c.x, c.y)
      return Eye(x: x, y: y, sx: hypot(tH.0, tH.1), sy: hypot(tV.0, tV.1), angle: atan2(-tH.1, tH.0) * r2d + roll, opacity: fade(c.z))
    }
    let front = rot((0, 0, 1), cy, sy, cp, sp)
    let m = onSphere(0, mouthLat, cy, sy, cp, sp)
    let (mx, my) = tip(m.x, m.y)
    let a0 = eyeRest[0], b0 = eyeRest[1]
    let ux = b0.x - a0.x, vx = 0.5 - a0.x, vy = 0.62 - a0.y
    let du = (eyes[1].x - eyes[0].x, eyes[1].y - eyes[0].y), dv = (mx - eyes[0].x, my - eyes[0].y)
    let a = du.0 / ux, b = du.1 / ux
    let c = (dv.0 - a * vx) / vy, d = (dv.1 - b * vx) / vy
    let e = eyes[0].x - (a * a0.x + c * a0.y), f = eyes[0].y - (b * a0.x + d * a0.y)
    return Face(eyes: eyes, glassX: 50 + front.0 * 16, glassY: 54 - front.1 * 14, rimTurn: yaw * 0.8,
      wear: CGAffineTransform(a: a, b: b, c: c, d: d, tx: e, ty: f), wearOpacity: fade(onSphere(0, eyeLat, cy, sy, cp, sp).z))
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

// MARK: the face (board B)

/**
 * The bubble's face (2026-12-15, owner-approved "board B"): two near-black pills on the bubble's own
 * sphere, turned up and to the right at rest. The same numbers as the web's bubbleFace.ts. A look is
 * where the face points (lx, ly) and a twist `tw` (degrees) about its own axis; times are ms.
 */
enum BubbleFace {
  static let lon = 18.2, lat = -0.5, w = 0.259, l = 0.564
  static let restLook = (lx: 0.355, ly: 0.465, tw: 29.5)
  /**
   * How a resting face stays alive (the Grok Bot's: small saccades every 0.5-2 s, a blink that squashes the eyes to dashes
   * for about a frame every few seconds, at every size); web bubbleFace.ts DRIFT and BLINK. A drift moves the look up to
   * `x` across and `y` up either side of rest in about 45 ms; a blink is one square dip `ms` long, two frames at 60 fps.
   */
  static let drift = (x: 0.06, y: 0.05, minMs: 500.0, maxMs: 2000.0, tau: 45.0)
  static let blink = (ms: 33.0, minMs: 3000.0, maxMs: 6000.0)
  /** the approved glass radius in the bubble's box: the sphere the board's pills were measured on. Each shape's own, smaller radius is in BubbleForm.faceFits. */
  static let radius = 0.49
  /** where a shape's face sits (centre in fractions of the bubble's box) and the radius of its sphere: BubbleForm.faceFits */
  struct Fit: Equatable { var cx, cy, s, g, gr, gap, reach: Double }
  /** the sizes each shape's layout is fitted at (web: FIT_AT) */
  static let fitAt: [CGFloat] = [24, 52, 150]
  /**
   * The soft rainbow rim of a round bubble by its radius in points (web: bubbleFace.ts softRim): clear
   * inside, fading in from `from` to `to` of the radius, solid beyond. The fade is 12% of the radius and the
   * solid 4% of it (a big bubble keeps 84% and 96%), with a floor of 1.4pt of fade and 1.2pt of solid, so a
   * 24pt bubble keeps a thin rim that still shows as a rainbow.
   */
  static func softRim(radius R: CGFloat) -> (from: CGFloat, to: CGFloat) {
    let solid = max(0.04 * R, 1.2), fade = max(0.12 * R, 1.4)
    return (1 - (solid + fade) / R, 1 - solid / R)
  }
  private static let d2r = Double.pi / 180, r2d = 180 / Double.pi

  typealias M3 = [[Double]]

  static func lookRot(_ lx: Double, _ ly: Double, _ twDeg: Double, lz: Double? = nil) -> M3 {
    let c = lz ?? sqrt(max(0, 1 - lx * lx - ly * ly))
    var ax = -ly, ay = lx
    let s = hypot(ax, ay)
    let t = twDeg * d2r, ct = cos(t), st = sin(t)
    let T: M3 = [[ct, -st, 0], [st, ct, 0], [0, 0, 1]]
    let A: M3
    if s < 1e-9 { A = c < 0 ? [[-1, 0, 0], [0, 1, 0], [0, 0, -1]] : [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }
    else {
      ax /= s; ay /= s
      let k = 1 - c
      A = [[c + ax * ax * k, ax * ay * k, ay * s], [ax * ay * k, c + ay * ay * k, -ax * s], [-ay * s, ax * s, c]]
    }
    var M: M3 = Array(repeating: [0, 0, 0], count: 3)
    for i in 0..<3 { for j in 0..<3 { for q in 0..<3 { M[i][j] += A[i][q] * T[q][j] } } }
    return M
  }
  private static func mv(_ M: M3, _ v: (Double, Double, Double)) -> (Double, Double, Double) {
    (M[0][0] * v.0 + M[0][1] * v.1 + M[0][2] * v.2, M[1][0] * v.0 + M[1][1] * v.1 + M[1][2] * v.2, M[2][0] * v.0 + M[2][1] * v.1 + M[2][2] * v.2)
  }

  struct Pill {
    /** centre on the unit sphere, y down; z is how far it faces you */
    var x, y, z: Double
    /** the pill's own axes as a matrix(a, b, c, d); c and d carry the blink */
    var a, b, c, d: Double
  }
  /** The two pills for a look; `open` (0...1) squashes them for a blink. */
  static func pillEyes(lx: Double, ly: Double, tw: Double, open: Double = 1, lz: Double? = nil) -> [Pill] {
    let M = lookRot(lx, ly, tw, lz: lz)
    let ph = lat * d2r
    return [-1.0, 1.0].map { sd in
      let la = sd * lon * d2r
      let E = mv(M, (cos(ph) * sin(la), sin(ph), cos(ph) * cos(la)))
      let U = mv(M, (cos(la), 0, -sin(la)))
      let V = mv(M, (-sin(ph) * sin(la), cos(ph), -sin(ph) * cos(la)))
      return Pill(x: E.0, y: -E.1, z: E.2, a: U.0, b: -U.1, c: -V.0 * open, d: V.1 * open)
    }
  }
  static func opacity(_ z: Double) -> Double { max(0, min(1, z / 0.12)) }
  static func open(forBlink closed: Double) -> Double { 1 - 0.88 * closed }

  /** An eye's middle (x, y from the sphere times its radius) held within `reach` of the face's middle. */
  static func reachClamp(_ x: Double, _ y: Double, _ reach: Double) -> (x: Double, y: Double) {
    let d = hypot(x, y)
    return d <= reach ? (x, y) : (x * reach / d, y * reach / d)
  }
  /**
   * A shape's lean (web: gainLook): the look's angle from straight ahead is scaled by `g` (and the twist by
   * `gr`), eased back to 1 as the angle goes from 52 to 90 degrees so a spin still goes all the way round.
   */
  static func gainLook(g: Double, gr: Double, lx: Double, ly: Double, lz: Double, tw: Double) -> (lx: Double, ly: Double, lz: Double, tw: Double) {
    let th = acos(max(-1, min(1, lz)))
    if th < 1e-6 { return (lx, ly, lz, tw * gr) }
    let t = max(0, min(1, (th - 0.9) / (Double.pi / 2 - 0.9)))
    let sm = t * t * (3 - 2 * t)
    let th2 = th * (g + (1 - g) * sm)
    let k = sin(th2) / sin(th)
    return (lx * k, ly * k, cos(th2), tw * (gr + (1 - gr) * sm))
  }
  static func gainPose(g: Double, gr: Double, yaw: Double, pitch: Double, roll: Double) -> (yaw: Double, pitch: Double, roll: Double) {
    if g == 1 && gr == 1 { return (yaw, pitch, roll) }
    let k = poseToLook(yaw: yaw, pitch: pitch, roll: roll)
    let o = gainLook(g: g, gr: gr, lx: k.lx, ly: k.ly, lz: k.lz, tw: k.tw)
    if k.lz <= 0 { return (yaw, pitch, -o.tw) }
    return (atan2(o.lx, hypot(o.ly, o.lz)) * r2d, atan2(o.ly, o.lz) * r2d, -o.tw)
  }

  /** the look a pose (yaw and pitch in degrees, roll clockwise +) means, and back; a spin keeps a look at its back (lz < 0) */
  static func poseToLook(yaw: Double, pitch: Double, roll: Double) -> (lx: Double, ly: Double, lz: Double, tw: Double) {
    let y = yaw * d2r, p = pitch * d2r
    return (sin(y), cos(y) * sin(p), cos(y) * cos(p), -roll)
  }
  static func lookToPose(lx: Double, ly: Double, tw: Double) -> (yaw: Double, pitch: Double, roll: Double) {
    let lz = sqrt(max(0, 1 - lx * lx - ly * ly))
    return (atan2(lx, hypot(ly, lz)) * r2d, atan2(ly, lz) * r2d, -tw)
  }

  // turns: each of the three numbers has its own curve (the measured ones)
  enum Curve {
    case quad(from: Double, to: Double, t0: Double, dur: Double, delay: Double)
    case expo(from: Double, to: Double, t0: Double, tau: Double)

    func value(_ now: Double) -> Double {
      switch self {
      case let .quad(from, to, t0, dur, delay):
        let p = max(0, min(1, (now - t0 - delay) / dur))
        return from + (to - from) * (1 - (1 - p) * (1 - p))
      case let .expo(from, to, t0, tau):
        return to + (from - to) * exp(-max(0, now - t0) / tau)
      }
    }
    func arrived(_ now: Double) -> Bool {
      switch self {
      case let .quad(_, _, t0, dur, delay): return now - t0 - delay >= dur
      case let .expo(from, to, t0, tau): return abs(from - to) * exp(-max(0, now - t0) / tau) < 0.0015
      }
    }
    var target: Double {
      switch self { case let .quad(_, to, _, _, _): return to; case let .expo(_, to, _, _): return to }
    }
  }

  enum Mode { case rest, follow, script }

  struct State {
    var lx: Curve, ly: Curve, tw: Curve
    var mode = Mode.rest
    var busy = 0.0
    var nextGl: Double, nextBl: Double, blT = -1e9

    /** a face at rest; the first drift and blink come at their own random times so a screen of bubbles never moves together */
    init(now: Double, rand: () -> Double = { Double.random(in: 0..<1) }) {
      func still(_ v: Double) -> Curve { .expo(from: v, to: v, t0: 0, tau: 1) }
      lx = still(BubbleFace.restLook.lx); ly = still(BubbleFace.restLook.ly); tw = still(BubbleFace.restLook.tw)
      nextGl = now + BubbleFace.drift.minMs + rand() * (BubbleFace.drift.maxMs - BubbleFace.drift.minMs)
      nextBl = now + 1000 + rand() * (BubbleFace.blink.maxMs - 1000)
    }

    func cur(_ now: Double) -> (lx: Double, ly: Double, tw: Double) { (lx.value(now), ly.value(now), tw.value(now)) }

    /** face you: sideways in 290 ms, up and the twist settle fast */
    mutating func turnTo(_ now: Double, _ tx: Double, _ ty: Double) {
      let c = cur(now)
      lx = .quad(from: c.lx, to: tx, t0: now, dur: 290, delay: 0)
      ly = .expo(from: c.ly, to: ty, t0: now, tau: 78)
      tw = .expo(from: c.tw, to: 0, t0: now, tau: 72)
    }
    /** back to rest in 370 ms: sideways first, then up, the roll last */
    mutating func toRest(_ now: Double) {
      let c = cur(now)
      lx = .quad(from: c.lx, to: BubbleFace.restLook.lx, t0: now, dur: 200, delay: 0)
      ly = .quad(from: c.ly, to: BubbleFace.restLook.ly, t0: now, dur: 370, delay: 0)
      tw = .quad(from: c.tw, to: BubbleFace.restLook.tw, t0: now, dur: 270, delay: 33)
    }
    /** start from where a sequence left it; it eases back to rest from there */
    mutating func from(_ now: Double, lx x: Double, ly y: Double, tw t: Double) {
      lx = .expo(from: x, to: x, t0: now, tau: 1); ly = .expo(from: y, to: y, t0: now, tau: 1); tw = .expo(from: t, to: t, t0: now, tau: 1)
      mode = .script; busy = 0
    }
    mutating func follow(_ now: Double, _ tx: Double, _ ty: Double) {
      let c = cur(now)
      lx = .expo(from: c.lx, to: tx, t0: now, tau: 80)
      ly = .expo(from: c.ly, to: ty, t0: now, tau: 80)
      tw = .expo(from: c.tw, to: 0, t0: now, tau: 72)
    }

    /** one step of its own behaviour: `look` is where to look while something points at it (nothing on a phone), else it rests, drifting a little every 0.5-2 s; blinks every 3-6 s */
    mutating func step(_ now: Double, look: (Double, Double)? = nil, rand: () -> Double = { Double.random(in: 0..<1) }) {
      if now >= busy {
        if let look {
          if mode != .follow { turnTo(now, look.0, look.1); mode = .follow }
          else if abs(look.0 - lx.target) > 0.01 || abs(look.1 - ly.target) > 0.01 { follow(now, look.0, look.1) }
        } else {
          if mode != .rest { toRest(now); mode = .rest; nextGl = now + BubbleFace.drift.minMs }
          // drift: every 0.5-2 s a small jump of where it looks, to somewhere near rest; it stays there until the next
          if now > nextGl {
            nextGl = now + BubbleFace.drift.minMs + rand() * (BubbleFace.drift.maxMs - BubbleFace.drift.minMs)
            let q = cur(now)
            lx = .expo(from: q.lx, to: BubbleFace.restLook.lx + (rand() * 2 - 1) * BubbleFace.drift.x, t0: now, tau: BubbleFace.drift.tau)
            ly = .expo(from: q.ly, to: BubbleFace.restLook.ly + (rand() * 2 - 1) * BubbleFace.drift.y, t0: now, tau: BubbleFace.drift.tau)
          }
        }
      }
      if now > nextBl { blT = now; nextBl = now + BubbleFace.blink.minMs + rand() * (BubbleFace.blink.maxMs - BubbleFace.blink.minMs) }
    }

    /** a tap: face the screen, blink, then go back (1.6 s) */
    mutating func tap(_ now: Double) {
      busy = now + 1600; mode = .script
      turnTo(now, 0, -0.02)
      blT = now + 160; nextBl = now + 5000
    }

    /** how shut the eyes are (0 open, 1 shut): a blink is one square dip to dashes, `blink.ms` long */
    func blinkClosed(_ now: Double) -> Double {
      let p = (now - blT) / BubbleFace.blink.ms
      return p < 0 || p >= 1 ? 0 : 1
    }

    /** still turning or blinking (otherwise it can sleep until `nextEvent`) */
    func moving(_ now: Double) -> Bool {
      if !lx.arrived(now) || !ly.arrived(now) || !tw.arrived(now) { return true }
      return now - blT < BubbleFace.blink.ms + 20 && now >= blT - 1
    }
    func nextEvent(_ now: Double) -> Double {
      if busy > now { return min(busy, nextBl) }
      if mode == .script { return now }
      return min(nextBl, nextGl)
    }
  }
}

/** A poke (a tap on a bubble): spin, then a bounce, then a nod, in turn. */
enum BubblePoke: Int, CaseIterable {
  case spin, bounce, nod
  var duration: Double { switch self { case .spin: 0.9; case .bounce: 0.62; case .nod: 0.5 } }
}

// MARK: the working look

/**
 * What a bubble does while its agent works (2026-12-15, board "Chat bubbles: smaller, and one avatar only
 * while working"). The same numbers as the web's bubbleFx.ts, in seconds:
 * pop 180 ms (the avatar under your message grows from half size), split 260 ms (the body shrinks to
 * 0.4 and fades while three small glass bubbles spread out and bob in a wave), form 650 ms (the dots
 * close in, the bubble comes back with happy arc eyes and a squash and stretch), merge 250 ms (the
 * work stopped with no reply: the same without the joy).
 */
struct BubbleFx: Equatable {
  struct Dot: Equatable { var x, y, s, op: Double }
  enum Kind { case pop, split, form, merge }

  /** the glass body's scale about its middle */
  var sx = 1.0, sy = 1.0
  /** the body's opacity (the face rides with it), and the eyes' own on top */
  var body = 1.0, eye = 1.0
  /** the three dots while they are shown: centre and diameter as fractions of the bubble's box */
  var dots: [Dot]?
  var happy = false

  static let dotD = 0.26, dotGap = 0.36, wave = 1.05
  static let popS = 0.18, splitS = 0.26, formS = 0.65, mergeS = 0.25
  /** squash and stretch keyframes of the re-forming: (progress, sx, sy) */
  static let kf: [(Double, Double, Double)] = [(0, 0.45, 0.45), (0.3, 1.14, 0.84), (0.55, 0.93, 1.08), (0.8, 1.03, 0.97), (1, 1, 1)]

  private static func cl(_ v: Double) -> Double { max(0, min(1, v)) }
  private static func out(_ p: Double) -> Double { 1 - (1 - p) * (1 - p) }

  /** the three dots at spread `e` (0...1), `q` seconds into their bob; nil: still, side by side */
  static func splitDots(_ e: Double, _ q: Double?) -> [Dot] {
    let u = q.map { max(0, $0 - 0.2) / wave } ?? 0
    let amp = q.map { cl(($0 - 0.2) / 0.3) } ?? 0
    return (0..<3).map { i in
      let w = pow(max(0, cos(BubbleMath.tau * (u - Double(i) / 3))), 3) * amp
      return Dot(x: 0.5 + Double(i - 1) * dotGap * e, y: 0.5 - 0.08 * w, s: dotD * (0.5 + 0.5 * e) * (1 + 0.38 * w), op: q == nil ? e : e * (0.5 + 0.5 * w))
    }
  }

  /** the body shrunk to 0.4 and faded by `e`, the dots taking over */
  static func split(_ e: Double, _ q: Double?) -> BubbleFx {
    BubbleFx(sx: 1 - 0.6 * e, sy: 1 - 0.6 * e, body: 1 - e, eye: cl(1 - 2 * e), dots: e > 0.001 ? splitDots(e, q) : nil, happy: false)
  }

  private static func closing(_ p: Double) -> [Dot] {
    (0..<3).map { i in Dot(x: 0.5 + Double(i - 1) * dotGap * (1 - p), y: 0.5, s: dotD * (1 - 0.4 * p), op: 1 - p) }
  }

  static func squash(_ t: Double) -> (Double, Double) {
    var k = 0
    while k < kf.count - 2 && t > kf[k + 1].0 { k += 1 }
    let a = kf[k], z = kf[k + 1]
    let g = cl((t - a.0) / (z.0 - a.0)), sm = g * g * (3 - 2 * g)
    return (a.1 + (z.1 - a.1) * sm, a.2 + (z.2 - a.2) * sm)
  }

  static func at(_ kind: Kind, _ q: Double) -> BubbleFx {
    switch kind {
    case .pop:
      let e = out(cl(q / popS))
      return BubbleFx(sx: 0.5 + 0.5 * e, sy: 0.5 + 0.5 * e, body: e, eye: e)
    case .split:
      return split(out(cl(q / splitS)), q)
    case .form:
      let (sx, sy) = squash(cl(q / formS))
      return BubbleFx(sx: sx, sy: sy, body: cl(q / 0.14), eye: cl((q - 0.08) / 0.14), dots: closing(cl(q / 0.18)), happy: true)
    case .merge:
      let e = out(cl(q / mergeS))
      return BubbleFx(sx: 0.45 + 0.55 * e, sy: 0.45 + 0.55 * e, body: cl(q / 0.14), eye: cl((q - 0.06) / 0.14), dots: closing(cl(q / 0.18)), happy: false)
    }
  }
}

// MARK: around a message

/**
 * You send: it faces you and pops in if it is the avatar under your message (0.9 s, or as soon as it
 * is clearly working), splits into three small glass bubbles that bob in a wave for as long as it
 * really works, and when the reply lands re-forms with happy arc eyes and a squash and stretch
 * (0.65 s), holds them (0.95 s), shows plain eyes with a blink and rests (0.45 s). Work that stops with
 * no reply just closes the dots up again. An agent messaging you: it faces you, hops with happy eyes,
 * holds them, rests. The same steps as the web's bubbleSequence.ts.
 */
struct BubbleSeq: Equatable {
  enum Phase: String { case turn, dots, merge, form, hop, happy, neutral, back }
  enum Kind { case work, incoming }

  var kind: Kind
  var phase: Phase
  var at: Double
  var startedAt: Double
  var sawWork = false
  var workSeen: Double
  var landed = false

  struct Signals { var working = false; var streaming = false }

  static let startGrace = 15.0
  static let stopGrace = 1.2
  /** once it is clearly working, how soon the avatar may split into the dots (s) */
  static let turnMin = 0.5
  static let workingPhases: Set<Phase> = [.turn, .dots]
  private static let holds: Set<Phase> = [.dots]

  static func duration(_ kind: Kind, _ p: Phase) -> Double {
    switch kind {
    case .work:
      switch p {
      case .turn: 0.9
      case .dots: 0.6
      case .merge: 0.25
      case .form: 0.65
      case .happy: 0.95
      case .neutral: 0.35
      case .back: 0.45
      case .hop: 0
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

  static func work(_ now: Double) -> BubbleSeq { BubbleSeq(kind: .work, phase: .turn, at: now, startedAt: now, workSeen: now) }
  static func incoming(_ now: Double) -> BubbleSeq { BubbleSeq(kind: .incoming, phase: .turn, at: now, startedAt: now, workSeen: now, landed: true) }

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

  private func stopped(_ now: Double, _ sig: Signals) -> Bool {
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
    case .turn: return .some(.dots)
    case .dots: return landed ? .some(.form) : stopped(now, sig) ? .some(.merge) : nil
    case .merge: return .some(.back)
    case .form: return .some(.happy)
    case .happy: return .some(.neutral)
    case .neutral: return .some(.back)
    case .back: return .some(nil)
    case .hop: return .some(.happy)
    }
  }

  /** moved on to `now`; nil when it's over and the bubble is back at rest */
  func step(_ now: Double, _ sig: Signals) -> BubbleSeq? {
    var cur = self
    if sig.working { cur.sawWork = true; cur.workSeen = now }
    for _ in 0..<16 {
      // clearly working: no need to wait out the whole turn
      let d = cur.kind == .work && cur.phase == .turn && cur.sawWork ? Self.turnMin : Self.duration(cur.kind, cur.phase)
      let end = cur.at + d
      if now < end { return cur }
      guard let next = cur.after(now, sig) else { return cur }
      guard let phase = next else { return nil }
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
    var pose: BubblePose
    /** the working effect and how far (s) into it */
    var fx: (kind: BubbleFx.Kind, q: Double)?
    var happy = false
    var bounce: Double?
    var bob = 0.0
    var blink = 0.0
  }

  static func look(_ p: Phase, kind: Kind = .work, u: Double, e: Double) -> Look {
    let ss = BubbleMath.ss
    switch p {
    case .turn:
      // it faces you in the first tenth of a second; the pop is the avatar's own
      return kind == .work ? Look(pose: .rest.mix(.front, ss(min(1, e / 0.1))), fx: (.pop, e)) : Look(pose: .rest.mix(.front, ss(u)))
    case .dots: return Look(pose: .front, fx: (.split, e))
    case .merge: return Look(pose: .front, fx: (.merge, e))
    case .form: return Look(pose: .front, fx: (.form, e), happy: true)
    case .hop: return Look(pose: BubblePose(yaw: 0, pitch: 6, roll: 0), happy: true, bounce: min(1, u))
    case .happy:
      if kind == .work { return Look(pose: .front, happy: true) }
      let w = sin(BubbleMath.tau * e / 1.6)
      return Look(pose: BubblePose(yaw: 6 * w, pitch: 5, roll: 9 * w), happy: true, bob: max(0, sin(BubbleMath.tau * e / 0.8)) * (1 - min(1, u)))
    case .neutral: return Look(pose: .front)
    case .back: return Look(pose: .front.mix(.rest, ss(u)))
    }
  }

  /**
   * How it looks at `now`, with the eye swaps: going happy or back to plain eyes blinks, and the eyes
   * change shape 0.11 s into the blink (web: the swap at +0.11 s); an incoming agent's plain eyes blink once more at 0.9 s.
   */
  func lookAt(_ now: Double) -> Look {
    let d = Self.duration(kind, phase)
    let e = max(0, now - at)
    var l = Self.look(phase, kind: kind, u: d > 0 ? min(1, e / d) : 1, e: e)
    let firstHappy: Phase = kind == .work ? .form : .hop
    if phase == firstHappy {
      l.blink = BubbleMath.blinkS(e)
      if e < 0.11 { l.happy = false }
    } else if phase == .neutral {
      l.blink = kind == .work ? BubbleMath.blinkS(e) : max(BubbleMath.blinkS(e), BubbleMath.blinkS(e - 0.9))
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

  /** "agentId|channelId" → the step it's on ("work.dots"); what views watch, so they redraw only when a step changes */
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
    let runs = store.liveRuns.values.filter { $0.agentId == agentId && $0.channelId == channelId }
    let busy = store.agent(agentId)?.status == .busy && store.activityChannel[agentId] == channelId
    return .init(working: busy || !runs.isEmpty, streaming: runs.contains { !$0.text.isEmpty })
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

  /**
   * The three dots at their places (BubbleFx.Dot: fractions of the bubble's box), drawn in a context
   * whose origin is the bubble's top-left.
   */
  static func drawDots(_ ctx: GraphicsContext, size s: CGFloat, color: String, dots: [BubbleFx.Dot]?) {
    guard let dots else { return }
    for d in dots where d.op > 0.001 {
      var c = ctx
      c.opacity = d.op
      let w = s * CGFloat(d.s)
      draw(c, in: CGRect(x: CGFloat(d.x) * s - w / 2, y: CGFloat(d.y) * s - w / 2, width: w, height: w), color: color)
    }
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

// MARK: the active avatar under your message

/**
 * While an agent works on what you sent: its one active avatar under your last message, on the left
 * where the reply will land. It pops in facing you, splits into three small glass bubbles that bob in a
 * wave, and is gone when the reply takes its place; nothing stays beside messages. Tap for its steps
 * and Stop (the activity pill's actions). Reduce Motion: three still dots. Replaces the pill for
 * agents working right here.
 */
struct WorkingRows: View {
  @Environment(Store.self) private var store
  var channel: Channel
  @State private var open: Agent?
  @ReduceMotion private var reduceMotion

  var body: some View {
    // once its words show, the reply itself has taken its place
    let list = store.workingHere(channel).filter { a in
      !store.liveRuns.values.contains { $0.agentId == a.id && $0.channelId == channel.id && $0.threadId == nil && !$0.text.isEmpty }
    }
    ForEach(list) { a in
      Button { open = a } label: {
        Group {
          if reduceMotion { StillDots(color: BubbleColors.color(a.settings?.appearance, seed: a.handle), size: 24) }
          else { AgentAvatar(agent: a, size: 24, showStatus: false, chat: channel.id, pop: true) }
        }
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

/** three small glass bubbles standing still: the working mark with Reduce Motion on */
struct StillDots: View {
  var color: String
  var size: CGFloat = 24
  var body: some View {
    Canvas { ctx, sz in GlassDot.drawDots(ctx, size: sz.width, color: color, dots: BubbleFx.splitDots(1, nil)) }
      .frame(width: size, height: size)
      .accessibilityHidden(true)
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
