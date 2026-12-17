import SwiftUI
import UIKit

/**
 * Bubbles (2026-11-25, canvas "Bubble AI, bubbles" v20; web: components/Bubble.tsx and bubble.css).
 * Every agent is a clear bubble with a rainbow rim and highlights, tinted with its own colour, and
 * two eyes (no mouth) that blink, glance around and look toward your finger while you touch the
 * screen. Light mode keeps the glass thin; dark mode frosts it in the agent's colour, lifted
 * towards white, with dark eyes. Moods follow the web: idle wobbles, working bobs and sends up tiny
 * bubbles, needs you hops with an orange dot, offline is drowsy. Reduce Motion stills everything.
 */
enum BubbleForm: String, CaseIterable, Identifiable {
  case round, squircle, egg, drop, blob, capsule
  var id: String { rawValue }
  var name: String { rawValue.capitalized }

  /** A look's shape: looks saved before bubbles have none and are round. */
  init(_ look: GhostLook?) { self = look?.bubble.flatMap(BubbleForm.init(rawValue:)) ?? .round }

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
    case .squircle: [Self.P(2, 2, 96, 96, .all(0.4))]
    case .egg: [Self.P(7, 0, 86, 100, Radii(x: [0.5, 0.5, 0.5, 0.5], y: [0.58, 0.58, 0.42, 0.42]))]
    case .drop: [Self.P(10, 14, 80, 80, Radii(x: [0.5, 0, 0.5, 0.5], y: [0.5, 0, 0.5, 0.5]), -45)]
    case .blob: [Self.P(0, 4, 100, 92, Self.blobRadii)]
    case .capsule: [Self.P(0, 16, 100, 70, .pill)]
    }
  }

  /**
   * This shape's own face layout at 24, 52 and 150pt (web: bubbleFace.ts FACE_FIT): where the face sits
   * (cx, cy), how big it is against the approved one (s), how far it leans (g) and keeps its roll (gr),
   * the gap in front of the rim's inner edge it was fitted with, and how far an eye's middle may go from the
   * face's middle (reach). Fitted from the outlines above and eased between the sizes (`fit(size:)`).
   */
  var faceFits: [BubbleFace.Fit] {
    func F(_ cx: Double, _ cy: Double, _ s: Double, _ g: Double, _ gr: Double, _ gap: Double, _ reach: Double) -> BubbleFace.Fit {
      BubbleFace.Fit(cx: cx, cy: cy, s: s, g: g, gr: gr, gap: gap, reach: reach)
    }
    return switch self {
    case .round: [F(0.5, 0.52, 1, 0.4, 1, 0.08, 0.284), F(0.5, 0.52, 1, 0.5, 1, 0.08, 0.312), F(0.5, 0.52, 1, 0.5, 1, 0.08, 0.312)]
    case .squircle: [F(0.5, 0.52, 1, 0.6, 0, 0.08, 0.315), F(0.5, 0.54, 1, 0.7, 0, 0.08, 0.34), F(0.5, 0.52, 1, 0.7, 1, 0.08, 0.364)]
    case .egg: [F(0.5, 0.56, 1, 0.4, 0.5, 0.06, 0.276), F(0.5, 0.56, 1, 0.4, 0.5, 0.08, 0.276), F(0.5, 0.56, 1, 0.4, 1, 0.08, 0.284)]
    case .drop: [F(0.5, 0.55, 1, 0.25, 1, 0.05, 0.24), F(0.5, 0.55, 1, 0.25, 1, 0.07, 0.24), F(0.5, 0.55, 1, 0.4, 1, 0.04, 0.284)]
    case .blob: [F(0.48, 0.5, 1, 0.4, 1, 0.08, 0.284), F(0.48, 0.5, 1, 0.5, 1, 0.08, 0.312), F(0.48, 0.5, 1, 0.6, 1, 0.08, 0.339)]
    case .capsule: [F(0.5, 0.52, 1, 0.25, 0, 0.04, 0.223), F(0.5, 0.52, 1, 0.25, 0, 0.06, 0.223), F(0.5, 0.52, 1, 0.4, 0, 0.04, 0.263)]
    }
  }
  /** the layout at this size, eased between the fitted sizes (web: faceFit) */
  func fit(size: CGFloat) -> BubbleFace.Fit {
    let f = faceFits, at = BubbleFace.fitAt
    if size <= at[0] { return f[0] }
    if size >= at[2] { return f[2] }
    let i = size < at[1] ? 0 : 1
    let t = Double((size - at[i]) / (at[i + 1] - at[i]))
    func m(_ k: KeyPath<BubbleFace.Fit, Double>) -> Double { f[i][keyPath: k] + (f[i + 1][keyPath: k] - f[i][keyPath: k]) * t }
    return BubbleFace.Fit(cx: m(\.cx), cy: m(\.cy), s: m(\.s), g: m(\.g), gr: m(\.gr), gap: m(\.gap), reach: m(\.reach))
  }

  /** round and blob shapes breathe: their edge never sits still */
  var morphs: Bool { self == .round || self == .blob }

  static let blobRadii = Radii(x: [0.58, 0.42, 0.54, 0.46], y: [0.46, 0.58, 0.42, 0.54])
  static let morph33 = Radii(x: [0.54, 0.46, 0.52, 0.48], y: [0.47, 0.54, 0.46, 0.53])
  static let morph66 = Radii(x: [0.47, 0.53, 0.46, 0.54], y: [0.53, 0.47, 0.54, 0.46])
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
  static func color(_ look: GhostLook?, seed: String) -> String {
    let candidates = [look?.color, look?.color2].compactMap { $0?.lowercased() }.filter { rgb($0) != nil }
    func chroma(_ c: String) -> Double { let v = rgb(c)!; return v.max()! - v.min()! }
    func light(_ c: String) -> Double { let v = rgb(c)!; return (v[0] * 0.299 + v[1] * 0.587 + v[2] * 0.114) / 255 }
    if let best = candidates.sorted(by: { chroma($0) > chroma($1) }).first {
      if chroma(best) >= 40 && light(best) > 0.2 { return best }
      if chroma(best) < 40 && light(best) < 0.55 { return best }
    }
    let key = seed.isEmpty ? (look?.color ?? "agent") : seed
    return all[hash(key.isEmpty ? "agent" : key) % all.count].hex
  }
}

