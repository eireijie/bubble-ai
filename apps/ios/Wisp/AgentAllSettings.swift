import SwiftUI

/**
 * All settings (the PhoneSettings drawing): Personality, Thinking, Permissions, Knowledge, Computers and
 * Notifications, each opening the page with those things; then the app it runs on. Who can message,
 * connections, recent work, changing app and remove are under ⋯.
 */
struct AgentAllSettings: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agent: Agent
  @State private var think = AgentThink()
  @State private var more = false
  @State private var page: AgentMorePage?
  @State private var removing = false

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var device: AgentNode? { store.nodes.first { $0.id == current.nodeId } }

  var body: some View {
    let counts = AgentCounts(store, current)
    let mode = think.info?.catalog?.mode(for: current.settings)?.label
    let app = HarnessChoice.label(current.harness)
    KitPage(current.name, spacing: 20, trailing: {
      CircleButton(symbol: "ellipsis", label: "More", id: "all-more") { more = true }
    }) {
      KitCard {
        AgentLink(symbol: "face.smiling", title: "Personality", id: "all-personality") { AgentPersonaPage(agent: current) }
        AgentLink(symbol: "sparkles", title: "Thinking", value: think.loaded ? AgentModelList.summary(current, think.info) : "", id: "all-thinking") { AgentThinkingPage(agent: current) }
        AgentLink(symbol: "shield", title: "Permissions", value: think.loaded ? mode ?? AgentAccess.from(current.settings?.access).label : "", id: "all-permissions") { AgentPermissions(agent: current) }
        AgentLink(symbol: "book", title: "Knowledge", value: counts.notesText, id: "all-knowledge") { AgentKnowledgePage(agent: current) }
        AgentLink(symbol: "laptopcomputer", title: "Computers", value: device?.name ?? "None", id: "all-computer") { AgentComputersPage(agent: current) }
        AgentLink(symbol: "bell", title: "Notifications", value: AgentNotify.chat(store, current.id)?.isMuted == true ? "Off" : "On", id: "all-notifications") { AgentNotificationsPage(agent: current) }
      }
      KitCard {
        KitRow("apple.terminal", app, sub: AgentLine.ownSettings(current.harness), minHeight: 62) { EmptyView() }
          .accessibilityElement(children: .combine).accessibilityIdentifier("all-app")
      }
    }
    .kitDrop(isOpen: $more, label: "More") {
      if AgentShortList.canAsk(store, current) { KitMenuRow("person.2", "Who can message", chevron: true) { open(.who) }.accessibilityIdentifier("all-who") }
      KitMenuRow("list.bullet", "Recent work", chevron: true) { open(.runs) }.accessibilityIdentifier("all-runs")
      KitMenuRow("link", "Connect another app", chevron: true) { open(.connections) }.accessibilityIdentifier("all-connections")
      if AgentHold.canEdit(store, current), !Readiness.runsOutside(current.harness) {
        KitMenuRow("arrow.left.arrow.right", "Change app", chevron: true) { open(.app) }.accessibilityIdentifier("all-harness")
      }
      if store.canManage {
        KitMenuLine()
        KitMenuRow("trash", "Remove \(current.name)", destructive: true) { more = false; removing = true }.accessibilityIdentifier("all-remove")
      }
    }
    .navigationDestination(item: $page) { AgentMoreDestination(agent: current, page: $0) }
    .sheet(isPresented: $removing) { AgentRemoveSheet(agent: current, isPresented: $removing) { dismiss() } }
    .task(id: AgentThink.key(current)) {
      try? await store.refreshNotes()
      await think.load(store, agent.id)
    }
  }

  private func open(_ p: AgentMorePage) { more = false; page = p }
}

