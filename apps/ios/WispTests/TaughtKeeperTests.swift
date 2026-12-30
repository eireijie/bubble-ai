import XCTest
@testable import Wisp

/** What the server said no with, in these tests. */
struct TaughtNo: TaughtHubError {
  var hubStatus: Int
  var message: String
  var errorDescription: String? { message }
}

/** A server the test answers by hand, in any order. */
@MainActor
final class TaughtServer {
  struct Request {
    var method: String
    var path: String
    var body: Data?
    var answer: CheckedContinuation<Data, Error>?
  }
  var requests: [Request] = []
  let clock = TeachClock()

  var call: TaughtCall {
    { [self] method, path, body in
      let data = try body.map { try JSONEncoder().encode($0) }
      return try await withCheckedThrowingContinuation { requests.append(Request(method: method, path: path, body: data, answer: $0)) }
    }
  }
  var sleep: @MainActor (Double) async throws -> Void { { [clock] in await clock.sleep($0) } }

  func answer(_ i: Int, _ data: Data) async {
    requests[i].answer?.resume(returning: data)
    requests[i].answer = nil
    await clock.advance()
  }
  func fail(_ i: Int, _ error: Error) async {
    requests[i].answer?.resume(throwing: error)
    requests[i].answer = nil
    await clock.advance()
  }
  func body(_ i: Int) -> [String: Any] { requests[i].body.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:] }
  func plan(_ i: Int) -> TaskPlan { try! JSONDecoder().decode(TaskPlan.self, from: JSONSerialization.data(withJSONObject: body(i)["plan"]!)) }
  var lines: [String] { requests.map { "\($0.method) \($0.path)" } }

  func end() async {
    for i in requests.indices where requests[i].answer != nil {
      requests[i].answer?.resume(throwing: CancellationError())
      requests[i].answer = nil
    }
    clock.releaseAll()
    await clock.advance()
  }
}

/** One taught task as its page holds it: nothing typed is lost, and an older answer never puts it back. */
@MainActor
final class TaughtKeeperTests: XCTestCase {
  private var hub: TaughtServer!
  private var keeper: TaughtKeeper!

  override func setUp() async throws {
    hub = TaughtServer()
    keeper = TaughtKeeper(taskId: "tt1", sleep: hub.sleep, call: hub.call)
  }
  override func tearDown() async throws {
    keeper.stop()
    await hub.end()
  }

  private func stamp(_ second: Int) -> String { "2026-12-24T10:00:\(String(format: "%02d", second)).000Z" }
  private func view(_ plan: TaskPlan? = taughtSales(), _ over: [String: Any] = [:]) -> Data { taughtTaskJSON(plan, over) }
  private func wait(_ ms: Double = 0) async { await hub.clock.advance(ms) }
  private var puts: [Int] { hub.requests.indices.filter { hub.requests[$0].method == "PUT" } }
  private func renamed(_ name: String) -> TaskPlan { try! TaughtPlanEdit.rename(keeper.plan!, name) }
  private func said(_ step: String, _ text: String) -> TaskPlan { try! TaughtPlanEdit.setSay(keeper.plan!, step, text) }
  private func ready(_ over: [String: Any] = [:], _ plan: TaskPlan = taughtSales()) async {
    keeper.start()
    await wait()
    await hub.answer(0, view(plan, over))
  }
  /** Starts something the keeper does, to answer its requests while it goes. */
  private func begin<T: Sendable>(_ work: @escaping @MainActor () async -> T) async -> Task<T, Never> {
    let task = Task { await work() }
    await wait()
    return task
  }

  // MARK: reading

  func testItShowsWhatTheServerSaysAndSaysWhenTheTaskIsntThere() async {
    keeper.start()
    await wait()
    XCTAssertEqual(keeper.phase, .loading)
    await hub.answer(0, view())
    XCTAssertEqual(keeper.phase, .ready)
    XCTAssertNil(keeper.draft)
    XCTAssertEqual(keeper.plan?.name, "Save monthly sales")
    keeper.heard("tt1")
    await wait()
    await hub.fail(1, TaughtNo(hubStatus: 404, message: "That task isn't here."))
    XCTAssertEqual(keeper.phase, .missing)
  }

