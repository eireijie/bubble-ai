import SwiftUI

/**
 * What an agent thinks with, loaded once for a page: its models, and saving the model, effort, speed
 * and the app's own settings. The profile and Thinking share it.
 */
@MainActor @Observable
final class AgentThink {
  private(set) var info: AgentModels?
  private(set) var loaded = false
  private(set) var loadError: String?
  let action = FormAction()
  /** shows a tapped effort before the hub answers */
  private(set) var pending: String?

  /** What changes the list: a move, another app, another connection. */
  static func key(_ a: Agent) -> String { "\(a.harness)|\(a.settings?.connectionId ?? "")|\(a.nodeId ?? "")|\(a.computerId ?? "")" }

  func load(_ store: Store, _ id: String) async {
    do { info = try await store.agentModels(id); loadError = nil }
    catch { loadError = error.localizedDescription }
    loaded = true
  }

  func effort(_ agent: Agent) -> String? { pending ?? AgentModelList.effort(agent, info) }

  func setModel(_ store: Store, _ agent: Agent, _ id: String) {
    guard id != (agent.model ?? "") else { return }
    save(store, agent, AgentModelList.change(agent, info, to: id))
  }

  /** Tapping the effort that's already its own goes back to the usual one. */
  func setEffort(_ store: Store, _ agent: Agent, _ value: String) {
    guard !action.busy else { return }
    let next = value == agent.settings?.effort ? "" : value
    pending = next.isEmpty ? AgentModelList.offered(info, agent.model).usual : next
    save(store, agent, ["settings": AnyEncodable(["effort": AnyEncodable.nullable(next)])])
  }

  func setFast(_ store: Store, _ agent: Agent, _ on: Bool) {
    save(store, agent, ["settings": AnyEncodable(["fast": on])])
  }

  func setOption(_ store: Store, _ agent: Agent, _ id: String, _ value: JSONAny) {
    save(store, agent, ["settings": AnyEncodable(["harnessSettings": [id: value]])])
  }

  private func save(_ store: Store, _ agent: Agent, _ fields: Fields) {
    action.run { [self] in
      defer { pending = nil }
      _ = try await store.updateAgent(agent.id, fields)
    }
  }
}

/** Why someone can't change this agent: it runs straight on another person's own device (agentPages.ts heldBy). */
enum AgentHold {
  static func by(_ agent: Agent, _ device: AgentNode?) -> String? {
    guard let device, device.mine != true, device.shared != true, device.ownerId != nil else { return nil }
    if Readiness.runsInVm(agent.harness), agent.settings?.runIn == "computer", agent.computerId != nil { return nil }
    return device.ownerName ?? "Its owner"
  }

  @MainActor static func canEdit(_ store: Store, _ agent: Agent) -> Bool {
    store.canManage && by(agent, store.nodes.first { $0.id == agent.nodeId }) == nil
  }
}

/** The Model row: its name and up-down arrows; a tap opens the menu of every model. */
struct AgentModelRow: View {
  var agent: Agent
  var think: AgentThink
  var canEdit: Bool
  @Binding var open: Bool

  var body: some View {
    let value = think.loaded || agent.model != nil ? AgentModelList.value(agent, think.info) : ""
    let outside = Readiness.runsOutside(agent.harness)
    let row = KitRow("sparkles", "Model", minHeight: 52) { KitValue(value, end: canEdit && !outside ? .menu : .none) }
    if canEdit && !outside {
      Button { open = true } label: { row }
        .buttonStyle(.plain).disabled(think.action.busy)
        .accessibilityElement(children: .combine).accessibilityIdentifier("agent-model")
    } else {
      row.accessibilityElement(children: .combine).accessibilityIdentifier("agent-model")
    }
  }
}

/**
 * Every model the app reports for this agent (the PhoneModels drawing): Automatic, then each line
 * with the newest first and in bold, a check on the one in use, and a search box for long lists.
 */
