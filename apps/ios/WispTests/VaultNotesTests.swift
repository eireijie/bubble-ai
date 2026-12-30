import SwiftUI
import XCTest
@testable import Wisp

/** The Vault tab: who sees which part, where things sit on the map, and what an agent starts every chat with. */
@MainActor
final class VaultNotesTests: XCTestCase {
  func testTheTabIsCalledVault() {
    XCTAssertEqual(MainTab.memory.title, "Vault")
    XCTAssertNotNil(UIImage(systemName: MainTab.memory.symbol))
  }

  func testGuestsGetNoPasswords() {
    XCTAssertEqual(VaultSection.shown(guest: false).map(\.1), ["Notes", "Files", "Passwords"])
    XCTAssertEqual(VaultSection.shown(guest: true).map(\.1), ["Notes", "Files"])
  }

  // MARK: places

  func testPlaceOfANote() {
    XCTAssertEqual(VaultMapLayout.placeKey("shared/Recipes/Rye.md"), "shared")
    XCTAssertEqual(VaultMapLayout.placeKey("agents/a1/SOUL.md"), "agents/a1")
    XCTAssertEqual(VaultMapLayout.placeKey("teams/web/README.md"), "teams/web")
    XCTAssertEqual(VaultMapLayout.placeKey("Loose.md"), "")
    XCTAssertEqual(VaultMapLayout.place(of: "agents/old/A.md", agents: ["a1"]), VaultMapLayout.gone)
  }

  func testPlacesInOrderAndForAGuest() {
    let paths = ["shared/A.md", "people/me/B.md", "people/sam/C.md", "agents/old/D.md", "teams/web/E.md"]
    let all = VaultMapLayout.places(paths: paths, agents: [("a1", "Scout")], people: ["sam": "Sam"], me: "me", guest: false)
    XCTAssertEqual(all.map(\.name), ["Shared", "You", "Scout", "Removed agents", "Sam", "web"])
    let guest = VaultMapLayout.places(paths: ["shared/A.md"], agents: [("a1", "Scout")], people: [:], me: "me", guest: true)
    XCTAssertEqual(guest.map(\.name), ["Shared"])
  }

  func testFolderListHoldsFoldersThenNotesButNotAgentsMd() {
    let inside = VaultTree.inside(["shared/AGENTS.md", "shared/Recipes/Rye.md", "shared/Opening hours.md", "agents/old/A.md"], places: ["shared", VaultMapLayout.gone])
    XCTAssertEqual(inside["shared"]?.count, 3)
    XCTAssertEqual(inside["shared"]?.folders, ["shared/Recipes"])
    XCTAssertEqual(inside["shared"]?.notes, ["shared/Opening hours.md"])
    XCTAssertEqual(inside[VaultMapLayout.gone]?.folders, ["agents/old"])
  }

  // MARK: map layout

  private func made(_ count: Int) -> (notes: [VaultMapNote], edges: [GraphEdge], places: [VaultPlace]) {
    let agents = (1...8).map { (id: "a\($0)", name: "Agent \($0)") }
    let keys = ["shared", "people/me"] + agents.map { "agents/\($0.id)" }
    let notes = (0..<count).map { i -> VaultMapNote in
      let key = keys[i % keys.count]
      return VaultMapNote(id: "\(key)/Note \(i).md", path: "\(key)/Note \(i).md", title: "Note \(i)", place: key, links: i % 5)
    }
    let edges = (0..<count).map { GraphEdge(source: notes[$0].id, target: notes[($0 * 7 + 3) % count].id) }
    return (notes, edges, VaultMapLayout.places(paths: notes.map { $0.path! }, agents: agents, people: [:], me: "me", guest: false))
  }

  func testEveryDotStaysInItsPlaceAndPlacesDoNotTouch() {
    let (notes, edges, places) = made(200)
    let model = VaultMapLayout.build(notes: notes, edges: edges, places: places, aspect: 0.8)
    XCTAssertEqual(model.dots.count, 200)
    for d in model.dots { XCTAssertLessThanOrEqual(hypot(d.x, d.y), model.circle[d.place]!.r) }
    for (i, a) in model.circles.enumerated() {
      for b in model.circles.dropFirst(i + 1) { XCTAssertGreaterThan(hypot(a.x - b.x, a.y - b.y), a.r + b.r) }
    }
  }

  func testAThousandNotesLayOutQuicklyAndTheSameWayTwice() {
    let (notes, edges, places) = made(1000)
    var start = Date()
    let model = VaultMapLayout.build(notes: notes, edges: edges, places: places, aspect: 0.8)
    let first = Date().timeIntervalSince(start)
    let again = VaultMapLayout.build(notes: notes, edges: edges, places: places, aspect: 0.8)
    XCTAssertEqual(model.dots.map(\.x), again.dots.map(\.x))
    // names for one frame: this runs while the map is dragged
    start = Date()
    for _ in 0..<60 { _ = VaultMapLayout.names(model, at: { model.spot(model.dots[$0]) }, zoom: 1, only: nil, blocked: [], view: CGSize(width: 390, height: 700), wide: { _ in 60 }) }
    let frame = Date().timeIntervalSince(start) / 60
    print("VAULT 1000 notes: layout \(Int(first * 1000)) ms, names per frame \(String(format: "%.1f", frame * 1000)) ms")
    XCTAssertLessThan(first, 3)
    XCTAssertLessThan(frame, 0.016)
  }

