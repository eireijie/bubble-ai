// Where things are. Everything is in global screen points with the origin at the top left of the main
// display, y down: what accessibility, the window server and mouse events all use. Displays left of or
// above the main one have negative coordinates. Nothing here asks macOS anything, so check/logic.swift
// can try displays this Mac doesn't have.
import CoreGraphics
import Foundation

/// A display: where it is, and how many of its pixels make a point.
struct Display: Equatable { let id: UInt32; let frame: CGRect; let scale: CGFloat }

/// Numbers from outside, kept to what a screen can have: never a crash on turning them into whole numbers.
func sane(_ v: Any?) -> CGFloat? {
  guard let n = (v as? NSNumber)?.doubleValue, n.isFinite, abs(n) < 1_000_000 else { return nil }
  return CGFloat(n)
}
func sane(rect v: Any?) -> CGRect? {
  guard let d = v as? [String: Any], let x = sane(d["x"]), let y = sane(d["y"]), let w = sane(d["width"]), let h = sane(d["height"]), w >= 1, h >= 1 else { return nil }
  return CGRect(x: x, y: y, width: w, height: h)
}

func area(_ r: CGRect) -> CGFloat { r.isNull || r.isInfinite ? 0 : r.width * r.height }
/// How much of `r` is inside `other`, 0 to 1.
func share(_ r: CGRect, in other: CGRect) -> CGFloat { let a = area(r); return a > 0 ? area(r.intersection(other)) / a : (other.contains(r.origin) ? 1 : 0) }

/// The display a rectangle is mostly on, or the nearest one when it's on none.
func display(holding r: CGRect, _ all: [Display]) -> Display? {
  if let best = all.max(by: { area($0.frame.intersection(r)) < area($1.frame.intersection(r)) }), area(best.frame.intersection(r)) > 0 { return best }
  let c = CGPoint(x: r.midX, y: r.midY)
  func away(_ f: CGRect) -> CGFloat { hypot(max(f.minX - c.x, 0, c.x - f.maxX), max(f.minY - c.y, 0, c.y - f.maxY)) }
  return all.min { away($0.frame) < away($1.frame) }
}

/// The size in pixels of a picture of `size` points, no side longer than `max`, and the pixels per point it then has.
func fit(_ size: CGSize, scale: CGFloat, max longest: CGFloat) -> (width: Int, height: Int, scale: CGFloat) {
  let long = Swift.max(size.width, size.height) * scale
  let s = long > longest ? scale * longest / long : scale
  return (Swift.max(1, Int((size.width * s).rounded())), Swift.max(1, Int((size.height * s).rounded())), s)
}

/// Where a rectangle on the screen is in a picture of `shot`: grown to whole pixels, so nothing at its edge shows. Nil when it's outside.
func inPicture(_ r: CGRect, of shot: CGRect, scale: CGFloat, pad: CGFloat = 0) -> CGRect? {
  let cut = r.insetBy(dx: -pad, dy: -pad).intersection(shot)
  guard !cut.isNull, cut.width > 0, cut.height > 0 else { return nil }
  let x = ((cut.minX - shot.minX) * scale).rounded(.down), y = ((cut.minY - shot.minY) * scale).rounded(.down)
  return CGRect(x: x, y: y, width: ((cut.maxX - shot.minX) * scale).rounded(.up) - x, height: ((cut.maxY - shot.minY) * scale).rounded(.up) - y)
}
/// Vision's boxes are parts of the picture (0 to 1) with the origin at the bottom left.
func onScreen(_ box: CGRect, of shot: CGRect) -> CGRect {
  CGRect(x: shot.minX + box.minX * shot.width, y: shot.minY + (1 - box.maxY) * shot.height, width: box.width * shot.width, height: box.height * shot.height)
}

/// What's left of a rectangle once others lie over it, as rectangles that don't overlap.
func subtract(_ r: CGRect, _ over: [CGRect]) -> [CGRect] {
  var left = r.isNull || area(r) <= 0 ? [] : [r]
  for o in over {
    if left.isEmpty { break }
    left = left.flatMap { p -> [CGRect] in
      let cut = p.intersection(o)
      guard !cut.isNull, area(cut) > 0 else { return [p] }
      return [
        CGRect(x: p.minX, y: p.minY, width: p.width, height: cut.minY - p.minY),
        CGRect(x: p.minX, y: cut.maxY, width: p.width, height: p.maxY - cut.maxY),
        CGRect(x: p.minX, y: cut.minY, width: cut.minX - p.minX, height: cut.height),
        CGRect(x: cut.maxX, y: cut.minY, width: p.maxX - cut.maxX, height: cut.height),
      ].filter { $0.width > 0.01 && $0.height > 0.01 }
    }
  }
  return left
}
/// How much of a rectangle shows through these pieces, 0 to 1.
func shown(_ r: CGRect, in pieces: [CGRect]) -> CGFloat { let a = area(r); return a > 0 ? pieces.reduce(0) { $0 + area($1.intersection(r)) } / a : (pieces.contains { $0.contains(r.origin) } ? 1 : 0) }

