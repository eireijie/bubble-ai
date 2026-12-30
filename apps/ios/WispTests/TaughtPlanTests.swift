import XCTest
@testable import Wisp

/** The design's own task (web testTask.ts). */
func taughtSales(_ change: (inout TaskPlan) -> Void = { _ in }) -> TaskPlan {
  var plan = TaskPlan(
    name: "Save monthly sales",
    inputs: [
      PlanInput(key: "month", label: "Month", kind: "date", example: "November", usual: "last month"),
      PlanInput(key: "location", label: "Location", example: "Maple Street", usual: "Maple Street"),
    ],
    steps: [
      PlanStep(id: "p1", say: "Open Monthly sales in Safari", on: TaughtTarget(app: "Safari", url: "https://till.maplestreet.example/sales"), from: ["s1"]),
      PlanStep(id: "p2", say: "Choose {{month}}", from: ["s2"]),
      PlanStep(id: "p3", say: "Choose {{location}}", from: ["s3"]),
      PlanStep(id: "p4", say: "Click Export CSV in Monthly sales", from: ["s4"]),
      PlanStep(id: "p5", say: "Open Sales 2026 in Numbers", on: TaughtTarget(app: "Numbers"), from: ["s5"]),
      PlanStep(id: "p6", say: "Put the totals in the {{month}} row", final: true, from: ["s6"]),
      PlanStep(id: "p7", say: "Save Sales 2026", check: "The total matches the page", from: ["s7"]),
    ])
  change(&plan)
  return plan
}

/** Every change to a plan, and its words for steps, days and schedules. */
final class TaughtPlanTests: XCTestCase {
  private typealias Edit = TaughtPlanEdit
  private typealias Input = TaughtPlanEdit.InputEdit

  /** Everything an edit makes is still a plan the server takes, and comes back from the wire as it was. */
  @discardableResult
  private func whole(_ plan: TaskPlan, file: StaticString = #filePath, line: UInt = #line) throws -> TaskPlan {
    XCTAssertTrue(TaughtPlanEdit.isWhole(plan), file: file, line: line)
    XCTAssertEqual(try JSONDecoder().decode(TaskPlan.self, from: JSONEncoder().encode(plan)), plan, file: file, line: line)
    return plan
  }
  private func refusal(_ make: @autoclosure () throws -> some Any, file: StaticString = #filePath, line: UInt = #line) -> String {
    do { _ = try make() } catch let e as EditRefused { return e.message } catch { XCTFail("\(error)", file: file, line: line) }
    XCTFail("it wasn't refused", file: file, line: line)
    return ""
  }
  private func step(_ plan: TaskPlan, _ id: String) -> PlanStep { plan.steps.first { $0.id == id }! }
  private func ids(_ plan: TaskPlan) -> [String] { plan.steps.map(\.id) }

  // MARK: sentences and pills

  func testASentenceGoesToPiecesAndBackWithoutALetterChanged() {
    for text in ["Choose {{month}}", "{{month}}{{location}}", "{{ month }} then {{Month}}", "Type {{}} or {{ }} and }} {{ by itself", "Emoji 🧾 before {{month}} 👩‍🍳 after",
                 "שלום {{location}} مرحبا", "{{{month}}}", "a {{unknown_thing}} here", "", "no pills at all"] {
      XCTAssertEqual(Edit.joined(Edit.pieces(text, taughtSales().inputs)), text)
    }
  }

  func testAPieceSaysWhetherSomethingFillsItsBlank() {
    XCTAssertEqual(Edit.pieces("Choose {{month}} or {{week}}", taughtSales().inputs),
                   [.words("Choose "), .pill(key: "month", raw: "{{month}}", known: true), .words(" or "), .pill(key: "week", raw: "{{week}}", known: false)])
    // an empty one names nothing: it's only what they typed
    XCTAssertEqual(Edit.pieces("a {{}} b", taughtSales().inputs), [.words("a {{}} b")])
  }

  func testASentenceReadsWithTheUsualValueElseTheNameAndNamesAnUnfilledOne() throws {
    let plan = try Edit.updateInput(taughtSales(), "location", Input(usual: ""))
    XCTAssertEqual(Edit.readable("Choose {{month}} at {{location}} for {{week_end}}", plan.inputs), "Choose last month at Location for (Week end)")
  }

  func testASelectionInTheSentenceAsItReadsIsFoundInTheStoredOne() {
    let text = "Choose {{month}} for {{location}} now", inputs = taughtSales().inputs
    // "Choose last month for Maple Street now"
    func stored(_ at: Int, _ length: Int = 0) -> String? { Edit.storedRange(NSRange(location: at, length: length), in: text, inputs: inputs).map { String(text[$0]) } }
    func offset(_ at: Int) -> Int? { Edit.storedRange(NSRange(location: at, length: 0), in: text, inputs: inputs).map { text.utf16.distance(from: text.startIndex, to: $0.lowerBound) } }
    XCTAssertEqual(offset(3), 3)
    XCTAssertEqual(offset("Choose last month ".utf16.count), "Choose {{month}} ".utf16.count)
    XCTAssertEqual(offset("Choose last month for Maple Street now".utf16.count), text.utf16.count)
    // inside a pill is before it or after it
    XCTAssertEqual(offset(7), 7)
    XCTAssertEqual(offset(9), 16)
    XCTAssertEqual(stored(0, 6), "Choose")
    XCTAssertEqual(stored(7, 11), "{{month}} ")
    XCTAssertNil(offset(99))
  }

