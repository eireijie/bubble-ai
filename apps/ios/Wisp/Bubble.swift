import SwiftUI
import UIKit

/**
 * Bubbles (2026-11-25, canvas "Bubble AI, bubbles" v20; web: components/Bubble.tsx and bubble.css).
 * Every agent is a clear bubble with a rainbow rim and highlights, tinted with its own colour, and
 * two eyes that blink, glance around and look toward your finger while you touch the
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
  /** its own face: still at rest, plays the idle clips when big or tapped (BubbleFace), and the last pose drawn */
  var face = BubbleFace.State(now: Date().timeIntervalSinceReferenceDate * 1000)
  /** a sequence or the working rig drove the pose: the next idle frame starts from where it left off */
  var seed = true
  var frame: CGRect = .zero
  var pose = BubblePose.rest
  var last: TimeInterval = 0
  /** the working rig (made when it first works; BubbleRig), and the face it holds of its own (listening: calm, asleep: sleepy) */
  var rig: BubbleRig?
  var held = BubbleExpr.FaceMotion()
  /** until when the surprise of waking up lasts (s) */
  var wakeUntil: TimeInterval = 0
  /** the still picture of a look (Reduce Motion), kept for the state it is of */
  var still: (state: BubbleState, size: CGFloat, out: BubbleRigOut)?

  /** the end state of a look, with no morph and no motion (Reduce Motion) */
  func settled(_ state: BubbleState, size: CGFloat) -> BubbleRigOut {
    if let s = still, s.state == state, s.size == size { return s.out }
    let rig = BubbleRig(size: size, seed: 1, still: true)
    rig.begin(.rest)
    rig.setState(state)
    let out = rig.settle()
    still = (state, size, out)
    return out
  }
}

/** What a bubble looks like this frame: its face's turn, the body's hop and squash, the working look, the eyes. */
struct BubbleFrame {
  var pose = BubblePose.rest
  /** extra spin on top of the pose (degrees): a poke's spin */
  var yawAdd = 0.0
  var scaleX: CGFloat = 1, scaleY: CGFloat = 1
  /** how high it is off the ground, in points, and how far it leans toward the finger */
  var lift: CGFloat = 0
  var shift: CGPoint = .zero
  var blink = 0.0
  var happy = false
  /** eyes a little bigger while a finger is on it */
  var grow = 0.0
  /** the face (or one turning into another, BubbleExpr); nil: the worn eyes */
  var expr: BubbleExpr.Mix?
  /** the working look: the rig's frame (BubbleRig); nil: the bubble as it is */
  var work: BubbleRigOut?
  /** the active avatar's pop (scale and opacity) */
  var pop: (s: Double, op: Double)?

  static func still(_ pose: BubblePose) -> BubbleFrame { BubbleFrame(pose: pose) }

  /**
   * Where the body goes (web: paint in bubbleLoop.ts): the clip puts it, the morph makes it small, the whole group zooms about
   * the middle. `k` its scale, `sx`/`sy` with the squash, `px`/`py` its move (pt), `op` its opacity, `oy` the height it
   * scales about (a fraction of the bubble), `rot` its turn (degrees).
   */
  func body(_ size: CGFloat) -> (k: Double, sx: CGFloat, sy: CGFloat, px: CGFloat, py: CGFloat, op: Double, oy: CGFloat, rot: Double) {
    let R = Double(size) / 2
    let w = work, m = work?.morph
    let k = (m.map { $0.scale * $0.zoom } ?? 1) * (w?.zoom ?? 1) * (pop?.s ?? 1)
    let sx = scaleX * CGFloat((w?.squash.x ?? 1) * k), sy = scaleY * CGFloat((w?.squash.y ?? 1) * k)
    let px = (w.map { $0.pos.x * R } ?? 0) + (m.map { $0.dx * $0.zoom * R } ?? 0)
    let py = (w.map { -$0.pos.y * R } ?? 0) + (m.map { $0.dy * $0.zoom * R } ?? 0)
    let op = (pop?.op ?? 1) * (m?.opacity ?? 1)
    let anchor = w != nil && m == nil ? w!.anchor : 0
    return (k, sx, sy, CGFloat(px), CGFloat(py), op, CGFloat(0.5 - anchor * 0.5), m?.rot ?? 0)
  }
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
  /** eyes and idle motion picked in Look (`BubbleWorn`); plain for looks saved before them */
  var worn = BubbleWorn.plain

  private static let rimHex = ["#ff7cc4", "#7fb0ff", "#6fe8c0", "#ffe27a", "#ff9c80", "#bf86ff", "#ff7cc4"]
  /** the rainbow rim leaned towards the bubble's own colour, so a warm bubble's edge doesn't mix green and blue into brown */
  private var rim: [Color] {
    let own = GhostColor.rgb(GhostColor.safe(color, fallback: "#a59bff"))
    return Self.rimHex.map { hex in
      let v = zip(GhostColor.rgb(hex), own).map { ($0 * 0.55 + $1 * 0.45) / 255 }
      return Color(red: v[0], green: v[1], blue: v[2])
    }
  }
  private var face: BubbleMath.Face {
    BubbleMath.glassFor(yaw: frame.pose.yaw + frame.yawAdd, pitch: frame.pose.pitch)
  }

