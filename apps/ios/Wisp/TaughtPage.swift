import SwiftUI

/** What the taught screens share: a tone's colour, the person's clock, the quiet lines, and how things open. */
func taughtTint(_ tone: TaughtLine.Tone?) -> Color {
  switch tone {
  case .ok: Palette.statusOnlineText
  case .bad: Palette.red
  case nil: Palette.faint
  }
}

extension Store {
  var taughtClock: TaughtDates.Clock { prefs?.clock.flatMap(TaughtDates.Clock.init) ?? .auto }
}

/** A quiet line about the whole task: what's going on, and what to do about it. */
struct TaughtNoteLine: View {
  @Environment(Store.self) private var store
  var text: String
  var bad = false
  /** the agent at work */
  var agent: Agent? = nil
  var actions: [(title: String, run: () -> Void)] = []

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 10) {
        if let agent { AgentAvatar(agent: agent, size: 22, showStatus: false) }
        Text(text).font(.system(size: 14)).foregroundStyle(bad ? Palette.red : Palette.muted).fixedSize(horizontal: false, vertical: true)
        Spacer(minLength: 0)
      }
      .padding(.vertical, actions.isEmpty ? 6 : 0).padding(.top, actions.isEmpty ? 0 : 6)
      if !actions.isEmpty {
        HStack(spacing: 20) {
          ForEach(actions.indices, id: \.self) { i in
            Button(actions[i].title, action: actions[i].run)
              .font(.system(size: 14, weight: .semibold)).foregroundStyle(Palette.accent).frame(minHeight: 44).buttonStyle(.plain)
          }
        }
      }
    }
    .padding(.horizontal, 4)
  }
}

/** A taught task's page (web TaughtPage.tsx): `.task` for one task, `.sending` while a recording goes up. */
struct TaughtPage: View {
  enum What: Hashable { case task(String), sending }
  @State private var taskId: String?

  init(_ what: What) {
    if case .task(let id) = what { _taskId = State(initialValue: id) }
  }

  var body: some View {
    if let taskId { TaughtTaskPage(taskId: taskId).id(taskId) }
    else { TaughtSendingPage { taskId = $0 } }
  }
}

/** The recorded steps as they go up, before there's a task. */
struct TaughtSendingPage: View {
  /** the task it became: the page turns into that task's */
  var arrived: (String) -> Void
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State private var seen = false

  enum Next: Equatable { case open(String), leave, stay }
  /** `seen`: something was on its way while this page showed. Gone without becoming a task, it was thrown away. */
  static func next(arrived: String?, there: Bool, seen: Bool) -> Next {
    if let arrived { return .open(arrived) }
    return !there && seen ? .leave : .stay
  }

  var body: some View {
    let sending = store.taughtSending
    KitPage("", spacing: 14) {
      if let now = sending.now {
        TaughtSendingContent(now: now, agent: store.agent(now.agentId), tryAgain: { Task { await sending.sendAgain() } }, throwAway: { sending.throwAway() })
      } else {
        TaughtNoteLine(text: "Sending…")
      }
    }
    // the first look waits its turn: the page that opened this starts the send in a task of its own, and until
    // that has begun, `arrived` may still be an earlier recording's
    .task { look() }
    .onChange(of: Seen(arrived: sending.arrived, there: sending.now != nil)) { look() }
  }

  private struct Seen: Equatable { var arrived: String?; var there: Bool }

  private func look() {
    let sending = store.taughtSending
    let there = sending.now != nil
    switch Self.next(arrived: sending.arrived, there: there, seen: seen) {
    case .open(let id):
      sending.arrivedSeen()
      arrived(id)
    case .leave: dismiss()
    case .stay: if there { seen = true }
    }
  }
}

