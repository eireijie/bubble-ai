import SwiftUI

/**
 * One Marketplace item's page (Background agents, Routines, Teach a task, Tasks board, Desk buddy,
 * Invite people, Remote desktop, Storage): what it is, where it is once added, Add for owners, and
 * Remove (asked first). Apple has its own page, AppleView. Everyone sees what's added.
 */
struct MarketItemPage: View {
  @Environment(Store.self) private var store
  var key: FeatureKey
  @State private var action = FormAction()
  @State private var removing = false

  private var added: Bool { store.features[key] }

  var body: some View {
    MarketScreen(title: key.name, screenId: "item-\(key.rawValue)") {
      MarketItemHead(name: key.name, line: added ? "Added · \(key.section.title)" : "\(key.section.title) · \(key.words)", tile: { LineTile(symbol: key.symbol, size: 56) }) {
        if !added && store.isOwner { GoPill(title: "Add", busy: action.busy) { set(true) }.accessibilityLabel("Add \(key.name)") }
      }
      Text(key.detail).font(.system(size: 15)).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4)
      CardGroup {
        RowLabel(title: added ? "Where" : "Once added", subtitle: key.home, chevron: false)
        if added && key == .storage {
          NavigationLink { StorageView() } label: { RowLabel(title: "Drives and folders") }.buttonStyle(.plain).accessibilityIdentifier("item-storage-open")
        }
      }
      InlineError(error: action.error)
      if added && store.isOwner {
        Button("Remove", role: .destructive) { removing = true }
          .buttonStyle(.pill(.danger)).disabled(action.busy).accessibilityIdentifier("item-remove")
      } else if !store.isOwner {
        MarketNote(text: added ? "Only owners can change this." : "Only owners can add this.")
      }
    }
    .confirmationDialog("Remove \(key.name)?", isPresented: $removing, titleVisibility: .visible) {
      Button("Remove", role: .destructive) { set(false) }
    } message: { Text("\(key.name) goes away for everyone. Your choices come back if you add it again.") }
    .task { await store.refreshFeatures() }
  }

  private func set(_ on: Bool) {
    var next = store.features
    next[key] = on
    action.run { try await store.setFeatures(next) }
  }
}

/** An item page's top: a big tile, the name, one line, and Add at the right (MarketParts' ItemHead). */
struct MarketItemHead<Tile: View, Action: View>: View {
  var name: String
  var line: String
  @ViewBuilder var tile: Tile
  @ViewBuilder var action: Action