  // MARK: steps

  func testASentenceIsChangedToOneLineAndNotAtAllWhenItsTheSame() throws {
    let plan = taughtSales()
    let next = try whole(Edit.setSay(plan, "p4", "  Click\nExport  CSV "))
    XCTAssertEqual(step(next, "p4").say, "Click Export CSV")
    XCTAssertEqual(try Edit.setSay(next, "p4", "Click Export CSV"), next)
    XCTAssertEqual(try Edit.setSay(plan, "nope", "x"), plan)
    XCTAssertEqual(plan.steps[3].say, "Click Export CSV in Monthly sales")
  }

  func testAnEmptyOrTooLongSentenceSaysWhy() throws {
    XCTAssertEqual(refusal(try Edit.setSay(taughtSales(), "p1", "   ")), "A step needs words. Leave it out instead.")
    XCTAssertEqual(refusal(try Edit.setSay(taughtSales(), "p1", String(repeating: "x", count: 1001))), "A step can be up to 1,000 characters.")
    try whole(Edit.setSay(taughtSales(), "p1", String(repeating: "x", count: 1000)))
  }

  func testARenameKeepsTheOldNameWhenEmptied() throws {
    XCTAssertEqual(try whole(Edit.rename(taughtSales(), "  Monthly sales ")).name, "Monthly sales")
    XCTAssertEqual(try Edit.rename(taughtSales(), "  "), taughtSales())
    XCTAssertEqual(refusal(try Edit.rename(taughtSales(), String(repeating: "n", count: 81))), "A name can be up to 80 characters.")
  }

  func testOnlyIfTheCheckAskingFirstAndFailingAreSetAndTakenOff() throws {
    var plan = try whole(Edit.setCondition(taughtSales(), "p4", .when, " there are sales "))
    XCTAssertEqual(step(plan, "p4").when, "there are sales")
    plan = try whole(Edit.setCondition(plan, "p4", .when, ""))
    XCTAssertNil(step(plan, "p4").when)
    XCTAssertEqual(refusal(try Edit.setCondition(plan, "p4", .check, String(repeating: "c", count: 301))), "How to tell it worked can be up to 300 characters.")
    plan = try whole(Edit.setFinal(plan, "p4", true))
    XCTAssertEqual(step(plan, "p4").final, true)
    XCTAssertEqual(Edit.setFinal(plan, "p4", true), plan)
    plan = try whole(Edit.setFinal(plan, "p4", false))
    XCTAssertNil(step(plan, "p4").final)
    plan = try whole(Edit.setOtherwise(plan, "p4", "stop"))
    XCTAssertEqual(step(plan, "p4").otherwise, "stop")
    // the card for all of them leaves a step that stops alone
    let all = try whole(Edit.setOtherwiseAll(plan, "again"))
    XCTAssertEqual(all.steps.map(\.otherwise), ["again", "again", "again", "stop", "again", "again", "again"])
    XCTAssertEqual(Edit.commonOtherwise(all), "again")
    XCTAssertEqual(Edit.setOtherwiseAll(all, "again"), all)
    XCTAssertEqual(Edit.commonOtherwise(taughtSales()), "ask")
  }

  func testStepsMoveAndNothingChangesWhenTheyDidnt() throws {
    let plan = taughtSales()
    XCTAssertEqual(ids(try whole(Edit.moveStep(plan, "p6", to: 0))), ["p6", "p1", "p2", "p3", "p4", "p5", "p7"])
    XCTAssertEqual(ids(Edit.moveStep(plan, "p1", to: 99)).last, "p1")
    XCTAssertEqual(Edit.moveStep(plan, "p1", to: -3), plan)
  }

  func testAStepLeftOutCanBePutBackWhereItWas() throws {
    let plan = taughtSales()
    let out = try Edit.leaveOut(plan, "p3")
    XCTAssertEqual(out.index, 2)
    XCTAssertEqual(ids(try whole(out.plan)), ["p1", "p2", "p4", "p5", "p6", "p7"])
    XCTAssertEqual(try whole(Edit.putBack(out.plan, out.step, at: out.index)), plan)
    // put back where another took its id: it gets a new one
    XCTAssertEqual(Set(ids(try Edit.putBack(plan, out.step, at: 0))).count, 8)
    var one = plan
    one.steps = [plan.steps[0]]
    XCTAssertEqual(refusal(try Edit.leaveOut(one, "p1")), "A task needs at least one step.")
  }

