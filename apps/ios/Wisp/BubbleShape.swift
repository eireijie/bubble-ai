import SwiftUI

/*
 * The parts of a bubble that also draw without the app: its shapes, colours and glass. The app and the
 * widget extension both compile this file (with BubbleEyes, BubbleExpr, BubbleRim and Palette), so a
 * widget draws the same bubble, still.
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

  struct Face {
    /** the glass's bright centre (% of the box) and the rim's turn (degrees) */
    var glassX, glassY, rimTurn: Double
  }

  /** Where the glass's shine and rim go for a pose: yaw (right +) and pitch (up +) in degrees. */
  static func glassFor(yaw: Double, pitch: Double) -> Face {
    let fx = sin(yaw * d2r) * cos(pitch * d2r), fy = sin(pitch * d2r)
    return Face(glassX: 50 + fx * 16, glassY: 54 - fy * 14, rimTurn: yaw * 0.8)
  }
}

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
}

enum BubbleForm: String, CaseIterable, Identifiable {
  case round, squircle, egg, drop, blob, capsule
  var id: String { rawValue }
  var name: String { rawValue.capitalized }

  /** A look's shape: looks saved before bubbles have none and are round. */
  init(named: String?) { self = named.flatMap(BubbleForm.init(rawValue:)) ?? .round }

  /** CSS border-radius per corner as fractions of the part's width (x) and height (y): TL, TR, BR, BL. */
  struct Radii {
    var x: [CGFloat]
    var y: [CGFloat]
    static func all(_ r: CGFloat) -> Radii { Radii(x: [r, r, r, r], y: [r, r, r, r]) }
    static let pill = Radii(x: [-1, -1, -1, -1], y: [-1, -1, -1, -1])
    func mix(_ o: Radii, _ t: CGFloat) -> Radii {
      Radii(x: zip(x, o.x).map { $0 + ($1 - $0) * t }, y: zip(y, o.y).map { $0 + ($1 - $0) * t })
    }
  }

  struct Part {
    /** left, top, width, height in fractions of the bubble */
    var rect: CGRect
    var radii: Radii
    var rotation: Double = 0
  }

  private static func P(_ l: CGFloat, _ t: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: Radii, _ rot: Double = 0) -> Part {
    Part(rect: CGRect(x: l / 100, y: t / 100, width: w / 100, height: h / 100), radii: r, rotation: rot)
  }

  var parts: [Part] {
    switch self {
    case .round: [Self.P(0, 0, 100, 100, .all(0.5))]
    case .squircle: [Self.P(0, 0, 100, 100, .all(0.4))]
    case .egg: [Self.P(6, 0, 88, 100, Radii(x: [0.5, 0.5, 0.5, 0.5], y: [0.58, 0.58, 0.42, 0.42]))]
    case .drop: [Self.P(9, 17, 82, 82, Radii(x: [0.5, 0, 0.5, 0.5], y: [0.5, 0, 0.5, 0.5]), -45)]
    case .blob: [Self.P(0, 2, 100, 96, Self.blobRadii)]
    case .capsule: [Self.P(0, 11, 100, 78, .pill)]
    }
  }

  /** round and blob shapes breathe: their edge never sits still */
  var morphs: Bool { self == .round || self == .blob }

  static let blobRadii = Radii(x: [0.58, 0.42, 0.54, 0.46], y: [0.46, 0.58, 0.42, 0.54])
  static let morph33 = Radii(x: [0.54, 0.46, 0.52, 0.48], y: [0.47, 0.54, 0.46, 0.53])
  static let morph66 = Radii(x: [0.47, 0.53, 0.46, 0.54], y: [0.53, 0.47, 0.54, 0.46])
}

