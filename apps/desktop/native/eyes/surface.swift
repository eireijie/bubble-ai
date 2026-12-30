// What is shared, watched or recorded: one display or one window. Never more than what was picked.
import CoreGraphics
import Foundation

enum Surface: Equatable {
  case display(UInt32), window(CGWindowID)

  /// A MacSurface as the page and the Mac app name it (core/mac-work.ts); `none` isn't one to watch.
  init?(_ v: Any?) {
    guard let d = v as? [String: Any] else { return nil }
    let id = (d["id"] as? NSNumber)?.uint32Value ?? (d["id"] as? String).flatMap { UInt32($0) }
    switch (d["kind"] as? String, id) {
    case ("display", let id?): self = .display(id)
    case ("window", let id?): self = .window(id)
    default: return nil
    }
  }
}

/// Is a window, and the thing in it, part of what's shared? The shared window itself, or its sheet, menu or
/// popover; any window when a screen is shared (whoever asks checks it's on that screen).
func belongs(_ surface: Surface, _ w: Win, _ found: Found?, _ rules: Rules) -> Bool {
  guard case .window(let id) = surface else { return true }
  if w.id == id { return true }
  guard let shared = window(id, rules), shared.pid == w.pid else { return false }
  if w.layer != 0 { return true }
  guard let top = found.flatMap({ ([$0.thing] + $0.above).last?.frame }) else { return false }
  return near(top, shared.frame)
}
