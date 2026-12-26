import SwiftUI

/**
 * Permissions (agent-Permissions.dc.html): what an agent may do with files and commands on its
 * device (Read, Edit, Full access), what it asks you before doing (the organization's list), and,
 * read-only, which memory folders it can use and who its own folder is shared with.
 */
struct AgentPermissions: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var access = AgentAccess.edit
  @State private var loaded = false
  @State private var memory: AgentMemoryAccess?
  @State private var memoryError: String?
  @State private var action = FormAction()
  /** its harness's own modes and settings, as its device reports them */
  @State private var catalog: AgentModels.Catalog?
  @State private var pendingMode: String?

  static let askBefore: [(key: String, title: String)] = [
    ("send", "Sending email or messages outside Bubble AI"), ("spend", "Buying or paying for anything"), ("delete", "Deleting files, data or accounts"),
    ("post", "Posting publicly"), ("signup", "Signing up for new accounts or services"), ("share", "Sharing files or private information outside Bubble AI"),
  ]

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var saved: AgentAccess { AgentAccess.from(current.settings?.access) }
  private var device: AgentNode? { store.nodes.first { $0.id == current.nodeId } }

  var body: some View {
    AgentFrame(title: "Permissions", subtitle: current.name) {
      CardCaption("On its device")
      if let modes = catalog?.modes, !modes.isEmpty {
        // its harness's own modes (Claude Code's Plan, Accept edits…) stand in for the three levels
        let mode = pendingMode.flatMap { id in modes.first { $0.id == id } } ?? catalog?.mode(for: current.settings)
        CardGroup {
          PickerRow(title: "Mode", subtitle: mode?.description, options: modes.map { ($0.id, $0.label) }, selection: Binding(get: { mode?.id ?? "" }, set: { chooseMode($0) }), id: "permissions-mode")
        }.disabled(!store.canManage || action.busy)
      } else {
        Segments(options: AgentAccess.allCases.map { ($0, AgentLine.accessChip($0)) }, selection: Binding(get: { access }, set: { choose($0) }), id: "permissions-access")
          .disabled(!store.canManage || action.busy)
        CardCaption(access == .full ? "Full access lets it change anything on the computer." : "\(access.label). \(access.body)")
      }
      CardCaption(access.scope(name: current.name, handle: current.handle, device: device?.name))
      if access == .full {
        AgentCard {
          Label("The agent can run any command as the device's user. Someone at the device has to allow it first: Bubble AI icon, Allow Full Access on This Computer. Until then it runs with edit access.", systemImage: "exclamationmark.shield")
            .font(.system(size: 13)).foregroundStyle(Palette.red)
        }
      }
      AgentError(text: action.error)

      if let options = catalog?.options, !options.isEmpty {
        CardCaption("\(HarnessChoice.label(current.harness)) settings")
        CardGroup {
          ForEach(options) { option in
            HarnessOptionRow(option: option, value: current.settings?.harnessSettings?[option.id], disabled: !store.canManage || action.busy) { setSetting(option.id, $0) }
          }
        }
        CardCaption("Only for @\(current.handle).")
      }

      CardCaption("Ask me before")
      if let policy = store.agentPolicy {
        CardGroup {
          ForEach(Self.askBefore, id: \.key) { item in
            SwitchRow(title: item.title, isOn: Binding(get: { policy.askBefore.contains(item.key) }, set: { setAsk(item.key, $0) }), id: "ask-\(item.key)")
          }
        }.disabled(!store.isOwner || action.busy)
        CardCaption(store.isOwner ? "For every agent here. Asks show up in your Inbox." : "Only owners can change these.")
      } else {
        AgentCard { Text("Asks show up in your Inbox and as a card in chat.").font(.system(size: 15)).foregroundStyle(Palette.muted) }
      }

      CardCaption("In memory")
      if let memory {
        let rules = memory.rules.sorted { $0.path.lowercased() < $1.path.lowercased() }
        CardGroup {
          ForEach(rules, id: \.rowId) { rule in ruleRow(rule) }
          RowLabel(title: "Its folder is shared with", subtitle: sharedWith(memory), chevron: false)
          RowLabel(title: "Personality", subtitle: current.settings?.soulLocked == true ? "Locked: only people can edit it" : "It can refine its own personality", chevron: false)
          RowLabel(title: "Instructions", chevron: false)
        }
        CardCaption("Folders and notes it can use. Share more from Memory.")
      } else if let memoryError {
        AgentError(text: memoryError)
        PillButton(title: "Try again", kind: .secondary) { Task { await loadMemory() } }
      } else {
        ProgressView().frame(maxWidth: .infinity)
      }
    }
    .task {
      if !loaded { access = saved; loaded = true }
      catalog = try? await store.agentModels(agent.id).catalog
      try? await store.refreshAgentPolicy()
      await loadMemory()
    }
    .onChange(of: current.settings?.access) { old, new in
      // follow a change made elsewhere, unless this screen has its own edit pending
      if access == AgentAccess.from(old) { access = AgentAccess.from(new) }
    }
  }

  private func choose(_ level: AgentAccess) {
    guard level != access else { return }
    let before = access
    access = level
    action.run {
      do { _ = try await store.updateAgent(current.id, ["settings": AnyEncodable(["access": level.rawValue])]) }
      catch { access = before; throw error }
    }
  }

  /** A mode sets the access it counts as; the hub keeps the two together. */
  private func chooseMode(_ id: String) {
    guard !id.isEmpty, id != catalog?.mode(for: current.settings)?.id else { return }
    pendingMode = id
    action.run {
      defer { pendingMode = nil }
      let agent = try await store.updateAgent(current.id, ["settings": AnyEncodable(["mode": id])])
      access = AgentAccess.from(agent.settings?.access)
    }
  }

  private func setSetting(_ id: String, _ value: JSONAny) {
    action.run { _ = try await store.updateAgent(current.id, ["settings": AnyEncodable(["harnessSettings": [id: value]])]) }
  }

  private func setAsk(_ key: String, _ on: Bool) {
    guard var policy = store.agentPolicy else { return }
    policy.askBefore.removeAll { $0 == key }
    if on { policy.askBefore.append(key) }
    let next = policy
    action.run { try await store.saveAgentPolicy(next) }
  }

  private func ruleRow(_ rule: AgentMemoryRule) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(AccessText.path(rule.path, agents: store.agents, members: store.members)).font(.system(size: 15)).foregroundStyle(Palette.text)
      HStack(spacing: 6) {
        Text(AccessText.level(rule.level)).foregroundStyle(rule.level == "none" ? Palette.faint : Palette.muted)
        if let via = via(rule) { Text(via).foregroundStyle(Palette.faint) }
        if rule.startup == true { Label("loads at startup", systemImage: "pin").foregroundStyle(Palette.faint) }
      }.font(.system(size: 13))
    }
    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 18).padding(.vertical, 10)
  }

  private func via(_ rule: AgentMemoryRule) -> String? {
    var text = rule.subject.kind == "agent" ? "" : "via " + AccessText.subject(rule.subject, agents: store.agents, members: store.members)
    if rule.builtin == true { text += (text.isEmpty ? "" : " · ") + "default" }
    else if rule.createdBy?.kind == "agent", let id = rule.createdBy?.id {
      text += (text.isEmpty ? "" : " · ") + "shared by " + AccessText.subject(MemorySubject(kind: "agent", id: id), agents: store.agents, members: store.members)
    }
    return text.isEmpty ? nil : text
  }

  private func sharedWith(_ memory: AgentMemoryAccess) -> String {
    if memory.sharedOut.isEmpty { return "No one else" }
    return memory.sharedOut.map { rule in
      let who = AccessText.subject(rule.subject, agents: store.agents, members: store.members)
      let extra = rule.path == "agents/\(current.id)" ? "" : " " + AccessText.path(rule.path, agents: store.agents, members: store.members)
      return "\(who) (\(AccessText.level(rule.level).lowercased())\(extra))"
    }.joined(separator: ", ")
  }

  private func loadMemory() async {
    do { memory = try await store.agentMemoryAccess(agent.id); memoryError = nil }
    catch { memoryError = error.localizedDescription }
  }
}

