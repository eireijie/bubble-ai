// What tells a thing from others like it, and finding it again in its window, so a mark stays on what it was put on when
// the page moves under it. Never a guess: when it can't be told for sure, that's the answer. What's next to a thing is
// kept as short hashes, so none of those words are kept. The comparing is plain logic, tried in check/logic.swift.
import ApplicationServices
import CoreGraphics
import CryptoKit
import Foundation

/// How many neighbours a side are kept.
private let beside = 6

struct Known: Equatable {
  let role: String, name: String
  let path: [String]
  /// what's next to it in the app's own order, nearest first
  let before: [String], after: [String]
  /// all of it, on the screen, as it was
  let frame: CGRect
  /// the whole window was looked through then, and nothing else in it was even nearly like it
  var alone = false
}
extension Known {
  /// One handed back: only as one was made.
  init?(_ v: Any?) {
    func texts(_ v: Any?, _ most: Int) -> [String]? { (v as? [String]).flatMap { $0.count <= most ? $0 : nil } }
    guard let d = v as? [String: Any], let role = d["role"] as? String, let name = d["name"] as? String, let path = texts(d["path"], 12),
      let before = texts(d["before"], beside), let after = texts(d["after"], beside), let frame = sane(rect: d["frame"]) else { return nil }
    self.init(role: role, name: name, path: path, before: before, after: after, frame: frame, alone: d["alone"] as? Bool == true)
  }
  var json: [String: Any] { ["alone": alone, "role": role, "name": name, "path": path, "before": before, "after": after, "frame": ["x": Int(frame.minX.rounded()), "y": Int(frame.minY.rounded()), "width": Int(frame.width.rounded()), "height": Int(frame.height.rounded())]] }
}

/// A neighbour as it's kept: what it is and what it says, unreadably.
func hashed(_ role: String, _ name: String) -> String { SHA256.hash(data: Data("\(role)\0\(name)".utf8)).prefix(8).map { String(format: "%02x", $0) }.joined() }

// MARK: when it's the same thing

/// How two lists of neighbours differ, nearest first: how many entries were changed, added or missing, and how many
/// agree. A full list stops there, so what one more or one less near the thing pushed off its end, or pulled in, isn't
/// counted.
private func compare(_ was: [String], _ now: [String]) -> (differ: Int, agree: Int) {
  typealias Cost = (differ: Int, agree: Int)
  func best(_ a: Cost, _ b: Cost) -> Cost { b.differ < a.differ || b.differ == a.differ && b.agree > a.agree ? b : a }
  // the cheapest way from the first i of one to the first j of the other
  var d: [[Cost]] = [(0...now.count).map { ($0, 0) }]
  for (i, a) in was.enumerated() {
    var row: [Cost] = [(i + 1, 0)]
    for (j, b) in now.enumerated() {
      let kept: Cost = a == b ? (d[i][j].differ, d[i][j].agree + 1) : (d[i][j].differ + 1, d[i][j].agree)
      row.append(best(kept, best((d[i][j + 1].differ + 1, d[i][j + 1].agree), (row[j].differ + 1, row[j].agree))))
    }
    d.append(row)
  }
  var out = d[was.count][now.count]
  if was.count == beside { for j in 0..<now.count { out = best(out, d[was.count][j]) } }
  if now.count == beside { for i in 0..<was.count { out = best(out, d[i][now.count]) } }
  return out
}

/// How alike two of one kind, name and place in the app are, by their neighbours: just alike, or nearly (one of them
/// different, and at least three the same).
enum Alike { case just, nearly }
func alike(_ was: Known, _ now: Known) -> Alike? {
  guard was.role == now.role, was.name == now.name, was.path == now.path else { return nil }
  let b = compare(was.before, now.before), a = compare(was.after, now.after)
  if b.differ + a.differ == 0 { return .just }
  return b.differ + a.differ == 1 && b.agree + a.agree >= 3 ? .nearly : nil
}
/// Whether what's there now may be taken for what was there. Nearly alike will do only when nothing else was: in a
/// table whose rows say the same, the next row's button is nearly like this one's.
func same(_ was: Known, _ now: Known) -> Bool {
  switch alike(was, now) {
  case .just: return true
  case .nearly: return was.alone
  case nil: return false
  }
}

