import QuickLook
import SwiftUI

struct MessageRow: View {
  @Environment(Store.self) private var store
  @Environment(\.flashedMessage) private var flashed
  var message: Message
  /** the same author a moment ago: no name again */
  var compact: Bool
  /** the last bubble of its group: the avatar sits beside it */
  var last = true
  var replies: Int
  /** the thread this message starts (or would start): any message can have one, a reply too */
  var thread: ThreadRef?
  /** agents working in that thread, or in a sub-thread under it */
  var working: [Agent] = []
  /** the thread whose message bar "Reply" fills (nil: the chat's own) */
  var composerThread: String? = nil
  @Environment(\.messageActions) private var actions
  @ReduceMotion private var reduceMotion
  @State private var toolsOpen = false
  /** how far the message is swiped to the right */
  @State private var dx: CGFloat = 0
  @State private var bubbleBox = FrameBox()
  @State private var columnBox = FrameBox()

  private var tools: [(name: String, line: String)] {
    message.parts.compactMap { if case .toolCall(let n, let line, _) = $0 { (n, line.isEmpty ? n : line) } else { nil } }
  }

  private var remembered: [MessagePart.Remembered] {
    message.parts.compactMap { if case .toolCall(_, _, let r) = $0 { r } else { nil } }
  }

  var body: some View {
    if message.author.id == "system" { systemLine } else { row }
  }

  /** the task a step Bubble AI handed out, if this is one of those */
  private var handedTask: String? {
    message.parts.lazy.compactMap { if case .task(let id) = $0 { id } else { nil } }.first
  }

  /**
   * Bubble AI's own notes ("@scout isn't connected to a device yet") as a quiet line, not a person. A
   * step Bubble AI handed out is a row that opens its own thread.
   */
  @ViewBuilder private var systemLine: some View {
    if let taskId = handedTask {
      HandoffRow(message: message, taskId: taskId, replies: replies, thread: thread ?? ThreadRef(channelId: message.channelId, rootId: message.id), working: working)
    } else if message.parts.contains(where: { if case .status("Schedule") = $0 { true } else { false } }) {
      scheduleRow
    } else {
      plainSystemLine
    }
  }

