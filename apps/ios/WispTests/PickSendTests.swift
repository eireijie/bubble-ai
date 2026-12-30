import Synchronization
import XCTest
@testable import Wisp

/** Picks waiting in a box, and sending them: pictures up first, the message after, everything back when it doesn't go. */
@MainActor
final class PickSendTests: XCTestCase {
  private let messageJSON = #"{"id":"m1","channelId":"c1","author":{"kind":"user","id":"u1"},"body":"","parts":[],"createdAt":"2026-12-28T10:00:00.000Z"}"#

  private func makeStore(_ stub: AnyClass = ManagementHTTPStub.self) -> Store {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [stub]
    let store = Store(loadSession: false, persistToken: { _ in })
    store.api = API(base: URL(string: "https://management.test")!, token: "test", session: URLSession(configuration: config))
    store.me = User(id: "u1", email: "o@example.test", name: "You")
    return store
  }

  private func reply(_ method: String, _ path: String, _ json: String, status: Int = 200) {
    ManagementHTTPStub.responses.withLock { $0[method + " " + path] = (status, Data(json.utf8)) }
  }

  private func sent(_ method: String, _ path: String) -> [URLRequest] {
    ManagementHTTPStub.requests.withLock { $0 }.filter { $0.httpMethod == method && $0.url?.path == path }
  }

  private func body(_ method: String, _ path: String) throws -> [String: Any] {
    let data = try XCTUnwrap(sent(method, path).last?.httpBody)
    return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
  }

  private func until(_ condition: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
    for _ in 0..<500 where !condition() { try? await Task.sleep(for: .milliseconds(4)) }
    XCTAssertTrue(condition(), "it never happened", file: file, line: line)
  }

  private func pick(_ n: Int, _ name: String = "Export CSV", id: String? = nil, image: Bool = true, around: Bool = false) -> DraftPick {
    let one = ScreenRect(x: 0, y: 0, width: 1, height: 1)
    return DraftPick(pick: ScreenPick(id: id ?? "p\(n)", n: n, name: name, kind: .element, on: .init(kind: "computer", computerId: "cmp1", device: "Desk", agentId: "a1"), rect: one, part: one, at: "now"),
                     image: image ? Data("jpeg-\(n)".utf8) : nil, around: around ? Data("around-\(n)".utf8) : nil)
  }

  // MARK: once, wherever the chat is open

  func testABoxsMessageGoesOnceHoweverOftenItsChatIsOpen() {
    let picks = PickStore()
    XCTAssertTrue(picks.begin("c1"))
    XCTAssertFalse(picks.begin("c1"), "the same chat, opened again while it's on its way")
    XCTAssertTrue(picks.begin("c2"))
    picks.end("c1", words: "Compare 1")
    XCTAssertTrue(picks.begin("c1"))
    picks.failed("c1", "A picture didn't upload.")
    XCTAssertEqual(picks.problems["c1"], "A picture didn't upload.")
    XCTAssertTrue(picks.begin("c1"))
    XCTAssertNil(picks.problems["c1"])
  }

  func testTheWordsThatWentLeaveAnotherBoxOfThatChatAndWhatWasTypedSinceStays() {
    let picks = PickStore()
    _ = picks.begin("c1")
    picks.end("c1", words: "Compare 1")
    XCTAssertEqual(PickStore.rest("Compare 1", after: picks.went["c1"]!.words), "")
    XCTAssertEqual(PickStore.rest("Compare 1 and hurry", after: "Compare 1"), "and hurry")
    XCTAssertEqual(PickStore.rest("Something else", after: "Compare 1"), "Something else")
    // picks alone went: the words are nobody's
    XCTAssertEqual(PickStore.rest("Hello", after: ""), "Hello")
  }

