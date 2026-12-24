import XCTest
@testable import Wisp

/** The model menu's rules: names, groups, words, search, and what picking one saves (made-up lists). */
final class AgentModelMenuTests: XCTestCase {
  private func model(_ id: String, _ label: String, _ description: String? = nil, efforts: [String]? = nil) -> ModelOption {
    ModelOption(id: id, label: label, description: description, efforts: efforts, defaultEffort: nil, fast: nil)
  }

  private var claude: [ModelOption] {
    [("claude-haiku-4-5-20251001", "Haiku 4.5"), ("claude-opus-4-8", "Opus 4.8"), ("claude-sonnet-5", "Sonnet 5"), ("claude-fable-5-1", "Fable 5.1"),
     ("claude-opus-5-6", "Opus 5.6"), ("claude-haiku-5-5", "Haiku 5.5"), ("claude-fable-5-2", "Fable 5.2"), ("claude-opus-5", "Opus 5"),
     ("claude-sonnet-5-6", "Sonnet 5.6")].map { model($0.0, $0.1) }
  }

  func testClaudeGroupsByLineNewestFirst() {
    let groups = AgentModelList.groups(claude)
    XCTAssertEqual(groups.map { $0.map(\.name) }, [["Fable 5.2", "Fable 5.1"], ["Opus 5.6", "Opus 5", "Opus 4.8"], ["Sonnet 5.6", "Sonnet 5"], ["Haiku 5.5", "Haiku 4.5"]])
    XCTAssertEqual(groups.map { $0[0].words }, ["Hardest work", "Deep reasoning", "Everyday", "Quick and cheap"])
    XCTAssertEqual(groups.flatMap { $0 }.filter(\.newest).map(\.name), ["Fable 5.2", "Opus 5.6", "Sonnet 5.6", "Haiku 5.5"])
  }

  func testShortIdsAreTheNewestOfTheirLine() {
    // what the hub sends: the newest keeps its short id and says its version in the label; older ones have full ids
    let list = [model("opus", "Opus 5.5", "Deep reasoning for complex tasks."), model("claude-opus-5", "Opus 5"), model("claude-opus-4-8", "Opus 4.8"),
                model("haiku", "Haiku 4.5", "Quickest.", efforts: [])]
    let groups = AgentModelList.groups(list)
    XCTAssertEqual(groups.map { $0.map(\.id) }, [["opus", "claude-opus-5", "claude-opus-4-8"], ["haiku"]])
    XCTAssertEqual(groups[0][0].name, "Opus 5.5")
    XCTAssertEqual(groups[0][0].words, "Deep reasoning")
  }

  func testTodaysFourWithoutVersionsStayFourGroups() {
    let groups = AgentModelList.groups(["fable", "opus", "sonnet", "haiku"].map { model($0, $0.capitalized) })
    XCTAssertEqual(groups.map { $0.map(\.name) }, [["Fable"], ["Opus"], ["Sonnet"], ["Haiku"]])
  }

  func testGptLines() {
    let list = [("gpt-6.1-terra", "GPT-6.1 Terra"), ("gpt-6-sol", "GPT-6-Sol"), ("gpt-6-astra", "GPT-6-Astra"), ("gpt-6.1-sol", "GPT-6.1-Sol"), ("gpt-6-luna", "GPT-6-Luna"), ("gpt-5.6-luna", "GPT-5.6-Luna")]
      .map { model($0.0, $0.1, "A very long description that would never fit in a menu row.") }
    let groups = AgentModelList.groups(list)
    XCTAssertEqual(groups.map { $0.map(\.name) }, [["GPT-6.1 Terra"], ["GPT-6.1 Sol", "GPT-6 Sol"], ["GPT-6 Astra"], ["GPT-6 Luna", "GPT-5.6 Luna"]])
    XCTAssertNil(groups[1][0].words, "a long description isn't a few words")
  }

  func testLoneModelsShareAGroup() {
    let groups = AgentModelList.groups([model("o3", "o3"), model("gemini-pro", "Gemini Pro", "Smart."), model("kimi-k2", "Kimi K2")])
    XCTAssertEqual(groups.count, 1)
    XCTAssertFalse(groups[0].contains(where: \.newest))
  }