  /** The message that opens a scheduled run: what the team was asked, and how far it's got. */
  private var scheduleRow: some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: "clock").font(.system(size: 15)).foregroundStyle(Palette.muted)
        .frame(width: 32, height: 32).background(Circle().fill(Palette.badge))
      VStack(alignment: .leading, spacing: 6) {
        Text("Schedule").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
        Text(message.body).font(.system(size: 15)).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true)
        FlowStrip(channelId: message.channelId, threadId: message.id)
        NavigationLink(value: thread ?? ThreadRef(channelId: message.channelId, rootId: message.id)) {
          Text(replies == 0 ? "Open the thread" : replies == 1 ? "1 reply" : "\(replies) replies").font(.system(size: 13)).foregroundStyle(Palette.muted)
        }
        .buttonStyle(.plain)
      }
    }
    .padding(.horizontal, 16).padding(.vertical, 8)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var plainSystemLine: some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      Image(systemName: "info.circle")
      Text(message.parts.compactMap { if case .status(let t) = $0 { t } else if case .notice(let t) = $0 { t } else { nil } }.joined(separator: " ") + message.body.replacingOccurrences(of: "**", with: ""))
    }
    .font(.caption)
    .foregroundStyle(Palette.faint)
    .padding(.horizontal, 16)
    .padding(.leading, 38)
    .padding(.vertical, 6)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var mine: Bool { message.author == Actor(kind: .user, id: store.me?.id ?? "") }
  private var pinned: Bool { store.isPinned(message) }

  /** the agent a chat is with already sits in the title: its messages carry no picture or name */
  private var home: Bool {
    message.author.kind == .agent && store.channels.first { $0.id == message.channelId }.flatMap { store.dmAgent($0) }?.id == message.author.id
  }

  private var isSummary: Bool { message.parts.contains { if case .summary = $0 { true } else { false } } }
  private var hasChange: Bool { message.parts.contains { if case .change = $0 { true } else { false } } }
  private var showsBubble: Bool { message.deletedAt == nil && (!message.body.isEmpty || message.replyTo != nil) && !hasChange && !onlyLink }
  private var links: [LinkPreview] { message.deletedAt == nil && !hasChange ? LinkPreview.find(message.body) : [] }
  /** a message that is only a link shows just its card */
  private var onlyLink: Bool { message.replyTo == nil && links.count == 1 && message.body.trimmingCharacters(in: .whitespacesAndNewlines) == links[0].url }

  private var held: Bool { actions?.held?.message.id == message.id }
  private var hasReactions: Bool { (message.reactions ?? []).contains { !$0.actors.isEmpty } }
  /** a swipe to the right opens this message's thread */
  private var swipeThread: ThreadRef? { message.deletedAt == nil ? thread : nil }

  private var row: some View {
    VStack(spacing: 0) {
    ZStack(alignment: .leading) {
      if swipeThread != nil && dx > 0 { SwipeThreadIcon(dx: dx).padding(.leading, mine ? 0 : -4) }
      HStack(alignment: .bottom, spacing: 8) {
        if mine {
          Spacer(minLength: 56)
        } else if !home {
          Group {
            if last {
              if message.author.kind == .agent { AgentAvatar(agent: store.agent(message.author.id), size: 24, showStatus: false) }
              else { PersonAvatar(name: store.name(of: message.author), size: 24) }
            } else { Color.clear }
          }
          .frame(width: 24, height: 24)
        }
        column
        if !mine { Spacer(minLength: home ? 56 : 40) }
      }
      .offset(x: dx)
    }
      // the agent let the chat go: a quiet line across the chat, not part of the bubble
      if Loops.isClosed(message) { ClosedLine(message: message) }
    }
    .padding(.horizontal, 16)
    .padding(.top, (compact ? 0 : 4) + (hasReactions && showsBubble ? 12 : 0))
    .padding(.bottom, last ? 4 : 1)
    .background {
      if flashed == message.id { Palette.accent.opacity(0.14) }
    }
    .animation(.easeOut(duration: 0.5), value: flashed)
    .contentShape(Rectangle())
    .opacity(held ? 0 : 1)
    .id(message.id)
    .gesture(HoldGesture { hold() })
    .gesture(SwipeRightGesture(changed: swiped, ended: swipeEnded))
    .accessibilityElement(children: .contain)
  }

  /** Opens this message's menu over the chat. */
  private func hold() {
    // a press that turned into a swipe never opens the menu
    guard let actions, dx == 0, message.author.id != "system", message.deletedAt == nil else { return }
    let bubble = showsBubble && bubbleBox.frame != .zero
    actions.held = .init(message: message, frame: bubble ? bubbleBox.frame : columnBox.frame, mine: mine, bubble: bubble, thread: message.deletedAt == nil ? thread : nil, composerThread: composerThread)
  }

  private func swiped(_ raw: CGFloat) {
    guard swipeThread != nil else { return }
    let next = SwipeMath.offset(raw, reduceMotion: reduceMotion)
    if (next >= SwipeMath.arm) != (dx >= SwipeMath.arm) && next >= SwipeMath.arm { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    dx = next
  }

  private func swipeEnded(_ raw: CGFloat, cancelled: Bool) {
    let open = !cancelled && dx >= SwipeMath.arm
    withAnimation(reduceMotion ? Motion.reduced : .spring(response: 0.42, dampingFraction: 0.7)) { dx = 0 }
    if open, let swipeThread { actions?.thread = swipeThread }
  }

  /** What VoiceOver offers on a message: the same things as press and hold. */
  @ViewBuilder private var voiceOverActions: some View {
    if store.canReply(message) { Button("Reply") { store.startReply(message, thread: composerThread) } }
    if let swipeThread { Button("Reply in thread") { actions?.thread = swipeThread } }
    if store.canReact(message) { Button("React…") { hold() } }
    if !message.body.isEmpty { Button("Copy") { UIPasteboard.general.string = message.body } }
    if store.canPin(message) { Button(pinned ? "Unpin" : "Pin to team") { actions?.setPinned(message, !pinned, store: store) } }
    if store.canEdit(message) { Button("Edit") { actions?.editing = message } }
    if store.canDelete(message) { Button("Delete") { actions?.deleting = message } }
  }

  private var column: some View {
    VStack(alignment: mine ? .trailing : .leading, spacing: 3) {
        if !compact && !mine && !home {
          HStack(spacing: 4) {
            Text(store.name(of: message.author)).font(.system(size: 12)).foregroundStyle(Palette.faint)
            if pinned { Image(systemName: "pin.fill").font(.system(size: 9)).foregroundStyle(Palette.faint).accessibilityLabel("Pinned") }
          }
          .padding(.leading, 14)
        } else if mine && pinned {
          Label("Pinned", systemImage: "pin.fill").font(.system(size: 11)).foregroundStyle(Palette.faint).padding(.trailing, 6)
        }
        if !mine && message.deletedAt == nil && Loops.isCheckback(message) { CheckbackLabel(message: message) }
        if message.deletedAt != nil {
          Text("This message was deleted.").font(.system(size: 15)).italic().foregroundStyle(Palette.muted)
            .padding(.horizontal, 13).padding(.vertical, 9)
            .background(BubbleShape(mine: mine, tail: last).fill(Palette.bubble))
        } else if showsBubble {
          Bubble(side: mine ? .mine : .theirs, tail: last) {
            VStack(alignment: .leading, spacing: 6) {
              if let quote = message.replyTo { QuoteBlock(quote: quote, side: mine ? .mine : .theirs, chat: message.conversationId) }
              if isSummary {
                DisclosureGroup("Summary of the conversation") { MarkdownText(message.body, edited: false, selectable: false).padding(.top, 4) }
                  .font(.system(size: 14)).foregroundStyle(Palette.muted)
              } else if !message.body.isEmpty { MessageBody(message: message) }
            }
          }
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { bubbleBox.frame = $0 }
          .accessibilityElement(children: .combine)
          .accessibilityActions { voiceOverActions }
          .overlay(alignment: mine ? .topLeading : .topTrailing) {
            if hasReactions { ReactionBadges(message: message).offset(x: mine ? -12 : 12, y: -16) }
          }
        }
        if !showsBubble && message.deletedAt == nil && hasReactions { ReactionBadges(message: message) }
        ForEach(links) { LinkCard(link: $0) }
        ForEach(Array(message.parts.enumerated()), id: \.offset) { _, part in
          PartView(part: part, message: message)
        }
        if !tools.isEmpty && store.prefs?.toolCalls != "hidden" { toolLine }
        ForEach(Array(remembered.enumerated()), id: \.offset) { _, r in RememberedChip(note: r) }
        if let thread, replies > 0 || !working.isEmpty {
          HStack(spacing: 8) {
            if replies > 0 {
              NavigationLink(value: thread) {
                HStack(spacing: 6) {
                  Image(systemName: "bubble.left").font(.system(size: 12))
                  Text(replies == 1 ? "1 reply" : "\(replies) replies")
                  Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Palette.faint)
                }
                .font(.system(size: 13))
                .foregroundStyle(Palette.text)
                .padding(.horizontal, 12)
                .frame(height: 34)
                .glassPill()
              }
              .buttonStyle(.plain)
            }
            if !working.isEmpty { ThreadWork(agents: working, thread: thread) }
          }
          .padding(.top, 2)
        }
    }
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { columnBox.frame = $0 }
  }

  /** "Ran 4 tools" on a pill; it opens the list of what each one did. */
  private var toolLine: some View {
    let open = toolsOpen || store.prefs?.toolCalls == "expanded"
    return VStack(alignment: .leading, spacing: 6) {
      Button {
        withAnimation(.snappy) { toolsOpen.toggle() }
      } label: {
        HStack(spacing: 6) {
          Image(systemName: "terminal").font(.system(size: 12))
          Text(tools.count == 1 ? tools[0].line : "Ran \(tools.count) tools").lineLimit(1)
          Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).rotationEffect(.degrees(open ? 90 : 0))
        }
        .font(.system(size: 13))
        .foregroundStyle(Palette.muted)
        .padding(.horizontal, 12)
        .frame(height: 32)
        .glassPill()
      }
      .buttonStyle(.plain)
      .accessibilityLabel(tools.count == 1 ? tools[0].line : "Ran \(tools.count) tools")
      .accessibilityHint(open ? "Hides them" : "Shows what each one did")
      if open && tools.count > 1 {
        VStack(alignment: .leading, spacing: 0) {
          Text("Ran \(tools.count) tools").font(.system(size: 13, weight: .medium)).foregroundStyle(Palette.muted).padding(.horizontal, 16).padding(.vertical, 10)
          ForEach(Array(tools.enumerated()), id: \.offset) { _, t in
            Rectangle().fill(Palette.separator).frame(height: 1)
            Text(t.line).font(.system(size: 13)).padding(.horizontal, 16).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading)
          }
        }
        .frame(maxWidth: 340)
        .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
      }
    }
  }
}

