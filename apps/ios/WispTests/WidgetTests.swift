import Security
import Synchronization
import XCTest
@testable import Wisp

/**
 * The widget layer. The fixtures are JSON the hub really sent: apps/hub/test/widgets.test.ts writes
 * them and fails when they drift from what the hub sends now.
 */
final class WidgetTests: XCTestCase {
  private func fixture(_ name: String) throws -> Data {
    try Data(contentsOf: XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: "json")))
  }
  private func snapshot() throws -> WidgetSnapshot {
    try JSONDecoder().decode(WidgetSnapshot.self, from: fixture("widget-snapshot-fixture"))
  }
  private var temp: URL { FileManager.default.temporaryDirectory.appendingPathComponent("widgets-\(UUID().uuidString)") }
  private let t0 = Date(timeIntervalSince1970: 1_767_323_045)

  // MARK: what the hub sends

  func testDecodesTheHubSnapshot() throws {
    let s = try snapshot()
    XCTAssertEqual(s.agents.map(\.name), ["Atlas", "Sage", "Nova", "Echo"])
    XCTAssertEqual(s.agents.map(\.state), [.waiting, .waiting, .working, .idle])
    XCTAssertEqual(s.counts, WidgetCounts(working: 1, waiting: 2, idle: 1, needsYou: 2))
    XCTAssertEqual(s.agents[2].line, "Editing stock.csv")
    XCTAssertNotNil(s.agents[2].sinceDate)
    XCTAssertNil(s.agents[3].line)
    XCTAssertTrue(s.agents[0].look.color.hasPrefix("#"))
    XCTAssertEqual(s.needsYou.map(\.kind), [.question, .approval])
    XCTAssertEqual(s.needsYou[0].choices.map(\.label), ["Went well", "Not yet"])
    XCTAssertEqual(s.needsYou[1].choices.map(\.openInApp), [true, false])
    XCTAssertEqual(s.widgets.map(\.key), ["flour", "orders", "today", "note", "fair"])
    XCTAssertEqual(s.widgets[0].content, .number(value: "62%", caption: "Tuesday", progress: 0.62))
    XCTAssertEqual(s.widgets[1].content, .progress(current: 3, total: 8, unit: "boxes", caption: nil))
    XCTAssertEqual(s.widgets[2].content, .list([.init(label: "Proof dough", done: true), .init(label: "Call Sam", value: "3 pm")]))
    XCTAssertEqual(s.widgets[3].content, .note("Runs 10° hot"))
    XCTAssertNotNil(s.widgets[4].untilDate)
    XCTAssertNotNil(s.widgets[4].staleDate)
    XCTAssertEqual(try JSONDecoder().decode(WidgetSnapshot.self, from: JSONEncoder().encode(s)), s)
  }

  func testLeavesOutWhatItCannotDraw() throws {
    var object = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture("widget-snapshot-fixture")) as? [String: Any])
    var widgets = try XCTUnwrap(object["widgets"] as? [[String: Any]])
    widgets[0]["kind"] = "chart"
    var agents = try XCTUnwrap(object["agents"] as? [[String: Any]])
    agents[0]["state"] = "dreaming"
    agents[0]["mood"] = "new field"
    object["widgets"] = widgets
    object["agents"] = agents
    let s = try JSONDecoder().decode(WidgetSnapshot.self, from: JSONSerialization.data(withJSONObject: object))
    XCTAssertEqual(s.widgets.map(\.key), ["orders", "today", "note", "fair"])
    XCTAssertEqual(s.agents[0].state, .idle)
  }

  func testDecodesTheLiveActivityTheHubPushes() throws {
    let push = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture("widget-activity-fixture")) as? [String: Any])
    let aps = try XCTUnwrap(push["aps"] as? [String: Any])
    XCTAssertEqual(aps["attributes-type"] as? String, String(describing: AgentJobAttributes.self))
    // ActivityKit decodes with a plain decoder, so these do too
    let attributes = try JSONDecoder().decode(AgentJobAttributes.self, from: JSONSerialization.data(withJSONObject: XCTUnwrap(aps["attributes"])))
    let state = try JSONDecoder().decode(AgentJobAttributes.ContentState.self, from: JSONSerialization.data(withJSONObject: XCTUnwrap(aps["content-state"])))
    XCTAssertEqual(attributes.agentName, "Atlas")
    XCTAssertEqual(state.state, "working")
    XCTAssertEqual(state.line, "Sort the year's receipts")
    XCTAssertEqual(state.started, t0)
    XCTAssertNil(state.progress)
    XCTAssertEqual(AgentJobAttributes.ContentState(state: "working", line: "", startedAt: 0, done: 1, total: 4).progress, 0.25)
  }

  // MARK: the planner

  private func cache(_ fetched: Date) throws -> WidgetCache {
    WidgetCache(etag: "\"a\"", fetchedAt: fetched, body: try fixture("widget-snapshot-fixture"))
  }

  func testPlansSignedOutAndEmpty() {
    XCTAssertEqual(WidgetPlanner.plan(signedIn: false, cache: nil, now: t0), WidgetPlan(moments: [WidgetMoment(date: t0, state: .signedOut)], reloadAt: nil))
    XCTAssertEqual(WidgetPlanner.plan(signedIn: true, cache: nil, now: t0), WidgetPlan(moments: [WidgetMoment(date: t0, state: .noData)], reloadAt: t0 + 900))
    let broken = WidgetCache(etag: nil, fetchedAt: t0, body: Data("nope".utf8))
    XCTAssertEqual(WidgetPlanner.plan(signedIn: true, cache: broken, now: t0).moments.map(\.state), [.noData])
  }

  func testPlansWhenThingsGoStale() throws {
    var object = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture("widget-snapshot-fixture")) as? [String: Any])
    var widgets = try XCTUnwrap(object["widgets"] as? [[String: Any]])
    widgets[0]["staleAfter"] = (t0 + 600).ISO8601Format()
    widgets[4]["staleAfter"] = (t0 - 60).ISO8601Format()
    widgets[4]["until"] = (t0 + 7200).ISO8601Format()
    object["widgets"] = widgets
    let cache = WidgetCache(etag: nil, fetchedAt: t0, body: try JSONSerialization.data(withJSONObject: object))
    let plan = WidgetPlanner.plan(signedIn: true, cache: cache, now: t0)
    XCTAssertEqual(plan.moments.map { $0.date.timeIntervalSince(t0) }, [0, 600, 1800, 7200])
    XCTAssertEqual(plan.moments.map(\.state), [.current, .current, .stale, .stale])
    XCTAssertEqual(plan.moments.map(\.staleWidgets.count), [1, 2, 2, 2])
    XCTAssertEqual(plan.moments.map(\.finishedCountdowns.count), [0, 0, 0, 1])
    // something is waiting, so it asks again soon
    XCTAssertEqual(plan.reloadAt, t0 + 900)
    // long without an answer: stale from the first entry
    XCTAssertEqual(WidgetPlanner.plan(signedIn: true, cache: try self.cache(t0 - 7200), offline: true, now: t0).moments.first?.state, .stale)
  }

  func testAsksLessWhenNothingIsGoingOn() throws {
    let quiet = WidgetCache(etag: nil, fetchedAt: t0, body: try JSONEncoder().encode(WidgetSnapshot()))
    XCTAssertEqual(WidgetPlanner.plan(signedIn: true, cache: quiet, now: t0).reloadAt, t0 + 1800)
    XCTAssertEqual(WidgetPlanner.plan(signedIn: true, cache: quiet, offline: true, now: t0).reloadAt, t0 + 900)
  }

  // MARK: the cache and the requests

  func testCacheSavesLoadsAndClears() throws {
    let store = WidgetStore(directory: temp)
    XCTAssertNil(store.load())
    let cache = try cache(t0)
    try store.save(cache)
    XCTAssertEqual(store.load(), cache)
    XCTAssertEqual(store.load()?.snapshot, try snapshot())
    store.clear()
    XCTAssertNil(store.load())
  }

  private let credential = WidgetCredential(hub: URL(string: "http://widgets.test:4000")!, token: "wr_widget_t", signIn: "s")

  private func client(_ answer: @escaping @Sendable (URLRequest) -> (Int, Data, [String: String])) -> WidgetClient {
    WidgetClient(credential: credential, send: { request in
      let (status, data, headers) = answer(request)
      return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!)
    })
  }

  func testRefreshKeepsTheSnapshotAndItsTag() async throws {
    let store = WidgetStore(directory: temp)
    let body = try fixture("widget-snapshot-fixture")
    let fresh = client { r in
      XCTAssertEqual(r.url?.path, "/api/widgets/snapshot")
      XCTAssertEqual(r.value(forHTTPHeaderField: "Authorization"), "Bearer wr_widget_t")
      return (200, body, ["ETag": "\"v1\""])
    }
    let first = try await fresh.refresh(into: store, now: t0)
    XCTAssertTrue(first)
    XCTAssertEqual(store.load()?.etag, "\"v1\"")
    let same = client { r in
      XCTAssertEqual(r.value(forHTTPHeaderField: "If-None-Match"), "\"v1\"")
      return (304, Data(), [:])
    }
    let second = try await same.refresh(into: store, now: t0 + 100)
    XCTAssertFalse(second)
    XCTAssertEqual(store.load()?.fetchedAt, t0 + 100)
    XCTAssertEqual(store.load()?.body, body)
  }

  func testKeepsPhotoLooksForTheWidget() async throws {
    let store = WidgetStore(directory: temp)
    let photo = WidgetLook(color: "#111111", photo: "/api/files/file_abc-1")
    let body = try JSONEncoder().encode(WidgetSnapshot(agents: [WidgetAgent(id: "agt_1", name: "Atlas", look: photo, state: .idle)]))
    let c = client { r in
      r.url?.path == "/api/widgets/agents/agt_1/photo" ? (200, Data("png".utf8), [:]) : (200, body, [:])
    }
    _ = try await c.refresh(into: store)
    let file = try XCTUnwrap(store.photoFile("/api/files/file_abc-1"))
    XCTAssertEqual(try Data(contentsOf: file), Data("png".utf8))
    for odd in ["/api/files/..", "/api/files/a%2F..", ""] { XCTAssertNil(store.photoFile(odd), odd) }
    store.clear()
    XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
  }

  func testRefreshSaysWhyItFailed() async throws {
    let store = WidgetStore(directory: temp)
    try store.save(try cache(t0))
    for (status, expected) in [(401, WidgetClient.Failure.signedOut), (502, .offline), (403, .refused("Not yours."))] {
      do {
        _ = try await client { _ in (status, Data(#"{"error":"Not yours."}"#.utf8), [:]) }.refresh(into: store)
        XCTFail("\(status) should throw")
      } catch let e as WidgetClient.Failure { XCTAssertEqual(e, expected) }
    }
    let unreachable = WidgetClient(credential: credential, send: { _ in throw URLError(.notConnectedToInternet) })
    do { _ = try await unreachable.refresh(into: store); XCTFail("offline should throw") } catch let e as WidgetClient.Failure { XCTAssertEqual(e, .offline) }
    XCTAssertEqual(store.load()?.fetchedAt, t0, "a failed check isn't a fresh one")
  }

  func testAnswersOnlyWhatMayBeAnswered() throws {
    let s = try snapshot()
    let c = client { _ in (200, Data(), [:]) }
    let question = s.needsYou[0], card = s.needsYou[1]
    let reply = try c.answerRequest(question, choice: "1")
    XCTAssertEqual(reply.url?.path, "/api/channels/\(question.channelId)/messages")
    XCTAssertEqual(try JSONDecoder().decode([String: String].self, from: XCTUnwrap(reply.httpBody)), ["body": "Not yet", "replyToId": question.id])
    let deny = try c.answerRequest(card, choice: "deny")
    XCTAssertEqual(deny.url?.path, "/api/approvals/\(card.id)/decide")
    XCTAssertEqual(try JSONDecoder().decode([String: Bool].self, from: XCTUnwrap(deny.httpBody)), ["approve": false])
    for choice in ["approve", "nothing"] {
      XCTAssertThrowsError(try c.answerRequest(card, choice: choice)) { XCTAssertEqual($0 as? WidgetClient.Failure, .openInApp) }
    }
  }

  func testKeychainKeepsTheCredentialWithoutASharedGroup() {
    // a group this build isn't entitled to: it falls back to the app's own
    let fake = FakeKeychain()
    let keychain = fake.keychain(group: "XXXXXXXXXX.ai.bubbleai.nobody")
    XCTAssertNil(keychain.load())
    XCTAssertTrue(keychain.save(credential))
    XCTAssertEqual(keychain.load(), credential)
    XCTAssertEqual(fake.groups, [""], "kept in the app's own group")
    XCTAssertEqual(fake.accessibility, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
    keychain.clear()
    XCTAssertNil(keychain.load())
  }

  func testKeychainUsesTheSharedGroupWhenEntitled() {
    let fake = FakeKeychain(entitled: "TEAM.ai.bubbleai.shared")
    XCTAssertTrue(fake.keychain(group: "TEAM.ai.bubbleai.shared").save(credential))
    XCTAssertEqual(fake.groups, ["TEAM.ai.bubbleai.shared"])
  }

  // MARK: links, reloads

  func testLinksRoundTrip() throws {
    let links: [WidgetLink] = [.chat(channelId: "ch_1", threadId: nil), .chat(channelId: "ch_1", threadId: "msg 2&x"), .agent(id: "agt_1"), .approval(id: "apr_1"), .computer(id: "cmp_1"), .inbox]
    for link in links { XCTAssertEqual(WidgetLink(link.url), link) }
    XCTAssertEqual(WidgetLink.chat(channelId: "ch_1", threadId: nil).url.absoluteString, "wisp://chat?c=ch_1")
    for other in ["wisp://pair?id=1&s=2&u=http://h", "https://chat?c=1", "wisp://chat", "wisp://agent?id="] {
      XCTAssertNil(WidgetLink(try XCTUnwrap(URL(string: other))), other)
    }
    let s = try snapshot()
    XCTAssertEqual(WidgetLink.agent(s.agents[0]), .chat(channelId: s.agents[0].channelId!, threadId: nil))
    XCTAssertEqual(WidgetLink.agent(s.agents[3]), .agent(id: s.agents[3].id))
    XCTAssertEqual(WidgetLink.need(s.needsYou[1]), .approval(id: s.needsYou[1].id))
  }

  @MainActor
  func testATappedWidgetSetsTheRoute() {
    let store = Store(loadSession: false, persistToken: { _ in })
    store.open(.chat(channelId: "ch_1", threadId: nil))
    XCTAssertNil(store.route, "signed out: nowhere to go")
    store.phase = .ready
    store.open(.approval(id: "apr_1"))
    XCTAssertEqual(store.route, .approval(id: "apr_1"))
  }

  func testThrottleRunsAtOnceThenOnceMore() {
    var throttle = WidgetThrottle(every: 60)
    XCTAssertEqual(throttle.ask(now: t0), 0)
    XCTAssertEqual(throttle.ask(now: t0 + 10), 50)
    XCTAssertNil(throttle.ask(now: t0 + 20))
    XCTAssertEqual(throttle.ask(now: t0 + 61), 59)
    XCTAssertEqual(throttle.ask(now: t0 + 300), 0)
  }

  // MARK: the app's side

  @MainActor
  private func sync(enabled: Bool, reloads: Counter, _ answer: @escaping @Sendable (URLRequest) -> (Int, Data, [String: String])) -> WidgetSync {
    let keychain = FakeKeychain().keychain(group: nil)
    let sync = WidgetSync(enabled: enabled, store: WidgetStore(directory: temp), keychain: keychain, reload: { reloads.count += 1 }, placedKinds: { ["agents"] })
    let stubbed = client(answer)
    sync.client = { _ in stubbed }
    return sync
  }

  @MainActor private final class Counter { var count = 0 }

  @MainActor
  func testDoesNothingWithoutAWidgetExtension() async {
    XCTAssertTrue(WidgetSync.hasExtension, "this build carries one now")
    let reloads = Counter()
    let sync = sync(enabled: false, reloads: reloads) { _ in XCTFail("no requests"); return (500, Data(), [:]) }
    await sync.signedIn(api: API(base: URL(string: "http://widgets.test")!, token: "session"))
    let changed = await sync.refresh()
    sync.changed()
    sync.signedOut()
    XCTAssertFalse(changed)
    XCTAssertEqual(reloads.count, 0)
  }

  @MainActor
  func testReloadsOnlyWhenTheSnapshotChangesAndForgetsOnSignOut() async throws {
    let body = try fixture("widget-snapshot-fixture")
    let reloads = Counter()
    let sync = sync(enabled: true, reloads: reloads) { r in
      r.value(forHTTPHeaderField: "If-None-Match") == nil ? (200, body, ["ETag": "\"v1\""]) : (304, Data(), [:])
    }
    XCTAssertTrue(sync.keychain.save(credential))
    let first = await sync.refresh()
    let second = await sync.refresh()
    XCTAssertEqual([first, second], [true, false])
    XCTAssertEqual(reloads.count, 1)
    sync.signedOut()
    XCTAssertNil(sync.keychain.load())
    XCTAssertNil(sync.store.load())
    XCTAssertEqual(reloads.count, 2)
  }
}

/** A Keychain in memory that refuses access groups it isn't entitled to, as the real one does. */
private final class FakeKeychain: Sendable {
  private let items = Mutex<[String: [String: Data]]>([:])
  private let accessible = Mutex<String?>(nil)
  private let entitled: String?

  init(entitled: String? = nil) { self.entitled = entitled }

  var groups: [String] { items.withLock { $0.values.flatMap(\.keys) } }
  var accessibility: String? { accessible.withLock { $0 } }

  private func key(_ query: CFDictionary) -> (service: String, group: String?) {
    let q = query as NSDictionary
    return (q[kSecAttrService as String] as? String ?? "", q[kSecAttrAccessGroup as String] as? String)
  }
  private func refused(_ group: String?) -> Bool { group != nil && group != entitled }

  func keychain(group: String?) -> WidgetKeychain {
    var k = WidgetKeychain()
    k.accessGroup = group
    k.add = { [self] query in
      let (service, group) = key(query)
      if refused(group) { return errSecMissingEntitlement }
      let q = query as NSDictionary
      accessible.withLock { $0 = q[kSecAttrAccessible as String] as? String }
      let data = q[kSecValueData as String] as! Data
      items.withLock { $0[service, default: [:]][group ?? ""] = data }
      return errSecSuccess
    }
    k.copy = { [self] query, out in
      let (service, group) = key(query)
      if refused(group) { return errSecMissingEntitlement }
      guard let data = items.withLock({ $0[service]?[group ?? ""] }) else { return errSecItemNotFound }
      out.pointee = data as CFData
      return errSecSuccess
    }
    k.delete = { [self] query in
      let (service, group) = key(query)
      if refused(group) { return errSecMissingEntitlement }
      items.withLock { $0[service] = nil }
      return errSecSuccess
    }
    return k
  }
}