/**
 * Where a finger is on the screen right now, for the bubbles' eyes. A recognizer on the window
 * watches touches without taking them, so every button, list and gesture works as before.
 */
final class BubbleTouch: UIGestureRecognizer, UIGestureRecognizerDelegate {
  nonisolated(unsafe) static var point: CGPoint?
  /** posted when a finger lands, with its window position: a tap on a bubble makes it face the screen and blink */
  static let began = Notification.Name("BubbleTouchBegan")
  private static var installed = Set<ObjectIdentifier>()

  /** Adds the watcher to every window of the app once. */
  @MainActor static func install() {
    for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
      for window in scene.windows where !installed.contains(ObjectIdentifier(window)) {
        installed.insert(ObjectIdentifier(window))
        let r = BubbleTouch(target: nil, action: nil)
        r.cancelsTouchesInView = false
        r.delaysTouchesBegan = false
        r.delaysTouchesEnded = false
        r.delegate = r
        window.addGestureRecognizer(r)
      }
    }
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    Self.point = touches.first?.location(in: nil)
    if let p = Self.point { NotificationCenter.default.post(name: Self.began, object: NSValue(cgPoint: p)) }
  }
  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) { Self.point = touches.first?.location(in: nil) }
  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { Self.point = nil; state = .failed }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { Self.point = nil; state = .failed }
  override func reset() { Self.point = nil }
  func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}

/**
 * One bubble's motion between frames (eased pose, where the finger was, blinks, the idle clock).
 * Mutated while it draws, like the web's per-bubble state in bubbleLoop.ts.
 */
