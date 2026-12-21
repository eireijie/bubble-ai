import XCTest
@testable import Wisp

/** The flowchart follows the same model, rules, plain lines and templates as team-flow.ts in packages/core. */
final class TeamFlowTests: XCTestCase {
  private let agents = [
    Agent(id: "nova", handle: "nova", name: "Nova", harness: "claude-code", status: .online),
    Agent(id: "ghosty", handle: "ghosty", name: "Ghosty", harness: "gemini", status: .online),
    Agent(id: "pappy", handle: "pappy", name: "Pappy", harness: "codex", status: .online),
    Agent(id: "kimi", handle: "kimi", name: "Kimi", harness: "kimi", status: .online),
  ]
  private func nameOf(_ id: String?) -> String { agents.first { $0.id == id }?.name ?? "Someone" }
  private func step(_ id: String, kind: ChannelTeam.Kind = .do, agent: String? = "nova", inputs: [String] = [], nexts: [String] = [], back: String? = nil) -> ChannelTeam.Step {
    .init(id: id, kind: kind, action: id, sendBackTo: back, nexts: nexts, inputs: inputs, agentId: agent)
  }
  private func team(_ steps: [ChannelTeam.Step], roles: [ChannelTeam.Role] = []) -> ChannelTeam {
    ChannelTeam(nodes: [], edges: [], roles: roles, steps: ChannelTeam.normalizeSteps(steps))
  }
  private func problem(_ steps: [ChannelTeam.Step], roles: [ChannelTeam.Role] = []) -> String? { ChannelTeam(nodes: [], edges: [], roles: roles, steps: steps).stepsProblem }
  private func release() -> ChannelTeam { TeamTemplate.builtIn.first { $0.id == "release-crew" }!.team(agents: agents) }

  /** every edge is spelled out at both ends and `next` is the first of `nexts` */
  private func assertConsistent(_ team: ChannelTeam, _ message: String = "", file: StaticString = #filePath, line: UInt = #line) {
    let steps = team.steps ?? []
    for s in steps {
      XCTAssertEqual(s.next, s.nexts?.first, "\(message) next of \(s.id)", file: file, line: line)
      for n in s.nexts ?? [] where steps.contains(where: { $0.id == n }) {
        XCTAssertTrue(team.step(n)?.inputs?.contains(s.id) == true, "\(message) \(n) lists \(s.id) as an input", file: file, line: line)
      }
      for i in s.inputs ?? [] where steps.contains(where: { $0.id == i }) {
        XCTAssertTrue(team.step(i)?.nexts?.contains(s.id) == true, "\(message) \(i) lists \(s.id) in nexts", file: file, line: line)
      }
    }
  }

  // MARK: templates

  func testEverySixTemplateWorksOnceFilled() {
    XCTAssertEqual(TeamTemplate.builtIn.map(\.id), ["plan-challenge", "build-review", "research-desk", "bug-squad", "support-queue", "release-crew"])
    for t in TeamTemplate.builtIn {
      XCTAssertFalse((t.sample ?? []).isEmpty, "\(t.id) has a sample conversation")
      let filled = t.team(agents: agents)
      XCTAssertTrue(filled.hasSteps, t.id)
      XCTAssertNil(filled.stepsProblem, t.id)
      XCTAssertNil(filled.problem, t.id)
      XCTAssertEqual(ChannelTeam.stepOrder(filled.steps!).count, t.steps.count, t.id)
      assertConsistent(filled, t.id)
    }
  }

  func testFillingPicksByHarnessAndSpreadsAgents() {
    let team = release()
    let by = Dictionary(uniqueKeysWithValues: team.steps!.map { ($0.id, $0.agentId) })
    XCTAssertEqual(by["plan"], "nova")
    XCTAssertEqual(by["research"], "ghosty")
    XCTAssertEqual(by["build"], "pappy")
    XCTAssertNil(by["approve"] ?? nil, "an ask-me step has no agent")
    // one agent only: it does everything
    let solo = TeamTemplate.builtIn[0].team(agents: [agents[0]])
    XCTAssertNil(solo.stepsProblem)
  }

  func testMissingAgentsAreNamed() {
    let team = TeamTemplate.builtIn[0].team(agents: [])
    XCTAssertEqual(team.stepsProblem, "Pick an agent for “Draft a thorough plan”.")
    XCTAssertEqual(team.problem, "Pick an agent for “Draft a thorough plan”.")
    XCTAssertTrue(team.nodes.isEmpty)
    XCTAssertEqual(team.stepsProblems.count, 4, "each step that needs an agent is listed")
  }

  func testPlanChallengeKeepsItsRolesForTheSplit() {
    let team = TeamTemplate.builtIn[0].team(agents: agents)
    XCTAssertEqual(Set(team.roles!.map(\.id)), ["backend", "frontend", "reviewer"])
    XCTAssertEqual(team.steps!.first { $0.kind == .handOut }?.handTo, ["backend", "frontend"])
    XCTAssertTrue(team.roles!.allSatisfy { $0.agentId != nil })
  }

  // MARK: problems