/**
 * One of a harness's own settings: a switch for on/off, a menu for a list, a small box for a number
 * or text (saved on Return or leaving it). `value` nil shows the harness's own default.
 */
struct HarnessOptionRow: View {
  var option: HarnessOptionItem
  var value: JSONAny?
  var subtitle: String? = nil
  var disabled = false
  var onSet: (JSONAny) -> Void

  var body: some View {
    let shown = value ?? option.default
    switch option.type {
    case "bool":
      SwitchRow(title: option.label, subtitle: subtitle, isOn: Binding(get: { shown == .bool(true) }, set: { onSet(.bool($0)) }), id: "setting-\(option.id)")
        .disabled(disabled)
    case "enum":
      let choices = (option.choices ?? []).map { ($0.value, $0.label ?? $0.value) }
      PickerRow(title: option.label, subtitle: subtitle, options: (option.default == nil ? [("", "Default")] : []) + choices, selection: Binding(get: { shown?.settingText ?? "" }, set: { if !$0.isEmpty { onSet(.string($0)) } }), id: "setting-\(option.id)")
        .disabled(disabled)
    default:
      HarnessValueRow(option: option, text: shown?.settingText ?? "", subtitle: subtitle, onSet: onSet).disabled(disabled)
    }
  }
}

private struct HarnessValueRow: View {
  var option: HarnessOptionItem
  var text: String
  var subtitle: String?
  var onSet: (JSONAny) -> Void
  @State private var draft = ""
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 2) {
        Text(option.label).font(.system(size: 15)).foregroundStyle(Palette.text)
        if let subtitle { Text(subtitle).font(.system(size: 13)).foregroundStyle(Palette.faint) }
      }
      Spacer(minLength: 8)
      TextField("Default", text: $draft)
        .multilineTextAlignment(.trailing).font(.system(size: 15)).foregroundStyle(Palette.muted)
        .keyboardType(option.type == "number" ? .numbersAndPunctuation : .default)
        .textInputAutocapitalization(.never).autocorrectionDisabled()
        .frame(maxWidth: option.type == "number" ? 90 : 160)
        .focused($focused).submitLabel(.done).onSubmit(save)
        .accessibilityLabel(option.label).accessibilityIdentifier("setting-\(option.id)")
    }
    .padding(.horizontal, 14).frame(minHeight: subtitle == nil ? 48 : 56)
    .onAppear { draft = text }
    .onChange(of: text) { _, new in draft = new }
    .onChange(of: focused) { _, on in if !on { save() } }
  }

  private func save() {
    let t = draft.trimmingCharacters(in: .whitespaces)
    guard t != text, !t.isEmpty else { draft = text; return }
    if option.type == "number" {
      guard let n = Double(t), n.isFinite else { draft = text; return }
      onSet(.number(n))
    } else {
      onSet(.string(t))
    }
  }
}

extension JSONAny {
  /** A setting's value as it reads: text as is, whole numbers without ".0", on/off as true/false. */
  var settingText: String? {
    switch self {
    case .string(let v): v
    case .number(let v): v == v.rounded() && abs(v) < 1e15 ? String(Int(v)) : String(v)
    case .bool(let v): v ? "true" : "false"
    default: nil
    }
  }
}