/** What an agent saved about someone during its reply, right where it happened: "Remembered · Release is Friday". */
struct RememberedChip: View {
  var note: MessagePart.Remembered

  var body: some View {
    let face = HStack(spacing: 8) {
      Image(systemName: "bookmark").font(.system(size: 12)).foregroundStyle(Palette.muted)
      Text("Remembered").fontWeight(.medium)
      Text("·").foregroundStyle(Palette.faint)
      Text(note.text).foregroundStyle(Palette.muted).lineLimit(1)
      Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(Palette.faint)
    }
    .font(.system(size: 13))
    .foregroundStyle(Palette.text)
    .padding(.horizontal, 12)
    .frame(height: 32)
    .glassPill()
    if let path = note.path {
      NavigationLink { NoteView(path: path) } label: { face }.buttonStyle(.plain).accessibilityHint("Saved to memory. Open it to edit or delete.")
    } else {
      face
    }
  }
}

/** Who's working in a thread (or a sub-thread of it), on the thread's row: "Cy is working in a sub-thread". */
struct ThreadWork: View {
  @Environment(Store.self) private var store
  var agents: [Agent]
  var thread: ThreadRef

  var body: some View {
    let deeper = agents.allSatisfy { store.inSubThread($0.id, of: thread.rootId) }
    let who = agents.count == 1 ? agents[0].name : agents.count == 2 ? "\(agents[0].name) and \(agents[1].name)" : "\(agents[0].name) and \(agents.count - 1) more"
    NavigationLink(value: thread) {
      HStack(spacing: 6) {
        HStack(spacing: -6) {
          ForEach(agents.prefix(3)) { a in
            AgentAvatar(agent: a, size: 20, showStatus: false)
              .padding(1)
              .background(Circle().fill(Palette.bubble))
          }
        }
        PulseDots().scaleEffect(0.7)
        (Text(who).fontWeight(.semibold) + Text(" \(agents.count == 1 ? "is" : "are") working\(deeper ? " in a sub-thread" : "")"))
          .lineLimit(1)
      }
      .font(.system(size: 13))
      .foregroundStyle(Palette.text)
      .padding(.leading, 6)
      .padding(.trailing, 12)
      .frame(height: 34)
      .background(Capsule().fill(Palette.bubble))
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(who) \(agents.count == 1 ? "is" : "are") working\(deeper ? " in a sub-thread" : " in this thread")")
  }
}

/**
 * A reply that failed: one quiet line saying why ("Claude Code isn't installed on Mac mini.") and
 * its one fix: Install, Sign in, Choose device, or Try again. Only the newest failure in a chat
 * offers its button, so a run of failures doesn't stack them. The full error opens from the line.
 */
private struct RunFailedActions: View {
  @Environment(Store.self) private var store
  var failure: RunFailure
  var agent: Agent?
  /** the raw error the hub posted with it ("Run failed: …"), shown when the line is tapped */
  var detail: String?
  /** the newest failure in its chat: the only one with a button */
  var newest: Bool
  @State private var action = FormAction()
  @State private var sent = false
  @State private var more = false

