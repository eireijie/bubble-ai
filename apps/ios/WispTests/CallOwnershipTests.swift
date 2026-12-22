import XCTest
@testable import Wisp

/** The call lives on the Store, so it goes with the person around the app and ends with their sign-in. */
@MainActor
final class CallOwnershipTests: XCTestCase {
  private func store() throws -> (Store, Agent, Channel) {
    let store = Store(loadSession: false, persistToken: { _ in })
    let agent = try Wire.decoder.decode(Agent.self, from: Data(#"{"id":"a1","name":"Scout","handle":"scout","harness":"claude-code","status":"offline"}"#.utf8))
    let channel = try Wire.decoder.decode(Channel.self, from: Data(#"{"id":"c1","name":"scout","kind":"dm","topic":"","createdAt":"2026-12-21T10:00:00Z"}"#.utf8))
    store.agents = [agent]
    return (store, agent, channel)
  }

  func testOneCallAtATimeAndHangingUpEndsIt() throws {
    let (store, agent, channel) = try store()
    store.startCall(agent: agent, channel: channel)
    let first = try XCTUnwrap(store.call)
    XCTAssertTrue(first.expanded)
    store.startCall(agent: agent, channel: channel)
    XCTAssertTrue(store.call === first, "a second start doesn't replace the call")
    first.expanded = false
    XCTAssertTrue(store.call === first, "shrinking keeps it")
    first.hangUp(store: store)
    XCTAssertNil(store.call)
  }

  func testSigningOutHangsUp() throws {
    let (store, agent, channel) = try store()
    store.startCall(agent: agent, channel: channel)
    store.signOut()
    XCTAssertNil(store.call)
  }
}