enum Sighted: Equatable { case found(Int), unseen, unsure }
/// Which of those that show is it: exactly one may pass. `among`: everything of its kind and name that shows, nil for one
/// that couldn't be described and so may be it too. `all`: nothing was left unlooked at.
func choose(_ wanted: Known, among: [Known?], all: Bool) -> Sighted {
  if !all { return .unsure }
  if among.isEmpty { return .unseen }
  let passing = among.indices.filter { i in among[i].map { same(wanted, $0) } ?? false }
  return passing.count == 1 && !among.contains(nil) ? .found(passing[0]) : .unsure
}

/// The part of a thing that shows in what scrolls it, when that's enough to point at: much of the thing, or much of the
/// room there is (a thing bigger than that).
func viewOf(_ thing: CGRect, in scroller: CGRect) -> CGRect? {
  let v = thing.intersection(scroller)
  return !v.isNull && area(v) > 0 && (area(v) >= 0.4 * area(thing) || area(v) >= 0.4 * area(scroller)) ? v : nil
}

/// Whether things say where all of a part went: they reach over at least half its height. The buttons of a bar that stays
/// at the top of a page say nothing of the pictures that scroll under it.
func speakFor(_ part: CGRect, _ things: [CGRect]) -> Bool {
  let all = things.map { $0.intersection(part) }.filter { !$0.isNull }
  guard let first = all.first else { return false }
  return all.dropFirst().reduce(first) { $0.union($1) }.height >= 0.5 * part.height
}

// MARK: what's in a window

/// What shows only part of what's in it.
private let clippers: Set<String> = [kAXScrollAreaRole, "AXWebArea", kAXWindowRole]

/// Goes down through what shows of a window, in the app's own order. Never into a secret box or Bubble AI's own page.
private struct Look {
  let end: Date, rules: Rules
  /// there was more than there was time for
  private(set) var cut = false
  private var seen = 0
  /// what doesn't show as well
  let everything: Bool
  init(until end: Date, everything: Bool = false, _ rules: Rules) { self.end = end; self.everything = everything; self.rules = rules }

  /// `visit` gets each thing and what it's directly in, and says whether to go into it.
  mutating func read(_ e: AXUIElement, in show: CGRect, holder: Facts? = nil, inPage: Bool = false, depth: Int = 0, _ visit: (Facts, Facts?) -> Bool) {
    seen += 1
    if seen > 4000 || depth > 90 || Date() > end { cut = true; return }
    guard let f = Facts(e, kids: true) else { if isStuck(pid(of: e)) { cut = true }; return }
    var show = show
    if !everything, let r = f.frame, area(r) > 0 {
      if !show.intersects(r) { return }
      if clippers.contains(f.role) { show = show.intersection(r) }
    }
    if f.isSecret || isOwnPage(f, rules.avoid) || f.role == kAXScrollBarRole as String || !visit(f, holder) { return }
    let inPage = inPage || f.role == "AXWebArea"
    var kids = f.kids
    // a long table: only the rows in view
    if !everything, f.role == kAXTableRole as String || f.role == kAXOutlineRole as String {
      let rows = elements(e, kAXVisibleRowsAttribute)
      if !rows.isEmpty { kids = (inPage ? [] : [element(e, kAXHeaderAttribute)].compactMap { $0 }) + rows }
    }
    for k in kids { read(k, in: show, holder: f, inPage: inPage, depth: depth + 1, visit) }
  }
}

// MARK: describing one

/// What says which part of a window this is: a text, a heading or a control's name, never what a box says. Empty when it
/// says nothing; nil for anything else, which is gone into.
private func label(_ f: Facts) -> String? {
  guard f.role == kAXStaticTextRole as String || f.role == "AXHeading" || isControl(f) else { return nil }
  let name = nameOf(f)
  return isCardNumber(name) ? "" : name
}

