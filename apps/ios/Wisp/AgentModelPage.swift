import SwiftUI

/**
 * Setup (board "A on iPhone", 2026-12-28): how it runs, a row each. The model, effort and speed change right
 * here; everything with more to it says what it's set to and opens its page. All of it is what the app reports
 * where the agent runs; what it hasn't said isn't shown.
 */
struct AgentSetupTab: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var think = AgentThink()
  /** the computer agents share, and whether that's known yet: nothing is claimed before it is */
  @State private var sharedId: String?
  @State private var placed = false
  @State private var watching: WatchingInfo?

  private var canEdit: Bool { AgentHold.canEdit(store, agent) }
  private var outside: Bool { Readiness.runsOutside(agent.harness) }
  private var app: String { HarnessChoice.label(agent.harness) }
  private var device: AgentNode? { store.nodes.first { $0.id == agent.nodeId } }

  var body: some View {
    AgentTabScroll(spacing: 18) {
      VStack(spacing: 0) {
        if canEdit && !outside {
          rows
          unknown
        } else {
          KitCard {
            KitRow("sparkles", "Model", value: think.loaded || agent.model != nil ? AgentModelList.value(agent, think.info) : "", end: .none)
            if !outside, !AgentModelList.offered(think.info, agent.model).efforts.isEmpty {
              KitRow("gauge.with.dots.needle.50percent", "Effort", value: think.effort(agent).map(AgentModelList.effortFull) ?? "Automatic", end: .none)
            }
            runsOn
          }
        }
        AgentError(text: think.action.error)
      }
      KitCard {
        AgentLink(symbol: device?.capabilities?.platform == "darwin" ? "laptopcomputer" : "desktopcomputer", title: "Computer", value: placed ? works : "", id: "setup-computer") { AgentComputersPage(agent: agent) }
        AgentLink(symbol: "checkmark.shield", title: "Permissions", value: think.loaded ? AccessReach.word(agent, catalog: think.info?.catalog, device: device?.name, can: device?.capabilities) : "", id: "setup-permissions") { AgentPermissions(agent: agent) }
      }
      KitCard {
        AgentLink(symbol: "puzzlepiece.extension", title: "Apps and skills", value: on == 0 ? "None" : "\(on) on", id: "setup-apps") { AgentAppsPage(agent: agent) }
        AgentLink(symbol: "clock", title: "Routines", value: AgentLine.byItself(store.routines.filter { $0.agentId == agent.id }, checks: watching?.checksIn == true), id: "setup-routines") { RoutinesView(agent: agent, onProfile: true) }
        AgentLink(symbol: "book", title: "Memory", value: notes == 0 ? "None yet" : "\(notes) \(notes == 1 ? "note" : "notes")", id: "setup-memory") { AgentMemoryPage(agent: agent, onProfile: true) }
      }
    }
    .task(id: AgentThink.key(agent)) { await think.load(store, agent.id) }
    .task(id: agent.computerId) {
      sharedId = (try? await store.computerSettings())?.sharedComputerId
      placed = true
    }
    .task(id: store.backgroundVersion) { watching = await store.watchingInfo(agent.id) ?? watching }
    .task { if store.features.apple && store.apple == nil { await store.refreshApple() } }
  }

  private var works: String {
    AgentLine.worksOn(agent, computer: store.computers.first { $0.id == agent.computerId }, sharedId: sharedId, device: device)
  }

  private var notes: Int { store.notes.filter { AgentLine.ownNote(agent.id, $0.path) }.count }

  /** how many apps and skills are on for it, as their page's switches show them */
  private var on: Int {
    let apple = store.features.apple && store.apple.map { $0.on != false && $0.settings.allows(agent.id) } == true
    return store.skills.filter { $0.has(agent.id) }.count + store.connectors.filter { $0.has(agent.id) }.count + (apple ? 1 : 0)
  }

  /** the app it runs on: joined from outside, it's only said */
  @ViewBuilder private var runsOn: some View {
    if outside {
      KitRow("apple.terminal", "Runs on", value: app, end: .none)
    } else {
      AgentLink(symbol: "apple.terminal", title: "Runs on", value: app, id: "agent-harness") { AgentAppPage(agent: agent, think: think) }
    }
  }

  @ViewBuilder private var rows: some View {
    let offer = AgentModelList.offered(think.info, agent.model)
    let mine = agent.settings?.effort.flatMap { offer.efforts.contains($0) ? $0 : nil }
    KitCard {
      AgentLink(symbol: "sparkles", title: "Model", value: AgentModelList.set(agent, think.info, loaded: think.loaded), id: "agent-model") {
        AgentModelsPage(agent: agent, think: think)
      }
      if offer.efforts.count > 1 {
        Menu {
          Picker("Effort", selection: Binding(get: { mine ?? "" }, set: { think.setEffort(store, agent, $0) })) {
            Text(offer.usual.map { "Automatic · \(AgentModelList.effortFull($0))" } ?? "Automatic").tag("")
            ForEach(offer.efforts, id: \.self) { Text(AgentModelList.effortFull($0)).tag($0) }
          }
          .pickerStyle(.inline).labelsHidden()
        } label: {
          KitRow("gauge.with.dots.needle.50percent", "Effort", value: mine.map(AgentModelList.effortFull) ?? offer.usual.map { "Automatic · \(AgentModelList.effortFull($0))" } ?? "Automatic", end: .menu)
        }
        .buttonStyle(.plain).disabled(think.action.busy)
        .accessibilityIdentifier("agent-effort")
      }
      if let fast = offer.model?.fast {
        KitSwitch("bolt", "Fast mode", sub: AgentModelList.fastWords(fast.description), isOn: Binding(get: { agent.settings?.fast == true }, set: { think.setFast(store, agent, $0) }))
          .disabled(think.action.busy).accessibilityIdentifier("model-fast")
      }
      runsOn
    }
  }

  /** its own effort isn't one this model has */
  @ViewBuilder private var unknown: some View {
    let offer = AgentModelList.offered(think.info, agent.model)
    if let mine = agent.settings?.effort, !mine.isEmpty, !offer.efforts.isEmpty, !offer.efforts.contains(mine) {
      note("\(offer.model.map(AgentModelList.name(of:)) ?? "This model") has no \(AgentModelList.effortFull(mine)), so it uses its usual one.")
    }
  }

  private func note(_ text: String) -> some View {
    Text(text).font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.horizontal, 16).padding(.top, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/** The models, on a page of their own; picking one goes back. */
struct AgentModelsPage: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agent: Agent
  var think: AgentThink

  var body: some View {
    KitPage("Model") {
      AgentModelRows(agent: store.agent(agent.id) ?? agent, think: think, cards: true) { dismiss() }
      AgentError(text: think.action.error)
    }
  }
}

