import XCTest
@testable import Wisp

/** What the Vault's Files and Passwords work out. */
final class VaultTests: XCTestCase {
  private func entry(_ path: String, kind: String = "file", id: String? = nil, size: Int? = 10, updated: String? = nil, items: Int? = nil) -> DriveEntry {
    DriveEntry(itemId: id, path: path, name: (path as NSString).lastPathComponent, kind: kind, size: size, updatedAt: updated, access: "edit", items: items)
  }

  private func item(type: String = "login", grants: [VaultGrant] = [], blocked: [String] = []) -> VaultEntry {
    VaultEntry(ref: "vault:vlt_1", itemId: "vlt_1", type: type, name: "Green Gate Dairy", site: "greengate.example", username: "maya", grants: grants, blocked: blocked)
  }

  func testQueryKeepsPlusAndAmpersandInNames() {
    XCTAssertEqual(DriveLogic.query([("path", "shared/a+b & c.md")]), "path=shared/a%2Bb%20%26%20c.md")
  }

  func testRootsAndParents() {
    XCTAssertEqual(DriveLogic.root(of: "agents/agt_1/notes/a.md"), "agents/agt_1")
    XCTAssertEqual(DriveLogic.root(of: "shared/a"), "shared")
    XCTAssertTrue(DriveLogic.isRoot("shared"))
    XCTAssertEqual(DriveLogic.parent(of: "shared/a/b"), "shared/a")
    XCTAssertEqual(DriveLogic.parent(of: "people/usr_1"), "")
    let who = DriveWho(meId: "usr_1", agents: ["agt_1": "Atlas"])
    XCTAssertEqual(DriveLogic.place("people/usr_1/Forms", who), "Only you / Forms")
    XCTAssertEqual(DriveLogic.rootName("agents/agt_1", who), "Atlas")
  }

  func testAnotherPersonsEmptyFolderIsNotListed() {
    let roots = [entry("people/usr_2", kind: "folder", items: 0), entry("teams/t", kind: "folder"), entry("people/usr_1", kind: "folder", items: 0), entry("shared", kind: "folder")]
    XCTAssertEqual(DriveLogic.shownRoots(roots, DriveWho(meId: "usr_1"), at: "shared").map(\.path), ["shared", "people/usr_1", "teams/t"])
  }

  func testSortingKeepsFoldersFirst() {
    let list = [entry("shared/b.md", updated: "2026-01-02"), entry("shared/Zed", kind: "folder"), entry("shared/a.md", updated: "2026-01-01")]
    XCTAssertEqual(DriveLogic.sorted(list, by: .changed).map(\.name), ["Zed", "b.md", "a.md"])
    XCTAssertEqual(DriveLogic.sorted(list, by: .name).map(\.name), ["Zed", "a.md", "b.md"])
  }

  func testNames() {
    XCTAssertEqual(DriveLogic.freeName("Menu.md", ["menu.md", "Menu (2).md"]), "Menu (3).md")
    XCTAssertEqual(DriveLogic.cleanName(" a/b. "), "a-b")
    XCTAssertEqual(DriveLogic.renamed("Plan.md", to: "New plan", folder: false), "New plan.md")
    XCTAssertEqual(DriveLogic.renamed("Plan.pdf", to: "New", folder: false), "New")
  }

