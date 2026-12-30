import XCTest

/** Walks every settings page of a signed-in workspace and saves a screenshot of each (set BUBBLE_HUB, BUBBLE_TOKEN, BUBBLE_SHOTS). */
@MainActor
final class SettingsShotsTests: XCTestCase {
  private let app = XCUIApplication()

  func testSettingsPages() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let hub = envVar("HUB", in: environment), hub.hasPrefix("http"),
          let token = envVar("TOKEN", in: environment), !token.isEmpty else {
      throw XCTSkip("Set BUBBLE_HUB and BUBBLE_TOKEN to walk the settings pages.")
    }
    continueAfterFailure = true
    app.launchEnvironment["BUBBLE_HUB"] = hub
    app.launchEnvironment["BUBBLE_TOKEN"] = token
    app.launch()
    XCTAssertTrue(app.buttons["tab-chats"].waitForExistence(timeout: 30))
    app.buttons["home-initials"].tap()
    Thread.sleep(forTimeInterval: 1.5)
    shot("00-sheet")
    // the profile's own pages, then each Settings page and what it holds
    for (id, screen) in [("you-profile", "profile"), ("profile-workspace", "workspace-page"), ("profile-settings-about", "about")] {
      visit(id, screen)
    }
    let groups: [(String, String, [(String, String)])] = [
      ("profile-settings-you", "settings-you", [("settings-profile", "profile"), ("settings-notifications", "notifications"), ("settings-appearance", "appearance"), ("settings-behavior", "behavior"), ("settings-voice", "voice")]),
      ("profile-settings-agents", "settings-agents-page", [("settings-agents", "agent-policy"), ("settings-agent-defaults", "agent-defaults"), ("settings-connections", "connections"), ("ai-harnesses", "harnesses"), ("settings-usage", "usage")]),
      ("profile-settings-devices", "computers-and-devices", [("settings-agent-computers", "computers-settings"), ("settings-mobile", "mobile"), ("settings-devices", "devices-settings")]),
      ("profile-settings-privacy", "settings-privacy", [("settings-security", "security"), ("settings-people", "people"), ("settings-data", "data")]),
    ]
    for (id, screen, pages) in groups {
      guard reveal(id), let row = first(id) else { XCTFail("missing row \(id)"); continue }
      row.tap()
      XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "screen-" + screen).firstMatch.waitForExistence(timeout: 10), "screen-\(screen)")
      shot(screen)
      for (id, screen) in pages { visit(id, screen) }
      (first("settings-back") ?? app.buttons["Back"].firstMatch).tap()
      Thread.sleep(forTimeInterval: 1)
    }
  }

  private func visit(_ id: String, _ screen: String) {
    guard reveal(id), let row = first(id) else { return XCTFail("missing row \(id)") }
    row.tap()
    let marker = app.descendants(matching: .any).matching(identifier: "screen-" + screen).firstMatch
    XCTAssertTrue(marker.waitForExistence(timeout: 10), "screen-\(screen)")
    Thread.sleep(forTimeInterval: 1.5)
    shot(screen)
    let back = app.buttons["settings-back"].exists ? app.buttons["settings-back"].firstMatch : app.buttons["Back"].firstMatch
    if back.exists { back.tap() } else { app.navigationBars.buttons.element(boundBy: 0).tap() }
    Thread.sleep(forTimeInterval: 0.6)
  }

  private func first(_ id: String) -> XCUIElement? {
    let element = app.descendants(matching: .any).matching(identifier: id).firstMatch
    return element.exists ? element : nil
  }

  private func reveal(_ id: String) -> Bool {
    if let element = first(id), element.isHittable { return true }
    for _ in 0..<8 { app.swipeUp(); if let element = first(id), element.isHittable { return true } }
    for _ in 0..<10 { app.swipeDown(); if let element = first(id), element.isHittable { return true } }
    return false
  }

  private func shot(_ name: String) {
    let screenshot = app.screenshot()
    let image = XCTAttachment(screenshot: screenshot)
    image.name = name; image.lifetime = .keepAlways; add(image)
    if let folder = ProcessInfo.processInfo.environment["BUBBLE_SHOTS"], !folder.isEmpty {
      try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
    }
  }
}
