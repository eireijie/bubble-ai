import Foundation

/*
 * The working looks of a bubble (2026-12-20): the body shrinks into a dot (a half turn, a springy morph) and a few small
 * parts show what it is doing. Five looks, with the reference app's numbers, written fresh; the same numbers as the web's
 * bubbleLooks.ts. Pure: no drawing, no clock (time is passed in, in seconds).
 *
 *   thinking   the body is the middle of three dots; they pulse in a wave (1.4 s round)
 *   searching  rings go out from the body (1.3 s each, three at a time)
 *   waiting    five small dots circle it
 *   writing    a little pencil scribbles three strokes and takes them back (2.5 s a page)
 *   sending    a dot shoots off to the upper right (1.5 s round)
 *
 * Sizes and places are in the reference's own units, where the body's usual radius is `mark` = 114.27; `toRadii` turns a
 * part into fractions of the body's radius. The body itself takes `core()`: how small it gets, where it sits.
 */
enum BubbleLooks {
  enum Morph: String, CaseIterable { case thinking, searching, waiting, writing, sending }

  /** the body's usual radius in the units below */
  static let mark = 114.2705

  /** the radius the body shrinks to in each look, and how far the whole group zooms in (small bubbles only) */
  static let dotR: [Morph: Double] = [.thinking: 22, .searching: 19, .waiting: 19, .writing: 17, .sending: 20]
  static let zoomOf: [Morph: Double] = [.thinking: 1.5, .searching: 1.14, .waiting: 1.14, .writing: 1.18, .sending: 1.12]

  /** spring rates (per s) of the three things that move in a morph: how far in, which look, the half turn; all critically damped */
  static let omegaAmount = 14.0, omegaSwap = 11.0, omegaSpin = 14.0
  /** the spring is stepped at 120 Hz, never more than 0.1 s at once */
  static let springHz = 120.0
  static let springMaxDt = 0.1
  /** the face is shown while the morph is less than half in */
  static let faceUntil = 0.5
  /** the body is a plain circle from this share of the morph on */
  static let roundAt = 0.62
  /** how long the sending look, the writing look, the dots' wave and a ring go round (ms) */
  static let sendMs = 1500.0
  static let writeMs = 2500.0
  static let dotsMs = 1400.0
  static let radarMs = 1300.0

  private static func cl(_ v: Double, _ a: Double = 0, _ b: Double = 1) -> Double { min(b, max(a, v)) }
  private static func outCubic(_ e: Double) -> Double { 1 - pow(1 - e, 3) }
  private static func outBack(_ e: Double) -> Double { 1 + 2.70158 * pow(e - 1, 3) + 1.70158 * pow(e - 1, 2) }
  static func inOut(_ e: Double) -> Double { e < 0.5 ? 4 * e * e * e : 1 - pow(-2 * e + 2, 3) / 2 }
  private static func smooth(_ e: Double) -> Double { e * e * (3 - 2 * e) }
  private static func frac(_ e: Double) -> Double { (e.truncatingRemainder(dividingBy: 1) + 1).truncatingRemainder(dividingBy: 1) }
  private static let tau = Double.pi * 2

  /** A critically damped spring: stepped, not solved, so a target can change in the middle of it. */
  struct Spring {
    var omega: Double
    var x: Double
    var v = 0.0
    var t: Double
    init(_ omega: Double, _ x0: Double = 0) { self.omega = omega; x = x0; t = x0 }
    mutating func step(_ dt: Double) {
      let d = min(dt, BubbleLooks.springMaxDt)
      let n = max(1, Int((d * BubbleLooks.springHz).rounded(.up)))
      let h = d / Double(n)
      for _ in 0..<n {
        v += (-2 * omega * v - omega * omega * (x - t)) * h
        x += v * h
      }
      if !x.isFinite || !v.isFinite { x = t; v = 0 }
    }
    mutating func snap() { x = t; v = 0 }
  }

  /** a part, in the units above and from the body's middle (y down) */
  enum Part: Equatable {
    case disc(x: Double, y: Double, r: Double, op: Double)
    case ring(r: Double, w: Double, op: Double)
    case pencil(x: Double, y: Double, rot: Double, op: Double)
    case ink(pts: [BubbleExpr.V], w: Double, op: Double)

    var op: Double {
      switch self {
      case let .disc(_, _, _, op), let .ring(_, _, op), let .pencil(_, _, _, op), let .ink(_, _, op): op
      }
    }
  }

  /** how far a part is from the body's middle, as fractions of the body's radius */
  static func toRadii(_ v: Double) -> Double { v / mark }

  /** how the dots pulse: the three dots, one after another, in a wave of 1.4 s */
  static func pulse(_ stateTime: Double, _ idx: Int, _ weight: Double, _ still: Bool) -> (lift: Double, pop: Double, tone: Double) {
    if still { return (0, 1, 1) }
    let i = frac(stateTime * 1000 / dotsMs + 0.119)
    let a = abs(i - Double(idx) / 3)
    let o = min(a, 1 - a)
    let s = exp(-(o * o) / 0.045)
    return (s * 9 * weight, 0.84 + 0.22 * s, 1 - 0.5 * (1 - s))
  }

