import Foundation

/*
 * A bubble's faces (2026-12-20): the plain face and eight expressions, with the numbers of the reference app's face
 * table, written fresh. The same numbers as the web's bubbleExpr.ts. Pure: no drawing, no clock.
 *
 * An eye is a stroked line (a straight capsule, a circular arc, a bent line) or an oval. Units are one plain eye
 * width (0.26) with y up and x outward for the right eye (the left eye is its mirror). BubbleEyes lays the outline on
 * the body, scaling the units to the shape's own eye; this file only says what an eye looks like and how one face
 * turns into another:
 *   - a face change takes 0.28 s on the ease (0.4, 0.06, 0.18, 1);
 *   - a change "through a blink" closes the lids over the first 42%, swaps, and opens them again, 0.35 s in all;
 *   - a blink is 0.26 s; the eyes that can blink shorten to 0.42 of their width (a dash), and the ones that
 *     cannot (happy, sad, sleepy, squinted, confused) stay as they are.
 */
enum BubbleExpr {
  enum Face: String, CaseIterable {
    case neutral, happy, surprised, sad, sleepy, squinted, calm, inspecting, confused
  }

  /** a point in an eye's own units (y up) */
  struct V: Equatable {
    var x: Double
    var y: Double
    init(_ x: Double, _ y: Double) { self.x = x; self.y = y }
  }

  /** the plain eye's width and height, and the half stroke of the arcs and bends (a full 0.26 stroke) */
  static let eyeW = 0.26
  static let eyeH = 0.57
  static let halfStroke = 0.1305

  enum EyeDef: Equatable {
    /** a straight capsule: width, height, tilt (degrees from upright), and where its middle sits */
    case capsule(w: Double, h: Double, tilt: Double, off: V)
    /** a circular arc through three points, stroked `stroke` wide */
    case arc(p: [V], stroke: Double, off: V)
    /** a bent line: a curve from the first point to the last, pulled toward the middle one */
    case curve(p: [V], stroke: Double, off: V)
    /** an oval, half its width and half its height */
    case oval(rx: Double, ry: Double, off: V)
  }

  private static func cap(_ w: Double, _ h: Double, _ tilt: Double, _ x: Double, _ y: Double) -> EyeDef { .capsule(w: w, h: h, tilt: tilt, off: V(x, y)) }

  /** the face table: both eyes of each face */
  static let faceTable: [Face: [EyeDef]] = {
    func pair(_ e: EyeDef) -> [EyeDef] { [e, e] }
    return [
      .neutral: pair(cap(eyeW, eyeH, 0, 0, 0)),
      .happy: pair(.arc(p: [V(0.16, -0.04), V(0, 0.12), V(-0.16, -0.04)], stroke: halfStroke * 2, off: V(0.03, 0.03))),
      .surprised: pair(cap(0.42, 0.86, 0, 0, 0.03)),
      .inspecting: [cap(0.54, 0.54, 0, 0.04, 0), cap(0.36, 0.36, 0, 0.04, 0)],
      .sad: pair(cap(eyeW, 0.5, -28, -0.05, 0)),
      .sleepy: pair(.curve(p: [V(-0.11, 0.025), V(0, -0.05), V(0.11, 0.025)], stroke: eyeW, off: V(0.01, 0))),
      .squinted: pair(cap(eyeW, 0.5, 90, 0.01, 0)),
      .calm: pair(.oval(rx: 0.296, ry: 0.247, off: V(0.05, 0))),
      .confused: pair(.curve(p: [V(0.01, 0.16), V(-0.17, 0), V(0.01, -0.16)], stroke: halfStroke * 2, off: V(-0.1, 0))),
    ]
  }()

  /** the faces whose eyes shorten in a blink (the rest keep their shape) */
  static let blinks: [Face: Bool] = [.neutral: true, .surprised: true, .inspecting: true, .calm: true, .happy: false, .sad: false, .sleepy: false, .squinted: false, .confused: false]

  /** how long a face change takes (s), a change through a blink (s) and a blink (s) */
  static let faceS = 0.28
  static let throughBlinkS = 0.35
  static let blinkS = 0.26
  static let faceEase: [Double] = [0.4, 0.06, 0.18, 1]
  /** a blink shortens an eye to this much of its width */
  static let dash = 0.42

