import SwiftUI

/**
 * A new session, before it starts: an empty chat. The first message starts it (same memory, skills and
 * apps, beside whatever else is going) and it becomes that session, here. Refused, your words stay.
 */
struct NewSessionScreen: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agentId: String
  var show: (SessionPlace) -> Void
  @State private var sessionsOpen = false
  @State private var goTo: SessionPlace?
  /** where a row of the message box's + menu leads */
  @State private var plus: PlusRows.Destination?
  @State private var showProfile = false
  @State private var error: String?

  private var agent: Agent? { store.agent(agentId) }
  /** your chat with it, where the session will live */
  private var channel: Channel? { store.channels.first { store.dmAgent($0)?.id == agentId } }

  /** The second short line: who else carries on. */
  static func others(_ n: Int) -> String? {
    switch n {
    case 0: nil
    case 1: "The other one keeps going."
    case 2: "The other two keep going."
    default: "The other \(n) keep going."
    }
  }

  var body: some View {
    VStack(spacing: 0) {
      if let agent {
        GeometryReader { geo in
          ScrollView {
            VStack(spacing: 8) {
              Text("What else should \(agent.name) do?").font(.system(size: 21, weight: .semibold)).foregroundStyle(Palette.text)
              VStack(spacing: 0) {
                Text("Same memory, skills and apps.")
                if let line = Self.others(store.work.going(agentId).count) { Text(line) }
              }
              .font(.system(size: 16)).foregroundStyle(Palette.muted)
              if let error { Text(error).font(.footnote).foregroundStyle(Palette.statusProblemText) }
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 44).padding(.bottom, 40)
            .frame(maxWidth: .infinity, minHeight: geo.size.height)
          }
          .scrollDismissesKeyboard(.interactively)
        }
        if let channel {
          Composer(placeholder: "Message \(agent.name)", channelId: channel.id, thread: "new-session", agentId: agentId, plus: { plus = $0 }, send: { text, files, _, picks in
            show(.thread(try await store.startSession(with: agentId, text: text, fileIds: files, picks: picks, channelId: channel.id)))
          }, models: true)
        }
      } else {
        ContentUnavailableView("This agent was removed", systemImage: "questionmark.circle")
      }
    }
    .toolbar(.hidden, for: .tabBar)
    .toolbar(.hidden, for: .navigationBar)
    .background { ChatWallView(background: store.background(of: channel)) }
    .overWall(store.background(of: channel))
    .safeAreaInset(edge: .top, spacing: 0) {
      if let agent, let channel {
        VStack(spacing: 0) {
          AgentChatHeader(agent: agent, channel: channel, session: "New session", sessionTone: .plain, plays: false, sessionsOpen: $sessionsOpen) { showProfile = true }
          ChatTroubleCard(agent: agent)
        }
      } else {
        TopBar { CircleButton(symbol: "chevron.left", label: "Back") { dismiss() } } center: { EmptyView() } trailing: { EmptyView() }
      }
    }
    // your chat with it is made on first use, for agents you haven't written to yet
    .task {
      guard channel == nil, let agent else { return }
      do { _ = try await store.dm(with: agent); await store.refreshChannels() } catch { self.error = error.localizedDescription }
    }
    .navigationDestination(item: $goTo) { SessionDestination(place: $0) }
    .navigationDestination(isPresented: $showProfile) { if let agent { AgentPage(agent: agent) } }
    .plusDestinations($plus, box: channel.map { PickStore.key(channel: $0.id, thread: "new-session") })
    .kitDrop(isOpen: $sessionsOpen, insets: SessionMenu.insets, width: 300, label: "Sessions") {
      SessionMenuItems(agentId: agentId, channelId: channel?.id ?? "", thread: "new-session") { choice in
        sessionsOpen = false
        switch choice {
        case .session(let s):
          if s.channelId == channel?.id, let root = s.threadId { show(.thread(ThreadRef(channelId: s.channelId, rootId: root))) }
          else { goTo = .of(s) }
        case .new: break
        case .all: goTo = .all(agentId)
        }
      }
    }
  }
}
