import XCTest
@testable import Wisp

/** Home, rebuilt from the approved drawings: how a chat's line reads, team pictures, and a device's remote apps. */
@MainActor
final class HomeTests: XCTestCase {
  private func agent(_ id: String, status: String = "online", harness: String = "codex") throws -> Agent {
    try Wire.decoder.decode(Agent.self, from: Data(##"{"id":"\##(id)","name":"Penny","handle":"penny","harness":"\##(harness)","model":null,"nodeId":"n1","computerId":null,"groups":[],"settings":{},"status":"\##(status)","createdAt":"2026-12-23T10:00:00.000Z"}"##.utf8))
  }

  private func session(_ agentId: String, state: String, unread: Bool = false, waiting: Int = 0) throws -> AgentSession {
    try Wire.decoder.decode(AgentSession.self, from: Data("""
    {"id":"s-\(agentId)","runId":"r","agentId":"\(agentId)","agentName":"A","channelId":"dm","channelName":"dm","dm":true,"asked":"x","state":"\(state)",
     "messagesWaiting":\(waiting),"unread":\(unread),"app":{"harness":"codex","label":"Codex"},"startedAt":"2026-12-23T10:00:00.000Z",
     "lastActivityAt":"2026-12-23T10:00:00.000Z","subAgents":[],"background":false,"retryable":false}
    """.utf8))
  }

  private func entry(_ a: Agent) throws -> ChatEntry {
    let dm = try Wire.decoder.decode(Channel.self, from: Data(#"{"id":"dm","name":"dm:u1:\#(a.id)","kind":"dm","topic":"","joined":true,"createdAt":"2026-12-23T10:00:00.000Z"}"#.utf8))
    return ChatEntry(kind: .agent(a), channel: dm, last: nil)
  }

  private func store(_ agents: [Agent]) -> Store {
    let s = Store(loadSession: false)
    s.role = "owner"
    s.agents = agents
    return s
  }

  func testAnAgentThatCantBeReachedIsGreyAndSaysSo() throws {
    let a = try agent("a1", status: "offline")
    let s = store([a])
    XCTAssertTrue(ChatLine.away(a, store: s))
    XCTAssertEqual(ChatLine.of(try entry(a), store: s), ChatLine(text: "Can't be reached", tone: .quiet))
  }

  func testAPausedSessionKeepsItsColourAndSaysWhatWaits() throws {
    let a = try agent("a1")
    let s = store([a])
    s.work.set([try session("a1", state: "paused", waiting: 2)])
    XCTAssertFalse(ChatLine.away(a, store: s))
    XCTAssertEqual(ChatLine.of(try entry(a), store: s), ChatLine(text: "Paused. 2 messages waiting", tone: .needs))
  }

  func testWorkShowsInWordsAndNewSessionsMakeARowUnread() throws {
    let a = try agent("a1", status: "busy")
    let s = store([a])
    s.work.set([try session("a1", state: "working", unread: true)])
    XCTAssertEqual(ChatLine.of(try entry(a), store: s).tone, .working)
    XCTAssertEqual(ChatLine.newSessions(try entry(a), store: s).count, 1)
    s.work.set([try session("a1", state: "done")])
    XCTAssertTrue(ChatLine.newSessions(try entry(a), store: s).isEmpty)
  }

  func testTimeReadsAsOnTheDesktop() {
    var cal = Calendar(identifier: .gregorian); cal.timeZone = .current
    let now = cal.date(from: DateComponents(year: 2026, month: 12, day: 23, hour: 12))!
    XCTAssertEqual(ChatList.timeText(now.addingTimeInterval(-86_400), now: now, calendar: cal), "Yesterday")
    let three = now.addingTimeInterval(-3 * 86_400)
    XCTAssertEqual(ChatList.timeText(three, now: now, calendar: cal), three.formatted(.dateTime.weekday(.abbreviated)))
  }

  func testTeamPicturesShowYouOnlyInAFullSquare() {
    XCTAssertEqual(TeamPictureLayout.faces(agents: 2, youAreIn: true).you, false)
    XCTAssertEqual(TeamPictureLayout.faces(agents: 3, youAreIn: true).you, true)
    XCTAssertEqual(TeamPictureLayout.faces(agents: 6, youAreIn: true).agents, 3)
    XCTAssertEqual(TeamPictureLayout.faces(agents: 6, youAreIn: false).agents, 4)
    XCTAssertEqual(TeamPictureLayout.places(2).at.count, 2)
    XCTAssertEqual(TeamPictureLayout.places(4).at.count, 4)
  }

  func testEachRemoteAppsButton() throws {
    let caps = try Wire.decoder.decode(DeviceCapabilities.self, from: Data(#"{"platform":"darwin","remoteApps":["rustdesk","anydesk"]}"#.utf8))
    // on the computer, nothing saved yet: Connect asks for its ID
    XCTAssertEqual(RemoteAppState(.anydesk, caps: caps, saved: []).button, .ask)
    XCTAssertEqual(RemoteAppState(.teamviewer, caps: caps, saved: []).button, .setUp)
    XCTAssertEqual(RemoteAppState(.anydesk, caps: caps, saved: [OwnRemoteDesktop(app: .anydesk, typed: "123456789")]).button, .connect(URL(string: "anydesk:123456789")!))
    XCTAssertEqual(RemoteAppState(.teamviewer, caps: caps, saved: [OwnRemoteDesktop(app: .teamviewer, typed: "shop@alias")]).button, .copy("shop@alias"))
    // RustDesk set up at the computer reports its own ID
    let reported = try Wire.decoder.decode(DeviceCapabilities.self, from: Data(#"{"rustdesk":{"id":"482117903"}}"#.utf8))
    let state = RemoteAppState(.rustdesk, caps: reported, saved: [])
    XCTAssertTrue(state.installed)
    XCTAssertEqual(state.button, .connect(URL(string: "rustdesk://482117903")!))
  }

  func testEveryMainAppButChromeHasAnIPhoneApp() {
    XCTAssertEqual(RemoteApp.main.filter { $0.appStore == nil }, [.chrome])
    XCTAssertTrue(RemoteApp.main.allSatisfy { $0.download != nil })
  }

  func testAnOlderHubsOneRemoteAppStillShows() throws {
    let old = try Wire.decoder.decode(DeviceExtras.self, from: Data(#"{"id":"n1","remoteDesktop":{"app":"anydesk","value":"123456789"}}"#.utf8))
    XCTAssertEqual(old.saved.map(\.app), [.anydesk])
    let new = try Wire.decoder.decode(DeviceExtras.self, from: Data(#"{"id":"n1","remoteDesktop":null,"remoteDesktops":[],"kind":"thin"}"#.utf8))
    XCTAssertTrue(new.saved.isEmpty)
  }

  func testWhyADeviceCantRunAgentsComputers() {
    XCTAssertEqual(DeviceText.setupNeed("darwin", "Docker isn't installed"), "Needs Docker or Apple's container tool first")
    XCTAssertEqual(DeviceText.setupNeed("darwin", "Docker is not running"), "Start Docker first")
    XCTAssertEqual(DeviceText.setupNeed("win32", ""), "Needs Docker Desktop first")
    XCTAssertEqual(DeviceText.word("darwin"), "Mac")
    XCTAssertEqual(DeviceDetail.offline(nil), "Never connected")
  }
}
