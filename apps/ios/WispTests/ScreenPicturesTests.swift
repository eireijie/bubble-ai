import SwiftUI
import XCTest
@testable import Wisp

/**
 * Pictures of screens, light and dark, without a window (PICTURES_DIR says where; without it nothing is made).
 * SwiftUI draws them itself, so what UIKit draws (menus, text fields, scroll views, glass) isn't in them.
 */
enum ScreenPicturesTests {
  @MainActor static func save(_ name: String, width: CGFloat = 390, height: CGFloat? = nil, _ view: some View) throws {
    guard let dir = ProcessInfo.processInfo.environment["PICTURES_DIR"], !dir.isEmpty else { throw XCTSkip("PICTURES_DIR isn't set") }
    for scheme in [ColorScheme.light, .dark] {
      let r = ImageRenderer(content: view.frame(width: width, height: height).background(Palette.ground).environment(\.colorScheme, scheme))
      r.scale = 2
      var data: Data?
      UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light).performAsCurrent { data = r.uiImage?.pngData() }
      try XCTUnwrap(data, "\(name) didn't draw").write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(scheme == .dark ? "dark" : "light").png"))
    }
  }
}
