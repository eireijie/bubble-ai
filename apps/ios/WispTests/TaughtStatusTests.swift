import XCTest
@testable import Wisp

/** A task as the server sends one, for the tests of this folder. */
func taughtTaskJSON(_ plan: TaskPlan? = taughtSales(), _ over: [String: Any] = [:]) -> Data {
  var task: [String: Any] = [
    "id": "tt1", "agentId": "a1", "createdBy": "u1", "status": "review", "recording": ["name": "", "on": ["kind": "computer", "computerId": "c1"], "steps": [Any](), "durationMs": 1], "skillId": NSNull(), "version": 0,
    "createdAt": "2026-12-24T10:00:00.000Z", "updatedAt": "2026-12-24T10:00:00.000Z", "writing": false, "chat": NSNull(), "changed": true, "schedule": NSNull(), "trying": NSNull(), "lastTry": NSNull(),
  ]
  task["plan"] = plan.map { try! JSONSerialization.jsonObject(with: JSONEncoder().encode($0)) } ?? NSNull()
  for (k, v) in over { task[k] = v }
  return try! JSONSerialization.data(withJSONObject: task)
}

func taughtTask(_ plan: TaskPlan? = taughtSales(), _ over: [String: Any] = [:]) -> TaughtTask { try! JSONDecoder().decode(TaughtTask.self, from: taughtTaskJSON(plan, over)) }

