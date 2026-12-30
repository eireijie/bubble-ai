import SwiftUI
import UIKit
import XCTest
@testable import Wisp

@MainActor
final class CommunityTests: XCTestCase {
  private let agentJSON = #"{"id":"a1","name":"Atlas","handle":"atlas","emoji":"","harness":"codex","persona":"","nodeId":null,"status":"online","starred":false}"#
  private let modJSON = #"{"package":{"format":"bubble-mod","apiVersion":1,"id":"maya.flour","name":"Flour calculator","publisher":"Maya","version":"1.0.0","description":"Bags for a week of bakes","capabilities":["memory.read"],"code":"() => ({})"},"hash":"abc","grants":[],"agentIds":[],"published":false,"installedAt":"2026-12-23T19:03:33.729Z"}"#

  private func makeStore(role: String = "owner") throws -> Store {
    ManagementHTTPStub.responses.withLock { $0 = [:] }
    ManagementHTTPStub.requests.withLock { $0 = [] }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ManagementHTTPStub.self]
    let store = Store(loadSession: false)
    store.api = API(base: URL(string: "https://management.test")!, token: "test", session: URLSession(configuration: config))
    store.role = role
    store.workspace = Workspace(id: "w1", name: "Bakery")
    store.agents = [try Wire.decoder.decode(Agent.self, from: Data(agentJSON.utf8))]
    return store
  }

  private func reply(_ method: String, _ path: String, _ json: String, status: Int = 200) {
    ManagementHTTPStub.responses.withLock { $0[method + " " + path] = (status, Data(json.utf8)) }
  }

  private func bodies(_ path: String) throws -> [[String: Any]] {
    try ManagementHTTPStub.requests.withLock { $0 }.filter { $0.url?.path == path && $0.httpMethod == "POST" }
      .map { try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap($0.httpBody)) as? [String: Any]) }
  }

  private func mod() throws -> InstalledMod { try Wire.decoder.decode(InstalledMod.self, from: Data(modJSON.utf8)) }

  private func package(_ change: (inout [String: Any]) -> Void = { _ in }) throws -> String {
    var o: [String: Any] = ["format": "bubble-mod", "apiVersion": 1, "id": "priya.timer", "name": "Bake timer", "publisher": "Priya", "version": "1.0.0", "description": "", "capabilities": [], "code": "() => ({})"]
    change(&o)
    return String(decoding: try JSONSerialization.data(withJSONObject: o), as: UTF8.self)
  }

  private func problem(_ text: String) -> String? {
    if case .failure(let p) = Community.readPackage(text) { return p.words }
    return nil
  }

  func testAPastedToolIsReadOrSaysWhatToDo() throws {
    let pkg = try Community.readPackage(package()).get()
    XCTAssertEqual(pkg.name, "Bake timer")
    XCTAssertEqual(problem(""), "Paste a tool here first.")
    XCTAssertTrue(problem(#"{"format":"#)!.contains("Copy all of it"))
    XCTAssertEqual(problem(#"{"name":"x"}"#), "That isn't a Bubble tool.")
    XCTAssertTrue(problem(try package { $0["version"] = "one" })!.contains("version"))
    // something extra in the file is refused, not dropped
    XCTAssertTrue(problem(try package { $0["postinstall"] = "x" })!.contains("postinstall"))
    XCTAssertTrue(problem(try package { $0["capabilities"] = ["files.read"] })!.contains("capabilities"))
    XCTAssertTrue(problem(try package { $0["apiVersion"] = true })!.contains("apiVersion"))
    XCTAssertTrue(problem(try package { $0["id"] = "../x" })!.contains("id"))
    XCTAssertTrue(problem(try package { $0["description"] = nil })!.contains("description"))
    XCTAssertTrue(problem(try package { $0["code"] = String(repeating: "x", count: 64_001) })!.contains("code"))
    XCTAssertEqual(try Community.readPackage(package { $0["capabilities"] = nil }).get().capabilities, [])
    XCTAssertEqual(try Community.readPackage(Community.json(pkg)).get(), pkg)
  }

  func testOnlyOurUnchangedExampleIsNotAStrangers() {
    XCTAssertEqual(Community.madeBy(Community.example).text, "An example from Bubble AI.")
    var changed = Community.example
    changed.code = "() => ({})"
    XCTAssertFalse(Community.madeBy(changed).checked)
    XCTAssertEqual(Community.madeBy(changed).text, "Made by Bubble AI. Nobody has checked it.")
    XCTAssertEqual(try? Community.readPackage(Community.json(Community.example)).get(), Community.example)
  }

  func testEachToolGetsAnIconThatExistsAndNoneRepeats() throws {
    let base = try Community.readPackage(package()).get()
    let tools = [("a", "Flour calculator", "Bags for a week of bakes"), ("b", "Bake timer", "Times each tray"), ("c", "Supplier notes", "Finds what you wrote"), ("d", "Zed", ""), ("e", "Egg timer", "")]
      .map { t in var p = base; p.id = t.0; p.name = t.1; p.description = t.2; return p }
    let icons = Community.icons(tools)
    XCTAssertEqual([icons["a"], icons["b"], icons["c"]], ["laurel.leading", "stopwatch", "square.and.pencil"])
    XCTAssertEqual(Set(icons.values).count, 5)
    for symbol in Community.symbols + ModCapability.allCases.map(\.symbol) { XCTAssertNotNil(UIImage(systemName: symbol), symbol) }
  }

  func testNothingIsOnUntilYouTurnItOnAndChangedCodeStartsOver() throws {
    var was = try mod()
    was.grants = [.read]; was.agentIds = ["a1"]
    XCTAssertEqual(CommunityLookPage.kept(was.package, nil).grants, [])
    XCTAssertEqual(CommunityLookPage.kept(was.package, nil).agentIds, [])
    XCTAssertEqual(CommunityLookPage.kept(was.package, was).grants, [.read])
    var next = was.package
    next.code = "() => ({ text: 'new' })"
    XCTAssertEqual(CommunityLookPage.kept(next, was).agentIds, [])
    next = was.package
    next.capabilities = [.read, .write]
    XCTAssertEqual(CommunityLookPage.kept(next, was).grants, [])
  }

  func testChangingOneKeepsItsId() throws {
    let was = try mod()
    guard case .failure(let p) = CommunityPastePage.checked(try package(), was: was) else { return XCTFail("another id must be refused") }
    XCTAssertTrue(p.words.contains("maya.flour"))
  }

  func testAFileTooBigIsNotRead() throws {
    let url = FileManager.default.temporaryDirectory.appending(path: "big.json")
    try Data(repeating: 32, count: Community.maxFile + 1).write(to: url)
    defer { try? FileManager.default.removeItem(at: url) }
    guard case .failure(let p) = Community.readFile(url) else { return XCTFail() }
    XCTAssertEqual(p.words, "That file is too big to be a tool.")
    try Data(package().utf8).write(to: url)
    XCTAssertNoThrow(try Community.readFile(url).get())
  }

  func testRunningSendsWhatWasTypedAndKeepsItWhenItFails() async throws {
    let store = try makeStore()
    let tool = CommunityTool(try mod(), shelf: CommunityShelf())
    reply("POST", "/api/mods/maya.flour/run", #"{"text":"","fields":[{"id":"days","label":"Days","value":"6"}],"actions":[{"id":"work","label":"Work it out"}],"requests":[]}"#)
    await tool.run("open", store)
    XCTAssertEqual(tool.values, ["days": "6"])
    XCTAssertEqual(tool.output?.besideButton, false)
    tool.values["days"] = "3"
    reply("POST", "/api/mods/maya.flour/run", #"{"error":"This mod couldn't complete. Check its code, time and memory limits."}"#, status: 400)
    await tool.run("work", store)
    XCTAssertEqual(tool.problem, "That didn't work. The tool may be broken.")
    XCTAssertEqual(tool.values["days"], "3")
    XCTAssertNotNil(tool.output)
    let sent = try bodies("/api/mods/maya.flour/run")
    XCTAssertEqual(sent.first?["fields"] as? [String: String], [:])
    XCTAssertEqual(sent.last?["fields"] as? [String: String], ["days": "3"])
    // the hub's word on permissions is shown as it says it
    reply("POST", "/api/mods/maya.flour/run", #"{"error":"Permission required: memory.read. Ask a workspace owner to review this mod."}"#, status: 400)
    await tool.run("work", store)
    XCTAssertEqual(tool.problem, "Permission required: memory.read. Ask a workspace owner to review this mod.")
  }

  func testSwitchesSaveInOrderAndGoBackWhenTheHubSaysNo() async throws {
    let store = try makeStore()
    let shelf = CommunityShelf()
    shelf.mods = [try mod()]
    let tool = CommunityTool(try mod(), shelf: shelf)
    reply("POST", "/api/mods", modJSON.replacingOccurrences(of: #""grants":[],"agentIds":[]"#, with: #""grants":["memory.read"],"agentIds":["a1"]"#))
    tool.allow(.read, true, store)
    tool.allow(agent: "a1", true, store)
    // never something it didn't ask for
    tool.allow(.write, true, store)
    await tool.settled()
    let sent = try bodies("/api/mods")
    XCTAssertEqual(sent.map { $0["grants"] as? [String] }, [["memory.read"], ["memory.read"]])
    XCTAssertEqual(sent.map { $0["agentIds"] as? [String] }, [[], ["a1"]])
    XCTAssertEqual(shelf.mods?.first?.agentIds, ["a1"])

    reply("POST", "/api/mods", #"{"error":"Choose agents from this workspace"}"#, status: 400)
    tool.allow(.read, false, store)
    XCTAssertEqual(tool.grants, [])
    await tool.settled()
    XCTAssertEqual(tool.grants, [.read])
    XCTAssertEqual(tool.saveProblem, "Choose agents from this workspace")
  }

  /** The pages a shared demo can't show (nothing added yet, a member's view) draw, dark and light; kept as attachments. */
  func testPagesRender() async throws {
    let added = try mod()
    let pages: [(String, String, String, AnyView)] = [
      ("empty", "owner", "[]", AnyView(CommunityView())),
      ("empty-member", "member", "[]", AnyView(CommunityView())),
      ("look", "owner", "[]", AnyView(CommunityLookPage(package: added.package, was: nil, cancel: {}, done: { _ in }))),
      ("member-tool", "member", "[\(modJSON)]", AnyView(CommunityToolPage(shelf: { let s = CommunityShelf(); s.mods = [added]; return s }(), id: added.id))),
    ]
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
    let previous = scene.windows.first { $0.isKeyWindow }
    defer { previous?.makeKey() }
    for (name, role, list, view) in pages {
      for style in [UIUserInterfaceStyle.dark, .light] {
        let store = try makeStore(role: role)
        reply("GET", "/api/mods", list)
        reply("POST", "/api/mods/maya.flour/run", #"{"text":"6 bags","fields":[{"id":"days","label":"Days","value":"6"}],"actions":[{"id":"work","label":"Work it out"}],"requests":[]}"#)
        let controller = UIHostingController(rootView: NavigationStack { view }.environment(store))
        let window = UIWindow(windowScene: scene)
        window.overrideUserInterfaceStyle = style
        window.rootViewController = controller
        window.makeKeyAndVisible()
        try await Task.sleep(for: .milliseconds(900))
        let image = UIGraphicsImageRenderer(size: window.bounds.size).image { _ in
          window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        window.isHidden = true
        window.rootViewController = nil
      }
    }
  }
}
