import SwiftUI

/**
 * Why an agent can't work, and the one thing that fixes it: the desktop's reasons and words
 * (headLine and setupNextStep there).
 */
struct ChatTrouble: Equatable {
  enum Tone: Equatable { case plain, working, needs, problem }
  enum Fix: Equatable { case chooseDevice, computers, signIn, install }
  /** what goes under its name */
  var line: String
  var tone: Tone = .plain
  /** what the card says to do, when there's something to do */
  var text: String? = nil
  var fix: Fix? = nil
  /** can't be reached: its bubble goes grey */
  var away = false
  /** said before whatever it's doing; else only once it's doing nothing */
  var first = true

  static func of(_ agent: Agent, node: AgentNode?, computer: Computer?, waiting: Bool, missing: Bool) -> ChatTrouble? {
    let outside = HarnessChoice.all.first { $0.id == agent.harness }?.protocolName == "mcp"
    let harness = HarnessChoice.label(agent.harness)
    if !outside && agent.nodeId == nil {
      return ChatTrouble(line: "Not set up", text: "Choose the computer that runs \(agent.name).", fix: .chooseDevice)
    }
    let here = outside ? nil : node
    if agent.status == .offline || computer?.paused == true || here?.online == false || here?.paused == true {
      var t = ChatTrouble(line: "Can't be reached", away: true)
      if let node = here, !node.online { t.text = "Open Bubble AI on \(node.name) so it reconnects. Messages wait until then."; t.fix = .computers }
      else if let node = here, node.paused == true { t.text = "\(node.name) is off for agents. Turn it on from that computer."; t.fix = .computers }
      return t
    }
    if waiting { return ChatTrouble(line: "Needs you", tone: .needs) }
    if computer?.status == "error" && computer?.kind == "vm" && agent.settings?.runIn == "computer" { return ChatTrouble(line: "Having trouble", tone: .problem) }
    if outside { return nil }
    if let signIn = agent.signIn {
      return ChatTrouble(line: "Needs sign-in", tone: .needs, text: "Sign in to \(HarnessChoice.label(signIn.harness)) on \(signIn.where_) so \(agent.name) can answer.", fix: .signIn, first: false)
    }
    if let node, signedIn(agent, node) == false {
      let inComputer = agent.settings?.runIn == "computer" && agent.computerId != nil
      return ChatTrouble(line: "Needs sign-in", tone: .needs, text: "Sign in to \(harness) \(inComputer ? "on \(agent.name)'s computer" : "on \(node.name)") so \(agent.name) can answer.", fix: .signIn, first: false)
    }
    if missing, let node { return ChatTrouble(line: "Setup needed", text: "Install \(harness) on \(node.name).", fix: .install, first: false) }
    return nil
  }

  /** nil when nobody can tell */
  static func signedIn(_ agent: Agent, _ node: AgentNode) -> Bool? {
    if agent.settings?.connectionId != nil { return true }
    if agent.settings?.runIn == "computer", let computer = agent.computerId, let known = node.vmSignIns?[computer]?[agent.harness] { return known }
    if agent.settings?.runIn == "computer" && agent.computerId != nil { return nil }
    let harness = node.harnesses?.first { $0.id == agent.harness }
    return harness?.accounts?[harness?.agentAccounts?[agent.id] ?? "default"] ?? nil
  }
}

extension Store {
  func trouble(_ agent: Agent) -> ChatTrouble? {
    let live = self.agent(agent.id) ?? agent
    return ChatTrouble.of(live, node: nodes.first { $0.id == live.nodeId }, computer: computers.first { $0.id == live.computerId },
                          waiting: approvals.contains { $0.agentId == live.id && $0.status == "pending" }, missing: missingHarness(live) != nil)
  }
}

/** Under the header: why it can't work, and a button that fixes it. */
struct ChatTroubleCard: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var action = FormAction()

  var body: some View {
    let current = store.agent(agent.id) ?? agent
    if let trouble = store.trouble(current), let text = trouble.text {
      VStack(alignment: .leading, spacing: 10) {
        Text(text).font(.system(size: 16)).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
        button(trouble.fix, current)
        InlineError(error: action.error)
      }
      .padding(.horizontal, 16).padding(.vertical, 14)
      .background(Palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .padding(.horizontal, 16).padding(.top, 8)
      .accessibilityElement(children: .contain)
      .accessibilityIdentifier("agent-trouble")
    }
  }

  @ViewBuilder private func button(_ fix: ChatTrouble.Fix?, _ agent: Agent) -> some View {
    switch fix {
    case .computers:
      if store.canViewComputers { link("See computers", "display") { ComputersView() } }
    case .chooseDevice:
      link("Choose a device", "laptopcomputer") { AgentComputerView(agent: agent) }
    case .signIn:
      if let signIn = agent.signIn { AgentSignInButton(agent: agent, signIn: signIn) }
      else if agent.settings?.runIn == "computer" && agent.computerId != nil { link("Sign in", "key") { AgentComputerView(agent: agent) } }
      else { link("Sign in", "key") { HarnessesView() } }
    case .install:
      if let node = store.missingHarness(agent) {
        KitPill(title: action.busy ? "Installing…" : "Install it", symbol: "arrow.down.circle", grow: true) {
          action.run { _ = try await store.installHarness(agent.harness, node: node.id) }
        }
        .disabled(action.busy)
        .accessibilityIdentifier("agent-install-bar")
      }
    case nil:
      EmptyView()
    }
  }

  private func link<Page: View>(_ title: String, _ symbol: String, @ViewBuilder to: () -> Page) -> some View {
    NavigationLink(destination: to()) { KitPillLabel(title: title, symbol: symbol, grow: true) }.buttonStyle(.press)
  }
}
