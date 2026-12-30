import SwiftUI

/** The parts of Activity. */
enum ActivityTab: Hashable {
  case all, needs, working, tasks

  /** guests only see what needs them; Tasks is there while the workspace has tasks on */
  static func shown(guest: Bool, tasks: Bool) -> [(ActivityTab, String)] {
    if guest { return [(.needs, "Needs you")] }
    return [(.all, "All"), (.needs, "Needs you"), (.working, "Working now")] + (tasks ? [(.tasks, "Tasks")] : [])
  }

  var id: String {
    switch self {
    case .all: "activity-all"
    case .needs: "activity-needs"
    case .working: "activity-working"
    case .tasks: "activity-tasks"
    }
  }
}

/** Activity, in Explore: what needs you, what's working and your tasks, each on its tab, and all of it on the first. */
struct ActivityPage: View {
  @Environment(Store.self) private var store
  @State private var picked: ActivityTab
  @State private var needs = NeedsYou()

  init(start: ActivityTab = .all) { _picked = State(initialValue: start) }

  /** the picked tab, or the first one this person has */
  private var tab: ActivityTab {
    let shown = ActivityTab.shown(guest: store.role == "guest", tasks: store.features.tasks).map(\.0)
    return shown.contains(picked) ? picked : shown[0]
  }

  var body: some View {
    let tab = Binding(get: { self.tab }, set: { picked = $0 })
    Group {
      switch self.tab {
      case .all: ActivityAll(tab: tab, needs: needs)
      case .needs: InboxView(tab: tab, needs: needs)
      case .working: WorkingNowView(tab: tab)
      case .tasks: TasksView(tab: tab)
      }
    }
    .task(id: store.agents.map { "\($0.id):\($0.status)" }.joined(separator: ",")) { await needs.load(store) }
    .onChange(of: TourRun.shared.nav, initial: true) { if TourRun.shared.active && TourRun.shared.place == .inbox { picked = .needs } }
    // a notification tapped while this is already open
    .onChange(of: store.route) { _, route in if route?.inExplore == true { picked = .needs } }
  }
}

/** The top of every tab: Back, "Activity", the tab's own buttons, and the tabs. */
struct ActivityHead<Trailing: View>: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @Binding var tab: ActivityTab
  /** wider when the right side has two buttons */
  var inset: CGFloat = 64
  @ViewBuilder var trailing: Trailing

  var body: some View {
    let shown = ActivityTab.shown(guest: store.role == "guest", tasks: store.features.tasks)
    VStack(spacing: 0) {
      TopBar(inset: inset) {
        CircleButton(symbol: "chevron.left", label: "Back", id: "activity-back") { dismiss() }
      } center: {
        Text("Activity").font(.system(size: 18, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1).accessibilityAddTraits(.isHeader)
      } trailing: { trailing.frame(minHeight: 44) }
      if shown.count > 1 {
        KitSeg(options: shown, selection: $tab, label: "What to show", ids: \.id)
          .padding(.horizontal, 16).padding(.bottom, 8)
          .tourTarget("needs-you")
      }
    }
  }
}

/** What waits on you: approvals, computers an agent needs you on, and replies that failed. Kept while Activity is open. */
@MainActor @Observable final class NeedsYou {
  var failures: [StandingFailure] = []
  /** "Not now" on a request to help on a computer: hidden until Activity is opened again; it stays in the chat and on Computers */
  var putOff: Set<String> = []

  private func key(_ c: Computer) -> String { "\(c.id):\(c.help?.at ?? "")" }
  func help(_ store: Store) -> [Computer] { store.canViewComputers ? store.computers.filter { $0.help != nil && !putOff.contains(key($0)) } : [] }
  func notNow(_ c: Computer) { putOff.insert(key(c)) }
  func pending(_ store: Store) -> [Approval] { store.role == "guest" ? [] : store.pendingApprovals }
  func failed(_ store: Store) -> [StandingFailure] { store.role == "guest" ? [] : failures.filter { store.agent($0.agentId)?.status != .busy } }
  func count(_ store: Store) -> Int { help(store).count + pending(store).count + failed(store).count }
  func load(_ store: Store) async { if store.role != "guest" { failures = await store.standingFailures() } }
}

