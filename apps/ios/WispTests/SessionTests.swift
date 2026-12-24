import XCTest
import SwiftUI
import Synchronization
@testable import Wisp

/** One agent working on several things at once: what each chat and session shows, and nothing of another's. */
@MainActor
final class SessionTests: XCTestCase {
  private final class Flag: @unchecked Sendable { var on = false }

  private func makeStore() -> Store {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false, persistToken: { _ in })
    store.api = API(base: URL(string: "https://management.test")!, token: "test", session: URLSession(configuration: config))
    store.role = "owner"
    store.agents = [Agent(id: "a1", handle: "scout", name: "Scout", harness: "claude-code", status: .busy)]
    store.channels = [try! Wire.decoder.decode(Channel.self, from: Data(#"{"id":"c1","name":"dm:u1:a1","kind":"dm","topic":"","joined":true,"createdAt":"2026-12-23T10:00:00Z"}"#.utf8))]
    return store
  }

  private func reply(_ method: String, _ path: String, _ json: String, status: Int = 200) {
    ManagementHTTPStub.responses.withLock { $0[method + " " + path] = (status, Data(json.utf8)) }
  }

  private func event(_ store: Store, run: String, thread: String?, type: String = "tool_call", _ words: String = "Bash") {
    let t = thread.map { "\"\($0)\"" } ?? "null"
    let path = thread.map { "[\"\($0)\"]" } ?? "[]"
    let body = type == "tool_call" ? "\"name\":\"\(words)\"" : "\"text\":\"\(words)\""
    store.handle(Data(#"{"type":"run_event","runId":"\#(run)","agentId":"a1","channelId":"c1","threadId":\#(t),"threadPath":\#(path),"event":{"type":"\#(type)",\#(body)}}"#.utf8))
  }

  private func session(_ id: String, run: String = "r1", thread: String? = nil, state: String = "working", started: String = "2026-12-23T10:00:00Z", finished: String? = nil, helpers: String = "[]", extra: String = "") -> String {
    let t = thread.map { "\"\($0)\"" } ?? "null"
    let f = finished.map { "\"\($0)\"" } ?? "null"
    return #"{"id":"\#(id)","runId":"\#(run)","agentId":"a1","agentName":"Scout","channelId":"c1","threadId":\#(t),"channelName":"dm","dm":true,"asked":"Make a poster","state":"\#(state)","app":{"harness":"claude-code","label":"Claude Code","model":null},"startedAt":"\#(started)","finishedAt":\#(f),"lastActivityAt":"\#(started)","subAgents":\#(helpers),"background":false,"retryable":false\#(extra)}"#
  }

  private func decoded(_ json: String) -> AgentSession { try! Wire.decoder.decode(AgentSession.self, from: Data(json.utf8)) }

  private func message(_ id: String, thread: String?, author: String = "agent", at: String = "2026-12-23T10:00:00Z") -> Message {
    let t = thread.map { "\"\($0)\"" } ?? "null"
    return try! Wire.decoder.decode(Message.self, from: Data(#"{"id":"\#(id)","channelId":"c1","threadId":\#(t),"author":{"kind":"\#(author)","id":"\#(author == "agent" ? "a1" : "u1")"},"body":"Done.","parts":[],"createdAt":"\#(at)"}"#.utf8))
  }

  private func send(_ store: Store, _ m: Message) {
    let data = try! JSONEncoder().encode(m)
    store.handle(Data(#"{"type":"message","message":\#(String(decoding: data, as: UTF8.self))}"#.utf8))
  }

  func testTwoRunsAtOnceDoNotFlipWhatScreensRead() {
    let store = makeStore()
    event(store, run: "r1", thread: nil)
    event(store, run: "r2", thread: "t1", type: "status", "Picking photos")
    XCTAssertEqual(store.runPlaces.map(\.runId), ["r1", "r2"])
    XCTAssertEqual(store.activity["a1"], "Running a command", "the chat's own run, not the session's")
    XCTAssertNil(store.activityThread["a1"])

    let changed = Flag()
    withObservationTracking {
      _ = (store.runPlaces, store.activity, store.activityChannel, store.activityThread, store.activityPath, store.activitySteps, store.activityRun)
    } onChange: { changed.on = true }
    event(store, run: "r2", thread: "t1", type: "status", "Drafting the poster")
    event(store, run: "r1", thread: nil)
    XCTAssertFalse(changed.on, "another run's step redraws nothing in the chat")
    XCTAssertEqual(store.threadRuns(in: "c1").map(\.runId), ["r2"])
  }

  func testAReplyEndsOnlyTheRunThatWroteIt() {
    let store = makeStore()
    store.messages["c1"] = []
    event(store, run: "r1", thread: nil, type: "text", "In the chat")
    event(store, run: "r2", thread: "t1", type: "text", "In the session")
    send(store, message("m1", thread: "t1"))
    XCTAssertEqual(store.runPlaces.map(\.runId), ["r1"])
    XCTAssertNil(store.liveRuns["r2"])
    XCTAssertEqual(store.liveRuns["r1"]?.text, "In the chat", "the other one's words stay where they are")
  }

  func testAStoppedSessionLeavesTheOtherGoing() {
    let store = makeStore()
    event(store, run: "r1", thread: nil)
    event(store, run: "r2", thread: "t1", type: "status", "Picking photos")
    store.handle(Data(#"{"type":"session_changed","session":\#(session("a1~c1~", run: "r1", state: "paused"))}"#.utf8))
    XCTAssertEqual(store.runPlaces.map(\.runId), ["r2"])
    XCTAssertEqual(store.activityThread["a1"], "t1")
    XCTAssertEqual(store.activity["a1"], "Picking photos")
  }

  func testStepsFromTheServerThenLiveOnes() async {
    let store = makeStore()
    let s = decoded(session("a1~c1~t1", thread: "t1"))
    reply("GET", "/api/sessions/a1~c1~t1", #"{"session":\#(session("a1~c1~t1", thread: "t1")),"steps":[{"at":"x","text":"Found photos"},{"at":"x","text":"Read the times"},{"at":"x","text":"A helper's step","subAgentId":"s1"}]}"#)
    store.work.set([s])
    await store.loadSteps(s)
    XCTAssertEqual(store.work.steps["r1"], ["Found photos", "Read the times"])
    // a chat's message list reads only these of the sessions: a step must not touch them
    let changed = Flag()
    withObservationTracking { _ = (store.work.ended, store.work.loaded, store.runPlaces) } onChange: { changed.on = true }
    XCTAssertTrue(store.work.handle("session_progress", Data(#"{"type":"session_progress","id":"a1~c1~t1","runId":"r1","step":"Picking three photos","lastActivityAt":"2026-12-23T10:01:00Z"}"#.utf8)))
    XCTAssertEqual(store.work.steps["r1"], ["Found photos", "Read the times", "Picking three photos"])
    XCTAssertFalse(changed.on)
    XCTAssertFalse(store.work.usedComputer.contains("r1"))
    store.work.note("Using its computer", run: "r1")
    XCTAssertTrue(store.work.usedComputer.contains("r1"))
  }

  func testWritingAReplyIsNeverAFinishedStep() {
    XCTAssertEqual(StepRows.kept(["Writing a reply", "Reading Recipes", "Writing a reply"]), ["Reading Recipes", "Writing a reply"])
    XCTAssertEqual(StepRows.kept(["Running a command", "Thinking", "Running a command"]), ["Running a command"], "one step, not done and going at once")
  }

  func testAChatShowsACardOnlyWhenThereIsSomethingToShow() {
    let plain = decoded(session("s"))
    XCTAssertFalse(SessionCard.shows(plain, steps: ["Writing a reply"], isSession: false, isAgentChat: true, long: false), "a quick answer flashes nothing")
    XCTAssertTrue(SessionCard.shows(plain, steps: ["Writing a reply"], isSession: false, isAgentChat: true, long: true), "a long one can be stopped")
    XCTAssertTrue(SessionCard.shows(plain, steps: ["Reading Recipes"], isSession: false, isAgentChat: true, long: false))
    XCTAssertTrue(SessionCard.shows(plain, steps: [], isSession: true, isAgentChat: false, long: false))
    XCTAssertFalse(SessionCard.shows(plain, steps: ["Reading Recipes"], isSession: false, isAgentChat: false, long: true), "teams keep their pill")
    XCTAssertTrue(SessionCard.shows(decoded(session("s", state: "paused")), steps: [], isSession: false, isAgentChat: false, long: false))
  }

  func testHelpersStayUnderTheMessageTheWorkEndedOn() {
    let helper = #"[{"id":"h1","name":"Prices","task":"Compare","state":"done","startedAt":"2026-12-23T10:00:00Z"}]"#
    let store = makeStore()
    store.work.set([decoded(session("a1~c1~", state: "done", finished: "2026-12-23T10:02:00Z", helpers: helper))])
    let list = [message("m1", thread: nil, at: "2026-12-23T10:00:10Z"), message("m2", thread: nil, at: "2026-12-23T10:02:02Z"), message("m3", thread: nil, at: "2026-12-23T11:00:00Z")]
    XCTAssertEqual(HelperEnd.spots(store.work.ended, in: list), ["m2": ["a1~c1~"]])
    XCTAssertEqual(HelperRows.word("failed"), "Failed")
  }

  func testAFirstMessageIsNotAReplyToItself() {
    let store = makeStore()
    store.messages["c1"] = []
    send(store, message("t9", thread: "t9", author: "user"))
    XCTAssertEqual(store.roots["t9"]?.id, "t9")
    XCTAssertNil(store.replyCounts["t9"])
    XCTAssertEqual(store.messages["c1"]?.count, 0, "it's not part of the main chat")
  }

  func testStartingASessionAndARefusal() async throws {
    let store = makeStore()
    reply("POST", "/api/agents/a1/sessions", #"{"channelId":"c1","threadId":"m9","message":{"id":"m9","channelId":"c1","threadId":"m9","author":{"kind":"user","id":"u1"},"body":"Make a poster","parts":[],"createdAt":"2026-12-23T10:00:00Z"}}"#)
    let ref = try await store.startSession(with: "a1", text: "Make a poster")
    XCTAssertEqual(ref, ThreadRef(channelId: "c1", rootId: "m9"))
    XCTAssertEqual(store.message("m9", in: "c1")?.body, "Make a poster")
    reply("POST", "/api/agents/a1/sessions", #"{"error":"Only Maya can ask Scout."}"#, status: 403)
    do { _ = try await store.startSession(with: "a1", text: "Again"); XCTFail("refused") }
    catch { XCTAssertEqual(error.localizedDescription, "Only Maya can ask Scout.") }
  }

  func testOpeningOneMarksItReadOnce() async throws {
    let store = makeStore()
    reply("POST", "/api/sessions/a1~c1~t1/read", "{}")
    store.work.set([decoded(session("a1~c1~t1", thread: "t1", extra: #","unread":true,"title":"Oven repair quotes""#))])
    let s = try XCTUnwrap(store.work.one("c1", thread: "t1"))
    XCTAssertEqual(s.name, "Oven repair quotes")
    store.readSession(s)
    XCTAssertNil(store.work.all.first?.unread)
    try await Task.sleep(for: .milliseconds(200))
    XCTAssertEqual(ManagementHTTPStub.requests.withLock { $0.filter { $0.url?.path.hasSuffix("/read") == true }.count }, 1)
  }

  func testWorkingNowKeepsRowsWhereTheyAre() {
    let list = [
      decoded(session("new", started: "2026-12-23T10:05:00Z")),
      decoded(session("queued", state: "queued", started: "2026-12-23T09:00:00Z")),
      decoded(session("old", state: "paused", started: "2026-12-23T10:00:00Z")),
      decoded(session("done", state: "done", finished: Wire.now())),
    ]
    XCTAssertEqual(WorkingNowView.going(list).map(\.id), ["old", "new", "queued"])
    XCTAssertEqual(WorkingNowView.finished(list).map(\.id), ["done"])
    XCTAssertEqual(TeamLine.of(["Atlas"]), "Atlas is working")
    XCTAssertNil(TeamLine.of([]))
    XCTAssertEqual(NewSessionScreen.others(2), "The other two keep going.")
    XCTAssertNil(NewSessionScreen.others(0))
    XCTAssertEqual(ChatComputerCard.address("https://hollismill.example/orders?x=1"), "hollismill.example/orders")
    XCTAssertEqual(ChatComputerCard.whose(kind: "window", name: "Shared", users: 3, agent: "Atlas"), "Atlas's window")
  }

  func testWhyAnAgentCannotWork() {
    var agent = Agent(id: "a1", handle: "penny", name: "Penny", harness: "claude-code", status: .offline)
    agent.nodeId = "n1"
    let node = try! Wire.decoder.decode(AgentNode.self, from: Data(#"{"id":"n1","name":"Old laptop","online":false}"#.utf8))
    let away = ChatTrouble.of(agent, node: node, computer: nil, waiting: false, missing: false)
    XCTAssertEqual(away?.line, "Can't be reached")
    XCTAssertEqual(away?.text, "Open Bubble AI on Old laptop so it reconnects. Messages wait until then.")
    XCTAssertEqual(away?.fix, .computers)
    XCTAssertTrue(away?.away == true)

    agent.status = .online
    let there = try! Wire.decoder.decode(AgentNode.self, from: Data(#"{"id":"n1","name":"Mac","online":true,"harnesses":[{"id":"claude-code","accounts":{"default":false}}]}"#.utf8))
    let out = ChatTrouble.of(agent, node: there, computer: nil, waiting: false, missing: false)
    XCTAssertEqual(out?.line, "Needs sign-in")
    XCTAssertEqual(out?.fix, .signIn)
    XCTAssertEqual(AgentChatHeader.line(out, nil).0, "Needs sign-in")
    XCTAssertEqual(AgentChatHeader.line(out, decoded(session("s", state: "paused"))).0, "Paused", "what this chat is doing comes before setup")
    XCTAssertEqual(AgentChatHeader.line(away, decoded(session("s", state: "paused"))).0, "Can't be reached")

    XCTAssertEqual(ChatTrouble.of(agent, node: there, computer: nil, waiting: true, missing: false)?.line, "Needs you")
    agent.nodeId = nil
    XCTAssertEqual(ChatTrouble.of(agent, node: nil, computer: nil, waiting: false, missing: false)?.fix, .chooseDevice)
  }

  /** Every new screen lays out, in both looks and at large text sizes. */
  func testScreensRender() throws {
    let store = makeStore()
    store.work.set([decoded(session("a1~c1~", helpers: #"[{"id":"h1","name":"Prices","task":"Compare","state":"working","startedAt":"2026-12-23T10:00:00Z"}]"#)), decoded(session("a1~c1~t1", run: "r2", thread: "t1", state: "done", finished: Wire.now()))])
    let agent = store.agents[0]
    let screens: [AnyView] = [
      AnyView(NavigationStack { AgentSessionsPage(agent: agent) }.environment(store)),
      AnyView(NavigationStack { WorkingNowView() }.environment(store)),
      AnyView(NavigationStack { ThreadView(newSessionWith: "a1") }.environment(store)),
      AnyView(NavigationStack { ThreadView(ref: ThreadRef(channelId: "c1", rootId: "t1")) }.environment(store)),
      AnyView(NavigationStack { ChannelView(channel: store.channels[0]) }.environment(store)),
    ]
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
    let window = UIWindow(windowScene: scene)
    defer { window.isHidden = true }
    for view in screens {
      for scheme in [ColorScheme.dark, .light] {
        window.rootViewController = UIHostingController(rootView: view.environment(\.colorScheme, scheme).dynamicTypeSize(.accessibility2))
        window.isHidden = false
        window.layoutIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
      }
    }
  }
}