  var body: some View {
    if sent {
      Text("Trying again…").font(.system(size: 13)).foregroundStyle(Palette.faint).padding(.horizontal, 4)
    } else {
      VStack(alignment: .leading, spacing: 6) {
        HStack(spacing: 10) {
          Button { if detail != nil { withAnimation(.snappy) { more.toggle() } } } label: {
            HStack(spacing: 6) {
              Image(systemName: "exclamationmark.circle").font(.system(size: 12)).foregroundStyle(Palette.statusProblem)
              Text(failure.line).font(.system(size: 13)).foregroundStyle(Palette.muted).multilineTextAlignment(.leading)
            }
          }
          .buttonStyle(.plain).disabled(detail == nil)
          .accessibilityHint(detail == nil ? "" : "Shows the full error")
          .accessibilityIdentifier("run-failed-line")
          if newest { fixButton }
        }
        if more, let detail { Text(detail).font(.system(size: 12)).foregroundStyle(Palette.faint).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
        InlineError(error: action.error)
      }
      .padding(.horizontal, 4)
    }
  }

  @ViewBuilder private var fixButton: some View {
    let live = agent.flatMap { store.agent($0.id) }
    switch failure.action {
    case .install:
      Button(action.busy ? "Installing…" : "Install") {
        action.run {
          guard let harness = failure.harness, let node = failure.nodeId else { return }
          _ = try await store.installHarness(harness, node: node)
          if failure.retry { try await store.retryRun(failure.runId); sent = true }
        }
      }
      .buttonStyle(FixPill()).disabled(action.busy).accessibilityIdentifier("run-install")
    case .signIn:
      if failure.fix != "connection", let live, let signIn = live.signIn {
        AgentSignInButton(agent: live, signIn: signIn, compact: true)
      } else if failure.fix == "connection" {
        NavigationLink { ModelsSettingsView() } label: { Text("Sign in") }.buttonStyle(FixPill()).accessibilityIdentifier("run-sign-in")
      } else if failure.fix == "computer", let live {
        NavigationLink { AgentComputerView(agent: live) } label: { Text("Sign in") }.buttonStyle(FixPill()).accessibilityIdentifier("run-sign-in")
      } else {
        NavigationLink { HarnessesView() } label: { Text("Sign in") }.buttonStyle(FixPill()).accessibilityIdentifier("run-sign-in")
      }
    case .device:
      if let live { NavigationLink { AgentComputerView(agent: live) } label: { Text("Choose device") }.buttonStyle(FixPill()).accessibilityIdentifier("run-device") }
    case .retry:
      Button("Try again") { action.run { try await store.retryRun(failure.runId); sent = true } }
        .buttonStyle(FixPill()).disabled(action.busy).accessibilityIdentifier("run-retry")
    case .none:
      EmptyView()
    }
  }
}

/** The small pill a failed reply's fix sits on: one line high, never full width. */
struct FixPill: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.text)
      .padding(.horizontal, 12).frame(height: 30)
      .background(Capsule().fill(Palette.control).overlay(Capsule().strokeBorder(Palette.hairline)))
      .opacity(enabled ? 1 : 0.5)
      .contentShape(Capsule())
      .pressFeedback(configuration.isPressed)
  }
}

enum RunFailedText {
  /** The "Run failed: …" status the hub posts beside a run_failed part: hidden, since the part says it plainly. */
  static func isFailureStatus(_ text: String) -> Bool { text.hasPrefix("Run failed:") }
  /** That status's words, without the prefix, for the line's detail. */
  static func detail(_ message: Message) -> String? {
    for p in message.parts {
      if case .status(let t) = p, isFailureStatus(t) {
        return String(t.dropFirst("Run failed:".count)).trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "`", with: "")
      }
    }
    return nil
  }
  static func hasFailure(_ message: Message) -> Bool { message.parts.contains { if case .runFailed = $0 { true } else { false } } }
  /** Is this the newest message in its chat (and thread) with a failed run? */
  static func isNewest(_ message: Message, in messages: [Message]) -> Bool {
    let same = messages.filter { $0.threadId == message.threadId && hasFailure($0) }
    return !same.contains { $0.id == message.id } || same.last?.id == message.id
  }
}

struct PartView: View {
  @Environment(Store.self) private var store
  var part: MessagePart
  var message: Message

  var body: some View {
    switch part {
    case .runFailed(let failure):
      RunFailedActions(failure: failure, agent: store.agent(message.author.id), detail: RunFailedText.detail(message),
                       newest: RunFailedText.isNewest(message, in: store.messages[message.channelId] ?? []))
    case .status(let t) where RunFailedText.isFailureStatus(t) && RunFailedText.hasFailure(message):
      EmptyView()
    case .notice(let t), .status(let t):
      Text(t.replacingOccurrences(of: "`", with: "")).font(.caption).foregroundStyle(Palette.faint).italic().padding(.horizontal, 4)
    case .file(let id, let name):
      FileChip(id: id, name: name)
    case .task(let id):
      TaskChip(taskId: id)
    case .routine(let id):
      RoutineChip(routineId: id)
    case .discussion(let id):
      DiscussionCard(discussionId: id)
    case .context(let usage):
      ContextCard(usage: usage, message: message)
    case .approval(let id):
      ApprovalCard(approvalId: id)
    case .change(let id):
      ChangeCard(changeId: id, fallback: message.body)
    case .computer(let id, let request):
      ComputerCard(computerId: id, request: request, agentName: store.agent(message.author.id)?.name)
    case .followup(let pill):
      FollowupPillView(pill: pill, message: message)
    case .checkback:
      // only the newest message offers its answers, and only until something is written after it
      let replies = Loops.replies(message, newest: store.messages[message.channelId]?.last)
      if !replies.isEmpty { QuickReplies(replies: replies, message: message) }
    case .wrapup(let wrap):
      if !wrap.rows.isEmpty { WrapUpCard(wrap: wrap, message: message) }
    case .skill(let action, let id, let slug):
      SkillPartLine(action: action, skillId: id, slug: slug)
    case .appleRead(let app, let text):
      AppleReadLine(app: AppleApp(rawValue: app) ?? .messages, text: text)
    case .closed, .toolCall, .summary, .other:
      EmptyView()
    }
  }
}