  func testItHearsOnlyItsOwnTaskAndRoutinesAndOnlyWhileAPageShowsIt() async {
    keeper.heard("tt1")
    await wait()
    XCTAssertEqual(hub.requests.count, 0)
    keeper.start()
    keeper.heard("other")
    keeper.heard(nil)
    await wait()
    XCTAssertEqual(hub.lines, ["GET /api/taught/tt1", "GET /api/taught/tt1"])
    keeper.leave()
    keeper.heard("tt1")
    await wait()
    XCTAssertEqual(hub.requests.count, 2)
  }

  func testItSaysWhyItCouldntBeReadAndKeepsWhatItHasWhenALaterReadFails() async {
    keeper.start()
    await wait()
    await hub.fail(0, URLError(.notConnectedToInternet))
    XCTAssertEqual(keeper.phase, .failed)
    XCTAssertEqual(keeper.error, "Couldn't reach Bubble AI. Check your connection and try again.")
    _ = await begin { await self.keeper.load() }
    await hub.answer(1, view())
    _ = await begin { await self.keeper.load() }
    await hub.fail(2, TaughtNo(hubStatus: 500, message: "boom"))
    XCTAssertEqual(keeper.phase, .ready)
  }

  func testItNeverGoesBackToAnOlderAnswerThatArrivesLate() async {
    keeper.start()
    await wait()
    _ = await begin { await self.keeper.load() }
    await hub.answer(1, view(taughtSales(), ["updatedAt": stamp(5), "version": 2]))
    await hub.answer(0, view(taughtSales(), ["updatedAt": stamp(1), "version": 1]))
    XCTAssertEqual(keeper.task?.version, 2)
    // as new as each other: the one asked later wins, in either order of arrival
    _ = await begin { await self.keeper.load() }
    _ = await begin { await self.keeper.load() }
    await hub.answer(3, view(taughtSales(), ["updatedAt": stamp(5), "version": 4]))
    await hub.answer(2, view(taughtSales(), ["updatedAt": stamp(5), "version": 3]))
    XCTAssertEqual(keeper.task?.version, 4)
  }

  // MARK: keeping changes

  func testAChangeShowsAtOnceAndIsSentShortlyAfterOnce() async {
    await ready()
    keeper.edit(said("p1", "Open the sales page"))
    keeper.edit(said("p2", "Pick {{month}}"))
    XCTAssertEqual(keeper.plan?.steps[0].say, "Open the sales page")
    await wait(600)
    XCTAssertEqual(puts.count, 0)
    await wait(100)
    XCTAssertEqual(puts.count, 1)
    XCTAssertEqual(hub.requests[1].path, "/api/taught/tt1/plan")
    XCTAssertEqual(hub.plan(1).steps[1].say, "Pick {{month}}")
    await hub.answer(1, view(hub.plan(1), ["updatedAt": stamp(9)]))
    XCTAssertNil(keeper.draft)
    XCTAssertEqual(keeper.plan?.steps[0].say, "Open the sales page")
  }

  func testTheSamePlanIsNotAChange() async {
    await ready()
    keeper.edit(renamed("Save monthly sales"))
    XCTAssertNil(keeper.draft)
    await wait(5000)
    XCTAssertEqual(puts.count, 0)
  }

  func testTypingOverASlowSavesAnswerStaysAndIsSentNext() async {
    await ready()
    keeper.edit(renamed("One"))
    await wait(700)
    keeper.edit(renamed("Two"))
    await hub.answer(1, view(hub.plan(1), ["updatedAt": stamp(9)]))
    XCTAssertEqual(keeper.plan?.name, "Two")
    await wait(700)
    XCTAssertEqual(hub.plan(2).name, "Two")
    await hub.answer(2, view(hub.plan(2), ["updatedAt": stamp(10)]))
    XCTAssertNil(keeper.draft)
  }

