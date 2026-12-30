import XCTest
@testable import Wisp

/** Teaching through the app's own store: the right paths and bodies, and what the live events read again. */
@MainActor
final class TaughtStoreTests: XCTestCase {
  private let computerJSON = ##"{"id":"c1","name":"Desk","kind":"vm","nodeId":"n1","status":"ready","statusText":"","online":true,"paused":false}"##
  private let agentJSON = ##"{"id":"a1","name":"Darnold","handle":"darnold","harness":"codex","model":null,"nodeId":"n1","computerId":"c1","groups":[],"settings":{},"status":"online"}"##

  private func makeStore() throws -> Store {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false)
    store.api = API(base: URL(string: "https://management.test")!, token: "test", session: URLSession(configuration: config))
    store.role = "owner"
    store.me = User(id: "u1", email: "o@example.test", name: "You")
    store.computers = [try Wire.decoder.decode(Computer.self, from: Data(computerJSON.utf8))]
    store.agents = [try Wire.decoder.decode(Agent.self, from: Data(agentJSON.utf8))]
    return store
  }

  private func reply(_ method: String, _ path: String, _ data: Data, status: Int = 200) {
    ManagementHTTPStub.responses.withLock { $0[method + " " + path] = (status, data) }
  }
  private func reply(_ method: String, _ path: String, _ json: String, status: Int = 200) { reply(method, path, Data(json.utf8), status: status) }

  private func sent(_ method: String, _ path: String) -> [URLRequest] {
    ManagementHTTPStub.requests.withLock { $0 }.filter { $0.httpMethod == method && $0.url?.path == path }
  }
  private func body(_ method: String, _ path: String) -> NSDictionary? {
    sent(method, path).last?.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? NSDictionary }
  }
  private var lines: [String] { ManagementHTTPStub.requests.withLock { $0 }.map { "\($0.httpMethod!) \($0.url!.path)" } }

  private func until(_ what: @escaping () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
    for _ in 0..<300 {
      if what() { return }
      try? await Task.sleep(for: .milliseconds(10))
    }
    XCTFail("it didn't happen", file: file, line: line)
  }

  func testAStepsPictureIsAskedForNowAndOfTheAgentsOwnScreen() async throws {
    let store = try makeStore()
    reply("POST", "/api/computers/c1/act", #"{"image":"bm93","width":10,"height":10}"#)
    let shot = try await store.photograph(store.computers[0], agent: "a1")
    XCTAssertEqual(shot, Data("now".utf8))
    XCTAssertEqual((body("POST", "/api/computers/c1/act")?["action"] as? [String: Any])?["action"] as? String, "screenshot")
    XCTAssertNil(body("POST", "/api/computers/c1/act")?["agent"])
    store.computers[0].screens = ["a1"]
    _ = try await store.photograph(store.computers[0], agent: "a1")
    XCTAssertEqual(body("POST", "/api/computers/c1/act")?["agent"] as? String, "a1")
  }

  func testSigningOutForgetsARecordingLeftUnfinished() async throws {
    let store = try makeStore()
    let run = TeachRun(TeachSources(focused: { nil }, picture: { nil }, size: { nil }))
    _ = await run.before(ScreenInput(kind: .key, keys: "Tab"))
    store.taught.left["c1/a1"] = run
    store.taught.clear()
    XCTAssertTrue(store.taught.left.isEmpty)
    XCTAssertEqual(run.recorder.state().steps, 0)
  }

  func testAnAgentsListAndOneTaskAreRead() async throws {
    let store = try makeStore()
    reply("GET", "/api/taught", "[\(String(decoding: taughtTaskJSON(), as: UTF8.self))]")
    await store.loadTaughtTasks("a1")
    XCTAssertEqual(store.taught.lists["a1"]?.map(\.id), ["tt1"])
    XCTAssertEqual(sent("GET", "/api/taught").first?.url?.query, "agent=a1")
    reply("GET", "/api/taught/tt1", taughtTaskJSON())
    let task = try await store.taughtTask("tt1")
    XCTAssertEqual(task.plan?.name, "Save monthly sales")
    reply("GET", "/api/taught", #"{"error":"x"}"#, status: 500)
    await store.loadTaughtTasks("a1")
    XCTAssertEqual(store.taught.failed, ["a1"])
    XCTAssertEqual(store.taught.lists["a1"]?.count, 1)
  }

  func testASavedPlanKeepsWhatThisVersionDoesntKnow() async throws {
    let store = try makeStore()
    let plan = ##"{"name":"Old","colour":"blue","inputs":[{"key":"month","label":"Month","hint":[1]}],"steps":[{"id":"p1","say":"Open","weight":3}]}"##
    let task = String(decoding: taughtTaskJSON(), as: UTF8.self)
    var object = try JSONSerialization.jsonObject(with: Data(task.utf8)) as! [String: Any]
    object["plan"] = try JSONSerialization.jsonObject(with: Data(plan.utf8))
    let answer = try JSONSerialization.data(withJSONObject: object)
    reply("GET", "/api/taught/tt1", answer)
    reply("PUT", "/api/taught/tt1/plan", answer)
    let keeper = store.taughtKeeper("tt1")
    await keeper.load()
    keeper.edit(try TaughtPlanEdit.rename(try XCTUnwrap(keeper.plan), "New"))
    let kept = await keeper.flush()
    XCTAssertTrue(kept)
    let sentPlan = try XCTUnwrap(body("PUT", "/api/taught/tt1/plan")?["plan"] as? [String: Any])
    XCTAssertEqual(sentPlan["name"] as? String, "New")
    XCTAssertEqual(sentPlan["colour"] as? String, "blue")
    XCTAssertEqual((sentPlan["steps"] as? [[String: Any]])?.first?["weight"] as? Int, 3)
    XCTAssertEqual((sentPlan["inputs"] as? [[String: Any]])?.first?["hint"] as? [Int], [1])
    XCTAssertTrue(store.taughtKeeper("tt1") === keeper)
  }

  func testTheServersRefusalIsSaidAndAnOlderServerSaysItNeedsUpdating() async throws {
    let store = try makeStore()
    reply("GET", "/api/taught/tt1", taughtTaskJSON())
    reply("POST", "/api/taught/tt1/save", #"{"error":"Saving skills is off in Settings → Skills. Turn it on to teach a task."}"#, status: 409)
    let keeper = store.taughtKeeper("tt1")
    await keeper.load()
    let why = await keeper.save()
    XCTAssertEqual(why, "Saving skills is off in Settings → Skills. Turn it on to teach a task.")
    reply("GET", "/api/taught/tt2", #"{"message":"Route GET:/api/taught/tt2 not found","statusCode":404}"#, status: 404)
    let other = store.taughtKeeper("tt2")
    await other.load()
    XCTAssertEqual(other.phase, .missing)
  }

  func testNothingPrivateIsInTheRecordingsBodyAndItsPicturesGoUpPrivately() async throws {
    let store = try makeStore()
    reply("POST", "/api/files", #"{"id":"f1","name":"step-1.jpg","size":2,"mime":"image/jpeg"}"#)
    reply("POST", "/api/taught", #"{"task":{"id":"t9"},"channelId":"c","threadId":"m","messageId":"m"}"#)
    let steps = [
      TaughtStep(id: "s1", at: 1, kind: .click, on: TaughtTarget(role: "button", name: "Sign in")),
      TaughtStep(id: "s2", at: 2, kind: .fill, on: TaughtTarget(role: "textbox", name: "Password"), text: "hunter2!", secret: true, before: "before-secret"),
      TaughtStep(id: "s3", at: 3, kind: .say, text: "password: swordfish"),
      TaughtStep(id: "s4", at: 4, kind: .open, text: "https://shop.example/a?token=abc123"),
    ]
    let recording = Recording(on: Recording.On(kind: "computer", computerId: "c1"), steps: steps, durationMs: 10)
    await store.taughtSending.send(agentId: "a1", recording: recording, pictures: ["s1": Data([0xFF, 0xD8]), "s2": Data([1])])
    XCTAssertEqual(lines, ["POST /api/files", "POST /api/taught"])
    let upload = try XCTUnwrap(sent("POST", "/api/files").first)
    XCTAssertEqual(upload.value(forHTTPHeaderField: "x-private"), "1")
    XCTAssertEqual(upload.value(forHTTPHeaderField: "x-mime-type"), "image/jpeg")
    XCTAssertEqual(upload.value(forHTTPHeaderField: "x-filename"), "step%2D1%2Ejpg")
    XCTAssertNil(upload.value(forHTTPHeaderField: "x-channel-id"))
    let raw = String(decoding: try XCTUnwrap(sent("POST", "/api/taught").first?.httpBody), as: UTF8.self)
    for part in ["hunter2", "swordfish", "before-secret", "abc123"] { XCTAssertFalse(raw.contains(part), part) }
    XCTAssertEqual(body("POST", "/api/taught")?["agentId"] as? String, "a1")
    XCTAssertEqual(store.taughtSending.arrived, "t9")
  }

  func testAskingWhetherATaskCanBeShownAndWhyNot() async throws {
    let store = try makeStore()
    let agent = store.agents[0]
    reply("GET", "/api/taught/may", #"{"ok":true}"#)
    let yes = await store.teachNotNow(agent)
    XCTAssertNil(yes)
    XCTAssertEqual(Set((sent("GET", "/api/taught/may").last?.url?.query ?? "").split(separator: "&").map(String.init)), ["agent=a1", "on=computer"])
    reply("GET", "/api/taught/may", #"{"ok":false,"why":"Saving skills is off"}"#)
    let no = await store.teachNotNow(agent, again: true)
    XCTAssertEqual(no, TaughtNotNow(why: "Saving skills is off."))
    XCTAssertTrue(sent("GET", "/api/taught/may").last?.url?.query?.contains("again=1") == true)
    // no answer counts as a yes
    reply("GET", "/api/taught/may", #"{"error":"x"}"#, status: 500)
    let silent = await store.teachNotNow(agent)
    XCTAssertNil(silent)
    store.computers[0].online = false
    let off = await store.teachNotNow(agent)
    XCTAssertEqual(off, TaughtNotNow(why: "Darnold's computer isn't on."))
    store.computers[0].kind = "device"
    let mine = await store.teachNotNow(agent)
    XCTAssertEqual(mine, TaughtNotNow(why: "Darnold has no computer yet.", offer: .setUp))
  }

  func testWhetherLearningSkillsIsOn() async throws {
    let store = try makeStore()
    reply("GET", "/api/settings/agents", #"{"askBefore":[],"maxHops":1,"maxRunsPerMinute":1,"defaultAccess":"ask","learnSkills":false}"#)
    let off = await store.teachingOn()
    XCTAssertFalse(off)
    reply("GET", "/api/settings/agents", #"{"askBefore":[],"maxHops":1,"maxRunsPerMinute":1,"defaultAccess":"ask"}"#)
    let older = await store.teachingOn()
    XCTAssertTrue(older)
  }

  func testTheRecorderAsksTheAgentsComputerWhichBoxAndWhatIsThere() async throws {
    let store = try makeStore()
    let sources = store.teachSources(store.computers[0], agentId: "a1", picture: { nil }, size: { ScreenSize(width: 1280, height: 800) })
    reply("POST", "/api/computers/c1/act", #"{"focused":{"secret":true,"role":"textbox","name":"PIN","url":"https://x.example/"}}"#)
    let focused = try await sources.focused()
    XCTAssertEqual(focused, TeachBox(secret: true, role: "textbox", name: "PIN", url: "https://x.example/"))
    XCTAssertEqual((body("POST", "/api/computers/c1/act")?["action"] as? [String: Any])?["action"] as? String, "focused")
    reply("POST", "/api/computers/c1/act", #"{"element":{"role":"button","name":"Export"}}"#)
    let element = try await XCTUnwrap(sources.inspect)(10, 20)
    XCTAssertEqual(element?.name, "Export")
    let action = try XCTUnwrap(body("POST", "/api/computers/c1/act")?["action"] as? [String: Any])
    XCTAssertEqual(action["action"] as? String, "inspect")
    XCTAssertEqual(action["x"] as? Int, 10)
    XCTAssertEqual(action["space"] as? NSDictionary, ["width": 1280, "height": 800])
    var device = store.computers[0]
    device.kind = "orgo"
    XCTAssertNil(store.teachSources(device, agentId: "a1", picture: { nil }, size: { nil }).inspect)
  }

  func testATaughtChangedEventReadsTheOpenPageAndTheListsAgain() async throws {
    let store = try makeStore()
    reply("GET", "/api/taught", "[]")
    reply("GET", "/api/taught/tt1", taughtTaskJSON())
    await store.loadTaughtTasks("a1")
    let keeper = store.taughtKeeper("tt1")
    keeper.start()
    await until { keeper.phase == .ready }
    let before = sent("GET", "/api/taught/tt1").count
    reply("GET", "/api/taught/tt1", taughtTaskJSON(taughtSales { $0.name = "Written again" }, ["updatedAt": "2026-12-24T11:00:00.000Z"]))
    store.handle(Data(#"{"type":"taught_changed","taskId":"other"}"#.utf8))
    store.handle(Data(#"{"type":"taught_changed","taskId":"tt1"}"#.utf8))
    await until { keeper.plan?.name == "Written again" && self.sent("GET", "/api/taught").count >= 3 }
    XCTAssertEqual(sent("GET", "/api/taught/tt1").count, before + 1)
    // a schedule is a routine: its change is read too
    store.handle(Data(#"{"type":"routines_changed"}"#.utf8))
    await until { self.sent("GET", "/api/taught/tt1").count == before + 2 }
    keeper.leave()
  }

  func testSigningOutForgetsWhatWasHeld() async throws {
    let store = try makeStore()
    reply("GET", "/api/taught/tt1", taughtTaskJSON())
    let keeper = store.taughtKeeper("tt1")
    await keeper.load()
    keeper.edit(try TaughtPlanEdit.rename(try XCTUnwrap(keeper.plan), "Unsent"))
    store.taught.clear()
    let kept = await keeper.flush()
    XCTAssertTrue(kept)
    XCTAssertEqual(sent("PUT", "/api/taught/tt1/plan").count, 0)
    XCTAssertTrue(store.taughtKeeper("tt1") !== keeper)
  }

  func testTheChatPartOfATaughtTaskIsRead() throws {
    let part = try Wire.decoder.decode(MessagePart.self, from: Data(#"{"type":"taught","taskId":"tt1","name":"Monthly sales","what":"try","tryId":"t1"}"#.utf8))
    XCTAssertEqual(part, .taught(taskId: "tt1", name: "Monthly sales", what: "try", tryId: "t1"))
    XCTAssertEqual(try Wire.decoder.decode(MessagePart.self, from: Data(#"{"type":"taught"}"#.utf8)), .other("taught"))
  }
}
