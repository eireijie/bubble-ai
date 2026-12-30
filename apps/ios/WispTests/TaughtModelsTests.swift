import XCTest
@testable import Wisp

/** What the phone reads of picks and taught tasks, and that saving a plan from here loses nothing. */
final class TaughtModelsTests: XCTestCase {
  private func json(_ v: some Encodable) throws -> NSDictionary { try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(v)) as? NSDictionary) }

  func testAPlanGoesBackAsItCameWithWhatThisVersionDoesntKnow() throws {
    let sent = #"""
    {"name":"Monthly sales","description":"The report","says":["do the sales"],"inputs":[{"key":"month","label":"Month","kind":"date","example":"November","usual":"last month","hint":{"a":[1,2.5,null,true]}}],
     "steps":[{"id":"p1","say":"Open the till","on":{"app":"Safari","url":"https://till.example/reports","role":"link","name":"Reports","path":["Menu"],"part":{"x":0.25,"y":0.5,"width":0.1,"height":0.2}},"when":"it's closed","check":"it opens","otherwise":"again","final":true,"instead":"Use the export","from":["s1","s2"],"weight":3}],
     "result":"a summary","needs":["Safari"],"logins":["Till"],"runs":"mine","colour":"blue"}
    """#
    let plan = try JSONDecoder().decode(TaskPlan.self, from: Data(sent.utf8))
    XCTAssertEqual(plan.steps[0].otherwise, "again")
    XCTAssertEqual(plan.inputs[0].usual, "last month")
    let was = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(sent.utf8)) as? NSDictionary)
    XCTAssertEqual(try json(plan), was)
  }

  func testAPlanWithAStepItCantReadIsRefusedNotCutShort() {
    XCTAssertThrowsError(try JSONDecoder().decode(TaskPlan.self, from: Data(#"{"name":"A","steps":[{"id":"p1","say":"x"},{"say":"no id"}]}"#.utf8)))
  }

  func testATaskFromTheListAndOneBeingWritten() throws {
    let task = try JSONDecoder().decode(TaughtTask.self, from: Data(#"""
    {"id":"t1","agentId":"a1","createdBy":"u1","status":"draft","plan":null,"recording":{"name":"","on":{"kind":"mine","device":"Studio Mac"},"steps":[],"durationMs":4200},"skillId":null,"version":0,
     "createdAt":"2026-12-28T10:00:00.000Z","updatedAt":"2026-12-28T10:00:00.000Z","recorded":7,"writing":true,"chat":{"channelId":"c1","threadId":"m1"},"changed":true,"schedule":null,"trying":null,"lastTry":null}
    """#.utf8))
    XCTAssertNil(task.plan)
    XCTAssertEqual(task.recorded, 7)
    XCTAssertTrue(task.writing)
    XCTAssertEqual(task.recording.on.device, "Studio Mac")
  }

  func testAStepKindFromANewerServerIsLeftOutNotFatal() throws {
    let r = try JSONDecoder().decode(Recording.self, from: Data(#"{"on":{"kind":"computer","computerId":"c1"},"durationMs":1,"steps":[{"id":"s1","at":0,"kind":"click"},{"id":"s2","at":1,"kind":"hum"},{"id":"s3","at":2,"kind":"double_click"}]}"#.utf8))
    XCTAssertEqual(r.steps.map(\.id), ["s1", "s3"])
  }

  func testAPrivateStepKeepsOnlyThatSomethingWentIn() {
    var step = TaughtStep(id: "s1", at: 5, kind: .fill, on: TaughtTarget(role: "textbox", name: "Password"), text: "hunter2!", secret: true, keys: "x", before: "b", after: "a", imageFileId: "f1")
    step.important = true
    let clean = step.cleaned
    XCTAssertEqual(clean, TaughtStep(id: "s1", at: 5, kind: .fill, on: TaughtTarget(role: "textbox", name: "Password"), secret: true, important: true))
    XCTAssertEqual(TaughtStep(id: "s2", at: 0, kind: .open, text: "https://x.example/a?token=abc#k").cleaned.text, "https://x.example/a")
  }

  func testAPickIsReadWithWhatItHasAndItsAddressLosesItsQuery() throws {
    let pick = try JSONDecoder().decode(ScreenPick.self, from: Data(#"{"n":2,"name":"","kind":"hologram","element":{"role":"button","name":"Export CSV","path":[],"can":[]},"fileId":"f1"}"#.utf8))
    XCTAssertEqual(pick.n, 2)
    XCTAssertEqual(pick.name, "Export CSV")
    XCTAssertEqual(pick.fileId, "f1")
    XCTAssertEqual(ScreenPick.address("https://Bank.example/pay?key=secret#x"), "https://bank.example/pay")
    XCTAssertEqual(ScreenPick.address("https://me:pw@bank.example"), "https://bank.example/")
    XCTAssertNil(ScreenPick.address("file:///etc/passwd"))
    XCTAssertNil(ScreenPick.address("javascript:alert(1)"))
  }

  func testWhatAStepIsOnGoesBackAsItCameToo() throws {
    let json = #"{"name":"Sales","steps":[{"id":"p1","say":"Click Export","on":{"name":"Export","frame":"f1","part":{"x":0.5,"y":0.5,"width":0,"height":0}}}]}"#
    let plan = try JSONDecoder().decode(TaskPlan.self, from: Data(json.utf8))
    XCTAssertEqual(plan.steps[0].on?.name, "Export")
    let back = String(decoding: try JSONEncoder().encode(plan), as: UTF8.self)
    XCTAssertTrue(back.contains(#""frame":"f1""#))
    // one it can't read at all is refused, never saved as if there was none
    XCTAssertThrowsError(try JSONDecoder().decode(TaskPlan.self, from: Data(#"{"name":"Sales","steps":[{"id":"p1","say":"x","on":7}]}"#.utf8)))
  }
}
