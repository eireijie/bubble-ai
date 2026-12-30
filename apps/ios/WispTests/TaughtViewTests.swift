import XCTest
@testable import Wisp

/** What the taught screens decide: their lines, rows, buttons and words. */
@MainActor
final class TaughtViewTests: XCTestCase {
  private typealias Rules = TaughtViewRules

  private let at = "2026-12-24T10:00:00.000Z"
  private func view(_ over: [String: Any] = [:], _ plan: TaskPlan? = taughtSales()) -> TaughtTask { taughtTask(plan, over) }
  private func tried(_ ok: Bool, _ steps: [[String: Any]]) -> [String: Any] {
    ["tried": ["version": 0, "at": at, "ok": ok, "steps": steps], "lastTry": ["id": "t", "status": ok ? "worked" : "failed", "at": at]]
  }
  private func notes(_ task: TaughtTask, draft: TaskPlan? = nil, refused: TaughtProblem? = nil, unsent: Bool = false, said: String? = nil) -> [Rules.Note] {
    Rules.notes(task, draft: draft, refused: refused, unsent: unsent, said: said, agentName: "Scout")
  }

  // MARK: the quiet lines

  func testAPlanWithNothingGoingOnHasNoLines() {
    XCTAssertEqual(notes(view()), [])
  }

  func testWritingItUpAgainAndAStoppedWriteUpSayWhatToDo() {
    XCTAssertEqual(notes(view(["writing": true])), [Rules.Note(text: "Scout is writing it up again", face: true, actions: [.openChat])])
    XCTAssertEqual(notes(view(["stopped": "The model is busy"])), [Rules.Note(text: "The model is busy", bad: true, actions: [.writeAgain, .openChat])])
  }

  func testARefusalAboutNoStepAndAnUnsentChangeAreSaid() {
    XCTAssertEqual(notes(view(), refused: TaughtProblem(text: "Too long."), unsent: true).map(\.text), ["Too long.", "Not saved yet. Trying again."])
    XCTAssertEqual(notes(view(), refused: TaughtProblem(text: "Step 3.", stepId: "p3")), [])
    XCTAssertEqual(notes(view(), said: "It's already being tried.").map(\.text), ["It's already being tried."])
  }

  func testAWholeTryGoingSaysWhoIsTryingAndOneStepDoesnt() {
    XCTAssertEqual(notes(view(["trying": ["id": "x", "status": "running", "since": at]])).map(\.text), ["Scout is trying it"])
    XCTAssertEqual(notes(view(["trying": ["id": "x", "status": "waiting", "since": at]])).map(\.text), ["Waiting for your message in the chat"])
    XCTAssertEqual(notes(view(["trying": ["id": "x", "step": "p4", "status": "running", "since": at]])), [])
  }

  func testAFailedWholeAndAnOlderScheduleAreSaid() {
    XCTAssertEqual(notes(view(tried(false, []))).map(\.text), ["Didn't work: It didn't work."])
    let on: [String: Any] = ["routineId": "r", "enabled": true, "schedule": "0 8 1 * *", "timezone": "UTC", "version": 2]
    XCTAssertEqual(notes(view(["version": 2, "changed": true, "schedule": on])), [Rules.Note(text: "The schedule still runs the version from before your changes.", actions: [.lookOver])])
  }

  func testATaskOnTheirMacSaysWhereItCanBeTried() {
    XCTAssertEqual(notes(view([:], taughtSales { $0.runs = "mine" })).map(\.text), ["Open the Bubble AI app on your Mac to try this one"])
    // the change not kept yet counts: it's what the page shows
    XCTAssertEqual(notes(view(), draft: taughtSales { $0.runs = "mine" }).map(\.text), ["Open the Bubble AI app on your Mac to try this one"])
  }

  // MARK: step rows

  private var recorded: [String: Any] {
    ["recording": ["name": "", "on": ["kind": "computer", "computerId": "c1"], "durationMs": 1, "steps": [
      ["id": "s1", "at": 1, "kind": "click", "imageFileId": "f1"], ["id": "s2", "at": 2, "kind": "click"], ["id": "s3", "at": 3, "kind": "click"],
    ]]]
  }

