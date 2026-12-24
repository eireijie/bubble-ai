import SwiftUI

/**
 * The top of a chat or a session: back, the bubble over a pill with the name and one line about it,
 * and at the right the sessions button (a chat with one agent) or the team's menu.
 */
struct ChatHeader<Face: View, Trailing: View>: View {
  var title: String
  var line: String?
  var tone: ChatTrouble.Tone = .plain
  var label: String
  /** what Show me around points at */
  var tour: String
  var back: () -> Void
  var open: () -> Void
  @ViewBuilder var face: Face
  @ViewBuilder var trailing: Trailing

  var body: some View {
    ZStack(alignment: .top) {
      Button(action: open) {
        VStack(spacing: 5) {
          face
          VStack(spacing: 0) {
            HStack(spacing: 3) {
              Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
              Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold)).foregroundStyle(Palette.faint)
            }
            if let line, !line.isEmpty { Text(line).font(.system(size: 13)).foregroundStyle(color).lineLimit(1) }
          }
          .padding(.horizontal, 16).padding(.vertical, 4)
          .frame(minHeight: 44)
          .glassPill(interactive: false)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 52)
      .accessibilityLabel(label)
      .accessibilityIdentifier("chat-title")
      .tourTarget(tour)
      HStack(alignment: .top) {
        CircleButton(symbol: "chevron.left", label: "Back", id: "chat-back", action: back)
        Spacer(minLength: 0)
        trailing
      }
    }
    .padding(.horizontal, 18)
    .padding(.top, 2)
    .padding(.bottom, 8)
  }

  private var color: Color {
    switch tone {
    case .plain: Palette.muted
    case .working: Palette.accent
    case .needs: Palette.statusNeedsText
    case .problem: Palette.statusProblemText
    }
  }
}

/** The sessions button, with how many are going on. */
struct SessionsButton: View {
  @Environment(Store.self) private var store
  var agentId: String
  @Binding var isOpen: Bool

  var body: some View {
    let n = store.work.going(agentId).count
    Button { isOpen = true } label: {
      CircleLabel(symbol: "square.stack.3d.up")
        .overlay(alignment: .topTrailing) {
          if n > 0 {
            KitCount(n, size: 20).padding(2).background(Capsule().fill(Palette.ground)).offset(x: 7, y: -7)
          }
        }
    }
    .buttonStyle(.press)
    .accessibilityLabel(n == 0 ? "Sessions" : "Sessions, \(n) going on")
    .accessibilityIdentifier("chat-sessions")
  }
}

/** What the sessions button drops down: what's going on, a new one, and all of them. */
struct SessionMenuItems: View {
  @Environment(Store.self) private var store
  var agentId: String
  /** the chat and thread on screen */
  var channelId: String
  var thread: String?
  var choose: (Choice) -> Void

  enum Choice { case session(AgentSession), new, all }

  var body: some View {
    // oldest first, so a row doesn't move under your finger as they work
    let going = store.work.going(agentId).sorted { $0.startedAt < $1.startedAt }
    ForEach(going) { s in
      let here = s.channelId == channelId && s.threadId == thread
      Button { choose(.session(s)) } label: {
        HStack(spacing: 12) {
          VStack(alignment: .leading, spacing: 1) {
            Text(s.name).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
            Text(s.line).font(.system(size: 14)).foregroundStyle(s.lineColor).lineLimit(1)
          }
          Spacer(minLength: 0)
          if here { Image(systemName: "checkmark").font(.system(size: 14, weight: .semibold)).foregroundStyle(Palette.text).accessibilityHidden(true) }
        }
        .padding(.horizontal, 12).padding(.vertical, 7)
        .frame(minHeight: 52)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(here ? Palette.text.opacity(0.08) : .clear))
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityAddTraits(here ? .isSelected : [])
    }
    if !going.isEmpty { KitMenuLine() }
    KitMenuRow("plus", "New session") { choose(.new) }
    KitMenuRow("square.stack.3d.up", "All sessions") { choose(.all) }
  }
}

/** The header of a chat with one agent: its bubble, and what stands in the way or what it's on here. */
struct AgentChatHeader: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agent: Agent
  var channel: Channel
  /** a session's own name under the agent's, in place of what it's doing */
  var session: String? = nil
  /** that session's thread; none for the chat itself */
  var thread: String? = nil
  /** the colour of that name */
  var sessionTone: ChatTrouble.Tone = .working
  /** the chat its bubble plays its reactions in; none in a session */
  var plays: Bool = true
  @Binding var sessionsOpen: Bool
  var open: () -> Void

  private var hereWorking: Bool {
    if session != nil && thread == nil { return false }
    return store.runPlaces.contains { $0.agentId == agent.id && $0.channelId == channel.id && $0.threadId == thread }
      || store.work.one(channel.id, thread: thread, agent: agent.id)?.working == true
  }

  var body: some View {
    let current = store.agent(agent.id) ?? agent
    let trouble = store.trouble(current)
    let (line, tone) = session.map { ($0, sessionTone) } ?? Self.line(trouble, store.work.one(channel.id, thread: nil, agent: agent.id))
    let away = trouble?.away == true
    ChatHeader(title: current.name, line: line, tone: tone, label: "\(current.name)\(line.map { ", \($0)" } ?? ""), open profile", tour: "agent-pill", back: { dismiss() }, open: open) {
      // busy with something else: here it keeps still, so one session's work never shows in another
      if away {
        AwayBubble(agent: current, size: 56)
      } else if current.status == .busy && !hereWorking {
        AgentFace(agent: current, size: 56)
      } else {
        AgentAvatar(agent: current, size: 56, showStatus: false, chat: plays ? channel.id : nil, spot: RunSpot(channelId: channel.id, threadId: thread))
      }
    } trailing: {
      if store.role != "guest" { SessionsButton(agentId: agent.id, isOpen: $sessionsOpen) }
      else { Color.clear.frame(width: 44, height: 44) }
    }
  }

  /** The desktop's order: it can't be reached, waits on you or is in trouble; then this chat's work; then setup. */
  static func line(_ trouble: ChatTrouble?, _ s: AgentSession?) -> (String?, ChatTrouble.Tone) {
    if let trouble, trouble.first { return (trouble.line, trouble.tone) }
    switch s?.state {
    case "waiting": return ("Needs you", .needs)
    case "paused": return ("Paused", .plain)
    case "working": return (s?.line, .working)
    default: break
    }
    return (trouble?.line, trouble?.tone ?? .plain)
  }
}

/** "Atlas is working" under a team's name. */
enum TeamLine {
  static func of(_ names: [String]) -> String? {
    switch names.count {
    case 0: nil
    case 1: "\(names[0]) is working"
    case 2: "\(names[0]) and \(names[1]) are working"
    default: "\(names.count) agents are working"
    }
  }
}

/**
 * An agent's bubble at rest, for lists, cards and the Vault's map: you see who it is, and how it's
 * doing is said in words there. One that can't be reached is grey and sad, as everywhere.
 */
struct AgentFace: View {
  @Environment(Store.self) private var store
  var agent: Agent?
  var size: CGFloat

  var body: some View {
    let now = agent.flatMap { store.agent($0.id) } ?? agent
    Group {
      if let now, ChatLine.away(now, store: store) { AwayBubble(agent: now, size: size) }
      else { GhostView(look: now?.settings?.appearance, seed: now?.handle ?? "agent", size: size, animate: false) }
    }
    .accessibilityHidden(true)
  }
}
