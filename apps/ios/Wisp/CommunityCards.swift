import SwiftUI

/** What a tool may do with notes: only what it asked for. Without `set` (not an owner) it just says On or Off. */
struct CommunityCanCard: View {
  var title: String
  var asks: [ModCapability]
  var grants: [ModCapability]
  var set: ((ModCapability, Bool) -> Void)?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      KitCaption(title)
      KitCard {
        ForEach(asks, id: \.self) { cap in
          if let set {
            KitSwitch(cap.symbol, cap.words, isOn: Binding(get: { grants.contains(cap) }, set: { set(cap, $0) }))
          } else {
            KitRow(cap.symbol, cap.words, value: grants.contains(cap) ? "On" : "Off", end: .none)
          }
        }
      }
    }
  }
}

/** Who may use a tool: a switch for each agent, or the names alone for people who can't change it. */
struct CommunityWhoCard: View {
  @Environment(Store.self) private var store
  var ids: [String]
  var set: ((String, Bool) -> Void)?

  private var shown: [Agent] {
    (set == nil ? store.agents.filter { ids.contains($0.id) } : store.agents)
      .sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
  }

  var body: some View {
    if !shown.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        KitCaption("Who can use it")
        KitCard(inset: 58) {
          ForEach(shown) { agent in
            if let set {
              Toggle(isOn: Binding(get: { ids.contains(agent.id) }, set: { set(agent.id, $0) })) { face(agent) }
                .tint(Kit.on)
                .accessibilityLabel(agent.name)
                .padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: 53)
            } else {
              face(agent).padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: 53).frame(maxWidth: .infinity, alignment: .leading)
            }
          }
        }
      }
    }
  }

  private func face(_ agent: Agent) -> some View {
    HStack(spacing: 14) {
      AgentFace(agent: agent, size: 28).accessibilityHidden(true)
      Text(agent.name).font(.system(size: 16)).foregroundStyle(Palette.text)
    }
  }
}
