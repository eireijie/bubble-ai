import SwiftUI

extension Route {
  /** a route Explore shows (the Inbox and its approvals), not a tab of its own */
  var inExplore: Bool {
    switch self {
    case .inbox, .approval: true
    default: false
    }
  }
}

/** Pages Explore opens by value. */
enum ExplorePage: Hashable { case agents }

/**
 * Explore, the sheet from the compass at the top of Chats: what needs you, what's working and your
 * tasks; your agents and teams; usage and help. Every page that isn't a tab or a setting is here.
 */
struct ExploreSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State private var path = NavigationPath()
  /** the page Show me around opened */
  @State private var tourPage: Tour.Place?
  @State private var browsing = false
  @State private var plans: [PlanUse] = []

  private var guest: Bool { store.role == "guest" }
  private var openTasks: Int { store.tasks.filter { !$0.closed }.count }
  private var finishSetup: Bool {
    guard !guest, let id = store.workspace?.id else { return false }
    return ReadyList.showsFinishSetup(id, agentCount: store.agents.count)
  }

  /** the teams you're in, as the Chats list has them */
  static func teams(_ channels: [Channel]) -> Int { channels.filter { !$0.isDM && $0.joined == true && $0.archivedAt == nil }.count }

  /** The Usage row's hint: the plan closest to running out; else today's share of the daily limit, or its tokens. */
  static func usageHint(_ plans: [PlanUse], today a: Allowance?) -> String {
    if let tight = PlanWords.tightest(plans) { return tight }
    guard let a else { return "" }
    guard let limit = a.dailyTokens else { return UsageFormat.compact(a.todayTokens) }
    return "\(Int(((limit > 0 ? min(1, Double(a.todayTokens) / Double(limit)) : 0) * 100).rounded()))%"
  }

  var body: some View {
    VStack(spacing: 0) {
      // the sheet covers the app's own bar, so a shrunk call shows here too
      CallBarSlot()
      stack
    }
    .background(Palette.sheet.ignoresSafeArea())
  }

  private var stack: some View {
    NavigationStack(path: $path) {
      VStack(spacing: 0) {
        TopBar {
          Color.clear.frame(width: 44, height: 44)
        } center: {
          Text("Explore").font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text).accessibilityAddTraits(.isHeader)
        } trailing: {
          CircleButton(symbol: "xmark", label: "Close", id: "explore-close") { dismiss() }
        }
        .padding(.top, 10)
        ScrollView {
          VStack(spacing: 16) {
            work
            team
            more
          }
          .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 30)
        }
      }
      .background(Palette.sheet.ignoresSafeArea())
      .toolbar(.hidden, for: .navigationBar)
      .chatDestinations()
      .navigationDestination(for: ExplorePage.self) { page in
        switch page {
        case .agents: AgentsScreen { push($0) }
        }
      }
      .navigationDestination(isPresented: tourShows(.usage)) { UsageView() }
      .navigationDestination(isPresented: tourShows(.inbox)) { InboxView() }
    }
    .onChange(of: TourRun.shared.nav, initial: true) {
      guard TourRun.shared.active, let place = TourRun.shared.place, place.inExplore else { return }
      tourPage = place
    }
    // a tapped notification: the Inbox, or the approval it's about
    .task(id: store.route) {
      switch store.route {
      case .inbox:
        store.route = nil
        var p = NavigationPath(); p.append(ChatsScreen.inbox); path = p
      case .approval(let id):
        store.route = nil
        var p = NavigationPath(); p.append(ChatsScreen.inbox); p.append(ChatsScreen.approval(id: id)); path = p
      default: break
      }
    }
    .sheet(isPresented: $browsing) {
      // the team opens in Chats, which closes Explore
      BrowseChannels { store.route = .chat(channelId: $0.id, threadId: nil) }
    }
    .tint(Palette.text)
    .presentationBackground(Palette.sheet)
    .presentationCornerRadius(Corner.sheet)
    .presentationDragIndicator(.hidden)
    .task {
      guard !guest else { return }
      try? await store.refreshAllowance()
      if store.features.tasks { try? await store.refreshTasks() }
    }
    // again when a model is connected, changed or removed
    .task(id: store.modelsVersion) {
      guard !guest, let next = try? await store.fetchPlans(range: "today") else { return }
      plans = next
    }
  }

  /** an agent from Agents opens on this stack; its chat opens in Chats */
  private func push(_ item: any Hashable) {
    if let channel = item as? Channel {
      store.route = .chat(channelId: channel.id, threadId: nil)
    } else {
      path.append(item)
    }
  }

  private func tourShows(_ page: Tour.Place) -> Binding<Bool> {
    Binding(get: { tourPage == page }, set: { if !$0 && tourPage == page { tourPage = nil } })
  }

  // MARK: cards

  private var work: some View {
    KitCard(lines: false) {
      NavigationLink(value: ChatsScreen.inbox) {
        KitRow("bell", "Needs you") {
          HStack(spacing: 6) {
            if store.needsYouCount > 0 { NeedsCount(n: store.needsYouCount) }
            KitValue()
          }
        }
      }
      .buttonStyle(.plain).accessibilityIdentifier("profile-needs-you")
      if !guest {
        link("waveform.path.ecg", "Working now", value: store.work.working.isEmpty ? "" : "\(store.work.working.count)", id: "profile-working") { WorkingNowView() }
      }
      if !guest && store.features.tasks {
        link("checklist", "Tasks", value: openTasks > 0 ? "\(openTasks) open" : "", id: "profile-tasks") { TasksView() }
      }
      if finishSetup {
        link("flag", "Finish setup", id: "profile-finish-setup") { HereView() }
      }
    }
  }

  private var team: some View {
    KitCard(lines: false) {
      if !guest {
        NavigationLink(value: ExplorePage.agents) { KitRow("person.crop.circle", "Agents", value: "\(store.agents.count)") }
          .buttonStyle(.plain).accessibilityIdentifier("profile-agents")
      }
      Button { browsing = true } label: { KitRow("person.2", "Teams", value: "\(Self.teams(store.channels))") }
        .buttonStyle(.plain).accessibilityIdentifier("explore-teams")
    }
  }

  private var more: some View {
    KitCard(lines: false) {
      if !guest {
        link("chart.bar", "Usage", value: Self.usageHint(plans, today: store.allowance), id: "you-usage") { UsageView() }
      }
      link("lifepreserver", "Help", id: "profile-help") { HelpView() }
    }
  }

  private func link<D: View>(_ symbol: String, _ title: String, value: String = "", id: String, @ViewBuilder destination: @escaping () -> D) -> some View {
    NavigationLink { destination() } label: { KitRow(symbol, title, value: value) }
      .buttonStyle(.plain).accessibilityIdentifier(id)
  }
}

