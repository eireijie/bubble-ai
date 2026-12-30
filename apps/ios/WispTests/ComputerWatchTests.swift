import XCTest
@testable import Wisp

/** What a view of an agent's computer says and who has it (the web's state.test.ts), and what it asks the server. */
@MainActor
final class ComputerWatchTests: XCTestCase {
  private let now = Date(timeIntervalSince1970: 1_798_200_000)
  private func ago(_ s: Double) -> String { now.addingTimeInterval(-s).ISO8601Format() }
  private let scout = (id: "scout", name: "Scout")

  private func computer(_ id: String = "desk", _ more: [String: Any] = [:]) throws -> Computer {
    var o: [String: Any] = ["id": id, "name": "Desk", "kind": "vm", "status": "ready", "statusText": "", "online": true, "paused": false, "agents": ["scout"], "config": [String: Any]()]
    for (k, v) in more { o[k] = v }
    return try Wire.decoder.decode(Computer.self, from: JSONSerialization.data(withJSONObject: o))
  }

  func testWhetherTheScreenCanShowAndWhatWouldHelp() throws {
    func text(_ more: [String: Any]) throws -> String {
      switch try computer("desk", more).shown(agent: scout) {
      case .shows: "shows"
      case .off(let t, let waiting, let start): "\(t)|\(start?.rawValue ?? (waiting ? "waiting" : ""))"
      }
    }
    XCTAssertEqual(try text([:]), "shows")
    XCTAssertEqual(try text(["online": false]), "Desk is offline|")
    XCTAssertEqual(try text(["online": false, "arriving": true]), "Connecting…|waiting")
    XCTAssertEqual(try text(["paused": true]), "Desk is off for agents|")
    XCTAssertEqual(try text(["status": "stopped"]), "Desk is off|Turn it on")
    XCTAssertEqual(try text(["status": "starting"]), "Starting…|waiting")
    XCTAssertEqual(try text(["status": "starting", "statusText": "Getting its picture"]), "Getting its picture|waiting")
    XCTAssertEqual(try text(["status": "error", "statusText": "no space left on device"]), "Its device is out of disk space.|Try again")
    XCTAssertEqual(try text(["status": "error", "statusText": "getaddrinfo EAI_AGAIN"]), "Couldn't reach the internet while setting it up.|Try again")
    // on the shared computer, a screen that isn't up isn't started for a look
    XCTAssertEqual(try text(["screens": ["bex"]]), "Scout isn't using its screen now|")
    XCTAssertEqual(try text(["screens": ["scout"]]), "shows")
    // a person's own screen, whatever its device allows
    XCTAssertTrue(try text(["kind": "device", "name": "Mac"]).hasPrefix("Mac's own screen stays private"))
  }

  func testTheBarsWords() {
    func line(_ change: (inout ComputerWatch.Facts) -> Void) -> String {
      var f = ComputerWatch.Facts(whose: "Scout's computer", agent: "Scout")
      change(&f)
      let w = ComputerWatch.words(f)
      return "\(w.title) / \(w.sub)"
    }
    XCTAssertEqual(line { $0.doing = "Checking prices" }, "Checking prices / Scout's computer")
    XCTAssertEqual(line { _ in }, "Scout isn't using it now / Scout's computer")
    XCTAssertEqual(line { $0.mine = true }, "You have control / Scout's computer · Scout waits")
    XCTAssertEqual(line { $0.mine = true; $0.signing = true }, "You have control / Scout's computer")
    XCTAssertEqual(line { $0.mine = true; $0.ask = "Sign in to Greenway" }, "You have control / Scout needs you: Sign in to Greenway")
    XCTAssertEqual(line { $0.ask = "Sign in to Greenway" }, "Sign in to Greenway / Scout needs you · Scout's computer")
    XCTAssertEqual(line { $0.by = "Sam"; $0.doing = "Checking prices" }, "Sam has control / Scout's computer")
    XCTAssertEqual(line { $0.went = true; $0.doing = "Checking prices" }, "You no longer have control / Scout's computer")
    // never claims control works when nothing reaches the computer
    XCTAssertEqual(line { $0.mine = true; $0.cutOff = true }, "Not connected / Nothing you do reaches it now")
    XCTAssertEqual(line { $0.mine = true; $0.dropped = true }, "The picture stopped / You still have control")
    XCTAssertEqual(line { $0.mine = true; $0.screen = .off("Desk is offline") }, "Desk is offline / Scout's computer")
    // the agent went on somewhere else, but not over your own control of this one
    XCTAssertEqual(line { $0.moved = "Mini"; $0.doing = "Checking prices" }, "Scout moved to Mini / You still see Scout's computer")
    XCTAssertTrue(line { $0.moved = "Mini"; $0.mine = true }.hasPrefix("You have control"))
  }