  func draw(_ ctx: GraphicsContext) {
    let s = size
    let f = face
    var body = ctx
    // the body: where the clip puts it, how small the morph makes it; it turns and squashes about its middle (a done clip about its bottom edge)
    let b = frame.body(s)
    let m = frame.work?.morph
    // a body that is not a ball turns into a plain dot as it shrinks: the shaped one fades out and the dot takes over
    let ball = shape == .round
    let shaped = m != nil && !ball ? 1 - m!.round : 1
    let oy = b.oy
    body.opacity = b.op * shaped
    body.translateBy(x: s * 0.5 + frame.shift.x + b.px, y: s * oy + frame.shift.y - frame.lift + b.py)
    if b.rot != 0 { body.rotate(by: .degrees(b.rot)) }
    body.scaleBy(x: b.sx, y: b.sy)
    body.translateBy(x: -s * 0.5, y: -s * oy)
    if body.opacity > 0.001 {
      for part in shape.parts { drawPart(part, body, face: f) }
      // the face shows while the morph is less than half in, fading out as the body shrinks (no turn hides it)
      if m?.face ?? true {
        var eyes = body
        eyes.opacity *= m?.faceOp ?? 1
        drawEyes(eyes)
      }
    }
    let dot = m != nil && !ball ? m!.opacity * m!.round * (frame.pop?.op ?? 1) : 0
    BubbleParts.draw(ctx, core: m, size: s, color: color, dark: dark, bodyDot: dot, bodyScale: b.k)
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
   * The eyes, each laid on this shape's own surface and turned with the body (BubbleEyes), clipped to the body so
   * nothing of an eye is ever drawn outside the bubble. Happy (a reply landed) and the happy and wink styles are arches.
   */
  private func drawEyes(_ ctx: GraphicsContext) {
    let s = size
    let mode: BubbleEyes.Mode = frame.happy || worn.eyes == "happy" ? .happy : worn.eyes == "wink" ? .wink : .open
    // the face (BubbleExpr), unless it is the plain one and the look wears happy or wink eyes
    let expr = frame.expr.flatMap { $0.plain && mode != .open ? nil : $0 }
    // slid off the rim if the turn would put an eye on it (BubbleRim); a spin goes on after, the clip at the rim catches it
    var c = ctx
    var clip = Path()
    clip.addLines(BubbleRim.eyeClip(shape, s, spin: frame.yawAdd).map { CGPoint(x: $0.x * s, y: $0.y * s) })
    clip.closeSubpath()
    c.clip(to: clip)
    for o in BubbleRim.placed(shape, s, frame.pose, spin: frame.yawAdd, blink: frame.blink, mode: mode, expr: expr) {
      guard let o else { continue }
      var p = Path()
      p.addLines(o.map { CGPoint(x: $0.x * s, y: $0.y * s) })
      p.closeSubpath()
      c.fill(p, with: .color(ink))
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
 * A look's eyes and idle motion. Looks saved before these came back (no `parts`) get plain eyes, so they draw
 * exactly as before. Eye styles that are gone (Big, Sparkle) are plain.
 */
struct BubbleWorn: Equatable {
  var eyes = "dots"
  var motion = "float"
  static let plain = BubbleWorn()

  init() {}
  init(_ look: GhostLook?) {
    guard let look, look.parts == true else { return }
    func pick(_ v: String?, _ fallback: String) -> String { v.flatMap { $0.isEmpty ? nil : $0 } ?? fallback }
    let style = pick(look.eyes, "dots")
    eyes = GhostLook.eyeStyles.contains(style) ? style : "dots"
    motion = pick(look.motion, "float")
  }

  /** kept so callers need not change: nothing about the look depends on size any more */
  func sized(_ size: CGFloat) -> BubbleWorn { self }
}

extension BubblePainter {
  /** the eyes' ink */
  var ink: Color { dark ? Color(hex: "#141414") : Color(hex: "#1c1c1c") }
}

#Preview("Worn") {
  let looks: [(String, String)] = [("dots", "bounce"), ("dots", "sway"), ("happy", "still"), ("wink", "float"), ("dots", "float"), ("dots", "float")]
  ScrollView {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 90))]) {
      ForEach(Array(looks.enumerated()), id: \.offset) { i, l in
        GhostView(look: GhostLook(color: "#6cc4ff", eyes: l.0, motion: l.1,
                                  bubble: BubbleForm.allCases[i % BubbleForm.allCases.count].rawValue, parts: true),
                  seed: "w\(i)", size: 80)
      }
    }.padding()
  }
}