extension BubbleForm {
  /** A box with CSS-style elliptical corners. */
  static func path(_ r: CGRect, _ radii: BubbleForm.Radii) -> Path {
    let w = r.width, h = r.height
    var rx = radii.x.map { $0 < 0 ? min(w, h) / 2 : $0 * w }
    var ry = radii.y.map { $0 < 0 ? min(w, h) / 2 : $0 * h }
    // CSS scales all radii down when two corners on one side would overlap
    let f = min(1, w / max(rx[0] + rx[1], 0.001), w / max(rx[3] + rx[2], 0.001), h / max(ry[0] + ry[3], 0.001), h / max(ry[1] + ry[2], 0.001))
    rx = rx.map { $0 * f }; ry = ry.map { $0 * f }
    let k: CGFloat = 0.5523
    var p = Path()
    p.move(to: CGPoint(x: r.minX + rx[0], y: r.minY))
    p.addLine(to: CGPoint(x: r.maxX - rx[1], y: r.minY))
    p.addCurve(to: CGPoint(x: r.maxX, y: r.minY + ry[1]), control1: CGPoint(x: r.maxX - rx[1] * (1 - k), y: r.minY), control2: CGPoint(x: r.maxX, y: r.minY + ry[1] * (1 - k)))
    p.addLine(to: CGPoint(x: r.maxX, y: r.maxY - ry[2]))
    p.addCurve(to: CGPoint(x: r.maxX - rx[2], y: r.maxY), control1: CGPoint(x: r.maxX, y: r.maxY - ry[2] * (1 - k)), control2: CGPoint(x: r.maxX - rx[2] * (1 - k), y: r.maxY))
    p.addLine(to: CGPoint(x: r.minX + rx[3], y: r.maxY))
    p.addCurve(to: CGPoint(x: r.minX, y: r.maxY - ry[3]), control1: CGPoint(x: r.minX + rx[3] * (1 - k), y: r.maxY), control2: CGPoint(x: r.minX, y: r.maxY - ry[3] * (1 - k)))
    p.addLine(to: CGPoint(x: r.minX, y: r.minY + ry[0]))
    p.addCurve(to: CGPoint(x: r.minX + rx[0], y: r.minY), control1: CGPoint(x: r.minX, y: r.minY + ry[0] * (1 - k)), control2: CGPoint(x: r.minX + rx[0] * (1 - k), y: r.minY))
    p.closeSubpath()
    return p
  }
}

/** The bubble colours offered in Look (any #rrggbb works too); core/appearance.ts BUBBLE_COLORS. */
enum BubbleColors {
  static let all: [(name: String, hex: String)] = [
    ("Violet", "#a59bff"), ("Blue", "#6cc4ff"), ("Pink", "#ff7d8f"),
    ("Amber", "#ffc04d"), ("Green", "#74dba6"), ("Orange", "#ff9d6b"),
  ]

  private static func hash(_ s: String) -> Int {
    var h = 7
    for c in s.utf16 { h = (h * 31 + Int(c)) % 99991 }
    return h
  }

  private static func rgb(_ hex: String) -> [Double]? {
    guard hex.count == 7, hex.first == "#", let n = UInt32(hex.dropFirst(), radix: 16) else { return nil }
    return [Double((n >> 16) & 255), Double((n >> 8) & 255), Double(n & 255)]
  }

  /**
   * The colour a bubble is tinted with (web: ghostFamily.familyColor): the look's more vivid
   * colour, or one picked from the seed for old white and grey looks, so no bubble comes out white.
   */
  static func color(_ picked: [String?], seed: String) -> String {
    let candidates = picked.compactMap { $0?.lowercased() }.filter { rgb($0) != nil }
    func chroma(_ c: String) -> Double { let v = rgb(c)!; return v.max()! - v.min()! }
    func light(_ c: String) -> Double { let v = rgb(c)!; return (v[0] * 0.299 + v[1] * 0.587 + v[2] * 0.114) / 255 }
    if let best = candidates.sorted(by: { chroma($0) > chroma($1) }).first {
      if chroma(best) >= 40 && light(best) > 0.2 { return best }
      if chroma(best) < 40 && light(best) < 0.55 { return best }
    }
    let key = seed.isEmpty ? (picked.first?.flatMap { $0 } ?? "agent") : seed
    return all[hash(key.isEmpty ? "agent" : key) % all.count].hex
  }
}

enum GhostColor {
  static func safe(_ hex: String, fallback: String) -> String {
    hex.count == 7 && hex.first == "#" && hex.dropFirst().allSatisfy(\.isHexDigit) ? hex : fallback
  }

  static func rgb(_ hex: String) -> [Double] {
    let n = UInt32(hex.dropFirst(), radix: 16) ?? 0
    return [Double((n >> 16) & 255), Double((n >> 8) & 255), Double(n & 255)]
  }
}

/** The glass of one part of a bubble: fill, rim and highlights. */
struct BubbleGlass {
  var shape: BubbleForm
  var color: String
  var size: CGFloat
  var dark: Bool
  var asleep = false

