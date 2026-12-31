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
enum ExplorePage: Hashable { case activity, agents }

/**
 * Explore, the sheet from the compass at the top of Chats: Activity (what needs you, what's working and
 * your tasks), Agents (and teams), then Usage and Help. Every page that isn't a tab or a setting is here.
 */
struct ExploreSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State private var path = NavigationPath()
  /** the page Show me around opened */
  @State private var tourPage: Tour.Place?

  private var guest: Bool { store.role == "guest" }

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
            pages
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
        case .activity: ActivityPage()
        case .agents: AgentsScreen { push($0) }
        }
      }
      .navigationDestination(isPresented: tourShows(.usage)) { UsageView() }
      .navigationDestination(isPresented: tourShows(.inbox)) { ActivityPage(start: .needs) }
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
    .tint(Palette.text)
    .presentationBackground(Palette.sheet)
    .presentationCornerRadius(Corner.sheet)
    .presentationDragIndicator(.hidden)
  }

  /** an agent from Agents opens on this stack; its chat, or a team, opens in Chats, which closes Explore */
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

  private var pages: some View {
    KitCard(lines: false) {
      NavigationLink(value: ExplorePage.activity) {
        KitRow("waveform.path.ecg", "Activity") {
          HStack(spacing: 6) {
            if store.needsYouCount > 0 { NeedsCount(n: store.needsYouCount) }
            KitValue()
          }
        }
      }
      .buttonStyle(.plain).accessibilityIdentifier("explore-activity")
      NavigationLink(value: ExplorePage.agents) { guest ? KitRow("person.2", "Teams") : KitRow("person.crop.circle", "Agents") }
        .buttonStyle(.plain).accessibilityIdentifier(guest ? "explore-teams" : "profile-agents")
    }
  }

  private var more: some View {
    HStack(spacing: 10) {
      if !guest { small("chart.bar", "Usage", id: "you-usage") { UsageView() } }
      small("lifepreserver", "Help", id: "profile-help") { HelpView() }
    }
  }

  private func small<D: View>(_ symbol: String, _ title: String, id: String, @ViewBuilder destination: @escaping () -> D) -> some View {
    NavigationLink { destination() } label: {
      HStack(spacing: 8) {
        KitIcon(symbol)
        Text(title).font(.system(size: 15)).foregroundStyle(Palette.text).lineLimit(1)
      }
      .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 46)
      .background(RoundedRectangle(cornerRadius: Kit.radius, style: .continuous).fill(Kit.card))
      .contentShape(Rectangle())
    }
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