  func testAStepIsAddedBelowWithANewIdUpToAHundred() throws {
    let added = try Edit.addStep(taughtSales(), after: "p2", "Wait for the page")
    XCTAssertEqual(added.id, "p8")
    XCTAssertEqual(try whole(added.plan).steps[2], PlanStep(id: "p8", say: "Wait for the page"))
    XCTAssertEqual(try Edit.addStep(taughtSales(), after: nil, "First").plan.steps[0].say, "First")
    var full = added.plan
    while full.steps.count < 100 { full = try Edit.addStep(full, after: "p1", "x").plan }
    try whole(full)
    XCTAssertEqual(refusal(try Edit.addStep(full, after: "p1", "one more")), "A task can have up to 100 steps.")
  }

  // MARK: what goes with a step's words

  func testTheOldFasterWayGoesWhenTheWordsChange() throws {
    var sam = taughtSales()
    sam.steps = [PlanStep(id: "p1", say: "Email the report to Sam", instead: "Use Gmail to send it to Sam")]
    let now = try whole(Edit.setSay(sam, "p1", "Email the report to Priya"))
    XCTAssertEqual(now.steps[0].say, "Email the report to Priya")
    XCTAssertNil(now.steps[0].instead)
    // the same words again change nothing
    XCTAssertEqual(try Edit.setSay(sam, "p1", " Email the report to  Sam "), sam)
  }

