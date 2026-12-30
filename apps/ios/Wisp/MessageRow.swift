import QuickLook
import SwiftUI

struct MessageRow: View {
  @Environment(Store.self) private var store
  @Environment(\.flashedMessage) private var flashed
  var message: Message
  /** the same author a moment ago: no name again */
  var compact: Bool
  /** the last bubble of its group: it gets the tail */
  var last = true
  var replies: Int
  /** the thread this message starts (or would start): any message can have one, a reply too */
  var thread: ThreadRef?
  /** agents working in that thread, or in a sub-thread under it */
  var working: [Agent] = []
  /** the thread whose message bar "Reply" fills (nil: the chat's own) */
  var composerThread: String? = nil
  @Environment(\.messageActions) private var actions
  @State private var toolsOpen = false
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
    } else if let mark = startMark {
      startRow(mark)
    } else {
      plainSystemLine
    }
  }

  /** "Schedule", "Web link" or an app's name ("GitHub") when this message opened a run from one of the team's starts */
  private var startMark: String? {
    message.parts.lazy.compactMap { if case .status(let t) = $0, ChannelTeam.isStartMark(t) { t } else { nil } }.first
  }

  /** The message that opens a run from a start (a schedule, an app, a web link): what came in, and how far it's got. */
  private func startRow(_ mark: String) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: mark == ChannelTeam.scheduleMark ? "clock" : mark == ChannelTeam.hookMark ? "link" : "bolt").font(.system(size: 15)).foregroundStyle(Palette.muted)
        .frame(width: 32, height: 32).background(Circle().fill(Palette.badge))
      VStack(alignment: .leading, spacing: 6) {
        Text(mark).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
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
    .wallLabel(Palette.faint)
    .padding(.horizontal, 24)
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
  private var showsBubble: Bool { message.deletedAt == nil && (!message.body.isEmpty || message.replyTo != nil || !message.pointed.isEmpty) && !hasChange && !onlyLink }
  private var links: [LinkPreview] { message.deletedAt == nil && !hasChange ? LinkPreview.find(message.body) : [] }
  /** a message that is only a link shows just its card */
  private var onlyLink: Bool { message.replyTo == nil && message.pointed.isEmpty && links.count == 1 && message.body.trimmingCharacters(in: .whitespacesAndNewlines) == links[0].url }

  private var held: Bool { actions?.held?.message.id == message.id }
  /** its thread, from the menu's "Reply in thread" (a swipe to the right is the chat's Back) */
  private var openThread: ThreadRef? { message.deletedAt == nil ? thread : nil }

  private var row: some View {
    VStack(spacing: 0) {
      // no avatar beside messages: the name above a group says who wrote it. A frame and not an HStack with a
      // Spacer: a stack measures its flexible children at three widths, and here that is all of a long message's text
      column
        .padding(mine ? .leading : .trailing, 44)
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
      // the agent let the chat go: a quiet line across the chat, not part of the bubble
      if Loops.isClosed(message) { ClosedLine(message: message) }
    }
    .padding(.horizontal, 12)
    .padding(.top, compact ? 0 : 4)
    .padding(.bottom, 4)
    .background {
      if flashed == message.id { Palette.accent.opacity(0.14) }
    }
    .animation(.easeOut(duration: 0.5), value: flashed)
    .contentShape(Rectangle())
    .opacity(held ? 0 : 1)
    .id(message.id)
    .gesture(HoldGesture { hold() })
    .accessibilityElement(children: .contain)
  }

  private struct Combined: ViewModifier {
    var on: Bool
    func body(content: Content) -> some View {
      if on { content.accessibilityElement(children: .combine) } else { content }
    }
  }

  /** Opens this message's menu over the chat. */
  private func hold() {
    guard let actions, message.author.id != "system", message.deletedAt == nil else { return }
    // one with pictures is drawn again in the menu as its few words ("Pointed at Export CSV")
    let bubble = showsBubble && bubbleBox.frame != .zero && message.pointed.isEmpty
    actions.held = .init(message: message, frame: bubble ? bubbleBox.frame : columnBox.frame, mine: mine, bubble: bubble, thread: message.deletedAt == nil ? thread : nil, composerThread: composerThread)
  }

  /** What VoiceOver offers on a message: the same things as press and hold. */
  @ViewBuilder private var voiceOverActions: some View {
    if store.canReply(message) { Button("Reply") { store.startReply(message, thread: composerThread) } }
    if let openThread { Button("Reply in thread") { actions?.thread = openThread } }
    if !message.body.isEmpty { Button("Copy") { UIPasteboard.general.string = message.body } }
    if store.canPin(message) { Button(pinned ? "Unpin" : "Pin to team") { actions?.setPinned(message, !pinned, store: store) } }
    if store.canEdit(message) { Button("Edit") { actions?.editing = message } }
    if store.canDelete(message) { Button("Delete") { actions?.deleting = message } }
  }

  private var column: some View {
    VStack(alignment: mine ? .trailing : .leading, spacing: 3) {
        if !compact && !mine && !home {
          HStack(spacing: 4) {
            Text(store.name(of: message.author)).font(.system(size: 12))
            if pinned { Image(systemName: "pin.fill").font(.system(size: 9)).accessibilityLabel("Pinned") }
          }
          .wallLabel(Palette.faint)
          .padding(.leading, 14)
        } else if mine && pinned {
          Label("Pinned", systemImage: "pin.fill").font(.system(size: 11)).wallLabel(Palette.faint).padding(.trailing, 6)
        }
        if !mine && message.deletedAt == nil && Loops.isCheckback(message) { CheckbackLabel(message: message) }
        if message.deletedAt != nil {
          Text("This message was deleted.").font(.system(size: 14.5)).italic().foregroundStyle(Palette.muted)
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(BubbleShape(mine: mine, tail: last).fill(Palette.bubble))
        } else if showsBubble {
          Bubble(side: mine ? .mine : .theirs, tail: last) {
            VStack(alignment: .leading, spacing: 6) {
              if let quote = message.replyTo { QuoteBlock(quote: quote, side: mine ? .mine : .theirs, chat: message.conversationId) }
              // what was pointed at sits above the words, inside the message (the web)
              if !message.pointed.isEmpty { PartView(part: .screen(message.pointed), message: message) }
              if isSummary {
                DisclosureGroup("Summary of the conversation") { MarkdownText(MessageLink.body(message), edited: false, selectable: false).padding(.top, 4) }
                  .font(.system(size: 14)).foregroundStyle(Palette.muted)
              } else if !message.body.isEmpty { MessageBody(message: message) }
            }
          }
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { bubbleBox.frame = $0 }
          .modifier(MessageLinks(channelId: message.channelId, author: message.author, files: message.files.map { .init(id: $0.id, name: $0.name) }))
          // one element, unless it has headings or tables to read one by one
          .modifier(Combined(on: isSummary || !MarkdownText.laidOut(message.body)))
          .accessibilityActions { voiceOverActions }
        }
        ForEach(links) { LinkCard(link: $0) }
        // (what was pointed at is in the bubble already)
        ForEach(Array(message.parts.enumerated()), id: \.offset) { _, part in
          if case .screen = part {} else { PartView(part: part, message: message) }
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
    let deeper = agents.allSatisfy { a in !store.runPlaces.contains { $0.agentId == a.id && $0.threadId == thread.rootId } }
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
 * One that only Bubble AI's developer could explain also has Report.
 */
private struct RunFailedActions: View {
  @Environment(Store.self) private var store
  var failure: RunFailure
  var agent: Agent?
  /** the raw error the hub posted with it ("Run failed: …"), shown when the line is tapped */
  var detail: String?
  /** the newest failure in its chat: the only one with a button */
  var newest: Bool
  /** when it failed */
  var at: Date
  @State private var report: ReportDraft.Request?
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
          if newest {
            fixButton
            // signed in somewhere else, or back from doing it: ask again from here
            if failure.action == .signIn, failure.retry {
              Button("Try again") { action.run { try await store.retryRun(failure.runId); sent = true } }
                .buttonStyle(FixPill()).disabled(action.busy).accessibilityIdentifier("run-retry")
            }
            if failure.reportable, store.offersReport {
              Button("Report") { report = .init(about: .init(runId: failure.runId, name: agent?.name ?? "an agent", at: at)) }
                .buttonStyle(FixPill()).accessibilityIdentifier("run-report")
            }
          }
        }
        .task { if newest, failure.reportable { await store.askCanReport() } }
        .sheet(item: $report) { ReportSheet(about: $0.about) }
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
                       newest: RunFailedText.isNewest(message, in: store.messages[message.channelId] ?? []), at: message.date)
    case .status(let t) where RunFailedText.isFailureStatus(t) && RunFailedText.hasFailure(message):
      EmptyView()
    case .notice(let t), .status(let t):
      Text(t.replacingOccurrences(of: "`", with: "")).font(.caption).italic().wallLabel(Palette.faint).padding(.horizontal, 4)
    case .file(let id, let name):
      // the pictures of what was pointed at are the tiles in the message, not files under it
      if !MessagePicks.isPicture(id, of: message.pointed) { FileChip(id: id, name: name) }
    case .screen(let picks):
      MessagePicks(picks: picks, fileNames: Dictionary(message.files.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a }))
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
      ComputerCard(computerId: id, request: request, agentId: message.author.kind == .agent ? message.author.id : nil)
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
    case .connect(let apps):
      ConnectCard(apps: apps)
    case .taught(let id, let name, _, _):
      TaughtCard(taskId: id, name: name)
    case .closed, .toolCall, .summary, .other:
      EmptyView()
    }
  }
}

