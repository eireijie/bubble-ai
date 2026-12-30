import SwiftUI
import XCTest
@testable import Wisp

/** Explore: Activity's tabs, Agents and Teams, and the pages themselves drawn in a window. */
@MainActor
final class ExploreTests: XCTestCase {
  private func channel(_ json: String) throws -> Channel { try Wire.decoder.decode(Channel.self, from: Data(json.utf8)) }
  private func task(_ id: String, _ status: String, parent: String? = nil) throws -> WorkTask {
    try Wire.decoder.decode(WorkTask.self, from: Data(#"{"id":"\#(id)","title":"Task \#(id)","brief":"","status":"\#(status)","toAgentId":"a1"\#(parent.map { #","parentId":"\#($0)""# } ?? "")}"#.utf8))
  }

  private func makeStore() throws -> Store {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false, persistToken: { _ in })
    store.api = API(base: URL(string: "https://management.test")!, token: "test", session: URLSession(configuration: config))
    store.role = "owner"
    var agent = Agent(id: "a1", handle: "scout", name: "Scout", harness: "claude-code", status: .online)
    agent.settings = Agent.Settings(appearance: GhostLook(color: "#f7a072"))
    store.agents = [agent]
    store.channels = [
      try channel(#"{"id":"c1","name":"dm:u1:a1","kind":"dm","topic":"","joined":true,"createdAt":"2026-12-23T10:00:00Z"}"#),
      try channel(#"{"id":"c2","name":"launch","kind":"channel","topic":"The launch","joined":true,"memberCount":3,"createdAt":"2026-12-23T10:00:00Z"}"#),
      try channel(#"{"id":"c3","name":"books","kind":"channel","topic":"","joined":false,"memberCount":5,"createdAt":"2026-12-23T10:00:00Z"}"#),
      try channel(#"{"id":"c4","name":"old","kind":"channel","topic":"","joined":true,"memberCount":1,"archivedAt":"2026-12-24T10:00:00Z","createdAt":"2026-12-23T10:00:00Z"}"#),
    ]
    store.tasks = [try task("t1", "open"), try task("t2", "in_progress", parent: "t1"), try task("t3", "done")]
    return store
  }

  func testTabsByWhoIsLooking() {
    XCTAssertEqual(ActivityTab.shown(guest: false, tasks: true).map(\.1), ["All", "Needs you", "Working now", "Tasks"])
    XCTAssertEqual(ActivityTab.shown(guest: false, tasks: false).map(\.0), [.all, .needs, .working])
    XCTAssertEqual(ActivityTab.shown(guest: true, tasks: true).map(\.0), [.needs], "guests see no work and no tasks")
  }

  func testOpenTasksLeaveOutPiecesAndFinishedOnes() throws {
    XCTAssertEqual(TasksView.open(try makeStore().tasks).map(\.id), ["t1"])
    XCTAssertEqual(TasksView.open([try task("t2", "in_progress", parent: "gone")]).map(\.id), ["t2"], "a piece whose task isn't here stands by itself")
  }

  func testTeamsList() throws {
    let all = try makeStore().channels
    XCTAssertEqual(BrowseChannels.list(all, filter: .all, search: "").map(\.id), ["c3", "c2"])
    XCTAssertEqual(BrowseChannels.list(all, filter: .joined, search: "").map(\.id), ["c2"])
    XCTAssertEqual(BrowseChannels.list(all, filter: .archived, search: "").map(\.id), ["c4"])
    XCTAssertEqual(BrowseChannels.list(all, filter: .all, search: "LAUNCH").map(\.id), ["c2"])
  }

  /** Every page lays out, for an owner and a guest. EXPLORE_SHOTS (a folder) also saves pictures. */
  func testPagesRender() throws {
    let store = try makeStore()
    store.me = try Wire.decoder.decode(User.self, from: Data(#"{"id":"u1","name":"Sam","email":"sam@example.com"}"#.utf8))
    store.messages["c1"] = [
      Message(id: "m1", channelId: "c1", author: Actor(kind: .user, id: "u1"), body: "Can you read https://example.com/plan and `notes.md`?", parts: [], createdAt: "2026-12-23T10:00:00Z"),
      Message(id: "m2", channelId: "c1", author: Actor(kind: .agent, id: "a1"), body: "Sure, on it.", parts: [], createdAt: "2026-12-23T10:01:00Z"),
      Message(id: "m3", channelId: "c1", author: Actor(kind: .user, id: "u1"), body: "Thanks", parts: [], createdAt: "2026-12-23T10:02:00Z"),
    ]
    let screens: [(String, String, AnyView)] = [
      ("explore", "owner", AnyView(ExploreSheet())),
      ("explore-guest", "guest", AnyView(ExploreSheet())),
      ("activity-all", "owner", AnyView(NavigationStack { ActivityPage() })),
      ("activity-needs", "owner", AnyView(NavigationStack { ActivityPage(start: .needs) })),
      ("activity-working", "owner", AnyView(NavigationStack { ActivityPage(start: .working) })),
      ("activity-tasks", "owner", AnyView(NavigationStack { ActivityPage(start: .tasks) })),
      ("activity-guest", "guest", AnyView(NavigationStack { ActivityPage() })),
      ("agents", "owner", AnyView(NavigationStack { AgentsScreen { _ in } })),
      ("teams", "owner", AnyView(NavigationStack { AgentsScreen(push: { _ in }, teams: true) })),
      ("teams-guest", "guest", AnyView(NavigationStack { AgentsScreen { _ in } })),
      ("market", "owner", AnyView(MarketplaceTab())),
      ("community", "owner", AnyView(NavigationStack { CommunityView(tab: .constant(true)) })),
      ("chat-agent", "owner", AnyView(NavigationStack { ChannelView(channel: store.channels[0]) })),
    ]
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
    let window = UIWindow(windowScene: scene)
    defer { window.isHidden = true }
    for (name, role, view) in screens {
      store.role = role
      for style in [UIUserInterfaceStyle.dark, .light] {
        window.overrideUserInterfaceStyle = style
        window.rootViewController = UIHostingController(rootView: view.environment(store).environment(MainBarModel()))
        window.isHidden = false
        window.layoutIfNeeded()
        guard let dir = ProcessInfo.processInfo.environment["EXPLORE_SHOTS"], !dir.isEmpty else {
          RunLoop.current.run(until: Date().addingTimeInterval(0.05)); continue
        }
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(style == .dark ? "dark" : "light").png"))
      }
    }
  }
}
