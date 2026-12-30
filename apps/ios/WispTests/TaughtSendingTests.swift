import XCTest
@testable import Wisp

/** A server for sending: it takes pictures and makes tasks at once unless the test holds or refuses them. */
@MainActor
private final class TaughtUploads {
  struct Request { var method: String; var path: String; var body: Data? }
  var requests: [Request] = []
  var uploaded: [String] = []
  var next = 0
  /** what the next uploads do instead of going up */
  var uploadFails: [Error] = []
  var callFails: [Error] = []
  var holdUploads = false
  var holdCalls = false
  private var heldUploads: [CheckedContinuation<Void, Never>] = []
  private var heldCalls: [CheckedContinuation<Void, Never>] = []
  var now = Date(timeIntervalSince1970: 1_800_000_000)
  var held: Int { heldUploads.count }
  var taskJSON = Data()
  let clock = TeachClock()

  var call: TaughtCall {
    { [self] method, path, body in
      requests.append(Request(method: method, path: path, body: try body.map { try JSONEncoder().encode($0) }))
      if path.hasPrefix("/api/files/") { return Data() }
      if holdCalls && method == "POST" { await withCheckedContinuation { heldCalls.append($0) } }
      if !callFails.isEmpty && method != "DELETE" { throw callFails.removeFirst() }
      if method == "POST" && path == "/api/taught" { return Data(#"{"task":{"id":"t1"},"channelId":"c","threadId":"m","messageId":"m"}"#.utf8) }
      return taskJSON
    }
  }
  var upload: @MainActor (Data, String) async throws -> String {
    { [self] _, name in
      uploaded.append(name)
      if holdUploads { await withCheckedContinuation { heldUploads.append($0) } }
      if !uploadFails.isEmpty { throw uploadFails.removeFirst() }
      next += 1
      return "f\(next)"
    }
  }
  func release(_ n: Int = 1) async {
    for _ in 0..<n where !heldUploads.isEmpty { heldUploads.removeFirst().resume() }
    await clock.advance()
  }
  func releaseCalls() async {
    holdCalls = false
    for c in heldCalls { c.resume() }
    heldCalls = []
    await clock.advance()
  }
  var made: [(agentId: String, recording: Recording)] {
    struct Body: Decodable { var agentId: String; var recording: Recording }
    return requests.filter { $0.method == "POST" && $0.path == "/api/taught" }.map { let b = try! JSONDecoder().decode(Body.self, from: $0.body!); return (b.agentId, b.recording) }
  }
  var deletedFiles: [String] { requests.filter { $0.method == "DELETE" && $0.path.hasPrefix("/api/files/") }.map { String($0.path.split(separator: "/").last!) } }
  var bodies: String { requests.compactMap { $0.body.map { String(decoding: $0, as: UTF8.self) } }.joined() }
}

/** A finished recording on its way: sent once, whole, with nothing private, and nothing lost when it can't go. */
@MainActor
final class TaughtSendingTests: XCTestCase {
  private var hub: TaughtUploads!
  private var sending: TaughtSending!

  override func setUp() async throws {
    hub = TaughtUploads()
    sending = TaughtSending(call: hub.call, upload: hub.upload, clock: { [hub] in hub!.now })
  }
  override func tearDown() async throws {
    sending.forget()
    hub.holdUploads = false
    await hub.release(20)
    await hub.releaseCalls()
  }

  private func step(_ id: String, _ kind: TaughtStep.Kind = .click, text: String? = nil, secret: Bool? = nil, on: TaughtTarget? = TaughtTarget(role: "button", name: "Export CSV"), keys: String? = nil) -> TaughtStep {
    TaughtStep(id: id, at: 1000, kind: kind, on: on, text: text, secret: secret, keys: keys)
  }
  private func recording(_ steps: [TaughtStep]? = nil) -> Recording {
    Recording(name: "", on: Recording.On(kind: "computer", computerId: "pc"), steps: steps ?? [step("s1"), step("s2"), step("s3")], durationMs: 4000)
  }
  private func pictures(_ ids: String...) -> [String: Data] { Dictionary(uniqueKeysWithValues: ids.map { ($0, Data([1, 2, 3])) }) }
  private let offline = URLError(.notConnectedToInternet)
  private func start(_ agent: String = "scout", _ recording: Recording, _ pictures: [String: Data] = [:], again: TaughtAgain? = nil) async -> Task<Void, Never> {
    let task = Task { await sending.send(agentId: agent, recording: recording, pictures: pictures, again: again) }
    await hub.clock.advance()
    return task
  }

  // MARK: sending what was shown

  func testThePicturesGoUpThenTheTaskIsMadeAndThePageGoesToIt() async {
    hub.holdUploads = true
    let done = await start("scout", recording(), pictures("s1", "s3"))
    XCTAssertEqual(sending.now?.agentId, "scout")
    XCTAssertEqual(sending.now?.busy, true)
    XCTAssertNil(sending.now?.error)
    hub.holdUploads = false
    await hub.release(2)
    await done.value
    XCTAssertEqual(hub.uploaded, ["step-1.jpg", "step-3.jpg"])
    XCTAssertEqual(hub.made.first?.agentId, "scout")
    XCTAssertEqual(hub.made.first?.recording.steps.map(\.imageFileId), ["f1", nil, "f2"])
    XCTAssertEqual(hub.made.first?.recording.steps.map(\.id), ["s1", "s2", "s3"])
    XCTAssertEqual(sending.arrived, "t1")
    XCTAssertNil(sending.now)
    sending.arrivedSeen()
    XCTAssertNil(sending.arrived)
  }

  func testAFewPicturesGoAtATimeAndTheStepsStayInOrder() async {
    hub.holdUploads = true
    let steps = (1...8).map { step("s\($0)") }
    let done = await start("scout", recording(steps), Dictionary(uniqueKeysWithValues: steps.map { ($0.id, Data([1])) }))
    XCTAssertEqual(hub.held, 3)
    await hub.release(1)
    XCTAssertEqual(hub.held, 3)
    // the page can show what's up already
    XCTAssertEqual(sending.now?.recording.steps[0].imageFileId, "f1")
    await hub.release(3)
    await hub.release(3)
    await hub.release(1)
    await done.value
    XCTAssertEqual(hub.made.first?.recording.steps.map(\.id), steps.map(\.id))
    XCTAssertEqual(Set(hub.made.first?.recording.steps.compactMap(\.imageFileId) ?? []).count, 8)
  }

  func testAPasswordOrCardSaidOrWrittenDownNeverGoesNorAPictureOfAPrivateStep() async {
    let steps = [
      step("s1", .say, text: "the card is 4242 4242 4242 4242", on: nil),
      step("s2", .note, text: "password: swordfish", on: nil),
      step("s3", .say, text: "then I press send", on: nil),
      step("s4", .fill, text: "hunter2", secret: true, on: TaughtTarget(name: "Password")),
    ]
    await sending.send(agentId: "scout", recording: recording(steps), pictures: pictures("s4"))
    for part in ["4242", "swordfish", "hunter2"] { XCTAssertFalse(hub.bodies.contains(part), part) }
    XCTAssertEqual(hub.made.first?.recording.steps.map { $0.secret == true }, [true, true, false, true])
    XCTAssertEqual(hub.made.first?.recording.steps.map(\.text), [nil, nil, "then I press send", nil])
    XCTAssertEqual(hub.uploaded, [])
  }

  func testItSaysWhyItDidntGoAndSendsWhatsLeftWhenTriedAgain() async {
    hub.holdUploads = true
    let done = await start("scout", recording([step("s1"), step("s2")]), pictures("s1", "s2"))
    await hub.release(1)
    hub.uploadFails = [offline]
    await hub.release(1)
    await done.value
    XCTAssertEqual(sending.now?.busy, false)
    XCTAssertEqual(sending.now?.error, "Couldn't reach Bubble AI. Check your connection and try again.")
    XCTAssertEqual(hub.made.count, 0)
    hub.holdUploads = false
    hub.uploaded = []
    await sending.sendAgain()
    // the first picture is up already
    XCTAssertEqual(hub.uploaded.count, 1)
    XCTAssertEqual(hub.made.first?.recording.steps.compactMap(\.imageFileId).count, 2)
    XCTAssertNil(sending.now)
  }

  func testEverythingIsKeptWhenTheTaskCantBeMadeAndNothingGoesUpTwice() async {
    hub.callFails = [TaughtNo(hubStatus: 403, message: "Scout only answers the people it was set up for.")]
    await sending.send(agentId: "scout", recording: recording([step("s1")]), pictures: pictures("s1"))
    XCTAssertEqual(sending.now?.error, "Scout only answers the people it was set up for.")
    hub.uploaded = []
    await sending.sendAgain()
    XCTAssertEqual(hub.uploaded, [])
    XCTAssertEqual(hub.made.count, 2)
    XCTAssertNil(sending.now)
  }

  private let off = TaughtNo(hubStatus: 403, message: "Saving skills is off.")

  func testAPictureGoesAgainOnceTheServerMayHaveClearedItAndNotBefore() async {
    hub.callFails = [off]
    await sending.send(agentId: "scout", recording: recording([step("s1")]), pictures: pictures("s1"))
    hub.now += 11 * 3600
    hub.callFails = [off]
    await sending.sendAgain()
    XCTAssertEqual(hub.uploaded.count, 1)
    hub.now += 2 * 3600
    await sending.sendAgain()
    XCTAssertEqual(hub.uploaded, ["step-1.jpg", "step-1.jpg"])
    XCTAssertEqual(hub.made.map { $0.recording.steps[0].imageFileId }, ["f1", "f1", "f2"])
    // the first copy doesn't stay behind on the server
    await hub.clock.advance()
    XCTAssertEqual(hub.deletedFiles, ["f1"])
    XCTAssertNil(sending.now)
  }

  func testItGoesWithoutAPictureRefusedTheSecondTimeNeverWithOneThatMayBeGone() async {
    hub.callFails = [off]
    await sending.send(agentId: "scout", recording: recording([step("s1")]), pictures: pictures("s1"))
    hub.now += 25 * 3600
    hub.uploadFails = [TaughtNo(hubStatus: 413, message: "Payload Too Large")]
    await sending.sendAgain()
    XCTAssertNil(hub.made.last?.recording.steps[0].imageFileId)
    XCTAssertNil(sending.now)
  }

  func testAStepGoesWithoutAPictureThatWillNeverBeTaken() async {
    hub.uploadFails = [TaughtNo(hubStatus: 413, message: "Payload Too Large")]
    await sending.send(agentId: "scout", recording: recording([step("s1"), step("s2")]), pictures: ["s1": Data([1]), "s2": Data()])
    XCTAssertEqual(hub.made.first?.recording.steps.map(\.imageFileId), [nil, nil])
    XCTAssertNil(sending.now)
  }

  func testTheSameOneHandedInTwiceIsSentOnce() async {
    let one = recording([step("s1")])
    hub.holdCalls = true
    let first = await start("scout", one)
    let second = await start("scout", one)
    await hub.releaseCalls()
    await first.value
    await second.value
    XCTAssertEqual(hub.made.count, 1)
  }

  // MARK: thrown away

  func testThrowingAwayARefusedOneTakesItsPicturesOffTheServer() async {
    hub.callFails = [TaughtNo(hubStatus: 409, message: "You keep what's on your screen on your own computers.")]
    await sending.send(agentId: "scout", recording: recording(), pictures: pictures("s1", "s2"))
    XCTAssertEqual(sending.now?.error, "You keep what's on your screen on your own computers.")
    // kept while they may still try again
    XCTAssertEqual(hub.deletedFiles, [])
    sending.throwAway()
    await hub.clock.advance()
    XCTAssertEqual(hub.deletedFiles.count, 2)
    XCTAssertNil(sending.now)
  }

  func testAPictureThatLandsAfterItWasThrownAwayIsTakenBack() async {
    hub.holdUploads = true
    let done = await start("scout", recording(), pictures("s1", "s2"))
    await hub.release(1)
    sending.throwAway()
    await hub.release(1)
    await done.value
    XCTAssertEqual(hub.deletedFiles.sorted(), ["f1", "f2"])
    XCTAssertEqual(hub.made.count, 0)
  }

  func testATaskMadeAnywayAfterItWasThrownAwayIsTakenBack() async {
    hub.holdCalls = true
    let done = await start("scout", recording([step("s1")]))
    sending.throwAway()
    XCTAssertNil(sending.now)
    await hub.releaseCalls()
    await done.value
    await hub.clock.advance()
    XCTAssertEqual(hub.requests.last.map { "\($0.method) \($0.path)" }, "DELETE /api/taught/t1")
    XCTAssertNil(sending.arrived)
  }

  func testANewerOneTakesTheFailedOnesPlaceAndTheFailedOneComesBackAfter() async {
    hub.callFails = [offline]
    await sending.send(agentId: "scout", recording: recording([step("s1")]), pictures: [:])
    await sending.send(agentId: "nova", recording: recording([step("s2")]), pictures: [:])
    // the newer one went, and the older one is there to try again
    XCTAssertEqual(sending.now?.agentId, "scout")
    XCTAssertEqual(sending.now?.busy, false)
    XCTAssertTrue(sending.now?.error?.contains("Couldn't reach") == true)
    await sending.sendAgain()
    XCTAssertEqual(hub.made.map(\.agentId), ["scout", "nova", "scout"])
    XCTAssertNil(sending.now)
  }

  func testSigningOutForgetsWhatWasOnItsWay() async {
    hub.holdUploads = true
    let done = await start("scout", recording([step("s1")]), pictures("s1"))
    sending.forget()
    XCTAssertNil(sending.now)
    await hub.release(1)
    await done.value
    XCTAssertEqual(hub.made.count, 0)
  }

  // MARK: showing one step again

  private func oldTask() -> Data {
    taughtTaskJSON(TaskPlan(name: "Sales", steps: [PlanStep(id: "p1", say: "Open the till"), PlanStep(id: "p2", say: "Export", otherwise: "skip", final: true)]))
  }

  func testShowingAStepAgainReplacesItWithNoNewTaskAndNoPictures() async {
    hub.taskJSON = oldTask()
    await sending.send(agentId: "scout", recording: recording([step("s1"), step("s2", .key, on: nil, keys: "enter")]), pictures: pictures("s1"), again: TaughtAgain(taskId: "t9", stepId: "p2"))
    XCTAssertEqual(hub.uploaded, [])
    XCTAssertEqual(hub.made.count, 0)
    XCTAssertEqual(hub.requests.map { "\($0.method) \($0.path)" }, ["GET /api/taught/t9", "PUT /api/taught/t9/plan"])
    struct Body: Decodable { var plan: TaskPlan }
    let plan = try! JSONDecoder().decode(Body.self, from: hub.requests[1].body!).plan
    XCTAssertEqual(plan.steps.map(\.say), ["Open the till", "Click Export CSV", "Press Return"])
    XCTAssertEqual(plan.steps.last?.final, true)
    XCTAssertEqual(plan.steps.last?.otherwise, "skip")
    XCTAssertEqual(sending.arrived, "t9")
  }

  func testItSaysWhenTheStepIsGoneAndKeepsTheRecording() async {
    hub.taskJSON = oldTask()
    await sending.send(agentId: "scout", recording: recording([step("s1")]), pictures: [:], again: TaughtAgain(taskId: "t9", stepId: "gone"))
    XCTAssertEqual(sending.now?.error, "That step isn't in the task anymore.")
    XCTAssertEqual(sending.now?.busy, false)
    XCTAssertFalse(hub.requests.contains { $0.method == "PUT" })
  }

  func testWhyItDidntGoIsSaidInPlainWords() {
    XCTAssertEqual(TaughtSending.why(TaughtNo(hubStatus: 400, message: "unknown agent")), "Unknown agent.")
    XCTAssertEqual(TaughtSending.why(TaughtNo(hubStatus: 500, message: "Internal Server Error")), "Bubble AI couldn't take it just now. Try again.")
    XCTAssertEqual(TaughtSending.why(TaughtNo(hubStatus: 400, message: "steps.0.kind: Invalid option")), "Bubble AI couldn't read that recording.")
    XCTAssertEqual(TaughtSending.why(TaughtNo(hubStatus: 413, message: "x")), "That's too much to send at once.")
    XCTAssertEqual(TaughtSending.why(TaughtNo(hubStatus: 0, message: "Couldn't reach Bubble AI at host.")), "Couldn't reach Bubble AI. Check your connection and try again.")
    XCTAssertEqual(TaughtSending.why(offline), "Couldn't reach Bubble AI. Check your connection and try again.")
  }
}