/// Words with where they are, as a person reads them: things on one line stay on one line.
func lines(_ parts: [(text: String, frame: CGRect)]) -> String {
  var out = "", last: CGRect?
  for p in parts {
    let t = p.text.trimmingCharacters(in: .whitespacesAndNewlines)
    if t.isEmpty { continue }
    if let l = last {
      let level = min(l.maxY, p.frame.maxY) - max(l.minY, p.frame.minY) > 0.5 * min(l.height, p.frame.height)
      out += level && p.frame.minX >= l.minX ? (p.frame.minX - l.maxX > 12 ? "\t" : " ") : "\n"
    }
    out += t
    last = p.frame
  }
  return out
}

/// What a window surely hides of what's behind it: all of it but its rounded corners, as two rectangles.
func solid(_ r: CGRect, corner: CGFloat = 20) -> [CGRect] {
  [r.insetBy(dx: min(corner, r.width / 2), dy: 0), r.insetBy(dx: 0, dy: min(corner, r.height / 2))].filter { $0.width > 0 && $0.height > 0 }
}

/// Top to bottom, and left to right along one line: the order lines() reads them in.
func readingOrder<T>(_ items: [T], _ frame: (T) -> CGRect) -> [T] {
  var rows: [[T]] = []
  for item in items.sorted(by: { frame($0).midY < frame($1).midY }) {
    let f = frame(item)
    if let first = rows.last?.first.map(frame), min(first.maxY, f.maxY) - max(first.minY, f.minY) > 0.5 * min(first.height, f.height) { rows[rows.count - 1].append(item) } else { rows.append([item]) }
  }
  return rows.flatMap { row in row.sorted { frame($0).minX < frame($1).minX } }
}

/// The same rectangle, give or take what macOS rounds.
func near(_ a: CGRect, _ b: CGRect, by d: CGFloat = 3) -> Bool { abs(a.minX - b.minX) <= d && abs(a.minY - b.minY) <= d && abs(a.width - b.width) <= d && abs(a.height - b.height) <= d }

// MARK: a picture of part of a screen

/// A `part` from outside: fractions of a window or a screen, cut to it. Nil when nothing is left of it.
func sane(part v: Any?) -> CGRect? {
  guard let d = v as? [String: Any], let x = sane(d["x"]), let y = sane(d["y"]), let w = sane(d["width"]), let h = sane(d["height"]), w > 0, h > 0 else { return nil }
  let inside = CGRect(x: x, y: y, width: w, height: h).intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
  return inside.width > 0 && inside.height > 0 ? inside : nil
}

/// That part of a window or screen, in whole points; all of it without one.
func portion(_ frame: CGRect, _ part: CGRect?) -> CGRect {
  guard let p = part else { return frame }
  // a hair off each edge first, so that 0.1 + 0.2 of a window doesn't take a point more
  let left = (frame.minX + p.minX * frame.width + 0.001).rounded(.down), top = (frame.minY + p.minY * frame.height + 0.001).rounded(.down)
  let right = max(left + 1, (frame.minX + p.maxX * frame.width - 0.001).rounded(.up)), bottom = max(top + 1, (frame.minY + p.maxY * frame.height - 0.001).rounded(.up))
  return CGRect(x: left, y: top, width: right - left, height: bottom - top).intersection(frame)
}

/// A notification banner, or a small alert, is no bigger than this. A banner app's window that is, is a
/// see-through sheet or a list, with banners in it.
func bannerSized(_ r: CGRect) -> Bool { r.width <= 500 && r.height <= 400 }

/// A window as the window server lists it: what a picture's choices are made from.
struct Pane { let id: UInt32; let pid: Int32; let app: String; let name: String; let frame: CGRect; let layer: Int }

