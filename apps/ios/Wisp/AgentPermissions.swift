import SwiftUI

/**
 * Permissions, as on the desktop: the app's own modes by its own names (else Read only, Can edit files,
 * Full access), one picked; what the agent may do here; and what it asks you first about. A mode its
 * device doesn't allow says why. Each change saves at once.
 */
struct AgentPermissions: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var think = AgentThink()
  /** the computer agents share, so the files line can say which kind it has */
  @State private var sharedId: String?
  @State private var action = FormAction()
  /** shows the tapped mode before the hub answers */
  @State private var pending: String?
  @State private var howTo: String?

  static let askBefore: [(key: String, title: String)] = [
    ("send", "Sending email or messages outside Bubble AI"), ("spend", "Buying or paying for anything"), ("delete", "Deleting files, data or accounts"),
    ("post", "Posting publicly"), ("signup", "Signing up for new accounts or services"), ("share", "Sharing files or private information outside Bubble AI"),
  ]
  /** apps Bubble AI can keep the person's own plugins out of */
  static let ownPluginApps = ["codex", "claude-code", "gemini"]
  static let accessWords: [AgentAccess: String] = [.readOnly: "Looks at files, changes nothing", .edit: "Changes files in its own folder", .full: "Changes any file, runs any command"]

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var device: AgentNode? { store.nodes.first { $0.id == current.nodeId } }
  private var canEdit: Bool { AgentHold.canEdit(store, current) }
  private var app: String { HarnessChoice.label(current.harness) }
  private var modes: [HarnessModeOption] { think.info?.catalog?.modes ?? [] }

  var body: some View {
    KitPage("Permissions", spacing: 22) {
      choices
      AgentError(text: action.error)
      here
      if let why = think.loadError {
        AgentError(text: why)
        KitPill(title: "Try again") { Task { await think.load(store, agent.id) } }.padding(.horizontal, 16)
      }
      asks
    }
    .task(id: AgentThink.key(current)) {
      await think.load(store, agent.id)
      sharedId = (try? await store.computerSettings())?.sharedComputerId
      try? await store.refreshAgentPolicy()
    }
  }

  // MARK: the modes

  @ViewBuilder private var choices: some View {
    let access = AgentAccess.from(current.settings?.access)
    let mode = pending ?? think.info?.catalog?.mode(for: current.settings)?.id
    VStack(spacing: 0) {
      KitCaption(modes.isEmpty ? "Files and commands" : "How \(app) asks")
      if think.loaded {
        KitCard(inset: 16) {
          if modes.isEmpty {
            ForEach(AgentAccess.allCases) { level in
              choice(level.rawValue, level.label, Self.accessWords[level], level, on: (pending ?? access.rawValue) == level.rawValue) {
                save(level.rawValue, ["access": AnyEncodable(level.rawValue)])
              }
            }
          } else {
            ForEach(modes) { m in
              choice(m.id, m.label, m.description, AgentAccess.from(m.access), on: mode == m.id) {
                save(m.id, ["mode": AnyEncodable(m.id), "access": AnyEncodable(m.access)])
              }
            }
          }
        }
      }
      if access == .full, block(.full) == nil {
        Text("It can change anything\(device.map { " on \($0.name)" } ?? "").")
          .font(.system(size: 14)).foregroundStyle(Palette.statusNeeds).padding(.horizontal, 16).padding(.top, 8)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
  }

  private func block(_ level: AgentAccess) -> String? {
    AccessReach.block(level, agent: current, device: device?.name, can: device?.capabilities)
  }

  @ViewBuilder private func choice(_ id: String, _ title: String, _ words: String?, _ level: AgentAccess, on: Bool, pick: @escaping () -> Void) -> some View {
    let why = block(level)
    if canEdit || on {
      VStack(spacing: 0) {
        Button {
          if why != nil { howTo = howTo == id ? nil : id } else if !on { pick() }
        } label: {
          KitRow(title, sub: why ?? words, subColor: why != nil && on ? Palette.statusNeeds : Palette.faint, minHeight: 52, leading: { EmptyView() }) {
            if on { Image(systemName: "checkmark").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.accent) }
          }
          .opacity(why != nil && !on ? 0.6 : 1)
        }
        .buttonStyle(.plain).disabled(!canEdit || action.busy)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("permissions-\(id)")
        if howTo == id, why != nil, let device {
          let how = AccessReach.turnOn(agent: current, device: device.name, can: device.capabilities)
          VStack(alignment: .leading, spacing: 6) {
            Text(how.words).font(.system(size: 14, weight: .semibold)).foregroundStyle(Palette.text)
            if let command = how.command {
              Text(command).font(.system(size: 13, design: .monospaced)).foregroundStyle(Palette.text).textSelection(.enabled)
              Button("Copy") { UIPasteboard.general.string = command }
                .font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text).frame(minHeight: 44).buttonStyle(.plain)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.bottom, how.command == nil ? 14 : 4)
        }
      }
    }
  }

  // MARK: here

  private var here: some View {
    let access = AgentAccess.from(current.settings?.access)
    let computer = store.computers.first { $0.id == current.computerId }
    let reach = AccessReach.files(AccessReach.runs(access, agent: current, device: device?.name, can: device?.capabilities), device: device?.name, computer: computer.map { $0.id == sharedId ? "shared" : $0.kind == "vm" ? "own" : "" }, handle: current.handle)
    return VStack(spacing: 0) {
      KitCaption("What it may do here")
      KitCard {
        if !Readiness.runsOutside(current.harness) {
          KitRow("folder", "Files it can change", value: reach.value, sub: reach.path, end: .none)
        }
        KitSwitch("square.and.pencil", "Change who it is", sub: "Rewrites its own personality", isOn: Binding(get: { current.settings?.soulLocked != true }, set: { on in
          save(nil, ["soulLocked": AnyEncodable(!on)])
        }))
        .disabled(!canEdit || action.busy).accessibilityIdentifier("permissions-soul")
        helpers
        if Self.ownPluginApps.contains(current.harness), device?.mine == true {
          KitSwitch("puzzlepiece", "Use your own \(app) plugins", sub: "They can skip asking you", isOn: Binding(get: { current.settings?.ownPlugins == true }, set: { on in
            save(nil, ["ownPlugins": AnyEncodable(on)])
          }))
          .disabled(!canEdit || action.busy).accessibilityIdentifier("permissions-plugins")
        }
        AgentLink(symbol: "book", title: "Notes it can use", id: "permissions-notes") { AgentNotesAccessPage(agent: current) }
      }
    }
  }

  private var helpers: some View {
    let now = current.settings?.subAgents
    let label = now == true ? "On" : now == false ? "Off" : "Default"
    return Menu {
      ForEach([(nil, "Workspace default"), (true, "On"), (false, "Off")] as [(Bool?, String)], id: \.1) { value, title in
        Button {
          save(nil, ["subAgents": value.map { AnyEncodable($0) } ?? .null])
        } label: {
          if now == value { Label(title, systemImage: "checkmark") } else { Text(title) }
        }
      }
    } label: {
      KitRow("person.2", "Make helpers of its own", value: label, end: canEdit ? .menu : .none)
    }
    .menuOrder(.fixed)
    .disabled(!canEdit || action.busy)
    .accessibilityIdentifier("permissions-helpers")
  }

  // MARK: ask first

  @ViewBuilder private var asks: some View {
    if let policy = store.agentPolicy {
      VStack(spacing: 0) {
        KitCaption(store.isOwner ? "Every agent asks you first before" : "Every agent asks first before (owners change this)")
        KitCard(inset: 16) {
          ForEach(Self.askBefore, id: \.key) { item in
            KitSwitch(nil, item.title, isOn: Binding(get: { policy.askBefore.contains(item.key) }, set: { setAsk(item.key, $0) }))
              .accessibilityIdentifier("ask-\(item.key)")
          }
        }
        .disabled(!store.isOwner || action.busy)
      }
    }
  }

  private func save(_ mode: String?, _ settings: Fields) {
    pending = mode
    action.run {
      defer { pending = nil }
      _ = try await store.updateAgent(current.id, ["settings": AnyEncodable(settings)])
    }
  }

  private func setAsk(_ key: String, _ on: Bool) {
    guard var policy = store.agentPolicy else { return }
    policy.askBefore.removeAll { $0 == key }
    if on { policy.askBefore.append(key) }
    let next = policy
    action.run { try await store.saveAgentPolicy(next) }
  }
}

