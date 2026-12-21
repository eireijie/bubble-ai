import SwiftUI

/**
 * The bubble's eyes, built the way the reference app's are (2026-12-20; the same numbers as the web's bubbleEyes.ts):
 * two tall capsules laid on the body's own surface, turned with the body and projected. Each shape has its own seat
 * (a ball, a flat front face, a surface of revolution that follows the outline, a horizontal tube) and its own eye
 * width, height, gap and height on the body, the reference app's table scaled by how wide our body is against theirs.
 * Coordinates: the bubble's box in fractions, origin at the middle, y up while building; outlines come back x right,
 * y down, 0...1.
 */
enum BubbleEyes {
  enum Mode { case open, happy, wink }

  enum Seat {
    case sphere(R: Double)
    case front(z: Double)
    case revolve(radius: (Double) -> Double, top: Double, bottom: Double)
    case wrapX(a: Double, x0: Double, x1: Double)
  }

  struct Spec {
    /** one eye's width and height, the gap between the two eyes' middles, and the height of their middle (y up), fractions of the bubble */
    var w, h, gap, y: Double
    var seat: Seat
    /** a ball turns less toward a pointer than the other shapes */
    var ball: Bool
  }

  /** the reference app's table (width, height, gap, shiftY) over how wide its body is */
  private struct Theirs { var w, h, gap, shift, body: Double }
  private static let sphere = Theirs(w: 0.2392, h: 0.5244, gap: 0.52, shift: 0.12, body: 0.945)
  private static let squircle = Theirs(w: 0.2392, h: 0.5244, gap: 0.5632, shift: 0.12, body: 0.936)
  private static let egg = Theirs(w: 0.2392, h: 0.5244, gap: 0.433664, shift: 0.113, body: 0.858)
  private static let teardrop = Theirs(w: 0.207792, h: 0.455544, gap: 0.452608, shift: 0.18, body: 0.77)
  private static let tablet = Theirs(w: 0.2132, h: 0.4674, gap: 0.587776, shift: 0.02, body: 0.998)

  private static func scaled(_ t: Theirs, half: Double, onEquator: Bool = false) -> (w: Double, h: Double, gap: Double, y: Double, k: Double) {
    let k = half / t.body
    return (t.w * k, t.h * k, t.gap * k, onEquator ? 0 : -sin(t.shift) * k, k)
  }

  /** how far in from the body's outline the eyes ride (a share of its width at that height) */
  static let seatInset = 0.85
  /** in a full turn the seat rides a hair past the outline (the clip at the outline cuts it flush), so an eye really reaches the edge on every shape */
  static let seatOut = 1.04

  private static func eggRadius(_ y: Double) -> Double {
    let c = y + 0.08
    let v = c >= 0 ? 0.58 : 0.42
    return 0.44 * sqrt(max(0, 1 - pow(c / v, 2)))
  }
  private static func dropRadius(_ y: Double) -> Double {
    y > 0.21 ? max(0, 0.5 - y) : sqrt(max(0, 0.41 * 0.41 - pow(y + 0.08, 2)))
  }

  static func spec(_ form: BubbleForm) -> Spec {
    switch form {
    case .round:
      let e = scaled(sphere, half: 0.5, onEquator: true)
      return Spec(w: e.w, h: e.h, gap: e.gap, y: e.y, seat: .sphere(R: 0.5), ball: true)
    case .blob:
      let e = scaled(sphere, half: 0.5, onEquator: true)
      return Spec(w: e.w, h: e.h, gap: e.gap, y: e.y, seat: .sphere(R: 0.48), ball: true)
    case .squircle:
      let e = scaled(squircle, half: 0.5)
      return Spec(w: e.w, h: e.h, gap: e.gap, y: e.y, seat: .front(z: 0.28 * e.k), ball: false)
    case .egg:
      let e = scaled(egg, half: 0.44)
      return Spec(w: e.w, h: e.h, gap: e.gap, y: e.y, seat: .revolve(radius: eggRadius, top: 0.5, bottom: -0.5), ball: false)
    case .drop:
      let e = scaled(teardrop, half: 0.41)
      return Spec(w: e.w, h: e.h, gap: e.gap, y: e.y, seat: .revolve(radius: dropRadius, top: 0.5, bottom: -0.49), ball: false)
    case .capsule:
      let e = scaled(tablet, half: 0.5)
      return Spec(w: e.w, h: e.h, gap: e.gap, y: e.y, seat: .wrapX(a: 0.39, x0: -0.48, x1: 0.48), ball: false)
    }
  }