struct TaughtSendingContent: View {
  var now: TaughtSending.Sending
  var agent: Agent?
  var tryAgain: () -> Void
  var throwAway: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      TaughtTitle(name: now.recording.name.isEmpty ? "New task" : now.recording.name)
      if let error = now.error {
        TaughtNoteLine(text: error, bad: true)
        HStack(spacing: 10) {
          KitPill(title: "Try again", main: true, grow: true, action: tryAgain).disabled(now.busy)
          KitPill(title: "Throw away", grow: true, action: throwAway)
        }
      } else {
        TaughtNoteLine(text: "Sending…", agent: agent)
      }
      TaughtShownList(recording: now.recording)
    }
  }
}

/** A task's name at the top of its page; tapped to change it, when it can be. */
struct TaughtTitle: View {
  var name: String
  var status: TaughtLine? = nil
  var rename: (() -> Void)? = nil

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let rename {
        Button(action: rename) { title }.buttonStyle(.plain).accessibilityHint("Changes the name")
      } else {
        title
      }
      if let status { Text(status.text).font(.system(size: 14)).foregroundStyle(taughtTint(status.tone)) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 4)
  }

  private var title: some View {
    Text(name).font(.system(size: 24, weight: .semibold)).foregroundStyle(Palette.text).multilineTextAlignment(.leading).accessibilityAddTraits(.isHeader)
  }
}

// MARK: opening the chat, and showing it a task

struct TaughtChat: Hashable {
  var channel: Channel
  var threadId: String?
}

extension Store {
  /** Where a task's work is: where it was asked, else their chat with the agent. */
  func taughtChat(agentId: String, channelId: String?, threadId: String?) async -> TaughtChat? {
    if let channelId {
      if !channels.contains(where: { $0.id == channelId }) { await refreshChannels() }
      if let channel = channels.first(where: { $0.id == channelId }) { return TaughtChat(channel: channel, threadId: threadId) }
    }
    guard let agent = agent(agentId), let channel = try? await dm(with: agent) else { return nil }
    return TaughtChat(channel: channel, threadId: nil)
  }
}

extension View {
  func taughtChat(_ chat: Binding<TaughtChat?>) -> some View {
    navigationDestination(item: chat) { to in
      if let thread = to.threadId { ThreadView(ref: ThreadRef(channelId: to.channel.id, rootId: thread)) }
      else { ChannelView(channel: to.channel) }
    }
  }

  /**
   * "Teach a task" and "Record again" from a phone: on the agent's own computer. Set `asked` to start; the
   * computer's page opens to record, or why it can't is said here.
   */
  func taughtTeaching(_ asked: Binding<TaughtShow?>, agent: Agent?) -> some View {
    modifier(TaughtTeaching(asked: asked, agent: agent))
  }
}

/** Show the agent a task, or one step of one once more. */
struct TaughtShow: Equatable {
  var again: TaughtAgain? = nil
}

private struct TaughtTeaching: ViewModifier {
  @Binding var asked: TaughtShow?
  var agent: Agent?
  @Environment(Store.self) private var store
  @State private var recording: TaughtRecordTarget?
  @State private var settingUp = false
  @State private var why: TaughtNotNow?

  func body(content: Content) -> some View {
    content
      .onChange(of: asked) { _, show in
        guard let show else { return }
        asked = nil
        guard let agent else { return }
        Task {
          if let no = await store.teachNotNow(agent, again: show.again != nil) { why = no }
          else if let computer = agent.computerId { recording = TaughtRecordTarget(computerId: computer, agentId: agent.id, again: show.again) }
        }
      }
      .alert("Show \(agent?.name ?? "your agent") a task", isPresented: Binding(get: { why != nil }, set: { if !$0 { why = nil } }), presenting: why) { no in
        if no.offer == .setUp {
          Button("Set up a computer") { settingUp = true }
          Button("Cancel", role: .cancel) {}
        } else {
          Button("OK", role: .cancel) {}
        }
      } message: { Text($0.why) }
      .navigationDestination(item: $recording) { ComputerDetail(computerId: $0.computerId, agentId: $0.agentId, start: .teach, again: $0.again) }
      .navigationDestination(isPresented: $settingUp) { if let agent { AgentComputerView(agent: agent) } }
  }
}