final class BubbleLive {
  /** its own face: rest, glance, blink (BubbleFace), and the last pose drawn */
  var face = BubbleFace.State(now: Date().timeIntervalSinceReferenceDate * 1000)
  /** a sequence or the dots drove the pose: the next idle frame starts from where it left off */
  var seed = true
  var frame: CGRect = .zero
  var pose = BubblePose.rest
  var cx = 0.0, cy = 0.0, hold = 0.0, grow = 0.0
  var last: TimeInterval = 0
  /** when the finger was last on the screen, and where */
  var touchAt: TimeInterval = -1e9
  var touch: CGPoint = .zero
  /** its own idle clock starts somewhere random, so a screen of bubbles never moves in step */
  let idleOffset = Double.random(in: 0..<BubbleMath.idleTotal)
  var nextBlink = BubbleMath.nextBlinkIn()
  var lastBlink = -9.0
  /** when the plain working mood (no sequence) came or went, for the shrink into dots and back */
  var workingSince: TimeInterval = -1e9
  var workingUntil: TimeInterval = -1e9
}

/** What a bubble looks like this frame: its face's turn, the body's hop and squash, the dots, the eyes. */
struct BubbleFrame {
  var pose = BubblePose.rest
  /** extra spin on top of the pose (degrees): a poke's spin */
  var yawAdd = 0.0
  var scaleX: CGFloat = 1, scaleY: CGFloat = 1
  /** how high it is off the ground, in points, and how far it leans toward the finger */
  var lift: CGFloat = 0
  var shift: CGPoint = .zero
  /** the working look: pop, the three dots, re-forming (BubbleFx); nil: the bubble as it is */
  var fx: BubbleFx?
  var blink = 0.0
  var happy = false
  /** eyes a little bigger while a finger is on it */
  var grow = 0.0

  static func still(_ pose: BubblePose) -> BubbleFrame { BubbleFrame(pose: pose) }
}

/** Draws one bubble at a moment in time. Shared by `GhostView` and the Look editor's shape picker. */
struct BubblePainter {
  var shape: BubbleForm
  var color: String
  var mood: GhostMood
  var size: CGFloat
  var dark: Bool
  var frame = BubbleFrame.still(.rest)
  /** the colour behind the bubble, for the ring around the orange dot */
  var ground: Color
  /** eyes, mouth and idle motion picked in Look (`BubbleWorn`); plain for looks saved before them */
  var worn = BubbleWorn.plain

  /** One eye's width and height in points for a mood. */
  static func eyeSize(_ mood: GhostMood, size s: CGFloat) -> CGSize {
    let height: CGFloat
    switch mood {
    case .waiting: height = 0.21
    case .listening: height = 0.20
    case .asleep: height = 0.12
    default: height = 0.17
    }
    return CGSize(width: s * 0.11, height: s * height)
  }

  private static let rimHex = ["#ff7cc4", "#7fb0ff", "#6fe8c0", "#ffe27a", "#ff9c80", "#bf86ff", "#ff7cc4"]
  /** the rainbow rim leaned towards the bubble's own colour, so a warm bubble's edge doesn't mix green and blue into brown */
  private var rim: [Color] {
    let own = GhostColor.rgb(GhostColor.safe(color, fallback: "#a59bff"))
    return Self.rimHex.map { hex in
      let v = zip(GhostColor.rgb(hex), own).map { ($0 * 0.55 + $1 * 0.45) / 255 }
      return Color(red: v[0], green: v[1], blue: v[2])
    }
  }
  /** (2026-12-15: the glass never rolls; the face's own roll is in its 3D turn, BubbleFace) */
  private var bodyRolls: Bool { false }
  private var face: BubbleMath.Face {
    BubbleMath.projectFace(yaw: frame.pose.yaw + frame.yawAdd, pitch: frame.pose.pitch, roll: bodyRolls ? 0 : frame.pose.roll)
  }

  /** the face the wear follows: the pose leaned the way this shape's eyes are */
  private var wearFace: BubbleMath.Face {
    let fit = shape.fit(size: size)
    let gp = BubbleFace.gainPose(g: fit.g, gr: fit.gr, yaw: frame.pose.yaw + frame.yawAdd, pitch: frame.pose.pitch, roll: bodyRolls ? 0 : frame.pose.roll)
    return BubbleMath.projectFace(yaw: gp.yaw, pitch: gp.pitch, roll: gp.roll)
  }