  var body: some View {
    HStack(spacing: 14) {
      tile
      VStack(alignment: .leading, spacing: 2) {
        Text(name).font(.system(size: 20, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
        Text(line).font(.system(size: 13.5)).foregroundStyle(Palette.muted).lineLimit(2)
      }
      Spacer(minLength: 8)
      action
    }
    .padding(.horizontal, 2)
  }
}

extension FeatureKey {
  /** where the item shows up once it's added */
  var home: String {
    switch self {
    case .background: "each agent's page, under Background"
    case .routines: "each agent's page, under Routines"
    case .teach: "A chat's + menu, or an agent's computer: Teach a task"
    case .tasks: "Explore, under Tasks"
    case .buddy: "a small bubble on your desktop"
    case .invite: "Settings › Privacy › People"
    case .remoteDesktop: "each device's page"
    case .storage: "Storage's page, here in the Marketplace"
    case .apple: "Every agent can use it now"
    }
  }

  var tint: Color {
    switch self {
    case .background: .purple
    case .routines: .blue
    case .teach: .green
    case .tasks: .pink
    case .buddy: .indigo
    case .invite: .gray
    case .remoteDesktop: .orange
    case .storage: .cyan
    case .apple: .gray
    }
  }
}

/** Settings → Agent defaults (set-AgentDefaults.dc.html): what "Use my defaults" gives a new agent. */
struct AgentDefaultsView: View {
  @Environment(Store.self) private var store
  @State private var harness = "claude-code"
  @State private var model = ""
  @State private var computer = "own-vm"
  @State private var nodeId = ""
  @State private var loaded = false
  @State private var saved = false
  @State private var action = FormAction()

  private var harnesses: [HarnessChoice] { HarnessChoice.all.filter { $0.protocolName != "mcp" } }
  @State private var rules = 0

  var body: some View {
    SettingsPage("Agent defaults", id: "agent-defaults") {
      if loaded && store.agentDefaults == nil {
        CardHint("This Bubble AI doesn't have agent defaults yet. Update Bubble AI on your computer to use them.")
      }
      if !store.isOwner { OwnersOnlyNote() }
      CardLabel("New agents start with")
      CardGroup {
        PickerRow(title: "Harness", options: harnesses.map { ($0.id, $0.label) }, selection: $harness, id: "defaults-harness")
        FieldRow(title: "Model", text: $model, prompt: "Automatic", id: "defaults-model")
        NavigationLink { DefaultModelsView() } label: { RowLabel(title: "Default model per tool", value: "\(harnesses.count) tools") }.accessibilityIdentifier("defaults-models")
      }.disabled(!store.isOwner)
      CardLabel("Computer")
      CardGroup {
        PickerRow(title: "New agents get", subtitle: computer == "own-vm" ? "Open apps and browse the web" : "Chat and their tools only", options: [("own-vm", "Their own computer"), ("none", "No computer")], selection: $computer, id: "defaults-computer")
        if computer == "own-vm" {
          PickerRow(title: "Device", options: [("", "Pick one automatically")] + store.nodes.filter(\.usable).map { ($0.id, $0.name) }, selection: $nodeId, id: "defaults-device")
        }
      }.disabled(!store.isOwner)
      CardLabel("Memory")
      CardGroup {
        NavigationLink { MemoryRulesView() } label: { RowLabel(title: "Memory rules", value: rules > 0 ? "\(rules) \(rules == 1 ? "rule" : "rules")" : nil) }.accessibilityIdentifier("defaults-memory-rules")
      }
      StatusLine(error: action.error, saved: saved ? "Saved. New agents start with these." : nil)
      if store.isOwner {
        Button("Save") {
          action.run {
            try await store.saveAgentDefaults(AgentDefaults(harness: harness, model: model.trimmed.isEmpty ? nil : model.trimmed,
              computer: computer, nodeId: computer == "own-vm" && !nodeId.isEmpty ? nodeId : nil, models: store.agentDefaults?.models))
            saved = true
          }
        }.buttonStyle(.pill(.primary)).disabled(action.busy || model.count > 100 || (loaded && store.agentDefaults == nil)).accessibilityIdentifier("defaults-save")
      }
    }
    .task {
      await store.refreshAgentDefaults()
      try? await store.refreshNodes()
      rules = ((try? await store.connection().get("/api/access/rules")) as [MemoryRule]?)?.count ?? 0
      let d = store.agentDefaults
      harness = d?.harness ?? "claude-code"
      model = d?.model ?? ""
      computer = d?.computer ?? "own-vm"
      nodeId = d?.nodeId ?? ""
      loaded = true
    }
    .onChange(of: harness) { saved = false }
    .onChange(of: model) { saved = false }
    .onChange(of: computer) { saved = false }
    .onChange(of: nodeId) { saved = false }
  }
}

/** One default model for each AI tool (set-DefaultModels.dc.html). */
struct DefaultModelsView: View {
  @Environment(Store.self) private var store
  @State private var models: [String: String] = [:]
  @State private var editing: HarnessChoice?
  @State private var action = FormAction()

  private var harnesses: [HarnessChoice] { HarnessChoice.all.filter { $0.protocolName != "mcp" } }

  var body: some View {
    SettingsPage("Agent defaults", id: "default-models") {
      if !store.isOwner { OwnersOnlyNote() }
      CardGroup {
        ForEach(harnesses) { h in
          FieldRow(title: h.label, text: Binding(get: { models[h.id] ?? "" }, set: { models[h.id] = $0 }), prompt: "Automatic", id: "model-\(h.id)")
        }
      }
      StatusLine(error: action.error)
      if store.isOwner {
        Button("Save") {
          action.run {
            var next = store.agentDefaults ?? AgentDefaults(harness: nil, model: nil, computer: nil, nodeId: nil, models: nil)
            next.models = models.mapValues { $0.trimmed }.filter { !$0.value.isEmpty }
            // a tool whose box was emptied is sent as an empty name so the hub forgets it
            for h in harnesses where (models[h.id] ?? "").trimmed.isEmpty && store.agentDefaults?.models?[h.id] != nil { next.models?[h.id] = "" }
            try await store.saveAgentDefaults(next)
            models = store.agentDefaults?.models ?? [:]
          }
        }.buttonStyle(.pill(.primary)).disabled(action.busy).accessibilityIdentifier("models-save")
      }
    }
    .task { await store.refreshAgentDefaults(); models = store.agentDefaults?.models ?? [:] }
  }
}
