// macOS's own sign on a window that's being shared, for bubble-eyes and bubble-hands alike.
import CoreGraphics

/// While a window is shared, macOS lays a little window over its close buttons to say so, and gives it to that
/// window's own app: in front of it, and nothing of the app's. `windows` are front to back; gives which they are.
func sharingBadges(_ windows: [(pid: Int32, layer: Int, frame: CGRect)]) -> Set<Int> {
  Set(windows.indices.filter { i in
    let b = windows[i]
    guard b.layer == 0, b.frame.width <= 120, b.frame.height <= 32 else { return false }
    return windows[(i + 1)...].contains { w in
      w.pid == b.pid && w.layer == 0 && w.frame.height > b.frame.height * 2 && w.frame.contains(b.frame) && b.frame.minX - w.frame.minX < 24 && b.frame.minY - w.frame.minY < 24
    }
  })
}
