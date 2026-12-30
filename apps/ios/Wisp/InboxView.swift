import SwiftUI

/** Needs you, a tab of Activity: everything agents asked you, and (behind Done) what was decided and finished. */
struct InboxView: View {
  @Environment(Store.self) private var store
  @Binding var tab: ActivityTab
  var needs: NeedsYou
  @State private var showDone = false
  @State private var chat: ChatTarget?
  @State private var thread: ThreadRef?
  @State private var agentPage: Agent?
  @State private var harnessesOpen = false
  @State private var computerId: String?
  @State private var addingAgent = false
  @State private var creating = false
  @State private var action = FormAction()

  /** the setup card above says something is left to do, so "All caught up" would be untrue */
  private var setupPending: Bool {
    guard store.role != "guest" else { return false }
    return store.agents.isEmpty || Readiness.checks(agents: store.agents, devices: store.readyDevices).contains { $0.status == .bad }
  }
  private var canNewTask: Bool { store.canManage && store.features.tasks && !store.agents.isEmpty }

  var body: some View {
    VStack(spacing: 0) {
      ActivityHead(tab: $tab, inset: canNewTask ? 112 : 64) {
        HStack(spacing: 8) {
          CircleButton(symbol: "clock.arrow.circlepath", label: "Done", id: "inbox-done") { showDone = true }
          if canNewTask { CircleButton(symbol: "plus", label: "New task", id: "inbox-new-task") { creating = true } }
        }
      }
      ScrollView {
        VStack(spacing: 12) { sections }
        .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 24)
      }
      .scrollIndicators(.hidden)
    }
    .background(Palette.ground.ignoresSafeArea())
    .toolbar(.hidden, for: .navigationBar)
    .navigationBarBackButtonHidden(true)
    .task { await load() }
    .bubbleRefresh {
      await store.refreshApprovals()
      await store.refreshComputers()
      await needs.load(store)
      await load()
    }
    .navigationDestination(item: $chat) { ChannelView(channel: $0.channel, draft: $0.draft) }
    .navigationDestination(item: $thread) { ThreadView(ref: $0) }
    .navigationDestination(item: $agentPage) { AgentPage(agent: $0) }
    .navigationDestination(isPresented: $harnessesOpen) { HarnessesView() }
    .navigationDestination(isPresented: $showDone) { KitPage("Done", spacing: 12) { InboxDone() } }
    .navigationDestination(item: $computerId) { ComputerDetail(computerId: $0) }
    // a new agent has already said hello in its DM, so that's where you land
    .sheet(isPresented: $addingAgent) { AddAgent { agent in Task { if let ch = try? await store.dm(with: agent) { chat = ChatTarget(channel: ch, draft: "") } else { chat = nil; agentPage = agent } } } }
    .sheet(isPresented: $creating) { NewTaskView() }
    .managementAlert(action)
  }

  @ViewBuilder private var sections: some View {
    let others = !store.workingAgents.isEmpty || !store.unreadChats.isEmpty || !store.recentChats.isEmpty || !store.tasksToCheck.isEmpty
    let caughtUp = needs.count(store) == 0
    NeedsCards(needs: needs, open: open)
    InboxSections(caughtUp: caughtUp, open: open)
    if caughtUp, store.unreadChats.isEmpty, store.workingAgents.isEmpty, !setupPending { CaughtUp(compact: others || !store.agents.isEmpty) }
  }

  /** The pieces the sections show that the app doesn't already keep fresh. */
  private func load() async {
    try? await store.refreshOnboarding()
    if store.features.tasks { try? await store.refreshTasks() }
    if store.features.background { try? await store.refreshAllowance() }
    for c in store.unreadChats.prefix(8) + store.recentChats where store.messages[c.id] == nil {
      try? await store.loadMessages(c.id)
    }
  }

  private func open(_ target: InboxTarget) {
    switch target {
    case .chat(let c): chat = ChatTarget(channel: c, draft: "")
    case .thread(let t): thread = t
    case .agent(let a): agentPage = a
    case .devices: store.route = .device(id: nil)
    case .harnesses: harnessesOpen = true
    case .addAgent: addingAgent = true
    case .computer(let id): computerId = id
    case .tasks: tab = .tasks
    case .dm(let a, let draft): action.run { chat = ChatTarget(channel: try await store.dm(with: a), draft: draft) }
    }
  }
}

/** "All caught up": nothing needs you. */
private struct CaughtUp: View {
  var compact: Bool

