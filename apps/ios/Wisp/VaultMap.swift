import SwiftUI

/** What a place looks like on the map: its colour and, for people and agents, its face. */
struct VaultPlaceFace {
  var color: Color
  var agent: Agent?
}

/**
 * Everyone's notes as one picture: a soft round place for each, its face in the middle, notes as small
 * dots. Drag to move, pinch to zoom, tap a face for only its notes, tap a dot to open it. The picture is
 * only drawn when something changes; the list in the sheet says the same to people who can't see it.
 */
struct VaultMapView: View {
  var model: VaultMapModel
  /** goes up each time the notes are laid out again */
  var version: Int
  var faces: [String: VaultPlaceFace]
  /** the place whose notes are the only ones shown */
  var picked: String?
  /** the part of the screen nothing covers: how far down it starts, and how tall it is */
  var coverTop: CGFloat
  var shows: CGFloat
  /** goes up to bring everything back into view */
  var fitAll: Int
  var onPick: (String?) -> Void
  var onOpen: (String) -> Void

  @Environment(\.colorScheme) private var scheme
  @State private var camera = GraphCamera()
  @State private var fitted = GraphCamera()
  @State private var size: CGSize = .zero
  @State private var lastPan: CGSize = .zero
  @State private var lastMagnification: CGFloat = 1
  @State private var widths = NameWidths()

  private var visible: CGRect { CGRect(x: 0, y: coverTop, width: size.width, height: max(80, shows)) }
  private func screen(_ p: CGPoint) -> CGPoint { CGPoint(x: size.width / 2 + camera.x + p.x * camera.k, y: size.height / 2 + camera.y + p.y * camera.k) }
  private var faceSide: CGFloat { max(30, min(50, 34 * camera.k)) }

  var body: some View {
    GeometryReader { proxy in
      ZStack(alignment: .topLeading) {
        Canvas { ctx, size in draw(&ctx, size: size) }.accessibilityHidden(true)
        // said once, at the top of what shows: an element as big as the drawing would lie under the whole
        // sheet and take the touches VoiceOver means for it
        Color.clear.frame(height: 44).offset(y: coverTop)
          .allowsHitTesting(false)
          .accessibilityElement()
          .accessibilityLabel("Everyone's notes as one map, grouped by whose they are. The list below has them all.")
          .accessibilityIdentifier("vault-map")
        ForEach(model.places) { place in face(place) }
      }
      .frame(width: proxy.size.width, height: proxy.size.height)
      .contentShape(Rectangle())
      .clipped()
      .modifier(GraphGestures(enabled: true, camera: $camera, size: proxy.size, lastPan: $lastPan, lastMagnification: $lastMagnification, onTap: tap))
      .onChange(of: proxy.size, initial: true) { _, new in size = new; refit(force: false) }
    }
    .onChange(of: version) { _, _ in refit(force: false) }
    .onChange(of: picked) { _, _ in refit(force: true) }
    .onChange(of: shows) { _, _ in refit(force: false) }
    .onChange(of: fitAll) { _, _ in refit(force: true) }
  }

  /** Frames what's picked, or everything. Left alone once someone has moved the map, unless forced. */
  private func refit(force: Bool) {
    guard size.width > 0, !model.isEmpty, force || camera == fitted else { return }
    let box = picked.flatMap { model.box(of: $0) }
    camera = VaultMapLayout.camera(box ?? model.edge, into: visible, in: size, most: box == nil ? 1.35 : 2.2, pad: box == nil ? 8 : 20)
    fitted = camera
  }

  private func count(_ key: String) -> Int { model.circle[key]?.count ?? 0 }