/// The neighbours on one side of a thing, nearest first: in what holds it, then in what holds that, and so on up to its
/// window. Not only what shows, so scrolling doesn't change them. Nil when they couldn't all be had.
private func neighbours(_ steps: [Facts], before: Bool, until end: Date, _ rules: Rules) -> [String]? {
  var out: [String] = [], asked = 0
  for (child, holder) in zip(steps, steps.dropFirst()) {
    let kids = elements(holder.e, kAXChildrenAttribute)
    // not among its holder's own: where it is in their order isn't known
    guard let i = kids.firstIndex(where: { CFEqual($0, child.e) }) else { return nil }
    // a pile with the nearest on top
    var next = before ? Array(kids[..<i]) : kids[(i + 1)...].reversed()
    while let e = next.popLast() {
      asked += 1
      if asked > 300 || Date() > end || isStuck(pid(of: e)) { return nil }
      guard let f = Facts(e, kids: true), !f.isSecret, f.role != kAXScrollBarRole as String, !isOwnPage(f, rules.avoid) else { continue }
      guard let words = label(f) else { next += before ? f.kids : f.kids.reversed(); continue }
      if words.isEmpty { continue }
      out.append(hashed(roleOf(f), words))
      if out.count == beside { return out }
    }
  }
  return out
}

/// A thing with what holds it, from the steps up to its window.
private func found(_ steps: [Facts], in w: Win) -> Found? { steps.first.map { Found(win: w, thing: $0, above: Array(steps.dropFirst()), up: 0, page: nil, deepest: $0) } }

/// What tells this thing from others like it. Nil when that can't be told: a secret box, a window itself, or an app that
/// didn't answer. Its texts are cut as the Mac app cuts them, so they come back the same.
private func describe(_ f: Found, until end: Date, _ rules: Rules) -> Known? {
  let steps = [f.thing] + f.above
  guard !f.thing.isSecret, f.thing.role != kAXWindowRole as String, steps.last?.role == kAXWindowRole as String, let frame = f.thing.frame,
    let before = neighbours(steps, before: true, until: end, rules), let after = neighbours(steps, before: false, until: end, rules) else { return nil }
  let (role, name) = called(f)
  return Known(role: cut(role, 60), name: cut(name, 300), path: path(f).map { cut($0, 120) }, before: before, after: after, frame: frame)
}

/// The same, once the window was looked through for others like it, what's nearest first: `alone` when there's none that's
/// even nearly like it. Nil when another is just like it, so that it could never be told which of them it is.
private func apart(_ k: Known, _ thing: Found, until end: Date, _ rules: Rules) -> Known? {
  let steps = [thing.thing] + thing.above
  var look = Look(until: end, everything: true, rules), twin = false, near = false
  for (child, holder) in zip(steps, steps.dropFirst()) {
    for e in elements(holder.e, kAXChildrenAttribute) where !CFEqual(e, child.e) {
      look.read(e, in: thing.win.frame, holder: holder) { f, holder in
        if twin { return false }
        // a table lists a cell by its row and by its column
        guard !CFEqual(f.e, thing.thing.e), let t = found([f] + [holder].compactMap { $0 }, in: thing.win), isCalled(t, k) else { return true }
        switch found(chain(f.e), in: thing.win).flatMap({ describe($0, until: end, rules) }).map({ alike(k, $0) }) {
        case .some(.just): twin = true
        // couldn't be described: it may be nearly like it
        case .some(.nearly), nil: near = true
        case .some(nil): break
        }
        return true
      }
      if twin { return nil }
      if look.cut { return k }
    }
  }
  var k = k
  k.alone = !near && !look.cut
  return k
}