struct AgentModelMenu: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var think: AgentThink
  /** the most room the menu has on this page */
  var room: CGFloat
  var close: () -> Void
  @State private var query = ""
  @State private var height: CGFloat?

  var body: some View {
    let all = AgentModelList.options(think.info)
    let now = agent.model ?? ""
    // a short list is laid out as it is: the menu itself scrolls when the page is too short for it
    if all.count <= AgentModelList.searchAbove {
      rows(all, now)
    } else {
      VStack(spacing: 0) {
        KitSearch(prompt: "Search models", text: $query).padding(.bottom, 6)
        ScrollViewReader { proxy in
          ScrollView { rows(all, now).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 } }
            .scrollBounceBehavior(.basedOnSize)
            .onAppear {
              // a long list opens at the one in use
              if (AgentModelList.groups(all).flatMap { $0 }.firstIndex { $0.id == now } ?? 0) > 9 { proxy.scrollTo(now, anchor: .center) }
            }
        }
        // the search box stays put while the rows scroll
        .frame(height: min(height ?? CGFloat(all.count + 1) * 44, max(160, room - 52)))
      }
    }
  }

  private func rows(_ all: [ModelOption], _ now: String) -> some View {
    let groups = AgentModelList.groups(AgentModelList.matching(all, query))
    return VStack(spacing: 0) {
      if query.isEmpty {
        row("", "Automatic", nil, false, now.isEmpty)
        // a model picked before that the list doesn't have still shows as itself
        if !now.isEmpty, !all.contains(where: { $0.id == now }) {
          row(now, AgentModelList.friendly(now), think.loaded && !all.isEmpty ? "Not in its list" : nil, false, true)
        }
      }
      ForEach(Array(groups.enumerated()), id: \.offset) { i, group in
        if i > 0 || query.isEmpty { KitMenuLine() }
        ForEach(group) { e in row(e.id, e.name, e.words, e.newest, e.id == now) }
      }
      if groups.isEmpty { note(query.isEmpty ? empty : "No model matches") }
      if let error = think.loadError {
        note(error)
        Button("Try again") { Task { await think.load(store, agent.id) } }
          .font(.system(size: 15, weight: .semibold)).frame(minHeight: 44).buttonStyle(.plain)
      }
    }
    .foregroundStyle(Palette.text)
  }

  private var empty: String {
    if !think.loaded { return "Loading…" }
    if think.loadError != nil { return "No models" }
    let device = store.nodes.first { $0.id == agent.nodeId }
    if agent.nodeId == nil { return "Its models show once it has a computer" }
    if let device, !device.online { return "\(device.name) is offline" }
    return "No models reported yet"
  }

  private func note(_ text: String) -> some View {
    Text(text).font(.system(size: 14)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
      .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 44)
  }

  private func row(_ id: String, _ name: String, _ words: String?, _ bold: Bool, _ picked: Bool) -> some View {
    Button {
      close()
      think.setModel(store, agent, id)
    } label: {
      HStack(spacing: 10) {
        Image(systemName: "checkmark").font(.system(size: 14, weight: .semibold)).foregroundStyle(Palette.accent)
          .frame(width: 18).opacity(picked ? 1 : 0).accessibilityHidden(true)
        Text(name).font(.system(size: 16, weight: bold ? .semibold : .regular)).multilineTextAlignment(.leading)
        Spacer(minLength: 8)
        if let words { Text(words).font(.system(size: 14)).foregroundStyle(Palette.muted).multilineTextAlignment(.trailing) }
      }
      .padding(.horizontal, 12).padding(.vertical, 6).frame(minHeight: 44)
      .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(picked ? Kit.picked : .clear))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(picked ? [.isButton, .isSelected] : .isButton)
    .accessibilityIdentifier(id.isEmpty ? "model-automatic" : "model-\(id)")
    .id(id)
  }
}

/** The model menu dropped over a page, filling the height the page has. */
struct AgentModelDrop: ViewModifier {
  var agent: Agent
  var think: AgentThink
  @Binding var open: Bool
  @State private var room: CGFloat = 600

  func body(content: Content) -> some View {
    content
      .kitDrop(isOpen: $open, insets: EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16), width: 314, label: "Model") {
        AgentModelMenu(agent: agent, think: think, room: room) { open = false }
      }
      // the menu's own padding and insets come off the page's height
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room = $0 - 24 }
  }
}

/** Low, Medium, High… the levels this model really has. */
struct AgentEffortBar: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var think: AgentThink
  var canEdit: Bool
  var track: Color = Kit.card

  var body: some View {
    let efforts = AgentModelList.offered(think.info, agent.model).efforts
    KitSeg(options: efforts.map { ($0, AgentModelList.effortShort($0, many: efforts.count > 5)) },
           selection: Binding(get: { think.effort(agent) ?? "" }, set: { think.setEffort(store, agent, $0) }),
           label: "Effort", track: track)
      .disabled(!canEdit || think.action.busy)
      .accessibilityIdentifier("model-effort")
  }
}