/** The desktop's rules for a mode a device won't give, and the files each access reaches (agentPages.ts). */
enum AccessReach {
  /** The device turns full access on itself, for every agent or this one, and runs it at "Can edit files" until then. */
  static func block(_ level: AgentAccess, agent: Agent, device: String?, can: DeviceCapabilities?) -> String? {
    let inOwnComputer = Readiness.runsInVm(agent.harness) && agent.settings?.runIn == "computer" && agent.computerId != nil
    let given = can?.fullAccessAgents?.contains { $0.agentId == agent.id && $0.until == "off" } ?? false
    guard level == .full, can?.fullAccess == false, !given, !inOwnComputer, let device else { return nil }
    return "Full access is off on \(device)"
  }

  /** The Permissions row: the mode it really runs in, so not one its computer hasn't given it. */
  static func word(_ agent: Agent, catalog: AgentModels.Catalog?, device: String?, can: DeviceCapabilities?) -> String {
    let mode = catalog?.mode(for: agent.settings)
    let level = AgentAccess.from(mode?.access ?? agent.settings?.access)
    if block(level, agent: agent, device: device, can: can) == nil { return mode?.label ?? level.label }
    let edits = (catalog?.modes ?? []).filter { $0.access == "edit" }
    return (edits.first { $0.id == catalog?.defaultMode } ?? edits.first)?.label ?? AgentAccess.edit.label
  }

