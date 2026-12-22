import SwiftUI

/**
 * Keeping the eyes off the rainbow rim (2026-12-20, owner: "Keep off the rim"); the same numbers as the web's bubbleRim.ts.
 * `shift` slides the pair of eyes (rigidly: same size, spacing and shape) just far enough, and smoothly, that neither touches
 * the rim's inner edge, with a small gap kept; a pose that never nears the rim is not moved. `clip` is that edge as a polygon
 * for the eyes, for the one thing a slide can't stop: a spin, where an eye goes round the edge and is cut flush at the rim.
 */
enum BubbleRim {
  typealias Pt = (x: Double, y: Double)

  /** a part's outline as a polygon in the bubble's box (0...1), clockwise on screen */
  static func outline(_ part: BubbleForm.Part, steps: Int = 32) -> [Pt] {
    let r = part.rect
    let w = Double(r.width), h = Double(r.height)
    var rx = part.radii.x.map { $0 < 0 ? min(w, h) / 2 : Double($0) * w }
    var ry = part.radii.y.map { $0 < 0 ? min(w, h) / 2 : Double($0) * h }
    let f = min(1, w / max(rx[0] + rx[1], 1e-6), w / max(rx[3] + rx[2], 1e-6), h / max(ry[0] + ry[3], 1e-6), h / max(ry[1] + ry[2], 1e-6))
    rx = rx.map { $0 * f }; ry = ry.map { $0 * f }
    let l = Double(r.minX), t = Double(r.minY)
    var pts: [Pt] = []
    func arc(_ cx: Double, _ cy: Double, _ ax: Double, _ ay: Double, _ a0: Double, _ a1: Double) {
      for i in 0...steps { let a = a0 + (a1 - a0) * Double(i) / Double(steps); pts.append((cx + ax * cos(a), cy + ay * sin(a))) }
    }
    let pi = Double.pi
    arc(l + rx[0], t + ry[0], rx[0], ry[0], pi, 1.5 * pi)
    arc(l + w - rx[1], t + ry[1], rx[1], ry[1], 1.5 * pi, 2 * pi)
    arc(l + w - rx[2], t + h - ry[2], rx[2], ry[2], 0, 0.5 * pi)
    arc(l + rx[3], t + h - ry[3], rx[3], ry[3], 0.5 * pi, pi)
    // an arc that ends where the next begins repeats a point: drop the repeats (they have no direction)
    var clean: [Pt] = []
    for q in pts where clean.isEmpty || hypot(q.x - clean[clean.count - 1].x, q.y - clean[clean.count - 1].y) > 1e-9 { clean.append(q) }
    if clean.count > 1, hypot(clean[0].x - clean[clean.count - 1].x, clean[0].y - clean[clean.count - 1].y) < 1e-9 { clean.removeLast() }
    guard part.rotation != 0 else { return clean }
    let mx = l + w / 2, my = t + h / 2, a = part.rotation * pi / 180
    return clean.map { (mx + ($0.x - mx) * cos(a) - ($0.y - my) * sin(a), my + ($0.x - mx) * sin(a) + ($0.y - my) * cos(a)) }
  }

  static func inside(_ poly: [Pt], _ x: Double, _ y: Double) -> Bool {
    var c = false
    var j = poly.count - 1
    for i in 0..<poly.count {
      let a = poly[i], b = poly[j]
      if (a.y > y) != (b.y > y), x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x { c.toggle() }
      j = i
    }
    return c
  }
  static func edge(_ poly: [Pt], _ x: Double, _ y: Double) -> Double {
    var m = Double.infinity
    for i in 0..<poly.count {
      let a = poly[i], b = poly[(i + 1) % poly.count]
      let dx = b.x - a.x, dy = b.y - a.y
      let k = max(0, min(1, ((x - a.x) * dx + (y - a.y) * dy) / max(dx * dx + dy * dy, 1e-12)))
      m = min(m, hypot(x - a.x - k * dx, y - a.y - k * dy))
    }
    return m
  }