  func testWhoseComputerItIs() throws {
    XCTAssertEqual(try computer().whose(agent: "Scout"), "Desk")
    XCTAssertEqual(try computer("desk", ["kind": "window"]).whose(agent: "Scout"), "Scout's window")
    XCTAssertEqual(try computer("desk", ["screens": [String]()]).whose(agent: "Scout"), "Scout's screen")
    XCTAssertEqual(try computer("desk", ["config": ["shared": true]]).whose(agent: nil), "Shared computer")
  }

  func testControlOfTheSharedComputerIsOfOneAgentsScreen() throws {
    let mine: [String: Any] = ["id": "u1", "since": "2026-12-28T10:00:00Z"]
    let plain = try computer("desk", ["controller": mine])
    XCTAssertTrue(plain.hasControl("u1", agentId: nil))
    XCTAssertFalse(plain.hasControl("u2", agentId: nil))
    XCTAssertNil(plain.screenOf("scout"))
    let shared = try computer("desk", ["screens": ["scout", "bex"], "controller": mine.merging(["screen": "scout"]) { $1 }])
    XCTAssertEqual(shared.screenOf("scout"), "scout")
    XCTAssertTrue(shared.hasControl("u1", agentId: "scout"))
    XCTAssertFalse(shared.hasControl("u1", agentId: "bex"))
    XCTAssertFalse(shared.hasControl("u1", agentId: nil))
    // the whole computer has every screen, unless that was only to sign an app in
    let whole = try computer("desk", ["screens": ["scout"], "controller": mine])
    XCTAssertTrue(whole.hasControl("u1", agentId: "scout"))
    let signing = try computer("desk", ["screens": ["scout"], "controller": mine.merging(["signin": true] as [String: Any]) { $1 }])
    XCTAssertTrue(signing.hasControl("u1", agentId: nil))
    XCTAssertFalse(signing.hasControl("u1", agentId: "scout"))
    func says(_ c: Computer, _ me: String) -> String { ComputerWatch.explains(c, me: me) { $0 == "scout" ? "Scout" : nil } }
    XCTAssertEqual(says(shared, "u1"), "You have control of Scout's screen: it waits until you hand it back, and the others go on.")
    XCTAssertEqual(says(shared, "u2"), "Someone has control of Scout's screen. The other agents go on.")
    XCTAssertTrue(says(whole, "u1").hasPrefix("You're in control"))
    XCTAssertTrue(says(signing, "u1").hasPrefix("You're signing an agent's app in"))
  }

  func testWhereItsAgentWent() throws {
    func working(_ s: Double, _ agent: String = "scout") -> [String: Any] { ["activity": ["agentId": agent, "text": "Opening a page", "at": ago(s)]] }
    let me = (id: "scout", computerId: Optional("desk"))
    let here = try computer("desk", working(5)), idle = try computer(), mini = try computer("mini")
    XCTAssertNil(ComputerWatch.movedTo(shown: here, agent: me, computers: [here, mini], now: now))
    XCTAssertNil(ComputerWatch.movedTo(shown: idle, agent: me, computers: [idle, mini], now: now))
    let busyMini = try computer("mini", working(1))
    XCTAssertNil(ComputerWatch.movedTo(shown: idle, agent: nil, computers: [idle, busyMini], now: now))
    XCTAssertEqual(ComputerWatch.movedTo(shown: here, agent: me, computers: [here, busyMini], now: now)?.id, "mini")
    // another agent working there isn't this one moving, nor is what it did an hour ago
    XCTAssertNil(ComputerWatch.movedTo(shown: idle, agent: me, computers: [idle, try computer("mini", working(1, "bex"))], now: now))
    XCTAssertNil(ComputerWatch.movedTo(shown: idle, agent: me, computers: [idle, try computer("mini", working(3600))], now: now))
    // set to another one: only once it does nothing here any more
    let set = (id: "scout", computerId: Optional("mini"))
    XCTAssertNil(ComputerWatch.movedTo(shown: here, agent: set, computers: [here, mini], now: now))
    XCTAssertEqual(ComputerWatch.movedTo(shown: idle, agent: set, computers: [idle, mini], now: now)?.id, "mini")
  }