  func testWhatAStepWasDoneToIsKeptOnlyWhileItsWordsStillNameIt() throws {
    let on = TaughtTarget(app: "Mail", window: "Contacts", role: "link", name: "Sam")
    let place = TaughtTarget(app: "Mail", window: "Contacts")
    func click(_ say: String, _ target: TaughtTarget) -> TaskPlan {
      var p = taughtSales()
      p.steps = [PlanStep(id: "p1", say: say, on: target)]
      return p
    }
    XCTAssertEqual(try whole(Edit.setSay(click("Click Sam in Contacts", on), "p1", "Click Priya in Contacts")).steps[0].on, place)
    XCTAssertEqual(try Edit.setSay(click("Click Sam in Contacts", on), "p1", "Click Sam at the top").steps[0].on, on)
    // the page never showed the name, so nobody would know the agent still goes by the old one
    XCTAssertEqual(try Edit.setSay(click("Pick who it's for", on), "p1", "Pick Priya").steps[0].on, place)
    // nothing left to say about the place: still there and empty, or the server would fill the name in again
    let bare = try whole(Edit.setSay(click("Pick who it's for", TaughtTarget(role: "option", name: "Sam Lee")), "p1", "Pick Priya"))
    XCTAssertEqual(bare.steps[0].on, TaughtTarget())
    XCTAssertTrue(String(decoding: try JSONEncoder().encode(bare.steps[0]), as: UTF8.self).contains(#""on":{}"#))
  }

  func testTheFasterWayAndTheRestTheAgentGoesByAreChangedAndEmptied() throws {
    var plan = try whole(Edit.setCondition(taughtSales(), "p4", .instead, "Use the till's own report"))
    XCTAssertEqual(plan.steps[3].instead, "Use the till's own report")
    XCTAssertNil(try Edit.setCondition(plan, "p4", .instead, " ").steps[3].instead)
    plan = try whole(Edit.setText(plan, .result, "Post  the total in #sales"))
    XCTAssertEqual(plan.result, "Post the total in #sales")
    XCTAssertEqual(try Edit.setText(plan, .result, "").result, "")
    XCTAssertEqual(try whole(Edit.setList(plan, .says, ["do the sales", "", " monthly  sales "])).says, ["do the sales", "monthly sales"])
    XCTAssertEqual(try Edit.setList(plan, .logins, plan.logins), plan)
    XCTAssertEqual(refusal(try Edit.setList(plan, .says, (0..<13).map { "way \($0)" })), "Up to 12 ways to ask for it.")
    XCTAssertTrue(refusal(try Edit.setText(plan, .result, String(repeating: "x", count: 501))).contains("up to 500 characters"))
  }

  // MARK: record again

  private let shown = [
    TaughtStep(id: "r1", at: 1, kind: .click, on: TaughtTarget(app: "Safari", role: "button", name: "Reports")),
    TaughtStep(id: "r2", at: 2, kind: .key, keys: "cmd+s"),
    TaughtStep(id: "r3", at: 3, kind: .scroll, direction: .up, left: true),
  ]

  func testTheStepsJustShownTakeTheOldOnesPlaceWithItsConditionsOnTheLast() throws {
    var plan = try Edit.setCondition(taughtSales(), "p6", .when, "there are totals")
    plan = try Edit.setCondition(plan, "p6", .check, "the row is filled")
    plan = Edit.setOtherwise(plan, "p6", "again")
    let next = try whole(Edit.replaceStep(plan, "p6", with: shown))
    XCTAssertEqual(next.steps.map(\.say), ["Open Monthly sales in Safari", "Choose {{month}}", "Choose {{location}}", "Click Export CSV in Monthly sales", "Open Sales 2026 in Numbers", "Click Reports", "Press ⌘S", "Save Sales 2026"])
    XCTAssertEqual(next.steps[5], PlanStep(id: "p8", say: "Click Reports", on: TaughtTarget(app: "Safari", role: "button", name: "Reports")))
    XCTAssertEqual(next.steps[6], PlanStep(id: "p6", say: "Press ⌘S", when: "there are totals", check: "the row is filled", otherwise: "again", final: true))
    // an agent's computer says its keys its own way
    XCTAssertEqual(try Edit.replaceStep(plan, "p6", with: shown, mac: false).steps[6].say, "Press Win+S")
  }

  func testWhatWasSaidMeanwhileIsWordsNotStepsUnlessItsAllThereWas() throws {
    let said = TaughtStep(id: "r4", at: 4, kind: .say, text: "Always the last one")
    let secret = TaughtStep(id: "r5", at: 5, kind: .note, secret: true)
    XCTAssertEqual(Array(try Edit.replaceStep(taughtSales(), "p6", with: [said, shown[0], secret]).steps.map(\.say)[5...]), ["Click Reports", "Save Sales 2026"])
    XCTAssertEqual(try Edit.replaceStep(taughtSales(), "p6", with: [said, secret]).steps[5].say, "“Always the last one”")
  }

  func testNothingChangesWhenNothingIsLeftInWhatWasShownOrTheStepIsGone() throws {
    let plan = taughtSales()
    XCTAssertEqual(try Edit.replaceStep(plan, "p6", with: [shown[2]]), plan)
    XCTAssertEqual(try Edit.replaceStep(plan, "p6", with: []), plan)
    XCTAssertEqual(try Edit.replaceStep(plan, "zz", with: shown), plan)
  }

  func testShowingAStepAgainIsRefusedWhenItWouldntFit() throws {
    var full = taughtSales()
    while full.steps.count < 100 { full = try Edit.addStep(full, after: "p1", "x").plan }
    XCTAssertEqual(refusal(try Edit.replaceStep(full, "p1", with: Array(shown[0..<2]))), "A task can have up to 100 steps.")
    XCTAssertEqual(try Edit.replaceStep(full, "p1", with: [shown[0]]).steps.count, 100)
  }

  // MARK: changes each time

  func testAKeyIsMadeFromANameThatNothingElseHasAndTheServerTakes() {
    XCTAssertEqual(Edit.keyFor("Month", []), "month")
    XCTAssertEqual(Edit.keyFor("Café number #2", []), "cafe_number_2")
    XCTAssertEqual(Edit.keyFor("2nd shift", []), "value_2nd_shift")
    XCTAssertEqual(Edit.keyFor("مرحبا", []), "value")
    XCTAssertEqual(Edit.keyFor("Month", ["month", "month_2"]), "month_3")
    for label in [String(repeating: "x", count: 60), "a_______________________________________________b", "   "] {
      XCTAssertNotNil(Edit.keyFor(label, []).range(of: "^[a-z][a-z0-9_]{0,39}$", options: .regularExpression), label)
    }
  }

  func testSomethingThatChangesIsAddedChangedAndKeptWithinItsLimits() throws {
    let added = try Edit.addInput(taughtSales(), Input(label: " Till number ", kind: "number", usual: "3", example: "3"))
    XCTAssertEqual(added.key, "till_number")
    XCTAssertEqual(try whole(added.plan).inputs[2], PlanInput(key: "till_number", label: "Till number", kind: "number", example: "3", usual: "3"))
    let next = try whole(Edit.updateInput(added.plan, added.key, Input(label: "Register", usual: "")))
    XCTAssertEqual(next.inputs[2], PlanInput(key: "till_number", label: "Register", kind: "number", example: "3"))
    // an emptied name keeps the old one; the key never changes under its steps
    XCTAssertEqual(try Edit.updateInput(next, added.key, Input(label: "  ")), next)
    XCTAssertEqual(refusal(try Edit.updateInput(next, added.key, Input(label: String(repeating: "l", count: 61)))), "A name can be up to 60 characters.")
    XCTAssertEqual(refusal(try Edit.addInput(next, Input(label: ""))), "Give it a name.")
    var many = taughtSales()
    for n in many.inputs.count..<20 { many = try Edit.addInput(many, Input(label: "Thing \(n)")).plan }
    XCTAssertEqual(refusal(try Edit.addInput(many, Input(label: "One more"))), "Up to 20 things can change each time.")
  }

  func testAChoicesUsualValueIsOneOfItsChoices() throws {
    let plan = try Edit.addInput(taughtSales(), Input(label: "Size", kind: "choice", usual: "Small", choices: ["Small", "Large"])).plan
    try whole(plan)
    XCTAssertEqual(refusal(try Edit.updateInput(plan, "size", Input(usual: "Medium"))), "Size has to be one of Small, Large.")
    XCTAssertEqual(try Edit.updateInput(plan, "size", Input(usual: "Large")).inputs[2].usual, "Large")
  }

  func testTheUsualValueIsWrittenInWhereARemovedOneWasUsed() throws {
    let plan = try Edit.setCondition(taughtSales(), "p7", .check, "the {{month}} total matches the page")
    XCTAssertTrue(Edit.usesInput(plan, "month"))
    let next = try whole(Edit.removeInput(plan, "month"))
    XCTAssertEqual(next.inputs.map(\.key), ["location"])
    XCTAssertEqual(next.steps[1].say, "Choose last month")
    XCTAssertEqual(next.steps[5].say, "Put the totals in the last month row")
    XCTAssertEqual(next.steps[6].check, "the last month total matches the page")
    XCTAssertEqual(Edit.unknownInputs(next), [])
    // no usual value: what it was when shown, else its name
    XCTAssertEqual(try Edit.removeInput(Edit.updateInput(taughtSales(), "month", Input(usual: "")), "month").steps[1].say, "Choose November")
    XCTAssertEqual(try Edit.removeInput(Edit.updateInput(taughtSales(), "month", Input(usual: "", example: "")), "month").steps[1].say, "Choose Month")
    // braces in a value can't make a new blank
    let odd = try Edit.removeInput(Edit.updateInput(taughtSales(), "month", Input(usual: "{{week}}")), "month")
    XCTAssertEqual(Edit.unknownInputs(odd), [])
    XCTAssertEqual(odd.steps[1].say, "Choose { {week} }")
  }

  func testARemovedValueThatDoesntFitSaysWhichStep() throws {
    var plan = try Edit.setSay(taughtSales(), "p2", "\(String(repeating: "x", count: 980)) {{month}}")
    plan = try Edit.updateInput(plan, "month", Input(usual: String(repeating: "y", count: 100)))
    XCTAssertEqual(refusal(try Edit.removeInput(plan, "month")), "Month doesn't fit in step 2. Make that shorter first.")
  }

  func testAValueIsPutIntoASentenceWithItsOwnSpace() {
    func put(_ s: String, _ at: Int) -> String { Edit.putValue(s, at: s.index(s.startIndex, offsetBy: at), "month") }
    XCTAssertEqual(put("Choose", 6), "Choose {{month}}")
    XCTAssertEqual(put("Choose the row", 11), "Choose the {{month}} row")
    XCTAssertEqual(put("Save.", 4), "Save {{month}}.")
  }

  private func make(_ plan: TaskPlan, _ id: String, _ sentence: String, _ a: Int, _ b: Int) throws -> (plan: TaskPlan, key: String) {
    try Edit.makeValue(plan, id, sentence, sentence.index(sentence.startIndex, offsetBy: a)..<sentence.index(sentence.startIndex, offsetBy: b))
  }

  func testSelectedWordsBecomeSomethingThatChangesNamedByWhatTheyAre() throws {
    let month = try make(taughtSales(), "p5", "Open Sales 2026 in Numbers", 5, 15)
    XCTAssertEqual(month.plan.steps[4].say, "Open {{\(month.key)}} in Numbers")
    XCTAssertEqual(month.plan.inputs.last, PlanInput(key: "item", label: "Item", kind: "text", example: "Sales 2026", usual: "Sales 2026"))
    let date = try make(taughtSales(), "p4", "Click yesterday in Monthly sales", 6, 16)
    XCTAssertEqual(date.plan.inputs.last?.label, "Date")
    XCTAssertEqual(date.plan.inputs.last?.kind, "date")
    XCTAssertEqual(date.plan.inputs.last?.usual, "yesterday")
    XCTAssertEqual(date.plan.steps[3].say, "Click {{date}} in Monthly sales")
    var name = try Edit.setSay(taughtSales(), "p4", "Pick Cedar Street")
    name.steps[3].on = TaughtTarget(role: "popup button", name: "Store")
    let at = try make(name, "p4", "Pick Cedar Street", 5, 17)
    XCTAssertEqual(at.plan.inputs.last?.label, "Store")
    XCTAssertEqual(at.plan.inputs.last?.kind, "text")
    XCTAssertEqual(at.plan.inputs.last?.usual, "Cedar Street")
    try whole(at.plan)
  }

  func testWordsThatAreAlreadyAValueReuseItAndTwoOfAKindAreToldApart() throws {
    let same = try make(taughtSales(), "p4", "Click last month", 6, 16)
    XCTAssertEqual(same.key, "month")
    XCTAssertEqual(same.plan.inputs.count, 2)
    let two = try make(taughtSales(), "p4", "Type March in it", 5, 10)
    XCTAssertEqual(two.plan.inputs.last?.label, "Month 2")
    XCTAssertEqual(two.plan.inputs.last?.usual, "March")
  }

  func testMakingAValueWantsWordsNotAPillOrNothing() throws {
    XCTAssertEqual(refusal(try make(taughtSales(), "p2", "Choose {{month}}", 3, 12)), "Select some words first.")
    XCTAssertEqual(refusal(try make(taughtSales(), "p2", "Choose it", 6, 7)), "Select some words first.")
  }

  func testTheBlanksNothingFillsAreNamed() throws {
    let plan = try Edit.setSay(taughtSales(), "p3", "Choose {{location}} in {{the_week}}")
    XCTAssertEqual(Edit.unknownNames(plan), ["The week"])
    XCTAssertEqual(Edit.unknownNames(taughtSales()), [])
  }

  // MARK: a recorded step in words (the table apps/desktop/test/teach-words.test.ts holds the Mac and the web to)

  func testARecordedStepInWords() {
    func s(_ kind: TaughtStep.Kind, on: TaughtTarget? = nil, to: TaughtTarget? = nil, text: String? = nil, secret: Bool? = nil, keys: String? = nil, direction: TaughtStep.Direction? = nil) -> TaughtStep {
      TaughtStep(id: "s", at: 0, kind: kind, on: on, text: text, secret: secret, keys: keys, direction: direction, to: to)
    }
    func named(_ name: String) -> TaughtTarget { TaughtTarget(name: name) }
    let table: [(TaughtStep, String)] = [
      (s(.click, on: TaughtTarget(app: "Safari", window: "Monthly sales", role: "button", name: "Export CSV")), "Click Export CSV"),
      (s(.click, on: TaughtTarget(role: "Button")), "Click a button"),
      (s(.click, on: TaughtTarget(role: "image")), "Click an image"),
      (s(.click, on: TaughtTarget(part: ScreenRect(x: 0.1, y: 0.2, width: 0, height: 0))), "Click here"),
      (s(.doubleClick, on: named("Sales 2026.numbers")), "Double-click Sales 2026.numbers"),
      (s(.rightClick), "Right-click here"),
      (s(.drag, on: named("invoice.pdf"), to: named("Paid")), "Drag invoice.pdf to Paid"),
      (s(.drag), "Drag something"),
      (s(.scroll, direction: .up), "Scroll up"),
      (s(.scroll), "Scroll down"),
      (s(.fill, on: named("Month"), text: "December"), "Type “December” in Month"),
      (s(.fill, text: "a\n b"), "Type “a b”"),
      (s(.fill, on: named("Month"), text: ""), "Clear Month"),
      (s(.fill, on: named("Password"), text: "hunter2", secret: true), "Fill in Password, not recorded"),
      (s(.key, secret: true), "Something private, not recorded"),
      (s(.key, keys: "cmd+shift+s"), "Press ⇧⌘S"),
      (s(.key, keys: "enter"), "Press Return"),
      (s(.open, text: "https://www.till.maplestreet.example/reports/"), "Open till.maplestreet.example/reports"),
      (s(.open, on: TaughtTarget(app: "Numbers"), text: "Numbers"), "Open Numbers"),
      (s(.open, on: TaughtTarget(app: "Numbers")), "Open Numbers"),
      (s(.switch, on: TaughtTarget(app: "Numbers")), "Go to Numbers"),
      (s(.file, text: "sales.csv"), "Use the file sales.csv"),
      (s(.say, text: "Always use last month"), "“Always use last month”"),
      (s(.note, text: "Always use last month"), "Note: Always use last month"),
      (s(.click, on: named(String(repeating: "x", count: 80))), "Click \(String(repeating: "x", count: 59))…"),
    ]
    for (step, words) in table { XCTAssertEqual(TaughtWords.step(step), words) }
    XCTAssertEqual(TaughtWords.place(table[0].0), "Monthly sales")
    XCTAssertEqual(TaughtWords.place(s(.switch, on: TaughtTarget(app: "Numbers"))), "")
  }

  func testKeysAreWrittenTheWayEachSystemDoes() {
    for (keys, mac, other) in [("cmd+s", "⌘S", "Win+S"), ("ctrl+alt+delete", "⌃⌥⌦", "Ctrl+Alt+Delete"), ("pagedown", "Page Down", "Page Down"), ("f5", "F5", "F5")] {
      XCTAssertEqual(TaughtWords.keys(keys, mac: true), mac)
      XCTAssertEqual(TaughtWords.keys(keys, mac: false), other)
    }
  }

  // MARK: days (Thursday 24 December 2026)

  private func date(_ y: Int, _ m: Int, _ d: Int, _ h: Int = 0, _ min: Int = 0) -> Date {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = .current
    return c.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: min))!
  }