  @ViewBuilder private func face(_ place: VaultPlace) -> some View {
    if let circle = model.circle[place.key] {
      let at = screen(CGPoint(x: circle.x, y: circle.y)), side = faceSide
      VaultFace(place: place, agent: faces[place.key]?.agent, side: side)
        .opacity(picked == nil || picked == place.key ? 1 : 0.35)
        .overlay(alignment: .top) {
          Text(place.name).font(.system(size: 13, weight: .semibold)).foregroundStyle(picked == nil || picked == place.key ? Palette.text : Palette.faint)
            .lineLimit(1).fixedSize().offset(y: side + 3)
        }
        .frame(width: max(44, side), height: max(44, side))
        .position(at)
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(place.name), \(count(place.key)) \(count(place.key) == 1 ? "note" : "notes")")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { press(place) }
        .accessibilityHidden(!visible.contains(at))
        .accessibilityIdentifier("vault-place-\(place.key)")
    }
  }

  /** an agent's face shows only its notes; anyone else's comes closer */
  private func press(_ place: VaultPlace) {
    if place.agentId != nil { onPick(place.key) }
    else if let box = model.box(of: place.key) { camera = VaultMapLayout.camera(box, into: visible, in: size, most: 2.2, pad: 20) }
  }

  private func tap(_ point: CGPoint) {
    let side = faceSide
    for place in model.places {
      guard let c = model.circle[place.key] else { continue }
      let at = screen(CGPoint(x: c.x, y: c.y))
      // the face and the name under it
      if CGRect(x: at.x - max(22, side / 2), y: at.y - max(22, side / 2), width: max(44, side), height: max(22, side / 2) + side / 2 + 20).contains(point) {
        press(place)
        return
      }
    }
    var best: (Int, CGFloat)?
    for (i, d) in model.dots.enumerated() where picked == nil || d.place == picked {
      let p = screen(model.spot(d))
      let far = hypot(p.x - point.x, p.y - point.y)
      if far < 22, far < (best?.1 ?? .infinity) { best = (i, far) }
    }
    if let best, let path = model.dots[best.0].path { onOpen(path); return }
    let world = camera.toWorld(point, in: size)
    if let c = model.circles.first(where: { hypot(($0.x - world.x) / VaultMapLayout.wider, $0.y - world.y) <= $0.r }), let place = model.places.first(where: { $0.key == c.key }) {
      if place.key != picked { press(place) }
      return
    }
    if picked != nil { onPick(nil) }
  }

