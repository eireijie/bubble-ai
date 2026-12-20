import SwiftUI

/**
 * The bubble's eyes, built the way the Grok Bot's are (2026-12-20; the same numbers as the web's bubbleEyes.ts):
 * two tall capsules laid on the body's own surface, turned with the body and projected. Each shape has its own seat
 * (a ball, a flat front face, a surface of revolution that follows the outline, a horizontal tube) and its own eye
 * width, height, gap and height on the body, Grok's table scaled by how wide our body is against theirs.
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

  /** Grok's table (width, height, gap, shiftY) over how wide its body is */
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
  private static func seatPoint(_ s: Spec, _ x: Double, _ y: Double) -> V3 {
    switch s.seat {
    case let .front(z): return (x, y, z)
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

  /** a capsule `wid` wide and `hei` tall (lying down when wider than tall), centred on 0 */
  private static func stadium(_ wid: Double, _ hei: Double, n: Int = 14) -> [(Double, Double)] {
    let horizontal = hei < wid
    let major = max(wid, hei), minor = min(wid, hei)
    let r = minor / 2, half = (major - minor) / 2
    var pts: [(Double, Double)] = []
    for i in 0...n { let a = Double.pi * Double(i) / Double(n); pts.append((r * cos(a), half + r * sin(a))) }
    for i in 0...n { let a = Double.pi + Double.pi * Double(i) / Double(n); pts.append((r * cos(a), -half + r * sin(a))) }
    return horizontal ? pts.map { ($0.1, $0.0) } : pts
  }

  /** Grok's lids: shut, an eye is as wide as before and 0.42 of that tall */
  static let dash = 0.42

  /** the arch of a happy eye: the outline of a stroked arc */
  private static func arch(_ wid: Double, _ scale: Double, n: Int = 12) -> [(Double, Double)] {
    let span = 0.16 * scale, rise = 0.16 * scale, half = wid / 2
    var centre: [(Double, Double)] = []
    for i in 0...n { let t = Double(i) / Double(n) * 2 - 1; centre.append((span * t, -0.04 * scale + rise * (1 - t * t) * 0.78)) }
    var outer: [(Double, Double)] = [], inner: [(Double, Double)] = []
    for i in 0..<centre.count {
      let a = centre[max(0, i - 1)], b = centre[min(centre.count - 1, i + 1)]
      let dx = b.0 - a.0, dy = b.1 - a.1
      let d = hypot(dx, dy) == 0 ? 1 : hypot(dx, dy)
      let nx = -dy / d, ny = dx / d
      outer.append((centre[i].0 + nx * half, centre[i].1 + ny * half))
      inner.append((centre[i].0 - nx * half, centre[i].1 - ny * half))
    }
    func cap(_ c: (Double, Double), _ from: (Double, Double)) -> [(Double, Double)] {
      let a0 = atan2(from.1 - c.1, from.0 - c.0)
      return (0..<7).map { i in let a = a0 + Double.pi * Double(i + 1) / 8; return (c.0 + half * cos(a), c.1 + half * sin(a)) }
    }
    let last = centre.count - 1
    return outer + cap(centre[last], outer[last]) + inner.reversed() + cap(centre[0], inner[inner.count - 1])
  }

  /**
   * The two eyes' outlines for a pose: points in the bubble's box (x right, y down, 0...1), nil for an eye that has
   * turned behind the body. `blink` (0...1) lowers the lids. Left eye first.
   */
  static func outlines(_ form: BubbleForm, pose: BubblePose, blink: Double = 0, mode: Mode = .open) -> [[CGPoint]?] {
    let s = spec(form)
    var isFront = false
    if case .front = s.seat { isFront = turn((0, 0, 1), pose).2 > 0.03 }
    return [-1.0, 1.0].enumerated().map { i, side in
      let archEye = mode == .happy || (mode == .wink && i == 1)
      let hh = s.h + (s.w * dash - s.h) * max(0, min(1, blink))
      let local = archEye ? arch(s.w, s.w / 0.26) : stadium(s.w, hh)
      let cx = side * s.gap / 2
      var out: [CGPoint] = []
      for (px, py) in local {
        let q = turn(seatPoint(s, cx + px, s.y + py), pose)
        let visible: Bool
        if case .front = s.seat { visible = isFront } else { visible = q.2 >= 0.012 }
        if visible { out.append(CGPoint(x: 0.5 + q.0, y: 0.5 - q.1)) }
      }
      return out.count > 2 ? out : nil
    }
  }

  /** each shape's outline a little inside (3%) as a polygon in the bubble's box: the eyes are clipped to it */
  static func bodyClip(_ form: BubbleForm) -> [CGPoint] {
    let v: [Double]
    switch form {
    case .round: v = [0.015, 0.500, 0.019, 0.437, 0.036, 0.359, 0.065, 0.285, 0.106, 0.217, 0.157, 0.157, 0.217, 0.106, 0.285, 0.065, 0.359, 0.036, 0.437, 0.019, 0.500, 0.015, 0.563, 0.019, 0.641, 0.036, 0.715, 0.065, 0.783, 0.106, 0.843, 0.157, 0.894, 0.217, 0.935, 0.285, 0.964, 0.359, 0.981, 0.437, 0.985, 0.500, 0.981, 0.563, 0.964, 0.641, 0.935, 0.715, 0.894, 0.783, 0.843, 0.843, 0.783, 0.894, 0.715, 0.935, 0.641, 0.964, 0.563, 0.981, 0.500, 0.985, 0.437, 0.981, 0.359, 0.964, 0.285, 0.935, 0.217, 0.894, 0.157, 0.843, 0.106, 0.783, 0.065, 0.715, 0.036, 0.641, 0.019, 0.563]
    case .squircle: v = [0.015, 0.403, 0.018, 0.352, 0.032, 0.290, 0.055, 0.231, 0.088, 0.177, 0.129, 0.129, 0.177, 0.088, 0.231, 0.055, 0.290, 0.032, 0.352, 0.018, 0.597, 0.015, 0.648, 0.018, 0.710, 0.032, 0.769, 0.055, 0.823, 0.088, 0.871, 0.129, 0.912, 0.177, 0.945, 0.231, 0.968, 0.290, 0.982, 0.352, 0.985, 0.597, 0.982, 0.648, 0.968, 0.710, 0.945, 0.769, 0.912, 0.823, 0.871, 0.871, 0.823, 0.912, 0.769, 0.945, 0.710, 0.968, 0.648, 0.982, 0.403, 0.985, 0.352, 0.982, 0.290, 0.968, 0.231, 0.945, 0.177, 0.912, 0.129, 0.871, 0.088, 0.823, 0.055, 0.769, 0.032, 0.710, 0.018, 0.648]
    case .egg: v = [0.073, 0.578, 0.077, 0.504, 0.092, 0.414, 0.117, 0.329, 0.153, 0.250, 0.198, 0.180, 0.251, 0.120, 0.311, 0.073, 0.376, 0.039, 0.444, 0.020, 0.500, 0.015, 0.556, 0.020, 0.624, 0.039, 0.689, 0.073, 0.749, 0.120, 0.802, 0.180, 0.847, 0.250, 0.883, 0.329, 0.908, 0.414, 0.923, 0.504, 0.927, 0.578, 0.923, 0.631, 0.908, 0.696, 0.883, 0.758, 0.847, 0.815, 0.802, 0.866, 0.749, 0.909, 0.689, 0.943, 0.624, 0.967, 0.556, 0.982, 0.500, 0.985, 0.444, 0.982, 0.376, 0.967, 0.311, 0.943, 0.251, 0.909, 0.198, 0.866, 0.153, 0.815, 0.117, 0.758, 0.092, 0.696, 0.077, 0.631]
    case .drop: v = [0.219, 0.859, 0.184, 0.820, 0.149, 0.765, 0.123, 0.705, 0.108, 0.642, 0.102, 0.578, 0.108, 0.513, 0.123, 0.450, 0.149, 0.390, 0.184, 0.335, 0.500, 0.015, 0.500, 0.015, 0.500, 0.015, 0.500, 0.015, 0.500, 0.015, 0.500, 0.015, 0.500, 0.015, 0.500, 0.015, 0.500, 0.015, 0.500, 0.015, 0.781, 0.296, 0.816, 0.335, 0.851, 0.390, 0.877, 0.450, 0.892, 0.513, 0.898, 0.578, 0.892, 0.642, 0.877, 0.705, 0.851, 0.765, 0.816, 0.820, 0.781, 0.859, 0.742, 0.893, 0.687, 0.928, 0.628, 0.954, 0.565, 0.970, 0.500, 0.975, 0.435, 0.970, 0.372, 0.954, 0.313, 0.928, 0.258, 0.893]
    case .blob: v = [0.015, 0.463, 0.020, 0.407, 0.039, 0.338, 0.073, 0.273, 0.120, 0.213, 0.180, 0.160, 0.250, 0.115, 0.329, 0.079, 0.414, 0.053, 0.504, 0.038, 0.578, 0.034, 0.631, 0.039, 0.696, 0.058, 0.758, 0.090, 0.815, 0.135, 0.866, 0.193, 0.909, 0.260, 0.943, 0.336, 0.967, 0.418, 0.982, 0.504, 0.985, 0.574, 0.981, 0.626, 0.962, 0.688, 0.931, 0.747, 0.887, 0.802, 0.832, 0.851, 0.766, 0.892, 0.693, 0.925, 0.613, 0.949, 0.530, 0.962, 0.461, 0.966, 0.403, 0.961, 0.332, 0.944, 0.264, 0.914, 0.201, 0.871, 0.146, 0.818, 0.099, 0.756, 0.061, 0.685, 0.034, 0.609, 0.019, 0.528]
    case .capsule: v = [0.015, 0.500, 0.018, 0.451, 0.031, 0.390, 0.054, 0.333, 0.086, 0.280, 0.126, 0.233, 0.173, 0.193, 0.226, 0.161, 0.283, 0.138, 0.344, 0.125, 0.607, 0.122, 0.656, 0.125, 0.717, 0.138, 0.774, 0.161, 0.827, 0.193, 0.874, 0.233, 0.914, 0.280, 0.946, 0.333, 0.969, 0.390, 0.982, 0.451, 0.985, 0.500, 0.982, 0.549, 0.969, 0.610, 0.946, 0.667, 0.914, 0.720, 0.874, 0.767, 0.827, 0.807, 0.774, 0.839, 0.717, 0.862, 0.656, 0.875, 0.393, 0.878, 0.344, 0.875, 0.283, 0.862, 0.226, 0.839, 0.173, 0.807, 0.126, 0.767, 0.086, 0.720, 0.054, 0.667, 0.031, 0.610, 0.018, 0.549]
    }
    return stride(from: 0, to: v.count, by: 2).map { CGPoint(x: v[$0], y: v[$0 + 1]) }
  }
}