  func testProblemsInPlainWords() {
    XCTAssertNil(problem([]))
    XCTAssertEqual(problem([], roles: [.init(id: "r", name: "R", description: "", agentId: "a")]), "Add at least one step.")
    XCTAssertEqual(problem([step("a", agent: nil)]), "Pick an agent for “a”.")
    XCTAssertEqual(problem([step("a", nexts: ["a"])]), "A step can't lead to itself.")
    XCTAssertEqual(problem([step("a", nexts: ["zz"])]), "A step leads to a step that isn't there.")
    XCTAssertEqual(problem([step("a"), step("b", kind: .review)]), "Say where “b” sends work back to.")
    XCTAssertEqual(problem([step("a", kind: .handOut)]), "Pick who “a” hands pieces to.")
    XCTAssertEqual(problem([step("a", kind: .handoff, agent: nil)]), "Pick the team “a” hands the work to.")
    XCTAssertEqual(problem([step("a", kind: .branch)]), "Say what “a” checks for.")
    XCTAssertEqual(problem([step("a", kind: .ask, agent: nil)]), "Add at least one step that an agent does.")
    XCTAssertNil(problem([step("a", nexts: ["b"]), step("b", kind: .review, inputs: ["a"], back: "a")]))
  }

  func testCirclesAndLoops() {
    let circle = "The steps go round in a circle. To loop, use a repeat step with a limit, or an ask-me step."
    XCTAssertEqual(problem([step("a", inputs: ["b"], nexts: ["b"]), step("b", inputs: ["a"], nexts: ["a"])]), circle)
    // a repeat step may send work back to an earlier step, but not forward
    XCTAssertEqual(problem([step("a", nexts: ["b"]), step("b", kind: .review, inputs: ["a"], nexts: ["c"], back: "c"), step("c", inputs: ["b"])]),
      "“b” can only send work back to a step before it.")
    // an ask-me step can loop back; an if/else too
    XCTAssertNil(problem([step("a", nexts: ["b"]), step("b", kind: .ask, agent: nil, inputs: ["a"], back: "a")]))
    var branch = step("b", kind: .branch, inputs: ["a"])
    branch.condition = "it passed"; branch.ifTrue = "c"; branch.ifFalse = "a"
    XCTAssertNil(problem([step("a", nexts: ["b"]), branch, step("c")]))
    var lost = step("b", kind: .branch, inputs: ["a"])
    lost.condition = "x"; lost.ifTrue = "c"
    XCTAssertNil(problem([step("a", nexts: ["b"]), lost, step("c")]))
    XCTAssertEqual(problem([step("a"), step("b", kind: .ask, agent: nil, inputs: ["x"])]), "A step leads to a step that isn't there.")
  }

  func testEveryStepMustBeReachable() {
    // a step only a loop leads to is not reachable from the start
    var branch = step("b", kind: .branch, inputs: ["a"])
    branch.rule = .init(op: .contains, value: "ok"); branch.ifTrue = "a"; branch.ifFalse = "a"
    XCTAssertNil(problem([step("a", nexts: ["b"]), branch]))
    XCTAssertEqual(problem([step("a", nexts: ["c"]), step("c", inputs: ["a"]), step("d", inputs: ["e"]), step("e", inputs: ["d"])]),
      "The steps go round in a circle. To loop, use a repeat step with a limit, or an ask-me step.")
  }

  // MARK: plain lines

  func testReleaseCrewReadsLikeTheDesign() {
    let lines = release().describeFlow(nameOf: nameOf)
    XCTAssertEqual(lines.map(\.text), [
      "Nova plans the work.",
      "At the same time, Ghosty researches the options.",
      "Pappy uses the results of steps 1 and 2 to build it.",
      "You approve before it ships. If you ask for changes it goes back to step 3.",
    ])
    XCTAssertEqual(lines.map(\.together), [false, true, false, false])
    XCTAssertEqual(lines.map(\.n), [1, 2, 3, 4])
  }

  func testLinesForRepeatHandOffAndIfElse() {
    var t = team([
      step("plan", nexts: ["check"]), step("check", agent: "ghosty", inputs: ["plan"], back: "plan"),
      step("go", kind: .branch, inputs: ["check"]),
      step("tell", kind: .handoff, agent: nil, inputs: ["go"]),
    ])
    t = t.updating("check") { $0.kind = .review; $0.action = "Check the plan"; $0.maxRounds = 3 }
    t = t.updating("go") { $0.condition = "every test passed"; $0.ifTrue = "tell"; $0.ifFalse = "plan" }
    t = t.updating("tell") { $0.handoffTo = "support"; $0.waitForReply = true }
    let lines = t.describeFlow(nameOf: nameOf, teamName: { _ in "Support" }).map(\.text)
    XCTAssertEqual(lines[1], "Ghosty checks the plan using the result of step 1. If it isn't good enough it goes back to step 1, up to 3 rounds, then it asks you.")
    XCTAssertTrue(lines[2].hasPrefix("Nova looks at the result of step 2: if every test passed, it goes to step 4; if not, to step 1."), lines[2])
    XCTAssertEqual(lines[3], "The Support team gets the work, and the next step waits for their answer.")
  }

  func testTitlesThatAreNotVerbsStillRead() {
    let t = team([step("x")]).updating("x") { $0.action = "Weekly numbers" }
    XCTAssertEqual(t.describeFlow(nameOf: nameOf).first?.text, "Nova works on “Weekly numbers”.")
    XCTAssertEqual(FlowWords.titleAsVerb("Fix the root cause!")?.third, "fixes the root cause")
    XCTAssertEqual(FlowWords.titleAsVerb("Research")?.third, "researches")
    XCTAssertNil(FlowWords.titleAsVerb("Quarterly"))
  }

  // MARK: the graph