  private static func dots(_ e: Double, _ t: Double, _ still: Bool) -> [Part] {
    var out: [Part] = []
    for a in 0..<2 {
      let o = cl((e - Double(a) * 0.12) / (1 - Double(a) * 0.12))
      if o <= 0.004 { continue }
      let p = pulse(t, a == 0 ? 0 : 2, e, still)
      out.append(.disc(x: (a == 0 ? -62 : 62) * outBack(o), y: -p.lift, r: 22 * outCubic(o) * p.pop * 1.02, op: outCubic(o) * p.tone))
    }
    return out
  }

  private static func orbit(_ e: Double, _ t: Double, _ still: Bool) -> [Part] {
    let n = outCubic(e)
    let r = 52 * outBack(e)
    let i = (still ? 1.1 : t) * 1000 * 0.0017
    return (0..<5).map { k in
      let a = i + Double(k) * tau / 5
      let o = cos(a)
      let s = 0.5 + 0.5 * cl(o)
      return .disc(x: r * sin(a), y: -r * 0.42 * cos(a), r: max(12 * s * n, 0.3), op: cl((o + 0.4) / 0.6, 0.18, 1) * n)
    }
  }

  private static func radar(_ e: Double, _ t: Double, _ d: Double, _ still: Bool) -> [Part] {
    let n = outCubic(e)
    return (0..<3).map { i in
      let a = frac((still ? 1.5 : t) * 1000 / radarMs + Double(i) / 3)
      return .ring(r: d + (104 - d) * a, w: 3.4 * (1 - a * 0.55), op: n * (1 - a) * 0.9)
    }
  }

  private static func send(_ e: Double, _ t: Double, _ still: Bool) -> [Part] {
    let n = outCubic(e)
    let r = frac((still ? 0.8 : t) * 1000 / sendMs)
    var out: [Part] = []
    let i = cl((r - 0.18) / 0.55)
    let a = i * i * (0.4 + 0.6 * i)
    let dx = 0.74, dy = -0.62
    if i > 0 && i < 1 { out.append(.disc(x: dx * 108 * a, y: dy * 108 * a, r: 10 * (1 - a * 0.55) * n, op: n * (1 - a * a))) }
    let l = cl((r - 0.26) / 0.55)
    let u = l * l * (0.4 + 0.6 * l)
    if i > 0 && l > 0 && l < 1 { out.append(.disc(x: dx * 108 * u, y: dy * 108 * u, r: 5 * (1 - u * 0.6) * n, op: n * 0.3 * (1 - u))) }
    let d = cl((r - 0.18) / 0.3)
    if d > 0 && d < 1 { out.append(.ring(r: 20 + 34 * outCubic(d), w: 2.8 * (1 - d), op: n * (1 - d) * 0.8)) }
    return out
  }

  /** where the pencil is `ms` into its page: it writes a stroke left to right (68%), wiggling, and swings back */
  static func pen(_ ms: Double) -> (x: Double, y: Double, wig: Double, rot: Double) {
    let t = frac(ms / writeMs)
    if t < 0.68 {
      let n = t / 0.68
      let r = smooth(n)
      let i = cl(n / 0.08) * cl((1 - n) / 0.08)
      return (-54 + 118 * r, 26, sin(n * 24) * 3.2 * i, 17 + sin(ms * 6e-4))
    }
    let n = inOut((t - 0.68) / 0.32)
    return (64 - 118 * n, 26 - 20 * sin(n * Double.pi), 0, 17 - 2 * sin(n * Double.pi) + sin(ms * 6e-4))
  }
  private static func tip(_ ms: Double) -> BubbleExpr.V {
    let p = pen(ms)
    return BubbleExpr.V(p.x, p.y + p.wig + 19)
  }
  /** every point the pen's tip passes while it writes (a point each 2.4 units), by the ms it got there */
  private static let trail: [(at: Double, point: BubbleExpr.V)] = {
    var out: [(at: Double, point: BubbleExpr.V)] = []
    var k = 0.0
    while k < writeMs * 0.68 {
      let p = tip(k)
      if let last = out.last {
        if hypot(p.x - last.point.x, p.y - last.point.y) > 2.4 { out.append((k, p)) }
      } else { out.append((k, p)) }
      k += 1
    }
    return out
  }()
  /** the ink: the pen's trail, up to 64 points; once the stroke is done it is taken back 120 points a second */
  static func ink(_ ms: Double) -> [BubbleExpr.V] {
    let wrote = writeMs * 0.68
    let t = frac(ms / writeMs) * writeMs
    let upTo = min(t, wrote)
    let seen = trail.filter { $0.at <= upTo }
    let head: [BubbleExpr.V] = upTo > (seen.last?.at ?? upTo) ? [tip(upTo)] : []
    let all = Array((seen.map(\.point) + head).suffix(64))
    if t < wrote { return all }
    let drop = Int(((t - wrote) / 1000 * 120).rounded(.down))
    return drop >= all.count ? [] : Array(all[drop...])
  }

