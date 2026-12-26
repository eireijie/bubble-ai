import SwiftUI
import XCTest
@testable import Wisp

/**
 * The widget views, drawn at the sizes iOS gives them, plus the words they choose. Set
 * TEST_RUNNER_SHOTS_DIR when running to keep the pictures.
 */
@MainActor
final class WidgetViewTests: XCTestCase {
  private let now = Date()

  private func iso(_ secondsAgo: TimeInterval) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(-secondsAgo)) }

  /** the approved board's made-up bakery */
  private func board() throws -> WidgetSnapshot {
    let widgets = """
    [{"id":"w1","agentId":"s","key":"flour","title":"Flour left","kind":"number","value":"62%","caption":"Tuesday","progress":0.62,"updatedAt":"\(iso(60))"},
     {"id":"w2","agentId":"s","key":"orders","title":"Orders packed","kind":"progress","current":3,"total":8,"unit":"boxes","updatedAt":"\(iso(60))"},
     {"id":"w3","agentId":"s","key":"today","title":"Today","kind":"list","items":[{"label":"Proof dough","done":true},{"label":"Call Sam","value":"3 pm","done":false},{"label":"Order sacks"},{"label":"Clean proofer","done":false},{"label":"A very long label that must be cut","value":"tomorrow"}],"updatedAt":"\(iso(60))"},
     {"id":"w4","agentId":"s","key":"oven","title":"Oven","kind":"note","text":"Runs 10 degrees hot on the left. Turn the trays halfway through every bake.","updatedAt":"\(iso(60))"},
     {"id":"w5","agentId":"s","key":"fair","title":"Food fair","kind":"countdown","until":"\(iso(-3 * 86_400))","caption":"Stall 12","updatedAt":"\(iso(60))"},
     {"id":"w6","agentId":"s","key":"sales","title":"Sold today","kind":"number","value":"$1,284","caption":"Up on last week","updatedAt":"\(iso(60))"},
     {"id":"w7","agentId":"s","key":"soon","title":"Bake done","kind":"countdown","until":"\(iso(-600))","updatedAt":"\(iso(60))"}]
    """
    var s = WidgetSnapshot(
      agents: [
        WidgetAgent(id: "s", name: "Scout", look: WidgetLook(color: "#7f98a8"), state: .working, line: "Comparing flour prices", since: iso(245), channelId: "ch_s"),
        WidgetAgent(id: "f", name: "Fern", look: WidgetLook(color: "#6f9a86"), state: .working, line: "Writing the newsletter", since: iso(600), channelId: "ch_f"),
        WidgetAgent(id: "a", name: "Atlas", look: WidgetLook(color: "#a58f62"), state: .waiting, line: "Send the order to Hollis Mill?", since: iso(120), channelId: "ch_a"),
      ],
      counts: WidgetCounts(working: 2, waiting: 1, idle: 0, needsYou: 1),
      needsYou: [WidgetNeed(id: "n1", kind: .question, agentId: "a", text: "Send the order to Hollis Mill? 6 bags, $128.40.", choices: [WidgetChoice(id: "0", label: "Send", openInApp: false), WidgetChoice(id: "1", label: "Not yet", openInApp: false)], openInApp: false, channelId: "ch_a", createdAt: iso(120))])
    s.widgets = try JSONDecoder().decode(WidgetSnapshot.self, from: Data(#"{"v":1,"agents":[],"counts":{"working":0,"waiting":0,"idle":0,"needsYou":0},"needsYou":[],"widgets":\#(widgets)}"#.utf8)).widgets
    XCTAssertEqual(s.widgets.count, 7)
    return s
  }

  private func data(_ state: WidgetMoment.State = .current, _ snapshot: WidgetSnapshot?, stale: Set<String> = []) -> WidgetData {
    WidgetData(moment: WidgetMoment(date: now, state: state, staleWidgets: stale), snapshot: snapshot, asOf: now.addingTimeInterval(-3600))
  }

  // MARK: pictures

  private static let small = CGSize(width: 162, height: 162)
  private static let medium = CGSize(width: 342, height: 162)
  private static let large = CGSize(width: 342, height: 354)

  private struct Look { var scheme = ColorScheme.dark; var mono = false; var size = DynamicTypeSize.large }

  /** a widget as iOS frames it: its margins and card (in one colour: no card, on a tinted screen) */
  private func framed(_ view: some View, _ size: CGSize, _ look: Look, padding: CGFloat = 16, radius: CGFloat = 24) -> some View {
    view.padding(padding).frame(width: size.width, height: size.height)
      .background(look.mono ? Color(white: 0.12) : WidgetColors.background)
      .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
      .environment(\.colorScheme, look.mono ? .dark : look.scheme)
      .environment(\.widgetMonoOverride, look.mono)
      .dynamicTypeSize(look.size)
  }

  private func save(_ name: String, _ view: some View) throws {
    let renderer = ImageRenderer(content: view)
    renderer.scale = 2
    let image = try XCTUnwrap(renderer.uiImage, name)
    XCTAssertGreaterThan(image.size.width, 40, name)
    let png = try XCTUnwrap(image.pngData(), name)
    XCTAssertGreaterThan(png.count, 800, "\(name) drew nothing")
    let attachment = XCTAttachment(image: image)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let dir = ProcessInfo.processInfo.environment["SHOTS_DIR"] {
      try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
      try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }
  }

  private func job(_ state: String, line: String, done: Int? = nil, total: Int? = nil) -> JobFace {
    let started = now.addingTimeInterval(-252).timeIntervalSince1970
    return JobFace(
      attributes: AgentJobAttributes(sessionId: "s~c~", agentId: "s", agentName: "Scout", channelId: "c", look: WidgetLook(color: "#7f98a8")),
      state: AgentJobAttributes.ContentState(state: state, line: line, startedAt: started, endedAt: ["done", "failed", "stopped"].contains(state) ? started + 252 : nil, done: done, total: total))
  }

  private func home(_ data: WidgetData, _ look: Look) -> some View {
    VStack(spacing: 22) {
      HStack(spacing: 18) {
        framed(AgentWidgetView(data: data), Self.small, look)
        framed(CustomWidgetView(data: data), Self.small, look)
      }
      framed(NeedsYouWidgetView(data: data), Self.medium, look)
      framed(AgentsWidgetView(data: data), Self.large, look)
    }
    .padding(24)
    .background(look.mono ? Color(white: 0.2) : look.scheme == .dark ? Color(hex: "#2b323b") : Color(hex: "#d8dde6"))
  }

  func testDrawsTheBoard() throws {
    let s = try board()
    try save("widgets-home-dark", home(data(.current, s), Look()))
    try save("widgets-home-light", home(data(.current, s), Look(scheme: .light)))
    try save("widgets-home-onecolour", home(data(.current, s), Look(mono: true)))
    try save("widgets-home-large-text", home(data(.current, s), Look(size: .accessibility5)))
    try save("widgets-home-stale", home(data(.stale, s, stale: ["w1"]), Look()))
    try save("widgets-home-signed-out", home(data(.signedOut, nil), Look()))
    try save("widgets-home-no-data", home(data(.noData, nil), Look()))
    try save("widgets-home-empty", home(data(.current, WidgetSnapshot()), Look()))
    try save("widgets-home-sample", home(.sample, Look()))
  }

  func testDrawsEveryKindAnAgentCanMake() throws {
    let d = data(.current, try board())
    for scheme in [ColorScheme.dark, .light] {
      let look = Look(scheme: scheme)
      let tiles = ["w1", "w2", "w3", "w4", "w5", "w6", "w7"].map { id in self.framed(CustomWidgetView(data: d, widgetId: id), Self.small, look) }
      try save("widgets-made-\(scheme == .dark ? "dark" : "light")", VStack(spacing: 12) {
        HStack(spacing: 12) { tiles[0]; tiles[1]; tiles[2]; tiles[3] }
        HStack(spacing: 12) { tiles[4]; tiles[5]; tiles[6]; framed(CustomWidgetView(data: d, widgetId: "gone"), Self.small, look) }
      }.padding(16).background(Color.gray.opacity(0.4)))
    }
    try save("widgets-made-small-phone", HStack(spacing: 12) {
      ForEach(["w1", "w2", "w3", "w5"], id: \.self) { id in self.framed(CustomWidgetView(data: d, widgetId: id), CGSize(width: 141, height: 141), Look(size: .accessibility3), padding: 12, radius: 20) }
    }.padding(12).background(Color.gray.opacity(0.4)))
  }

  func testDrawsNeedsYouThatOpensTheApp() throws {
    var s = try board()
    s.needsYou = [WidgetNeed(id: "a1", kind: .approval, agentId: "a", text: "Pay the Green Gate invoice of $412.00 from the shop account before Friday so the next delivery isn't held.", choices: [WidgetChoice(id: "approve", label: "Approve", openInApp: true), WidgetChoice(id: "deny", label: "Deny", openInApp: false)], openInApp: true, channelId: "c", createdAt: iso(10))]
    s.counts.needsYou = 3
    var help = s
    help.needsYou = [WidgetNeed(id: "comp", kind: .help, agentId: "a", text: "Sign me in to the supplier's site.", choices: [], openInApp: true, channelId: "c", createdAt: iso(10))]
    try save("widgets-needs", VStack(spacing: 12) {
      framed(NeedsYouWidgetView(data: data(.current, s)), Self.medium, Look())
      framed(NeedsYouWidgetView(data: data(.current, help)), Self.medium, Look(scheme: .light))
      framed(AgentsWidgetView(data: data(.current, s), large: false), Self.medium, Look())
    }.padding(16).background(Color.gray.opacity(0.4)))
  }

  func testDrawsTheLockScreenAndTheLiveActivity() throws {
    let s = try board()
    let lock = { (d: WidgetData) in
      HStack(spacing: 16) {
        LockCircleView(data: d).frame(width: 64, height: 64).clipShape(Circle())
        LockRectangleView(data: d).frame(width: 168, height: 64).background(RoundedRectangle(cornerRadius: 16).fill(.white.opacity(0.14)))
      }
      .foregroundStyle(.white).environment(\.widgetMonoOverride, true).environment(\.colorScheme, .dark)
    }
    try save("widgets-lock", VStack(spacing: 14) {
      lock(data(.current, s)); lock(data(.stale, s)); lock(data(.signedOut, nil)); lock(data(.current, WidgetSnapshot()))
    }.padding(24).background(Color(hex: "#101418")))

    for scheme in [ColorScheme.dark, .light] {
      var stale = job("working", line: "Checking routes for Tuesday")
      stale.stale = true
      try save("widgets-activity-\(scheme == .dark ? "dark" : "light")", VStack(spacing: 12) {
        ForEach(Array([
          job("working", line: "Checking routes for Tuesday", done: 2, total: 3), job("working", line: "Sorting the year's receipts"),
          job("waiting", line: "Needs your OK"), job("done", line: "Done", done: 3, total: 3), job("failed", line: "Couldn't finish"), stale,
        ].enumerated()), id: \.offset) { _, face in
          JobCardView(face: face).frame(width: 342).background(RoundedRectangle(cornerRadius: 26).fill(WidgetColors.background))
        }
      }.padding(24).background(scheme == .dark ? Color(hex: "#101418") : Color(hex: "#d8dde6")).environment(\.colorScheme, scheme))
    }
  }

  // MARK: words

  func testHowLongAgo() {
    XCTAssertEqual(WidgetData.ago(now.addingTimeInterval(-20), now: now), "now")
    XCTAssertEqual(WidgetData.ago(now.addingTimeInterval(-245), now: now), "4 min")
    XCTAssertEqual(WidgetData.ago(now.addingTimeInterval(-7300), now: now), "2 hr")
    XCTAssertEqual(WidgetData.ago(now.addingTimeInterval(-3 * 86_400), now: now), "3 d")
    XCTAssertEqual(WidgetData.ago(now.addingTimeInterval(90), now: now), "now", "a hub clock ahead of the phone's")
    XCTAssertEqual(JobClock.clock(252), "4:12")
    XCTAssertEqual(JobClock.clock(3_725), "1:02:05")
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    let monday = Date(timeIntervalSince1970: 1_767_571_200)
    XCTAssertEqual(CustomWidgetView.days(monday.addingTimeInterval(86_400 * 3 + 100), from: monday, calendar: calendar), "3 days")
    XCTAssertEqual(CustomWidgetView.days(monday.addingTimeInterval(86_400), from: monday, calendar: calendar), "1 day")
  }

  func testLockScreenWords() throws {
    let s = try board()
    XCTAssertEqual(LockRectangleView(data: data(.current, s)).lines.0, "2 working")
    XCTAssertEqual(LockRectangleView(data: data(.current, s)).lines.1, "1 needs you")
    XCTAssertEqual(LockRectangleView(data: data(.stale, s)).lines.1, "May be out of date")
    XCTAssertEqual(LockRectangleView(data: data(.current, WidgetSnapshot())).lines.0, "All quiet")
    XCTAssertEqual(LockRectangleView(data: data(.current, WidgetSnapshot())).lines.1, "Nothing needs you")
    XCTAssertEqual(LockRectangleView(data: data(.signedOut, nil)).lines.1, "Open to sign in")
    XCTAssertEqual(WidgetData.needYou(3), "3 need you")
  }

  func testAChosenAgentOrWidgetThatIsGoneIsNotSwappedForAnother() throws {
    let d = data(.current, try board())
    XCTAssertEqual(d.chosenAgent(nil)?.name, "Scout")
    XCTAssertEqual(d.chosenAgent("f")?.name, "Fern")
    XCTAssertNil(d.chosenAgent("removed"))
    XCTAssertEqual(d.chosenWidget(nil)?.id, "w1")
    XCTAssertNil(d.chosenWidget("removed"))
  }

  func testTheJobSaysWhereItStands() {
    XCTAssertEqual(job("waiting", line: "Needs your OK").line, "Needs your OK")
    XCTAssertEqual(job("waiting", line: "Which day should it go?").line, "Needs you: Which day should it go?")
    XCTAssertEqual(job("working", line: "Checking routes").line, "Checking routes")
    XCTAssertTrue(job("done", line: "Done").ended)
    XCTAssertFalse(job("waiting", line: "x").ended)
    XCTAssertEqual(job("working", line: "x").link.absoluteString, "wisp://chat?c=c")
  }

  // MARK: the timeline

  private func store() -> WidgetStore { WidgetStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("tl-\(UUID().uuidString)")) }

  private final class Box: @unchecked Sendable { var credential: Data? }

  private func keychain(_ box: Box) -> WidgetKeychain {
    var k = WidgetKeychain()
    k.accessGroup = nil
    k.add = { q in box.credential = (q as NSDictionary)[kSecValueData as String] as? Data; return errSecSuccess }
    k.copy = { _, out in guard let c = box.credential else { return errSecItemNotFound }; out.pointee = c as AnyObject; return errSecSuccess }
    k.delete = { _ in box.credential = nil; return errSecSuccess }
    return k
  }

  private nonisolated func client(_ status: Int, _ body: Data = Data()) -> @Sendable (WidgetCredential) -> WidgetClient {
    { credential in
      var c = WidgetClient(credential: credential)
      c.send = { r in
        if status == 0 { throw URLError(.notConnectedToInternet) }
        return (body, HTTPURLResponse(url: r.url!, statusCode: status, httpVersion: nil, headerFields: ["ETag": "\"1\""])!)
      }
      return c
    }
  }

  func testTimelineFetchesAndPlans() async throws {
    let box = Box(), keys = keychain(box), cache = store()
    var plan = await WidgetTimelines.plan(store: cache, keychain: keys, now: now, client: client(200))
    XCTAssertEqual(plan.moments.map(\.state), [.signedOut], "no token, nothing asked")
    keys.save(WidgetCredential(hub: URL(string: "http://hub.test")!, token: "wr_widget_x", signIn: "1"))

    let body = try JSONEncoder().encode(try board())
    plan = await WidgetTimelines.plan(store: cache, keychain: keys, now: now, client: client(200, body))
    XCTAssertEqual(plan.moments.first?.state, .current)
    XCTAssertEqual(cache.load()?.snapshot?.agents.count, 3)

    plan = await WidgetTimelines.plan(store: cache, keychain: keys, now: now.addingTimeInterval(3600), client: client(0))
    XCTAssertEqual(plan.moments.first?.state, .stale, "unreachable: the old snapshot, said to be old")

    plan = await WidgetTimelines.plan(store: cache, keychain: keys, now: now, client: client(401))
    XCTAssertEqual(plan.moments.map(\.state), [.signedOut])
    XCTAssertNil(box.credential)
    XCTAssertNil(cache.load())
  }

  func testMinutesTickOnlyWhileSomethingIsGoingOn() throws {
    let cache = WidgetCache(etag: nil, fetchedAt: now, body: try JSONEncoder().encode(try board()))
    let plan = WidgetPlanner.plan(signedIn: true, cache: cache, now: now)
    XCTAssertEqual(WidgetTimelines.moments(plan, ticking: false, now: now), plan.moments)
    let ticking = WidgetTimelines.moments(plan, ticking: true, now: now)
    XCTAssertGreaterThan(ticking.count, plan.moments.count + 10)
    XCTAssertEqual(ticking, ticking.sorted { $0.date < $1.date })
    XCTAssertEqual(ticking.first { $0.date == now.addingTimeInterval(60) }?.state, .current)
    let out = WidgetPlanner.plan(signedIn: false, cache: nil, now: now)
    XCTAssertEqual(WidgetTimelines.moments(out, ticking: true, now: now), out.moments)
  }

  func testAPhotoLookIsDecodedSmall() throws {
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("photo-\(UUID().uuidString)")
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    try UIGraphicsImageRenderer(size: CGSize(width: 1200, height: 900), format: format).image { c in
      UIColor.systemTeal.setFill(); c.fill(CGRect(x: 0, y: 0, width: 1200, height: 900))
    }.jpegData(compressionQuality: 0.8)!.write(to: file)
    let thumb = try XCTUnwrap(StillBubble.thumbnail(file, pixels: 120))
    XCTAssertEqual(thumb.cgImage?.width, 120)
    XCTAssertNil(StillBubble.thumbnail(file.appendingPathExtension("missing"), pixels: 120))
  }
}

final class PersonWidgetsTests: XCTestCase {
  func testReadsTheHubsAnswer() throws {
    let json = #"{"widgets":[{"id":"w1","agentId":"a","key":"k","title":"Orders","kind":"progress","current":3,"total":8,"unit":"boxes","updatedAt":"2026-12-21T10:00:00Z"},{"id":"w2","agentId":"b","key":"k","title":"Today","kind":"list","items":[{"label":"One"}],"updatedAt":"2026-12-21T10:00:00Z"}],"off":["c","a"],"placed":["agents"]}"#
    let got = try JSONDecoder().decode(PersonWidgets.self, from: Data(json.utf8))
    XCTAssertEqual(got.widgets.map(PersonWidgets.summary), ["3 of 8 boxes", "1 item"])
    XCTAssertEqual(got.agentIds(), ["a", "b", "c"])
    XCTAssertFalse(got.showsMade)
  }
}