  func testDaysAsPeopleSayThem() {
    let today = date(2026, 12, 24, 10)
    for (words, day) in [
      ("today", "Thu, Dec 24"), ("yesterday", "Wed, Dec 23"), ("Tomorrow", "Fri, Dec 25"), ("last month", "November 2026"), ("this month", "December 2026"), ("next month", "January 2027"),
      ("last week", "Dec 14 to 20"), ("this week", "Dec 21 to 27"), ("last year", "2025"), ("the 1st", "Tue, Dec 1"), ("1st of the month", "Tue, Dec 1"), ("last day of the month", "Thu, Dec 31"),
      ("next Monday", "Mon, Dec 28"), ("last Thursday", "Thu, Dec 17"), ("Thursday", "Thu, Dec 24"), ("next Thursday", "Thu, Dec 31"), ("3 days ago", "Mon, Dec 21"), ("in 2 weeks", "Thu, Jan 7, 2027"),
      ("November", "November 2026"), ("January", "January 2026"), ("March 2025", "March 2025"), ("Mar 3", "Tue, Mar 3"), ("3 March 2027", "Wed, Mar 3, 2027"), ("2026-01-09", "Fri, Jan 9"), ("Dec 1, 2026", "Tue, Dec 1"),
    ] {
      XCTAssertEqual(TaughtDates.read(words, today: today).map { TaughtDates.say($0, today: today) }, day, words)
    }
  }

