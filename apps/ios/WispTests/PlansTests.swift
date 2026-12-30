import XCTest
@testable import Wisp

/** Usage's plan cards and Explore's Usage row: the words, the tightest window, the decoding, and an older hub. */
@MainActor
final class PlansTests: XCTestCase {
  private let json = #"""
  [{"id":"c1","kind":"plan","provider":"anthropic","harness":null,"name":"Claude","detail":"Max",
    "windows":[{"window":"5-hour","usedFraction":0.74,"resetsAt":"2026-12-26T01:40:00Z"},{"window":"weekly","usedFraction":0.38,"resetsAt":null}],
    "reports":true,"capturedAt":"2026-12-26T00:40:00Z","tokens":1616000,"agents":[{"agentId":"a1","tokens":1100000},{"agentId":"gone","tokens":5}]},
   {"id":"signin:n1:grok","kind":"plan","provider":null,"harness":"grok","name":"Grok","detail":"Signed in","windows":[],"reports":false,"capturedAt":null,"tokens":0,"agents":[]},
   {"id":"c3","kind":"local","provider":"other","harness":null,"name":"Ollama","detail":null,"windows":[],"reports":false,"capturedAt":null,"tokens":0,"agents":[]}]
  """#

  private func plans() throws -> [PlanUse] { try Wire.decoder.decode([PlanUse].self, from: Data(json.utf8)) }

  private func plan(_ kind: String, _ name: String, reports: Bool = true, used: [Double] = []) -> PlanUse {
    PlanUse(id: name, kind: kind, provider: nil, harness: nil, name: name, detail: nil,
            windows: used.map { .init(window: "5-hour", usedFraction: $0, resetsAt: nil) }, reports: reports, capturedAt: nil, tokens: 0, agents: [])
  }

  func testDecodesWhatTheHubSends() throws {
    let all = try plans()
    XCTAssertEqual(all.map(\.id), ["c1", "signin:n1:grok", "c3"])
    XCTAssertEqual(all[0].windows.map(\.window), ["5-hour", "weekly"])
    XCTAssertNil(all[0].windows[1].resetsAt)
    XCTAssertEqual(all[0].agents.first?.tokens, 1_100_000)
    XCTAssertNil(all[1].provider)
    XCTAssertEqual(all[1].harness, "grok")
    XCTAssertEqual(all[2].kind, "local")
  }

  func testWindowNames() {
    XCTAssertEqual(PlanWords.window("5-hour"), "5-hour window")
    XCTAssertEqual(PlanWords.window("weekly"), "This week")
    XCTAssertEqual(PlanWords.window("weekly Opus"), "This week, Opus")
    XCTAssertEqual(PlanWords.window("extra usage"), "Extra usage")
    XCTAssertEqual(PlanWords.window("monthly"), "This month")
    XCTAssertEqual(PlanWords.window("weekly Sonnet"), "This week, Sonnet")
    XCTAssertEqual(PlanWords.window("Weekly Sonnet"), "This week, Sonnet")
    XCTAssertEqual(PlanWords.window("Weekly"), "This week")
    XCTAssertEqual(PlanWords.window("Extra Usage"), "Extra usage")
    XCTAssertEqual(PlanWords.window("1-day"), "Today")
    XCTAssertEqual(PlanWords.window("daily"), "Today")
    XCTAssertEqual(PlanWords.window("7-day"), "7-day window")
    XCTAssertEqual(PlanWords.window("30-Day"), "30-Day window")
    XCTAssertEqual(PlanWords.window("rolling window"), "rolling window")
    XCTAssertEqual(PlanWords.window("spend"), "spend window")
  }

  func testLeftStaysBetweenNoneAndAll() {
    XCTAssertEqual(PlanWords.left(.init(window: "w", usedFraction: 0.74, resetsAt: nil)), 26)
    XCTAssertEqual(PlanWords.left(.init(window: "w", usedFraction: 1.4, resetsAt: nil)), 0)
    XCTAssertEqual(PlanWords.left(.init(window: "w", usedFraction: 0, resetsAt: nil)), 100)
  }

  func testResetLine() throws {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
    let us = Locale(identifier: "en_US")
    // a Saturday
    let now = try XCTUnwrap(Wire.date("2026-12-26T00:40:00Z"))
    func line(_ iso: String?) -> String? {
      // the system puts a narrow space before AM
      PlanWords.reset(iso, now: now, calendar: cal, locale: us)?.replacingOccurrences(of: "\u{202F}", with: " ")
    }
    XCTAssertEqual(line("2026-12-26T01:40:00Z"), "Resets at 1:40 AM")
    XCTAssertEqual(line("2026-12-28T09:00:00Z"), "Resets Mon 9:00 AM")
    XCTAssertEqual(line("2027-01-09T09:00:00Z"), "Resets Jan 9")
    XCTAssertNil(line(nil))
  }

  func testWhatACardWithNoWindowSays() {
    XCTAssertEqual(PlanWords.noWindows(plan("local", "Ollama")), "Free, no limit")
    XCTAssertEqual(PlanWords.noWindows(plan("key", "OpenRouter")), "Paid by use")
    XCTAssertEqual(PlanWords.noWindows(plan("plan", "Claude")), "Shows after its next message")
    XCTAssertEqual(PlanWords.noWindows(plan("plan", "Grok", reports: false)), "Grok doesn't say how much is left")
  }

  func testHintIsTheWindowClosestToRunningOut() throws {
    XCTAssertEqual(PlanWords.tightest(try plans()), "Claude 26% left")
    XCTAssertEqual(PlanWords.tightest([plan("plan", "A", used: [0.2, 0.5]), plan("plan", "B", used: [0.9])]), "B 10% left")
    XCTAssertNil(PlanWords.tightest([plan("plan", "Grok", reports: false), plan("key", "K", used: [0.99])]))
  }

  func testHintFallsBackToTodaysUse() {
    let limited = Allowance(dailyTokens: 1_000_000, todayTokens: 412_000, estimated: false, agents: [])
    let open = Allowance(dailyTokens: nil, todayTokens: 412_000, estimated: false, agents: [])
    XCTAssertEqual(ExploreSheet.usageHint([], today: limited), "41%")
    XCTAssertEqual(ExploreSheet.usageHint([], today: open), "412k")
    XCTAssertEqual(ExploreSheet.usageHint([], today: nil), "")
    XCTAssertEqual(ExploreSheet.usageHint([plan("plan", "Claude", used: [0.74])], today: limited), "Claude 26% left")
  }

  private func makeStore() throws -> Store {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false, persistToken: { _ in })
    store.api = API(base: try XCTUnwrap(URL(string: "http://management.test")), token: "t", session: URLSession(configuration: config))
    return store
  }

  func testAnOlderHubHasNoCardsAndNoError() async throws {
    let store = try makeStore()
    // the stub answers 404 to anything it wasn't told about
    let plans = try await store.fetchPlans(range: "7d")
    XCTAssertEqual(plans, [])
  }

  func testAsksForTheRangeAndReadsThePlans() async throws {
    let store = try makeStore()
    ManagementHTTPStub.responses.withLock { $0["GET /api/usage/plans"] = (200, Data("{\"plans\":\(json)}".utf8)) }
    let plans = try await store.fetchPlans(range: "30d")
    XCTAssertEqual(plans.count, 3)
    XCTAssertEqual(ManagementHTTPStub.requests.withLock { $0.last?.url?.query }, "range=30d")
  }

  func testAnyOtherFailureIsStillAnError() async throws {
    let store = try makeStore()
    ManagementHTTPStub.responses.withLock { $0["GET /api/usage/plans"] = (500, Data(#"{"error":"no"}"#.utf8)) }
    do {
      _ = try await store.fetchPlans(range: "7d")
      XCTFail("expected an error")
    } catch {}
  }

  func testPinsFitThreeAcross() {
    // a 375pt phone: 16pt each side and 10pt between columns
    let narrow: CGFloat = (375 - 32 - 20) / 3
    XCTAssertEqual(PinTile.size(column: narrow), 94)
    XCTAssertEqual(PinTile.size(column: 90), 82)
    XCTAssertEqual(PinTile.size(column: 0), 94)
  }
}