  func testAStepShowsThePictureOfTheLastRecordedStepItCameFromThatHasOne() {
    let task = view(recorded)
    XCTAssertEqual(Rules.pictureStep(PlanStep(id: "p", say: "x", from: ["s1", "s2"]), task.recording)?.id, "s1")
    XCTAssertNil(Rules.pictureStep(PlanStep(id: "p", say: "x", from: ["s3"]), task.recording))
    XCTAssertNil(Rules.pictureStep(PlanStep(id: "p", say: "x", from: ["gone"]), task.recording))
    XCTAssertNil(Rules.pictureStep(PlanStep(id: "p", say: "x"), task.recording))
  }

  private func rows(_ task: TaughtTask, _ plan: TaskPlan, local: TaughtProblem? = nil, refused: TaughtProblem? = nil) -> [Rules.Row] {
    Rules.rows(task, plan: plan, draft: nil, local: local, refused: refused)
  }

  func testTheLastStepsCheckHasARowOfItsOwnAndOthersSitUnderTheirStep() {
    var plan = taughtSales()
    plan.steps[1].check = "the month shows"
    let made = rows(view([:], plan), plan)
    XCTAssertEqual(made[1].check, "the month shows")
    XCTAssertNil(made[6].check)
    XCTAssertEqual(made.map(\.n), [1, 2, 3, 4, 5, 6, 7])
  }

  func testOnlyAStepThatFailsUnlikeTheRestSaysSo() {
    var plan = taughtSales()
    plan.steps[3].otherwise = "stop"
    XCTAssertEqual(rows(view([:], plan), plan).map(\.differs), [false, false, false, true, false, false, false])
  }

  func testATrysResultsMarkTheRowsAndTheOneBeingTriedDimsTheRest() {
    let failed = view(tried(false, [["id": "p1", "ok": true], ["id": "p4", "ok": false, "why": "No Export button"]]))
    let made = rows(failed, taughtSales())
    XCTAssertEqual(made[0].mark, .ok)
    XCTAssertEqual(made[3].mark, .failed)
    XCTAssertEqual(made[3].why, "No Export button")
    XCTAssertNil(made[1].mark)
    let trying = rows(view(["trying": ["id": "x", "step": "p4", "status": "running", "since": at]]), taughtSales())
    XCTAssertEqual(trying[3].mark, .working)
    XCTAssertEqual(trying.filter(\.dim).count, 6)
  }

  func testARefusalSitsByTheStepItNamesAndTheScreensOwnComesFirst() {
    let made = rows(view(), taughtSales(), local: TaughtProblem(text: "A task needs at least one step.", stepId: "p1"), refused: TaughtProblem(text: "Step 3 holds something private.", stepId: "p3"))
    XCTAssertEqual(made[0].problem, "A task needs at least one step.")
    XCTAssertEqual(made[2].problem, "Step 3 holds something private.")
    XCTAssertNil(made[1].problem)
  }

  func testAStepsMenuOffersWhatCanBeDoneNow() {
    let plan = taughtSales()
    XCTAssertEqual(Rules.can(view(), plan, 0), Rules.StepCan(tryIt: true, up: false, down: true, add: true, leave: true))
    XCTAssertEqual(Rules.can(view(), plan, 6), Rules.StepCan(tryIt: true, up: true, down: false, add: true, leave: true))
    XCTAssertFalse(Rules.can(view(), taughtSales { $0.runs = "mine" }, 0).tryIt)
    XCTAssertFalse(Rules.can(view(["trying": ["id": "x", "status": "running", "since": at]]), plan, 0).tryIt)
    XCTAssertFalse(Rules.can(view(), taughtSales { $0.steps = [$0.steps[0]] }, 0).leave)
  }

  func testDraggingAStepMovesIt() {
    XCTAssertEqual(Rules.moved(taughtSales(), from: [5], to: 0).steps.map(\.id), ["p6", "p1", "p2", "p3", "p4", "p5", "p7"])
    XCTAssertEqual(Rules.moved(taughtSales(), from: [0], to: 7).steps.map(\.id).last, "p1")
  }