  func testTheirsStaysWhenTheAgentHandsInANewPlanWhileTheyreEditing() async {
    await ready()
    keeper.edit(renamed("Mine"))
    keeper.heard("tt1")
    await wait()
    await hub.answer(1, view(taughtSales { $0.name = "The agent's" }, ["updatedAt": stamp(3)]))
    XCTAssertEqual(keeper.plan?.name, "Mine")
    await wait(700)
    XCTAssertEqual(hub.plan(puts[0]).name, "Mine")
  }

  func testWhyTheServerWontKeepOneIsSaidAndItIsntAskedAgainUntilTheyChangeIt() async {
    await ready()
    keeper.edit(said("p2", "Type the thing"))
    await wait(700)
    let why = "Step 2 holds something that looks like a password, key or card number. Take it out and try again."
    await hub.fail(1, TaughtNo(hubStatus: 400, message: why))
    XCTAssertEqual(keeper.refused, TaughtProblem(text: why, stepId: "p2"))
    XCTAssertTrue(keeper.lost)
    let kept = await keeper.flush()
    XCTAssertFalse(kept)
    await wait(60_000)
    XCTAssertEqual(puts.count, 1)
    XCTAssertEqual(keeper.plan?.steps[1].say, "Type the thing")
    keeper.edit(said("p2", "Choose {{month}}"))
    XCTAssertNil(keeper.refused)
    await wait(700)
    XCTAssertEqual(puts.count, 2)
  }

  func testABlankNothingFillsIsNamedWithoutSendingIt() async {
    await ready()
    keeper.edit(said("p3", "Choose {{location}} on {{day}}"))
    await wait(700)
    XCTAssertEqual(puts.count, 0)
    XCTAssertEqual(keeper.refused, TaughtProblem(text: "Nothing says what (Day) is. Add it above, or take it out.", stepId: "p3"))
  }

  func testSomethingTooLongIsNotSent() async {
    await ready()
    var long = keeper.plan!
    long.steps[0].say = String(repeating: "x", count: 1001)
    keeper.edit(long)
    await wait(700)
    XCTAssertEqual(puts.count, 0)
    XCTAssertEqual(keeper.refused?.text, "Something in it is too long or empty.")
  }

  func testWhatCouldntBeSentIsKeptAndTriedAgainSoonerOnceTheConnectionIsBack() async {
    await ready()
    keeper.edit(renamed("Offline"))
    await wait(700)
    await hub.fail(1, URLError(.notConnectedToInternet))
    XCTAssertTrue(keeper.unsent)
    XCTAssertTrue(keeper.lost)
    await wait(2000)
    XCTAssertEqual(puts.count, 2)
    await hub.fail(2, TaughtNo(hubStatus: 503, message: "busy"))
    await wait(2000)
    XCTAssertEqual(puts.count, 2)
    keeper.reconnected()
    await wait()
    XCTAssertEqual(puts.count, 3)
    await hub.answer(puts[2], view(hub.plan(puts[2]), ["updatedAt": stamp(30)]))
    XCTAssertNil(keeper.draft)
    XCTAssertFalse(keeper.unsent)
    XCTAssertFalse(keeper.lost)
  }

  func testWhatsLeftIsSentWhenThePageIsLeft() async {
    await ready()
    keeper.edit(renamed("Leaving"))
    keeper.leave()
    await wait()
    XCTAssertEqual(puts.count, 1)
  }

  func testWhatsLeftGoesBeforeAChangeTheServerMakesAndASaveAlreadyGoingIsWaitedFor() async {
    await ready()
    keeper.edit(renamed("A"))
    await wait(700)
    keeper.edit(renamed("B"))
    let done = await begin { await self.keeper.flush() }
    XCTAssertEqual(puts.count, 1)
    await hub.answer(1, view(hub.plan(1), ["updatedAt": stamp(4)]))
    XCTAssertEqual(puts.count, 2)
    await hub.answer(2, view(hub.plan(2), ["updatedAt": stamp(5)]))
    let ok = await done.value
    XCTAssertTrue(ok)
  }