/**
 * Where a link in a message leads inside Bubble AI ("shared/plan.pdf", "me/notes.md", "#/files/..."), by the
 * web app's rules (fileLinks.ts): anything that isn't a web, mail or phone address is read as a path and
 * opened here, so it never leaves the app. The server answers who may open what.
 */
enum MessageLink {
  struct File: Equatable { var id: String; var name: String }
  /** whose folders "me/" and "person/" are in one message ("agents/<id>", "people/<id>"); nil: not known */
  struct Owners: Equatable { var me: String?; var person: String? }

  struct Ref: Equatable {
    /** where it may be in Files or the Vault, likeliest first */
    var files: [String] = []
    var notes: [String] = []
    /** the names an attachment of the message may have */
    var names: [String] = []
    /** an attachment's own address (/api/files/<id>) */
    var fileId: String?
  }

  /** "[[House rules]]", a note's name, as a link of this app's own */
  private static let noteScheme = "bubble-note:"
  static func noteName(_ link: String) -> String? {
    link.hasPrefix(noteScheme) ? String(link.dropFirst(noteScheme.count)).removingPercentEncoding : nil
  }

  /** The link as written, or nil for one that's the phone's to open (a website, mail, a call). */
  static func inApp(_ url: URL) -> String? {
    let link = url.absoluteString
    return isAddress(link) ? nil : link
  }