/** Runs on: which app, and that app's own settings, as it reports them. */
struct AgentAppPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var think: AgentThink
  @State private var run = RunInfo()

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var canEdit: Bool { AgentHold.canEdit(store, current) }

  var body: some View {
    let app = HarnessChoice.label(current.harness)
    let options = think.info?.catalog?.options ?? []
    let quick = options.filter { $0.id == "alwaysThinkingEnabled" }
    let rest = options.filter { $0.id != "alwaysThinkingEnabled" }
    KitPage("Runs on", spacing: 20) {
      if canEdit { HarnessChoices(agent: current, info: run) } else { KitCard { KitRow("apple.terminal", app, end: .none) } }
      KitCard {
        ForEach(quick) { row($0, icons: true) }
        KitRow("slider.horizontal.3", "Everything else in \(app)", sub: AgentLine.ownSettings(current.harness), minHeight: 62) { EmptyView() }
          .accessibilityElement(children: .combine).accessibilityIdentifier("agent-app")
      }
      if !rest.isEmpty {
        VStack(spacing: 0) {
          KitCaption("More in \(app)")
          // rows get icons only when every one of them has its own
          let drawn = rest.allSatisfy { AgentOptionWords.icon($0.id) != nil }
          KitCard(inset: drawn ? 50 : 16) { ForEach(rest) { row($0, icons: drawn) } }
        }
      }
      AgentError(text: think.action.error)
    }
    // another app has its own settings
    .task(id: AgentThink.key(current)) {
      await think.load(store, agent.id)
      if let dm = AgentNotify.chat(store, agent.id) { await run.load(store, agent: current, channel: dm.id, thread: nil) }
    }
  }

  private func row(_ option: HarnessOptionItem, icons: Bool) -> some View {
    AgentOptionRow(option: option, value: current.settings?.harnessSettings?[option.id], icon: icons ? AgentOptionWords.icon(option.id) : nil,
                   canEdit: canEdit) { think.setOption(store, current, option.id, $0) }
      .disabled(think.action.busy)
  }
}

/** Plainer words and line icons for the app's own settings (AgentThinking.tsx). */
enum AgentOptionWords {
  static func title(_ o: HarnessOptionItem) -> String { o.id == "alwaysThinkingEnabled" ? "Think before every answer" : o.label }
  /** these names already say it */
  static func sub(_ o: HarnessOptionItem) -> String? { ["alwaysThinkingEnabled", "outputStyle", "includeCoAuthoredBy"].contains(o.id) ? nil : o.description }

  static func icon(_ id: String) -> String? {
    switch id {
    case "alwaysThinkingEnabled": "hourglass"
    case "outputStyle": "pencil.line"
    case "autoCompactEnabled": "arrow.down.right.and.arrow.up.left"
    case "includeCoAuthoredBy": "person.line.dotted.person"
    case "model_verbosity": "text.alignleft"
    case "model_reasoning_summary": "list.bullet.indent"
    case "web_search": "globe"
    case "sandbox_workspace_write.network_access": "wifi"
    case "hide_agent_reasoning": "eye.slash"
    case "shell_environment_policy.inherit": "apple.terminal"
    default: nil
    }
  }

