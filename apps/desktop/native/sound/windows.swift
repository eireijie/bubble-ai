// The windows of the apps asked about, and which of those apps are browsers. A browser's sound can't be told
// apart by window, so the Mac app hears one only when it has seen every window it has.
import AppKit
import CoreGraphics
import Foundation

/// Every window there is, not only those showing: one on another desktop or in the Dock can play sound too.
func windowsAnswer(_ id: Int, _ pids: [Int32]) -> [String: Any] {
  let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  let browsers = pids.filter { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier.map(isBrowserApp) == true }
  return ["id": id, "windows": ordinary(list, of: Set(pids)).map { ["id": $0.id, "pid": Int($0.pid)] }, "browsers": browsers.map { Int($0) }]
}