  func testAPictureTakenBackLeavesThisPhoneToo() async throws {
    let store = makeStore()
    reply("POST", "/api/files", #"{"id":"back-f9","name":"Export CSV.jpg","size":6}"#)
    reply("POST", "/api/channels/c1/messages", #"{"error":"no"}"#, status: 500)
    do { try await store.send("Compare 1", in: "c1", picks: [pick(1)]); XCTFail("it was refused") } catch {}
    await until { self.sent("DELETE", "/api/files/back-f9").count == 1 }
    XCTAssertFalse(FileManager.default.fileExists(atPath: Store.keptAt("back-f9", name: "Export CSV.jpg").path()))
  }

  // MARK: sending

  func testPicturesGoUpFirstForThatChatThenTheMessageWithThePicks() async throws {
    let store = makeStore()
    reply("POST", "/api/files", #"{"id":"sent-f1","name":"Export CSV.jpg","size":6}"#)
    reply("POST", "/api/channels/c1/messages", messageJSON)
    try await store.send("Compare 1", in: "c1", picks: [pick(1, around: true)])
    let order = ManagementHTTPStub.requests.withLock { $0 }.compactMap(\.url?.path)
    XCTAssertEqual(order, ["/api/files", "/api/files", "/api/channels/c1/messages"])
    let uploads = sent("POST", "/api/files")
    XCTAssertEqual(uploads.map { $0.value(forHTTPHeaderField: "x-channel-id") }, ["c1", "c1"])
    XCTAssertEqual(uploads.map { $0.value(forHTTPHeaderField: "x-mime-type") }, ["image/jpeg", "image/jpeg"])
    XCTAssertEqual(Set(uploads.compactMap { $0.value(forHTTPHeaderField: "x-filename")?.removingPercentEncoding }), ["Export CSV.jpg", "Export CSV (around).jpg"])
    let body = try body("POST", "/api/channels/c1/messages")
    XCTAssertEqual(body["body"] as? String, "Compare 1")
    let picks = try XCTUnwrap(body["picks"] as? [[String: Any]])
    XCTAssertEqual(picks.count, 1)
    XCTAssertEqual(picks[0]["fileId"] as? String, "sent-f1")
    XCTAssertEqual(picks[0]["aroundFileId"] as? String, "sent-f1")
    XCTAssertEqual(picks[0]["n"] as? Int, 1)
    XCTAssertEqual((picks[0]["on"] as? [String: Any])?["agentId"] as? String, "a1")
    XCTAssertNil(picks[0]["image"])
  }

  func testAMessageMayBeOnlyPicksAndOneWithoutAPictureUploadsNothing() async throws {
    let store = makeStore()
    reply("POST", "/api/channels/c1/messages", messageJSON)
    try await store.send("", in: "c1", thread: "t1", picks: [pick(1, image: false)])
    XCTAssertEqual(sent("POST", "/api/files").count, 0)
    let body = try body("POST", "/api/channels/c1/messages")
    XCTAssertEqual(body["body"] as? String, "")
    XCTAssertEqual(body["threadId"] as? String, "t1")
    XCTAssertEqual((body["picks"] as? [Any])?.count, 1)
  }

  func testWithoutPicksAMessageGoesAsItDidBefore() async throws {
    let store = makeStore()
    reply("POST", "/api/channels/c1/messages", messageJSON)
    try await store.send("Hello", in: "c1", files: ["f9"])
    XCTAssertEqual(Set(try body("POST", "/api/channels/c1/messages").keys), ["body", "fileIds"])
  }

  func testAPictureSentIsKeptSoItIsntFetchedBack() async throws {
    let store = makeStore()
    reply("POST", "/api/files", #"{"id":"kept-f1","name":"Kept.jpg","size":6}"#)
    reply("POST", "/api/channels/c1/messages", messageJSON)
    try await store.send("", in: "c1", picks: [pick(1, "Kept")])
    let url = try await store.localFile("kept-f1", name: "Kept.jpg")
    XCTAssertEqual(try Data(contentsOf: url), Data("jpeg-1".utf8))
    XCTAssertEqual(sent("GET", "/api/files/kept-f1").count, 0)
    try? FileManager.default.removeItem(at: url)
  }

  func testAMessageThatDoesntGoTakesItsPicturesBack() async throws {
    let store = makeStore()
    reply("POST", "/api/files", #"{"id":"back-f1","name":"a.jpg","size":6}"#)
    reply("POST", "/api/channels/c1/messages", #"{"error":"That computer isn't there."}"#, status: 400)
    reply("DELETE", "/api/files/back-f1", #"{"ok":true}"#)
    do {
      try await store.send("Look", in: "c1", picks: [pick(1)])
      XCTFail("it went")
    } catch {
      XCTAssertEqual(error.localizedDescription, "That computer isn't there.")
    }
    await until { sent("DELETE", "/api/files/back-f1").count == 1 }
  }

  func testAPictureThatDoesntGoUpTakesTheOthersBackAndSendsNothing() async throws {
    let store = makeStore(OnePictureFails.self)
    do {
      try await store.send("Look", in: "c1", picks: [pick(1, "Fine"), pick(2, "Broken")])
      XCTFail("it went")
    } catch {
      XCTAssertEqual(error.localizedDescription, "A picture didn't upload.")
    }
    await until { sent("DELETE", "/api/files/up-Fine").count == 1 }
    XCTAssertEqual(sent("POST", "/api/channels/c1/messages").count, 0)
  }

  func testANewSessionCanBeOpenedByPicksAndTakesThemBackWhenItDoesntStart() async throws {
    let store = makeStore()
    reply("POST", "/api/files", #"{"id":"ses-f1","name":"a.jpg","size":6}"#)
    reply("POST", "/api/agents/a1/sessions", #"{"channelId":"c1","threadId":"m1","message":\#(messageJSON)}"#)
    let ref = try await store.startSession(with: "a1", text: "", fileIds: [], picks: [pick(1)], channelId: "c1")
    XCTAssertEqual(ref, ThreadRef(channelId: "c1", rootId: "m1"))
    XCTAssertEqual(sent("POST", "/api/files")[0].value(forHTTPHeaderField: "x-channel-id"), "c1")
    XCTAssertEqual((try body("POST", "/api/agents/a1/sessions")["picks"] as? [[String: Any]])?.first?["fileId"] as? String, "ses-f1")

    reply("POST", "/api/agents/a1/sessions", #"{"error":"It's paused."}"#, status: 409)
    reply("DELETE", "/api/files/ses-f1", #"{"ok":true}"#)
    do {
      _ = try await store.startSession(with: "a1", text: "Go", fileIds: [], picks: [pick(1)], channelId: "c1")
      XCTFail("it started")
    } catch {
      XCTAssertEqual(error.localizedDescription, "It's paused.")
    }
    await until { sent("DELETE", "/api/files/ses-f1").count == 1 }
  }

  // MARK: waiting in a box

  func testPicksWaitPerBoxAndNeverOnDisk() {
    let store = makeStore()
    let chat = PickStore.key(channel: "c1"), other = PickStore.key(channel: "c1", thread: "new-session")
    XCTAssertNotEqual(chat, other)
    store.picks.arrive([pick(1)], for: chat)
    XCTAssertEqual(store.picks.picks(for: chat).map(\.name), ["Export CSV"])
    XCTAssertEqual(store.picks.picks(for: other), [])
    XCTAssertNil(PickStore().boxes[chat])
  }

  func testTheTenthIsLeftOutAndTheBoxSaysSoUntilThereIsRoom() {
    let picks = PickStore()
    picks.arrive((1...9).map { pick($0) }, for: "k")
    XCTAssertFalse(picks.left.contains("k"))
    picks.arrive([pick(1, id: "tenth")], for: "k")
    XCTAssertEqual(picks.picks(for: "k").count, 9)
    XCTAssertTrue(picks.left.contains("k"))
    _ = picks.remove("p1", from: "k", text: "")
    XCTAssertFalse(picks.left.contains("k"))
  }

  func testWhenNumbersChangeTheNumbersInTheWordsChangeWithThem() {
    let picks = PickStore()
    picks.arrive([pick(1, "Invoice"), pick(2, "November"), pick(3, "Change")], for: "k")
    XCTAssertEqual(picks.move("p3", to: 0, in: "k", text: "1 and 3"), "2 and 1")
    XCTAssertEqual(picks.picks(for: "k").map(\.name), ["Change", "Invoice", "November"])
    XCTAssertEqual(picks.remove("p3", from: "k", text: "1 and 3"), "Change and 2")
    picks.rename("p2", in: "k", to: "  Late   November ")
    XCTAssertEqual(picks.picks(for: "k").map(\.name), ["Invoice", "Late November"])
  }

  func testOnlyWhatWentLeavesTheBox() {
    let picks = PickStore()
    picks.arrive([pick(1), pick(2)], for: "k")
    picks.arrive([pick(3, "Came meanwhile")], for: "k")
    XCTAssertEqual(picks.sent(["p1", "p2"], from: "k", text: "and 3 too"), "and 1 too")
    XCTAssertEqual(picks.picks(for: "k").map(\.n), [1])
    XCTAssertEqual(picks.picks(for: "k").map(\.name), ["Came meanwhile"])
    _ = picks.sent(["p3"], from: "k", text: "")
    XCTAssertNil(picks.boxes["k"])
  }

  func testAnotherOrganizationDropsWhatsWaiting() throws {
    let store = makeStore()
    store.picks.arrive([pick(1)], for: "k")
    try store.switchSession(token: "another")
    XCTAssertEqual(store.picks.picks(for: "k"), [])
  }
}

/** A server whose upload of the picture called "Broken" fails; every request is still noted. */
private final class OnePictureFails: URLProtocol, @unchecked Sendable {
  override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "management.test" }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    ManagementHTTPStub.requests.withLock { $0.append(request) }
    let name = (request.value(forHTTPHeaderField: "x-filename")?.removingPercentEncoding ?? "").replacingOccurrences(of: ".jpg", with: "")
    let broken = name == "Broken"
    let data = Data((broken ? #"{"error":"No room"}"# : #"{"id":"up-\#(name)","name":"\#(name).jpg","size":1}"#).utf8)
    let response = HTTPURLResponse(url: request.url!, statusCode: broken ? 500 : 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: data)
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}
