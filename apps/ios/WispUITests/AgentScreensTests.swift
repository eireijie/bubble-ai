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
    // every tab, then the pages inside them
    for tab in ["model", "computer", "permissions", "memory", "apps", "routines", "files", "look", "activity"] {
      pick(tab); shot("tab-\(tab)")
      switch tab {
      case "model":
        if app.buttons["model-more"].exists { app.buttons["model-more"].tap(); settle(); shot("model-all") }
      case "routines":
        if app.buttons["routine-new"].exists { app.buttons["routine-new"].tap(); settle(); shot("routine-new"); app.buttons["agent-close"].firstMatch.tap(); settle() }
        for id in ["agent-watching", "agent-background"] where app.buttons[id].exists { app.buttons[id].tap(); settle(); shot(id); back() }
      case "look":
        if app.buttons["agent-voice"].exists { app.buttons["agent-voice"].tap(); settle(); shot("voice"); app.buttons["agent-close"].firstMatch.tap(); settle() }
      case "activity":
        let run = app.descendants(matching: .any).matching(identifier: "activity-run").firstMatch
        if run.exists { run.tap(); settle(); shot("run"); back() }
      default: break
      }
    }
    pick("info")
    for id in ["agent-instructions", "agent-soul", "agent-who", "agent-connect"] where app.buttons[id].exists {
      app.buttons[id].tap(); settle(); shot(id); back()
    }
    // swiping goes to the next tab
    app.swipeLeft(); settle()
    XCTAssertTrue(app.buttons["agent-tab-model"].isSelected, "a swipe moves the tab")
    pick("info")
    app.swipeUp(); settle()
    if app.buttons["agent-remove"].exists { app.buttons["agent-remove"].tap(); settle(); shot("remove"); app.buttons["Cancel"].firstMatch.tap(); settle() }
    back()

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

  /** Presses one of the profile's tabs, bringing it into view first. */
  private func pick(_ tab: String) {
    let button = app.buttons["agent-tab-\(tab)"]
    XCTAssertTrue(button.waitForExistence(timeout: 8), tab)
    // off either end of the strip: drag it that way
    let screen = app.windows.firstMatch.frame
    var tries = 0
    while tries < 6, button.frame.midX < 40 || button.frame.midX > screen.width - 60 {
      let y = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'agent-tab-' AND isSelected == true")).firstMatch.frame.midY
      let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: screen.midX, dy: y))
      from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: button.frame.midX < screen.midX ? 150 : -150, dy: 0)))
      tries += 1
    }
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