  func draw(_ ctx: GraphicsContext) {
    let s = size
    let f = face
    var body = ctx
    // the working look scales about the bubble's middle, where the dots are; otherwise it turns, hops and squashes about 50% across, 60% down
    let fx = frame.fx
    let oy: CGFloat = fx == nil ? 0.6 : 0.5
    body.opacity = fx?.body ?? 1
    body.translateBy(x: s * 0.5 + frame.shift.x, y: s * oy + frame.shift.y - frame.lift)
    if bodyRolls { body.rotate(by: .degrees(frame.pose.roll)) }
    body.scaleBy(x: frame.scaleX * CGFloat(fx?.sx ?? 1), y: frame.scaleY * CGFloat(fx?.sy ?? 1))
    body.translateBy(x: -s * 0.5, y: -s * oy)
    if (fx?.body ?? 1) > 0.001 {
      for part in shape.parts { drawPart(part, body, face: f) }
      drawEyes(body, face: f)
      // the mouth is drawn in the body's own box, so it hops and turns with it
      drawWear(body, face: wearFace)
    }
    GlassDot.drawDots(ctx, size: s, color: color, dots: fx?.dots)
    drawFlag(ctx)
  }

  // MARK: the glass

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

  private func drawPart(_ part: BubbleForm.Part, _ ctx: GraphicsContext, face f: BubbleMath.Face) {
    let s = size
    let box = CGRect(x: part.rect.minX * s, y: part.rect.minY * s, width: part.rect.width * s, height: part.rect.height * s)
    var local = ctx
    if part.rotation != 0 {
      local.translateBy(x: box.midX, y: box.midY)
      local.rotate(by: .degrees(part.rotation))
      local.translateBy(x: -box.midX, y: -box.midY)
    }
    let outline = Self.path(box, part.radii)
    let base = Color(hex: color)
    // dark: lifted further towards white, so a warm colour reads as peach on black instead of brown
    let tint = dark ? Self.mixWhite(color, 0.5) : base
    // light: 8% in the middle, 16%, 36% at the edge; dark: frosted 56%, 60%, 68%
    let (core, mid, edge): (Double, Double, Double) = dark ? (0.62, 0.68, 0.78) : (0.08, 0.16, 0.36)
    let asleep = mood == .asleep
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

  // MARK: the face

  /**
   * The eyes on the turned face: each slides to where the sphere puts it, squeezes toward the edge,
   * tilts with it and fades round the back. Happy (a reply landed): bold arches, 1.9× as wide.
   */
  private func drawEyes(_ ctx: GraphicsContext, face f: BubbleMath.Face) {
    let s = size
    // how open a mood's eyes are against plain ones (web --bub-ek)
    let ek: CGFloat
    switch mood {
    case .waiting: ek = 1.2
    case .listening: ek = 1.15
    case .asleep: ek = 0.7
    default: ek = 1
    }
    let eye = ink
    let fit = shape.fit(size: s)
    let fx = CGFloat(fit.cx - 0.5) * s, fy = CGFloat(fit.cy - 0.5) * s
    let fr = CGFloat(BubbleFace.radius)
    // the layout's own size: the pills, their spacing, happy eyes and arcs all scale together (the wear scales the same way)
    let kf = CGFloat(fit.s)
    let blink = CGFloat(frame.blink)
    let grow = CGFloat(frame.grow)
    let eyeFade = frame.fx?.eye ?? 1
    let gp = BubbleFace.gainPose(g: fit.g, gr: fit.gr, yaw: frame.pose.yaw + frame.yawAdd, pitch: frame.pose.pitch, roll: frame.pose.roll)
    let look = BubbleFace.poseToLook(yaw: gp.yaw, pitch: gp.pitch, roll: gp.roll)
    // pills 12.7% wide and 27.6% tall of the bubble (0.259 and 0.564 of the glass's radius)
    let w0 = s * fr * kf * CGFloat(BubbleFace.w), h0 = s * fr * kf * CGFloat(BubbleFace.l) * ek
    let open = frame.happy || worn.eyes == "happy" ? 1 : BubbleFace.open(forBlink: Double(blink))
    let pills = BubbleFace.pillEyes(lx: look.lx, ly: look.ly, tw: look.tw, open: open, lz: look.lz)
    for (i, e) in pills.enumerated() {
      let op = BubbleFace.opacity(e.z) * eyeFade
      guard op > 0.001 else { continue }
      var c = ctx
      c.opacity *= op
      let mid = BubbleFace.reachClamp(e.x * BubbleFace.radius, e.y * BubbleFace.radius, fit.reach)
      c.translateBy(x: 0.5 * s + CGFloat(mid.x) * kf * s + fx, y: 0.5 * s + CGFloat(mid.y) * kf * s + fy)
      let ws = CGFloat(hypot(e.a, e.b)), hs = CGFloat(hypot(e.c, e.d))
      c.rotate(by: .radians(atan2(e.b, e.a)))
      if frame.happy {
        // big happy eyes: a bold arch (∩), wider than an open eye, as thick as most of one
        let base = s * 0.11 * kf * (1 + 0.1 * grow)
        let ew = base * 1.9 * ws, eh = base * 1.15 * hs * (1 - 0.5 * blink)
        let t = max(1.5, base * 0.72)
        let oy = eh * 0.15 + eh / 2 // the arch's base line, below the eye's centre
        var arch = Path(ellipseIn: CGRect(x: -ew / 2, y: oy - eh, width: ew, height: eh * 2))
        let irx = ew / 2 - t, iry = eh - t
        if irx > 0, iry > 0 { arch.addPath(Path(ellipseIn: CGRect(x: -irx, y: oy - iry, width: irx * 2, height: iry * 2))) }
        var top = c
        top.clip(to: Path(CGRect(x: -ew, y: oy - eh * 2, width: ew * 2, height: eh * 2)))
        top.fill(arch, with: .color(eye), style: FillStyle(eoFill: true))
        continue
      }
      if worn.eyes == "happy" || (worn.eyes == "wink" && i == 1) {
        // a closed, happy arc (web: 13% wide, 9% tall)
        let k = s * 0.013 * kf
        var arc = Path()
        arc.move(to: CGPoint(x: -3.8 * k * ws, y: 2 * k * hs))
        arc.addQuadCurve(to: CGPoint(x: 3.8 * k * ws, y: 2 * k * hs), control: CGPoint(x: 0, y: -4.2 * k * hs))
        c.stroke(arc, with: .color(eye), style: StrokeStyle(lineWidth: 1.8 * k, lineCap: .round))
        continue
      }
      // the pill, drawn in its own axes and carried by the sphere's matrix (the blink is in c and d)
      c.rotate(by: .radians(-atan2(e.b, e.a)))
      c.concatenate(CGAffineTransform(a: e.a, b: e.b, c: e.c, d: e.d, tx: 0, ty: 0))
      let r = CGRect(x: -w0 / 2, y: -h0 / 2, width: w0, height: h0)
      let pill = Path(roundedRect: r, cornerRadius: w0 / 2)
      c.fill(pill, with: .color(eye))
    }
  }

  // MARK: the dot and the tiny rising bubbles

  private func drawFlag(_ ctx: GraphicsContext) {
    guard mood == .waiting || mood == .error else { return }
    let s = size
    let d = max(7, s * 0.26)
    let r = CGRect(x: s * 1.03 - d, y: -s * 0.03, width: d, height: d)
    ctx.fill(Path(ellipseIn: r.insetBy(dx: -2, dy: -2)), with: .color(ground))
    ctx.fill(Path(ellipseIn: r), with: .color(mood == .error ? Color(hex: "#ff453a") : Color(hex: "#ff9f0a")))
  }

}

#Preview("Bubbles") {
  ScrollView {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 90))]) {
      ForEach(BubbleForm.allCases) { shape in
        VStack {
          GhostView(look: GhostLook(color: "#a59bff", bubble: shape.rawValue), seed: shape.rawValue, size: 70)
          Text(shape.name).font(.caption)
        }
      }
      ForEach(GhostMood.allCases, id: \.self) { mood in
        VStack {
          GhostView(look: GhostLook(color: "#6cc4ff"), seed: "n", size: 70, mood: mood)
          Text(mood.rawValue).font(.caption)
        }
      }
    }.padding()
  }
}

