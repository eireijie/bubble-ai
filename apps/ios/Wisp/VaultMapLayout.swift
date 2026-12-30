import CoreGraphics
import Foundation

/**
 * Where everything sits on the Vault's map, with no drawing in it: a round place for Shared, you and each
 * agent, its notes as dots inside. The same notes always land in the same spots. The maths is the web's
 * (views/memory/graphLayout.ts). One unit is one point when the map isn't zoomed.
 */

/** Whose notes a place holds. */
struct VaultPlace: Identifiable, Hashable, Sendable {
  enum Kind: Hashable, Sendable { case shared, me, person(String), agent(String), gone, team, group, folder }
  var key: String
  var name: String
  var kind: Kind
  var id: String { key }
  var agentId: String? { if case .agent(let id) = kind { id } else { nil } }
}

/** A note to draw: `path` is nil for one that's linked to but not written. */
struct VaultMapNote: Sendable {
  var id: String
  var path: String?
  var title: String
  var place: String
  var links: Int
}

struct VaultCircle: Sendable, Equatable {
  var key: String
  var count: Int
  var x: CGFloat
  var y: CGFloat
  var r: CGFloat
}

struct VaultDot: Sendable {
  var id: String
  var path: String?
  var name: String
  var place: String
  var links: Int
  /** how big its dot is */
  var r: CGFloat
  /** where it is, from the middle of its place */
  var x: CGFloat = 0
  var y: CGFloat = 0
  /** its turn for a name among its place's notes, most linked first */
  var rank = 0
}

/** A laid out map. */
struct VaultMapModel: Sendable {
  var places: [VaultPlace] = []
  var circles: [VaultCircle] = []
  var dots: [VaultDot] = []
  var links: [(Int, Int)] = []
  /** dots in the order they get names */
  var order: [Int] = []
  var circle: [String: VaultCircle] = [:]

  var isEmpty: Bool { circles.isEmpty }
  /** a dot's spot on the map */
  func spot(_ d: VaultDot) -> CGPoint {
    let c = circle[d.place]
    return CGPoint(x: (c?.x ?? 0) + d.x, y: (c?.y ?? 0) + d.y)
  }
  /** everything's outer edge */
  var edge: CGRect { VaultMapLayout.edge(circles) }
  func box(of key: String) -> CGRect? {
    circle[key].map { CGRect(x: $0.x - $0.r * VaultMapLayout.wider, y: $0.y - $0.r, width: $0.r * 2 * VaultMapLayout.wider, height: $0.r * 2) }
  }
}

enum VaultMapLayout {
  static let wider: CGFloat = 1.04
  /** clear space between two places */
  static let apart: CGFloat = 26
  /** room the picture in the middle of a place takes */
  static let hole: CGFloat = 46
  static let gone = "agents/"

  /** Whose a note is: "shared", "people/<id>", "agents/<id>", "teams/<name>", or its own top folder ("" for a loose note). */
  static func placeKey(_ path: String) -> String {
    let steps = path.split(separator: "/").dropLast().map(String.init)
    let top = steps.first ?? ""
    return (["people", "agents", "teams", "groups"].contains(top) && steps.count > 1) ? "\(top)/\(steps[1])" : top
  }

  /** The place a note is drawn in: what removed agents left behind sits together. */
  static func place(of path: String, agents: Set<String>) -> String {
    let key = placeKey(path)
    return key.hasPrefix("agents/") && !agents.contains(String(key.dropFirst(7))) ? gone : key
  }

