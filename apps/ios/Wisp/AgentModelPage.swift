import SwiftUI

/**
 * Model (a tab of the profile): the card with its effort and fast mode, the models under it, which app it
 * runs on and that app's own settings. All of it is what the app reports where the agent runs; what it
 * hasn't said isn't shown.
 */
struct AgentModelTab: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var think = AgentThink()

  private var canEdit: Bool { AgentHold.canEdit(store, agent) }
  private var outside: Bool { Readiness.runsOutside(agent.harness) }
  private var app: String { HarnessChoice.label(agent.harness) }

  var body: some View {
    AgentTabScroll(spacing: 18) {
      if canEdit && !outside {
        VStack(spacing: 0) {
          AgentModelCard(agent: agent, think: think).background(RoundedRectangle(cornerRadius: Kit.radius, style: .continuous).fill(Kit.card))
          unknown
        }
        AgentModelRows(agent: agent, think: think, short: true).padding(5)
          .background(RoundedRectangle(cornerRadius: Kit.radius, style: .continuous).fill(Kit.card))
      } else {
        KitCard {
          KitRow("sparkles", "Model", value: think.loaded || agent.model != nil ? AgentModelList.value(agent, think.info) : "", end: .none)
          if !outside, !AgentModelList.offered(think.info, agent.model).efforts.isEmpty {
            KitRow("gauge.with.dots.needle.50percent", "Effort", value: think.effort(agent).map(AgentModelList.effortFull) ?? "Automatic", end: .none)
          }
        }
      }
      AgentError(text: think.action.error)
      parts
    }
    .task(id: AgentThink.key(agent)) { await think.load(store, agent.id) }
  }

  /** its own effort isn't one this model has */
  @ViewBuilder private var unknown: some View {
    let offer = AgentModelList.offered(think.info, agent.model)
    if let mine = agent.settings?.effort, !mine.isEmpty, !offer.efforts.isEmpty, !offer.efforts.contains(mine) {
      note("\(offer.model.map(AgentModelList.name(of:)) ?? "This model") has no \(AgentModelList.effortFull(mine)), so it uses its usual one.")
    }
  }

  @ViewBuilder private var parts: some View {
    let options = think.info?.catalog?.options ?? []
    let quick = options.filter { $0.id == "alwaysThinkingEnabled" }
    let rest = options.filter { $0.id != "alwaysThinkingEnabled" }
    KitCard {
      if canEdit && !outside {
        AgentLink(symbol: "apple.terminal", title: "Runs on", value: app, id: "agent-harness") { AgentAppPage(agent: agent) }
      } else {
        KitRow("apple.terminal", "Runs on", value: app, end: .none)
      }
      if !outside {
        ForEach(quick) { optionRow($0, icons: true) }
        KitRow("slider.horizontal.3", "Everything else in \(app)", sub: AgentLine.ownSettings(agent.harness), minHeight: 62) { EmptyView() }
          .accessibilityElement(children: .combine).accessibilityIdentifier("agent-app")
      }
    }
    if !outside, !rest.isEmpty {
      VStack(spacing: 0) {
        KitCaption("More in \(app)")
        // rows get icons only when every one of them has its own
        let drawn = rest.allSatisfy { AgentOptionWords.icon($0.id) != nil }
        KitCard(inset: drawn ? 50 : 16) { ForEach(rest) { optionRow($0, icons: drawn) } }
      }
    }
  }

  private func note(_ text: String) -> some View {
    Text(text).font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.horizontal, 16).padding(.top, 8)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func optionRow(_ option: HarnessOptionItem, icons: Bool) -> some View {
    AgentOptionRow(option: option, value: agent.settings?.harnessSettings?[option.id], icon: icons ? AgentOptionWords.icon(option.id) : nil,
                   canEdit: canEdit) { think.setOption(store, agent, option.id, $0) }
      .disabled(think.action.busy)
  }
}

/** Changing the app it runs on. */
struct AgentAppPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var run = RunInfo()

  var body: some View {
    HarnessPicker(agent: agent, info: run).task {
      if let dm = store.channels.first(where: { $0.isDM && store.dmAgent($0)?.id == agent.id }) { await run.load(store, agent: agent, channel: dm.id, thread: nil) }
    }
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