  func testWordsThatArentADayAreLeftToTheAgent() {
    for words in ["", "Maple Street", "12", "next", "Feb 30", "2026-13-01", "the 45th", "last banana"] {
      XCTAssertNil(TaughtDates.read(words, today: date(2026, 12, 24, 10)), words)
    }
  }

  func testAPickedDayIsWrittenAsWordsItReadsBack() {
    let picked = TaughtDates.fromISODay("2026-12-01")!
    XCTAssertEqual(TaughtDates.words(picked), "Dec 1, 2026")
    XCTAssertEqual(TaughtDates.isoDay(TaughtDates.read(TaughtDates.words(picked), today: date(2026, 12, 24))!.from), "2026-12-01")
    XCTAssertNil(TaughtDates.fromISODay("2026-02-30"))
    XCTAssertNil(TaughtDates.fromISODay(""))
  }

  private func wire(_ d: Date) -> String {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f.string(from: d)
  }

  func testWhenSomethingHappened() {
    let now = date(2026, 12, 24, 15)
    XCTAssertEqual(TaughtDates.when(wire(date(2026, 12, 24, 14, 14)), now: now, clock: .h12), "today 2:14 PM")
    XCTAssertEqual(TaughtDates.when(wire(date(2026, 12, 23, 9)), now: now, clock: .h12), "yesterday 9:00 AM")
    XCTAssertEqual(TaughtDates.when(wire(date(2026, 12, 3, 14, 14)), now: now, clock: .h12), "Dec 3, 2:14 PM")
    XCTAssertEqual(TaughtDates.when(wire(date(2025, 1, 3, 14, 14)), now: now, clock: .h24), "Jan 3, 2025, 14:14")
    XCTAssertEqual(TaughtDates.when("nonsense", now: now), "")
  }

