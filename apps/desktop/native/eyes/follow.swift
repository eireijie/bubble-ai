// The scroll wheel, heard only while there are windows to tell of: a mark on a page hides while that page scrolls.
// All that's ever said is which of those windows the wheel turned over: not how far, and nothing of what's there.
import CoreGraphics
import Foundation

/// When `scrolled` is said while a wheel turns over one window: at the first turn, at most ten times a second as it goes
/// on, and once more 150 ms after the last. Times are seconds on any clock that only goes forward.
struct Scrolling {
  private var said = -Double.infinity, last = -Double.infinity
  /// The wheel turned: is that said now?
  mutating func turned(_ t: Double) -> Bool {
    last = t
    if t - said < 0.1 { return false }
    said = t
    return true
  }
  /// When the last word is due.
  var due: Double { last + 0.15 }
  /// Has the wheel been still long enough to say the last word? The next turn is then a first one again.
  mutating func stopped(_ t: Double) -> Bool {
    if t < due { return false }
    said = -.infinity
    return true
  }
}

final class Following {
  private let work = DispatchQueue(label: "following", qos: .userInitiated)

  // Everything below is only touched on `work`.
  private var windows = Set<CGWindowID>()
  private var tap: Tap?
  private var wheels: [CGWindowID: Scrolling] = [:]
  /// windows whose last word is still to be said
  private var owed = Set<CGWindowID>()
  /// the window last found under the pointer: a wheel turns many times a second, mostly in one place
  private var looked: (at: CGPoint, when: Double, window: CGWindowID?)?

  /// {op:"follow"}: these windows and no others. Without one that's there, nothing is heard.
  func follow(_ ids: [CGWindowID], _ rules: Rules) throws {
    try work.sync {
      windows = Set(ids.filter { window($0, rules) != nil })
      owed.formIntersection(windows)
      wheels = wheels.filter { windows.contains($0.key) }
      looked = nil
      if windows.isEmpty {
        tap?.stop()
        tap = nil
      } else if tap == nil {
        tap = Tap([.scrollWheel], only: rules.only) { [weak self] _, event in
          let p = event.location
          self?.work.async { self?.turned(p) }
        }
        if tap == nil {
          windows = []
          throw fail("Bubble AI needs Accessibility turned on in System Settings, Privacy & Security.", "no-permission")
        }
      }
    }
  }

  private func turned(_ p: CGPoint) {
    // a locked Mac: whoever turns it isn't at these windows
    guard !windows.isEmpty, !lockedNow, let r = rules.now else { return }
    let t = ProcessInfo.processInfo.systemUptime
    if looked.map({ $0.at != p || t - $0.when > 0.25 }) ?? true { looked = (p, t, under(p, r)) }
    guard let id = looked?.window, windows.contains(id) else { return }
    if wheels[id, default: Scrolling()].turned(t) { say(id) }
    if owed.insert(id).inserted { wait(id) }
  }
  /// The front window at the pointer; none on Bubble AI's own.
  private func under(_ p: CGPoint, _ r: Rules) -> CGWindowID? {
    if landsOnOwn(p, r) { return nil }
    // the Dock's window and others that cover a whole screen are only there where something is in them
    guard let w = onScreen(r).first(where: { $0.frame.contains(p) && !seesThrough($0) }), !r.hides(app: w.app, name: w.name) else { return nil }
    return w.id
  }
  private func wait(_ id: CGWindowID) {
    let left = max(0.001, (wheels[id]?.due ?? 0) - ProcessInfo.processInfo.systemUptime)
    work.asyncAfter(deadline: .now() + left) { [self] in
      guard owed.contains(id) else { return }
      if wheels[id]?.stopped(ProcessInfo.processInfo.systemUptime) != true { return wait(id) }
      owed.remove(id)
      say(id)
    }
  }
  private func say(_ id: CGWindowID) { tell("scrolled", ["window": Int(id)]) }
}
let following = Following()