  func testAFingerLandsOnTheSamePlaceHoweverThePictureIsZoomed() throws {
    let screen = CGSize(width: 1280, height: 800), view = CGSize(width: 390, height: 600)
    var z = ScreenZoom()
    XCTAssertEqual(z.box(screen, in: view).width, 390, accuracy: 0.01)
    let middle = try XCTUnwrap(z.point(CGPoint(x: 195, y: 300), screen: screen, in: view))
    XCTAssertEqual(middle.x, 640, accuracy: 0.01); XCTAssertEqual(middle.y, 400, accuracy: 0.01)
    // above the picture is nothing
    XCTAssertNil(z.point(CGPoint(x: 195, y: 20), screen: screen, in: view))
    // pinched open round a finger, what was under it stays under it
    let at = CGPoint(x: 100, y: 280), before = try XCTUnwrap(z.point(at, screen: screen, in: view))
    z = z.moved(scaled: 3, around: at, screen: screen, in: view)
    let after = try XCTUnwrap(z.point(at, screen: screen, in: view))
    XCTAssertEqual(before.x, after.x, accuracy: 0.5)
    // it never leaves an empty edge it could fill, nor shrinks below the whole screen, nor grows without end
    z = z.moved(by: CGSize(width: 9000, height: 0), around: at, screen: screen, in: view)
    XCTAssertEqual(z.box(screen, in: view).minX, 0, accuracy: 0.01)
    XCTAssertEqual(z.moved(scaled: 0.01, around: at, screen: screen, in: view), ScreenZoom())
    XCTAssertEqual(z.moved(scaled: 100, around: at, screen: screen, in: view).scale, ScreenZoom.most)
  }

  // MARK: what the server hears

  private func reply(_ json: String, status: Int = 200) { ManagementHTTPStub.responses.withLock { $0["POST /api/computers/desk/control"] = (status, Data(json.utf8)) } }
  private func sent() -> [[String: Any]] {
    ManagementHTTPStub.requests.withLock { $0 }.filter { $0.url?.path == "/api/computers/desk/control" }.compactMap { $0.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
  }
  private func store() throws -> Store {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false)
    store.api = API(base: URL(string: "https://management.test")!, token: "test", session: URLSession(configuration: config))
    store.me = User(id: "u1", email: "o@example.test", name: "You")
    store.computers = [try computer("desk", ["screens": ["scout"]])]
    return store
  }
  private let held = #"{"id":"desk","name":"Desk","kind":"vm","status":"ready","statusText":"","online":true,"agents":["scout"],"screens":["scout"],"controller":{"id":"u1","since":"2026-12-28T10:00:00Z","screen":"scout"}}"#
  private let free = #"{"id":"desk","name":"Desk","kind":"vm","status":"ready","statusText":"","online":true,"agents":["scout"],"screens":["scout"],"controller":null}"#

  func testTakingControlNamesTheAgentsScreenAndClosingGivesItBackWithoutSayingItsDone() async throws {
    let s = try store()
    let view = s.controls.join(ScreenId(computerId: "desk", agentId: "scout"))
    reply(held)
    try await view.take()
    XCTAssertEqual(sent()[0]["take"] as? Bool, true)
    XCTAssertEqual(sent()[0]["agent"] as? String, "scout")
    XCTAssertTrue(s.computers[0].hasControl("u1", agentId: "scout"))
    reply(free)
    view.leave()
    try await Task.sleep(for: .seconds(1.2))
    XCTAssertEqual(sent().count, 2)
    XCTAssertEqual(sent()[1]["take"] as? Bool, false)
    XCTAssertEqual(sent()[1]["note"] as? String, "The computer is yours again.")
    // open on another device too, it stays theirs there
    XCTAssertEqual(sent()[1]["left"] as? Bool, true)
    XCTAssertNil(s.computers[0].controller)
  }

  func testPressingHandBackLetsTheServerSayItsDone() async throws {
    let s = try store()
    let view = s.controls.join(ScreenId(computerId: "desk", agentId: "scout"))
    reply(held); try await view.take()
    reply(free); try await view.handBack()
    XCTAssertNil(sent()[1]["note"])
  }

  func testWhatTheServerRefusesIsSaidInItsWords() async throws {
    let s = try store()
    let view = s.controls.join(ScreenId(computerId: "desk", agentId: "scout"))
    reply(#"{"error":"Desk runs on Mini, which is Sam's."}"#, status: 403)
    do { try await view.take(); XCTFail("it was refused") } catch { XCTAssertEqual(error.localizedDescription, "Desk runs on Mini, which is Sam's.") }
    view.leave()
    try await Task.sleep(for: .seconds(1))
    XCTAssertEqual(sent().count, 1)
  }
}