  /** A value in words, for someone who can't change it. */
  static func word(_ o: HarnessOptionItem, _ value: JSONAny?) -> String {
    guard let v = value ?? o.default else { return "Default" }
    if case .bool(let on) = v { return on ? "On" : "Off" }
    let text = v.settingText ?? "Default"
    return o.choices?.first { $0.value == text }?.label ?? text
  }
}

/** One of the app's own settings: a switch, a menu, or a box to type in. */
struct AgentOptionRow: View {
  var option: HarnessOptionItem
  var value: JSONAny?
  var icon: String?
  var canEdit: Bool
  var onSet: (JSONAny) -> Void
  @State private var draft = ""
  @FocusState private var focused: Bool

  private var shown: String { (value ?? option.default)?.settingText ?? "" }

  var body: some View {
    let title = AgentOptionWords.title(option)
    let sub = AgentOptionWords.sub(option)
    if !canEdit {
      face(title, sub) { KitValue(AgentOptionWords.word(option, value), end: .none) }
    } else if option.type == "bool" {
      KitSwitch(icon, title, sub: sub, isOn: Binding(get: { (value ?? option.default) == .bool(true) }, set: { onSet(.bool($0)) }))
        .accessibilityIdentifier("setting-\(option.id)")
    } else if option.type == "enum" {
      Menu {
        ForEach(option.choices ?? [], id: \.value) { c in
          Button { onSet(.string(c.value)) } label: {
            if c.value == shown { Label(c.label ?? c.value, systemImage: "checkmark") } else { Text(c.label ?? c.value) }
          }
        }
      } label: {
        face(title, sub) { KitValue(AgentOptionWords.word(option, value), end: .menu) }
      }
      .menuOrder(.fixed)
      .accessibilityIdentifier("setting-\(option.id)")
    } else {
      face(title, sub) {
        TextField("Default", text: $draft)
          .multilineTextAlignment(.trailing).font(.system(size: 16)).foregroundStyle(Palette.muted)
          .keyboardType(option.type == "number" ? .numbersAndPunctuation : .default)
          .textInputAutocapitalization(.never).autocorrectionDisabled()
          .frame(maxWidth: option.type == "number" ? 90 : 160, minHeight: 44)
          .focused($focused).submitLabel(.done).onSubmit(save)
          .accessibilityLabel(title).accessibilityIdentifier("setting-\(option.id)")
      }
      .onAppear { draft = shown }
      .onChange(of: shown) { _, new in draft = new }
      .onChange(of: focused) { _, on in if !on { save() } }
    }
  }

  @ViewBuilder private func face<T: View>(_ title: String, _ sub: String?, @ViewBuilder _ end: () -> T) -> some View {
    if let icon { KitRow(icon, title, sub: sub, trailing: end) }
    else { KitRow(title, sub: sub, leading: { EmptyView() }, trailing: end) }
  }

  private func save() {
    let t = draft.trimmingCharacters(in: .whitespaces)
    guard t != shown, !t.isEmpty else { draft = shown; return }
    if option.type == "number" {
      guard let n = Double(t), n.isFinite else { draft = shown; return }
      onSet(.number(n))
    } else {
      onSet(.string(t))
    }
  }
}

/** A model id typed by hand, for one the list doesn't have, and putting everything back to the app's own. */
struct AgentTypeModelPage: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agent: Agent
  var think: AgentThink
  @State private var id = ""
  @State private var loaded = false
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }

  var body: some View {
    KitPage("Model", spacing: 22) {
      VStack(spacing: 0) {
        KitCaption("Its exact name")
        KitCard(inset: 16) {
          TextField(current.harness == "codex" ? "gpt-6.1-sol" : "claude-opus-5-5", text: $id)
            .font(.system(size: 16)).textInputAutocapitalization(.never).autocorrectionDisabled()
            .padding(.horizontal, 16).frame(minHeight: 52)
            .accessibilityLabel("The model's exact name").accessibilityIdentifier("model-id")
        }
      }
      KitPill(title: "Save", main: true, grow: true) {
        action.run {
          _ = try await store.updateAgent(current.id, AgentModelList.change(current, think.info, to: id.trimmed))
          dismiss()
        }
      }
      .disabled(action.busy || id.trimmed.isEmpty || id.count > 200)
      .accessibilityIdentifier("model-save")
      KitCard(inset: 16) {
        Button {
          action.run {
            _ = try await store.updateAgent(current.id, ["model": AnyEncodable.null, "settings": AnyEncodable(["effort": AnyEncodable.null, "fast": AnyEncodable(false)])])
            dismiss()
          }
        } label: { KitRow("arrow.uturn.backward", "Reset to default") { EmptyView() } }
          .buttonStyle(.plain).disabled(action.busy).accessibilityIdentifier("model-reset")
      }
      AgentError(text: action.error)
    }
    .onAppear {
      guard !loaded else { return }
      id = current.model ?? ""; loaded = true
    }
  }
}