  /** how far in the rim's inner edge is, as a fraction of the bubble: round's soft rim at the middle of its fade, every other body its hard ring (1.2 to 2.4pt) */
  static func rimInset(_ form: BubbleForm, _ size: CGFloat) -> Double {
    if form == .round {
      let r = BubbleFace.softRim(radius: size / 2)
      return 0.5 * (1 - Double(r.from + r.to) / 2)
    }
    return Double(max(1.2, min(2.4, size * 0.03)) / size)
  }
  /** the gap kept between an eye and the rim's inner edge: 2% of the bubble, at least 0.8pt */
  static func eyeGap(_ size: CGFloat) -> Double { max(0.02, 0.8 / Double(size)) }

  private nonisolated(unsafe) static var outlines: [BubbleForm: [Pt]] = [:]
  static func body(_ form: BubbleForm) -> [Pt] {
    if let o = outlines[form] { return o }
    let o = outline(form.parts[0])
    outlines[form] = o
    return o
  }

  /** a convex polygon moved inward by `d` (the sides' normals averaged at each corner, mitred) */
  static func inset(_ poly: [Pt], _ d: Double) -> [Pt] {
    var area = 0.0
    for i in 0..<poly.count {
      let a = poly[i], b = poly[(i + 1) % poly.count]
      area += a.x * b.y - b.x * a.y
    }
    let s = area > 0 ? 1.0 : -1.0
    let n = poly.count
    func norm(_ a: Pt, _ b: Pt) -> Pt {
      let dx = b.x - a.x, dy = b.y - a.y
      let l = hypot(dx, dy) == 0 ? 1 : hypot(dx, dy)
      return (-dy / l * s, dx / l * s)
    }
    return (0..<n).map { i in
      let p = poly[(i + n - 1) % n], q = poly[(i + 1) % n], c = poly[i]
      let a = norm(p, c), b = norm(c, q)
      var mx = a.x + b.x, my = a.y + b.y
      let ml = hypot(mx, my) == 0 ? 1 : hypot(mx, my)
      mx /= ml; my /= ml
      let k = max(0.4, mx * a.x + my * a.y)
      return (c.x + mx * d / k, c.y + my * d / k)
    }
  }

  private nonisolated(unsafe) static var polys: [String: [Pt]] = [:]
  /** the polygon an eye must stay inside: the outline inside the rim and `gap` */
  static func keepIn(_ form: BubbleForm, _ size: CGFloat, gap: Double) -> [Pt] {
    let key = "\(form.rawValue)|\(Int((size * 4).rounded()))|\(Int((gap * 10000).rounded()))"
    if let p = polys[key] { return p }
    if polys.count > 400 { polys.removeAll() }
    let p = inset(body(form), rimInset(form, size) + gap)
    polys[key] = p
    return p
  }
  /** the polygon the eyes are cut at (the rim's inner edge, no gap), in the bubble's box */
  static func clip(_ form: BubbleForm, _ size: CGFloat) -> [CGPoint] {
    keepIn(form, (size * 2).rounded() / 2, gap: 0).map { CGPoint(x: $0.x, y: $0.y) }
  }

  /** the polygon the eyes are cut at in a full turn: the body's own outline, so an eye goes over the rim and is cut flush at the edge */
  static func outerClip(_ form: BubbleForm) -> [CGPoint] {
    body(form).map { CGPoint(x: $0.x, y: $0.y) }
  }
  /** how far a spin (degrees) is from a whole number of turns: 0 (not turning) to 1 (well into it), smooth */
  static func turnAmount(_ spin: Double) -> Double {
    let r = abs(spin).truncatingRemainder(dividingBy: 360)
    let t = min(1, min(r, 360 - r) / 30)
    return t * t * (3 - 2 * t)
  }
  /** the clip for the eyes with `spin` degrees of full turn on: the outline while turning, the rim's inner edge otherwise */
  static func eyeClip(_ form: BubbleForm, _ size: CGFloat, spin: Double) -> [CGPoint] {
    let r = abs(spin).truncatingRemainder(dividingBy: 360)
    return min(r, 360 - r) < 0.5 ? clip(form, size) : outerClip(form)
  }

  /** the soft floor under an eye's room d with gap g and knee k: d when well clear, easing to g as it nears, never below g */
  private static func floorAt(_ d: Double, _ g: Double, _ k: Double) -> Double {
    d >= g + k ? d : d <= g - k ? g : g + pow(d - g + k, 2) / (4 * k)
  }