  func testParallelStepsShareARowAndAJoinWaits() {
    let t = release()
    XCTAssertEqual(ChannelTeam.stepRows(t.steps!).map { $0.map(\.id) }, [["plan", "research"], ["build"], ["approve"]])
    XCTAssertEqual(ChannelTeam.startSteps(t.steps!).map(\.id), ["plan", "research"])
    XCTAssertEqual(t.step("build")?.inputs, ["plan", "research"])
    let laid = ChannelTeam.layoutSteps(t.steps!)
    XCTAssertEqual(laid[0].y, laid[1].y)
    XCTAssertLessThan(laid[0].x, laid[1].x)
    XCTAssertGreaterThan(laid[2].y, laid[0].y)
  }

  func testEditsKeepEveryEdgeConsistent() {
    var t = release()
    // a step in the middle
    t = t.inserting(.init(id: "extra", kind: .do, action: "Check the build", agentId: "kimi"), after: "build")
    assertConsistent(t, "insert after")
    XCTAssertEqual(t.step("build")?.nexts, ["extra"])
    XCTAssertEqual(t.step("extra")?.nexts, ["approve"])
    XCTAssertEqual(t.step("approve")?.inputs, ["extra"])
    // beside: same inputs, same followers
    t = t.inserting(.init(id: "twin", kind: .do, action: "Research more", agentId: "ghosty"), beside: "research")
    assertConsistent(t, "beside")
    XCTAssertEqual(t.step("build")?.inputs?.sorted(), ["plan", "research", "twin"])
    // take one off: what led to it leads to what followed
    t = t.removingStep("extra")
    assertConsistent(t, "remove")
    XCTAssertEqual(t.step("build")?.nexts, ["approve"])
    XCTAssertNil(t.step("approve")?.inputs?.contains("extra") == true ? "x" : nil)
    // inputs
    t = t.setting(inputs: ["plan"], of: "build")
    assertConsistent(t, "inputs")
    XCTAssertEqual(t.step("build")?.inputs, ["plan"])
    XCTAssertEqual(t.step("research")?.nexts, [])
    XCTAssertNil(t.step("research")?.next)
    XCTAssertNil(t.stepsProblem)
  }

  func testRemovingAStepClearsArrowsThatPointedAtIt() {
    var t = team([step("a", nexts: ["b"]), step("b", kind: .review, inputs: ["a"], back: "a")])
    t = t.removingStep("a")
    XCTAssertNil(t.step("b")?.sendBackTo)
    assertConsistent(t)
  }

  func testAddingAGateBeforeABranchTargetKeepsTheBranchRoute() {
    var q = step("q", kind: .branch, inputs: ["s"]); q.ifTrue = "a"; q.ifFalse = "b"
    var t = team([step("s", nexts: ["q"]), q, step("a", inputs: ["q"]), step("b", inputs: ["q"])])
    t = t.inserting(.init(id: "gate", kind: .ask, action: "Say go"), before: "a")
    XCTAssertEqual(t.step("q")?.ifTrue, "gate")
    XCTAssertEqual(t.step("q")?.ifFalse, "b")
    XCTAssertEqual(t.step("gate")?.nexts, ["a"])
    assertConsistent(t)
  }

  func testMovingAStepKeepsTheArrowsThatPointedAtIt() {
    var t = team([step("plan", nexts: ["build"]), step("build", inputs: ["plan"], nexts: ["rev"]), step("rev", kind: .review, inputs: ["build"], back: "build")])
    t = t.moving("build", after: nil)
    XCTAssertEqual(t.orderedSteps.map(\.id), ["build", "plan", "rev"])
    XCTAssertEqual(t.step("rev")?.sendBackTo, "build")
    assertConsistent(t)
  }

  func testMovingAStepKeepsTheBranchArmsThatPointedAtIt() {
    var q = step("q", kind: .branch, inputs: ["s"]); q.ifTrue = "a"; q.ifFalse = "b"
    var t = team([step("s", nexts: ["q"]), q, step("a", inputs: ["q"]), step("b", inputs: ["q"])])
    t = t.moving("a", after: "b")
    XCTAssertEqual(t.step("q")?.ifTrue, "a")
    XCTAssertEqual(t.step("q")?.ifFalse, "b")
  }

  func testMovingAStepFollowsTheOneAbove() {
    var t = team([step("a", nexts: ["b"]), step("b", inputs: ["a"], nexts: ["c"]), step("c", inputs: ["b"])])
    t = t.moving("c", after: "a")
    assertConsistent(t)
    XCTAssertEqual(t.orderedSteps.map(\.id), ["a", "c", "b"])
    t = t.moving("b", after: nil)
    assertConsistent(t)
    XCTAssertEqual(t.orderedSteps.map(\.id), ["b", "a", "c"])
    XCTAssertNil(t.stepsProblem)
  }

  func testInsertingBetweenRowsAndAtTheEnds() {
    var t = release()
    t = t.insertingBetween(.init(id: "gate", kind: .do, action: "Join", agentId: "nova"), from: ["plan", "research"], to: ["build"])
    assertConsistent(t)
    XCTAssertEqual(t.step("gate")?.inputs?.sorted(), ["plan", "research"])
    XCTAssertEqual(t.step("build")?.inputs, ["gate"])
    t = t.insertingBetween(.init(id: "last", kind: .do, action: "Wrap up", agentId: "nova"), from: ["approve"], to: [])
    assertConsistent(t)
    XCTAssertEqual(t.step("last")?.inputs, ["approve"])
    t = t.insertingBetween(.init(id: "first", kind: .do, action: "Read it", agentId: "nova"), from: [], to: ["gate"])
    XCTAssertEqual(t.step("gate")?.inputs?.sorted(), ["first", "plan", "research"])
    XCTAssertNil(t.stepsProblem)
  }