  private static func pencil(_ e: Double, _ t: Double, _ still: Bool) -> [Part] {
    let ms = (still ? 3.1 : t) * 1000
    let p = pen(ms)
    let a = (p.rot - 90) * Double.pi / 180
    var out: [Part] = [.pencil(x: (p.x + cos(a) * 68) * e, y: (p.y + p.wig * 0.15 + sin(a) * 68) * e, rot: p.rot * e, op: cl(e * 1.6 - 0.3))]
    let pts = ink(ms)
    if pts.count >= 2 { out.append(.ink(pts: pts, w: 6, op: cl(e * 1.2))) }
    return out
  }

  /** the parts of one look at weight `e` (0...1), its clock `t` (s since it started), and the dot the body has become (`d`) */
  static func parts(_ kind: Morph, _ e: Double, _ t: Double, _ d: Double, still: Bool = false) -> [Part] {
    switch kind {
    case .thinking: dots(e, t, still)
    case .waiting: orbit(e, t, still)
    case .searching: radar(e, t, d, still)
    case .sending: send(e, t, still)
    case .writing: pencil(e, t, still)
    }
  }

  struct MorphIn {
    /** how far in (0...1), the look, the look it replaces and how far the swap is (0...1) */
    var amount: Double
    var kind: Morph?
    var outgoing: Morph?
    var swap: Double
    /** each look's own clock (s) */
    var clock: Double
    var outClock: Double
    var still: Bool
  }

  struct Core: Equatable {
    /** the body's scale, and where it sits (body radii, y down), turned `rot` degrees */
    var scale: Double
    var dx: Double
    var dy: Double
    var rot: Double
    var opacity: Double
    /** how far the body is a plain circle (0...1) */
    var round: Double
    /** the whole group zooms about the middle by this much (1 for big bubbles) */
    var zoom: Double
    var parts: [Part]
    /** the face shows */
    var face: Bool
  }

  /** what the body and the parts do `size` pt across: the reference app's recipe for one frame of a morph */
  static func core(_ m: MorphIn, size: Double) -> Core {
    let i = cl(m.amount)
    let a = cl(m.swap)
    let out = a < 0.999 ? m.outgoing : nil
    let kind = m.kind
    func w(_ k: Morph) -> Double { k == kind ? i * a : k == out ? i * (1 - a) : 0 }
    func clock(_ k: Morph) -> Double { k == kind ? m.clock : m.outClock }
    let dIn = kind.map { dotR[$0]! } ?? 19
    let dOut = out.map { dotR[$0]! } ?? (kind.map { dotR[$0]! } ?? 19)
    let d = dIn * a + dOut * (1 - a)
    let f = w(.thinking)
    let hasDots = kind == .thinking || out == .thinking
    let dot = hasDots ? pulse(clock(.thinking), 1, i, m.still) : (lift: 0.0, pop: 1.0, tone: 1.0)
    var h = hasDots ? 1 + (dot.pop - 1) * (f / max(i, 0.001)) : 1
    let s = w(.sending)
    if s > 0.004 {
      let e = frac(clock(.sending) * 1000 / sendMs)
      let rec = e < 0.18 ? -0.06 * sin(e / 0.18 * Double.pi) : 0
      let out2 = e >= 0.18 && e < 0.42 ? 0.05 * sin((e - 0.18) / 0.24 * Double.pi) : 0
      h *= 1 + (rec + out2) * s
    }
    var x = 0.0, y = 0.0, rot = 0.0
    let p = w(.writing)
    if p > 0.004 {
      let q = pen(clock(.writing) * 1000)
      x += q.x * p
      y += (q.y + q.wig * 0.5) * p
      rot += q.rot * p
    }
    let scale = 1 - i + (d / mark * h) * i
    let big = 1 - smooth(cl((size - 44) / 90))
    func zk(_ k: Morph?) -> Double { k.map { zoomOf[$0]! } ?? 1 }
    let zoom = 1 + ((kind != nil ? zk(kind) : 1) * a + (out != nil ? zk(out) : zk(kind)) * (1 - a) - 1) * i * big
    var list: [Part] = []
    for k in [out, kind] {
      guard let k else { continue }
      let wk = w(k)
      if wk > 0.004 { list += parts(k, wk, clock(k), d, still: m.still) }
    }
    return Core(
      scale: scale,
      dx: toRadii(x) * i,
      dy: toRadii(-dot.lift * f + y * i),
      rot: rot * i,
      opacity: 1 - (1 - dot.tone) * f,
      round: inOut(cl(i / roundAt)),
      zoom: zoom,
      parts: list.filter { $0.op > 0 },
      face: i < faceUntil
    )
  }
}