  private typealias V3 = (Double, Double, Double)
  private static let d2r = Double.pi / 180

  private static func clampD(_ v: Double, _ a: Double, _ b: Double) -> Double { max(a, min(b, v)) }

  /** a point of an eye outline (x across, y up) laid on the shape's surface */
  private static func seatPoint(_ s: Spec, _ x: Double, _ y: Double, inset seatInset: Double = BubbleEyes.seatInset) -> V3 {
    switch s.seat {
    // a flat face has no surface to ride out on: in a full turn it stands out to the body's edge instead (hypot(x, z) then passes the outline and the clip cuts it)
    case let .front(z): return (x, y, z + (0.5 - z) * ((seatInset - BubbleEyes.seatInset) / (BubbleEyes.seatOut - BubbleEyes.seatInset)))
    case let .sphere(R):
      let yy = clampD(y, -R * 0.98, R * 0.98)
      let l = sqrt(R * R - yy * yy) * seatInset
      let u = clampD(x / max(0.06, l), -2.6, 2.6)
      return (l * sin(u), yy, l * cos(u))
    case let .revolve(radius, top, bottom):
      let yy = clampD(y, bottom + 0.01, top - 0.01)
      let l = max(0.01, radius(yy) * seatInset)
      let u = clampD(x / max(0.06, l), -2.6, 2.6)
      return (l * sin(u), yy, l * cos(u))
    case let .wrapX(a, x0, x1):
      let xx = clampD(x, x0, x1)
      let o = 0.5 - a
      let t = abs(xx) - o
      let r = (t <= 0 ? a : sqrt(max(0, a * a - t * t))) * seatInset
      let d = clampD(y / (a * seatInset), -2.6, 2.6)
      return (xx, r * sin(d), r * cos(d))
    }
  }

  /** the body turned: pitch first, then yaw, then roll (yaw right, pitch up, roll clockwise, degrees) */
  private static func turn(_ p: V3, _ pose: BubblePose) -> V3 {
    let rx = -pose.pitch * d2r, ry = pose.yaw * d2r, rz = -pose.roll * d2r
    let y1 = p.1 * cos(rx) - p.2 * sin(rx)
    let z1 = p.1 * sin(rx) + p.2 * cos(rx)
    let x2 = p.0 * cos(ry) + z1 * sin(ry)
    let z2 = -p.0 * sin(ry) + z1 * cos(ry)
    return (x2 * cos(rz) - y1 * sin(rz), x2 * sin(rz) + y1 * cos(rz), z2)
  }

  /** the reference app's lids: shut, an eye is as wide as before and 0.42 of that tall */
  static let dash = BubbleExpr.dash

  /** how far apart two eyes are kept on the egg and the drop, whose eyes sit closest (a fraction of the bubble) */
  static let eyeApart = 0.012

  private static func gapBetween(_ A: [CGPoint], _ B: [CGPoint]) -> Double {
    func seg(_ P: [CGPoint], _ q: CGPoint) -> Double {
      var best = Double.infinity
      for i in 0..<P.count {
        let a = P[i], b = P[(i + 1) % P.count]
        let dx = Double(b.x - a.x), dy = Double(b.y - a.y)
        let l = dx * dx + dy * dy
        let k = max(0, min(1, (Double(q.x - a.x) * dx + Double(q.y - a.y) * dy) / (l == 0 ? 1 : l)))
        best = min(best, hypot(Double(q.x - a.x) - k * dx, Double(q.y - a.y) - k * dy))
      }
      return best
    }
    var m = Double.infinity
    for p in A { m = min(m, seg(B, p)) }
    for p in B { m = min(m, seg(A, p)) }
    return m
  }
  private static func inside(_ P: [CGPoint], _ x: CGFloat, _ y: CGFloat) -> Bool {
    var c = false
    var j = P.count - 1
    for i in 0..<P.count {
      if (P[i].y > y) != (P[j].y > y), x < (P[j].x - P[i].x) * (y - P[i].y) / (P[j].y - P[i].y) + P[i].x { c.toggle() }
      j = i
    }
    return c
  }

