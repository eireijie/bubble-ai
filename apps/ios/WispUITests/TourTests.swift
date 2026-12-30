import XCTest

@MainActor
final class TourTests: XCTestCase {
  private let app = XCUIApplication()

  func testTour() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let hub = envVar("HUB", in: environment), hub.hasPrefix("http"),
          let token = envVar("TOKEN", in: environment), !token.isEmpty, !token.hasPrefix("$(") else {
      throw XCTSkip("Set BUBBLE_HUB and BUBBLE_TOKEN to tour a signed-in workspace.")
    }
    continueAfterFailure = false
    app.launchEnvironment["BUBBLE_HUB"] = hub
    app.launchEnvironment["BUBBLE_TOKEN"] = token
    app.launch()
    XCTAssertTrue(app.buttons["tab-chats"].waitForExistence(timeout: 30), "The test session must reach Bubble AI.")
    for id in ["tab-chats", "tab-computers", "tab-memory", "tab-marketplace", "home-initials", "home-explore", "new-menu"] { XCTAssertTrue(app.buttons[id].exists, id) }
    XCTAssertFalse(app.buttons["tab-more"].exists, "More moved into Explore")
    press("home-explore")

    open("explore-activity"); open("activity-tasks")
    shot("tasks")
    if let task = first("task-row") { task.tap(); shot("task-detail"); back() }
    else { shot("task-detail", note: "No tasks; detail is unavailable in this workspace.") }
    back()
    press("explore-close")

    press("tab-memory"); shot("memory")
    // pull the Vault's sheet up to reach its list
    press("vault-grabber")
    // Folders are native navigation rows; descend until a note is available.
    var depth = 0
    while first("note-row") == nil && depth < 6 {
      guard let folder = first("memory-folder") else { break }
      folder.tap(); depth += 1
    }
    if let note = first("note-row") {
      note.tap(); shot("note")
      if let edit = first("edit-note") { edit.tap(); shot("note-edit"); app.buttons["Cancel"].tap() }
      else { shot("note-edit", note: "This account has read-only access to the note.") }
      back()
    } else {
      shot("note", note: "No accessible notes.")
      shot("note-edit", note: "No note is available to edit.")
    }
    for _ in 0..<depth { back() }

    // your initials open your settings
    press("tab-chats"); press("home-initials")
    open("profile-settings-you"); shot("settings-you")
    open("settings-profile"); shot("profile"); back()
    back()
    open("profile-settings-privacy")
    if reveal("settings-people") { open("settings-people"); shot("people"); back() }
    else { shot("people", note: "Not available in this workspace.") }
    back()
    open("profile-workspace"); shot("workspace-page"); back()
    press("profile-close")
    press("home-explore")
    open("profile-agents")
    if let agent = first("agent-tile") {
      agent.tap()
      XCTAssertTrue(app.buttons["agent-sessions"].waitForExistence(timeout: 10), "the agent's page")
      press("agent-tab-setup")
      open("setup-routines"); shot("routines", note: "Its routines."); back()
    } else {
      shot("routines", note: "Add an agent to use routines.")
    }
  }

  private func first(_ id: String) -> XCUIElement? {
    let element = app.descendants(matching: .any).matching(identifier: id).firstMatch
    return element.exists ? element : nil
  }
  /** Tabs opened before are kept behind the one in front, with their own buttons: the one that can be touched. */
  private func press(_ id: String) {
    let all = app.buttons.matching(identifier: id)
    XCTAssertTrue(all.firstMatch.waitForExistence(timeout: 5), "Missing button: \(id)")
    (all.allElementsBoundByIndex.first { $0.isHittable } ?? all.firstMatch).tap()
  }
  @discardableResult private func reveal(_ id: String) -> Bool {
    if let element = first(id), element.isHittable { return true }
    for _ in 0..<6 {
      app.swipeUp()
      if let element = first(id), element.isHittable { return true }
    }
    for _ in 0..<6 {
      app.swipeDown()
      if let element = first(id), element.isHittable { return true }
    }
    return false
  }
  private func open(_ id: String) {
    XCTAssertTrue(reveal(id), "Missing navigation: \(id)")
    first(id)?.tap()
    if let screen = Self.screens[id] { waitForScreen(screen) } else { Thread.sleep(forTimeInterval: 1.2) }
  }
  /** a row, and the page it opens; pages without a name of their own just get a moment */
  private static let screens = ["activity-tasks": "tasks", "profile-settings-you": "settings-you", "settings-profile": "profile", "profile-settings-privacy": "settings-privacy",
    "settings-people": "people", "profile-workspace": "workspace-page"]
  private func waitForScreen(_ id: String) {
    let screen = app.descendants(matching: .any).matching(identifier: "screen-" + id).firstMatch
    XCTAssertTrue(screen.waitForExistence(timeout: 10), "Missing destination: \(id)")
    // lists never report hittable, so wait for the push transition to settle instead
    var last = screen.frame
    for _ in 0..<40 {
      Thread.sleep(forTimeInterval: 0.15)
      let frame = screen.frame
      // (the name can be on any part of the page, its title in the middle too)
      if frame == last && app.frame.contains(CGPoint(x: frame.midX, y: app.frame.midY)) { return }
      last = frame
    }
    XCTFail("\(id) never settled on screen")
  }
  private func back() {
    // settings pages draw their own back circle
    let own = app.buttons["settings-back"].firstMatch
    if own.exists { own.tap(); Thread.sleep(forTimeInterval: 0.8); return }
    // the redrawn pages draw their own too
    let page = app.buttons["Back"].firstMatch
    let button = page.exists ? page : app.navigationBars.buttons.element(boundBy: 0)
    XCTAssertTrue(button.exists)
    button.tap()
    Thread.sleep(forTimeInterval: 0.8) // both pages are there while one slides away
  }
  private func shot(_ name: String, note: String? = nil) {
    if note == nil { waitForScreen(name) }
    let image = XCTAttachment(screenshot: app.screenshot())
    image.name = name; image.lifetime = .keepAlways; add(image)
    if let note {
      let explanation = XCTAttachment(string: note)
      explanation.name = "\(name)-availability"; explanation.lifetime = .keepAlways; add(explanation)
    }
  }
}

/** UI tests run in their own process, outside the application module. */
func envVar(_ suffix: String, in environment: [String: String] = ProcessInfo.processInfo.environment) -> String? {
  func resolved(_ value: String?) -> String? {
    guard let value, !value.hasPrefix("$(") else { return nil }
    return value
  }
  return resolved(environment["BUBBLE_" + suffix]) ?? resolved(environment["WISP_" + suffix]) ?? resolved(environment["WARREN_" + suffix])
}
