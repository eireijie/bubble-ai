import SwiftUI

/**
 * Thinking (the PhoneThinking drawing): the model, how hard it thinks, its faster tier and the app's
 * own settings. All of it is what the app reports where the agent runs; what it hasn't said isn't shown.
 */
struct AgentThinkingPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var think = AgentThink()
  @State private var menu = false
  @State private var more = false
  @State private var typing = false
  @State private var changingApp = false
  @State private var run = RunInfo()

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var canEdit: Bool { AgentHold.canEdit(store, current) }
  private var outside: Bool { Readiness.runsOutside(current.harness) }
  private var app: String { HarnessChoice.label(current.harness) }
  private var dmChannel: Channel? { store.channels.first { $0.isDM && store.dmAgent($0)?.id == current.id } }

  var body: some View {
    KitPage("Thinking", spacing: 22, trailing: {
      if canEdit && !outside {
        CircleButton(symbol: "ellipsis", label: "More", id: "thinking-more") { more = true }
      } else {
        Color.clear.frame(width: 44, height: 44)
      }
    }) {
      KitCard { AgentModelRow(agent: current, think: think, canEdit: canEdit, open: $menu) }
      if !outside { parts }
      AgentError(text: think.action.error)
      if let why = think.loadError {
        AgentError(text: why)
        KitPill(title: "Try again") { Task { await think.load(store, agent.id) } }.padding(.horizontal, 16)
      }
    }
    .kitDrop(isOpen: $more, label: "More") {
      KitMenuRow("character.cursor.ibeam", "Type a model's name") { more = false; typing = true }.accessibilityIdentifier("model-type")
      KitMenuRow("arrow.left.arrow.right", "Change app", chevron: true) { more = false; changingApp = true }.accessibilityIdentifier("agent-harness")
    }
    .modifier(AgentModelDrop(agent: current, think: think, open: $menu))
    .navigationDestination(isPresented: $typing) { AgentTypeModelPage(agent: current, think: think) }
    .navigationDestination(isPresented: $changingApp) {
      HarnessPicker(agent: current, info: run).task { if let dm = dmChannel { await run.load(store, agent: current, channel: dm.id, thread: nil) } }
    }
    .task(id: AgentThink.key(current)) { await think.load(store, agent.id) }
  }

  @ViewBuilder private var parts: some View {
    let offer = AgentModelList.offered(think.info, current.model)
    let options = think.info?.catalog?.options ?? []
    let quick = options.filter { $0.id == "alwaysThinkingEnabled" }
    let rest = options.filter { $0.id != "alwaysThinkingEnabled" }
    let device = store.nodes.first { $0.id == current.nodeId }
    if think.loaded, think.loadError == nil, AgentModelList.options(think.info).isEmpty {
      note(current.nodeId == nil ? "Its models show once it has a computer." : device.map { $0.online ? "\($0.name) hasn't said which models \(app) has." : "\($0.name) is offline." } ?? "No models reported yet.")
    }
    if !offer.efforts.isEmpty {
      VStack(spacing: 0) {
        KitCaption(think.effort(current) == nil ? "Effort: Automatic" : "Effort")
        AgentEffortBar(agent: current, think: think, canEdit: canEdit)
        if let mine = current.settings?.effort, !mine.isEmpty, !offer.efforts.contains(mine) {
          note("\(offer.model.map(AgentModelList.name(of:)) ?? "This model") has no \(AgentLine.effort(mine)), so it uses its usual one.")
        }
      }
    }
    if offer.model?.fast != nil || !quick.isEmpty {
      VStack(spacing: 0) {
        KitCaption("Speed")
        KitCard {
          if let fast = offer.model?.fast {
            KitSwitch("bolt", "Fast mode", sub: AgentModelList.fastWords(fast.description),
                      isOn: Binding(get: { current.settings?.fast == true }, set: { think.setFast(store, current, $0) }))
              .disabled(!canEdit || think.action.busy).accessibilityIdentifier("model-fast")
          }
          ForEach(quick) { optionRow($0, icons: true) }
        }
      }
    }
    if !rest.isEmpty {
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