  /**
   * On the egg and the drop, the two eyes shrink together (each about its own middle, down to 0.5) when a face would put them
   * against each other. Any other shape, and any pose where they stay clear, is left alone.
   */
  private static func apart(_ form: BubbleForm, _ out: [[CGPoint]?]) -> [[CGPoint]?] {
    guard form == .egg || form == .drop, let L = out[0], let R = out[1] else { return out }
    func spread(_ P: [CGPoint]) -> (x0: CGFloat, x1: CGFloat, y0: CGFloat, y1: CGFloat) {
      (P.map(\.x).min()!, P.map(\.x).max()!, P.map(\.y).min()!, P.map(\.y).max()!)
    }
    let a = spread(L), b = spread(R), g = CGFloat(eyeApart)
    if a.x1 + g < b.x0 || b.x1 + g < a.x0 || a.y1 + g < b.y0 || b.y1 + g < a.y0 { return out }
    func near(_ A: [CGPoint], _ B: [CGPoint]) -> Bool { A.contains { inside(B, $0.x, $0.y) } || gapBetween(A, B) < eyeApart }
    if !near(L, R) { return out }
    func mid(_ P: [CGPoint]) -> CGPoint { CGPoint(x: P.reduce(0) { $0 + $1.x } / CGFloat(P.count), y: P.reduce(0) { $0 + $1.y } / CGFloat(P.count)) }
    let ml = mid(L), mr = mid(R)
    func shrunk(_ P: [CGPoint], _ m: CGPoint, _ f: CGFloat) -> [CGPoint] { P.map { CGPoint(x: m.x + ($0.x - m.x) * f, y: m.y + ($0.y - m.y) * f) } }
    var f: CGFloat = 1
    var A = L, B = R
    while f > 0.5 && near(A, B) {
      f -= 0.02
      A = shrunk(L, ml, f)
      B = shrunk(R, mr, f)
    }
    return [A, B]
  }

  /**
   * The two eyes' outlines for a pose: points in the bubble's box (x right, y down, 0...1), nil for an eye that has
   * turned behind the body (`all`: every point wherever it is). `blink` (0...1) lowers the lids. Left eye first.
   * The faces come from BubbleExpr: `expr` is the face (or one turning into another); without it `mode` says plain, happy or a wink.
   */
  static func outlines(_ form: BubbleForm, pose: BubblePose, blink: Double = 0, mode: Mode = .open, all: Bool = false, expr: BubbleExpr.Mix? = nil, reach: Double = 0) -> [[CGPoint]?] {
    let s = spec(form)
    // in a full turn (reach 0...1) the eyes ride out to the body's own outline instead of the surface a little inside it
    let inset = seatInset + (seatOut - seatInset) * reach
    let k = s.w / BubbleExpr.eyeW
    var isFront = false
    if case .front = s.seat { isFront = turn((0, 0, 1), pose).2 > 0.03 }
    let out: [[CGPoint]?] = [-1.0, 1.0].enumerated().map { i, side in
      let mix = expr ?? (mode == .happy || (mode == .wink && i == 1) ? .still(.happy) : .still(.neutral))
      let local = BubbleExpr.eyeLocal(i, mix, blink: blink)
      let cx = side * s.gap / 2
      var pts: [CGPoint] = []
      for p in local {
        let q = turn(seatPoint(s, cx + p.x * k, s.y + p.y * k, inset: inset), pose)
        let visible: Bool
        if case .front = s.seat { visible = isFront } else { visible = q.2 >= 0.012 }
        if all || visible { pts.append(CGPoint(x: 0.5 + q.0, y: 0.5 - q.1)) }
      }
      return pts.count > 2 ? pts : nil
    }
    return apart(form, out)
  }
}