  /** CSS-style cubic bezier ease: progress in, progress out (Newton's steps, no tables) */
  static func cubic(_ p: Double, _ e: [Double]) -> Double {
    let x1 = e[0], y1 = e[1], x2 = e[2], y2 = e[3]
    let c = min(1, max(0, p))
    func at(_ u: Double, _ a: Double, _ b: Double) -> Double {
      let m = 1 - u
      return 3 * m * m * u * a + 3 * m * u * u * b + u * u * u
    }
    var u = c
    for _ in 0..<8 {
      let m = 1 - u
      let x = at(u, x1, x2) - c
      let dx = 3 * m * m * x1 + 6 * m * u * (x2 - x1) + 3 * u * u * (1 - x2)
      if abs(x) < 1e-6 || abs(dx) < 1e-6 { break }
      u = min(1, max(0, u - x / dx))
    }
    return at(u, y1, y2)
  }

  // MARK: an eye as a spine (points along it) with a half stroke, or an oval

  private static let n = 11
  private static let d2r = Double.pi / 180

  struct Spec {
    var off: V
    /** half the stroke */
    var wid: Double
    /** points along the line */
    var spine: [V]
    var oval: V?
    var blinks: Bool
    /** a straight line (a capsule) */
    var straight: Bool
  }

  private static func along(_ count: Int, _ f: (Double) -> V) -> [V] { (0..<count).map { f(Double($0) / Double(count - 1)) } }
  private static func line(_ a: V, _ b: V) -> [V] { along(n) { t in V(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t) } }
  private static func quad(_ a: V, _ c: V, _ b: V) -> [V] {
    along(n) { t in
      let s = 1 - t
      return V(s * s * a.x + 2 * s * t * c.x + t * t * b.x, s * s * a.y + 2 * s * t * c.y + t * t * b.y)
    }
  }
  /** the circular arc that starts at p0, passes p1 and ends at p2 */
  private static func arc(_ p0: V, _ p1: V, _ p2: V) -> [V] {
    let x1 = p0.x, y1 = p0.y, x2 = p1.x, y2 = p1.y, x3 = p2.x, y3 = p2.y
    let d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2))
    if abs(d) < 1e-9 { return line(p0, p2) }
    let a = x1 * x1 + y1 * y1, b = x2 * x2 + y2 * y2, c = x3 * x3 + y3 * y3
    let cx = (a * (y2 - y3) + b * (y3 - y1) + c * (y1 - y2)) / d
    let cy = (a * (x3 - x2) + b * (x1 - x3) + c * (x2 - x1)) / d
    let r = hypot(x1 - cx, y1 - cy)
    let a0 = atan2(y1 - cy, x1 - cx), a1 = atan2(y2 - cy, x2 - cx), a2 = atan2(y3 - cy, x3 - cx)
    let T = Double.pi * 2
    var sweep = (a2 - a0 + T).truncatingRemainder(dividingBy: T)
    if (a1 - a0 + T).truncatingRemainder(dividingBy: T) > sweep { sweep -= T }
    return along(n) { t in V(cx + r * cos(a0 + sweep * t), cy + r * sin(a0 + sweep * t)) }
  }

  private static func specOf(_ e: EyeDef, _ face: Face) -> Spec {
    let b = blinks[face] ?? false
    switch e {
    case let .capsule(w, h, tilt, off):
      let a = max(0, (h - w) / 2)
      let s = sin(tilt * d2r) * a, c = cos(tilt * d2r) * a
      return Spec(off: off, wid: w / 2, spine: line(V(-s, -c), V(s, c)), oval: nil, blinks: b, straight: true)
    case let .arc(p, stroke, off):
      return Spec(off: off, wid: stroke / 2, spine: arc(p[0], p[1], p[2]), oval: nil, blinks: b, straight: false)
    case let .curve(p, stroke, off):
      return Spec(off: off, wid: stroke / 2, spine: quad(p[0], p[1], p[2]), oval: nil, blinks: b, straight: false)
    case let .oval(rx, ry, off):
      return Spec(off: off, wid: ry, spine: line(V(-rx, 0), V(rx, 0)), oval: V(rx, ry), blinks: b, straight: false)
    }
  }
  private static let specs: [Face: [Spec]] = {
    var out: [Face: [Spec]] = [:]
    for f in Face.allCases { out[f] = faceTable[f]!.map { specOf($0, f) } }
    return out
  }()

  private static func ellipse(_ rx: Double, _ ry: Double, _ count: Int = 40) -> [V] {
    (0..<count).map { i in V(rx * cos(Double(i) / Double(count) * Double.pi * 2), ry * sin(Double(i) / Double(count) * Double.pi * 2)) }
  }

  /** the outline of a line stroked `w` (half stroke) wide: the offset sides and round caps */
  private static func stroke(_ spine: [V], _ w: Double) -> [V] {
    let last = spine.count - 1
    if hypot(spine[last].x - spine[0].x, spine[last].y - spine[0].y) < 1e-4 {
      return ellipse(w, w, 28).map { V($0.x + spine[0].x, $0.y + spine[0].y) }
    }
    var L: [V] = [], R: [V] = []
    for i in 0...last {
      let a = spine[max(0, i - 1)], b = spine[min(last, i + 1)]
      let dx = b.x - a.x, dy = b.y - a.y
      let h = hypot(dx, dy)
      let d = h == 0 ? 1 : h
      L.append(V(spine[i].x - (dy / d) * w, spine[i].y + (dx / d) * w))
      R.append(V(spine[i].x + (dy / d) * w, spine[i].y - (dx / d) * w))
    }
    func capPts(_ c: V, _ from: V) -> [V] {
      let a0 = atan2(from.y - c.y, from.x - c.x)
      return (0..<9).map { i in V(c.x + w * cos(a0 - Double.pi * Double(i + 1) / 10), c.y + w * sin(a0 - Double.pi * Double(i + 1) / 10)) }
    }
    return L + capPts(spine[last], L[last]) + R.reversed() + capPts(spine[0], R[0])
  }

  /** how far the outline reaches from the middle along angle t (the farthest hit) */
  private static func radial(_ poly: [V], _ t: Double) -> Double {
    let dx = cos(t), dy = sin(t)
    var best = 0.0
    for i in 0..<poly.count {
      let p1 = poly[i], p2 = poly[(i + 1) % poly.count]
      let ex = p2.x - p1.x, ey = p2.y - p1.y
      let den = dx * ey - dy * ex
      if abs(den) < 1e-12 { continue }
      let r = (p1.x * ey - p1.y * ex) / den
      let s = (p1.x * dy - p1.y * dx) / den
      if s >= 0 && s <= 1 && r > best { best = r }
    }
    return best
  }

  /** a capsule `w` wide, `h` tall, its axis turned `ang` radians from upright (lying down when wider than tall) */
  private static func capsuleAt(_ w: Double, _ h: Double, _ ang: Double) -> [V] {
    let major = max(w, h), minor = min(w, h)
    let half = (major - minor) / 2, r = minor / 2
    var pts: [V] = []
    for i in 0...14 { pts.append(V(r * cos(Double.pi * Double(i) / 14), half + r * sin(Double.pi * Double(i) / 14))) }
    for i in 0...14 { pts.append(V(r * cos(Double.pi + Double.pi * Double(i) / 14), -half + r * sin(Double.pi + Double.pi * Double(i) / 14))) }
    let cs = cos(ang), sn = sin(ang)
    let base = h < w ? pts.map { V($0.y, $0.x) } : pts
    return base.map { V($0.x * cs + $0.y * sn, -$0.x * sn + $0.y * cs) }
  }
  private static func capParams(_ s: Spec) -> (ang: Double, a: Double, w: Double) {
    let k = s.spine.count - 1
    let dx = s.spine[k].x - s.spine[0].x, dy = s.spine[k].y - s.spine[0].y
    return (atan2(dx, dy), hypot(dx, dy) / 2, s.wid)
  }
  /** the way round that turns an axis least: a capsule turned half a circle is the same capsule */
  private static func shortest(_ a: Double, _ b: Double) -> Double {
    var d = b - a
    while d > Double.pi / 2 { d -= Double.pi }
    while d < -Double.pi / 2 { d += Double.pi }
    return d
  }

  private static func mirror(_ s: Spec, _ side: Double) -> Spec {
    guard side < 0 else { return s }
    var m = s
    m.spine = s.spine.map { V(-$0.x, $0.y) }
    m.off = V(-s.off.x, s.off.y)
    return m
  }

  /** one eye drawn from a single spec, its lids lowered by `blink` (0 open ... 1 shut) */
  private static func drawOne(_ s: Spec, _ blink: Double) -> [V] {
    let b = s.blinks ? blink : 0
    if let o = s.oval { return ellipse(o.x, o.y * (1 - (1 - dash) * b)) }
    if b > 0 && s.straight {
      let p = capParams(s)
      let w = p.w * 2
      let h = p.a * 2 + w
      return capsuleAt(w, h + (w * dash - h) * b, p.ang)
    }
    return stroke(s.spine, s.wid)
  }

  /** which face is shown now, or turning into which: `u` is how far (0...1, already eased) */
  struct Mix: Equatable {
    var from: Face
    var to: Face
    var u: Double
    static func still(_ f: Face) -> Mix { Mix(from: f, to: f, u: 1) }
    /** the plain face */
    var plain: Bool { from == .neutral && to == .neutral }
  }

  /**
   * One eye's outline in its own units (y up, the left eye mirrored): the face, or one turning into another, with the lids
   * lowered by `blink`. The eye's own offset is included.
   */
  static func eyeLocal(_ i: Int, _ mix: Mix, blink: Double = 0) -> [V] {
    let side: Double = i == 0 ? -1 : 1
    let A = mirror(specs[mix.from]![i], side)
    let B = mirror(specs[mix.to]![i], side)
    let u = mix.u
    let lids = min(1, ((A.blinks ? 1 - u : 0) + (B.blinks ? u : 0)) * blink)
    let off = V(A.off.x + (B.off.x - A.off.x) * u, A.off.y + (B.off.y - A.off.y) * u)
    var poly: [V]
    if u <= 1e-4 || mix.from == mix.to { poly = drawOne(A, lids) }
    else if u >= 0.9999 { poly = drawOne(B, lids) }
    else if A.straight && B.straight {
      // two capsules: width, length and turn change together
      let p = capParams(A), q = capParams(B)
      let ang = p.ang + shortest(p.ang, q.ang) * u
      let a = p.a + (q.a - p.a) * u
      let w = (p.w + (q.w - p.w) * u) * 2
      let h = a * 2 + w
      poly = capsuleAt(w, h + (w * dash - h) * lids, ang)
    } else if A.oval != nil || B.oval != nil {
      // an oval with something else: the outlines blend along every angle
      func shape(_ S: Spec) -> [V] {
        let base = S.oval.map { ellipse($0.x, $0.y) } ?? drawOne(S, 0)
        return base.map { V($0.x + S.off.x - off.x, $0.y + S.off.y - off.y) }
      }
      let ea = shape(A), eb = shape(B)
      poly = (0..<48).map { k in
        let t = Double(k) / 48 * Double.pi * 2
        let r = radial(ea, t) * (1 - u) + radial(eb, t) * u
        return V(r * cos(t), r * sin(t) * (1 - (1 - dash) * lids))
      }
    } else {
      // lines: the points along them blend, and so does the stroke
      let sp = A.spine.enumerated().map { k, p in V(p.x + (B.spine[k].x - p.x) * u, p.y + (B.spine[k].y - p.y) * u) }
      poly = stroke(sp, A.wid + (B.wid - A.wid) * u)
    }
    return poly.map { V($0.x + off.x, $0.y + off.y) }
  }

  // MARK: which face, over time

  /** What a face changer shows now: the face (or one turning into another), and the lids if it is changing through a blink. */
  struct FaceNow: Equatable {
    var mix: Mix
    /** how shut the lids are because of a change through a blink (0...1) */
    var lids: Double
  }

  /**
   * A face that changes by itself: `set` a new face (turns into it over 0.28 s, or through a blink over 0.35 s), `step` time on.
   * A change asked for while a blink is going waits for the blink's end (so the eye is never half of two things).
   */
  struct FaceMotion {
    var from: Face
    var to: Face
    /** progress through the change (0...1), and its length (s) */
    var p = 1.0
    var dur = BubbleExpr.faceS
    var through = false
    var waiting: (face: Face, through: Bool)?

    init(_ face: Face = .neutral) { from = face; to = face }

    /** the face it is on, or turning into */
    var face: Face { waiting?.face ?? to }

    mutating func set(_ face: Face, through: Bool = false, blinking: Bool = false) {
      if face == self.face { return }
      if blinking { waiting = (face, through); return }
      waiting = nil
      // a change in the middle of another starts from what is on screen
      from = p < 1 && p <= 0.5 ? from : to
      to = face
      p = 0
      self.through = through && (BubbleExpr.blinks[face] ?? false) && (BubbleExpr.blinks[from] ?? false)
      dur = self.through ? BubbleExpr.throughBlinkS : BubbleExpr.faceS
    }
    /** a blink is over: do the change that waited for it */
    mutating func release() {
      if let w = waiting {
        waiting = nil
        set(w.face, through: w.through)
      }
    }
    mutating func step(_ dt: Double) {
      if p < 1 { p = min(1, p + dt / dur) }
    }
    var moving: Bool { p < 1 || waiting != nil }

    func now() -> FaceNow {
      if p >= 1 { return FaceNow(mix: .still(to), lids: 0) }
      if through {
        // the lids close over the first 42%, the face swaps, they open over the rest
        let close = 0.42
        let k = p < close ? p / close : 1 - (p - close) / (1 - close)
        return FaceNow(mix: .still(p < close ? from : to), lids: k * k * (3 - 2 * k))
      }
      return FaceNow(mix: Mix(from: from, to: to, u: BubbleExpr.cubic(p, BubbleExpr.faceEase)), lids: 0)
    }
  }
}
