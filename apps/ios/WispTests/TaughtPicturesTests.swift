import SwiftUI
import XCTest
@testable import Wisp

/** Pictures of the teaching screens, light and dark, without a window (PICTURES_DIR says where). */
@MainActor
final class TaughtPicturesTests: XCTestCase {
  private let agentJSON = ##"{"id":"a1","name":"Scout","handle":"scout","harness":"codex","model":null,"nodeId":"n1","computerId":"c1","groups":[],"settings":{},"status":"online"}"##
  private let at = "2026-12-24T14:14:00.000Z"

  /** `ScreenPicturesTests.save` draws through the layer, which comes out blank here: SwiftUI's own renderer, as the picks' pictures use. */
  private func save(_ name: String, width: CGFloat = 390, _ view: some View) throws {
    guard let dir = ProcessInfo.processInfo.environment["PICTURES_DIR"], !dir.isEmpty else { throw XCTSkip("PICTURES_DIR isn't set") }
    for dark in [false, true] {
      var drawn: Data?
      UITraitCollection(userInterfaceStyle: dark ? .dark : .light).performAsCurrent {
        let renderer = ImageRenderer(content: view.frame(width: width).background(Palette.ground).environment(\.colorScheme, dark ? .dark : .light))
        renderer.scale = 2
        drawn = renderer.uiImage?.pngData()
      }
      try XCTUnwrap(drawn).write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"))
    }
  }

  private func store() throws -> Store {
    let store = Store(loadSession: false)
    store.role = "owner"
    store.me = User(id: "u1", email: "o@example.test", name: "You")
    store.agents = [try Wire.decoder.decode(Agent.self, from: Data(agentJSON.utf8))]
    return store
  }

  /** A made-up screen: a table with a button, so the small pictures have something in them. */
  private var screen: UIImage {
    UIGraphicsImageRenderer(size: CGSize(width: 640, height: 400)).image { c in
      UIColor(white: 0.96, alpha: 1).setFill(); c.fill(CGRect(x: 0, y: 0, width: 640, height: 400))
      UIColor(white: 0.82, alpha: 1).setFill(); for row in 0..<7 { c.fill(CGRect(x: 40, y: 80 + row * 40, width: 560, height: 18)) }
      UIColor.systemBlue.setFill(); c.fill(CGRect(x: 470, y: 24, width: 130, height: 36))
    }
  }

  private var plan: TaskPlan {
    taughtSales {
      $0.steps[0].when = "the till is closed for the day"
      $0.steps[3].instead = "Use the till's own report"
      $0.needs = ["Square"]
      $0.result = "Post the total for {{month}} in #sales"
    }
  }

  private var recording: [String: Any] {
    ["name": "", "on": ["kind": "computer", "computerId": "c1"], "durationMs": 1, "steps": [
      ["id": "s1", "at": 1, "kind": "click", "imageFileId": "taught-pic", "on": ["name": "Monthly sales", "part": ["x": 0.7, "y": 0.06, "width": 0.2, "height": 0.09]]],
      ["id": "s4", "at": 4, "kind": "click", "imageFileId": "taught-pic", "on": ["name": "Export CSV", "window": "Monthly sales", "part": ["x": 0.74, "y": 0.07, "width": 0.18, "height": 0.08]]],
      ["id": "s5", "at": 5, "kind": "key", "keys": "enter", "left": true],
    ]]
  }

  private func page(_ task: TaughtTask, store: Store, left: Int? = nil) -> some View {
    let plan = task.plan!
    return TaughtPlanContent(task: task, agent: store.agents[0], notes: TaughtViewRules.notes(task, draft: nil, refused: nil, unsent: false, said: nil, agentName: "Scout"),
                             rows: TaughtViewRules.rows(task, plan: plan, draft: nil, local: nil, refused: nil), left: left, clock: .h12, act: { _ in })
      .padding(16).environment(store)
  }

  func testThePlanNotTriedYet() throws {
    TaughtPictures.keep(screen, "taught-pic")
    let store = try store()
    try save("taught-plan", page(taughtTask(plan, ["recording": recording]), store: store))
  }

  func testThePlanAfterATryThatFailedWithAStepLeftOut() throws {
    TaughtPictures.keep(screen, "taught-pic")
    let store = try store()
    var short = plan
    short.steps.remove(at: 2)
    let over: [String: Any] = ["recording": recording, "version": 2, "changed": true,
      "tried": ["version": 2, "at": at, "ok": false, "steps": [["id": "p1", "ok": true], ["id": "p2", "ok": true], ["id": "p4", "ok": false, "why": "There's no Export button"]]],
      "lastTry": ["id": "t", "status": "failed", "at": at],
      "schedule": ["routineId": "r", "enabled": true, "schedule": "0 8 1 * *", "timezone": "UTC", "version": 2]]
    try save("taught-plan-failed", page(taughtTask(short, over), store: store, left: 2))
  }

