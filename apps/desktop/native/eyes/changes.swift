// What makes a change worth telling, from small pictures of what's shared: a blinking caret or a ticking dot
// isn't one, and something that never stops moving is told less often. Plain logic, like steps.swift:
// watch.swift feeds it, and check/logic.swift can try it without a screen.
import CoreGraphics
import Foundation

/// A small picture: BGRA, four bytes a pixel, rows with no padding.
struct Picture { let width: Int, height: Int; let bytes: [UInt8] }

/// Do two pictures of one size differ at this pixel? Faint differences (smoothed edges) don't count.
private func differs(_ a: Picture, _ b: Picture, _ i: Int) -> Bool {
  let p = i * 4
  return abs(Int(a.bytes[p]) - Int(b.bytes[p])) > 24 || abs(Int(a.bytes[p + 1]) - Int(b.bytes[p + 1])) > 24 || abs(Int(a.bytes[p + 2]) - Int(b.bytes[p + 2])) > 24
}
private func box(_ pixels: [Int], _ width: Int) -> CGRect {
  var left = Int.max, top = Int.max, right = 0, bottom = 0
  for p in pixels {
    left = min(left, p % width); right = max(right, p % width)
    top = min(top, p / width); bottom = max(bottom, p / width)
  }
  return CGRect(x: left, y: top, width: right - left + 1, height: bottom - top + 1)
}

/// Where `b` differs from `a`: a box round each patch of pixels that changed, in pixels. Patches a pixel apart
/// are one.
func patches(_ a: Picture, _ b: Picture) -> [CGRect] {
  let w = b.width, h = b.height
  guard a.width == w, a.height == h else { return [CGRect(x: 0, y: 0, width: w, height: h)] }
  var changed = [Bool](repeating: false, count: w * h), found: [Int] = []
  for i in 0..<(w * h) where differs(a, b, i) {
    changed[i] = true
    found.append(i)
  }
  // much of it changed: one box, nothing to sort out
  if found.count > w * h / 20 { return [box(found, w)] }
  var out: [CGRect] = []
  for start in found where changed[start] {
    changed[start] = false
    var patch = [start], next = 0
    while next < patch.count {
      let x = patch[next] % w, y = patch[next] / w
      next += 1
      for ny in max(0, y - 2)...min(h - 1, y + 2) {
        for nx in max(0, x - 2)...min(w - 1, x + 2) where changed[ny * w + nx] {
          changed[ny * w + nx] = false
          patch.append(ny * w + nx)
        }
      }
    }
    out.append(box(patch, w))
  }
  return out
}

/// A caret or a blinking dot, in screen points.
func tooSmall(_ r: CGRect) -> Bool { r.width <= 4 && r.height <= 40 || r.width <= 6 && r.height <= 6 }

/// The last two different pictures of what's shared.
struct Frames {
  private var last: Picture?, before: Picture?
  /// there's a picture to compare the next one with
  var begun: Bool { last != nil }

  /// What's new in `now`, as boxes in screen points from the picture's corner (`scale`: points a pixel). Something
  /// small that only went back to how it was two pictures ago (a blinking cursor) isn't new, unless the app itself
  /// said something changed. The first picture, or one of another size, is only what to compare with.
  mutating func news(_ now: Picture, scale: CGFloat, said: Bool) -> [CGRect] {
    guard let was = last, was.width == now.width, was.height == now.height else {
      last = now
      before = nil
      return []
    }
    let all = patches(was, now)
    if all.isEmpty { return [] }
    let points = { (r: CGRect) in CGRect(x: r.minX * scale, y: r.minY * scale, width: r.width * scale, height: r.height * scale) }
    var news = all.filter { !tooSmall(points($0)) }
    if !said, let old = before, old.width == now.width, news.allSatisfy({ points($0).width <= 20 && points($0).height <= 40 }),
      news.allSatisfy({ r in (Int(r.minY)..<Int(r.maxY)).allSatisfy { y in (Int(r.minX)..<Int(r.maxX)).allSatisfy { !differs(old, now, y * now.width + $0) } } }) {
      news = []
    }
    before = was
    last = now
    return news.map(points)
  }
}

/// When a change may be told: at most one a second, and something that hasn't stopped for five (a video) only
/// every five. Times are seconds on any clock that only goes forward.
struct Pace {
  private var last = -Double.infinity, seen = -Double.infinity, since = 0.0
  /// Something changed at `t`.
  mutating func saw(_ t: Double) {
    if t - seen > 1.7 { since = t }
    seen = t
  }
  /// The soonest after `t` that it may be told.
  func next(_ t: Double) -> Double { max(t, last + (seen - since >= 5 ? 5 : 1)) }
  mutating func told(_ t: Double) { last = t }
}