  func testNotesStayWhereTheyWere() {
    let (notes, edges, places) = made(60)
    let model = VaultMapLayout.build(notes: notes, edges: edges, places: places, aspect: 0.8)
    let before = Dictionary(uniqueKeysWithValues: model.dots.map { ($0.id, CGPoint(x: $0.x, y: $0.y)) })
    let again = VaultMapLayout.build(notes: notes, edges: edges, places: places, aspect: 0.8, before: before)
    for (a, b) in zip(model.dots, again.dots) { XCTAssertEqual(a.x, b.x, accuracy: 0.001); XCTAssertEqual(a.y, b.y, accuracy: 0.001) }
  }

  func testTheCameraFitsABoxIntoWhatShows() {
    let cam = VaultMapLayout.camera(CGRect(x: -100, y: -100, width: 200, height: 200), into: CGRect(x: 0, y: 100, width: 400, height: 300), in: CGSize(width: 400, height: 800), most: 2, pad: 0)
    XCTAssertEqual(cam.k, 1.5)
    XCTAssertEqual(cam.y, 250 - 400)
  }

  func testTheSheetSitsAtTheNearestHeight() {
    let tops: [VaultDetent: CGFloat] = [.full: 66, .mid: 380, .rest: 540]
    XCTAssertEqual(VaultSheet<EmptyView, EmptyView>.nearest(to: 100, tops: tops), .full)
    XCTAssertEqual(VaultSheet<EmptyView, EmptyView>.nearest(to: 420, tops: tops), .mid)
    XCTAssertEqual(VaultSheet<EmptyView, EmptyView>.nearest(to: 900, tops: tops), .rest)
  }

  // MARK: what an agent starts with (the web's agentStarts)

  private func rule(_ id: String?, _ path: String, _ kind: String, agent: String? = nil, level: String = "read", startup: Bool = true, builtin: Bool = false) -> VaultRule {
    VaultRule(id: id, path: path, subject: MemorySubject(kind: kind, id: agent), level: level, startup: startup, builtin: builtin)
  }
  private var defaults: [VaultRule] {
    [rule(nil, "shared", "all_agents", level: "edit", startup: false, builtin: true), rule(nil, "agents/a1", "agent", agent: "a1", level: "edit", startup: false, builtin: true)]
  }
  private let paths = ["shared/AGENTS.md", "shared/Opening hours.md", "shared/Staff.md", "agents/a1/SOUL.md", "agents/a1/MEMORY.md", "agents/a1/skills/memory/SKILL.md", "agents/a2/SOUL.md"]

  func testStartsAgentsMdThenItsSoulThenTheRest() {
    let rules = defaults + [rule("r1", "shared/Opening hours.md", "agent", agent: "a1"), rule("r2", "shared/AGENTS.md", "all_agents")]
    let reads = VaultNoteAccess.reads(agent: "a1", rules: rules, paths: paths)
    XCTAssertEqual(reads.starts.map(\.path), ["shared/AGENTS.md", "agents/a1/SOUL.md", "shared/Opening hours.md"])
    XCTAssertNil(reads.starts[0].rule)
    XCTAssertEqual(reads.starts[2].rule?.id, "r1")
    // skills and another agent's notes aren't counted
    XCTAssertEqual(reads.later, ["agents/a1/MEMORY.md", "shared/Staff.md"])
  }

  func testAddingAndTakingBack() {
    guard case .put(_, let subject, let level, let startup) = VaultNoteAccess.startWith(agent: "a1", rules: defaults, path: "shared/Staff.md") else { return XCTFail() }
    XCTAssertEqual(subject.id, "a1"); XCTAssertEqual(level, "edit"); XCTAssertTrue(startup)
    let added = rule("r1", "shared/Staff.md", "agent", agent: "a1", level: "edit")
    guard case .remove(let id) = VaultNoteAccess.stopStarting(agent: "a1", rules: defaults + [added], rule: added) else { return XCTFail() }
    XCTAssertEqual(id, "r1")
    // when the rule is also what keeps it from changing the note, it stays, just not loaded
    let readOnly = rule("r2", "shared/Staff.md", "agent", agent: "a1", level: "read")
    guard case .put(_, _, let kept, let loads) = VaultNoteAccess.stopStarting(agent: "a1", rules: defaults + [readOnly], rule: readOnly) else { return XCTFail() }
    XCTAssertEqual(kept, "read"); XCTAssertFalse(loads)
  }

  func testWhoMayChangeWhatAgentsStartWith() {
    XCTAssertTrue(VaultNoteAccess.canManage(me: "u1", role: "owner", rules: [], path: "shared/AGENTS.md"))
    XCTAssertFalse(VaultNoteAccess.canManage(me: "u1", role: "member", rules: [], path: "shared/AGENTS.md"))
    XCTAssertTrue(VaultNoteAccess.canManage(me: "u1", role: "member", rules: [], path: "people/u1/A.md"))
    XCTAssertTrue(VaultNoteAccess.everyoneStarts([rule("r", "shared/agents.md", "all_agents")]))
    XCTAssertFalse(VaultNoteAccess.everyoneStarts([rule("r", "shared/AGENTS.md", "all_agents", startup: false)]))
  }

  func testTheServersDefaultRulesDecode() throws {
    let json = #"{"rules":[{"path":"shared","subject":{"kind":"all_agents"},"level":"edit","builtin":true}]}"#
    XCTAssertEqual(try JSONDecoder().decode(VaultAgentRules.self, from: Data(json.utf8)).rules.count, 1)
  }
}