  func testAPlanOnTheirMac() throws {
    let store = try store()
    try save("taught-plan-mac", page(taughtTask(taughtSales { $0.runs = "mine"; $0.inputs = []; $0.steps = [PlanStep(id: "p1", say: "Open Monthly sales", final: true), PlanStep(id: "p2", say: "Click Export CSV", check: "a file is saved", otherwise: "stop")] }), store: store))
  }

  func testTheWriteUpAndSendingStates() throws {
    TaughtPictures.keep(screen, "taught-pic")
    let store = try store()
    let writing = taughtTask(nil, ["status": "draft", "writing": true, "recording": recording])
    try save("taught-writing", TaughtWritingContent(task: writing, agent: store.agents[0], error: nil, openChat: {}, tryAgain: {}, mark: { _, _, _ in }).padding(16).environment(store))
    let sending = TaughtSending.Sending(agentId: "a1", recording: writing.recording, busy: false, error: "Couldn't reach Bubble AI. Check your connection and try again.")
    try save("taught-sending-failed", TaughtSendingContent(now: sending, agent: store.agents[0], tryAgain: {}, throwAway: {}).padding(16).environment(store))
  }

  func testTheScheduleReview() throws {
    let task = taughtTask(plan, ["tried": ["version": 0, "at": at, "ok": true, "steps": [Any]()], "lastTry": ["id": "t", "status": "worked", "at": at]])
    var choice = TaughtSchedule.first(plan)
    choice.date = 1
    try save("taught-schedule", TaughtScheduleContent(task: task, plan: plan, choice: choice, zone: TaughtSchedule.myTimezone, values: .constant([:]), busy: false, error: nil, clock: .h12,
                                                                         pick: { _ in }, keepOther: { _ in }, turnOn: {}, turnOff: {}, close: {}).padding(16))
  }

  private func bar(_ recorder: TeachRecorder, _ agent: Agent, busy: Bool = false, problem: String? = nil) -> some View {
    TaughtRecordingBar(recorder: recorder, agent: agent, busy: busy, problem: problem, done: {}, throwAway: {}).padding(12)
  }

  func testTheRecordingBar() throws {
    let r = TeachRecorder(TeachSources(focused: { nil }, picture: { nil }, size: { nil }))
    let store = try store()
    let empty = TeachRecorder(TeachSources(focused: { nil }, picture: { nil }, size: { nil }))
    for _ in 0..<6 { r.input(ScreenInput(kind: .key, keys: "Tab")) }
    r.input(ScreenInput(kind: .note, text: "Always the last one"))
    r.important()
    let paused = TeachRecorder(TeachSources(focused: { nil }, picture: { nil }, size: { nil }))
    paused.input(ScreenInput(kind: .key, keys: "cmd+s"))
    paused.pause()
    try save("taught-bar", VStack(spacing: 12) {
      bar(empty, store.agents[0])
      bar(r, store.agents[0])
      bar(paused, store.agents[0])
      bar(r, store.agents[0], problem: "The computer is offline")
    }.environment(store))
  }

  func testTheCardsInAChat() throws {
    let cards = [
      TaughtViewRules.card(taughtTask(taughtSales(), ["tried": ["version": 0, "at": at, "ok": true, "steps": [Any]()], "lastTry": ["id": "t", "status": "worked", "at": at]]), hidden: false, failed: false, name: "", clock: .h12),
      TaughtViewRules.card(taughtTask(nil, ["writing": true]), hidden: false, failed: false, name: ""),
      TaughtViewRules.card(taughtTask(taughtSales(), ["tried": ["version": 0, "at": at, "ok": false, "steps": [["id": "p4", "ok": false, "why": "There's no Export button in Monthly sales, and nothing under a close name"]]], "lastTry": ["id": "t", "status": "failed", "at": at]]), hidden: false, failed: false, name: ""),
      TaughtViewRules.card(nil, hidden: true, failed: false, name: "Save monthly sales"),
    ]
    try save("taught-card", VStack(spacing: 0) { ForEach(cards.indices, id: \.self) { TaughtCardFace(card: cards[$0]) } })
  }

  func testTheListAboveTheRoutines() throws {
    let tasks = [
      taughtTask(taughtSales()),
      taughtTask(taughtSales { $0.name = "Check the till at closing" }, ["version": 1, "schedule": ["routineId": "r", "enabled": true, "schedule": "0 17 * * 1-5", "timezone": "UTC", "version": 1]]),
      taughtTask(nil, ["writing": true, "recording": ["name": "Send the stock email", "on": ["kind": "mine"], "steps": [Any](), "durationMs": 1]]),
    ].enumerated().map { i, task in var t = task; t.id = "tt\(i)"; return t }
    let store = try store()
    let unsent = TaughtSending.Sending(agentId: "a1", recording: tasks[0].recording, busy: true, error: nil)
    try save("taught-list", VStack(alignment: .leading, spacing: 14) {
      TaughtListContent(tasks: tasks, unsent: unsent, failed: false, teach: true, clock: .h12, open: { _ in }, teachOne: {})
      TaughtListContent(tasks: nil, unsent: nil, failed: true, teach: true, clock: .h12, open: { _ in }, teachOne: {})
    }.padding(18).environment(store))
  }
}