  var body: some View {
    VStack(spacing: 14) {
      GhostView(look: GhostLook(color: "#a1a1aa", color2: "#a1a1aa"), seed: "caught-up", size: compact ? 56 : 84)
      Text("All caught up").font(.system(size: compact ? 20 : 24, weight: .bold)).foregroundStyle(Palette.text)
      Text("Nothing needs you right now. When an agent wants your OK or needs you on its computer, it shows up here.")
        .font(.system(size: 15)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
    }
    .padding(.horizontal, 24).padding(.vertical, compact ? 20 : 90)
    .frame(maxWidth: .infinity)
    .accessibilityElement(children: .combine)
  }
}

/** What you decided and what finished: the Inbox's history. */
private struct InboxDone: View {
  @Environment(Store.self) private var store

  private struct Line: Identifiable { var id: String; var agent: Agent?; var text: String; var at: String }

  private func lines() -> (decided: [Line], done: [Line]) {
    let decided = store.decidedApprovals.map { a -> Line in
      let who = a.decidedBy == nil || a.decidedBy == store.me?.id ? "You" : (store.members.first { $0.id == a.decidedBy }?.name ?? "Someone")
      let yes = a.status == "approved"
      let text: String
      if let login = a.login { text = yes ? "\(who) allowed sign-in to \(login.site)" : "\(who) said not now to sign-in to \(login.site)" }
      else { text = yes ? "\(who) approved \(a.summary)" : "\(who) said not now to \(a.summary)" }
      return Line(id: a.id, agent: store.agent(a.agentId), text: text, at: a.decidedAt ?? a.createdAt)
    }
    let done = store.finishedTasks.map { t in
      Line(id: t.id, agent: t.toAgentId.flatMap { store.agent($0) }, text: "\(store.agent(t.toAgentId ?? "")?.name ?? "An agent") finished \(t.title)", at: t.updatedAt ?? "")
    }
    return (decided, done)
  }

  private func today(_ l: Line) -> Bool { Wire.date(l.at).map { Calendar.current.isDateInToday($0) } ?? false }

  var body: some View {
    let (decided, done) = lines()
    if decided.isEmpty && done.isEmpty {
      Text("Nothing yet. What you decide and what agents finish shows up here.")
        .font(.system(size: 15)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
        .frame(maxWidth: .infinity).padding(.top, 80)
    }
    group("Decided today", decided.filter(today), card: true)
    group("Decided earlier", decided.filter { !today($0) }, card: true)
    group("Done today", done.filter(today), card: false)
    group("Done earlier", done.filter { !today($0) }, card: false)
  }

  @ViewBuilder private func group(_ title: String, _ items: [Line], card: Bool) -> some View {
    if !items.isEmpty {
      InboxHead(title: title)
      let rows = VStack(spacing: 0) {
        ForEach(Array(items.enumerated()), id: \.element.id) { i, l in
          HStack(spacing: 12) {
            AgentAvatar(agent: l.agent, size: 28, showStatus: false)
            Text(l.text).font(.system(size: 15)).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            if let d = Wire.date(l.at) { Text(ChatList.timeText(d)).font(.system(size: 13)).foregroundStyle(Palette.faint) }
          }
          .padding(.vertical, 10).padding(.horizontal, 4)
          .accessibilityElement(children: .combine)
          if i < items.count - 1 { Rectangle().fill(Palette.separator).frame(height: 1) }
        }
      }
      if card {
        rows.padding(.horizontal, 14).padding(.vertical, 4).background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
      } else {
        rows.padding(.horizontal, 4)
      }
    }
  }
}

// MARK: the cards

/** An agent wants your OK: what it will do, an optional note, Approve / Not now / Open chat. */
struct ApprovalNeedCard: View {
  @Environment(Store.self) private var store
  var approval: Approval
  var openChat: () -> Void
  @State private var note = ""
  @State private var more = false
  @State private var busy = false
  @State private var error: String?