extension Color {
  /** "#rrggbb" for a picked colour. */
  var hexString: String {
    var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
    UIColor(self).getRed(&r, green: &g, blue: &b, alpha: &a)
    func c(_ v: CGFloat) -> String { String(format: "%02x", Int((min(1, max(0, v)) * 255).rounded())) }
    return "#" + c(r) + c(g) + c(b)
  }
}

/** Small clear bubbles drifting up behind a big one (Look, web BubbleField). Still with Reduce Motion. */
struct BubbleField: View {
  var count = 14
  var maxSize: CGFloat = 10
  @ReduceMotion private var reduceMotion
  @Environment(\.colorScheme) private var colorScheme

  private struct Drop { var left, size, duration, delay, opacity, sway: Double }
  private var drops: [Drop] {
    var seed: Int64 = 11
    func rnd() -> Double { seed = (seed * 16807) % 2_147_483_647; return Double(seed - 1) / 2_147_483_646 }
    return (0..<count).map { _ in
      let duration = 9 + rnd() * 9
      return Drop(left: 0.02 + rnd() * 0.96, size: 4 + pow(rnd(), 2) * Double(maxSize), duration: duration, delay: -rnd() * duration, opacity: 0.35 + rnd() * 0.5, sway: 2.5 + rnd() * 3)
    }
  }