  func testProvidersGroupAndAreNamed() {
    let groups = AgentModelList.groups([
      model("anthropic/claude-opus-4.5", "anthropic/claude-opus-4.5"), model("openai/gpt-6", "openai/gpt-6"),
      model("anthropic/claude-opus-5.6", "anthropic/claude-opus-5.6"), model("meta-llama/llama-3.3-70b-instruct", "meta-llama/llama-3.3-70b-instruct"),
    ])
    XCTAssertEqual(groups.map { $0.map(\.id) }, [["anthropic/claude-opus-5.6", "anthropic/claude-opus-4.5"], ["openai/gpt-6"], ["meta-llama/llama-3.3-70b-instruct"]])
    XCTAssertEqual(groups.map { $0[0].words }, ["anthropic", "openai", "meta-llama"])
    XCTAssertEqual(groups[0][0].name, "claude-opus-5.6")
  }

  func testHermesLabelsSayWhoseTheyAre() {
    let groups = AgentModelList.groups([model("openai-codex:gpt-6-luna", "OpenAI Codex · gpt-6-luna"), model("nous:hermes-4", "Nous · Hermes 4")])
    XCTAssertEqual(groups.map { $0[0].words }, ["OpenAI Codex", "Nous"])
    XCTAssertEqual(groups[0][0].name, "gpt-6-luna")
  }

  func testNamesShowVersions() {
    XCTAssertEqual(AgentModelList.name(of: model("claude-sonnet-4-5", "Sonnet")), "Sonnet 4.5")
    XCTAssertEqual(AgentModelList.friendly("claude-opus-5-5"), "Opus 5.5")
    XCTAssertEqual(AgentModelList.friendly("claude-haiku-4-5-20251001"), "Haiku 4.5")
    XCTAssertEqual(AgentModelList.parse("claude-3-5-sonnet-20241022").line, "sonnet")
    XCTAssertEqual(AgentModelList.parse("claude-3-5-sonnet-20241022").version, [3, 5])
    XCTAssertEqual(AgentModelList.parse("llama3.2").version, [3, 2])
  }

  func testDozensCanBeSearched() {
    let many = (1...60).map { model("vendor\($0 % 6)/model-\($0)", "vendor\($0 % 6)/model-\($0)") }
    XCTAssertGreaterThan(many.count, AgentModelList.searchAbove)
    XCTAssertEqual(AgentModelList.matching(many, "vendor1 model-7").map(\.id), ["vendor1/model-7"])
    XCTAssertEqual(AgentModelList.matching(many, "").count, 60)
    XCTAssertEqual(AgentModelList.groups(many).flatMap { $0 }.count, 60)
  }

  private func agent(_ model: String?, effort: String) throws -> Agent {
    let m = model.map { "\"\($0)\"" } ?? "null"
    return try Wire.decoder.decode(Agent.self, from: Data(##"{"id":"a","name":"A","handle":"a","harness":"claude-code","model":\##(m),"nodeId":"n","groups":[],"settings":{"effort":"\##(effort)"},"status":"online"}"##.utf8))
  }

  private var info: AgentModels {
    AgentModels(catalog: AgentModels.Catalog(models: [model("big", "Big 2", efforts: ["low", "high", "max"]), model("small", "Small 1", efforts: ["low"])],
                                             efforts: ["low", "high"], defaultModel: "big"))
  }

  private func json(_ fields: Fields) throws -> [String: Any] {
    try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(fields)) as? [String: Any])
  }

  func testAnEffortTheNewModelLacksGoesBack() throws {
    let out = try json(AgentModelList.change(try agent("big", effort: "max"), info, to: "small"))
    XCTAssertEqual(out["model"] as? String, "small")
    XCTAssertTrue((out["settings"] as? [String: Any])?["effort"] is NSNull)
  }

  func testAnEffortItHasStays() throws {
    XCTAssertNil(try json(AgentModelList.change(try agent("big", effort: "low"), info, to: "small"))["settings"])
    // Automatic is the app's default model
    let auto = try json(AgentModelList.change(try agent("small", effort: "max"), info, to: ""))
    XCTAssertTrue(auto["model"] is NSNull)
    XCTAssertNil(auto["settings"])
  }

  func testAModelWithNoEffortLevelsOffersNone() throws {
    var only = info
    only.catalog?.models = [model("haiku", "Haiku 4.5", efforts: [])]
    only.catalog?.defaultModel = "haiku"
    XCTAssertEqual(AgentModelList.offered(only, "haiku").efforts, [])
    XCTAssertEqual(AgentModelList.summary(try agent("haiku", effort: "high"), only), "Haiku 4.5")
  }

  func testAConnectionsListWins() {
    var connected = info
    connected.models = [ConnectionModel(id: "other", label: "Other 1", description: nil, efforts: nil, defaultEffort: nil, contextWindow: nil)]
    XCTAssertEqual(AgentModelList.options(connected).map(\.id), ["other"])
  }
}