  /** Every place in the picture: Shared, you, each agent, then whoever else's notes can be seen. */
  static func places(paths: [String], agents: [(id: String, name: String)], people: [String: String], me: String?, guest: Bool) -> [VaultPlace] {
    let ids = Set(agents.map(\.id))
    var has = Set(paths.map { place(of: $0, agents: ids) })
    var out: [VaultPlace] = []
    func put(_ p: VaultPlace) { out.append(p); has.remove(p.key) }
    if !guest || has.contains("shared") { put(VaultPlace(key: "shared", name: "Shared", kind: .shared)) }
    if let me, !guest || has.contains("people/\(me)") { put(VaultPlace(key: "people/\(me)", name: "You", kind: .me)) }
    // an agent with nothing saved yet still has its place, unless there are too many to fit
    let roomy = agents.count <= 12
    for a in agents where has.contains("agents/\(a.id)") || (roomy && !guest) { put(VaultPlace(key: "agents/\(a.id)", name: a.name, kind: .agent(a.id))) }
    for key in has.sorted() {
      let parts = key.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
      let top = parts[0], id = parts.count > 1 ? parts[1] : ""
      switch top {
      case "people": put(VaultPlace(key: key, name: people[id] ?? "Someone", kind: .person(id)))
      case "agents": put(VaultPlace(key: key, name: "Removed agents", kind: .gone))
      case "teams": put(VaultPlace(key: key, name: id.isEmpty ? "Teams" : id, kind: .team))
      case "groups": put(VaultPlace(key: key, name: id.isEmpty ? "Groups" : id, kind: .group))
      default: put(VaultPlace(key: key, name: top.isEmpty ? "Other notes" : top, kind: .folder))
      }
    }
    return out
  }

  /** A place grows with its notes, slower the more there are. */
  static func placeSize(_ count: Int) -> CGFloat { 48 + 18 * CGFloat(count).squareRoot() }
  /** how many of a place's notes are named before zooming in */
  static func namedIn(_ count: Int) -> Int { count <= 4 ? count : min(4, 1 + Int((Double(count) / 16).rounded())) }
  static func dotSize(_ links: Int, named: Bool) -> CGFloat { named ? 3.6 : min(3.2, 2.2 + CGFloat(Double(links).squareRoot()) * 0.45) }

  /** Pull the places in towards the middle one, never letting two touch. `wide` over 1 spreads them sideways. */
  private static func pack(_ start: [VaultCircle], wide: CGFloat) -> [VaultCircle] {
    var all = start
    guard all.count > 1 else { return all }
    func untangle() -> Bool {
      var touched = false
      for i in 0..<all.count {
        for j in (i + 1)..<all.count {
          let dx = all[j].x - all[i].x, dy = all[j].y - all[i].y
          let far = max(hypot(dx, dy), 0.0001)
          let need = (all[i].r + all[j].r) * wider + apart - far
          if need <= 0.01 { continue }
          touched = true
          // the middle one stays put
          let pa: CGFloat = i == 0 ? 0 : 0.5, pb: CGFloat = i == 0 ? 1 : 0.5
          all[i].x -= dx / far * need * pa; all[i].y -= dy / far * need * pa
          all[j].x += dx / far * need * pb; all[j].y += dy / far * need * pb
        }
      }
      return touched
    }
    for step in 0..<240 {
      let pull = 0.05 * (1 - CGFloat(step) / 240)
      for i in 1..<all.count {
        all[i].x -= all[i].x * pull / wide
        all[i].y -= all[i].y * pull * wide
      }
      _ = untangle()
    }
    for _ in 0..<600 where !untangle() { break }
    return all
  }

  /** The places, packed around the middle one (Shared) without touching, in the shape that fills the screen best. */
  static func layPlaces(_ places: [(key: String, count: Int)], aspect: CGFloat) -> [VaultCircle] {
    guard !places.isEmpty else { return [] }
    let midIndex = places.firstIndex { $0.key == "shared" } ?? places.indices.max { places[$0].count < places[$1].count }!
    let mid = places[midIndex]
    var others = places
    others.remove(at: midIndex)
    // around the middle from the top left, clockwise: yours, then the agents in their order
    let spots: [CGFloat] = others.indices.map { (others.count == 1 ? 1.25 : 0.69 + CGFloat($0) / CGFloat(others.count - 1) * 1.62) * .pi }
    let first = spots.indices.min { abs(spots[$0] - 1.25 * .pi) < abs(spots[$1] - 1.25 * .pi) } ?? 0
    let size = placeSize(mid.count)
    var start = [VaultCircle(key: mid.key, count: mid.count, x: 0, y: 0, r: size)]
    for (i, p) in others.enumerated() {
      let turn = spots[(first + i) % spots.count]
      let r = placeSize(p.count)
      start.append(VaultCircle(key: p.key, count: p.count, x: cos(turn) * (size + r + apart) * 1.3, y: sin(turn) * (size + r + apart) * 1.3, r: r))
    }
    let shape = aspect > 0 ? aspect : 0.8
    var best = start
    var zoom: CGFloat = 0
    for wide: CGFloat in [0.3, 0.45, 0.6, 0.8, 1, 1.25, 1.6] {
      let tried = pack(start, wide: wide)
      let box = edge(tried)
      let k = min(shape / box.width, 1 / box.height)
      if k > zoom { best = tried; zoom = k }
    }
    return best
  }