/** The cards of what waits on you, under their heading; nothing when nothing does. */
struct NeedsCards: View {
  @Environment(Store.self) private var store
  var needs: NeedsYou
  var open: (InboxTarget) -> Void

  var body: some View {
    let count = needs.count(store)
    if count > 0 {
      InboxHead(title: "Needs you", right: "\(count)")
      ForEach(needs.help(store)) { c in
        HelpNeedCard(computer: c, open: { open(.computer(c.id)) }, notNow: { needs.notNow(c) })
      }
      ForEach(needs.pending(store)) { a in
        if let apple = a.apple { AppleNeedCard(approval: a, request: apple, openChat: { chat(a.channelId, a.threadId) }) }
        else if a.login != nil { LoginNeedCard(approval: a) }
        else if let full = a.fullAccess { FullAccessCard(approval: a, request: full, wide: true) }
        else { ApprovalNeedCard(approval: a, openChat: { chat(a.channelId, a.threadId) }) }
      }
      ForEach(needs.failed(store)) { f in
        FailedNeedCard(failure: f, openChat: { chat(f.channelId, f.threadId) }, done: { needs.failures.removeAll { $0.runId == f.runId } })
      }
    }
  }

  private func chat(_ channelId: String?, _ threadId: String?) {
    guard let ch = store.channels.first(where: { $0.id == channelId }) else { return }
    open(threadId.map { .thread(ThreadRef(channelId: ch.id, rootId: $0)) } ?? .chat(ch))
  }
}

/** All: what needs you, then what's working, then open tasks. */
private struct ActivityAll: View {
  @Environment(Store.self) private var store
  @Binding var tab: ActivityTab
  var needs: NeedsYou
  @State private var chat: ChatTarget?
  @State private var thread: ThreadRef?
  @State private var computerId: String?
  @State private var session: SessionPlace?
  @State private var task: TaskRef?

  var body: some View {
    let going = WorkingNowView.going(store.work.all)
    let tasks = store.features.tasks ? TasksView.open(store.tasks) : []
    VStack(spacing: 0) {
      ActivityHead(tab: $tab) { EmptyView() }
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          NeedsCards(needs: needs, open: open)
          if !going.isEmpty {
            InboxHead(title: "Working now", right: "\(going.count)")
            ForEach(going) { s in WorkingCard(session: s) { session = .of(s) } }
          }
          if !tasks.isEmpty {
            InboxHead(title: "Tasks", right: "\(tasks.count)")
            CardGroup {
              ForEach(tasks) { t in
                Button { task = TaskRef(id: t.id) } label: { TaskRow(task: t) }.buttonStyle(.plain).accessibilityIdentifier("task-row")
              }
            }
          }
          if going.isEmpty && tasks.isEmpty && needs.count(store) == 0 {
            if store.work.loaded || store.work.error != nil {
              Text("Nothing going on right now.").font(.system(size: 14)).foregroundStyle(Palette.muted)
            } else {
              ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
            }
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 60)
      }
      .bubbleRefreshSlot()
    }
    .background(Palette.ground.ignoresSafeArea())
    .toolbar(.hidden, for: .navigationBar)
    .navigationBarBackButtonHidden(true)
    .accessibilityIdentifier("screen-activity")
    .task { await load() }
    .bubbleRefresh {
      await store.refreshApprovals()
      await store.refreshComputers()
      await needs.load(store)
      await load()
    }
    .navigationDestination(item: $chat) { ChannelView(channel: $0.channel, draft: $0.draft) }
    .navigationDestination(item: $thread) { ThreadView(ref: $0) }
    .navigationDestination(item: $computerId) { ComputerDetail(computerId: $0) }
    .navigationDestination(item: $session) { SessionDestination(place: $0) }
    .sheet(item: $task) { TaskSheet(taskId: $0.id) }
  }

  private func load() async {
    await store.refreshWork()
    if store.features.tasks { try? await store.refreshTasks() }
  }

  private func open(_ target: InboxTarget) {
    switch target {
    case .chat(let c): chat = ChatTarget(channel: c, draft: "")
    case .thread(let t): thread = t
    case .computer(let id): computerId = id
    default: break
    }
  }
}