/** How a task stands, what a refusal is about, and what can be tried from a phone. */
final class TaughtStatusTests: XCTestCase {
  private var now: Date {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = .current
    return c.date(from: DateComponents(year: 2026, month: 12, day: 24, hour: 15))!
  }
  private var at: String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    var c = Calendar(identifier: .gregorian)
    c.timeZone = .current
    return f.string(from: c.date(from: DateComponents(year: 2026, month: 12, day: 24, hour: 14, minute: 14))!)
  }
  private func view(_ over: [String: Any] = [:]) -> TaughtTask { taughtTask(taughtSales(), over) }
  private func tried(_ ok: Bool, _ steps: [[String: Any]] = [], step: String? = nil) -> [String: Any] {
    ["tried": ["version": 0, "at": at, "ok": ok, "steps": steps], "lastTry": ["id": "t", "step": step.map { $0 as Any } ?? NSNull(), "status": ok ? "worked" : "failed", "at": at]]
  }
  private func all(_ ok: Bool = true) -> [[String: Any]] { taughtSales().steps.map { ["id": $0.id, "ok": ok] } }
  private func head(_ task: TaughtTask, _ draft: TaskPlan? = nil) -> TaughtLine? { TaughtStatus.head(task, draft, now: now, clock: .h12) }
  private var final1: TaskPlan { TaughtPlanEdit.setFinal(taughtSales(), "p1", true) }

  // MARK: the words beside the name

  func testItSaysItWasNeverTriedThatItWorkedOrDidntAndWhen() {
    XCTAssertEqual(head(view()), TaughtLine(text: "Not tried yet"))
    XCTAssertEqual(head(view(tried(true, all()))), TaughtLine(text: "Worked today 2:14 PM", tone: .ok))
    // the agent may report the whole without saying each step
    XCTAssertEqual(head(view(tried(true))), TaughtLine(text: "Worked today 2:14 PM", tone: .ok))
    XCTAssertEqual(head(view(tried(false))), TaughtLine(text: "Didn't work", tone: .bad))
  }

  func testOneStepTriedIsntTheWholeThingWorking() {
    XCTAssertEqual(head(view(tried(true, [["id": "p4", "ok": true]], step: "p4"))), TaughtLine(text: "Step 4 worked today 2:14 PM", tone: .ok))
    XCTAssertEqual(head(view(tried(true, [["id": "p4", "ok": true], ["id": "p2", "ok": true]], step: "p4"))), TaughtLine(text: "2 of 7 steps worked", tone: .ok))
  }

  func testItSaysItChangedOnceWhatRunsDiffersFromWhatWasTried() throws {
    XCTAssertEqual(head(view(["lastTry": ["id": "t", "status": "worked", "at": at]])), TaughtLine(text: "Changed since it was tried"))
    // an unsent change that runs differently hides the ticks; a new name doesn't
    let fresh = view(tried(true, all()))
    XCTAssertEqual(head(fresh, final1), TaughtLine(text: "Changed since it was tried"))
    XCTAssertTrue(TaughtStatus.sameRuns(fresh, try TaughtPlanEdit.rename(taughtSales(), "Other name")))
    XCTAssertNil(head(view(["trying": ["id": "x", "status": "running", "since": at]])))
  }

  // MARK: a try's results

  private var failed: TaughtTask { view(tried(false, [["id": "p1", "ok": true], ["id": "p4", "ok": false, "why": "No Export button"]])) }

  func testTheStepsThatPassedAreTickedAndTheOneThatDidntSaysWhy() {
    let results = TaughtStatus.stepResults(failed, nil)
    XCTAssertEqual(results.count, 2)
    XCTAssertEqual(results["p1"]?.ok, true)
    XCTAssertEqual(results["p4"]?.why, "No Export button")
    XCTAssertTrue(TaughtStatus.stepResults(failed, final1).isEmpty)
    XCTAssertNil(TaughtStatus.wholeNote(failed, nil))
  }

  func testWhatWentWrongWithTheWholeIsSaidWhenNoStepIsToBlame() {
    func note(_ steps: [[String: Any]], _ words: String) -> String? {
      TaughtStatus.wholeNote(view(["tried": ["version": 0, "at": at, "ok": false, "steps": steps], "lastTry": ["id": "t", "status": "failed", "note": words, "at": at]]), nil)
    }
    XCTAssertEqual(note([], "It stopped before saying how it went."), "It stopped before saying how it went.")
    XCTAssertEqual(TaughtStatus.wholeNote(view(tried(false)), nil), "It didn't work.")
    // a step that failed an earlier time doesn't hide what the newest try said
    XCTAssertEqual(note([["id": "p4", "ok": false, "why": "No button"]], "The sign-in page came up"), "The sign-in page came up")
    XCTAssertNil(note([["id": "p4", "ok": false, "why": "No button"]], "No button"))
    XCTAssertNil(TaughtStatus.wholeNote(view(tried(true, all())), nil))
  }

  // MARK: turning a schedule on

  func testAScheduleIsBlockedForATaskOnTheirMacAndAfterATryThatDidntWork() {
    XCTAssertEqual(TaughtStatus.scheduleBlock(view(), taughtSales { $0.runs = "mine" }), "Runs on your Mac with you, so it can't run by itself")
    XCTAssertEqual(TaughtStatus.scheduleBlock(view(tried(false)), taughtSales()), "Last try didn't work")
    XCTAssertEqual(TaughtStatus.scheduleBlock(view(["lastTry": ["id": "t", "status": "failed", "at": at]]), taughtSales()), "Last try didn't work")
    XCTAssertNil(TaughtStatus.scheduleBlock(view(), taughtSales()))
    XCTAssertNil(TaughtStatus.scheduleBlock(view(tried(true, all())), taughtSales()))
  }

  func testItSaysHowTheLastTryWent() {
    func words(_ t: TaughtTask) -> TaughtLine { TaughtStatus.lastTryWords(t, nil, now: now, clock: .h12) }
    XCTAssertEqual(words(view()), TaughtLine(text: "Not tried yet"))
    XCTAssertEqual(words(view(tried(true, all()))), TaughtLine(text: "Today 2:14 PM, worked", tone: .ok))
    XCTAssertEqual(words(view(tried(false))), TaughtLine(text: "Today 2:14 PM, didn't work", tone: .bad))
    XCTAssertEqual(words(view(["lastTry": ["id": "t", "status": "worked", "at": at]])), TaughtLine(text: "Changed since it was tried"))
  }

  private func schedule(enabled: Bool = true, version: Any = 2) -> [String: Any] {
    ["routineId": "r", "enabled": enabled, "schedule": "0 8 1 * *", "timezone": "UTC", "version": version, "inputs": [String: String]()]
  }

  func testItSaysSavedWhenTheresNothingNewAndNoticesAnOlderVersionRunning() {
    XCTAssertFalse(TaughtStatus.nothingToSave(view(), nil))
    XCTAssertTrue(TaughtStatus.nothingToSave(view(["version": 2, "changed": false]), nil))
    XCTAssertFalse(TaughtStatus.nothingToSave(view(["version": 2, "changed": false]), taughtSales()))
    let on = schedule()
    XCTAssertFalse(TaughtStatus.olderRuns(view(["version": 2, "changed": false, "schedule": on]), nil))
    XCTAssertTrue(TaughtStatus.olderRuns(view(["version": 3, "changed": false, "schedule": on]), nil))
    XCTAssertTrue(TaughtStatus.olderRuns(view(["version": 2, "changed": true, "schedule": on]), nil))
    XCTAssertFalse(TaughtStatus.olderRuns(view(["version": 3, "schedule": schedule(enabled: false, version: NSNull())]), nil))
  }

  func testTheScheduleButtonDoesSomethingOnlyWhenSomethingDiffers() {
    let on = view(["version": 2, "changed": false, "schedule": schedule()])
    let plan = taughtSales()
    XCTAssertFalse(TaughtSchedule.differs(on, nil, plan, cron: "0 8 1 * *", timezone: "UTC", values: [:]))
    XCTAssertTrue(TaughtSchedule.differs(on, nil, plan, cron: "0 9 1 * *", timezone: "UTC", values: [:]))
    XCTAssertTrue(TaughtSchedule.differs(on, nil, plan, cron: "0 8 1 * *", timezone: "Europe/London", values: [:]))
    XCTAssertTrue(TaughtSchedule.differs(view(), nil, plan, cron: "0 8 1 * *", timezone: "UTC", values: [:]))
    XCTAssertTrue(TaughtSchedule.ready(on, plan, values: [:]))
    let asked = taughtSales { $0.inputs[1].usual = nil }
    XCTAssertFalse(TaughtSchedule.ready(on, asked, values: [:]))
    XCTAssertTrue(TaughtSchedule.ready(on, asked, values: ["location": "Cedar Street"]))
    XCTAssertTrue(TaughtSchedule.differs(on, nil, asked, cron: "0 8 1 * *", timezone: "UTC", values: ["location": "Cedar Street"]))
  }

  // MARK: the one quiet line in a list

  func testATasksLineSaysWhatItsWaitingForOrHowTheLastGoWent() {
    func line(_ t: TaughtTask) -> String { TaughtStatus.standing(t, now: now, clock: .h12).text }
    XCTAssertEqual(line(view(["writing": true])), "Writing it up")
    XCTAssertEqual(line(taughtTask(nil)), "Writing it up")
    XCTAssertEqual(line(taughtTask(nil, ["stopped": "The agent stopped."])), "Couldn't write it up")
    XCTAssertEqual(line(view(["trying": ["id": "x", "status": "waiting", "since": at]])), "Waiting for you to start it")
    XCTAssertEqual(line(view(["trying": ["id": "x", "status": "running", "since": at]])), "Trying it now")
    XCTAssertEqual(line(failed), "Didn't work: No Export button")
    XCTAssertEqual(line(view(["version": 1, "schedule": schedule()])), "1st of each month, 8:00 AM")
    XCTAssertEqual(line(view(tried(true, all()))), "Worked today 2:14 PM")
    XCTAssertEqual(line(view()), "Ready to read")
    XCTAssertEqual(line(view(["status": "saved"])), "Not tried yet")
  }

  // MARK: what the server won't keep, on the page (its own sentences, apps/hub/src/taught-plan.ts)

  private let secretBox = "is something that went into a private box, and nobody should be asked for that here. Say the person signs in themselves, or use a saved sign-in."

  func testAPrivateBoxThatCantChangeEachTimeIsSaidBesideThePillOrTheStep() {
    let pill = TaskPlan(name: "x", inputs: [PlanInput(key: "till_pin", label: "Till PIN")], steps: [PlanStep(id: "p1", say: "Type {{till_pin}}")])
    let first = TaughtProblem.from("Till PIN under what changes each time \(secretBox)", pill)
    XCTAssertEqual(first.inputKey, "till_pin")
    XCTAssertEqual(first.text, "Till PIN \(secretBox)")
    let step = TaskPlan(name: "x", inputs: [PlanInput(key: "access", label: "Access")], steps: [PlanStep(id: "p1", say: "Open the till"), PlanStep(id: "p2", say: "Type {{access}}", from: ["s1"])])
    let second = TaughtProblem.from("Step 2 uses {{access}} where something went into a private box, and nobody should be asked for that here.", step)
    XCTAssertEqual(second.stepId, "p2")
    XCTAssertEqual(second.text, "Step 2 uses (Access) where something went into a private box, and nobody should be asked for that here.")
  }

  func testABlankNothingFillsIsNamedByItsWordsBesideItsStep() {
    let plan = TaskPlan(name: "x", steps: [PlanStep(id: "p1", say: "Choose {{month_end}}")])
    let expected = TaughtProblem(text: "Nothing says what (Month end) is. Add it above, or take it out.", stepId: "p1")
    XCTAssertEqual(TaughtProblem.unfilled(["month_end"], plan), expected)
    XCTAssertEqual(TaughtProblem.from("Nothing fills in {{month_end}}. Add it under what changes each time, or take it out.", plan), expected)
    XCTAssertEqual(TaughtProblem.unfilled(["a", "b", "c"], nil).text, "Nothing says what (A), (B) or (C) are. Add them above, or take them out.")
  }

  func testAFieldsNameIsSaidInWords() {
    XCTAssertEqual(TaughtProblem.from("Step 2, when: is too long.", taughtSales()), TaughtProblem(text: "Step 2, only if: is too long.", stepId: "p2"))
    XCTAssertEqual(TaughtProblem.from("name: is empty.", taughtSales()).text, "The name is empty.")
    XCTAssertEqual(TaughtProblem.from("Month is a choice: list what it can be.", taughtSales()).inputKey, "month")
    XCTAssertEqual(TaughtProblem.from("Location's usual value has to be one of A.", taughtSales()).inputKey, "location")
  }

  // MARK: trying from a phone

  func testATaskOnTheirOwnMacCanBeReadButNotTriedOrShownAgainHere() {
    let mine = taughtSales { $0.runs = "mine" }
    XCTAssertEqual(TaughtTry.blocked(mine), "Open the Bubble AI app on your Mac to try this one")
    XCTAssertNil(TaughtTry.blocked(taughtSales()))
    XCTAssertEqual(TaughtTry.againBlocked(view(), mine), "Open the Bubble AI app on your Mac to show a task there.")
    XCTAssertNil(TaughtTry.againBlocked(view(), taughtSales()))
    // shown on their Mac: only the Mac can show a step of it again
    XCTAssertNotNil(TaughtTry.againBlocked(view(["recording": ["on": ["kind": "mine"], "steps": [Any](), "durationMs": 1]]), taughtSales()))
  }

  func testATryIsAskedFirstOnlyWhenSomethingChangesAndGivenOnlyWhatDiffers() {
    XCTAssertTrue(TaughtTry.asksFirst(taughtSales()))
    XCTAssertFalse(TaughtTry.asksFirst(taughtSales { $0.inputs = [] }))
    let inputs = taughtSales().inputs
    XCTAssertEqual(TaughtTry.values(inputs, ["month": " May ", "location": "Maple Street", "other": "x"]), ["month": "May"])
    XCTAssertEqual(TaughtTry.values(inputs, [:]), [:])
    XCTAssertTrue(TaughtTry.ready(inputs, [:]))
    let bare = [PlanInput(key: "who", label: "Who")]
    XCTAssertFalse(TaughtTry.ready(bare, ["who": "  "]))
    XCTAssertTrue(TaughtTry.ready(bare, ["who": "Priya"]))
  }
}