  private var agent: Agent? { store.agent(approval.agentId) }
  private var where_: String? {
    guard let c = store.channels.first(where: { $0.id == approval.channelId }), !c.isDM else { return nil }
    return c.name
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      NeedHead(agent: agent, title: "\(agent?.name ?? "An agent") wants your OK", sub: [where_, Wire.date(approval.createdAt).map { $0.formatted(.relative(presentation: .named)) }].compactMap { $0 }.joined(separator: " · "))
      Text(approval.summary)
        .font(.system(size: 13, design: .monospaced)).foregroundStyle(Palette.text.opacity(0.85))
        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12).padding(.vertical, 10)
        .background(Palette.sheet, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      if !approval.details.isEmpty {
        // a problem report is there in full: with it comes what to look over first
        let report = approval.report != nil
        if !report { Button(more ? "Hide details" : "Show details") { more.toggle() }.font(.system(size: 13)).foregroundStyle(Palette.muted).buttonStyle(.plain) }
        if more || report { details.font(.callout).padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Palette.sheet, in: RoundedRectangle(cornerRadius: 12, style: .continuous)) }
      }
      CardField(placeholder: "Add a note (optional)", text: $note).disabled(busy)
      HStack(spacing: 10) {
        Button("Approve") { decide(true) }.buttonStyle(CardPill(tone: .primary)).accessibilityIdentifier("approve")
        Button("Not now") { decide(false) }.buttonStyle(CardPill(tone: .soft)).accessibilityIdentifier("not-now")
      }
      .disabled(busy)
      Button("Open chat", action: openChat).buttonStyle(CardPill(tone: .ghost)).frame(maxWidth: .infinity)
      if let error { Text(error).font(.caption).foregroundStyle(Palette.red) }
    }
    .padding(16)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
    .accessibilityElement(children: .contain)
  }

  @ViewBuilder private var details: some View {
    if approval.report == nil { MarkdownText(approval.details) } else {
      // word for word what is sent: drawn as Markdown, the address behind a link is hidden. In pieces, since one tall Text is too big to paint
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(MarkdownText.pieces(approval.details).enumerated()), id: \.offset) { _, piece in
          Text(verbatim: piece.text).fixedSize(horizontal: false, vertical: true).padding(.top, piece.gap ? MarkdownText.paragraphGap : 0)
        }
      }
    }
  }

  private func decide(_ yes: Bool) {
    busy = true
    Task {
      do { try await store.decide(approval, approve: yes, note: note.trimmingCharacters(in: .whitespacesAndNewlines)) } catch { self.error = error.localizedDescription }
      busy = false
    }
  }
}

/** An agent wants to sign in with a login from your password manager: only whoever connected it answers. */
struct LoginNeedCard: View {
  @Environment(Store.self) private var store
  var approval: Approval
  @State private var busy = false
  @State private var error: String?

  var body: some View {
    let agent = store.agent(approval.agentId)
    let name = agent?.name ?? "An agent"
    let login = approval.login
    VStack(alignment: .leading, spacing: 12) {
      NeedHead(agent: agent, title: "\(name) wants to sign in to \(login?.site ?? "a site")",
               sub: [login?.username.flatMap { $0.isEmpty ? nil : "Account \($0)" }, "from your password manager"].compactMap { $0 }.joined(separator: " · "))
      Text("Bubble AI types it in on \(name)'s computer, so the password never goes in chat.").font(.system(size: 13)).foregroundStyle(Palette.muted)
      if login?.ownerId != store.me?.id {
        Text("Waiting for \(store.members.first { $0.id == login?.ownerId }?.name ?? "whoever connected it"): only they can let agents use their logins.")
          .font(.system(size: 13)).foregroundStyle(Palette.muted)
      } else {
        HStack(spacing: 10) {
          Button("Allow sign-in") { decide(true) }.buttonStyle(CardPill(tone: .primary)).accessibilityIdentifier("allow-login")
          Button("Not now") { decide(false) }.buttonStyle(CardPill(tone: .soft))
        }
        .disabled(busy)
        Button("Always allow for \(name)") { decide(true, always: true) }.buttonStyle(CardPill(tone: .ghost)).frame(maxWidth: .infinity).disabled(busy)
      }
      if let error { Text(error).font(.caption).foregroundStyle(Palette.red) }
    }
    .padding(16)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
    .accessibilityElement(children: .contain)
  }

  private func decide(_ yes: Bool, always: Bool = false) {
    busy = true
    Task {
      do { try await store.decide(approval, approve: yes, always: always ? true : nil) } catch { self.error = error.localizedDescription }
      busy = false
    }
  }
}

/** An agent asked for a hand on its computer. */
struct HelpNeedCard: View {
  @Environment(Store.self) private var store
  var computer: Computer
  var open: () -> Void
  var notNow: () -> Void