private struct TaughtRecordTarget: Hashable {
  var computerId: String
  var agentId: String
  var again: TaughtAgain?
  static func == (a: Self, b: Self) -> Bool { a.computerId == b.computerId && a.agentId == b.agentId && a.again == b.again }
  func hash(into h: inout Hasher) { h.combine(computerId); h.combine(agentId); h.combine(again?.stepId) }
}

// MARK: one task

struct TaughtTaskPage: View {
  var taskId: String
  @Environment(Store.self) private var store
  @Environment(\.scenePhase) private var scene

  var body: some View {
    let keeper = store.taughtKeeper(taskId)
    VStack(spacing: 0) {
      if let task = keeper.task, keeper.phase != .missing {
        if task.plan != nil { TaughtPlanPage(keeper: keeper, task: task) }
        else { TaughtWritingPage(keeper: keeper, task: task) }
      } else {
        KitPage("", spacing: 14) {
          if keeper.phase == .missing { TaughtNoteLine(text: "That task isn't here.") }
          else if keeper.phase == .failed {
            TaughtNoteLine(text: keeper.error ?? "", bad: true)
            KitPill(title: "Try again") { Task { await keeper.load() } }
          } else {
            TaughtNoteLine(text: "Loading…")
          }
        }
      }
    }
    .onAppear { keeper.start() }
    .onDisappear { keeper.leave() }
    // put away: their change is sent while the app still runs
    .onChange(of: scene) { _, now in if now != .active { Task { await keeper.flush() } } }
  }
}

/** Before there's a plan: the agent is writing it up, or it stopped; the recorded steps meanwhile. */
struct TaughtWritingPage: View {
  var keeper: TaughtKeeper
  var task: TaughtTask
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State private var error: String?
  @State private var deleting = false
  @State private var chat: TaughtChat?

  private var agent: Agent? { store.agent(task.agentId) }

  var body: some View {
    KitPage("", spacing: 14, trailing: {
      Menu {
        Button("Open chat", systemImage: "bubble.left") { openChat() }
        Divider()
        Button("Delete", systemImage: "trash", role: .destructive) { deleting = true }
      } label: { CircleLabel(symbol: "ellipsis", interactive: false) }
      .accessibilityLabel("More")
    }) {
      TaughtWritingContent(task: task, agent: agent, error: error, openChat: openChat,
                           tryAgain: { Task { error = await keeper.writeAgain("") } },
                           mark: task.version > 0 ? nil : { id, left, important in Task { error = await keeper.markStep(id, left: left, important: important) } })
    }
    .taughtChat($chat)
    .confirmationDialog("Delete “\(TaughtViewRules.name(task))”?", isPresented: $deleting, titleVisibility: .visible) {
      Button("Delete", role: .destructive) {
        Task {
          error = await keeper.delete()
          if error == nil { store.forgetTaughtKeeper(task.id); dismiss() }
        }
      }
    } message: { Text("\(agent?.name ?? "Your agent") forgets how to do it.") }
  }

  private func openChat() {
    Task { chat = await store.taughtChat(agentId: task.agentId, channelId: task.chat?.channelId, threadId: task.chat?.threadId) }
  }
}

struct TaughtWritingContent: View {
  var task: TaughtTask
  var agent: Agent?
  var error: String?
  var openChat: () -> Void
  var tryAgain: () -> Void
  var mark: ((_ id: String, _ left: Bool?, _ important: Bool?) -> Void)?

  var body: some View {
    let name = agent?.name ?? "Your agent"
    VStack(alignment: .leading, spacing: 14) {
      TaughtTitle(name: TaughtViewRules.name(task))
      if task.writing {
        TaughtNoteLine(text: "\(name) is writing it up", agent: agent, actions: [("Open chat", openChat)])
      } else {
        TaughtNoteLine(text: task.stopped ?? "It isn't written up yet.", bad: task.stopped != nil, actions: [("Try again", tryAgain), ("Open chat", openChat)])
      }
      if let error { TaughtNoteLine(text: error, bad: true) }
      TaughtShownList(recording: task.recording, mark: mark)
    }
  }
}