  static func edge(_ circles: [VaultCircle]) -> CGRect {
    var box = CGRect(x: -1, y: -1, width: 2, height: 2)
    for p in circles { box = box.union(CGRect(x: p.x - p.r * wider, y: p.y - p.r, width: p.r * 2 * wider, height: p.r * 2)) }
    return box
  }

  /** The whole map from the notes. `before` keeps notes where they already were. */
  static func build(notes: [VaultMapNote], edges: [GraphEdge], places: [VaultPlace], aspect: CGFloat, before: [String: CGPoint] = [:]) -> VaultMapModel {
    var byPlace: [String: [VaultMapNote]] = [:]
    for n in notes { byPlace[n.place, default: []].append(n) }
    var model = VaultMapModel()
    model.places = places
    model.circles = layPlaces(places.map { ($0.key, byPlace[$0.key]?.count ?? 0) }, aspect: aspect)
    model.circle = Dictionary(model.circles.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
    var index: [String: Int] = [:]
    var ranges: [Range<Int>] = []
    for place in places {
      guard let list = byPlace[place.key] else { continue }
      // the most linked first; between equals, by name, so it's always the same ones
      let sorted = list.sorted { a, b in
        (a.path != nil) != (b.path != nil) ? a.path != nil : a.links != b.links ? a.links > b.links : a.id < b.id
      }
      let named = namedIn(sorted.count), start = model.dots.count
      for (i, n) in sorted.enumerated() {
        index[n.id] = model.dots.count
        let name = n.path.map { ($0 as NSString).lastPathComponent } ?? n.title
        model.dots.append(VaultDot(id: n.id, path: n.path, name: name, place: place.key, links: n.links,
          r: n.path == nil ? 2.2 : dotSize(n.links, named: i < named), rank: i))
      }
      ranges.append(start..<model.dots.count)
    }
    for e in edges {
      if let a = index[e.source], let b = index[e.target], a != b { model.links.append((a, b)) }
    }
    settle(&model, ranges: ranges, before: before)
    model.order = model.dots.indices.sorted { a, b in
      let x = model.dots[a], y = model.dots[b]
      return x.r != y.r ? x.r > y.r : x.links != y.links ? x.links > y.links : x.id < y.id
    }
    return model
  }

  /** a number between -0.5 and 0.5 that's always the same for the same name */
  private static func nudge(_ name: String, _ salt: UInt32) -> CGFloat {
    var h: UInt32 = 2166136261 ^ salt
    for c in name.utf16 { h = (h ^ UInt32(c)) &* 16777619 }
    return CGFloat(h % 1000) / 1000 - 0.5
  }

  /** Keep a dot between its place's picture and its edge. */
  private static func hold(_ x: inout CGFloat, _ y: inout CGFloat, hole: CGFloat, edge: CGFloat) {
    let far = hypot(x, y)
    if far < 0.01 { x = hole; y = 0 }
    else if far < hole { x *= hole / far; y *= hole / far }
    else if far > edge { x *= edge / far; y *= edge / far }
  }

  /**
   * Finds each note its spot inside its place: ones linked inside it pull together, ones linked to
   * another place lean towards it, crowded ones push apart (only neighbours on a grid are compared).
   */
  private static func settle(_ model: inout VaultMapModel, ranges: [Range<Int>], before: [String: CGPoint]) {
    var lean = [CGVector](repeating: .zero, count: model.dots.count)
    var inside: [String: [(Int, Int)]] = [:]
    for (a, b) in model.links {
      let from = model.dots[a].place, to = model.dots[b].place
      if from == to { inside[from, default: []].append((a, b)); continue }
      guard let p = model.circle[from], let q = model.circle[to] else { continue }
      let far = max(hypot(q.x - p.x, q.y - p.y), 1)
      let v = CGVector(dx: (q.x - p.x) / far, dy: (q.y - p.y) / far)
      lean[a].dx += v.dx; lean[a].dy += v.dy
      lean[b].dx -= v.dx; lean[b].dy -= v.dy
    }
    let golden = CGFloat.pi * (3 - CGFloat(5).squareRoot())
    for range in ranges {
      let place = model.dots[range.lowerBound].place
      guard let circle = model.circle[place] else { continue }
      let edge = circle.r - 14
      let room = min(hole, edge * 0.72)
      let gap = min(48, ((edge * edge - room * room) / CGFloat(range.count)).squareRoot() * 1.85)
      var fresh = false
      for (i, d) in range.enumerated() {
        if let was = before[model.dots[d].id] { model.dots[d].x = was.x; model.dots[d].y = was.y }
        else {
          // a sunflower's seeds, shaken a little: even, but not a pattern
          let far = (room * room + (CGFloat(i) + 0.5) / CGFloat(range.count) * (edge * edge - room * room)).squareRoot()
          model.dots[d].x = cos(CGFloat(i) * golden + 0.6) * far + nudge(model.dots[d].id, 1) * gap * 0.6
          model.dots[d].y = sin(CGFloat(i) * golden + 0.6) * far + nudge(model.dots[d].id, 2) * gap * 0.6
          fresh = true
        }
        var spot = (x: model.dots[d].x, y: model.dots[d].y)
        hold(&spot.x, &spot.y, hole: room, edge: edge)
        model.dots[d].x = spot.x; model.dots[d].y = spot.y
      }
      // nothing new: everything stays exactly where it was
      guard fresh else { continue }
      let n = range.count, base = range.lowerBound
      var x = range.map { model.dots[$0].x }, y = range.map { model.dots[$0].y }
      let links = (inside[place] ?? []).map { ($0.0 - base, $0.1 - base) }
      let weight = range.map { CGFloat(max(1, model.dots[$0].links)).squareRoot() }
      let steps = n > 800 ? 45 : 90
      let wide = Int((edge * 2 / gap).rounded(.up)) + 3
      var head = [Int](repeating: -1, count: wide * wide), next = [Int](repeating: -1, count: n)
      for step in 0..<steps {
        // the pulling comes first; the last third only evens the dots out
        let cool = max(0, 1 - CGFloat(step) / CGFloat(steps) / 0.66)
        if cool > 0 {
          let want = gap * 1.1, gentle = min(1, 250 / CGFloat(n))
          for (a, b) in links {
            let dx = x[b] - x[a], dy = y[b] - y[a]
            let far = max(hypot(dx, dy), 0.01)
            if far < want { continue }
            let pull = (far - want) / far * 0.08 * cool * gentle
            x[a] += dx * pull / weight[a]; y[a] += dy * pull / weight[a]
            x[b] -= dx * pull / weight[b]; y[b] -= dy * pull / weight[b]
          }
          for i in 0..<n {
            let to = lean[base + i]
            if to == .zero { continue }
            let far = max(hypot(to.dx, to.dy), 0.0001)
            x[i] += (to.dx / far * edge * 0.75 - x[i]) * 0.03 * cool
            y[i] += (to.dy / far * edge * 0.75 - y[i]) * 0.03 * cool
          }
        }
        func column(_ v: CGFloat) -> Int { min(wide - 2, max(1, Int((v + edge) / gap) + 1)) }
        for i in head.indices { head[i] = -1 }
        for i in 0..<n {
          let cell = column(y[i]) * wide + column(x[i])
          next[i] = head[cell]; head[cell] = i
        }
        for i in 0..<n {
          let cx = column(x[i]), cy = column(y[i])
          for row in (cy - 1)...(cy + 1) {
            for col in (cx - 1)...(cx + 1) {
              var j = head[row * wide + col]
              while j >= 0 {
                if j > i {
                  let dx = x[j] - x[i], dy = y[j] - y[i]
                  let d2 = dx * dx + dy * dy
                  if d2 < gap * gap {
                    let far = d2.squareRoot()
                    var px = gap * 0.5, py: CGFloat = 0
                    if far >= 0.01 { let push = (gap - far) / far * 0.34; px = dx * push; py = dy * push }
                    x[i] -= px; y[i] -= py; x[j] += px; y[j] += py
                  }
                }
                j = next[j]
              }
            }
          }
        }
        for i in 0..<n { hold(&x[i], &y[i], hole: room, edge: edge) }
      }
      for i in 0..<n { model.dots[base + i].x = x[i]; model.dots[base + i].y = y[i] }
    }
  }

  /** The view that fits `box` into `rect`, a part of a map view of `size`. */
  static func camera(_ box: CGRect, into rect: CGRect, in size: CGSize, most: CGFloat, pad: CGFloat = 10) -> GraphCamera {
    let k = max(GraphCamera.range.lowerBound, min(most, (rect.width - pad * 2) / max(box.width, 1), (rect.height - pad * 2) / max(box.height, 1)))
    return GraphCamera(x: rect.midX - size.width / 2 - box.midX * k, y: rect.midY - size.height / 2 - box.midY * k, k: k)
  }

  /** A name written on the map: the middle of its top line, on screen. */
  struct Name: Equatable { var dot: Int; var x: CGFloat; var y: CGFloat }

  /**
   * Which names are written, and where (screen points): each place's most linked, more of them the
   * further in you zoom, never over another name, a picture or a named dot. `wide` measures a name.
   */
  static func names(_ model: VaultMapModel, at: (Int) -> CGPoint, zoom: CGFloat, only: String?, blocked: [CGRect], view: CGSize, wide: (Int) -> CGFloat) -> [Name] {
    let line: CGFloat = 15
    var taken = Taken()
    for b in blocked { taken.add(b) }
    let total = model.dots.count
    let count = model.circle
    var out: [Name] = []
    for i in model.order {
      let d = model.dots[i]
      if let only, d.place != only { continue }
      // every name in a small graph or a picked place; otherwise each place's few, and more with every step closer
      if total > 12 {
        let few = CGFloat(namedIn(count[d.place]?.count ?? 0)) * max(1, zoom * zoom * 1.6 - 0.6)
        if CGFloat(d.rank) >= (only == nil ? few : max(few, 8)) { continue }
      }
      let p = at(i)
      if p.x < -40 || p.y < -40 || p.x > view.width + 40 || p.y > view.height + 40 { continue }
      let half = wide(i) / 2 + 3, r = d.r
      let spots = [
        CGRect(x: p.x - half, y: p.y + r + 2, width: half * 2, height: line),
        CGRect(x: p.x - half, y: p.y - r - 2 - line, width: half * 2, height: line),
        CGRect(x: p.x + r, y: p.y - line / 2, width: half * 2, height: line),
        CGRect(x: p.x - r - half * 2, y: p.y - line / 2, width: half * 2, height: line),
      ]
      // a name is whole or not there: never cut off at the screen's edge
      guard let spot = spots.first(where: { $0.minX >= 0 && $0.maxX <= view.width && !taken.hits($0) }) else { continue }
      taken.add(spot)
      taken.add(CGRect(x: p.x - r, y: p.y - r, width: r * 2, height: r * 2))
      out.append(Name(dot: i, x: spot.midX, y: spot.minY))
    }
    return out
  }

  /** what's taken on screen, by squares, so a crowd of names is checked against its neighbours only */
  private struct Taken {
    private var cells: [Int: [CGRect]] = [:]
    private func keys(_ b: CGRect) -> [Int] {
      var out: [Int] = []
      for x in Int((b.minX / 80).rounded(.down))...Int((b.maxX / 80).rounded(.down)) {
        for y in Int((b.minY / 80).rounded(.down))...Int((b.maxY / 80).rounded(.down)) { out.append((x + 500) * 10_000 + y + 500) }
      }
      return out
    }
    mutating func add(_ b: CGRect) { for k in keys(b) { cells[k, default: []].append(b) } }
    func hits(_ b: CGRect) -> Bool { keys(b).contains { cells[$0]?.contains { $0.intersects(b) } ?? false } }
  }
}
