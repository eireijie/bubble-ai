import XCTest
@testable import Wisp

/**
 * Coming back to the app keeps a socket that still works (no reload of every list and the open
 * chat), and a new team chat shows once even when the hub's channels_changed got there first.
 */
@MainActor
final class ResumeTests: XCTestCase {
  // MARK: reconnect or keep

  func testNoSocketOrNotConnectedReconnectsRightAway() {
    XCTAssertEqual(Store.resumeStep(connected: false, socketRunning: false, ping: nil), .reconnect)
    XCTAssertEqual(Store.resumeStep(connected: false, socketRunning: true, ping: nil), .reconnect)
    // a socket that has stopped (cancelled or failed while away) is dead even if no failure arrived yet
    XCTAssertEqual(Store.resumeStep(connected: true, socketRunning: false, ping: nil), .reconnect)
  }

  func testALiveLookingSocketIsPingedFirst() {
    XCTAssertEqual(Store.resumeStep(connected: true, socketRunning: true, ping: nil), .ping)
  }

  func testAPongKeepsTheSocket() {
    XCTAssertEqual(Store.resumeStep(connected: true, socketRunning: true, ping: .pong), .keep)
  }

  func testAFailedOrSilentPingReconnects() {
    XCTAssertEqual(Store.resumeStep(connected: true, socketRunning: true, ping: .failed), .reconnect)
    XCTAssertEqual(Store.resumeStep(connected: true, socketRunning: true, ping: .timedOut), .reconnect)
  }

  func testAPongFromASocketThatDroppedMeanwhileStillReconnects() {
    // the receive loop failed while the ping was out
    XCTAssertEqual(Store.resumeStep(connected: false, socketRunning: true, ping: .pong), .reconnect)
    XCTAssertEqual(Store.resumeStep(connected: true, socketRunning: false, ping: .pong), .reconnect)
  }

  func testThePingGivesUpWithinAFewSeconds() {
    XCTAssertGreaterThan(Store.resumePingTimeout, .zero)
    XCTAssertLessThanOrEqual(Store.resumePingTimeout, .seconds(5))
  }

  func testResumeBeforeTheFirstLoadDoesNothing() {
    let store = Store(loadSession: false)
    store.resume()
    XCTAssertFalse(store.connected)
    XCTAssertEqual(store.phase, .signedOut)
  }

  // MARK: creating a channel

  private let channelJSON = #"{"id":"c9","name":"launch","kind":"channel","topic":"","createdAt":"2026-11-29T10:00:00.000Z"}"#

  func testCreatedChannelAlreadyAddedByTheSocketIsNotDuplicated() async throws {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false)
    store.api = API(base: URL(string: "https://management.test")!, token: "test", session: URLSession(configuration: config))
    // channels_changed already brought it in; the refresh after creating fails, so only the create's own update counts
    store.channels = [try Wire.decoder.decode(Channel.self, from: Data(channelJSON.utf8))]
    ManagementHTTPStub.responses.withLock {
      $0["POST /api/channels"] = (200, Data(channelJSON.utf8))
      $0["GET /api/channels"] = (500, Data(#"{"error":"down"}"#.utf8))
    }
    let created = try await store.createChannel(["name": AnyEncodable("launch")])
    XCTAssertEqual(created.id, "c9")
    XCTAssertEqual(store.channels.filter { $0.id == "c9" }.count, 1)
    XCTAssertEqual(store.channels.first?.joined, true)
  }

  func testCreatedChannelNotYetListedIsAdded() async throws {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false)
    store.api = API(base: URL(string: "https://management.test")!, token: "test", session: URLSession(configuration: config))
    ManagementHTTPStub.responses.withLock {
      $0["POST /api/channels"] = (200, Data(channelJSON.utf8))
      $0["GET /api/channels"] = (500, Data(#"{"error":"down"}"#.utf8))
    }
    _ = try await store.createChannel(["name": AnyEncodable("launch")])
    XCTAssertEqual(store.channels.map(\.id), ["c9"])
  }
}