  /** What it really works with: full access its computer hasn't given is "Can edit files". */
  static func runs(_ access: AgentAccess, agent: Agent, device: String?, can: DeviceCapabilities?) -> AgentAccess {
    block(access, agent: agent, device: device, can: can) == nil ? access : .edit
  }

  /**
   * How to turn full access on for this agent: a yes at the computer, as on the desktop. A Linux computer often has no
   * Bubble AI window, so it gets the command too. An older one can't be asked for one agent, only for all of them.
   */
  static func turnOn(agent: Agent, device: String, can: DeviceCapabilities?) -> (words: String, command: String?) {
    guard can?.fullAccessAgents != nil else { return ("Run this on \(device) to turn it on:", "bubble-ai node start --allow-full-access") }
    return ("Say yes at your \(device)", can?.platform == "linux" ? "bubble-ai node allow @\(agent.handle)" : nil)
  }

  /** `computer`: "shared", "own" (a computer to itself) or nil */
  static func files(_ access: AgentAccess, device: String?, computer: String?, handle: String) -> (value: String, path: String?) {
    guard let device else { return ("None yet", nil) }
    switch access {
    case .readOnly: return ("Only reads", nil)
    case .full: return (computer == "own" ? "Any file there" : "Any file on \(device)", nil)
    case .edit:
      if computer == "own" { return ("Its computer's files", "~/files") }
      return ("Its own folder", computer == "shared" ? "~/files/\(handle) on the shared computer" : "~/.bubble-ai/agents/\(handle) on \(device)")
    }
  }
}

/** Which notes and folders it can use, and who its own folder is shared with. */
struct AgentNotesAccessPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var memory: AgentMemoryAccess?
  @State private var memoryError: String?

  private var current: Agent { store.agent(agent.id) ?? agent }

  var body: some View {
    KitPage("Notes it can use", spacing: 20) {
      if let memory {
        KitCard(inset: 16) {
          ForEach(memory.rules.sorted { $0.path.lowercased() < $1.path.lowercased() }, id: \.rowId) { rule in ruleRow(rule) }
          KitRow("Its folder is shared with", sub: sharedWith(memory), leading: { EmptyView() }) { EmptyView() }
          KitRow("Personality", sub: current.settings?.soulLocked == true ? "Only people can edit it" : "It can refine it", leading: { EmptyView() }) { EmptyView() }
          KitRow("Instructions", leading: { EmptyView() }) { EmptyView() }
        }
        Text("Share more from Memory.").font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.horizontal, 16)
      } else if let memoryError {
        AgentError(text: memoryError)
        KitPill(title: "Try again") { Task { await load() } }.padding(.horizontal, 16)
      } else {
        ProgressView().frame(maxWidth: .infinity)
      }
    }
    .task { await load() }
  }

  private func ruleRow(_ rule: AgentMemoryRule) -> some View {
    let parts = [AccessText.level(rule.level), via(rule), rule.startup == true ? "loads at startup" : nil].compactMap { $0 }
    return KitRow(AccessText.path(rule.path, agents: store.agents, members: store.members), sub: parts.joined(separator: " · "), leading: { EmptyView() }) { EmptyView() }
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

  private func load() async {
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
