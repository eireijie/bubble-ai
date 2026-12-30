import SwiftUI

/** Every team, on the Teams tab of Agents: a tap opens one (and joins it), holding one you're in offers Leave. */
struct TeamsPane: View {
  @Environment(Store.self) private var store
  var open: (Channel) -> Void
  @State private var search = ""
  @State private var filter = BrowseChannels.Filter.all
  @State private var leaving: Channel?
  @State private var action = FormAction()

  var body: some View {
    let list = BrowseChannels.list(store.channels, filter: filter, search: search)
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        KitSearch(prompt: "Search teams", text: $search)
        ChipRow(options: BrowseChannels.Filter.allCases.map(\.label), selection: filter.label) { label in
          filter = BrowseChannels.Filter.allCases.first { $0.label == label } ?? .all
        }
        InlineError(error: action.error)
        if list.isEmpty {
          Text("No teams match.").font(.system(size: 14)).foregroundStyle(Palette.muted)
        } else {
          KitCard(inset: 66) { ForEach(list) { row($0) } }
        }
      }
      .padding(.horizontal, 18).padding(.top, 4).padding(.bottom, 24)
    }
    .scrollDismissesKeyboard(.interactively)
    .bubbleRefresh { await store.refreshChannels() }
    .confirmationDialog("Leave \(leaving?.label ?? "")?", isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }), titleVisibility: .visible, presenting: leaving) { c in
      Button("Leave team", role: .destructive) { action.run { try await store.leaveChannel(c.id) } }
    }
  }

  private func row(_ c: Channel) -> some View {
    let archived = c.archivedAt != nil, joined = c.joined == true
    let members = "\(c.memberCount ?? 0) \(c.memberCount == 1 ? "member" : "members")"
    return Button {
      action.run { open(try await BrowseChannels.enter(c, store: store)) }
    } label: {
      KitRow(c.label, sub: c.topic.isEmpty ? members : "\(members) · \(c.topic)", minHeight: 62) {
        TeamGhosts(agents: c.iconAgents(store.agents), seed: c.name, size: 36, iconFileId: c.settings?.iconFileId)
      } trailing: {
        HStack(spacing: 6) {
          if c.private == true { Image(systemName: "lock").font(.system(size: 12)).foregroundStyle(Palette.faint).accessibilityLabel("Private") }
          Text(archived ? "Read only" : joined ? "Joined" : "Join")
            .font(.system(size: 14, weight: archived || joined ? .regular : .semibold)).foregroundStyle(archived || joined ? Palette.muted : Palette.text)
        }
        .fixedSize()
      }
    }
    .buttonStyle(.plain)
    .disabled(action.busy)
    .accessibilityIdentifier("team-row")
    .contextMenu {
      if joined && !archived && c.name != "general" {
        Button("Leave team", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { leaving = c }
      }
    }
  }
}