  var body: some View {
    if reduceMotion { Color.clear } else {
      let all = drops
      let edge: Color = colorScheme == .dark ? .white.opacity(0.55) : Color(hex: "#1c1c1c").opacity(0.16)
      TimelineView(.animation(minimumInterval: 1.0 / 30)) { tl in
        Canvas { ctx, size in
          let t = tl.date.timeIntervalSinceReferenceDate
          for d in all {
            let p = ((t - d.delay) / d.duration).truncatingRemainder(dividingBy: 1)
            let alpha = p < 0.12 ? p / 0.12 : p > 0.82 ? (1 - p) / 0.18 : 1
            let sway = sin((t / d.sway) * .pi) * 8
            let r = CGRect(x: d.left * size.width + sway, y: size.height + 20 - p * (size.height + 100), width: d.size, height: d.size)
            var c = ctx
            c.opacity = alpha * d.opacity
            c.stroke(Path(ellipseIn: r), with: .color(edge), lineWidth: 1)
            c.fill(Path(ellipseIn: CGRect(x: r.minX + r.width * 0.2, y: r.minY + r.height * 0.18, width: r.width * 0.28, height: r.height * 0.28)), with: .color(.white.opacity(0.95)))
          }
        }
      }
      .allowsHitTesting(false).accessibilityHidden(true)
    }
  }
}

// MARK: what a bubble wears (web: BubbleParts.tsx, bubbleParts() in Bubble.tsx)

/**
 * A look's eyes, mouth and idle motion. Looks saved before these came back (no `parts`) get plain
 * eyes and no mouth, so they draw exactly as before. Eye styles that are gone (Big, Sparkle) are plain.
 */
struct BubbleWorn: Equatable {
  var eyes = "dots"
  var mouth = "none"
  var motion = "float"
  static let plain = BubbleWorn()

  init() {}
  init(_ look: GhostLook?) {
    guard let look, look.parts == true else { return }
    func pick(_ v: String?, _ fallback: String) -> String { v.flatMap { $0.isEmpty ? nil : $0 } ?? fallback }
    let style = pick(look.eyes, "dots")
    eyes = GhostLook.eyeStyles.contains(style) ? style : "dots"
    mouth = pick(look.mouth, "none")
    motion = pick(look.motion, "float")
  }

  /** A mouth needs some size to read; tiny bubbles keep just their eyes. */
  func sized(_ size: CGFloat) -> BubbleWorn {
    var w = self
    if size < 24 { w.mouth = "none" }
    return w
  }
}

extension BubblePainter {
  /** the eyes' ink, also used for the mouth */
  var ink: Color { dark ? Color(hex: "#141414") : Color(hex: "#1c1c1c") }

