import XCTest
@testable import Wisp

/**
 * Guards on how the two targets are signed. The app's first Keychain group is where its own sign-in
 * goes; put the shared one first and the widget extension could read it.
 */
final class WidgetBuildTests: XCTestCase {
  /** apps/ios, found from this file (the simulator reads the Mac's disk) */
  private var root: URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent() }

  private func plist(_ path: String) throws -> [String: Any] {
    let data = try Data(contentsOf: root.appendingPathComponent(path))
    return try XCTUnwrap(PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any], path)
  }

  private let own = "$(AppIdentifierPrefix)ai.bubbleai.ios"
  private let shared = "$(AppIdentifierPrefix)ai.bubbleai.shared"

  func testTheAppsOwnKeychainGroupComesFirstAndTheWidgetHasOnlyTheSharedOne() throws {
    let app = try plist("Wisp/Wisp.entitlements"), widgets = try plist("WispWidgets/WispWidgets.entitlements")
    XCTAssertEqual(app["keychain-access-groups"] as? [String], [own, shared])
    XCTAssertEqual(widgets["keychain-access-groups"] as? [String], [shared])
    XCTAssertEqual(app["com.apple.security.application-groups"] as? [String], [WidgetStore.appGroup])
    XCTAssertEqual(widgets["com.apple.security.application-groups"] as? [String], [WidgetStore.appGroup])
  }

  func testBothTargetsNameTheSharedGroupAndTheExtensionIsAWidgetExtension() throws {
    let app = try plist("Wisp/Info.plist"), widgets = try plist("WispWidgets/Info.plist")
    XCTAssertEqual(app["BubbleKeychainGroup"] as? String, shared)
    XCTAssertEqual(widgets["BubbleKeychainGroup"] as? String, shared)
    XCTAssertEqual(app["NSSupportsLiveActivities"] as? Bool, true)
    XCTAssertEqual((widgets["NSExtension"] as? [String: Any])?["NSExtensionPointIdentifier"] as? String, "com.apple.widgetkit-extension")
    XCTAssertEqual((widgets["NSAppTransportSecurity"] as? NSDictionary), app["NSAppTransportSecurity"] as? NSDictionary)
  }

  /** what was actually built: the extension is inside the app, and the app turns widgets on */
  @MainActor func testTheAppCarriesTheExtension() throws {
    XCTAssertTrue(WidgetSync.hasExtension)
    let group = try XCTUnwrap(Bundle.main.object(forInfoDictionaryKey: "BubbleKeychainGroup") as? String)
    XCTAssertTrue(group.hasSuffix("ai.bubbleai.shared"), group)
  }
}