  private func draw(_ ctx: inout GraphicsContext, size: CGSize) {
    guard !model.isEmpty, size.width > 0 else { return }
    let dark = scheme == .dark, k = camera.k
    // dots stay between 2 and 4 points at rest, and grow gently as you come closer
    let grow = max(0.8, min(1.7, k.squareRoot()))
    func color(_ key: String) -> Color { faces[key]?.color ?? Palette.faint }
    func lit(_ key: String) -> Bool { picked == nil || picked == key }
    for c in model.circles {
      let at = screen(CGPoint(x: c.x, y: c.y))
      let rect = CGRect(x: at.x - c.r * VaultMapLayout.wider * k, y: at.y - c.r * k, width: c.r * 2 * VaultMapLayout.wider * k, height: c.r * 2 * k)
      ctx.fill(Path(ellipseIn: rect), with: .color(color(c.key).opacity((dark ? 0.11 : 0.16) * (lit(c.key) ? 1 : 0.45))))
    }
    let spots = model.dots.map { screen(model.spot($0)) }
    // a crowd stays a haze and not a wall
    let many = max(0.25, min(1, (160 / CGFloat(max(1, model.dots.count))).squareRoot()))
    var spokes = Path(), inner = Path(), across = Path()
    for (i, d) in model.dots.enumerated() {
      guard lit(d.place), let c = model.circle[d.place] else { continue }
      spokes.move(to: screen(CGPoint(x: c.x, y: c.y))); spokes.addLine(to: spots[i])
    }
    for (a, b) in model.links {
      let from = model.dots[a].place, to = model.dots[b].place
      guard picked == nil || from == picked || to == picked else { continue }
      if from == to { inner.move(to: spots[a]); inner.addLine(to: spots[b]) }
      else { across.move(to: spots[a]); across.addLine(to: spots[b]) }
    }
    let ink = Palette.text
    ctx.stroke(spokes, with: .color(ink.opacity(0.13 * many)), lineWidth: 1)
    ctx.stroke(inner, with: .color(ink.opacity(0.16 * many)), lineWidth: 1)
    ctx.stroke(across, with: .color(ink.opacity(0.2 * many)), lineWidth: 1)
    // one path for each colour and brightness, not one per dot
    var bright: [String: Path] = [:], quiet: [String: Path] = [:], hollow: [String: Path] = [:]
    let view = CGRect(origin: .zero, size: size).insetBy(dx: -10, dy: -10)
    for (i, d) in model.dots.enumerated() where view.contains(spots[i]) {
      let r = d.r * grow
      let rect = CGRect(x: spots[i].x - r, y: spots[i].y - r, width: r * 2, height: r * 2)
      if d.path == nil { hollow[d.place, default: Path()].addEllipse(in: rect) }
      else if lit(d.place) { bright[d.place, default: Path()].addEllipse(in: rect) }
      else { quiet[d.place, default: Path()].addEllipse(in: rect) }
    }
    for (key, path) in bright { ctx.fill(path, with: .color(color(key))) }
    for (key, path) in quiet { ctx.fill(path, with: .color(color(key).opacity(0.25))) }
    for (key, path) in hollow { ctx.stroke(path, with: .color(color(key).opacity(lit(key) ? 0.9 : 0.25)), lineWidth: 1) }

    let side = faceSide
    let blocked = model.circles.map { c -> CGRect in
      let at = screen(CGPoint(x: c.x, y: c.y))
      return CGRect(x: at.x - max(side / 2, 26), y: at.y - side / 2, width: max(side, 52), height: side + 20)
    }
    let names = VaultMapLayout.names(model, at: { spots[$0] }, zoom: k / max(fitted.k, 0.01), only: picked, blocked: blocked, view: size, wide: { widths.wide(model.dots[$0].name) })
    var written = ctx
    // a ground-coloured halo keeps a name readable over lines
    written.addFilter(.shadow(color: Palette.ground, radius: 1.5))
    written.addFilter(.shadow(color: Palette.ground, radius: 1.5))
    for n in names {
      written.draw(Text(model.dots[n.dot].name).font(.system(size: 12)).foregroundStyle(ink), at: CGPoint(x: n.x, y: n.y), anchor: .top)
    }
  }
}

/** How wide each name is, measured once. */
private final class NameWidths {
  private var cache: [String: CGFloat] = [:]
  func wide(_ name: String) -> CGFloat {
    if let w = cache[name] { return w }
    let w = (name as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: 12)]).width.rounded(.up)
    cache[name] = w
    return w
  }
}

/** The picture in the middle of a place. */
struct VaultFace: View {
  var place: VaultPlace
  var agent: Agent?
  var side: CGFloat

  var body: some View {
    switch place.kind {
    case .agent:
      AgentFace(agent: agent, size: side).frame(width: side, height: side)
    case .me:
      ProfileCircle(size: side, glass: false).background(Circle().fill(Kit.raised)).accessibilityHidden(true)
    default:
      Image(systemName: Self.symbol(place.kind)).font(.system(size: side * 0.42)).foregroundStyle(Palette.text)
        .frame(width: side, height: side).background(Circle().fill(Kit.raised))
    }
  }

  static func symbol(_ kind: VaultPlace.Kind) -> String {
    switch kind {
    case .shared: "person.2"
    case .me: "lock"
    case .person: "person"
    case .agent: "circle"
    case .gone: "archivebox"
    case .team: "point.3.filled.connected.trianglepath.dotted"
    case .group: "shield"
    case .folder: "folder"
    }
  }
}