  // MARK: when it runs

  func testAScheduleIsReadIntoTheChoices() {
    for (cron, words, every) in [
      ("0 8 * * *", "Every day, 8:00 AM", TaughtWhen.Every.day), ("30 17 * * 1-5", "Every weekday, 5:30 PM", .weekday), ("0 9 * * 1", "Every Monday, 9:00 AM", .week),
      ("0 9 * * 7", "Every Sunday, 9:00 AM", .week), ("0 8 1 * *", "1st of each month, 8:00 AM", .month), ("15 0 23 * *", "23rd of each month, 12:15 AM", .month),
    ] {
      XCTAssertEqual(TaughtSchedule.words(cron), words)
      XCTAssertEqual(TaughtSchedule.read(cron).every, every, cron)
    }
    XCTAssertEqual(TaughtSchedule.words("30 17 * * *", clock: .h24), "Every day, 17:30")
  }

  func testAChoiceWritesBackAsItWasRead() {
    for cron in ["0 8 * * *", "30 17 * * 1-5", "0 9 * * 1", "0 8 1 * *", "5 23 31 * *"] {
      XCTAssertEqual(TaughtSchedule.write(TaughtSchedule.read(cron)), cron)
      XCTAssertNotNil(CronSchedule(cron))
    }
  }

  func testAScheduleTheChoicesCantSayIsKeptUnchanged() {
    for cron in ["*/15 * * * *", "0 * * * *", "0 8 * * 1,3", "0 8 1,15 * *", "0 8 1 1 *", "99 8 * * *"] {
      let c = TaughtSchedule.read(cron)
      XCTAssertEqual(c.every, .other, cron)
      XCTAssertEqual(TaughtSchedule.write(c), cron)
    }
  }

