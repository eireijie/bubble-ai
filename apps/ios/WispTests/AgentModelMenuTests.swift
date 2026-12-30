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

  private func names(_ models: [ModelOption]) -> [String] { AgentModelList.sorted(models).map(\.name) }

  func testALineAtATimeNewestFirst() {
    XCTAssertEqual(names(claude), ["Fable 5.2", "Fable 5.1", "Opus 5.6", "Opus 5", "Opus 4.8", "Sonnet 5.6", "Sonnet 5", "Haiku 5.5", "Haiku 4.5"])
    let gpt = [("gpt-6.1-terra", "GPT-6.1 Terra"), ("gpt-6-sol", "GPT-6-Sol"), ("gpt-6-astra", "GPT-6-Astra"), ("gpt-6.1-sol", "GPT-6.1-Sol"), ("gpt-6-luna", "GPT-6-Luna"), ("gpt-5.6-luna", "GPT-5.6-Luna")].map { model($0.0, $0.1) }
    XCTAssertEqual(names(gpt), ["GPT-6.1 Terra", "GPT-6.1 Sol", "GPT-6 Sol", "GPT-6 Astra", "GPT-6 Luna", "GPT-5.6 Luna"])
    XCTAssertEqual(names(["fable", "opus", "sonnet", "haiku"].map { model($0, $0.capitalized) }), ["Fable", "Opus", "Sonnet", "Haiku"])
  }

  func testShortIdsAreTheNewestOfTheirLine() {
    // what the hub sends: the newest keeps its short id and says its version in the label; older ones have full ids
    let list = [model("claude-opus-5", "Opus 5"), model("opus", "Opus 5.5"), model("claude-opus-4-8", "Opus 4.8"), model("haiku", "Haiku 4.5", efforts: [])]
    XCTAssertEqual(AgentModelList.sorted(list).map(\.id), ["opus", "claude-opus-5", "claude-opus-4-8", "haiku"])
    XCTAssertEqual(names(list)[0], "Opus 5.5")
  }

  /** The same list and the same answer as the desktop's test (CreateAgent.test.ts). */
  func testHermessListIsShortAndSaysWhoseTheyAre() {
    let list = [model("moa:default", "Mixture of Agents · default")]
      + ["opus-5-6", "opus-5-5", "sonnet-5-6", "haiku-5-5", "opus-4-5-20251101"].map { model("anthropic:claude-\($0)", "Anthropic · claude-\($0)") }
      + ["6.3-astra", "6.3-astra-900k", "6-sol", "6-luna", "5.6-luna"].map { model("openai-codex:gpt-\($0)", "ChatGPT or Codex Subscription · gpt-\($0)") }
    let sections = AgentModelList.sections(list)
    XCTAssertEqual(sections.map(\.name), ["Claude", "ChatGPT", "Other"])
    XCTAssertEqual(sections.map { $0.newest.map(\.name) }, [["Opus 5.6", "Sonnet 5.6", "Haiku 5.5"], ["GPT-6.3 Astra", "GPT-6 Sol", "GPT-6 Luna"], []])
    XCTAssertEqual(sections.map { $0.models.map(\.name) }, [["Opus 5.6", "Opus 5.5", "Opus 4.5", "Sonnet 5.6", "Haiku 5.5"],
                                                            ["GPT-6.3 Astra", "GPT-6.3 Astra 900K", "GPT-6 Sol", "GPT-6 Luna", "GPT-5.6 Luna"], ["Mixture of Agents"]])
  }

  func testOneMakersListHasNoName() {
    let sections = AgentModelList.sections(claude)
    XCTAssertEqual(sections.map(\.name), [nil])
    XCTAssertEqual(sections[0].newest.map(\.name), ["Fable 5.2", "Opus 5.6", "Sonnet 5.6", "Haiku 5.5"])
  }

  func testProvidersAreNamed() {
    let sections = AgentModelList.sections([
      model("anthropic/claude-opus-4.5", "anthropic/claude-opus-4.5"), model("openai/gpt-6", "openai/gpt-6"),
      model("anthropic/claude-opus-5.6", "anthropic/claude-opus-5.6"), model("meta-llama/llama-3.3-70b-instruct", "meta-llama/llama-3.3-70b-instruct"),
    ])
    XCTAssertEqual(sections.map(\.name), ["Claude", "ChatGPT", "Meta Llama"])
    XCTAssertEqual(sections[0].models.map(\.name), ["Opus 5.6", "Opus 4.5"])
  }

  /** The names a real Hermes list has (2026-12-28), and the same rules the desktop tests (core model-name.test.ts). */
  func testLongNamesAreShort() {
    for (said, short) in [
      ("Anthropic · claude-opus-5-5", "Opus 5.5"), ("Anthropic · claude-opus-4-5-20251101", "Opus 4.5"), ("Anthropic · claude-sonnet-4-20250514", "Sonnet 4"),
      ("ChatGPT or Codex Subscription · gpt-6.3-astra-900k", "GPT-6.3 Astra 900K"), ("Mixture of Agents · default", "Mixture of Agents"),
      ("anthropic:claude-opus-5-5", "Opus 5.5"), ("openrouter:anthropic/claude-opus-5.6", "Opus 5.6"), ("Anthropic: Claude Opus 5.6", "Opus 5.6"),
      ("deepseek/deepseek-r1:free", "DeepSeek R1 Free"), ("codellama:13b", "Codellama 13B"), ("GPT-6.1-Sol", "GPT-6.1 Sol"), ("gpt-oss-120b", "GPT-OSS 120B"), ("Opus 5.6", "Opus 5.6"),
    ] { XCTAssertEqual(AgentModelList.short(said), short, said) }
    XCTAssertEqual(AgentModelList.provider(model("openai-codex:gpt-6-sol", "ChatGPT or Codex Subscription · gpt-6-sol")), "ChatGPT")
    XCTAssertEqual(AgentModelList.provider(model("moa:default", "Mixture of Agents · default")), "Mixture of Agents")
  }

  func testNamesShowVersions() {
    XCTAssertEqual(AgentModelList.name(of: model("claude-sonnet-4-5", "Sonnet")), "Sonnet 4.5")
    XCTAssertEqual(AgentModelList.short("claude-opus-5-5"), "Opus 5.5")
    XCTAssertEqual(AgentModelList.short("claude-haiku-4-5-20251001"), "Haiku 4.5")
    XCTAssertEqual(AgentModelList.parse("claude-3-5-sonnet-20241022").line, "sonnet")
    XCTAssertEqual(AgentModelList.parse("claude-3-5-sonnet-20241022").version, [3, 5])
    XCTAssertEqual(AgentModelList.parse("llama3.2").version, [3, 2])
  }

  func testDozensCanBeSearched() {
    let many = (1...60).map { model("vendor\($0 % 6)/model-\($0)", "vendor\($0 % 6)/model-\($0)") }
    XCTAssertGreaterThan(many.count, AgentModelList.searchAbove)
    XCTAssertEqual(AgentModelList.matching(many, "vendor1 model-7").map(\.id), ["vendor1/model-7"])
    XCTAssertEqual(AgentModelList.matching(many, "").count, 60)
    let sections = AgentModelList.sections(many)
    XCTAssertEqual(sections.flatMap(\.models).count, 60)
    XCTAssertLessThanOrEqual(sections.flatMap(\.newest).count, 12, "a few of the first makers', until you ask for all")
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

  func testWhatAutomaticComesTo() throws {
    XCTAssertEqual(AgentModelList.usual(try agent(nil, effort: "low"), info), "Big 2 for now")
    XCTAssertEqual(AgentModelList.usual(try agent(nil, effort: "low"), nil), "Claude Code picks")
    XCTAssertEqual(AgentModelList.set(try agent(nil, effort: "low"), info, loaded: true), "Automatic · Big 2")
    XCTAssertEqual(AgentModelList.set(try agent("small", effort: "low"), info, loaded: true), "Small 1")
    XCTAssertEqual(AgentModelList.set(try agent(nil, effort: "low"), nil, loaded: false), "", "nothing until it's known")
  }

  func testTheSliderLandsOnALevel() {
    // five levels on a track 338 wide with a 38 thumb: their middles are at 19, 94, 169, 244 and 319
    let at = { (x: CGFloat) in EffortSlider.level(at: x, width: 338, count: 5, thumb: 38) }
    XCTAssertEqual([0, 19, 56, 57, 94, 169, 244, 319, 400].map { at(CGFloat($0)) }, [0, 0, 0, 1, 1, 2, 3, 4, 4])
    XCTAssertEqual(at(-50), 0)
    XCTAssertEqual(EffortSlider.level(at: 100, width: 338, count: 1, thumb: 38), 0)
    XCTAssertEqual(AgentModelList.effortFull("xhigh"), "Extra High")
    XCTAssertEqual(AgentModelList.effortFull("medium"), "Medium")
  }

  func testTheProfilesTabsAreTheDesktops() {
    XCTAssertEqual(AgentTab.allCases.map(\.name), ["Info", "Setup", "Activity"])
  }

  func testAHandleSaysWhyItCantBeUsed() throws {
    let me = try agent(nil, effort: "low")
    var other = me
    other.id = "b"; other.handle = "taken"
    XCTAssertNil(AgentInfoTab.handleProblem("scout-2", of: me, in: [me, other]))
    XCTAssertNil(AgentInfoTab.handleProblem("a", of: me, in: [me, other]), "its own")
    XCTAssertEqual(AgentInfoTab.handleProblem("taken", of: me, in: [me, other]), "@taken is taken. Pick another.")
    XCTAssertNotNil(AgentInfoTab.handleProblem("2fast", of: me, in: [me, other]))
  }

  func testAConnectionsListWins() {
    var connected = info
    connected.models = [ConnectionModel(id: "other", label: "Other 1", description: nil, efforts: nil, defaultEffort: nil, contextWindow: nil)]
    XCTAssertEqual(AgentModelList.options(connected).map(\.id), ["other"])
  }
}