  var body: some View {
    let help = computer.help
    let agent = help.flatMap { store.agent($0.agentId) }
    VStack(alignment: .leading, spacing: 12) {
      NeedHead(agent: agent, title: "\(agent?.name ?? "An agent") needs you on \(computer.name)",
               sub: "Asked for help on a computer" + (help?.at.flatMap(Wire.date).map { " · \($0.formatted(.relative(presentation: .named)))" } ?? ""))
      if let request = help?.request, !request.isEmpty {
        Text("“\(request)”").font(.system(size: 13)).foregroundStyle(Palette.text.opacity(0.9))
          .frame(maxWidth: .infinity, alignment: .leading).padding(12)
          .background(Palette.sheet, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      }
      HStack(spacing: 10) {
        Button("Open computer", action: open).buttonStyle(CardPill(tone: .primary)).accessibilityIdentifier("open-computer")
        Button("Not now", action: notNow).buttonStyle(CardPill(tone: .soft))
      }
    }
    .padding(16)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
    .accessibilityElement(children: .contain)
  }
}


/** A reply that failed and still stands (GET /api/runs/failed): Needs you shows it with its one fix. */
struct StandingFailure: Decodable, Identifiable, Hashable {
  var runId: String
  var agentId: String
  var channelId: String
  var threadId: String?
  var at: String
  var part: Part

  var id: String { runId }

  struct Part: Decodable, Hashable {
    var runId: String?
    var retry: Bool?
    var fix: String?
    var reason: String?
    var why: String?
    var harness: String?
    var nodeId: String?
  }

  var failure: RunFailure {
    RunFailure(runId: part.runId ?? runId, retry: part.retry ?? false, fix: part.fix, reason: part.reason, why: part.why, harness: part.harness, nodeId: part.nodeId)
  }

  /** "Ivy couldn't answer. Codex isn't signed in." */
  static func text(name: String, why: String?) -> String {
    let w = why?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return w.isEmpty ? "\(name) couldn't answer." : "\(name) couldn't answer. \(w)"
  }
}

extension Store {
  /** Failed replies nobody has fixed yet; empty on a hub that doesn't list them. */
  func standingFailures() async -> [StandingFailure] {
    (try? await fetch { try await $0.get("/api/runs/failed", [:]) as [StandingFailure] }) ?? []
  }
}

/** One failed reply on Needs you: who and why, the one fix, and the chat it happened in. */
struct FailedNeedCard: View {
  @Environment(Store.self) private var store
  var failure: StandingFailure
  var openChat: () -> Void
  var done: () -> Void
  @State private var action = FormAction()

  private var agent: Agent? { store.agent(failure.agentId) }

  var body: some View {
    let f = failure.failure
    VStack(alignment: .leading, spacing: 12) {
      Button(action: openChat) {
        NeedHead(agent: agent, title: StandingFailure.text(name: agent?.name ?? "An agent", why: f.why), sub: Wire.date(failure.at).map { $0.formatted(.relative(presentation: .named)) } ?? "")
      }
      .buttonStyle(.plain)
      HStack(spacing: 10) {
        fix(f)
        Button("Open chat", action: openChat).buttonStyle(CardPill(tone: .ghost))
      }
      if let error = action.error { Text(error).font(.caption).foregroundStyle(Palette.red) }
    }
    .padding(16)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("failed-need")
  }

  @ViewBuilder private func fix(_ f: RunFailure) -> some View {
    switch f.action {
    case .install:
      Button(action.busy ? "Installing…" : "Install") {
        action.run {
          guard let harness = f.harness, let node = f.nodeId else { return }
          _ = try await store.installHarness(harness, node: node)
          if f.retry { try await store.retryRun(f.runId) }
          done()
        }
      }
      .buttonStyle(CardPill(tone: .primary)).disabled(action.busy)
    case .signIn:
      NavigationLink {
        if f.fix == "connection" { ModelsSettingsView() }
        else if f.fix == "computer", let agent { AgentComputerView(agent: agent) }
        else { HarnessesView() }
      } label: { Text("Sign in") }
      .buttonStyle(CardPill(tone: .primary))
    case .device:
      if let agent { NavigationLink { AgentComputerView(agent: agent) } label: { Text("Choose device") }.buttonStyle(CardPill(tone: .primary)) }
    case .retry:
      Button("Try again") { action.run { try await store.retryRun(f.runId); done() } }
        .buttonStyle(CardPill(tone: .primary)).disabled(action.busy)
    case .none:
      EmptyView()
    }
  }
}
