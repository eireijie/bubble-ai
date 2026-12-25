import XCTest
@testable import Wisp

final class FullAccessTests: XCTestCase {
  func testACardForFullAccessSaysWhereAYesIsGiven() throws {
    let json = #"{"id":"apr_1","agentId":"a1","channelId":"c1","threadId":null,"summary":"Full access to MacBook Air","details":"To install a driver","status":"pending","decidedBy":null,"note":"","createdAt":"2026-12-24T12:00:00.000Z","decidedAt":null,"fullAccess":{"nodeId":"n1","deviceName":"MacBook Air","ownerId":"u1","platform":"darwin"}}"#
    let a = try Wire.decoder.decode(Approval.self, from: Data(json.utf8))
    XCTAssertEqual(a.fullAccess, .init(nodeId: "n1", deviceName: "MacBook Air", ownerId: "u1", anywhere: nil, until: nil))
    XCTAssertEqual(FullAccessContent.settled("approved", until: "job"), "Allowed for this job")
    XCTAssertEqual(FullAccessContent.settled("approved", until: "off"), "Allowed until it's turned off")
    XCTAssertEqual(FullAccessContent.settled("denied", until: nil), "Not now")
  }

  func testAnOlderHubsCardStillReads() throws {
    let json = #"{"id":"apr_2","agentId":"a1","channelId":"c1","threadId":null,"summary":"Send it?","details":"","status":"pending","decidedBy":null,"note":"","createdAt":"2026-12-24T12:00:00.000Z","decidedAt":null}"#
    XCTAssertNil(try Wire.decoder.decode(Approval.self, from: Data(json.utf8)).fullAccess)
  }
}