/// The windows over a picture of part of a screen, front to back, and which of them it leaves out and paints
/// over. Nothing here asks macOS anything: check/logic.swift tries it on made-up windows.
struct Stack {
  let panes: [Pane]
  /// Bubble AI's own (left out, never painted), and private ones (left out, painted where they'd show)
  let own: Set<UInt32>, hidden: Set<UInt32>
  /// see-through, or kept out of captures: they hide nothing behind them
  private let clear: Set<UInt32>
  /// where a private window that may be see-through really has something: only that is painted
  private let parts: [UInt32: [CGRect]]

  /// `privately`: whether a browser's window shows something private, which the rules alone can't say.
  /// `insides`: where a window that may be see-through really has something.
  init(_ panes: [Pane], _ rules: Rules, privately: (Pane) -> Bool = { _ in false }, insides: (Pane) -> [CGRect] = { [$0.frame] }, clear: Set<UInt32> = []) {
    let own = Set(panes.filter { rules.own.contains($0.pid) }.map(\.id))
    let hidden = Set(panes.filter { !own.contains($0.id) && (rules.hides(app: $0.app, name: $0.name) || privately($0)) }.map(\.id))
    var parts: [UInt32: [CGRect]] = [:]
    for p in panes where hidden.contains(p.id) && rules.maySeeThrough(app: p.app, name: p.name, layer: p.layer) { parts[p.id] = insides(p) }
    self.panes = panes
    self.own = own
    self.hidden = hidden
    self.parts = parts
    self.clear = clear.union(parts.keys)
  }

  /// Never in the picture.
  var leftOut: Set<UInt32> { own.union(hidden) }
  /// The windows to name to ScreenCaptureKit: the ones to leave out or, in a test (`only`), the ones to put in.
  func named(only: Bool) -> Set<UInt32> { only ? Set(panes.map(\.id)).subtracting(leftOut) : leftOut }
  /// Private windows ScreenCaptureKit doesn't list (`listed` is what it does) can't be left out, so they may be in
  /// the picture: all of where they are is painted then.
  func inPicture(listed: Set<UInt32>) -> Set<UInt32> { hidden.subtracting(listed) }
  /// Where a private window would have shown, painted so its person sees that something was left out. `whole`: it may
  /// really be in the picture, so also where it's thought to be see-through.
  func greyed(_ id: UInt32, in rect: CGRect, whole: Bool = false) -> [CGRect] {
    guard hidden.contains(id) else { return [] }
    let shows = showing(id, in: rect)
    guard !whole, let there = parts[id] else { return shows }
    return shows.flatMap { s in there.map { s.intersection($0) } }.filter { area($0) > 0 }
  }

  /// What's in front of the window at `i` and surely hides what's under it, leaving out the windows of `but`.
  /// Bubble AI's own windows are left out of pictures, so they hide nothing. Only normal windows count: the
  /// Dock's, for one, covers the whole screen and hides none of it.
  private func over(_ i: Int, but pid: Int32?) -> [CGRect] {
    panes[..<i].filter { $0.layer == 0 && $0.pid != pid && !own.contains($0.id) && !clear.contains($0.id) }.flatMap { solid($0.frame) }
  }
  /// The parts of the picture a window may show in. `others`: as covered by other apps only.
  func showing(_ id: UInt32, in rect: CGRect, others: Bool = false) -> [CGRect] {
    guard let i = panes.firstIndex(where: { $0.id == id }) else { return [] }
    return subtract(panes[i].frame.intersection(rect), over(i, but: others ? panes[i].pid : nil))
  }
  /// The parts of the picture a secret box may show in: within its app's windows, less what's in front. A box on
  /// a window itself (`on`) is also hidden by the app's `whole` windows in front of that window; one on a sheet
  /// or a popover (their edges are see-through) only by other apps' windows.
  func showing(box: CGRect, of pid: Int32, on window: UInt32?, whole: Set<UInt32>, in rect: CGRect) -> [CGRect] {
    let inside = box.intersection(rect)
    let at = window.flatMap { id in panes.firstIndex { $0.id == id } }
    guard !inside.isNull, let top = at ?? panes.firstIndex(where: { $0.pid == pid && $0.frame.intersects(inside) }) else { return [] }
    let covering = over(top, but: pid) + (at == nil ? [] : panes[..<top].filter { $0.pid == pid && whole.contains($0.id) && !clear.contains($0.id) }.flatMap { solid($0.frame) })
    return panes.filter { $0.pid == pid }.flatMap { subtract(inside.intersection($0.frame), covering) }
  }
}