  static func isAddress(_ link: String) -> Bool {
    link.range(of: #"^((https?|ftp)://|mailto:|tel:|sms:|[\\/]{2})"#, options: [.regularExpression, .caseInsensitive]) != nil
  }

  static func parse(_ link: String, _ who: Owners) -> Ref {
    var s = link.trimmed
    var page: String?
    if let found = s.range(of: #"^/?#/(files|vault)/"#, options: .regularExpression) {
      page = s[found].contains("vault") ? "vault" : "files"
      s = String(s[found.upperBound...])
    }
    if let scheme = s.range(of: #"^(bubble-file|file|sandbox):(//)?"#, options: [.regularExpression, .caseInsensitive]) {
      let bubble = s[scheme].lowercased().hasPrefix("bubble-file")
      s = String(s[scheme.upperBound...])
      // bubble-file: is only ever a path in Files, however many slashes it came with
      if bubble { s = String(s.drop { $0 == "/" }) }
    }
    // "report.md:12" and "report.md#L12" are a line in report.md, "report.md#Goals" a heading
    // (a name may really end that way, so both count)
    let whole = s
    if let line = s.range(of: #"(:\d+(:\d+)?|#L\d+(-L?\d+)?|(?<=\.[a-z0-9]{1,8})#[^./\\]*)$"#, options: [.regularExpression, .caseInsensitive]) { s = String(s[..<line.lowerBound]) }
    var ref = Ref()
    for form in [s.removingPercentEncoding ?? s, s, whole.removingPercentEncoding ?? whole] {
      let name = form.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
      if !name.isEmpty && !ref.names.contains(name) { ref.names.append(name) }
      // a path from the top of the agent's computer, or its home folder, is no path in Files
      var parts = form.split(separator: "/").map(String.init).filter { $0 != "." }
      if parts.first?.lowercased() == "files" { parts.removeFirst() }
      guard let first = parts.first?.lowercased(), !parts.contains(".."), !form.contains("\\"),
            !form.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else { continue }
      parts.removeFirst()
      let root: String? = switch first {
      case "me": who.me
      case "person": who.person
      case "shared": first
      case "people", "agents", "teams": parts.isEmpty ? nil : "\(first)/\(parts.removeFirst())"
      default: nil
      }
      guard let root else { continue }
      let path = ([root] + parts).joined(separator: "/")
      if page != "vault" && !ref.files.contains(path) { ref.files.append(path) }
      if page != "files" && !ref.notes.contains(path) { ref.notes.append(path) }
    }
    if let file = s.range(of: #"^/?api/files/[\w-]+$"#, options: .regularExpression) { ref.fileId = s[file].split(separator: "/").last.map(String.init) }
    return ref
  }

  /** The attachment a link means; none when several have the name, as nothing says which. */
  static func attached(_ ref: Ref, in files: [File]) -> File? {
    if let file = files.first(where: { $0.id == ref.fileId }) { return file }
    let named = named(ref, in: files)
    return named.allSatisfy { $0.id == named[0].id } ? named.first : nil
  }
  static func named(_ ref: Ref, in files: [File]) -> [File] {
    files.filter { file in ref.names.contains { same($0) == same(file.name) } }
  }

  /** Names and paths are compared as the drive does: capitals and the two ways to write an accent don't count. */
  private static func same(_ s: String) -> String { s.precomposedStringWithCanonicalMapping.lowercased() }

  /** The note a path means, of those this person can see: with or without ".md", agents by handle too. */
  static func note(_ path: String, in notes: [String], agents: [(id: String, handle: String)]) -> String? {
    var parts = path.split(separator: "/").map(String.init)
    if parts.count > 1, parts[0].lowercased() == "agents" {
      let handle = String(parts[1].drop { $0 == "@" }).lowercased()
      if let agent = agents.first(where: { $0.handle.lowercased() == handle }) { parts[1] = agent.id }
    }
    let want = same(parts.joined(separator: "/"))
    return notes.first { same($0) == want || same($0) == want + ".md" }
  }

  /** A folder at the top (shared, a person's, an agent's): a place to look in, not an item to ask about. */
  static func isTopFolder(_ path: String) -> Bool { DriveLogic.isRoot(path) }

  /**
   * `code` | [[a note's name]] or [[its name|words]] | [words](an address), a picture too.
   * Not a note's name: a source ("[[1]](https://...)"), and lists, tables and tests in code ("[[0, 1]]", "df[[x]]", "[[ -z $a ]]").
   */
  private static let marks = try! NSRegularExpression(pattern: #"(`+[^`]*`+)|(?<![\\\p{L}\p{N}_)\]])!?\[\[(?![\s"'$-]|[\d\s.,]*[\]|#])([^\[\]|#\n]{0,499}[^\[\]|#\s])(?:#[^\[\]|\n]{0,500})?(?:\|([^\[\]\n]{0,500}))?\]\](?!\([^\s()]*[:/])|!?\[((?:[^\[\]\n]|\[[^\[\]\n]{0,200}\]){0,500})\]\(((?:[^()<>\n]|\([^()<>\n]{0,200}\)){1,500})\)"#)

  /**
   * What agents write as links and Markdown doesn't take for one: "[[House rules]]", a note's name, and
   * "[words](shared/My File.pdf)", an address with spaces.
   */
  static func written(_ source: String) -> String {
    guard source.contains("](") || source.contains("[[") else { return source }
    var out = source
    for m in marks.matches(in: source, range: NSRange(source.startIndex..., in: source)).reversed() {
      guard let whole = Range(m.range, in: source) else { continue }
      if let name = Range(m.range(at: 2), in: source) {
        let target = source[name].trimmingCharacters(in: .whitespaces)
        let alias = Range(m.range(at: 3), in: source).map { source[$0].trimmingCharacters(in: .whitespaces) } ?? ""
        guard let address = target.addingPercentEncoding(withAllowedCharacters: .alphanumerics), !target.isEmpty else { continue }
        out.replaceSubrange(whole, with: "[\((alias.isEmpty ? target : alias).replacingOccurrences(of: "\\", with: "\\\\"))](\(noteScheme)\(address))")
      } else if let words = Range(m.range(at: 4), in: source), let range = Range(m.range(at: 5), in: source) {
        let to = source[range].trimmingCharacters(in: .whitespaces)
        // a picture shows nothing here but its words: they link to it
        defer { if source[whole].hasPrefix("!") { out.replaceSubrange(whole.lowerBound..<words.upperBound, with: words.isEmpty ? "[Image" : "[" + source[words]) } }
        // (one with a "title" is Markdown's own to read)
        guard to.contains(" "), !to.hasSuffix("\""), !to.hasSuffix("'"), !isAddress(to), isPath(to, words: source[words].trimmingCharacters(in: .whitespaces)) else { continue }
        out.replaceSubrange(range, with: "<\(to)>")
      }
    }
    return out
  }

  /** A message's words, with "[the report](Weekly report.md)" readable as a link to that file when it's on the message. */
  static func body(_ message: Message) -> String {
    guard message.body.contains("](") else { return message.body }
    return message.files.map { $0.name }.filter { $0.contains(" ") }.reduce(message.body) { $0.replacingOccurrences(of: "](\($1))", with: "](<\($1)>)") }
  }

  /** With spaces in it, only what is plainly a path: anything else in brackets is somebody's words, and must stay on screen. */
  private static func isPath(_ to: String, words: String) -> Bool {
    func matches(_ pattern: String) -> Bool { to.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
    guard matches(#"(\.(?=\d{0,7}[a-z])[a-z0-9]{1,8}((:\d+){1,2}|#L\d+(-L?\d+)?|#[^./]*)?|/)$"#) else { return false }
    if matches(#"^(/|\./|~/|(bubble-file|file|sandbox):|(files/)?(shared|person|me|people|agents|teams)/)(?!\s)"#) { return true }
    // "[My File](out/My File.pdf)": the words name the file, so none are lost
    let name = to.split(separator: "/").last.map(String.init) ?? to
    return words == name || words == name.replacingOccurrences(of: #"\.[A-Za-z0-9]{1,8}$"#, with: "", options: .regularExpression)
  }
}

enum LinkedPlace: Hashable {
  case file(DriveEntry)
  case note(String)
}

struct LinkedPlaceView: View {
  var place: LinkedPlace
  var body: some View {
    switch place {
    case .file(let entry): if entry.isFolder { DriveFolderView(folder: entry) } else { DriveFileView(entry: entry) }
    case .note(let path): NoteView(path: path)
    }
  }
}

extension MessageActions {
  /** A tapped path: a file attached to that message by that name, then Files at that path, then the note. A note's name is looked up the way the Vault does. */
  func open(_ link: String, owners: MessageLink.Owners, files: [MessageLink.File], store: Store) async {
    let note = MessageLink.noteName(link)
    let ref = MessageLink.parse(note ?? link, owners)
    do {
      if let note {
        do {
          opened = .note(try await store.resolveNote(note, from: "\(owners.me ?? "shared")/chat.md"))
          return
        } catch let e as API.Failure where e.status == 404 {}
      }
      if let file = MessageLink.attached(ref, in: files) {
        preview = try await store.localFile(file.id, name: file.name)
        return
      }
      for path in ref.files {
        if MessageLink.isTopFolder(path) {
          opened = .file(DriveEntry(path: path, name: DriveLogic.rootName(path, DriveWho(store)), kind: "folder", access: "read"))
          return
        }
        do {
          opened = .file(try await store.driveInfo(path))
          return
          // not there, or not theirs to open: it may still be a note
        } catch let e as API.Failure where [400, 403, 404].contains(e.status) {}
      }
      if !ref.notes.isEmpty {
        try await store.refreshNotes()
        let agents = store.agents.map { (id: $0.id, handle: $0.handle) }
        if let note = ref.notes.lazy.compactMap({ MessageLink.note($0, in: store.notes.map(\.path), agents: agents) }).first {
          opened = .note(note)
          return
        }
      }
      failure = !MessageLink.named(ref, in: files).isEmpty ? "Several files have that name. Open one below." : note == nil ? "That file isn't there." : "That note isn't there."
    } catch is Store.Stale {
    } catch is CancellationError {
    } catch is API.AuthenticationExpired {
      // signing out already says so
    } catch {
      failure = note == nil ? "Couldn't open that file." : "Couldn't open that note."
    }
  }
}

/** Sends the links in a message's words to `MessageActions.open`; web links are left to the phone. */
struct MessageLinks: ViewModifier {
  @Environment(Store.self) private var store
  @Environment(\.messageActions) private var actions
  var channelId: String
  var author: Actor
  var files: [MessageLink.File] = []

  /** as on the web: in a chat with an agent, "person/" is whose chat it is; elsewhere it's only certain with one person here */
  private var owners: MessageLink.Owners {
    if author.kind == .user { return .init(me: "people/\(author.id)", person: "people/\(author.id)") }
    let channel = store.channels.first { $0.id == channelId }
    let people = store.members.filter { $0.role != "guest" }
    let parts = channel?.kind == "dm" ? channel?.name.split(separator: ":").map(String.init) : nil
    let person = channel?.kind == "dm" ? (parts?.count ?? 0 > 1 ? parts?[1] : nil) : people.count == 1 ? people[0].id : nil
    return .init(me: "agents/\(author.id)", person: person.map { "people/\($0)" })
  }

  func body(content: Content) -> some View {
    content.environment(\.openURL, OpenURLAction { url in
      if url.scheme == nil && url.absoluteString.lowercased().hasPrefix("www."), let web = URL(string: "https://\(url.absoluteString)") { return .systemAction(web) }
      guard let link = MessageLink.inApp(url) else { return .systemAction }
      guard let actions else { return .discarded }
      Task { await actions.open(link, owners: owners, files: files, store: store) }
      return .handled
    })
  }
}

/**
 * What was pointed at, in a sent message: pictures three across, the number and name on each (the web's
 * MessagePicks.tsx). One without a picture is a quiet tile with its name. A tap opens it large.
 */
struct MessagePicks: View {
  var picks: [ScreenPick]
  var fileNames: [String: String] = [:]
  @State private var viewing: PickViewing?

  static func isPicture(_ fileId: String, of picks: [ScreenPick]) -> Bool { picks.contains { $0.fileId == fileId || $0.aroundFileId == fileId } }

  var body: some View {
    let columns = min(3, picks.count)
    VStack(spacing: 4) {
      ForEach(Array(stride(from: 0, to: picks.count, by: max(1, columns))), id: \.self) { row in
        HStack(spacing: 4) {
          ForEach(row..<row + columns, id: \.self) { i in
            if i < picks.count { tile(i) } else { Color.clear.aspectRatio(PickTile.shape, contentMode: .fit) }
          }
        }
      }
    }
    .frame(maxWidth: CGFloat(columns) * PickTile.width + CGFloat(max(0, columns - 1)) * 4)
    .fullScreenCover(item: $viewing) { v in PickViewer(items: v.items, start: v.start) }
  }

  private func tile(_ i: Int) -> some View {
    let pick = picks[i]
    return Button {
      viewing = PickViewing(items: picks.map { PickViewer.Item(pick: $0, fileName: $0.fileId.flatMap { fileNames[$0] }) }, start: i)
    } label: {
      PickTile(pick: pick, fileName: pick.fileId.flatMap { fileNames[$0] })
    }
    .buttonStyle(.plain)
    .accessibilityLabel(pick.fileId != nil ? "Picture \(pick.n), \(pick.name)" : "\(pick.n), \(pick.name), no picture")
  }
}

struct PickTile: View {
  var pick: ScreenPick
  var fileName: String?
  static let width: CGFloat = 112
  static let shape: CGFloat = 112 / 76

  var body: some View {
    PickPicture(pick: pick, fileName: fileName) { image, failed in
      // its own shape first, so a wide or tall picture never changes the tile
      // the bubble's own ink
      Rectangle().fill(.foreground).opacity(0.14)
        .aspectRatio(Self.shape, contentMode: .fit)
        .overlay {
          if let image { Image(uiImage: image).resizable().scaledToFill() }
          else if pick.fileId == nil || failed {
            VStack(spacing: 1) {
              Text(pick.name).font(.system(size: 12, weight: .medium)).lineLimit(2).multilineTextAlignment(.center)
              if pick.fileId == nil { Text("No picture").font(.system(size: 11)).opacity(0.7) }
            }
            .padding(.horizontal, 8).padding(.top, 12)
          }
        }
        .overlay(alignment: .bottom) {
          if image != nil {
            Text(pick.name).font(.system(size: 11)).foregroundStyle(.white).lineLimit(1)
              .padding(.horizontal, 6).padding(.vertical, 2)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(.black.opacity(0.7))
          }
        }
        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(alignment: .topLeading) { PickNumber(n: pick.n, size: 15, ringed: true).padding(5) }
        .contentShape(Rectangle())
    }
  }
}

/** Message bodies are Markdown: headings, lists, tables, code and quotes are drawn (MessageBlocks); plain writing is one Text. */
struct MarkdownText: View {
  var source: String
  /** its author changed it: "(edited)" at the end, like the web app */
  var edited = false
  /** off in a chat bubble, where press and hold opens the message's menu (Copy is there) */
  var selectable = true
  /** it's still being written: one too long to show whole shows its newest part */
  var live = false
  /** how many times Show more was tapped, plus one */
  @State private var pages = 1
  @Environment(\.keepsPlace) private var keepsPlace
  init(_ s: String, edited: Bool = false, selectable: Bool = true, live: Bool = false) { source = s; self.edited = edited; self.selectable = selectable; self.live = live }

  var body: some View {
    let pieces = Self.pieces(source)
    let shown = Self.shown(pieces, upTo: Self.mostShown * pages, newest: live)
    if pieces.count == 1 {
      MarkdownPiece(source: source, edited: edited, selectable: selectable)
    } else {
      // One Text is painted into one image as tall as the message: hundreds of MB for a long reply,
      // repainted on every streamed word, and iOS kills the app. Paragraph-sized pieces keep each
      // image small, and while a reply streams in only its last piece repaints.
      VStack(alignment: .leading, spacing: 0) {
        ForEach(shown, id: \.self) { i in
          MarkdownPiece(source: pieces[i].drawn, edited: edited && i == pieces.count - 1, selectable: selectable,
                        joinTop: pieces[i].joinsAbove, joinBottom: i + 1 < pieces.count && pieces[i + 1].joinsAbove)
            .padding(.top, pieces[i].gap && i > shown.lowerBound ? Self.paragraphGap : 0)
        }
        if !live && shown.upperBound < pieces.count {
          Button("Show more") { keepsPlace?(); pages += 1 }.buttonStyle(.plain).font(.system(size: 15, weight: .semibold)).padding(.vertical, 10)
            .accessibilityIdentifier("message-more")
        }
      }
    }
  }

  /**
   * At most about this much of one message is built at a time (UTF-8 bytes): more than anyone can post, but an
   * agent's reply has no limit, and measuring a megabyte of it takes longer than iOS waits before ending the app.
   */
  static let mostShown = 48_000

  /** Which pieces are built: the first ones up to `limit`, or the last. Always at least one. */
  static func shown(_ pieces: [Piece], upTo limit: Int, newest: Bool) -> Range<Int> {
    var total = 0, count = 0
    for piece in newest ? AnySequence(pieces.reversed()) : AnySequence(pieces) {
      total += piece.text.utf8.count
      if count > 0 && total > limit { break }
      count += 1
    }
    return newest ? (pieces.count - count)..<pieces.count : 0..<count
  }

  struct Piece: Equatable {
    var text: String
    /** cut at a blank line: one empty line's space above it */
    var gap = false
    /** cut inside one very long line: it carries on from the piece before, with no line break between them */
    var continues = false
    /** cut inside a ``` block: it starts with the block's fence opened again (the piece before closes it) */
    var reopened = false
    /**
     * cut inside a table, or a block the splitter doesn't open again: what's read above this piece so it's
     * still drawn as one (the table's header, or a fence). Not part of the message's words.
     */
    var head: String?

    /** what the piece is drawn from */
    var drawn: String { head.map { $0 + "\n" + text } ?? text }
    /** its code block started in the piece before */
    var joinsAbove: Bool { !gap && (reopened || head?.first == "`" || head?.first == "~") }
  }

  /** the longest header or fence repeated above a later piece */
  static let longestHead = 600

  /** Has something drawn as blocks (a heading, a list, a table, code). Remembered: a row asks each time it's drawn. */
  static func laidOut(_ source: String) -> Bool {
    let key = source as NSString
    if let hit = blocky.object(forKey: key) { return hit.boolValue }
    let found = MarkdownBlock.split(String(source.prefix(mostShown))).contains { if case .paragraph = $0 { false } else { true } }
    blocky.setObject(NSNumber(value: found), forKey: key)
    return found
  }
  nonisolated(unsafe) private static let blocky: NSCache<NSString, NSNumber> = {
    let cache = NSCache<NSString, NSNumber>()
    cache.countLimit = 600
    return cache
  }()

  /** the blank line between two pieces: one line of the 15pt text */
  static let paragraphGap = UIFont.systemFont(ofSize: 15).lineHeight

  /** about this many characters to a piece */
  static let pieceSize = 1500

  /** no piece is longer than this (UTF-8 bytes), whatever the message looks like */
  static let hardCap = pieceSize * 3

  /** room for code a piece cut inside a ``` block keeps besides its two fences; a longer fence isn't copied (nor is one whose opening line can't share a piece with its closing copy) */
  static let minLine = 256

  /**
   * A long message cut into pieces of about `pieceSize` characters: at its blank lines (outside a ```
   * block), where the blank lines become the gap between pieces. Past `hardCap` a piece is always cut,
   * at a line break (inside a ``` block too: the block is closed there and opened again, so both halves
   * still show as code; a fence so long that its closing and opened-again copies leave no room for code,
   * or whose opening line with its info string leaves no room for the closing copy, isn't copied, and
   * that block is cut like plain lines), or, for one line longer than that, inside the
   * line. Windows line ends (\r\n, one Character in Swift, so never equal to "\n") and other line breaks
   * count as line breaks.
   * A short message is one piece.
   *
   * A message that slipped through as one piece (a CRLF log, a code block with blank lines, one huge
   * line) was drawn as one image as tall as the reply, which is how iOS ends up killing the app.
   */
  static func pieces(_ raw: String) -> [Piece] {
    guard raw.utf8.count > pieceSize else { return [Piece(text: raw)] }
    let source = raw.replacingOccurrences(of: "\r\n", with: "\n")
    var pieces: [Piece] = []
    var lines: [Substring] = []
    var size = 0
    /** the size of a piece before anything is in it (an opened-again fence) */
    var base = 0
    var fenced = false
    /** the ``` run that opened the block being read */
    var fence = "```"
    /**
     * a block's fence can close one piece and open the next while leaving room for code, and its opening
     * line (info string and all) fits in a piece with the closing copy: a cut there wraps
     */
    func rewraps(_ f: String, opening: Substring) -> Bool {
      2 * (f.utf8.count + 1) + minLine <= hardCap && opening.utf8.count + 1 + f.utf8.count <= hardCap
    }
    /** the block being read is closed and opened again at a cut (decided once, when it opens) */
    var blockWraps = false
    /** inside a block whose cuts close and open its fence again */
    var wrapped: Bool { fenced && blockWraps }
    var blankRun = 0
    var gap = false
    var continues = false
    var reopened = false
    var head: String?
    /** the ~~~ run of a block being read: it isn't closed and opened again like ```, but it is one */
    var tilde: Substring?
    /** the header and "|---|" lines of the table being read */
    var table: String?
    /** the line before this one */
    var above = ""
    /** what a piece starting with `next` (a line's words) has to be read under */
    func carried(_ next: String) -> String? {
      let found: String? = if let tilde { String(tilde) }
        else if fenced { blockWraps ? nil : "```" }
        else if next.contains("|") { table ?? (MarkdownBlock.tableAligns(head: above, under: next) != nil ? above : nil) }
        else { nil }
      return found.flatMap { $0.utf8.count <= longestHead ? $0 : nil }
    }
    func cut(dropping blanks: Int, nextGap: Bool, nextContinues: Bool = false, nextHead: String? = nil) {
      let wrap = wrapped
      if wrap { lines.append(Substring(fence)) }
      pieces.append(Piece(text: lines.dropLast(blanks).joined(separator: "\n"), gap: gap, continues: continues, reopened: reopened, head: head))
      lines = wrap ? [Substring(fence)] : []
      size = wrap ? fence.utf8.count + 1 : 0
      base = size
      gap = nextGap
      continues = nextContinues
      reopened = wrap
      head = nextHead
    }
    for line in source.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      let n = line.utf8.count + 1
      // a line too long for any piece, even wrapped in its block's fences: it gets pieces of its own
      let lineCap = hardCap - (wrapped ? 2 * (fence.utf8.count + 1) : 0)
      if n - 1 > lineCap {
        let plain = !fenced && tilde == nil
        if size > base { cut(dropping: plain ? blankRun : 0, nextGap: plain && blankRun > 0, nextHead: carried("")) }
        let parts = hardSplit(line, cap: lineCap)
        for (k, part) in parts.enumerated() {
          lines.append(part)
          size += part.utf8.count + 1
          if k < parts.count - 1 { cut(dropping: 0, nextGap: false, nextContinues: true, nextHead: carried("")) }
        }
        blankRun = 0
        continue
      }
      let opens = !fenced && tilde == nil && trimmed.hasPrefix("```") && MarkdownBlock.openingFence(trimmed) != nil
      // only a bare run at least as long closes it: ``` inside a ```` block is code
      let closes = fenced && trimmed.hasPrefix(fence) && trimmed.allSatisfy { $0 == "`" }
      let fenceAfter = opens ? String(trimmed.prefix { $0 == "`" }) : fence
      let fencedAfter = opens || (fenced && !closes)
      let wrapsAfter = opens ? rewraps(fenceAfter, opening: line) : blockWraps
      let closing = fencedAfter && wrapsAfter ? fenceAfter.utf8.count + 1 : 0
      let plain = !fenced && tilde == nil
      if !trimmed.isEmpty && size > base && blankRun > 0 && plain && size >= pieceSize {
        cut(dropping: blankRun, nextGap: true)
      } else if size > base && size + n + closing > hardCap {
        let atBlank = !trimmed.isEmpty && blankRun > 0 && plain
        cut(dropping: atBlank ? blankRun : 0, nextGap: atBlank, nextHead: atBlank ? nil : carried(trimmed))
      }
      if trimmed.isEmpty {
        blankRun += 1
      } else {
        blankRun = 0
        if opens || closes {
          fenced = opens
          if opens { fence = fenceAfter; blockWraps = wrapsAfter }
        } else if let run = tilde {
          if trimmed.hasPrefix(run) && trimmed.allSatisfy({ $0 == "~" }) { tilde = nil }
        } else if !fenced && trimmed.hasPrefix("~~~") {
          tilde = line.drop { $0 == " " }.prefix { $0 == "~" }
        }
      }
      if fenced || tilde != nil || !trimmed.contains("|") {
        table = nil
      } else if table == nil && MarkdownBlock.tableAligns(head: above, under: trimmed) != nil {
        table = above + "\n" + trimmed
      }
      above = trimmed
      lines.append(line)
      size += n
    }
    if size > base || pieces.isEmpty {
      // a block still open at the end is left as written (it's still being streamed, or never closed)
      fenced = false
      cut(dropping: 0, nextGap: false)
    }
    return pieces
  }

  /** One line cut into parts of at most `cap` UTF-8 bytes, at Character boundaries (Unicode scalars for one giant Character). */
  static func hardSplit(_ line: Substring, cap: Int) -> [Substring] {
    var parts: [Substring] = []
    var start = line.startIndex
    var size = 0
    var i = line.startIndex
    while i < line.endIndex {
      let next = line.index(after: i)
      let n = line.utf8[i..<next].count
      if size + n > cap && size > 0 {
        parts.append(line[start..<i])
        start = i
        size = 0
      }
      if n > cap {
        // one Character bigger than a whole piece (thousands of combining marks): cut its scalars
        var s = i
        var bytes = 0
        for idx in line.unicodeScalars[i..<next].indices {
          let b = line.unicodeScalars[idx].utf8.count
          // sliced through the scalar view: a Substring subscript would round these back to the Character's start
          if bytes + b > cap && bytes > 0 { parts.append(Substring(line.unicodeScalars[s..<idx])); s = idx; bytes = 0 }
          bytes += b
        }
        parts.append(Substring(line.unicodeScalars[s..<next]))
        start = next
        size = 0
      } else {
        size += n
      }
      i = next
    }
    if start < line.endIndex || parts.isEmpty { parts.append(line[start..<line.endIndex]) }
    return parts
  }

  /** Parsed pieces by their text: a reply streaming in re-parses only its last piece, not all of it on every word. */
  private final class Parsed {
    let value: AttributedString
    init(_ value: AttributedString) { self.value = value }
  }
  nonisolated(unsafe) private static let parsed: NSCache<NSString, Parsed> = {
    let cache = NSCache<NSString, Parsed>()
    cache.countLimit = 600
    // a reply being written leaves every step of its last piece behind: about 4 MB of text at most
    cache.totalCostLimit = 4_000_000
    return cache
  }()

  /** The message's words with its inline Markdown applied. */
  static func attributed(_ source: String) -> AttributedString {
    let key = source as NSString
    if let hit = parsed.object(forKey: key) { return hit.value }
    let s = parse(source)
    parsed.setObject(Parsed(s), forKey: key, cost: source.utf8.count)
    return s
  }

  /** Not remembered: MessageBlocks keeps a whole piece's blocks together. */
  nonisolated static func parse(_ source: String) -> AttributedString {
    var opts = AttributedString.MarkdownParsingOptions()
    opts.interpretedSyntax = .inlineOnlyPreservingWhitespace
    opts.failurePolicy = .returnPartiallyParsedIfPossible
    var s = (try? AttributedString(markdown: MessageLink.written(source), options: opts)) ?? AttributedString(source)
    for run in s.runs where run.inlinePresentationIntent?.contains(.code) == true {
      s[run.range].font = .system(size: 15, design: .monospaced)
      s[run.range].backgroundColor = Color(.secondarySystemFill)
    }
    return s
  }
}

/** One piece of a message's text (all of a short one): its words, styled, as one Text. */
private struct MarkdownPiece: View, Equatable {
  var source: String
  var edited: Bool
  var selectable: Bool
  var joinTop = false
  var joinBottom = false
  /** in a message bubble: 14.5pt on a 20pt line (board "Chat bubbles: smaller"), else 15pt */
  @Environment(\.inBubble) private var inBubble

  nonisolated static func == (a: MarkdownPiece, b: MarkdownPiece) -> Bool { a.source == b.source && a.edited == b.edited && a.selectable == b.selectable && a.joinTop == b.joinTop && a.joinBottom == b.joinBottom }

  private var size: CGFloat { inBubble ? 14.5 : 15 }
  private var spacing: CGFloat { inBubble ? 20 - UIFont.systemFont(ofSize: 14.5).lineHeight : 0 }

  var body: some View {
    if let blocks = DrawnBlock.of(source) {
      MessageBlocks(blocks: blocks, size: size, spacing: spacing, edited: edited, joinTop: joinTop, joinBottom: joinBottom)
        .modifier(Selectable(on: selectable))
    } else {
      Group {
        if edited {
          Text(MarkdownText.attributed(source)) + Text(" (edited)").font(.caption).foregroundStyle(.tertiary)
        } else {
          Text(MarkdownText.attributed(source))
        }
      }
        .font(.system(size: size))
        .lineSpacing(spacing)
        .modifier(Selectable(on: selectable))
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private struct Selectable: ViewModifier {
    var on: Bool
    func body(content: Content) -> some View {
      if on { content.textSelection(.enabled) } else { content }
    }
  }
}

/** What an agent changed for you (a setting, an item, a note), one line each, with Undo. */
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
  /** all of its details are open */
  @State private var more = false
  /** its details are longer than what shows at first; nil until that's measured */
  @State private var cut: Bool?
  @Environment(\.keepsPlace) private var keepsPlace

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
    } else if let full = approval.fullAccess {
      if inList { FullAccessContent(approval: approval, request: full).padding(.vertical, 6) } else { FullAccessCard(approval: approval, request: full) }
    } else if inList {
      (storage != nil ? AnyView(storageContent) : AnyView(content)).padding(.vertical, 6)
    } else if storage != nil {
      ChatCardShell(symbol: "lock", label: "Asking for your OK") { storageContent }
    } else {
      ChatCardShell(symbol: "lock", label: login != nil ? "Login request" : "Asking for your OK") { content }
    }
  }

  /**
   * A file on the workspace's storage (a Marketplace item): which file and where, then Allow /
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
        details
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
            if ApprovalText.offersYes(approval, cut: cut, open: more) {
              Button("Approve") { decide(true) }.buttonStyle(CardButtonStyle(prominent: true)).accessibilityIdentifier("approval-approve")
            }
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

  /** What it would do or send: its first lines, and the rest behind the Inbox card's "Show details". */
  @ViewBuilder private var details: some View {
    let text = approval.details
    // enough to tell whether it's cut, without measuring all of a mod's code
    let start = String(text.prefix(2000))
    Group {
      if more {
        // in pieces, like a long message: one Text as tall as this can get is too big to paint
        VStack(alignment: .leading, spacing: 0) {
          ForEach(Array(MarkdownText.pieces(text).enumerated()), id: \.offset) { _, piece in
            Text(piece.text).fixedSize(horizontal: false, vertical: true).padding(.top, piece.gap ? MarkdownText.paragraphGap : 0)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      } else {
        Text(text).lineLimit(ApprovalText.firstLines)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background {
            GeometryReader { box in
              let height = box.size.height
              // the same words without the limit, measured and never drawn
              Text(start).fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: Bool.self) { $0.size.height > height + 1 } action: { cut = $0 || start.count < text.count }
                .hidden()
            }
          }
      }
    }
    .font(.system(size: 14, design: .monospaced))
    .padding(.horizontal, 12).padding(.vertical, 9)
    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Palette.ground))
    // always there while Approve waits for it
    if more || cut == true || !ApprovalText.offersYes(approval, cut: cut, open: more) {
      Button(more ? "Hide details" : "Show details") { keepsPlace?(); more.toggle() }.font(.system(size: 13)).foregroundStyle(Palette.muted).buttonStyle(.plain)
        .accessibilityIdentifier("approval-details")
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

/** An agent's computer in the chat: a card that takes you there when it asked for help, or the screen it's on. */
struct ComputerCard: View {
  var computerId: String
  var request: String?
  var agentId: String? = nil

  var body: some View { ChatComputerCard(computerId: computerId, agentId: agentId, request: request) }
}

enum ApprovalText {
  /** how many lines of its details show at first */
  static let firstLines = 8

  /** Approve is there at once, but a problem report's waits until all that would be sent can be read. `cut` is nil until it's measured. */
  static func offersYes(_ a: Approval, cut: Bool?, open: Bool) -> Bool { a.report == nil || open || cut == false }

  /** "Sam approved this: "go ahead"" (the note only when there is one) */
  static func decided(_ a: Approval, by name: String?) -> String {
    let note = a.note.trimmingCharacters(in: .whitespacesAndNewlines)
    return "\(name ?? "Someone") \(a.status == "approved" ? "approved" : "denied") this\(note.isEmpty ? "." : ": “\(note)”")"
  }
}