  // MARK: changing words and values

  func testWordsAreKeptOnlyWhenTheyDifferAndWhatsWrongIsSaid() throws {
    XCTAssertNil(try Rules.finishEdit(taughtSales(), "p2", .say, " Choose  {{month}} "))
    XCTAssertEqual(try Rules.finishEdit(taughtSales(), "p2", .say, "Pick {{month}}")?.steps[1].say, "Pick {{month}}")
    XCTAssertEqual(try Rules.finishEdit(taughtSales(), "p4", .when, "there are sales")?.steps[3].when, "there are sales")
    XCTAssertNil(try Rules.finishEdit(taughtSales(), "p7", .check, "The total matches the page"))
    XCTAssertNil(try Rules.finishEdit(taughtSales(), "p7", .check, "")?.steps[6].check)
    XCTAssertEqual(try Rules.finishEdit(taughtSales(), "p4", .instead, "Use the report")?.steps[3].instead, "Use the report")
    XCTAssertThrowsError(try Rules.finishEdit(taughtSales(), "p2", .say, "")) { XCTAssertEqual($0.localizedDescription, "A step needs words. Leave it out instead.") }
    XCTAssertEqual(Rules.title(.when, step: 3), "Only do step 3 if")
    XCTAssertEqual(Rules.placeholder(.check), "the total matches the page")
  }

  func testAValueThatWasOnlyOpenedIsNotAddedAndOneWithAUsualValueNeedsAName() throws {
    XCTAssertNil(try Rules.keepInput(taughtSales(), key: nil, label: " ", usual: ""))
    XCTAssertThrowsError(try Rules.keepInput(taughtSales(), key: nil, label: "", usual: "3")) { XCTAssertEqual($0.localizedDescription, "Give it a name.") }
    XCTAssertEqual(try Rules.keepInput(taughtSales(), key: nil, label: "Till", usual: "3")?.inputs.last?.kind, "number")
    XCTAssertEqual(try Rules.keepInput(taughtSales(), key: nil, label: "Till", usual: "")?.inputs.last?.kind, "text")
    XCTAssertEqual(try Rules.keepInput(taughtSales(), key: "month", label: "Period", usual: "this month")?.inputs[0].label, "Period")
  }

  func testTheRestShowsOnlyWhenThereIsSomethingInItAndListsAreOneToALine() throws {
    XCTAssertEqual(Rules.Words.allCases.filter { !Rules.text($0, taughtSales()).isEmpty }, [])
    var plan = try Rules.keep(taughtSales(), .says, "do the sales\n\nclose the month")
    XCTAssertEqual(plan.says, ["do the sales", "close the month"])
    XCTAssertEqual(Rules.text(.says, plan), "“do the sales”, “close the month”")
    plan = try Rules.keep(plan, .needs, "Square")
    plan = try Rules.keep(plan, .logins, "Till back office")
    plan = try Rules.keep(plan, .result, "Post the total")
    plan = try Rules.keep(plan, .description, "Month end")
    XCTAssertEqual(Rules.Words.allCases.map { Rules.text($0, plan) }, ["Month end", "“do the sales”, “close the month”", "Square", "Till back office", "Post the total"])
    XCTAssertEqual(Rules.Words.allCases.map(\.title), ["What it's for", "You can say", "Uses", "Sign-ins", "At the end"])
    XCTAssertEqual(Rules.lines(.needs, plan), ["Square"])
  }

  // MARK: looking it over

  private func buttons(_ task: TaughtTask, plan: TaskPlan = taughtSales(), cron: String = "0 8 1 * *", values: [String: String] = [:], busy: Bool = false) -> Rules.ScheduleButtons {
    Rules.scheduleButtons(task, draft: nil, plan: plan, cron: cron, timezone: "UTC", values: values, busy: busy)
  }

