import SwiftUI

/** Where picking a session takes you. */
enum SessionPlace: Hashable {
  /** a chat's own messages */
  case chat(String)
  case thread(ThreadRef)
  /** a new session with this agent, not started yet */
  case new(String)
  /** all of this agent's sessions */
  case all(String)

  static func of(_ s: AgentSession) -> SessionPlace {
    s.threadId.map { .thread(ThreadRef(channelId: s.channelId, rootId: $0)) } ?? .chat(s.channelId)
  }
}

struct SessionDestination: View {
  @Environment(Store.self) private var store
  var place: SessionPlace

  var body: some View {
    switch place {
    case .chat(let id):
      if let channel = store.channels.first(where: { $0.id == id }) { ChannelView(channel: channel) }
      else { ContentUnavailableView("This chat is gone", systemImage: "bubble.left") }
    case .thread(let ref):
      ThreadView(ref: ref)
    case .new(let agentId):
      ThreadView(newSessionWith: agentId)
    case .all(let agentId):
      if let agent = store.agent(agentId) { AgentSessionsPage(agent: agent) }
      else { ContentUnavailableView("This agent was removed", systemImage: "questionmark.circle") }
    }
  }
}

extension AgentSession {
  /** The colour of its line: working, waiting on you, or neither. */
  var lineColor: Color {
    switch state {
    case "working": Palette.accent
    case "waiting", "paused": Palette.statusNeedsText
    case "failed": Palette.statusProblemText
    default: Palette.muted
    }
  }
}

/** Marks a session read while it's on screen, also when more arrives. Draws nothing. */
struct SessionRead: View {
  @Environment(Store.self) private var store
  var channelId: String
  var thread: String?

  var body: some View {
    let s = store.work.one(channelId, thread: thread)
    Color.clear.frame(width: 0, height: 0)
      .onChange(of: s?.unread, initial: true) { if let s, s.unread == true { store.readSession(s) } }
      .accessibilityHidden(true)
  }
}