  func testSizesAndWhen() {
    XCTAssertEqual(DriveLogic.size(1_500_000), "1.5 MB")
    XCTAssertEqual(DriveLogic.folderSize(entry("shared/a", kind: "folder", items: 1)), "1 file")
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "UTC")!
    let now = Wire.date("2026-12-23T12:00:00Z")!
    XCTAssertEqual(DriveLogic.when(Wire.date("2026-12-22T01:00:00Z"), now: now, calendar: calendar), "yesterday")
    XCTAssertEqual(DriveLogic.when(Wire.date("2026-12-19T01:00:00Z"), now: now, calendar: calendar), "Saturday")
    XCTAssertEqual(DriveLogic.when(Wire.date("2026-12-01T01:00:00Z"), now: now, calendar: calendar), "Dec 1")
  }

  func testAccessAndItsRequests() {
    let once = VaultGrant(agentId: "a", until: "2027-01-01")
    XCTAssertEqual(VaultLogic.access(item(grants: [once]), "a"), .ask)
    XCTAssertEqual(VaultLogic.access(item(grants: [VaultGrant(agentId: "a")]), "a"), .always)
    XCTAssertEqual(VaultLogic.access(item(blocked: ["a"]), "a"), .no)
    XCTAssertNil(VaultLogic.request(item(), "a", .ask))
    XCTAssertEqual(VaultLogic.request(item(), "a", .always), .init(method: "PUT", path: "/api/vault/grants/vault:vlt_1/a"))
    XCTAssertEqual(VaultLogic.request(item(blocked: ["a"]), "a", .ask), .init(method: "DELETE", path: "/api/vault/blocks/vault:vlt_1/a"))
    XCTAssertEqual(VaultLogic.request(item(grants: [once]), "a", .ask), .init(method: "DELETE", path: "/api/vault/grants/vault:vlt_1/a"))
  }

  func testListLines() {
    let agents = [(id: "a", name: "Atlas")]
    XCTAssertEqual(VaultLogic.sub(item(), agents, owner: true), "greengate.example")
    XCTAssertEqual(VaultLogic.sub(item(type: "note"), agents, owner: true), "Only you")
    XCTAssertEqual(VaultLogic.sub(item(type: "note", grants: [VaultGrant(agentId: "a")]), agents, owner: true), "Atlas")
    XCTAssertEqual(VaultLogic.deleteWarning(item(), agents), "No agent has it. This can't be undone.")
    XCTAssertTrue(VaultLogic.matches(item(), "GATE"))
    XCTAssertFalse(VaultLogic.matches(item(), "mill"))
  }

  func testSitesAndSetupKeys() {
    XCTAssertEqual(VaultLogic.site("https://www.Zendesk.com/login"), "zendesk.com")
    XCTAssertNil(VaultLogic.site("not a site"))
    XCTAssertTrue(VaultLogic.validHost("*.example.com"))
    XCTAssertTrue(VaultLogic.validCode("JBSW Y3DP EHPK 3PXP"))
    XCTAssertTrue(VaultLogic.validCode("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP"))
    XCTAssertFalse(VaultLogic.validCode("123456"))
  }

  private func json(_ body: Fields?) throws -> [String: Any] {
    try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(XCTUnwrap(body))) as? [String: Any])
  }

  func testAddingASignInNeedsASiteAndPassword() throws {
    XCTAssertNil(VaultLogic.check(.login, ["site": "nope"]).body)
    let body = try json(VaultLogic.check(.login, ["site": "greengate.example", "password": "x"]).body)
    XCTAssertEqual(body["name"] as? String, "greengate.example")
    XCTAssertNil(body["username"])
  }

  /** an empty secret field in Edit keeps what's saved: it isn't sent at all */
  func testEditSendsOnlyWhatChanged() throws {
    let e = item()
    let values = ["name": e.name, "site": "greengate.example", "username": "maya", "password": ""]
    XCTAssertEqual(VaultLogic.check(.edit(e), values).body?.isEmpty, true)
    let cleared = try json(VaultLogic.check(.edit(e), values.merging(["username": ""]) { $1 }).body)
    XCTAssertTrue(cleared["username"] is NSNull)
    XCTAssertEqual(cleared.count, 1)
  }

  func testUsesReadAsSentences() {
    func line(_ detail: String) -> VaultAuditLine { VaultAuditLine(id: "1", action: "use", detail: detail, at: "") }
    XCTAssertEqual(VaultLogic.use(line("filled on greengate.example"), item(), agent: "Atlas"), "Atlas signed in to greengate.example")
    XCTAssertEqual(VaultLogic.use(line("GET api.stripe.com/v1 → 200"), item(), agent: "Atlas"), "Atlas used it with api.stripe.com")
  }

  /** what the hub lists never carries a secret, and there's nowhere here to keep one */
  func testListDecodesWithoutSecrets() throws {
    let data = Data(#"{"items":[{"id":"vlt_1","type":"login","name":"Mill","site":"mill.example","username":null,"hasTotp":false,"keys":[],"hosts":[],"grants":[],"blocked":[]}],"logins":[{"ref":"op:x","name":"Bank","site":"bank.example","username":"","grants":[],"blocked":[]}]}"#.utf8)
    let entries = VaultLogic.entries(try Wire.decoder.decode(VaultData.self, from: data))
    XCTAssertEqual(entries.map(\.name), ["Bank", "Mill"])
    XCTAssertTrue(entries[0].managed)
    XCTAssertNil(entries[0].username)
  }
}
