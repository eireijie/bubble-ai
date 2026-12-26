import XCTest
@testable import Wisp

/** The Marketplace's "N connected" header and its "Nothing connected yet" note read one number. */
final class MarketConnectedTests: XCTestCase {
  private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try Wire.decoder.decode(type, from: Data(json.utf8)) }

  func testOneSkillAndNoAppsCountsAsOneConnected() throws {
    let skill = try decode(HelperSkill.self, ##"{"id":"s1","name":"release-notes","source":"custom","agentIds":[]}"##)
    // the tester's hub: one custom skill, no apps. The header says "1 connected", so the note must not say "Nothing connected yet"
    XCTAssertEqual(MarketConnected.count(connectors: [], skills: [skill]), 1)
  }

  func testAppsAndSkillsBothCount() throws {
    let app = try decode(AppConnector.self, ##"{"id":"c1","name":"Linear","kind":"mcp-http","catalogId":"linear"}"##)
    let own = try decode(AppConnector.self, ##"{"id":"c2","name":"Mine","kind":"mcp-stdio","enabled":false}"##)
    let skill = try decode(HelperSkill.self, ##"{"id":"s1","name":"PDF","source":"catalog"}"##)
    XCTAssertEqual(MarketConnected.count(connectors: [app, own], skills: [skill]), 3)
    XCTAssertEqual(MarketConnected.count(connectors: [app], skills: []), 1)
  }

  func testNothingIsZero() {
    XCTAssertEqual(MarketConnected.count(connectors: [], skills: []), 0)
  }
}