/** The blue count of what waits on you. */
private struct NeedsCount: View {
  var n: Int
  var body: some View {
    Text(n > 99 ? "99+" : "\(n)").font(.system(size: 13, weight: .semibold)).foregroundStyle(.white)
      .padding(.horizontal, 7).frame(minWidth: 22, minHeight: 22)
      .background(Capsule().fill(ChatDot.blue))
      .accessibilityLabel("\(n) waiting")
  }
}

/**
 * The compass in its glass circle at the top of Chats. Drawn here: SF Symbols' only compass is Safari's
 * mark, which Apple keeps for Safari. Not interactive, so the button gets the first tap.
 */
struct CompassLabel: View {
  var body: some View {
    Canvas { c, size in
      let k = size.width / 24
      let line = StrokeStyle(lineWidth: 1.8 * k, lineCap: .round, lineJoin: .round)
      c.stroke(Path(ellipseIn: CGRect(x: 2 * k, y: 2 * k, width: 20 * k, height: 20 * k)), with: .foreground, style: line)
      var needle = Path()
      needle.addLines([CGPoint(x: 16.24 * k, y: 7.76 * k), CGPoint(x: 14.12 * k, y: 14.12 * k), CGPoint(x: 7.76 * k, y: 16.24 * k), CGPoint(x: 9.88 * k, y: 9.88 * k)])
      needle.closeSubpath()
      c.stroke(needle, with: .foreground, style: line)
    }
    .frame(width: 21, height: 21)
    .foregroundStyle(Palette.text)
    .frame(width: 44, height: 44)
    .glassCircle(interactive: false)
    .contentShape(Circle())
    .accessibilityHidden(true)
  }
}