/// The window `know` and `find` are asked about, when it may be read.
private func readable(_ id: CGWindowID, _ rules: Rules) throws -> Win {
  guard let w = window(id, rules) else { throw fail("That window isn't on screen any more.", "gone") }
  if isPrivate(w, rules) { throw fail("That's private, so Bubble AI didn't read it.", "private") }
  guard mayLook() else { throw fail("Bubble AI needs Accessibility turned on in System Settings, Privacy & Security.", "no-permission") }
  return w
}
private func answering(_ w: Win) throws {
  if isStuck(w.pid) { throw fail("The app didn't answer in time. It may be busy; try again in a moment.", "busy") }
}

/// Nothing there says what it is (a drawing): there's only its window to go by.
private let nothingKnown: [String: Any] = ["things": [Any]()]
/// Something is there, but it can't be told for sure from others like it, or there wasn't time to.
private let notSure: [String: Any] = ["things": [Any](), "unsure": true]
/// A thing with nothing to call it and nothing beside it can't be told from any other.
private func says(_ k: Known) -> Bool { !k.name.isEmpty || !k.before.isEmpty || !k.after.isEmpty }

/// {op:"know"} at a point: what tells the thing `at` gives there from others like it.
func know(at p: CGPoint, up: Int, in id: CGWindowID, _ rules: Rules) throws -> [String: Any] {
  let w = try readable(id, rules)
  switch thingUnder(p, up: up, rules) {
  case .hidden(let there) where there.id == id: throw fail("That's private, so Bubble AI didn't read it.", "private")
  case .busy(let there) where there.id == id: throw fail("The app didn't answer in time. It may be busy; try again in a moment.", "busy")
  // a window its app doesn't list (a popover) couldn't be looked through for it again
  case .thing(let f) where f.win.id == id && axWindow(w) != nil:
    let known = describe(f, until: Date().addingTimeInterval(0.6), rules)
    let one = known.flatMap { says($0) ? apart($0, f, until: Date().addingTimeInterval(0.5), rules) : nil }
    try answering(w)
    if let one { return ["things": [one.json]] }
    return known.map(says) == false ? nothingKnown : notSure
  default: return nothingKnown
  }
}

/// {op:"know"} of a part of a window: two named things in it, far apart, or one round it (a paragraph).
func know(_ rect: CGRect, in id: CGWindowID, _ rules: Rules) throws -> [String: Any] {
  let w = try readable(id, rules)
  let part = rect.intersection(w.frame)
  guard !part.isNull, let top = axWindow(w) else { try answering(w); return nothingKnown }
  var inside: [Facts] = [], round: [Facts] = [], panes: [Facts] = []
  var look = Look(until: Date().addingTimeInterval(0.7), rules)
  look.read(top, in: part) { f, _ in
    if clippers.contains(f.role), f.role != kAXWindowRole as String, let r = f.frame, share(part, in: r) >= 0.2 { panes.append(f) }
    guard let words = label(f) else { return true }
    if !words.isEmpty, let r = f.frame {
      // a box one writes in stays where it is while its words scroll, so it's no sign of where they went
      if share(r, in: part) >= 0.8 { inside.append(f) } else if !f.isText && share(part, in: r) >= 0.8 { round.append(f) }
    }
    return false
  }
  let end = Date().addingTimeInterval(0.8)
  var holders: [AXUIElement] = []
  func first(_ all: [Facts]) -> Known? {
    for f in all.prefix(4) {
      let steps = chain(f.e)
      guard let t = found(steps, in: w), let k = describe(t, until: end, rules), says(k), let one = apart(k, t, until: min(end, Date().addingTimeInterval(0.3)), rules) else { continue }
      holders += steps.map(\.e)
      return one
    }
    return nil
  }
  let ordered = readingOrder(inside) { $0.frame ?? .zero }
  var known = [first(ordered)]
  // from the other end, without the first one again
  if let a = known[0] { known.append(first(ordered.reversed().filter { !near($0.frame ?? .zero, a.frame, by: 1) })) }
  if known[0] == nil { known = [first(round.sorted { area($0.frame ?? .zero) < area($1.frame ?? .zero) })] }
  try answering(w)
  let things = known.compactMap { $0 }
  if look.cut || things.isEmpty { return inside.isEmpty && round.isEmpty && !look.cut ? nothingKnown : notSure }
  // a header says nothing of where the pictures in the list under it went
  if !speakFor(part, things.map(\.frame)) || panes.contains(where: { p in !holders.contains { CFEqual($0, p.e) } }) { return nothingKnown }
  return ["things": things.map(\.json)]
}