  /** A team saved with a repeated step id (an older or buggy client) used to crash the app in Dictionary(uniqueKeysWithValues:). */
  func testRepeatedStepIdsDoNotCrash() {
    let steps = [step("a", nexts: ["b"]), step("b", inputs: ["a"], nexts: ["c"]), step("b", inputs: ["a"]), step("c", inputs: ["b"])]
    let g = ChannelTeam.stepGraph(steps)
    XCTAssertEqual(g.outs["a"], ["b"])
    XCTAssertEqual(g.ins["c"], ["b"])
    XCTAssertEqual(ChannelTeam.stepOrder(steps).map(\.id), ["a", "b", "c"], "the first step with an id wins")
    XCTAssertEqual(ChannelTeam.stepLevels(steps), ["a": 0, "b": 1, "c": 2])
    _ = ChannelTeam.stepRows(steps)
    _ = ChannelTeam.normalizeSteps(steps)
    let t = ChannelTeam(nodes: [], edges: [], roles: [], steps: steps)
    _ = t.stepsProblems
    _ = t.orderedSteps
  }

  func testInsertingAfterAStepThatRepeatsAFollower() {
    let raw = ChannelTeam(nodes: [], edges: [], roles: [], steps: [step("a", nexts: ["b", "b"]), step("b", inputs: ["a"])])
    let t = raw.inserting(step("n"), after: "a")
    XCTAssertEqual(t.step("a")?.nexts, ["n"])
    XCTAssertEqual(t.step("n")?.nexts, ["b"])
    XCTAssertEqual(t.step("b")?.inputs, ["n"])
  }

  func testIfElseTargetsLeaveNoStaleArrows() {
    var t = team([step("a", nexts: ["b"]), step("b", kind: .branch, inputs: ["a"]), step("c"), step("d")])
    t = t.updating("b") { $0.condition = "ok"; $0.ifTrue = "c"; $0.ifFalse = "d" }
    XCTAssertEqual(t.step("c")?.inputs, ["b"])
    t = t.disconnecting("b", "c").updating("b") { $0.ifTrue = "d" }
    XCTAssertEqual(t.step("c")?.inputs, [])
    assertConsistent(t)
  }

  // MARK: older teams and the wire