/** Message bodies are Markdown; inline styles and links render, block structure stays as written. */
struct MarkdownText: View {
  var source: String
  /** its author changed it: "(edited)" at the end, like the web app */
  var edited = false
  /** off in a chat bubble, where press and hold opens the message's menu (Copy is there) */
  var selectable = true
  init(_ s: String, edited: Bool = false, selectable: Bool = true) { source = s; self.edited = edited; self.selectable = selectable }

  var body: some View {
    Group {
      if edited {
        Text(attributed) + Text(" (edited)").font(.caption).foregroundStyle(.tertiary)
      } else {
        Text(attributed)
      }
    }
      .font(.system(size: 15))
      .modifier(Selectable(on: selectable))
      .fixedSize(horizontal: false, vertical: true)
  }

  private struct Selectable: ViewModifier {
    var on: Bool
    func body(content: Content) -> some View {
      if on { content.textSelection(.enabled) } else { content }
    }
  }

  private var attributed: AttributedString { Self.attributed(source) }

  /** The message's words with its inline Markdown applied. */
  static func attributed(_ source: String) -> AttributedString {
    var opts = AttributedString.MarkdownParsingOptions()
    opts.interpretedSyntax = .inlineOnlyPreservingWhitespace
    opts.failurePolicy = .returnPartiallyParsedIfPossible
    var s = (try? AttributedString(markdown: source, options: opts)) ?? AttributedString(source)
    for run in s.runs where run.inlinePresentationIntent?.contains(.code) == true {
      s[run.range].font = .system(size: 15, design: .monospaced)
      s[run.range].backgroundColor = Color(.secondarySystemFill)
    }
    return s
  }
}

/** What an agent changed for you (a setting, a mod, a note), one line each, with Undo. */
struct ChangeCard: View {
  @Environment(Store.self) private var store
  var changeId: String
  /** what the message said, for a change too old to be in the recent list */
  var fallback = ""
  @State private var looked = false
  @State private var busy = false
  @State private var error: String?

  private var change: Change? { store.changes?.first { $0.id == changeId } }

  var body: some View {
    if let change {
      ChatCardShell(symbol: "pencil", label: "Changed") {
        ForEach(change.lines, id: \.self) { line in
          Text(line).font(.system(size: 15, weight: .semibold))
            .strikethrough(change.undoneAt != nil)
            .foregroundStyle(change.undoneAt != nil ? Palette.muted : Palette.text)
        }
        HStack(spacing: 10) {
          if change.undoneAt != nil {
            Label("Undone", systemImage: "arrow.uturn.backward").font(.system(size: 13)).foregroundStyle(Palette.muted)
          } else {
            Button { undo() } label: { Label("Undo", systemImage: "arrow.uturn.backward").font(.system(size: 15, weight: .semibold)).padding(.horizontal, 16).frame(height: 40) }
              .buttonStyle(.plain)
              .background(Capsule().fill(Palette.control))
              .overlay(Capsule().strokeBorder(Palette.hairline))
              .disabled(busy)
              .accessibilityIdentifier("undo-change")
            if let at = Wire.date(change.createdAt) {
              Text(at, format: .dateTime.hour().minute()).font(.system(size: 13)).foregroundStyle(Palette.faint)
            }
          }
          if let error { Text(error).font(.caption).foregroundStyle(Palette.red) }
        }
        .padding(.top, 2)
      }
    } else if looked && !fallback.isEmpty {
      Text(fallback).font(.system(size: 15)).foregroundStyle(Palette.muted)
    } else {
      // a change made after the list was loaded: fetch it once
      Color.clear.frame(height: 0).task { try? await store.refreshChanges(); looked = true }
    }
  }

  private func undo() {
    busy = true; error = nil
    Task {
      do { try await store.undoChange(changeId) } catch { self.error = error.localizedDescription }
      busy = false
    }
  }
}

/** An agent asking for an OK before it acts, answerable right in the chat. */
struct ApprovalCard: View {
  @Environment(Store.self) private var store
  var approvalId: String
  var refresh = false
  @State private var loading = true
  @State private var error: String?

  private var approval: Approval? { store.approvals.first { $0.id == approvalId } }

  var body: some View {
    Group {
      if let a = approval {
        ApprovalBox(approval: a, agentName: store.agent(a.agentId)?.name)
      } else if loading {
        ProgressView()
      } else {
        HStack {
          Text(error ?? "Approval not found.").foregroundStyle(.secondary)
          Button("Try again") { Task { await load() } }
        }.font(.footnote)
      }
    }
    .task(id: approvalId) { if approval == nil || refresh { await load() } }
  }

  private func load() async {
    loading = true
    error = nil
    do { _ = try await store.loadApproval(approvalId) }
    catch { self.error = "Couldn't load this approval." }
    loading = false
  }
}

/** An approval opened from a notification, even after it has been decided. */
struct ApprovalDetail: View {
  var approvalId: String

  var body: some View {
    ScrollView {
      ApprovalCard(approvalId: approvalId, refresh: true).padding(16)
    }
    .navigationTitle("Approval")
    .navigationBarTitleDisplayMode(.inline)
  }
}

/**
 * "Can I go ahead?" with Approve and Not now. A login request ("Nova wants to use your Zendesk
 * login") is the same card: your password manager signs in for the agent and Bubble AI never sees the
 * password, so only whoever connected it can answer.
 */
