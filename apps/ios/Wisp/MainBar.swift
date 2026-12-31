import SwiftUI

/**
 * The bottom of the phone: one floating glass bar with the four places, Chats, Computers, Vault and
 * Marketplace. Your initials (your settings), Explore (with a dot when something needs you) and + sit at the top
 * of Chats; a count on Chats.
 *
 * The bar sits on each tab's first screen only (`.mainBar()`), so a chat or any page opened from a
 * tab has the whole screen.
 */
@MainActor
@Observable
final class MainBarModel {
  var tab: MainTab = .chats
  /** a "New…" pick ("chat", "agent", "team", "browse") made somewhere other than Chats; Chats opens it, then clears it */
  var newRequest: String?
}

struct MainBar: View {
  @Environment(Store.self) private var store
  @Environment(MainBarModel.self) private var bar

  private var tabs: [MainTab] { MainTab.shown(guest: store.role == "guest") }

  var body: some View {
    HStack(spacing: 0) {
      ForEach(tabs, id: \.self) { t in item(t) }
    }
    .padding(4)
    .frame(height: 60)
    .glassPill(interactive: false)
    .padding(.horizontal, 14)
    .padding(.bottom, 2)
  }

  private func item(_ t: MainTab) -> some View {
    let on = bar.tab == t
    return Button {
      bar.tab = t
    } label: {
      VStack(spacing: 3) {
        Image(systemName: t.symbol).font(.system(size: 18, weight: .regular))
          .frame(height: 24)
          .overlay(alignment: .topTrailing) { badge(t).offset(x: 11, y: -4) }
        Text(t.title).font(.system(size: 10, weight: on ? .semibold : .medium)).lineLimit(1).minimumScaleFactor(0.8)
      }
      .foregroundStyle(on ? Palette.text : Palette.muted)
      .frame(maxWidth: .infinity).frame(height: 52)
      .background { if on { Capsule().fill(Palette.text.opacity(0.09)) } }
      .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(t.title)
    .accessibilityAddTraits(on ? [.isSelected, .isButton] : .isButton)
    .accessibilityIdentifier("tab-\(t.id)")
    .tourTarget("tab-\(t.id)")
  }

  /** unread chats on Chats */
  @ViewBuilder private func badge(_ t: MainTab) -> some View {
    switch t {
    case .chats where store.unreadTotal > 0:
      Text(store.unreadTotal > 99 ? "99+" : "\(store.unreadTotal)")
        .font(.system(size: 11, weight: .bold)).foregroundStyle(Palette.mineInk)
        .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18)
        .background(Capsule().fill(Palette.accent))
    default:
      EmptyView()
    }
  }
}

extension MainTab {
  var id: String {
    switch self {
    case .chats: "chats"
    case .computers: "computers"
    case .memory: "memory"
    case .marketplace: "marketplace"
    }
  }
  var title: String {
    switch self {
    case .chats: "Chats"
    case .computers: "Computers"
    case .memory: "Vault"
    case .marketplace: "Marketplace"
    }
  }
  var symbol: String {
    switch self {
    case .chats: "bubble.left"
    case .computers: "desktopcomputer"
    case .memory: "lock.square"
    case .marketplace: "bag"
    }
  }
}

extension View {
  /** a tab's first screen: the bar floats at the bottom, and the page scrolls clear of it */
  func mainBar() -> some View {
    // read last, like any tab bar; and what's scrolled under it doesn't take the touches VoiceOver means for it
    safeAreaInset(edge: .bottom, spacing: 0) { MainBar().accessibilityElement(children: .contain).accessibilitySortPriority(-1) }
  }
}

/** The "New…" menu's items (the + at the top of Chats): New chat, agent, team, or Teams for members. */
struct NewMenuItems: View {
  @Environment(Store.self) private var store
  var pick: (String) -> Void
  var body: some View {
    if store.canManage {
      Button("New agent", systemImage: "person.crop.circle.badge.plus") { pick("agent") }
      Button("New team", systemImage: "person.2") { pick("team") }
    } else {
      Button("Teams", systemImage: "magnifyingglass") { pick("browse") }
    }
    Button("New chat", systemImage: "square.and.pencil") { pick("chat") }
  }
}

/** The Vault tab: notes, files and passwords. It puts the bar on itself. */
struct MemoryTab: View {
  var body: some View {
    NavigationStack {
      VaultHome()
        .chatDestinations()
    }
  }
}

/** The Marketplace tab: Skills and apps (with items and templates), and Community mods beside it. */
struct MarketplaceTab: View {
  @State private var community = false
  var body: some View {
    NavigationStack {
      ZStack {
        // kept while Community is in front, so coming back doesn't load it all again
        MarketplaceView(asTab: true, community: $community)
          .opacity(community ? 0 : 1).allowsHitTesting(!community).accessibilityHidden(community)
        if community { CommunityView(tab: $community) }
      }
      .mainBar()
        .chatDestinations()
    }
  }
}
