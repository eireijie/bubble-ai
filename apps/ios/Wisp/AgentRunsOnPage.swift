import SwiftUI

/** Computers: where it runs, the screen it works on, and which of your own computers it may use. */
struct AgentComputersPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var inTab = false
  @State private var sharedId: String?
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var myDevices: [AgentNode] { store.nodes.filter { $0.mine == true } }

  var body: some View {
    let computer = store.computers.first { $0.id == current.computerId }
    let row = AgentLine.window(agent: current, computer: computer, sharedId: sharedId)
    let runs = AgentLine.runsOn(current, sharedId: sharedId, computers: store.computers, nodes: store.nodes)
    KitPage("Computer", spacing: 20, inTab: inTab) {
      KitCard {
        if store.canViewComputers {
          AgentLink(symbol: row.symbol, title: row.label, value: row.value, id: "all-window") { AgentComputerView(agent: current) }
        }
        if !Readiness.runsOutside(current.harness) {
          if store.canManage {
            AgentLink(symbol: "laptopcomputer", title: "Runs on", value: runs, id: "all-runs-on") { AgentRunsOnPage(agent: current) }
          } else {
            KitRow("laptopcomputer", "Runs on", value: runs, end: .none)
          }
        }
      }
      if !myDevices.isEmpty {
        VStack(spacing: 0) {
          KitCaption("Your computers it may use")
          KitCard { ForEach(myDevices) { useRow($0) } }
        }
      }
      AgentError(text: action.error)
    }
    .task(id: current.computerId) { sharedId = (try? await store.computerSettings())?.sharedComputerId }
  }

  /** Off, Ask first or Tell me after, for one of your own computers. */
  private func useRow(_ n: AgentNode) -> some View {
    let now = current.settings?.useDevices?[n.id]
    let label = now == "ask" ? "Ask first" : now == "tell" ? "Tell me after" : "Off"
    return Menu {
      ForEach([(nil, "Off"), ("ask", "Ask first"), ("tell", "Tell me after")] as [(String?, String)], id: \.1) { mode, title in
        Button { setUse(n.id, mode) } label: {
          if now == mode { Label(title, systemImage: "checkmark") } else { Text(title) }
        }
      }
    } label: {
      KitRow(n.capabilities?.platform == "darwin" ? "laptopcomputer" : "desktopcomputer", n.name, value: label, end: .menu)
    }
    .menuOrder(.fixed)
    .disabled(action.busy)
    .accessibilityIdentifier("all-use-\(n.id)")
  }

  private func setUse(_ nodeId: String, _ mode: String?) {
    var next = current.settings?.useDevices ?? [:]
    next[nodeId] = mode
    action.run { _ = try await store.updateAgent(current.id, ["settings": AnyEncodable(["useDevices": AnyEncodable(next)])]) }
  }
}

/** Runs on: the shared computer or one of your devices. Picking one moves it at once. */
struct AgentRunsOnPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var sharedId: String?
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }

  var body: some View {
    let now = RunsOn.current(current, sharedComputerId: sharedId, computers: store.computers)
    KitPage("Runs on") {
      KitCard {
        ForEach(RunsOn.options(nodes: store.nodes)) { o in
          let on = o.choice == now
          Button {
            guard !on else { return }
            action.run {
              try await store.setComputer(current.id, o.choice)
              sharedId = (try? await store.computerSettings())?.sharedComputerId
            }
          } label: {
            KitRow(o.symbol, o.title, sub: o.line, minHeight: 62) {
              if on { Image(systemName: "checkmark").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.accent) }
            }
            .opacity(o.enabled ? 1 : 0.45)
          }
          .buttonStyle(.plain)
          .disabled(!o.enabled || action.busy)
          .accessibilityElement(children: .combine)
          .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
          .accessibilityIdentifier("runs-on-\(o.id)")
        }
      }
      AgentError(text: action.error)
    }
    .task { sharedId = (try? await store.computerSettings())?.sharedComputerId }
  }
}