  func testALinearTeamBecomesAGraphWithItsPrompts() throws {
    let old = try JSONDecoder().decode(ChannelTeam.self, from: Data(#"""
      {"nodes":[],"edges":[],"roles":[{"id":"r1","name":"Builder","description":"You build it.","agentId":"nova"},{"id":"r2","name":"Checker","description":"You check it.","agentId":"pappy"}],
       "steps":[{"id":"build","roleId":"r1","kind":"do","action":"Build it","next":"check"},
                {"id":"check","roleId":"r2","kind":"review","action":"Check it","next":null,"sendBackTo":"build","maxRounds":2}]}
      """#.utf8))
    XCTAssertFalse(old.isGraph)
    XCTAssertNil(old.stepsProblem)
    let graph = old.migrated
    XCTAssertTrue(graph.isGraph)
    XCTAssertEqual(graph.step("build")?.nexts, ["check"])
    XCTAssertEqual(graph.step("check")?.inputs, ["build"])
    XCTAssertEqual(graph.step("build")?.prompt, "You build it.")
    XCTAssertEqual(graph.agentId(of: graph.step("check")!), "pappy", "an older step falls back to its role's agent")
    XCTAssertEqual(graph.describeFlow(nameOf: nameOf).map(\.text), ["Nova builds it.", "Pappy checks it using the result of step 1. If it isn't good enough it goes back to step 1, up to 2 rounds, then it asks you."])
    XCTAssertEqual(graph.migrated, graph, "running it again changes nothing")
  }

  func testEncodesWhatTheHubWantsAndOldTeamsStayPlain() throws {
    let team = release().withChart
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(team)) as? [String: Any])
    let steps = try XCTUnwrap(json["steps"] as? [[String: Any]])
    let last = try XCTUnwrap(steps.last)
    XCTAssertTrue(last["next"] is NSNull, "next is sent even when the flow ends")
    XCTAssertEqual(last["kind"] as? String, "ask")
    XCTAssertEqual(last["inputs"] as? [String], ["build"])
    XCTAssertEqual(last["sendBackTo"] as? String, "build")
    XCTAssertEqual(try JSONDecoder().decode(ChannelTeam.self, from: JSONEncoder().encode(team)), team)
    XCTAssertEqual(team.nodes.count, 3)
    XCTAssertEqual(team.nodes.filter(\.lead).map(\.agentId), ["nova"])

    let old = try JSONDecoder().decode(ChannelTeam.self, from: Data(#"{"nodes":[{"agentId":"a","lead":true,"x":24,"y":24}],"edges":[]}"#.utf8))
    XCTAssertNil(old.roles)
    XCTAssertFalse(old.hasSteps)
    let back = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(old)) as? [String: Any])
    XCTAssertNil(back["roles"])
    XCTAssertNil(back["steps"])
  }

  func testNewStepKindsAndRulesDecodeAndUnknownKindsDoNotBreak() throws {
    let steps = try JSONDecoder().decode([ChannelTeam.Step].self, from: Data(#"""
      [{"id":"i","roleId":"","kind":"branch","action":"Passed?","next":"y","nexts":["y"],"inputs":[],"rule":{"op":"not_contains","value":"FAIL"},"ifTrue":"y","ifFalse":null,"x":0,"y":0},
       {"id":"h","roleId":"","kind":"handoff","action":"Tell support","next":null,"handoffTo":"c9","waitForReply":true,"x":0,"y":0},
       {"id":"q","kind":"something-new","action":"?","next":null}]
      """#.utf8))
    XCTAssertEqual(steps[0].rule?.op, .notContains)
    XCTAssertEqual(steps[0].rule?.op.label, "doesn't contain")
    XCTAssertFalse(steps[0].needsAgent, "a rule needs no agent")
    XCTAssertEqual(steps[1].waitForReply, true)
    XCTAssertEqual(steps[2].kind, .do)
    XCTAssertEqual(steps[2].roleId, "")
  }

  func testDecodesAFlowWithLanesAndAnOlderOne() throws {
    let flow = try JSONDecoder().decode(TeamFlow.self, from: Data(#"""
      {"id":"f1","workspaceId":"w","channelId":"c","threadId":"m","status":"waiting","request":"x","requestedBy":null,"stepId":"approve","taskId":null,
       "rounds":{"plan":1},"carry":null,"pieces":{},
       "history":[{"stepId":"plan","taskId":"t1","round":1,"verdict":"done","at":"now"}],
       "waitingFor":{"why":"Your OK is needed.","options":"ask"},
       "lanes":{"plan":{"stepId":"plan","status":"done","taskId":"t1","carry":null,"pieces":{},"waitingFor":null},
                "research":{"stepId":"research","status":"waiting","taskId":"t2","carry":null,"pieces":{},"waitingFor":{"why":"It failed.","options":"retry"}},
                "approve":{"stepId":"approve","status":"waiting","taskId":null,"carry":null,"pieces":{},"waitingFor":{"why":"Your OK is needed.","options":"ask"},"approvalId":"ap1"}},
       "createdAt":"now","updatedAt":"now"}
      """#.utf8))
    XCTAssertEqual(flow.doneSteps, ["plan"])
    XCTAssertEqual(flow.waitingLanes.map(\.stepId).sorted(), ["approve", "research"])
    XCTAssertEqual(flow.allLanes["approve"]?.approvalId, "ap1")
    let old = try JSONDecoder().decode(TeamFlow.self, from: Data(#"""
      {"id":"f2","channelId":"c","threadId":"m","status":"waiting","stepId":"challenge","rounds":{"plan":3},
       "history":[{"stepId":"plan","verdict":"done"}],"waitingFor":{"why":"Still not approved after 3 rounds.","options":"rounds"}}
      """#.utf8))
    XCTAssertEqual(old.waitingLanes.map(\.stepId), ["challenge"])
    XCTAssertEqual(old.allLanes["plan"]?.status, "done")
  }

  func testDecodesSavedTemplatesAndDraftsAndApprovals() throws {
    let saved = try JSONDecoder().decode([TeamTemplate].self, from: Data(#"""
      [{"id":"own-x","name":"X","blurb":"","roles":[{"id":"a","name":"A","description":"d","harness":"codex"}],"steps":[{"id":"s","roleId":"a","kind":"do","action":"Go","next":null}]}]
      """#.utf8))
    let team = saved[0].team(agents: agents)
    XCTAssertEqual(team.steps?.first?.agentId, "pappy")
    XCTAssertEqual(team.steps?.first?.prompt, "d")
    XCTAssertNil(team.stepsProblem)
    let draft = try JSONDecoder().decode(TeamDraft.self, from: Data(#"""
      {"id":"d1","status":"ready","description":"x","agentId":"nova","name":"Crew",
       "steps":[{"id":"a","roleId":"","kind":"do","action":"Plan","next":null,"nexts":[],"inputs":[],"agentId":"nova","x":0,"y":0}],
       "lines":[{"stepId":"a","n":1,"together":false,"who":"Nova","rest":"plans","text":"Nova plans."}]}
      """#.utf8))
    XCTAssertEqual(draft.status, "ready")
    XCTAssertEqual(draft.lines?.first?.text, "Nova plans.")
    let working = try JSONDecoder().decode(TeamDraft.self, from: Data(#"{"id":"d2","status":"working","description":"x","agentId":"nova"}"#.utf8))
    XCTAssertNil(working.steps)
    let approval = try JSONDecoder().decode(Approval.self, from: Data(#"""
      {"id":"ap1","agentId":"a","channelId":"c","threadId":null,"summary":"s","details":"d","status":"pending","decidedBy":null,"note":"","createdAt":"now","decidedAt":null,"flow":{"flowId":"f1","stepId":"approve"}}
      """#.utf8))
    XCTAssertEqual(approval.flow, Approval.Flow(flowId: "f1", stepId: "approve"))
  }

  func testSavingATeamAsATemplateLeavesWhoDidItOut() {
    let t = TeamTemplate.from(release(), name: "My crew")
    XCTAssertTrue(t.steps.allSatisfy { $0.agentId == nil && $0.x == 0 })
    XCTAssertEqual(t.steps.map(\.id), ["plan", "research", "build", "approve"])
  }

  // MARK: if/else arms (round 2)

  private func branchTeam() -> ChannelTeam {
    var q = step("q", kind: .branch, inputs: ["s"]); q.ifTrue = "x"; q.ifFalse = "end"; q.condition = "ok?"
    return team([step("s", nexts: ["q"]), q, step("x", inputs: ["q"], nexts: ["c"]), step("c", inputs: ["x"]), step("end", inputs: ["q"])])
  }

  func testPlusBetweenRowsKeepsAnIfElseArm() {
    var t = branchTeam()
    t = t.insertingBetween(.init(id: "new", kind: .do, action: "New", agentId: "nova"), from: ["q"], to: ["x"])
    XCTAssertEqual(t.step("q")?.ifTrue, "new")
    XCTAssertEqual(t.step("q")?.ifFalse, "end")
    XCTAssertEqual(t.step("new")?.nexts, ["x"])
    assertConsistent(t)
  }

  func testDeletingAnIfElseTargetPassesTheArmOn() {
    let t = branchTeam().removingStep("x")
    XCTAssertEqual(t.step("q")?.ifTrue, "c")
    XCTAssertEqual(t.step("c")?.inputs, ["q"])
    XCTAssertNil(t.stepsProblem)
    assertConsistent(t)
  }

  func testMovingAnIfElseTargetLeavesNoPlainArrowOutOfTheBranch() {
    let t = branchTeam().moving("x", after: "end")
    XCTAssertEqual(t.step("q")?.ifTrue, "x")
    XCTAssertEqual(t.step("q")?.nexts?.sorted(), ["end", "x"])
    XCTAssertEqual(t.step("x")?.inputs?.sorted(), ["end", "q"])
    assertConsistent(t)
  }

  func testAPlainArrowOutOfAnIfElseFillsAnEmptyArm() {
    var q = step("q", kind: .branch); q.ifTrue = "a"
    var t = team([q, step("a", inputs: ["q"]), step("b")])
    t = t.connecting("q", "b")
    XCTAssertEqual(t.step("q")?.ifFalse, "b")
    t = t.connecting("q", "q")
    XCTAssertEqual(t.step("q")?.ifTrue, "a")
  }

  func testPlusAboveAJoinGoesThroughEveryInput() {
    // A and B run together, C follows A, D joins B and C
    var t = team([step("a", nexts: ["c"]), step("b", nexts: ["d"]), step("c", inputs: ["a"], nexts: ["d"]), step("d", inputs: ["b", "c"])])
    t = t.insertingBetween(.init(id: "x", kind: .do, action: "X", agentId: "nova"), from: ["c"], to: ["d"])
    XCTAssertEqual(t.step("x")?.inputs?.sorted(), ["b", "c"])
    XCTAssertEqual(t.step("d")?.inputs, ["x"])
    assertConsistent(t)
  }

  func testStepsAddedOnThePhoneGetADistinctPlaceOnTheChart() {
    let t = team([step("a", nexts: ["b"]), step("b", inputs: ["a"])]).withChart
    let spots = Set((t.steps ?? []).map { "\($0.x),\($0.y)" })
    XCTAssertEqual(spots.count, 2)
  }

  func testRetypingAStepKeepsItsArrowsAndFillsWhatTheKindNeeds() {
    let t = team([step("a", nexts: ["b"]), step("b", agent: nil, inputs: ["a"], nexts: ["c"]), step("c", inputs: ["b"])])
    let review = t.retyping("b", to: .review, agents: ["nova"])
    let b = review.step("b")
    XCTAssertEqual(b?.kind, .review)
    XCTAssertEqual(b?.sendBackTo, "a", "a checker sends work back to the step before it")
    XCTAssertEqual(b?.maxRounds, ChannelTeam.defaultRounds)
    XCTAssertEqual(b?.agentId, "nova")
    XCTAssertEqual(b?.inputs, ["a"]); XCTAssertEqual(b?.nexts, ["c"])
    assertConsistent(review)
    XCTAssertEqual(review.retyping("b", to: .handOut, agents: []).step("b")?.handTo, [])
    XCTAssertEqual(review.retyping("b", to: .ask, agents: []).step("b")?.notifyPhone, true)
    XCTAssertEqual(t.retyping("b", to: .do, agents: []).step("b")?.kind, .do, "same kind changes nothing")
  }

  func testRemovingARoleClearsWhatNamedIt() {
    var hand = step("h", kind: .handOut)
    hand.handTo = ["r1", "r2"]; hand.reviewBy = "r1"
    let roles = [ChannelTeam.Role(id: "r1", name: "A", description: "", agentId: nil), ChannelTeam.Role(id: "r2", name: "B", description: "", agentId: nil)]
    let t = team([hand], roles: roles).removingRole("r1")
    XCTAssertEqual(t.roles?.map(\.id), ["r2"])
    XCTAssertEqual(t.step("h")?.handTo, ["r2"])
    XCTAssertNil(t.step("h")?.reviewBy)
  }

  func testRunOpensItsThreadWhenItRanInOne() throws {
    func run(_ json: String) throws -> AgentRun { try Wire.decoder.decode(AgentRun.self, from: Data(json.utf8)) }
    let inThread = try run(#"{"id":"r","status":"done","channelId":"c1","threadId":"m9"}"#)
    XCTAssertEqual(RunOpen.thread(for: inThread), ThreadRef(channelId: "c1", rootId: "m9"))
    XCTAssertNil(RunOpen.thread(for: try run(#"{"id":"r","status":"done","channelId":"c1"}"#)))
    XCTAssertNil(RunOpen.thread(for: try run(#"{"id":"r","status":"done","threadId":"m9"}"#)))
  }

  func testAScheduleStartsTheFirstStepsAndIsNotNumbered() throws {
    var s = ChannelTeam.Step(id: "s", kind: .schedule, action: "", next: "a", nexts: ["a"], inputs: [], prompt: "Write the report.")
    s.schedule = "0 9 * * 1"; s.timezone = "UTC"
    let a = ChannelTeam.Step(id: "a", kind: .do, action: "Gather", nexts: [], inputs: ["s"], agentId: "x")
    let team = ChannelTeam(nodes: [], edges: [], steps: [s, a])
    XCTAssertEqual(ChannelTeam.startSteps([s, a]).map(\.id), ["a"])
    XCTAssertEqual(team.number(of: "s"), 0)
    XCTAssertEqual(team.number(of: "a"), 1)
    XCTAssertEqual(team.orderedSteps.map(\.id), ["a"])
    XCTAssertEqual(team.connecting("a", "s").step("a")?.nexts ?? [], [])
    XCTAssertEqual(team.setting(inputs: [], of: "a").step("a")?.inputs, ["s"])
    let data = try JSONEncoder().encode(s)
    let back = try JSONDecoder().decode(ChannelTeam.Step.self, from: data)
    XCTAssertEqual(back.kind, .schedule)
    XCTAssertEqual(back.schedule, "0 9 * * 1")
    XCTAssertEqual(team.describeFlow(nameOf: { _ in "Scout" }).first?.who, "Schedule")
  }

  func testScheduleChoicesReadAndWriteCron() {
    XCTAssertEqual(ScheduleChoices(cron: "30 8 * * 1").repeats, .weekly)
    XCTAssertEqual(ScheduleChoices(cron: "30 8 * * 1").cron, "30 8 * * 1")
    XCTAssertEqual(ScheduleChoices(cron: "0 * * * *").repeats, .hourly)
    XCTAssertEqual(ScheduleChoices(cron: "0 9 15 * *").cron, "0 9 15 * *")
    XCTAssertEqual(ScheduleChoices(cron: "0 9 * * 1-5").repeats, .custom)
    XCTAssertNil(ScheduleChoices(cron: "0 9 * * 1-5").cron)
  }

  // MARK: starts: a schedule, an app, a web link

  private func linear() -> ChannelTeam {
    team([step("a", nexts: ["b"]), step("b", agent: "kimi", inputs: ["a"])])
  }

  func testAppAndWebLinkStartsAreNotNumberedAndStartTheFirstSteps() {
    let t = linear()
      .addingStart(.newWatch(id: "w", service: "github", kinds: ["review_requested"]))
      .addingStart(.newHook(id: "h"))
    let steps = t.steps ?? []
    XCTAssertEqual(t.step("w")?.nexts, ["a"])
    XCTAssertEqual(t.step("h")?.nexts, ["a"])
    XCTAssertEqual(Set(t.step("a")?.inputs ?? []), ["w", "h"])
    XCTAssertEqual(ChannelTeam.startSteps(steps).map(\.id), ["a"])
    XCTAssertEqual(ChannelTeam.teamStarts(steps).map(\.id), ["w", "h"])
    XCTAssertEqual(t.orderedSteps.map(\.id), ["a", "b"])
    XCTAssertEqual(t.number(of: "w"), 0)
    XCTAssertEqual(t.number(of: "h"), 0)
    XCTAssertEqual(t.number(of: "a"), 1)
    XCTAssertEqual(t.number(of: "b"), 2)
    XCTAssertFalse(t.step("w")!.needsAgent)
    XCTAssertFalse(t.step("h")!.needsAgent)
    XCTAssertNil(t.stepsProblem)
    assertConsistent(t)
    // nothing leads to a start, and taking a step's inputs away keeps the start's arrow
    XCTAssertEqual(t.connecting("b", "w").step("b")?.nexts ?? [], [])
    XCTAssertTrue(t.setting(inputs: [], of: "a").step("a")?.inputs?.contains("w") == true)
  }

  func testAddingAStartPointsItAtWhatAMessageStarts() {
    // two steps start together: the start points at both
    let t = team([step("a"), step("b", agent: "kimi"), step("c", inputs: ["a", "b"])]).addingStart(.newSchedule(id: "s"))
    XCTAssertEqual(Set(t.step("s")?.nexts ?? []), ["a", "b"])
    XCTAssertEqual(t.step("s")?.prompt, ChannelTeam.Step.defaultSchedulePrompt)
    XCTAssertEqual(t.number(of: "c"), 3)
    assertConsistent(t)
    // a second start points at the same first steps
    let two = t.addingStart(.newHook(id: "h"))
    XCTAssertEqual(Set(two.step("h")?.nexts ?? []), ["a", "b"])
    XCTAssertEqual(two.step("h")?.hookToken, "")
  }

  func testAStepPutAtTheTopTakesOverTheStarts() {
    let t = linear().addingStart(.newHook(id: "h"))
    let top = t.insertingBetween(.init(id: "n", kind: .do, action: "Triage", agentId: "nova"), from: [], to: ["a"])
    XCTAssertEqual(top.step("h")?.nexts, ["n"])
    XCTAssertEqual(top.step("n")?.nexts, ["a"])
    XCTAssertEqual(top.orderedSteps.map(\.id), ["n", "a", "b"])
    assertConsistent(top)
    // moving a step to the top does the same
    let moved = t.moving("b", after: nil)
    XCTAssertEqual(moved.step("h")?.nexts, ["b"])
    XCTAssertEqual(moved.orderedSteps.map(\.id), ["b", "a"])
    assertConsistent(moved)
    // a start left pointing at nothing starts the next first step
    let bare = team([]).addingStart(.newHook(id: "h"))
    XCTAssertEqual(bare.step("h")?.nexts ?? [], [])
    let filled = bare.appending(.init(id: "a", kind: .do, action: "Do", agentId: "nova")).adoptingLooseStarts
    XCTAssertEqual(filled.step("h")?.nexts, ["a"])
  }

  func testStartProblems() {
    var watch = ChannelTeam.Step.newWatch(id: "w", service: "github", kinds: [])
    watch.watchService = nil
    XCTAssertEqual(linear().addingStart(watch).stepsProblem, "Pick the app that starts the team.")
    let loose = ChannelTeam(nodes: [], edges: [], steps: (linear().steps ?? []) + [.newHook(id: "h")])
    XCTAssertEqual(loose.stepsProblem, "Point the web link at the steps it starts.")
    let looseApp = ChannelTeam(nodes: [], edges: [], steps: (linear().steps ?? []) + [.newWatch(id: "w", service: "gmail", kinds: [])])
    XCTAssertEqual(looseApp.stepsProblem, "Point the app start at the steps it starts.")
    // a repeat can't send work back to a start
    let t = linear().addingStart(.newHook(id: "h"))
    let back = t.inserting(.init(id: "r", kind: .review, action: "Check", sendBackTo: "h", maxRounds: 2, agentId: "kimi"), after: "b")
    XCTAssertEqual(back.stepsProblem, "Work can't go back to a start.")
  }

  func testWatchStartLabelsFollowTheCoreChoices() {
    typealias S = ChannelTeam.Step
    XCTAssertEqual(S.watchServices, ["github", "gmail", "gcal", "slack", "linear", "notion", "jira", "stripe", "gdrive"])
    XCTAssertEqual(S.watchServices.map { S.watchAppName($0) }, ["GitHub", "Gmail", "Calendar", "Slack", "Linear", "Notion", "Jira", "Stripe", "Drive"])
    XCTAssertEqual(S.watchStartLabel(service: "github", kinds: ["review_requested"]), "A review is asked of you")
    XCTAssertEqual(S.watchStartLabel(service: "github", kinds: ["team_mention", "mention"]), "You're mentioned")
    XCTAssertEqual(S.watchStartLabel(service: "github", kinds: []), "Any notification")
    XCTAssertEqual(S.watchStartLabel(service: "stripe", kinds: ["charge.failed", "invoice.payment_failed", "payment_intent.payment_failed"]), "A payment fails")
    XCTAssertEqual(S.watchStartLabel(service: "github", kinds: ["some_new_kind"]), "some new kind")
    XCTAssertEqual(S.watchStartLabel(service: nil, kinds: nil), "Any change")
    XCTAssertEqual(S.newWatch(id: "w", service: "github", kinds: ["review_requested"]).startText, "GitHub · a review is asked of you")
    XCTAssertTrue(ChannelTeam.isStartMark("Schedule"))
    XCTAssertTrue(ChannelTeam.isStartMark("Web link"))
    XCTAssertTrue(ChannelTeam.isStartMark("Calendar"))
    XCTAssertFalse(ChannelTeam.isStartMark("Working"))
  }

  func testStartsReadAsPlainLines() {
    let t = linear()
      .addingStart(.newWatch(id: "w", service: "github", kinds: ["review_requested"]))
      .addingStart(.newHook(id: "h"))
    let lines = t.describeFlow(nameOf: nameOf)
    XCTAssertEqual(lines.map(\.text).prefix(2), ["App start starts step 1 when a review is asked of you in GitHub.", "Web link starts step 1 when another app sends something to its link."])
    XCTAssertEqual(lines.map(\.n), [0, 0, 1, 2])
  }

  func testStartFieldsDecodeAndRoundTrip() throws {
    let json = #"{"id":"w","roleId":"","kind":"watch","action":"","next":"a","nexts":["a"],"inputs":[],"watchService":"linear","watchKinds":["assigned"],"x":0,"y":0}"#
    let w = try Wire.decoder.decode(ChannelTeam.Step.self, from: Data(json.utf8))
    XCTAssertEqual(w.kind, .watch)
    XCTAssertEqual(w.watchService, "linear")
    XCTAssertEqual(w.watchKinds, ["assigned"])
    let hook = try Wire.decoder.decode(ChannelTeam.Step.self, from: Data(#"{"id":"h","kind":"hook","hookToken":"abc"}"#.utf8))
    XCTAssertEqual(hook.kind, .hook)
    XCTAssertEqual(hook.hookToken, "abc")
    // a new web link asks for its link with "", and teams from before starts still load
    let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(ChannelTeam.Step.newHook(id: "h"))) as? [String: Any]
    XCTAssertEqual(sent?["hookToken"] as? String, "")
    XCTAssertEqual(sent?["kind"] as? String, "hook")
    let old = try Wire.decoder.decode(ChannelTeam.Step.self, from: Data(#"{"id":"a","kind":"do","action":"Plan"}"#.utf8))
    XCTAssertNil(old.watchService)
    XCTAssertNil(old.hookToken)
    // the hub's state of the starts, and a link built from it
    let state = try Wire.decoder.decode(TeamStartsState.self, from: Data(#"{"hooks":{"h":{"path":"/hook/abc"}},"watches":{"w":{"error":"Connect Notion to an agent on this team first.","lastLookedAt":null}},"publicBase":null,"canOpenDoor":true}"#.utf8))
    XCTAssertEqual(state.link("h", hub: "http://192.168.1.20:4747"), "http://192.168.1.20:4747/hook/abc")
    XCTAssertEqual(state.watches["w"]?.error, "Connect Notion to an agent on this team first.")
    XCTAssertTrue(state.canOpenDoor)
    var open = state
    open.publicBase = "https://box.example.ts.net/"
    XCTAssertEqual(open.link("h", hub: "http://192.168.1.20:4747"), "https://box.example.ts.net/hook/abc")
    XCTAssertNil(state.link("nope", hub: "http://x"))
  }
}