struct ApprovalBox: View {
  @Environment(Store.self) private var store
  var approval: Approval
  /** who's asking, when it isn't clear from around the card */
  var agentName: String? = nil
  /** a row of a list, which is its own card */
  var inList = false
  @State private var busy = false
  @State private var error: String?
  @State private var note = ""

  private var login: Approval.Login? { approval.login }
  private var storage: Approval.Storage? { approval.storage }
  private var pending: Bool { approval.status == "pending" }
  private var name: String { agentName ?? store.agent(approval.agentId)?.name ?? "It" }
  private var title: String {
    if let login { return pending ? "\(name) wants to use your \(login.title) login" : "\(name) used your \(login.title) login" }
    return approval.summary
  }

  var body: some View {
    if let apple = approval.apple {
      AppleApprovalCard(approval: approval, request: apple, inList: inList)
    } else if let action = approval.action {
      ActionApprovalCard(approval: approval, request: action, inList: inList)
    } else if inList {
      (storage != nil ? AnyView(storageContent) : AnyView(content)).padding(.vertical, 6)
    } else if storage != nil {
      ChatCardShell(symbol: "lock", label: "Asking for your OK") { storageContent }
    } else {
      ChatCardShell(symbol: "lock", label: login != nil ? "Login request" : "Asking for your OK") { content }
    }
  }

  /**
   * A file on the workspace's storage (the Storage mod): which file and where, then Allow /
   * Always in this folder / No. Replacing says Replace; deleting says Delete in red and never
   * offers Always. Only owners answer.
   */
  @ViewBuilder private var storageContent: some View {
    let s = storage!
    let name = s.path.split(separator: "/").last.map(String.init) ?? s.path
    let folder = s.path.split(separator: "/").dropLast().joined(separator: "/")
    let verb = ["upload": "Upload", "replace": "Replace", "delete": "Delete", "mkdir": "Make folder"][s.action] ?? s.action
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 12) {
        StorageLogo(service: StorageService(rawValue: s.service) ?? .webdav, size: 36)
        VStack(alignment: .leading, spacing: 2) {
          Text("\(verb) \(name)").font(.system(size: 15, weight: .semibold)).lineLimit(2)
          Text("\(s.connectionName) › \(folder.isEmpty ? "top folder" : folder)\(s.size.map { " · \(ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file))" } ?? "")")
            .font(.system(size: 13)).foregroundStyle(Palette.muted).lineLimit(2)
        }
      }
      if pending && store.role != "guest" {
        if !store.isOwner {
          Text("Waiting for an owner to answer.").font(.system(size: 13)).foregroundStyle(Palette.muted)
        } else {
          HStack(spacing: 10) {
            if s.action == "delete" {
              Button("Delete", role: .destructive) { decide(true) }.buttonStyle(CardButtonStyle(danger: true)).accessibilityIdentifier("approval-approve")
            } else {
              Button(s.action == "replace" ? "Replace" : "Allow") { decide(true) }.buttonStyle(CardButtonStyle(prominent: true)).accessibilityIdentifier("approval-approve")
            }
            Button("No") { decide(false) }.buttonStyle(CardButtonStyle()).accessibilityIdentifier("approval-deny")
          }
          .disabled(busy)
          if s.action != "delete" {
            Button("Always in this folder") { decide(true, always: true) }
              .font(.system(size: 13)).foregroundStyle(Palette.muted).frame(maxWidth: .infinity).disabled(busy)
              .accessibilityIdentifier("approval-always")
          }
        }
      } else if !pending {
        HStack(spacing: 6) {
          Image(systemName: approval.status == "approved" ? "checkmark" : "xmark")
          Text(approval.status == "approved" ? "\(decider) allowed this" : "\(decider) said no")
          Spacer(minLength: 8)
          if let at = approval.decidedAt.flatMap(Wire.date) { Text(at, format: .dateTime.hour().minute()).foregroundStyle(Palette.faint) }
        }
        .font(.system(size: 13))
        .foregroundStyle(approval.status == "approved" ? Palette.statusOnline : Palette.muted)
      }
      if let error { Text(error).font(.caption).foregroundStyle(Palette.red) }
    }
  }

  private var decider: String {
    approval.decidedBy == store.me?.id ? "You" : (approval.decidedBy.flatMap { id in store.members.first { $0.id == id }?.name } ?? "Someone")
  }

  @ViewBuilder private var content: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(title).font(.system(size: 15, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
      if let login, pending {
        Text("Your password manager signs in for it. Bubble AI never sees the password.").font(.system(size: 13)).foregroundStyle(Palette.muted)
        HStack(spacing: 8) {
          Image(systemName: "lock").font(.system(size: 13)).foregroundStyle(Palette.muted)
          Text(login.site).lineLimit(1)
          Text(login.username ?? "").foregroundStyle(Palette.muted).lineLimit(1)
        }
        .font(.system(size: 13))
        .padding(.horizontal, 12).padding(.vertical, 9)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Palette.ground))
      } else if login == nil, !approval.details.isEmpty {
        Text(approval.details)
          .font(.system(size: 14, design: .monospaced))
          .lineLimit(8)
          .padding(.horizontal, 12).padding(.vertical, 9)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Palette.ground))
      }
      if pending && store.role != "guest" {
        if let login, login.ownerId != store.me?.id {
          Text("Waiting for whoever connected it: only they can let agents use their logins.").font(.system(size: 13)).foregroundStyle(Palette.muted)
        } else {
          if login == nil {
            Text("Can I go ahead?").font(.system(size: 15)).foregroundStyle(Palette.muted)
            TextField("Add a note (optional)", text: $note, axis: .vertical)
              .lineLimit(1...4)
              .font(.system(size: 15))
              .padding(.horizontal, 14).padding(.vertical, 11)
              .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Palette.control))
              .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.hairline))
              .disabled(busy)
          }
          HStack(spacing: 10) {
            Button("Approve") { decide(true) }.buttonStyle(CardButtonStyle(prominent: true)).accessibilityIdentifier("approval-approve")
            Button("Not now") { decide(false) }.buttonStyle(CardButtonStyle()).accessibilityIdentifier("approval-deny")
          }
          .disabled(busy)
          if login != nil {
            Button("Always allow for \(name)") { decide(true, always: true) }
              .font(.system(size: 13)).foregroundStyle(Palette.muted).frame(maxWidth: .infinity).disabled(busy)
          }
        }
      } else if !pending {
        HStack(spacing: 6) {
          Image(systemName: approval.status == "approved" ? "checkmark" : "xmark")
          Text(approval.status == "approved" ? "\(decider) approved this" : "\(decider) said not now")
          Spacer(minLength: 8)
          if let at = approval.decidedAt.flatMap(Wire.date) { Text(at, format: .dateTime.hour().minute()).foregroundStyle(Palette.faint) }
        }
        .font(.system(size: 13))
        .foregroundStyle(approval.status == "approved" ? Palette.statusOnline : Palette.muted)
        if !approval.note.isEmpty { Text("“\(approval.note)”").font(.system(size: 13)).foregroundStyle(Palette.muted) }
      }
      if let error { Text(error).font(.caption).foregroundStyle(Palette.red) }
    }
  }

  private func decide(_ yes: Bool, always: Bool = false) {
    busy = true
    Task {
      do { try await store.decide(approval, approve: yes, note: note.trimmingCharacters(in: .whitespacesAndNewlines), always: always) } catch { self.error = error.localizedDescription }
      busy = false
    }
  }
}