  func testNothingMoreIsSentOnceItsDeleted() async {
    await ready()
    keeper.edit(renamed("Gone"))
    let gone = await begin { await self.keeper.delete() }
    XCTAssertEqual(hub.lines.last, "DELETE /api/taught/tt1")
    await hub.answer(1, Data(#"{"ok":true}"#.utf8))
    let why = await gone.value
    XCTAssertNil(why)
    await wait(5000)
    XCTAssertEqual(puts.count, 0)
    XCTAssertFalse(keeper.lost)
  }

  func testNothingIsSentAfterSigningOut() async {
    await ready()
    keeper.edit(renamed("Old"))
    keeper.stop()
    await wait(5000)
    XCTAssertEqual(puts.count, 0)
  }

  // MARK: what the plan's page does

  func testSaveSendsTheChangeThenSaves() async {
    await ready()
    keeper.edit(renamed("New name"))
    let done = await begin { await self.keeper.save() }
    await hub.answer(1, view(hub.plan(1), ["updatedAt": stamp(2)]))
    XCTAssertEqual(hub.lines.last, "POST /api/taught/tt1/save")
    await hub.answer(2, view(hub.plan(1), ["updatedAt": stamp(3), "version": 1, "changed": false]))
    let why = await done.value
    XCTAssertNil(why)
    XCTAssertEqual(keeper.task?.version, 1)
  }

  func testSaveNamesABlankWithoutAskingAndSaysTheServersReason() async {
    await ready()
    keeper.edit(said("p3", "Choose {{day}}"))
    let blank = await keeper.save()
    XCTAssertEqual(blank, "Nothing says what (Day) is. Add it above, or take it out.")
    XCTAssertEqual(hub.requests.count, 1)
    keeper.discard()
    let done = await begin { await self.keeper.save() }
    await hub.fail(1, TaughtNo(hubStatus: 409, message: "Saving skills is off in Settings → Skills. Turn it on to teach a task."))
    let why = await done.value
    XCTAssertEqual(why, "Saving skills is off in Settings → Skills. Turn it on to teach a task.")
  }

  func testTurningItOnSavesWhatsNewThenSchedulesThatVersion() async {
    await ready()
    let done = await begin { await self.keeper.turnOn("0 8 1 * *", timezone: "UTC", inputs: ["location": "Cedar"]) }
    XCTAssertEqual(hub.lines.last, "POST /api/taught/tt1/save")
    await hub.answer(1, view(taughtSales(), ["updatedAt": stamp(3), "version": 4, "changed": false]))
    XCTAssertEqual(hub.lines.last, "POST /api/taught/tt1/schedule")
    XCTAssertEqual(hub.body(2) as NSDictionary, ["version": 4, "schedule": "0 8 1 * *", "timezone": "UTC", "inputs": ["location": "Cedar"]])
    await hub.answer(2, view(taughtSales(), ["updatedAt": stamp(4), "version": 4, "changed": false]))
    let why = await done.value
    XCTAssertNil(why)
  }

  func testAChangeThatIsntKeptStopsAScheduleOrAWriteAgain() async {
    await ready()
    keeper.edit(said("p3", "Choose {{day}}"))
    let on = await keeper.turnOn("0 8 1 * *", timezone: "UTC", inputs: [:])
    let again = await keeper.writeAgain("shorter")
    XCTAssertEqual(on, "Your last change isn't kept yet. Put it right first.")
    XCTAssertEqual(again, "Your last change isn't kept yet. Put it right first.")
    XCTAssertEqual(hub.requests.count, 1)
  }

  func testTurningItOffWritingAgainAndMarkingAStepSendWhatTheServerTakes() async {
    await ready()
    _ = await begin { await self.keeper.turnOff() }
    XCTAssertEqual(hub.lines[1], "DELETE /api/taught/tt1/schedule")
    await hub.answer(1, view())
    _ = await begin { await self.keeper.writeAgain("  Use last month  ") }
    XCTAssertEqual(hub.lines[2], "POST /api/taught/tt1/write")
    XCTAssertEqual(hub.body(2) as NSDictionary, ["note": "Use last month"])
    await hub.answer(2, view())
    _ = await begin { await self.keeper.writeAgain("") }
    XCTAssertEqual(hub.body(3) as NSDictionary, [:])
    await hub.answer(3, view())
    _ = await begin { await self.keeper.markStep("s2", left: true) }
    XCTAssertEqual(hub.lines[4], "PATCH /api/taught/tt1/steps")
    XCTAssertEqual(hub.body(4) as NSDictionary, ["id": "s2", "left": true])
  }

  func testBringingAnOlderVersionBackDropsUnsentChanges() async {
    await ready(["version": 3])
    keeper.edit(renamed("Unsent"))
    let done = await begin { await self.keeper.bringBack(2) }
    XCTAssertNil(keeper.draft)
    XCTAssertEqual(hub.lines.last, "POST /api/taught/tt1/versions/2/restore")
    await hub.answer(1, view(taughtSales(), ["updatedAt": stamp(3), "version": 4]))
    let why = await done.value
    XCTAssertNil(why)
    await wait(5000)
    XCTAssertEqual(puts.count, 0)
  }

  func testTryingPutsTheChangeUpFirstThenAsks() async {
    await ready()
    keeper.edit(renamed("Mine"))
    let done = await begin { await self.keeper.tryIt(step: "p4", inputs: ["month": "May"]) }
    XCTAssertEqual(hub.lines.last, "PUT /api/taught/tt1/plan")
    await hub.answer(1, view(hub.plan(1), ["updatedAt": stamp(2)]))
    XCTAssertEqual(hub.lines.last, "POST /api/taught/tt1/try")
    XCTAssertEqual(hub.body(2) as NSDictionary, ["step": "p4", "inputs": ["month": "May"]])
    await hub.answer(2, Data(#"{"tryId":"t","status":"running","channelId":"dm1","threadId":"m1"}"#.utf8))
    XCTAssertEqual(hub.lines.last, "GET /api/taught/tt1")
    await hub.answer(3, view(hub.plan(1), ["updatedAt": stamp(3)]))
    let why = await done.value
    XCTAssertNil(why)
    XCTAssertEqual(keeper.tryChat?.channelId, "dm1")
    XCTAssertEqual(keeper.tryChat?.threadId, "m1")
  }

  func testTryingSaysWhyItCantAndNeverForATaskOnTheirMac() async {
    await ready()
    keeper.edit(said("p3", "Choose {{day}}"))
    let notKept = await keeper.tryIt()
    XCTAssertEqual(notKept, "Your last change isn't kept yet. Put it right, then try.")
    keeper.discard()
    let done = await begin { await self.keeper.tryIt() }
    XCTAssertEqual(hub.body(1) as NSDictionary, [:])
    await hub.fail(1, TaughtNo(hubStatus: 409, message: "It's already being tried."))
    await hub.answer(2, view())
    let why = await done.value
    XCTAssertEqual(why, "It's already being tried.")
    keeper.edit(taughtSales { $0.runs = "mine" })
    let mine = await keeper.tryIt()
    XCTAssertEqual(mine, "Open the Bubble AI app on your Mac to try this one")
    XCTAssertEqual(hub.requests.count, 3)
  }

  func testShowingAStepAgainWaitsForTheirChangeAndIsTheMacsForATaskThere() async {
    await ready()
    XCTAssertNil(keeper.recordAgain())
    keeper.edit(said("p3", "Choose {{day}}"))
    await wait(700)
    XCTAssertEqual(keeper.recordAgain(), "Your last change isn't kept yet. Record it again once it is.")
    keeper.discard()
    keeper.edit(taughtSales { $0.runs = "mine" })
    XCTAssertEqual(keeper.recordAgain(), "Open the Bubble AI app on your Mac to show a task there.")
  }

  func testItsVersionsAreRead() async throws {
    await ready()
    let list = Task { try await keeper.versions() }
    await wait()
    XCTAssertEqual(hub.lines.last, "GET /api/taught/tt1/versions")
    let plan = String(decoding: try JSONEncoder().encode(taughtSales()), as: UTF8.self)
    await hub.answer(1, Data(#"[{"version":2,"plan":\#(plan),"by":{"kind":"user","id":"u1"},"createdAt":"2026-12-24T10:00:00.000Z"}]"#.utf8))
    let versions = try await list.value
    XCTAssertEqual(versions.map(\.version), [2])
    XCTAssertEqual(versions[0].plan, taughtSales())
  }
}