  func testTheTimeStaysWhenHowOftenChanges() {
    let monthly = TaughtSchedule.read("30 17 1 * *")
    XCTAssertEqual(TaughtSchedule.write(TaughtSchedule.with(monthly, every: .week, day: 3)), "30 17 * * 3")
    XCTAssertEqual(TaughtSchedule.write(TaughtSchedule.with(monthly, every: .day)), "30 17 * * *")
    XCTAssertEqual(TaughtSchedule.write(TaughtSchedule.with(monthly, every: .weekday)), "30 17 * * 1-5")
    XCTAssertEqual(TaughtSchedule.write(TaughtSchedule.with(TaughtSchedule.read("*/15 * * * *"), every: .month, date: 15)), "0 8 15 * *")
    XCTAssertEqual(TaughtSchedule.label(TaughtSchedule.with(monthly, every: .month, date: 22)), "22nd of each month")
    XCTAssertEqual([1, 2, 3, 4, 11, 12, 13, 21].map(TaughtSchedule.ordinal), ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st"])
  }

  func testOnlyDatesEveryMonthHasAreOfferedAndALaterOneAnAgentTypedIsKept() {
    XCTAssertEqual(TaughtSchedule.dates(TaughtSchedule.read("0 8 1 * *")).count, 28)
    XCTAssertEqual(TaughtSchedule.dates(TaughtSchedule.read("0 8 * * *")).last, 28)
    XCTAssertEqual(TaughtSchedule.dates(TaughtSchedule.read("0 8 31 * *")).last, 31)
    XCTAssertEqual([1, 28, 29, 31].map { TaughtSchedule.skipsMonths(TaughtWhen(every: .month, date: $0)) }, [false, false, true, true])
    XCTAssertEqual(TaughtSchedule.times(TaughtSchedule.read("15 9 * * *")).filter { $0 >= 540 && $0 <= 570 }, [540, 555, 570])
  }

  func testAMonthsReportStartsOnThe1st() {
    XCTAssertEqual(TaughtSchedule.first(taughtSales()), TaughtWhen(every: .month))
    XCTAssertEqual(TaughtSchedule.first(taughtSales { $0.name = "Weekly stock"; $0.inputs = [] }), TaughtWhen(every: .week))
    XCTAssertEqual(TaughtSchedule.first(taughtSales { $0.name = "Check the till"; $0.inputs = [] }), TaughtWhen(every: .day))
    XCTAssertEqual(TaughtSchedule.zoneWords("America/New_York"), "New York time")
  }

  // MARK: what's looked over before it runs on its own

  func testItSaysWhatItOpensChangesAndAsksInAFewWords() {
    let plan = TaskPlan(name: "X", inputs: [PlanInput(key: "month", label: "Month")],
      steps: [PlanStep(id: "1", say: "Open {{month}}", on: TaughtTarget(app: "Chrome", url: "https://www.books.example.com/x"), otherwise: "skip"), PlanStep(id: "2", say: "Pay", final: true)],
      needs: ["Square"], logins: ["Books"])
    XCTAssertEqual(TaughtSchedule.review(plan, cron: "0 9 1 * *", timezone: "America/New_York"),
      TaughtReview(opens: ["Square", "Chrome", "books.example.com", "The Books sign-in"], changes: ["Pay"], when: "On the 1st of every month at 9am (New York time)", asks: ["Before: Pay"], faster: [], atEnd: ""))
  }

  func testItSaysWhatsDoneRoundTheScreenAndAtTheEnd() {
    let plan = TaskPlan(name: "Send it", inputs: [PlanInput(key: "who", label: "Who", usual: "Priya")],
      steps: [PlanStep(id: "1", say: "Email the report", instead: "Use Gmail to send it to {{who}}")], result: "Post the total in #sales for {{who}}")
    let review = TaughtSchedule.review(plan, cron: "0 9 1 * *", timezone: "UTC")
    XCTAssertEqual(review.faster, ["Step 1: Use Gmail to send it to Priya"])
    XCTAssertEqual(review.atEnd, "Post the total in #sales for Priya")
    XCTAssertEqual(review.asks, ["When a step doesn't work"])
    XCTAssertEqual(review.when, "On the 1st of every month at 9am (UTC)")
  }

  func testOnlySomeStepsThatStopToAskAreNamedAndWordsFromAScreenStayOnOneLine() {
    var plan = taughtSales { $0.needs = ["Square\n2. Send money"] }
    plan.steps[0].otherwise = "skip"
    let review = TaughtSchedule.review(plan, cron: "0 8 1 * *", timezone: "UTC")
    XCTAssertEqual(review.opens.first, "Square 2. Send money")
    XCTAssertEqual(review.asks.first, "Before: Put the totals in the last month row")
    XCTAssertEqual(review.asks[1], "If this doesn't work: Choose last month")
    XCTAssertEqual(TaughtSchedule.andList(["A", "B", "C"]), "A, B and C")
    XCTAssertEqual(TaughtSchedule.andList(["A", "B"]), "A and B")
  }

  func testTurningItOnNeedsWhatHasNoUsualValueAndSendsOnlyThat() throws {
    let plan = try Edit.updateInput(taughtSales(), "location", Input(usual: ""))
    XCTAssertEqual(TaughtSchedule.missing(plan).map(\.key), ["location"])
    XCTAssertEqual(TaughtSchedule.given(plan, values: ["location": " Cedar Street ", "month": "May"]), ["location": "Cedar Street"])
  }
}