/**
 * A send, post, payment or delete the action gate held because nobody's words asked for it (web:
 * ActionCard.tsx): what happens and to whom, the saved details, the text (editable before a send),
 * why it asked, and the verb or Not now. Answered, it shrinks to one line that follows the call.
 */
struct ActionApprovalCard: View {
  @Environment(Store.self) private var store
  var approval: Approval
  var request: Approval.ActionRequest
  var inList = false
  @State private var draft: String?
  @State private var busy = false
  @State private var error: String?

  private var pending: Bool { approval.status == "pending" }
  /** the person it was for answers; an owner may too (the hub checks the same) */
  private var mine: Bool { request.requestedBy == nil || request.requestedBy == store.me?.id || store.isOwner }
  private var symbol: String {
    ["send": "paperplane", "spend": "creditcard", "delete": "trash", "post": "megaphone", "signup": "person.badge.plus", "share": "square.and.arrow.up"][request.category] ?? "pencil"
  }
  private var past: String {
    if let known = ["Send": "sent", "Pay": "paid", "Delete": "deleted", "Post": "posted", "Sign up": "signed up", "Share": "shared", "Save": "saved"][request.verb] { return known }
    let v = request.verb.lowercased()
    if v.hasSuffix("e") { return v + "d" }
    if v.hasSuffix("y"), let before = v.dropLast().last, !"aeiou".contains(before) { return String(v.dropLast()) + "ied" }
    return v + "ed"
  }
  private var decider: String? {
    guard let id = approval.decidedBy else { return nil }
    return id == store.me?.id ? "you" : store.members.first { $0.id == id }?.name
  }

  var body: some View {
    if pending { card } else { outcome }
  }