  private static let rimHex = ["#ff7cc4", "#7fb0ff", "#6fe8c0", "#ffe27a", "#ff9c80", "#bf86ff", "#ff7cc4"]
  /** the rainbow rim leaned towards the bubble's own colour, so a warm bubble's edge doesn't mix green and blue into brown */
  private var rim: [Color] {
    let own = GhostColor.rgb(GhostColor.safe(color, fallback: "#a59bff"))
    return Self.rimHex.map { hex in
      let v = zip(GhostColor.rgb(hex), own).map { ($0 * 0.55 + $1 * 0.45) / 255 }
      return Color(red: v[0], green: v[1], blue: v[2])
    }
  }
  func draw(_ part: BubbleForm.Part, _ ctx: GraphicsContext, face f: BubbleMath.Face) {
    let s = size
    let box = CGRect(x: part.rect.minX * s, y: part.rect.minY * s, width: part.rect.width * s, height: part.rect.height * s)
    var local = ctx
    if part.rotation != 0 {
      local.translateBy(x: box.midX, y: box.midY)
      local.rotate(by: .degrees(part.rotation))
      local.translateBy(x: -box.midX, y: -box.midY)
    }
    let outline = BubbleForm.path(box, part.radii)
    let base = Color(hex: color)
    // dark: lifted further towards white, so a warm colour reads as peach on black instead of brown
    let tint = dark ? Self.mixWhite(color, 0.5) : base
    // light: 8% in the middle, 16%, 36% at the edge; dark: frosted 56%, 60%, 68%
    let (core, mid, edge): (Double, Double, Double) = dark ? (0.62, 0.68, 0.78) : (0.08, 0.16, 0.36)
    var glass = local
    glass.clip(to: outline)
    if asleep { glass.addFilter(.saturation(0.7)) }
    var fill = glass
    // the glass's bright centre moves with the face
    fill.translateBy(x: box.minX + box.width * CGFloat(f.glassX / 100), y: box.minY + box.height * CGFloat(f.glassY / 100))
    fill.scaleBy(x: box.width * 0.72, y: box.height * 0.72)
    fill.fill(Path(CGRect(x: -2, y: -2, width: 4, height: 4)), with: .radialGradient(
      Gradient(stops: [.init(color: tint.opacity(core), location: 0), .init(color: tint.opacity(mid), location: 0.72), .init(color: tint.opacity(edge), location: 1)]),
      center: .zero, startRadius: 0, endRadius: 1))
    // a soft shade of its colour along the bottom inside edge, and a pale lip
    glass.stroke(outline.offsetBy(dx: 0, dy: -max(0.6, s * 0.012)), with: .color(base.opacity(0.22)), lineWidth: max(1, s * 0.03))
    glass.stroke(outline, with: .color(.white.opacity(dark ? 0.28 : 0.35)), lineWidth: 2)

    // the rainbow rim
    // the rim turns with the face
    let angle = Angle.degrees(-70 + f.rimTurn)
    let conic = GraphicsContext.Shading.conicGradient(Gradient(colors: rim), center: CGPoint(x: box.midX, y: box.midY), angle: angle)
    if shape == .round {
      // the soft, wide rim of a round bubble: transparent inside, fading in towards the edge
      let (from, to) = BubbleFace.softRim(radius: s / 2)
      local.drawLayer { layer in
        layer.opacity = asleep ? 0.8 : 1
        layer.fill(outline, with: conic)
        layer.blendMode = .destinationIn
        layer.fill(outline, with: .radialGradient(Gradient(stops: [.init(color: .clear, location: from), .init(color: .black, location: to)]),
          center: CGPoint(x: box.midX, y: box.midY), startRadius: 0, endRadius: min(box.width, box.height) / 2))
      }
    } else {
      let rim = max(1.2, min(2.4, s * 0.03))
      var ring = local
      ring.clip(to: outline)
      ring.opacity = asleep ? 0.8 : 1
      ring.stroke(outline, with: conic, lineWidth: rim * 2)
    }

    // highlights, upright even on a tilted part
    var shine = ctx
    shine.clip(to: outline.applying(rotationTransform(part, box)))
    func spot(_ cx: CGFloat, _ cy: CGFloat, _ rx: CGFloat, _ ry: CGFloat, _ a: Double) {
      var c = shine
      c.translateBy(x: box.minX + box.width * cx, y: box.minY + box.height * cy)
      c.scaleBy(x: box.width * rx, y: box.height * ry)
      c.fill(Path(ellipseIn: CGRect(x: -1, y: -1, width: 2, height: 2)), with: .radialGradient(
        Gradient(colors: [.white.opacity(a), .white.opacity(0)]), center: .zero, startRadius: 0, endRadius: 1))
    }
    spot(0.34, 0.23, 0.21, 0.12, 0.95)
    spot(0.72, 0.78, 0.07, 0.05, 0.72)
  }

  private func rotationTransform(_ part: BubbleForm.Part, _ box: CGRect) -> CGAffineTransform {
    guard part.rotation != 0 else { return .identity }
    return CGAffineTransform(translationX: box.midX, y: box.midY).rotated(by: part.rotation * .pi / 180).translatedBy(x: -box.midX, y: -box.midY)
  }

  static func mixWhite(_ hex: String, _ t: Double) -> Color {
    let v = GhostColor.rgb(GhostColor.safe(hex, fallback: "#a59bff")).map { ($0 + (255 - $0) * t) / 255 }
    return Color(red: v[0], green: v[1], blue: v[2])
  }
}

extension Color {
  init(hex: String) {
    var v: UInt64 = 0
    Scanner(string: hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&v)
    self.init(red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255, blue: Double(v & 0xff) / 255)
  }
}
