import XCTest
@testable import Wisp

/** The web's plusMenu.test.tsx, as far as a phone goes. */
final class PlusRowsTests: XCTestCase {
  private func context(camera: Bool = false, team: Bool = false, guest: Bool = false, agent: Bool = true, computer: String? = "vm") -> PlusRows.Context {
    .init(camera: camera, team: team, guest: guest, agent: agent, computer: computer)
  }
  private func why(_ c: PlusRows.Context) -> [PlusRows.ID: String] { Dictionary(uniqueKeysWithValues: PlusRows.rows(c).compactMap { r in r.why.map { (r.id, $0) } }) }

  func testAPhoneHasTheWebsRowsInItsOrderAndWords() {
    XCTAssertEqual(PlusRows.rows(context()).map(\.label), ["Photos", "Attach files", "Teach a task", "Open agent computer", "Connect a device"])
    XCTAssertEqual(PlusRows.rows(context(camera: true)).map(\.label).first, "Camera")
    XCTAssertEqual(why(context()), [:])
  }

  func testATeamsChatAlsoMentionsAnAgentAfterALine() {
    let rows = PlusRows.rows(context(team: true))
    XCTAssertEqual(rows.last?.label, "Mention an agent")
    XCTAssertEqual(rows.filter(\.lineBefore).map(\.id), [.mention])
    XCTAssertFalse(PlusRows.rows(context()).contains { $0.id == .mention })
    // anyone may, a guest too
    XCTAssertNil(PlusRows.rows(context(team: true, guest: true, agent: false)).last?.why)
  }

  func testWhatAnAgentDoesNeedsOneAgent() {
    XCTAssertEqual(why(context(agent: false, computer: nil)), [.teach: "One agent at a time", .computer: "One agent at a time"])
  }

  func testGuestsAttachButTheRestIsForMembers() {
    XCTAssertEqual(why(context(camera: true, guest: true)), [.teach: "Members only", .computer: "Members only", .device: "Members only"])
  }

  func testAnAgentWithoutAComputerSaysSoAndADevicesOwnScreenIsNotForTeaching() {
    XCTAssertEqual(why(context(computer: nil)), [.teach: "No computer yet", .computer: "No computer yet"])
    XCTAssertEqual(why(context(computer: "device")), [.teach: "No computer yet"])
  }

  func testEachRowThatLeavesTheChatSaysWhereItLeads() {
    XCTAssertEqual(PlusRows.destination(.computer, agentId: "a1", computerId: "c1"), .computer(computerId: "c1", agentId: "a1"))
    XCTAssertEqual(PlusRows.destination(.teach, agentId: "a1", computerId: "c1"), .teach(computerId: "c1", agentId: "a1"))
    XCTAssertEqual(PlusRows.destination(.device, agentId: nil, computerId: nil), .device)
    XCTAssertNil(PlusRows.destination(.computer, agentId: "a1", computerId: nil))
    XCTAssertNil(PlusRows.destination(.attach, agentId: "a1", computerId: "c1"))
  }

  func testTheRowsAreForYourChatsAgentATeamsLeadOrTheOnlyAgent() {
    XCTAssertEqual(PlusRows.chatAgent(given: "a", dm: false, dmAgent: nil, lead: "b", members: ["a", "b"]), "a")
    XCTAssertEqual(PlusRows.chatAgent(given: nil, dm: true, dmAgent: "b", lead: nil, members: nil), "b")
    XCTAssertEqual(PlusRows.chatAgent(given: nil, dm: false, dmAgent: nil, lead: "b", members: ["a", "b"]), "b")
    XCTAssertEqual(PlusRows.chatAgent(given: nil, dm: false, dmAgent: nil, lead: nil, members: ["a"]), "a")
    XCTAssertNil(PlusRows.chatAgent(given: nil, dm: false, dmAgent: nil, lead: nil, members: ["a", "b"]))
    XCTAssertNil(PlusRows.chatAgent(given: nil, dm: false, dmAgent: nil, lead: nil, members: nil))
  }
}