  private var card: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 10) {
        Image(systemName: symbol).font(.system(size: 15)).foregroundStyle(Palette.text).padding(.top, 2)
        VStack(alignment: .leading, spacing: 2) {
          Text(request.title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true)
          Text("\(request.connectorName) · \(request.tool)").font(.system(size: 13)).foregroundStyle(Palette.muted).lineLimit(1)
        }
        Spacer(minLength: 6)
        Text("Waiting").font(.system(size: 12)).foregroundStyle(Palette.statusNeedsText)
          .padding(.horizontal, 7).padding(.vertical, 2)
          .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(Palette.statusNeeds.opacity(0.5)))
      }
      .padding(.horizontal, 14).padding(.top, 14).padding(.bottom, 10)

      if !request.fields.isEmpty {
        Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
          ForEach(request.fields, id: \.self) { f in
            GridRow {
              Text(f.label).foregroundStyle(Palette.muted)
              Text(f.value).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .font(.system(size: 13))
        .padding(.horizontal, 14).padding(.bottom, 10)
      }

      if let body = request.body {
        VStack(alignment: .leading, spacing: 6) {
          Text(mine ? "Message · you can edit it" : "Message").font(.system(size: 12)).foregroundStyle(Palette.muted)
          TextField("", text: Binding(get: { draft ?? body.text }, set: { draft = $0 }), axis: .vertical)
            .lineLimit(3...10)
            .font(.system(size: 15))
            .disabled(!mine || busy)
            .padding(.horizontal, 12).padding(.vertical, 9)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Palette.ground))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Palette.hairline))
            .accessibilityIdentifier("action-body")
        }
        .padding(.horizontal, 14).padding(.bottom, 10)
      }

      HStack(alignment: .top, spacing: 8) {
        Image(systemName: "info.circle").font(.system(size: 13)).foregroundStyle(Palette.muted)
        (Text("Why it asks: ").foregroundStyle(Palette.muted) + Text(request.why.prefix(1).uppercased() + request.why.dropFirst()).foregroundStyle(Palette.text)).font(.system(size: 13))
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 12).padding(.vertical, 9)
      .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Palette.ground))
      .padding(.horizontal, 14).padding(.bottom, 12)

      Rectangle().fill(Palette.hairline).frame(height: 1)
      Group {
        if store.role == "guest" {
          EmptyView()
        } else if mine {
          HStack(spacing: 10) {
            Button("Not now") { decide(false) }.buttonStyle(CardButtonStyle()).accessibilityIdentifier("approval-deny")
            Button(request.verb) { decide(true) }.buttonStyle(CardButtonStyle(prominent: true)).accessibilityIdentifier("approval-approve")
          }
          .disabled(busy)
        } else {
          Text("Waiting for \(request.requestedBy.flatMap { id in store.members.first { $0.id == id }?.name } ?? "an owner")")
            .font(.system(size: 13)).foregroundStyle(Palette.muted).frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      .padding(12)
      if let error { Text(error).font(.caption).foregroundStyle(Palette.red).padding(.horizontal, 14).padding(.bottom, 10) }
    }
    .frame(maxWidth: inList ? .infinity : 340, alignment: .leading)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
  }

  /** An answered action, as one line: what it's doing now, or how it ended. */
  private var outcome: some View {
    let by = ["Allowed by \(decider ?? "someone")", approval.decidedAt.flatMap(Wire.date).map { $0.formatted(.dateTime.hour().minute()) }].compactMap { $0 }.joined(separator: " · ")
    let o = request.outcome
    let Past = past.prefix(1).uppercased() + past.dropFirst()
    // the title stays as the card said it; the icon and the line under it say how it went
    let line: (String, Color, String, String) =
      approval.status == "denied" ? ("minus.circle", Palette.muted, request.title, "Not \(past) · \(decider.map { $0 == "you" ? "You" : $0 } ?? "Someone") said not now")
      : o == nil || o?.state == "running" ? ("arrow.triangle.2.circlepath", Palette.text, request.title, "Working on it · \(by)")
      : o?.state == "done" ? ("checkmark", Palette.statusOnline, request.title, "\(Past) · \(by)")
      : o?.state == "failed" ? ("xmark", Palette.red, request.title, o?.text.isEmpty == false ? "Didn't go through · \(o!.text)" : "Didn't go through")
      : ("exclamationmark.triangle", Palette.statusNeeds, request.title, "May have \(past) · \(o?.text.isEmpty == false ? o!.text : "\(request.connectorName) stopped answering. Check there before trying again.")")
    return HStack(spacing: 10) {
      Image(systemName: line.0).font(.system(size: 14, weight: .semibold)).foregroundStyle(line.1)
      VStack(alignment: .leading, spacing: 1) {
        Text(line.2).font(.system(size: 14, weight: .medium)).foregroundStyle(approval.status == "denied" ? Palette.muted : Palette.text).lineLimit(2)
        Text(line.3).font(.system(size: 13)).foregroundStyle(Palette.muted).lineLimit(2)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 12).padding(.vertical, 10)
    .frame(maxWidth: inList ? .infinity : 340, alignment: .leading)
    .background(approval.status == "denied" ? Color.clear : Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(o?.state == "uncertain" ? Palette.statusNeeds.opacity(0.5) : Palette.cardBorder, style: StrokeStyle(lineWidth: 1, dash: approval.status == "denied" ? [4, 3] : [])))
    .accessibilityElement(children: .combine)
  }

  private func decide(_ yes: Bool) {
    busy = true
    error = nil
    let edited = yes && request.body != nil && draft != nil && draft != request.body?.text ? draft : nil
    Task {
      do { try await store.decide(approval, approve: yes, text: edited) } catch { self.error = error.localizedDescription }
      busy = false
    }
  }
}

/** An agent's computer in the chat: a card that takes you there when it asked for help, or the screen it's on. */
struct ComputerCard: View {
  @Environment(Store.self) private var store
  var computerId: String
  var request: String?
  var agentName: String? = nil

  var body: some View {
    if store.canViewComputers, let c = store.computers.first(where: { $0.id == computerId }) {
      if let request {
        let waiting = c.help != nil
        ChatCardShell(symbol: "desktopcomputer", label: waiting ? "Needs you on a computer" : "Helped on a computer", warn: waiting) {
          Text("\(agentName ?? "It") asked for help on \(c.name)").font(.system(size: 15, weight: .semibold))
          Text(request).font(.system(size: 13)).foregroundStyle(Palette.muted)
          NavigationLink { ComputerDetail(computerId: c.id) } label: {
            Label("Open \(c.name)", systemImage: "desktopcomputer").font(.system(size: 15, weight: .semibold))
              .foregroundStyle(Palette.ground).frame(maxWidth: .infinity).frame(height: 44)
              .background(Capsule().fill(Palette.text))
          }
          .buttonStyle(.plain)
        }
      } else {
        NavigationLink {
          ComputerDetail(computerId: c.id)
        } label: {
          VStack(alignment: .leading, spacing: 8) {
            ScreenThumb(computer: c).frame(maxWidth: 320)
            Text("Open \(c.name)").font(.caption.weight(.semibold)).foregroundStyle(Palette.accent)
          }
        }
        .buttonStyle(.plain)
      }
    }
  }
}

enum ApprovalText {
  /** "Sam approved this: "go ahead"" (the note only when there is one) */
  static func decided(_ a: Approval, by name: String?) -> String {
    let note = a.note.trimmingCharacters(in: .whitespacesAndNewlines)
    return "\(name ?? "Someone") \(a.status == "approved" ? "approved" : "denied") this\(note.isEmpty ? "." : ": “\(note)”")"
  }
}