  private static func E(_ cx: CGFloat, _ cy: CGFloat, _ rx: CGFloat, _ ry: CGFloat) -> Path {
    Path(ellipseIn: CGRect(x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2))
  }
  private static func poly(_ pts: [(CGFloat, CGFloat)]) -> Path {
    var p = Path()
    p.addLines(pts.map { CGPoint(x: $0.0, y: $0.1) })
    p.closeSubpath()
    return p
  }
  private static func quad(_ x0: CGFloat, _ y0: CGFloat, _ cx: CGFloat, _ cy: CGFloat, _ x1: CGFloat, _ y1: CGFloat) -> Path {
    var p = Path()
    p.move(to: CGPoint(x: x0, y: y0))
    p.addQuadCurve(to: CGPoint(x: x1, y: y1), control: CGPoint(x: cx, y: cy))
    return p
  }
  private static func line(_ w: CGFloat) -> StrokeStyle {
    StrokeStyle(lineWidth: w, lineCap: .round, lineJoin: .round)
  }

  /** The mouth, in the face; `body` is the body's context in points. */
  func drawWear(_ body: GraphicsContext, face f: BubbleMath.Face) {
    guard worn.mouth != "none" else { return }
    var u = body
    u.scaleBy(x: size / 100, y: size / 100)
    var face = u
    let fit = shape.fit(size: size)
    face.translateBy(x: (fit.cx - 0.5) * 100 + 50, y: (fit.cy - 0.5) * 100 + 50)
    face.scaleBy(x: CGFloat(fit.s), y: CGFloat(fit.s))
    face.translateBy(x: -50, y: -50)
    // the mouth goes where the eyes went (the same matrix as the web's .bub-fw)
    let m = f.wear
    face.concatenate(CGAffineTransform(a: m.a, b: m.b, c: m.c, d: m.d, tx: m.tx * 100, ty: m.ty * 100))
    face.opacity *= f.wearOpacity
    drawMouth(face)
  }

  private func drawMouth(_ c: GraphicsContext) {
    let x: CGFloat = 50, y: CGFloat = 62
    let pink = Color(hex: "#ff7a93")
    switch worn.mouth {
    case "smile":
      c.stroke(Self.quad(x - 5.5, y, x, y + 5, x + 5.5, y), with: .color(ink), style: Self.line(2.6))
    case "open":
      c.fill(Self.E(x, y + 1.5, 4, 4.6), with: .color(ink))
      c.fill(Self.E(x, y + 4, 2.6, 1.5), with: .color(pink))
    case "cat":
      var p = Self.quad(x - 6.5, y, x - 3.25, y + 4.2, x, y)
      p.addQuadCurve(to: CGPoint(x: x + 6.5, y: y), control: CGPoint(x: x + 3.25, y: y + 4.2))
      c.stroke(p, with: .color(ink), style: Self.line(2.6))
    case "fangs":
      c.stroke(Self.quad(x - 6.5, y, x, y + 5, x + 6.5, y), with: .color(ink), style: Self.line(2.6))
      var teeth = Self.poly([(x - 4.2, y + 2), (x - 2.7, y + 5.6), (x - 1.2, y + 2.5)])
      teeth.addPath(Self.poly([(x + 1.2, y + 2.3), (x + 2.7, y + 5.4), (x + 4.2, y + 1.8)]))
      c.fill(teeth, with: .color(.white))
    case "tongue":
      c.stroke(Self.quad(x - 5.5, y, x, y + 4.6, x + 5.5, y), with: .color(ink), style: Self.line(2.6))
      var t = Self.quad(x + 0.4, y + 2, x + 0.4, y + 7, x + 3.8, y + 7)
      t.addQuadCurve(to: CGPoint(x: x + 6.6, y: y + 1), control: CGPoint(x: x + 7.2, y: y + 7))
      t.closeSubpath()
      c.fill(t, with: .color(pink))
    default: break
    }
  }
}

#Preview("Worn") {
  let looks: [(String, String, String)] = [
    ("dots", "smile", "bounce"), ("dots", "cat", "sway"), ("happy", "open", "still"), ("wink", "tongue", "float"),
    ("dots", "fangs", "float"), ("dots", "none", "float"),
  ]
  ScrollView {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 90))]) {
      ForEach(Array(looks.enumerated()), id: \.offset) { i, l in
        GhostView(look: GhostLook(color: "#6cc4ff", eyes: l.0, mouth: l.1, motion: l.2,
                                  bubble: BubbleForm.allCases[i % BubbleForm.allCases.count].rawValue, parts: true),
                  seed: "w\(i)", size: 80)
      }
    }.padding()
  }
}
