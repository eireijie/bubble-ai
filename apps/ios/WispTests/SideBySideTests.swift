import XCTest
@testable import Wisp

/** One agent on two things at once: its chat, and a session beside it. What's shown and stopped in one is that one's. */
@MainActor
final class SideBySideTests: XCTestCase {
  private func makeStore() throws -> Store {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false)
    store.api = API(base: URL(string: "https://management.test")!, token: "t", session: URLSession(configuration: config))
    store.role = "owner"
    store.me = User(id: "u1", email: "m@example.test", name: "Maya")
    store.agents = [Agent(id: "a1", handle: "scout", name: "Scout", harness: "claude-code", status: .busy)]
    event(store, run: "main", thread: nil, text: "Reading invoices")
    event(store, run: "side", thread: "t1", text: "Picking photos")
    return store
  }

  private func event(_ store: Store, run: String, thread: String?, text: String) {
    let t = thread.map { #","threadId":"\#($0)","threadPath":[]"# } ?? ""
    store.handle(Data(#"{"type":"run_event","runId":"\#(run)","agentId":"a1","channelId":"c1"\#(t),"event":{"type":"status","text":"\#(text)"}}"#.utf8))
  }

  private var asked: [String] { ManagementHTTPStub.requests.withLock { $0.compactMap { $0.url?.path } } }

  func testStopEndsTheWorkInThatChatOnly() async throws {
    let store = try makeStore()
    for run in ["main", "side"] { ManagementHTTPStub.responses.withLock { $0["POST /api/runs/\(run)/cancel"] = (200, Data(#"{"ok":true}"#.utf8)) } }
    try await store.stopAgent("a1", in: "c1", thread: "t1")
    XCTAssertEqual(asked, ["/api/runs/side/cancel"])
    try await store.stopAgent("a1", in: "c1")
    XCTAssertEqual(asked.last, "/api/runs/main/cancel")
  }

  func testStopSaysSoWhereNothingRuns() async throws {
    let store = try makeStore()
    do { try await store.stopAgent("a1", in: "other"); XCTFail("stopped something elsewhere") } catch { XCTAssertTrue(error.localizedDescription.contains("isn't working")) }
    XCTAssertEqual(asked, [])
  }

  func testEachPlaceHasItsOwnWorker() throws {
    let store = try makeStore()
    XCTAssertEqual(store.working(in: "c1").map(\.id), ["a1"])
    XCTAssertEqual(store.working(in: "c1", thread: "t1").map(\.id), ["a1"])
    XCTAssertEqual(store.working(in: "c1", topOnly: true).map(\.id), ["a1"])
    XCTAssertEqual(store.working(in: "c1", thread: "t2").map(\.id), [])
    XCTAssertEqual(store.doing("a1", in: "c1"), "Reading invoices")
    // the session's step isn't the chat's, and is never given as it
    XCTAssertNil(store.doing("a1", in: "c1", thread: "t1"))
    XCTAssertEqual(store.runNow["side"]?.activity, "Picking photos")
  }

  func testTheLookFollowsTheWorkHere() throws {
    let store = try makeStore()
    store.handle(Data(#"{"type":"run_event","runId":"side","agentId":"a1","channelId":"c1","threadId":"t1","threadPath":[],"event":{"type":"tool_call","name":"WebSearch","input":{"query":"ovens"}}}"#.utf8))
    XCTAssertEqual(store.workState("a1", at: RunSpot(channelId: "c1", threadId: "t1")), BubbleWork.state(tool: "WebSearch", writing: false))
    XCTAssertEqual(store.workState("a1", at: RunSpot(channelId: "c1")), BubbleWork.state(tool: nil, writing: false))
  }

  /** A phone app newer than the Bubble AI on the computer: sessions aren't there yet, and it says so in words. */
  func testAnOlderBubbleSaysItNeedsUpdating() {
    let missing = Data(#"{"message":"Route GET:/api/sessions?limit=200 not found","error":"Not Found","statusCode":404}"#.utf8)
    XCTAssertEqual(API.needsNewer(status: 404, body: missing), "This needs a newer Bubble AI on your computer.")
    XCTAssertNil(API.needsNewer(status: 404, body: Data(#"{"error":"channel not found"}"#.utf8)), "the hub's own words stay")
    XCTAssertNil(API.needsNewer(status: 404, body: Data("<html>404</html>".utf8)))
    XCTAssertNil(API.needsNewer(status: 500, body: missing))
  }
}