  /** how far inside the polygon edge a point is (negative: outside), and the way in (unit) */
  private static func depth(_ poly: [Pt], _ x: Double, _ y: Double) -> (d: Double, nx: Double, ny: Double) {
    var best = Double.infinity, bx = 0.0, by = 0.0
    for i in 0..<poly.count {
      let a = poly[i], b = poly[(i + 1) % poly.count]
      let dx = b.x - a.x, dy = b.y - a.y
      let k = max(0, min(1, ((x - a.x) * dx + (y - a.y) * dy) / max(dx * dx + dy * dy, 1e-12)))
      let px = a.x + k * dx, py = a.y + k * dy
      let dist = hypot(x - px, y - py)
      if dist < best { best = dist; bx = px; by = py }
    }
    let sgn = inside(poly, x, y) ? 1.0 : -1.0
    let l = hypot(bx - x, by - y) == 0 ? 1 : hypot(bx - x, by - y)
    return (sgn * best, sgn * ((x - bx) / l), sgn * ((y - by) / l))
  }

  private static let kneeRoom = 0.012

  /** how far to slide the pair of eyes (both together, fractions of the bubble) so that neither touches the rim; see the web's eyeShift */
  static func shift(_ form: BubbleForm, _ size: CGFloat, _ pose: BubblePose, mode: BubbleEyes.Mode = .open, expr: BubbleExpr.Mix? = nil) -> (x: Double, y: Double) {
    let main = keepIn(form, size, gap: 0)
    let g = eyeGap(size)
    var pts: [Pt] = []
    for o in BubbleEyes.outlines(form, pose: pose, mode: mode, expr: expr) { if let o { for p in o { pts.append((Double(p.x), Double(p.y))) } } }
    var sx = 0.0, sy = 0.0
    for _ in 0..<24 {
      var best = 0.0, bx = 0.0, by = 0.0
      for p in pts {
        let q = depth(main, p.x + sx, p.y + sy)
        let push = floorAt(q.d, g, kneeRoom) - q.d
        if push > best { best = push; bx = q.nx; by = q.ny }
      }
      if best < 1e-5 { break }
      sx += bx * best; sy += by * best
    }
    return (sx, sy)
  }

  /** the two eyes' outlines for a pose (a spin on top of it) and a face (`expr`, BubbleExpr), slid off the rim */
  static func placed(_ form: BubbleForm, _ size: CGFloat, _ pose: BubblePose, spin: Double = 0, blink: Double = 0, mode: BubbleEyes.Mode = .open, expr: BubbleExpr.Mix? = nil) -> [[CGPoint]?] {
    // in a full turn the eyes travel to the body's outline: the slide fades out so it can't hold them back from the edge
    let k = 1 - turnAmount(spin)
    let raw = k > 0 ? shift(form, size, pose, mode: mode, expr: expr) : (x: 0.0, y: 0.0)
    let s = (x: raw.x * k, y: raw.y * k)
    let turned = BubblePose(yaw: pose.yaw + spin, pitch: pose.pitch, roll: pose.roll)
    return BubbleEyes.outlines(form, pose: turned, blink: blink, mode: mode, expr: expr, reach: turnAmount(spin)).map { o in
      o.map { $0.map { CGPoint(x: $0.x + s.x, y: $0.y + s.y) } }
    }
  }

  /** the least room any point of either eye has inside the rim's inner edge (fraction of the bubble; negative: in the rim), as drawn */
  static func eyeRoom(_ form: BubbleForm, _ size: CGFloat, _ pose: BubblePose, mode: BubbleEyes.Mode = .open, blink: Double = 0, placed slid: Bool = true, expr: BubbleExpr.Mix? = nil) -> Double {
    let main = body(form), rim = rimInset(form, size)
    var worst = Double.infinity
    let outs = slid ? placed(form, size, pose, blink: blink, mode: mode, expr: expr) : BubbleEyes.outlines(form, pose: pose, blink: blink, mode: mode, expr: expr)
    for o in outs { if let o { for p in o {
      let d = edge(main, Double(p.x), Double(p.y))
      worst = min(worst, (inside(main, Double(p.x), Double(p.y)) ? d : -d) - rim)
    } } }
    return worst
  }
}