/// The thing where it was, asked of the app itself, so windows over it don't matter. It counts only when nothing about
/// it moved and what's round it says it's the same; otherwise the window is looked through.
private func whereItWas(_ k: Known, in w: Win, _ top: AXUIElement, until end: Date, _ rules: Rules) -> Found? {
  let p = CGPoint(x: k.frame.midX, y: k.frame.midY)
  guard w.frame.contains(p), let under = hit(w.pid, p) else { return nil }
  let steps = chain(walk(under, p, until: min(end, Date().addingTimeInterval(0.2))))
  // another of the app's windows may lie over that spot
  guard steps.last.map({ CFEqual($0.e, top) }) == true, !steps.contains(where: { isOwnPage($0, rules.avoid) }) else { return nil }
  for i in steps.indices where near(steps[i].frame ?? .zero, k.frame, by: 1) {
    if let f = found(Array(steps[i...]), in: w), isCalled(f, k), let now = describe(f, until: end, rules), same(k, now), !now.before.isEmpty || !now.after.isEmpty { return f }
  }
  return nil
}
/// Of its kind and name. The kind first: it costs no question.
private func isCalled(_ f: Found, _ k: Known) -> Bool {
  guard !f.thing.isSecret, roleOf(f.thing) == k.role || k.role == "cell" && f.thing.isText else { return false }
  let (role, name) = called(f)
  return role == k.role && cut(name, 300) == k.name
}

/// Where it is and the part of it that shows, or `unseen` when that's too little.
private func shown(_ f: Found) -> [String: Any] {
  let scroller = f.above.filter { clippers.contains($0.role) }.compactMap(\.frame).reduce(f.win.frame) { $0.intersection($1) }
  guard let frame = f.thing.frame, let view = viewOf(frame, in: scroller) else { return ["why": "unseen"] }
  return ["frame": json(frame), "view": json(view)]
}

/// {op:"find"}: where each of these shows now in the window, or why that isn't said.
func find(_ wanted: [Known], in id: CGWindowID, _ rules: Rules) throws -> [String: Any] {
  let w = try readable(id, rules)
  // a window that isn't showing has nothing showing in it
  guard onScreen(rules).contains(where: { $0.id == id }) else { return ["found": wanted.map { _ in ["why": "unseen"] }] }
  let end = Date().addingTimeInterval(0.7)
  guard let top = axWindow(w) else { try answering(w); return ["found": wanted.map { _ in ["why": "unsure"] }] }
  var out: [[String: Any]?] = wanted.map { whereItWas($0, in: w, top, until: end, rules).map(shown) }
  let left = wanted.indices.filter { out[$0] == nil }
  if !left.isEmpty {
    var like = wanted.map { _ in [Facts]() }
    var look = Look(until: end, rules)
    look.read(top, in: w.frame) { f, holder in
      for i in left {
        // a table may list a cell by its row and by its column: once
        guard let t = found([f] + [holder].compactMap { $0 }, in: w), isCalled(t, wanted[i]), !like[i].contains(where: { CFEqual($0.e, f.e) }) else { continue }
        like[i].append(f)
      }
      return true
    }
    for i in left {
      let there = like[i].map { found(chain($0.e), in: w) }
      switch choose(wanted[i], among: there.map { $0.flatMap { describe($0, until: end, rules) } }, all: !look.cut) {
      case .found(let j): out[i] = there[j].map(shown)
      case .unseen: out[i] = ["why": "unseen"]
      case .unsure: out[i] = ["why": "unsure"]
      }
    }
  }
  try answering(w)
  return ["found": out.map { $0 ?? ["why": "unsure"] }]
}
