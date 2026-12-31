import XCTest

/**
 * The foundation: four tabs, the settings sheet, Explore, the + menu, search and a chat's top bar,
 * against WispUITests/Fixtures/hub.py. Set BUBBLE_SHOTS to a folder to also save screenshots there.
 */
@MainActor
final class NavigationTests: XCTestCase {
  private let app = XCUIApplication()

  func testFourTabsSettingsAndChat() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let hub = envVar("HUB", in: environment), hub.hasPrefix("http"),
          let token = envVar("TOKEN", in: environment), !token.isEmpty, !token.hasPrefix("$(") else {
      throw XCTSkip("Set BUBBLE_HUB and BUBBLE_TOKEN, pointing at WispUITests/Fixtures/hub.py.")
    }
    continueAfterFailure = false
    app.launchEnvironment["BUBBLE_HUB"] = hub
    app.launchEnvironment["BUBBLE_TOKEN"] = token
    app.launch()

    XCTAssertTrue(app.buttons["tab-chats"].waitForExistence(timeout: 30))
    for id in ["tab-chats", "tab-computers", "tab-memory", "tab-marketplace", "home-initials", "home-explore"] { XCTAssertTrue(app.buttons[id].exists, id) }
    XCTAssertFalse(app.buttons["tab-more"].exists, "More moved into Explore")
    XCTAssertFalse(app.buttons["tab-profile"].exists, "Profile is a sheet from your initials")
    XCTAssertFalse(app.buttons["tab-you"].exists, "The You tab is gone")
    settle(); shot("home")

    // + menu
    app.buttons["new-menu"].tap()
    XCTAssertTrue(app.buttons["New chat"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["New team"].exists)
    XCTAssertTrue(app.buttons["New agent"].exists || app.buttons["Teams"].exists)
    settle(); shot("new-menu")
    app.buttons["New chat"].tap()
    settle(); shot("new-chat")
    app.buttons["Close"].firstMatch.tap()

    // Explore from the compass: Activity, Agents (and Teams), Usage and Help
    app.buttons["home-explore"].tap()
    XCTAssertTrue(app.buttons["profile-agents"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["explore-activity"].exists)
    XCTAssertTrue(app.buttons["you-usage"].exists)
    XCTAssertTrue(app.buttons["profile-help"].exists)
    for id in ["profile-needs-you", "profile-working", "profile-tasks", "profile-finish-setup", "explore-teams"] { XCTAssertFalse(app.buttons[id].exists, id) }
    settle(); shot("explore")
    app.buttons["profile-agents"].tap(); settle(); shot("agents")
    XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "agent-tile").firstMatch.exists)
    app.buttons["explore-teams"].tap(); settle(); shot("teams")
    XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "team-row").firstMatch.exists)
    app.buttons["agents-back"].tap(); settle()
    app.buttons["explore-activity"].tap(); settle(); shot("activity")
    app.buttons["activity-working"].tap(); settle(); shot("activity-working")
    app.buttons["activity-needs"].tap(); settle(); shot("inbox")
    XCTAssertTrue(app.buttons["inbox-done"].exists)
    app.buttons["Back"].firstMatch.tap(); settle()
    app.buttons["you-usage"].tap(); settle(); shot("usage")
    app.buttons["Back"].firstMatch.tap(); settle()
    app.buttons["explore-close"].tap(); settle()

    // your settings from your initials: nothing but settings
    app.buttons["home-initials"].tap()
    XCTAssertTrue(app.buttons["profile-settings-you"].waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["profile-agents"].exists, "Agents is in Explore")
    settle(); shot("settings")
    app.buttons["profile-workspace"].tap()
    XCTAssertTrue(app.buttons["org-join"].waitForExistence(timeout: 5))
    settle(); shot("organizations")
    app.buttons["Back"].firstMatch.tap(); settle()
    app.buttons["profile-close"].tap(); settle()
    tab("tab-computers"); settle()
    tab("tab-chats"); settle()

    // a chat
    let chat = app.buttons.containing(NSPredicate(format: "label CONTAINS 'general'")).firstMatch
    XCTAssertTrue(chat.waitForExistence(timeout: 10))
    chat.tap()
    XCTAssertTrue(app.buttons["chat-back"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["chat-more"].exists)
    XCTAssertTrue(app.textFields["composer-field"].exists || app.textViews["composer-field"].exists)
    settle(); shot("chat")
    app.buttons["chat-back"].tap()
    XCTAssertTrue(app.buttons["tab-chats"].waitForExistence(timeout: 5))
  }

  /** a tab you left stays built behind the one in front, and the test sees its bar too */
  private func tab(_ id: String) { app.buttons.matching(identifier: id).allElementsBoundByIndex.first { $0.isHittable }?.tap() }

  private func settle() { Thread.sleep(forTimeInterval: 1.2) }

  private func shot(_ name: String) {
    let screenshot = app.screenshot()
    let image = XCTAttachment(screenshot: screenshot)
    image.name = name; image.lifetime = .keepAlways; add(image)
    if let folder = ProcessInfo.processInfo.environment["BUBBLE_SHOTS"], !folder.isEmpty {
      try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
    }
  }
}
