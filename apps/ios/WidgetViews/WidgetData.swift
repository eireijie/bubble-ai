import SwiftUI

/** What one widget draws at one moment: the planner's state and the cached snapshot. */
struct WidgetData {
  var moment: WidgetMoment
  var snapshot: WidgetSnapshot?
  /** when the hub last confirmed it */
  var asOf: Date? = nil
  var store = WidgetStore()

  init(moment: WidgetMoment, snapshot: WidgetSnapshot?, asOf: Date? = nil, store: WidgetStore = WidgetStore()) {
    self.moment = moment; self.snapshot = snapshot; self.asOf = asOf; self.store = store
  }

  var now: Date { moment.date }
  var stale: Bool { moment.state == .stale }
  var signedOut: Bool { moment.state == .signedOut }

  func photo(_ look: WidgetLook) -> URL? { look.photo.flatMap(store.photoFile) }
  func agent(_ id: String) -> WidgetAgent? { snapshot?.agents.first { $0.id == id } }

  /** The chosen agent, else whoever most needs looking at. Nil: there is none, or the chosen one is gone. */
  func chosenAgent(_ id: String?) -> WidgetAgent? {
    if let id { return agent(id) }
    return snapshot?.agents.first
  }

  func chosenWidget(_ id: String?) -> CustomWidget? {
    if let id { return snapshot?.widgets.first { $0.id == id } }
    return snapshot?.widgets.first
  }

  /** "now", "4 min", "2 hr", "3 d" */
  static func ago(_ since: Date, now: Date) -> String {
    let s = max(0, now.timeIntervalSince(since))
    if s < 60 { return "now" }
    if s < 3600 { return "\(Int(s / 60)) min" }
    if s < 86_400 { return "\(Int(s / 3600)) hr" }
    return "\(Int(s / 86_400)) d"
  }

  static func working(_ n: Int) -> String { "\(n) working" }
  static func needYou(_ n: Int) -> String { n == 1 ? "1 needs you" : "\(n) need you" }

  /** what a widget gallery and a placeholder show: made-up, and never anyone's own */
  static var sample: WidgetData {
    let look = { (color: String) in WidgetLook(color: color) }
    let now = Date()
    let since = ISO8601DateFormatter().string(from: now.addingTimeInterval(-240))
    var snapshot = WidgetSnapshot(
      agents: [
        WidgetAgent(id: "a", name: "Scout", look: look("#6cc4ff"), state: .working, line: "Comparing prices", since: since),
        WidgetAgent(id: "b", name: "Fern", look: look("#74dba6"), state: .working, line: "Writing the newsletter", since: since),
        WidgetAgent(id: "c", name: "Atlas", look: look("#ffc04d"), state: .waiting, line: "Send the order?", since: since),
      ],
      counts: WidgetCounts(working: 2, waiting: 1, idle: 0, needsYou: 1),
      needsYou: [WidgetNeed(id: "n", kind: .question, agentId: "c", text: "Send the order today?", choices: [WidgetChoice(id: "0", label: "Yes", openInApp: false), WidgetChoice(id: "1", label: "Not yet", openInApp: false)], openInApp: false, channelId: "ch", createdAt: since)])
    snapshot.widgets = (try? JSONDecoder().decode(WidgetSnapshot.self, from: Data(Self.sampleWidgets.utf8)).widgets) ?? []
    return WidgetData(moment: WidgetMoment(date: now, state: .current), snapshot: snapshot)
  }

  private static let sampleWidgets = #"{"v":1,"agents":[],"counts":{"working":0,"waiting":0,"idle":0,"needsYou":0},"needsYou":[],"widgets":[{"id":"w","agentId":"a","key":"flour","title":"Flour left","kind":"number","value":"62%","progress":0.62,"updatedAt":"2026-01-01T00:00:00Z"}]}"#
}