  func testTheScheduleSheetsButtonsFollowWhatPressingThemWouldDo() {
    XCTAssertEqual(buttons(view()), Rules.ScheduleButtons(turnOff: false, notNow: true, main: "Turn on", enabled: true))
    XCTAssertFalse(buttons(view(), busy: true).enabled)
    XCTAssertFalse(buttons(view(tried(false, []))).enabled)
    let on = view(["version": 2, "changed": false, "schedule": ["routineId": "r", "enabled": true, "schedule": "0 8 1 * *", "timezone": "UTC", "version": 2, "inputs": [String: String]()]])
    XCTAssertEqual(buttons(on), Rules.ScheduleButtons(turnOff: true, notNow: false, main: "Done", enabled: true))
    XCTAssertEqual(buttons(on, cron: "0 9 1 * *"), Rules.ScheduleButtons(turnOff: true, notNow: true, main: "Update", enabled: true))
  }

  func testADateSaysWhatItMeansTodayUnlessTheWordsAlreadyDo() {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = .current
    let today = c.date(from: DateComponents(year: 2026, month: 12, day: 24))!
    XCTAssertEqual(TaughtValueField.meant("last month", today: today), "Today that's November 2026")
    XCTAssertNil(TaughtValueField.meant("November 2026", today: today))
    XCTAssertNil(TaughtValueField.meant("Maple Street", today: today))
    XCTAssertEqual(TaughtValueField.placeholder("date"), "yesterday, the 1st, next Monday")
    XCTAssertEqual(TaughtValueField.placeholder("file"), "sales.csv")
  }

  // MARK: what was recorded

  func testRecordedStepsAreNumberedWithTheLeftOutOnesSkipped() {
    let task = view(["recording": ["name": "", "on": ["kind": "mine"], "durationMs": 1, "steps": [
      ["id": "s1", "at": 1, "kind": "click", "on": ["name": "Export CSV", "window": "Monthly sales"]],
      ["id": "s2", "at": 2, "kind": "key", "keys": "cmd+s", "left": true],
      ["id": "s3", "at": 3, "kind": "key", "keys": "enter"],
    ]]], nil)
    let shown = Rules.shown(task.recording)
    XCTAssertEqual(shown.map(\.n), [1, nil, 2])
    XCTAssertEqual(shown.map(\.words), ["Click Export CSV", "Press ⌘S", "Press Return"])
    XCTAssertEqual(shown.map(\.sub), ["in Monthly sales", "Left out", nil])
    XCTAssertEqual(TaughtStepNumber.spoken(3, .failed), "Step 3, didn't work")
    XCTAssertEqual(TaughtStepNumber.spoken(nil, nil), "Left out")
  }

  // MARK: the card and the list

  func testACardShowsTheMessagesNameUntilItsReadAndOpensOnlyWhenItMay() {
    XCTAssertEqual(Rules.card(nil, hidden: false, failed: false, name: "Monthly sales"), Rules.Card(title: "Monthly sales", line: nil, opens: false))
    XCTAssertEqual(Rules.card(nil, hidden: true, failed: false, name: "Monthly sales").opens, false)
    XCTAssertEqual(Rules.card(nil, hidden: false, failed: true, name: "Monthly sales").opens, true)
    let read = Rules.card(view(), hidden: false, failed: false, name: "Old name")
    XCTAssertEqual(read, Rules.Card(title: "Save monthly sales", line: TaughtLine(text: "Ready to read"), opens: true))
    XCTAssertEqual(Rules.card(view([:], nil), hidden: false, failed: false, name: "").title, "New task")
  }

  func testTheListShowsNothingToAGuestOrWhenThereIsNothingAndTeachingIsntAdded() {
    XCTAssertFalse(Rules.listShows(guest: true, teach: true, tasks: 2, unsent: true))
    XCTAssertFalse(Rules.listShows(guest: false, teach: false, tasks: 0, unsent: false))
    XCTAssertTrue(Rules.listShows(guest: false, teach: true, tasks: 0, unsent: false))
    XCTAssertTrue(Rules.listShows(guest: false, teach: false, tasks: 1, unsent: false))
    XCTAssertTrue(Rules.listShows(guest: false, teach: false, tasks: 0, unsent: true))
  }