/** Personality: its name and what it does, how it looks and sounds, and who it is. */
struct AgentPersonaPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var role = ""
  @State private var loaded = false
  @State private var voiceSheet = false
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var manage: Bool { store.canManage }

  var body: some View {
    KitPage("Personality", spacing: 20) {
      KitCard {
        if manage {
          AgentLink(symbol: "pencil.line", title: "Name", value: "\(current.name) · @\(current.handle)", id: "all-name") { AgentEditPage(agent: current) }
        }
        KitRow(title: "What it does") {
          TextField("Optional", text: $role)
            .multilineTextAlignment(.trailing).font(.system(size: 16)).foregroundStyle(Palette.muted)
            .frame(minHeight: 44).submitLabel(.done).onSubmit(saveRole)
            .onChange(of: role) { _, v in if v.count > 60 { role = String(v.prefix(60)) } }
            .accessibilityLabel("What it does").accessibilityIdentifier("all-role")
        }
        .disabled(!manage || !loaded)
        AgentLink(symbol: "face.smiling", title: "Who it is", id: "all-soul-text") { AgentPersonalityPage(agent: current) }
        AgentLink(symbol: "text.alignleft", title: "Instructions", id: "all-instructions") { AgentInstructionsPage(agent: current) }
        KitSwitch("square.and.pencil", "Change who it is", sub: "Rewrites its own personality", isOn: Binding(get: { current.settings?.soulLocked != true }, set: { on in
          save(["soulLocked": AnyEncodable(!on)])
        }))
        .disabled(!manage || action.busy).accessibilityIdentifier("all-soul")
      }
      KitCard {
        AgentLink(symbol: "paintpalette", title: "Bubble", id: "all-bubble") { BubbleLookPage(agent: current) }
        AgentLink(symbol: "photo", title: "Chat background", id: "all-background") {
          AgentFrame(title: "Chat background", subtitle: current.name) { AgentBackgroundTab(agent: current) }
        }
        Button { voiceSheet = true } label: { KitRow("waveform", "Voice") }.buttonStyle(.plain).accessibilityIdentifier("all-voice")
      }
      AgentError(text: action.error)
    }
    .sheet(isPresented: $voiceSheet) { AgentVoiceSheet(agent: current) }
    .onAppear {
      guard !loaded else { return }
      role = current.settings?.role ?? ""; loaded = true
    }
    .onDisappear(perform: saveRole)
  }

  private func saveRole() {
    let line = role.trimmed
    guard loaded, manage, line != (current.settings?.role ?? "").trimmed else { return }
    save(["role": AnyEncodable(line)])
  }

  private func save(_ settings: Fields) {
    action.run { _ = try await store.updateAgent(current.id, ["settings": AnyEncodable(settings)]) }
  }
}

extension KitRow where Leading == KitIcon {
  /** "What it does": a field at the end of a row. */
  init(title: String, symbol: String = "briefcase", @ViewBuilder trailing: () -> Trailing) {
    self.init(symbol, title, trailing: trailing)
  }
}

/** Knowledge: what it remembers, what it can use and what it keeps up with. */
struct AgentKnowledgePage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var watching: WatchingInfo?

  private var current: Agent { store.agent(agent.id) ?? agent }

  var body: some View {
    let counts = AgentCounts(store, current)
    KitPage("Knowledge") {
      KitCard {
        AgentLink(symbol: "brain", title: "Memory", value: counts.notesText, id: "knows-memory") { AgentMemoryPage(agent: current) }
        AgentLink(symbol: "powerplug", title: "Apps and skills", value: counts.usable > 0 ? "\(counts.usable)" : "", id: "knows-apps") { AgentAppsPage(agent: current) }
        AgentLink(symbol: "folder", title: "Files", id: "knows-files") { AgentLibraryPage(agent: current) }
        if store.features.routines {
          AgentLink(symbol: "calendar.badge.clock", title: "Routines", value: counts.routines > 0 ? "\(counts.routines)" : "", id: "knows-routines") { RoutinesView(agent: current) }
        }
        AgentLink(symbol: "eye", title: "Watching", value: AgentLine.watching(watching), id: "knows-watching") { AgentWatchingPage(agent: current) }
      }
    }
    .task {
      await AgentShortList.reload(store, current)
      watching = await store.watchingInfo(agent.id)
    }
  }
}

/** Computers: where it runs, the screen it works on, and which of your own computers it may use. */
struct AgentComputersPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var sharedId: String?
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var myDevices: [AgentNode] { store.nodes.filter { $0.mine == true } }

  var body: some View {
    let computer = store.computers.first { $0.id == current.computerId }
    let row = AgentLine.window(agent: current, computer: computer, sharedId: sharedId)
    let runs = AgentLine.runsOn(current, sharedId: sharedId, computers: store.computers, nodes: store.nodes)
    KitPage("Computers", spacing: 20) {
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

/** Notifications: whether it tells you, and whether it checks in on its own. */
struct AgentNotificationsPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }

  var body: some View {
    KitPage("Notifications") {
      KitCard {
        KitSwitch("bell", "Notifications", sub: "When it finishes or needs you", isOn: AgentNotify.binding(store, current, action))
          .disabled(action.busy).accessibilityIdentifier("agent-notifications")
        if store.features.background {
          AgentLink(symbol: "moon", title: "Background checks", id: "all-background-checks") { BackgroundView(agent: current) }
        }
      }
      AgentError(text: action.error)
    }
  }
}
