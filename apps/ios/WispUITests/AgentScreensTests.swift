import XCTest

/**
 * Walks the agent screens against `hub.py --agents`: an agent's profile and every page under it, Edit, Look,
 * New agent and Bring an agent in. Set BUBBLE_HUB, BUBBLE_TOKEN, and BUBBLE_SHOTS for screenshots.
 */
@MainActor
final class AgentScreensTests: XCTestCase {
  private let app = XCUIApplication()

  func testAgentScreens() throws {
    let environment = ProcessInfo.processInfo.environment
    guard let hub = envVar("HUB", in: environment), hub.hasPrefix("http"),
          let token = envVar("TOKEN", in: environment), !token.isEmpty else {
      throw XCTSkip("Set BUBBLE_HUB and BUBBLE_TOKEN, pointing at WispUITests/Fixtures/hub.py --agents.")
    }
    continueAfterFailure = false
    app.launchEnvironment["BUBBLE_HUB"] = hub
    app.launchEnvironment["BUBBLE_TOKEN"] = token
    app.launch()
    XCTAssertTrue(app.buttons["home-explore"].waitForExistence(timeout: 30))
    app.buttons["home-explore"].tap()
    XCTAssertTrue(app.buttons["profile-agents"].waitForExistence(timeout: 8))
    app.buttons["profile-agents"].tap(); settle()
    shot("agents-list")
    app.descendants(matching: .any).matching(identifier: "agent-tile").firstMatch.tap()
    XCTAssertTrue(app.buttons["agent-sessions"].waitForExistence(timeout: 10))
    settle(); shot("profile")

    open("agent-sessions"); shot("sessions"); back()
    // Setup: the model changes right there, and each row opens its page
    pick("setup"); shot("tab-setup")
    XCTAssertTrue(app.buttons["agent-effort"].exists)
    XCTAssertFalse(app.descendants(matching: .any)["model-effort"].exists, "the slider is only over the message box")
    app.buttons["agent-model"].tap(); settle(); shot("models")
    if app.buttons["model-more"].exists { app.buttons["model-more"].tap(); settle(); shot("models-all") }
    back()
    for id in ["agent-harness", "setup-computer", "setup-permissions", "setup-apps", "setup-routines", "setup-memory"] {
      open(id); shot(id)
      if id == "setup-routines" {
        if app.buttons["routine-new"].exists { app.buttons["routine-new"].tap(); settle(); shot("routine-new"); app.buttons["agent-close"].firstMatch.tap(); settle() }
        for inner in ["agent-watching", "agent-background"] where app.buttons[inner].exists { app.buttons[inner].tap(); settle(); shot(inner); back() }
      }
      back()
      XCTAssertTrue(app.buttons["agent-tab-setup"].isSelected, "\(id) goes back to Setup")
    }
    pick("activity"); shot("tab-activity")
    let run = app.descendants(matching: .any).matching(identifier: "activity-run").firstMatch
    if run.exists { run.tap(); settle(); shot("run"); back() }
    open("activity-more"); shot("activity-all")
    open("agent-files"); shot("agent-files"); back()
    pick("info"); shot("tab-info")
    for id in ["agent-instructions", "agent-soul", "agent-look", "agent-who", "agent-connect"] where app.buttons[id].exists {
      open(id); shot(id)
      if id == "agent-look", app.buttons["agent-voice"].exists { app.buttons["agent-voice"].tap(); settle(); shot("voice"); app.buttons["agent-close"].firstMatch.tap(); settle() }
      back()
    }
    // swiping goes to the next tab
    app.swipeLeft(); settle()
    XCTAssertTrue(app.buttons["agent-tab-setup"].isSelected, "a swipe moves the tab")
    pick("info")
    app.swipeUp(); settle()
    if app.buttons["agent-remove"].exists { app.buttons["agent-remove"].tap(); settle(); shot("remove"); app.buttons["Cancel"].firstMatch.tap(); settle() }
    back()

    // Hermes has many models, each under a long name of its own: they show short, the newest first
    app.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'agent-tile' AND label CONTAINS 'Harry'")).firstMatch.tap()
    pick("setup"); shot("hermes-setup")
    open("agent-model"); shot("hermes-models")
    XCTAssertTrue(app.staticTexts["Opus 5.5"].exists)
    XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS 'anthropic'")).firstMatch.exists)
    open("model-more"); shot("hermes-models-all"); back(); back()

    // new agent
    app.buttons["agents-add"].tap(); settle(); shot("create")
    app.buttons["new-full"].firstMatch.tap(); settle(); shot("create-custom")
    if app.buttons["new-more"].exists { app.buttons["new-more"].tap(); settle(); shot("create-more"); back() }
    app.swipeUp(); settle()
    if app.buttons["new-bring"].exists {
      app.buttons["new-bring"].tap(); settle(); shot("bring")
      app.buttons["bring-find"].tap(); settle(); shot("import"); back()
      app.buttons["bring-invite"].tap(); settle(); shot("invite")
    }
  }

  private func scrollTo(_ id: String, up: Bool = false) {
    var tries = 0
    let limit = app.windows.firstMatch.frame.height * 0.8
    func visible() -> Bool { let b = app.buttons[id].firstMatch; return b.exists && b.frame.minY > 120 && b.frame.maxY < limit }
    while !visible() && tries < 6 { if up { app.swipeDown() } else { app.swipeUp() }; tries += 1 }
  }

  /** Presses one of the profile's tabs. */
  private func pick(_ tab: String) {
    let button = app.buttons["agent-tab-\(tab)"]
    XCTAssertTrue(button.waitForExistence(timeout: 8), tab)
    button.tap(); settle()
    XCTAssertTrue(button.isSelected, tab)
  }

  private func open(_ id: String) {
    scrollTo(id)
    let button = app.buttons[id].firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 8), id)
    button.tap(); settle()
  }

  private func back() {
    // the redrawn pages' Back, else the older ones'
    for id in ["page-back", "agent-back", "agent-close", "Back", "Close"] {
      let b = app.buttons[id].firstMatch
      if b.waitForExistence(timeout: 2), b.isHittable { b.tap(); break }
    }
    settle()
  }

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