  private func store(_ replies: [String: (Int, Data)]) throws -> Store {
    ManagementHTTPStub.responses.withLock { $0 = replies }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false)
    store.api = API(base: URL(string: "https://management.test")!, token: "test", session: URLSession(configuration: config))
    return store
  }
  private var asked: Int { ManagementHTTPStub.requests.withLock { $0 }.filter { $0.url?.path == "/api/taught/tt1" }.count }

  func testManyCardsOfOneTaskReadItOnceAndAGoneOneIsOnlyItsName() async throws {
    let store = try store(["GET /api/taught/tt1": (200, taughtTaskJSON())])
    async let a: Void = store.loadTaughtCard("tt1")
    async let b: Void = store.loadTaughtCard("tt1")
    _ = await (a, b)
    // the second was asked while the first was on its way: read once more after it, never twice at once
    XCTAssertEqual(asked, 2)
    XCTAssertEqual(store.taught.cards["tt1"]?.task?.id, "tt1")
    ManagementHTTPStub.responses.withLock { $0 = ["GET /api/taught/tt1": (404, Data(#"{"error":"That task isn't here."}"#.utf8))] }
    await store.loadTaughtCard("tt1")
    XCTAssertEqual(store.taught.cards["tt1"], TaughtCardState(hidden: true))
  }

  func testACardKeepsWhatItHadWhenTheServerCouldntBeReached() async throws {
    let store = try store(["GET /api/taught/tt1": (200, taughtTaskJSON())])
    await store.loadTaughtCard("tt1")
    ManagementHTTPStub.responses.withLock { $0 = ["GET /api/taught/tt1": (500, Data(#"{"error":"x"}"#.utf8))] }
    await store.loadTaughtCard("tt1")
    XCTAssertEqual(store.taught.cards["tt1"]?.failed, true)
    XCTAssertEqual(store.taught.cards["tt1"]?.task?.id, "tt1")
  }

  func testTheSendingPageGoesToTheTaskAndLeavesOnlyWhenItWasThrownAway() {
    XCTAssertEqual(TaughtSendingPage.next(arrived: nil, there: false, seen: false), .stay)
    XCTAssertEqual(TaughtSendingPage.next(arrived: nil, there: true, seen: false), .stay)
    XCTAssertEqual(TaughtSendingPage.next(arrived: nil, there: false, seen: true), .leave)
    XCTAssertEqual(TaughtSendingPage.next(arrived: "t1", there: false, seen: true), .open("t1"))
    XCTAssertEqual(TaughtSendingPage.next(arrived: "t1", there: true, seen: false), .open("t1"))
  }

  // MARK: a step's picture (web editor.test.ts)

  private let box = CGSize(width: 72, height: 45)

  func testThePictureShowsThePartRoundWhatWasDoneMarkedWhereItWas() {
    let c = Rules.crop(natural: CGSize(width: 1440, height: 900), box: box, part: ScreenRect(x: 0.5, y: 0.5, width: 0, height: 0))
    // a point is shown with a tenth of the picture round it
    XCTAssertEqual(c.size.width, 720, accuracy: 1e-6)
    XCTAssertEqual(c.mark!.x, 36, accuracy: 1e-6)
    XCTAssertEqual(c.mark!.y, 22.5, accuracy: 1e-6)
    XCTAssertEqual(c.origin.x, 36 - 0.5 * 720, accuracy: 1e-6)
  }

  func testAThingIsMarkedTowardsItsLowerRightAndNeverOutside() {
    let c = Rules.crop(natural: CGSize(width: 1000, height: 1000), box: box, part: ScreenRect(x: 0.4, y: 0.45, width: 0.2, height: 0.05))
    XCTAssertGreaterThan(c.mark!.x, 46)
    XCTAssertLessThan(c.mark!.x, 66)
    XCTAssertGreaterThan(c.mark!.y, 22.5)
    let all = Rules.crop(natural: CGSize(width: 1000, height: 4000), box: box, part: ScreenRect(x: 0, y: 0, width: 1, height: 1))
    XCTAssertLessThanOrEqual(all.mark!.y, 45)
  }

  func testTheCropStaysInsideThePictureAndTheWholeShowsWhenWhereIsntKnown() {
    let corner = Rules.crop(natural: CGSize(width: 1440, height: 900), box: box, part: ScreenRect(x: 1, y: 1, width: 0, height: 0))
    XCTAssertEqual(corner.origin.x, 72 - corner.size.width, accuracy: 1e-6)
    XCTAssertEqual(corner.origin.y, 45 - corner.size.height, accuracy: 1e-6)
    XCTAssertEqual(corner.mark!.x, 72, accuracy: 1e-6)
    let big = Rules.crop(natural: CGSize(width: 1000, height: 2000), box: box, part: ScreenRect(x: 0, y: 0, width: 1, height: 1))
    XCTAssertGreaterThanOrEqual(big.size.height, 45)
    XCTAssertEqual(big.origin.x, 0, accuracy: 1e-6)
    XCTAssertEqual(Rules.crop(natural: CGSize(width: 1600, height: 900), box: box, part: nil), Rules.Crop(size: CGSize(width: 72, height: 40.5), origin: CGPoint(x: 0, y: 2.25), mark: nil))
  }

  // MARK: the sentence in the text view

  private var inputs: [PlanInput] { taughtSales().inputs }
  private let sentence = "Choose {{month}} for {{location}} now"

  func testTheTextViewShowsValuesAndReadsBackTheStoredSentence() {
    let shown = TaughtSentence.attributed(sentence, inputs)
    XCTAssertEqual(shown.string, "Choose last month for Maple Street now")
    XCTAssertEqual(TaughtSentence.read(shown), sentence)
    // two the same side by side stay two
    XCTAssertEqual(TaughtSentence.read(TaughtSentence.attributed("{{month}}{{month}}", inputs)), "{{month}}{{month}}")
    XCTAssertEqual(TaughtSentence.read(TaughtSentence.attributed("", inputs)), "")
  }

  func testAPillBehavesLikeOneLetter() {
    let shown = TaughtSentence.attributed(sentence, inputs)
    // "last month" is at 7..<17
    XCTAssertEqual(TaughtSentence.whole(NSRange(location: 9, length: 0), in: shown), NSRange(location: 17, length: 0))
    XCTAssertEqual(TaughtSentence.whole(NSRange(location: 16, length: 1), in: shown), NSRange(location: 7, length: 10))
    XCTAssertEqual(TaughtSentence.whole(NSRange(location: 5, length: 4), in: shown), NSRange(location: 5, length: 12))
    XCTAssertEqual(TaughtSentence.whole(NSRange(location: 7, length: 0), in: shown), NSRange(location: 7, length: 0))
  }

  func testASelectionInTheViewIsFoundInTheStoredSentence() {
    let shown = TaughtSentence.attributed(sentence, inputs)
    func words(_ at: Int, _ length: Int) -> String { String(sentence[TaughtSentence.stored(NSRange(location: at, length: length), in: shown)]) }
    XCTAssertEqual(words(0, 6), "Choose")
    XCTAssertEqual(words(7, 11), "{{month}} ")
    XCTAssertEqual(words(18, 3), "for")
    XCTAssertEqual(words(35, 3), "now")
  }

  func testOnlyPlainSelectedWordsCanBecomeAValue() {
    let shown = TaughtSentence.attributed(sentence, inputs)
    XCTAssertTrue(TaughtSentence.canMake(NSRange(location: 0, length: 6), in: shown))
    XCTAssertFalse(TaughtSentence.canMake(NSRange(location: 0, length: 0), in: shown))
    XCTAssertFalse(TaughtSentence.canMake(NSRange(location: 6, length: 1), in: shown))
    XCTAssertFalse(TaughtSentence.canMake(NSRange(location: 7, length: 10), in: shown))
    XCTAssertFalse(TaughtSentence.canMake(NSRange(location: 0, length: 999), in: shown))
  }

  func testAValuePutInGoesWhereTheCursorIsWithItsOwnSpace() {
    let typing = TaughtTyping("Choose the row", inputs)
    typing.selection = NSRange(location: 10, length: 0)
    typing.put("month", inputs)
    XCTAssertEqual(typing.sentence, "Choose the {{month}} row")
    XCTAssertEqual(typing.text.string, "Choose the last month row")
    XCTAssertEqual(typing.selection, NSRange(location: "Choose the last month".utf16.count, length: 0))
    typing.show("Choose {{month}}", inputs)
    typing.put("location", inputs)
    XCTAssertEqual(typing.sentence, "Choose {{month}} {{location}}")
    XCTAssertEqual(typing.selection.location, typing.text.length)
  }

  // MARK: the recording bar

  private func recorder() -> TeachRecorder {
    TeachRecorder(TeachSources(focused: { nil }, picture: { nil }, size: { nil }))
  }
  private func state(steps: Int = 0, last: TeachState.Last? = nil, markable: Bool = false, full: Bool = false, paused: Bool = false) -> TeachState {
    TeachState(steps: steps, last: last, markable: markable, marked: false, full: full, paused: paused)
  }

  func testTheBarAsksBeforeThrowingStepsAwayAndNotWhenThereAreNone() {
    XCTAssertNil(TaughtRecordingBar.throwAwayQuestion(0))
    XCTAssertEqual(TaughtRecordingBar.throwAwayQuestion(1), "Throw away 1 step?")
    XCTAssertEqual(TaughtRecordingBar.throwAwayQuestion(7), "Throw away 7 steps?")
  }

  func testTheBarsLineSaysWhatStandsInTheWayElseWhatWasDoneLast() {
    func line(_ s: TeachState, busy: Bool = false, problem: String? = nil) -> String { TaughtRecordingBar.line(s, busy: busy, problem: problem) }
    XCTAssertEqual(line(state()), "Do the task as you always do")
    XCTAssertEqual(line(state(), busy: true, problem: "x"), "One moment")
    XCTAssertEqual(line(state(paused: true), problem: "The computer is offline"), "The computer is offline")
    XCTAssertEqual(line(state(steps: 500, full: true, paused: true)), "That's 500 steps, the most it can hold")
    XCTAssertEqual(line(state(steps: 1, paused: true)), "Paused")
    XCTAssertEqual(line(state(steps: 1, last: .init(step: TeachStep(at: 0, kind: .type), typing: true))), "Typing")
    XCTAssertEqual(line(state(steps: 1, last: .init(step: TeachStep(at: 0, kind: .click, x: 1, y: 1), typing: false))), "Click here")
    XCTAssertEqual(line(state(steps: 1, last: .init(step: TeachStep(at: 0, kind: .key, keys: "Tab"), typing: false))), "Press Tab")
  }

  func testNothingCanBeTakenBackMarkedNotedOrFinishedWithNothingRecorded() {
    XCTAssertEqual(TaughtRecordingBar.can(state(), busy: false), .init(pause: true, undo: false, important: false, note: false, done: false, close: true))
    XCTAssertEqual(TaughtRecordingBar.can(state(steps: 2, markable: true), busy: false), .init(pause: true, undo: true, important: true, note: true, done: true, close: true))
    // full: only Done and throwing it away
    XCTAssertEqual(TaughtRecordingBar.can(state(steps: 500, markable: true, full: true), busy: false), .init(pause: false, undo: false, important: false, note: false, done: true, close: true))
    XCTAssertEqual(TaughtRecordingBar.can(state(steps: 2, markable: true), busy: true), .init(pause: false, undo: false, important: false, note: false, done: false, close: false))
  }

  func testTheBarsLineFollowsARealRecording() {
    let r = recorder()
    r.input(ScreenInput(kind: .key, keys: "Tab"))
    r.note("Use last month")
    XCTAssertEqual(TaughtRecordingBar.line(r.state(), busy: false, problem: nil), "Note: Use last month")
    r.undo()
    XCTAssertEqual(TaughtRecordingBar.line(r.state(), busy: false, problem: nil), "Press Tab")
  }
}
