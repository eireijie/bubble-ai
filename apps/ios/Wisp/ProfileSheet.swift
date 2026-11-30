import PhotosUI
import SwiftUI

/** How a screen opens your profile (your initials); MainTabs holds the sheet. */
struct SheetOpener: Sendable {
  var open: @Sendable @MainActor () -> Void = {}
  @MainActor func callAsFunction() { open() }
}
private struct OpenSettingsKey: EnvironmentKey { static let defaultValue = SheetOpener() }
private struct CloseProfileKey: EnvironmentKey { static let defaultValue = SheetOpener() }

extension EnvironmentValues {
  /** opens your profile, the sheet from your initials */
  var openSettings: SheetOpener {
    get { self[OpenSettingsKey.self] }
    set { self[OpenSettingsKey.self] = newValue }
  }

  /** closes your profile from any page pushed inside it */
  var closeProfile: SheetOpener {
    get { self[CloseProfileKey.self] }
    set { self[CloseProfileKey.self] = newValue }
  }
}

/** Pages the profile opens by value. */
enum ProfilePage: Hashable { case agents }

extension Route {
  /** a route the profile shows (the Inbox and its approvals), not a tab of its own */
  var inProfile: Bool {
    switch self {
    case .inbox, .approval: true
    default: false
    }
  }
}

/**
 * Your profile (2026-11-28 canvas "iPhone More moves into the profile"): one sheet from your initials
 * that holds everything that isn't a tab. Your photo (a tap changes it), name and email, then your
 * agents and their work, the pages your mods add, today's use, the six Settings pages, Help, the
 * workspace and Sign out. Every feature has one home. No titles over the groups (2026-11-30 "less text").
 */
struct ProfileSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State private var path = NavigationPath()
  @State private var confirmSignOut = false
  /** the page Show me around opened */
  @State private var tourPage: Tour.Place?
  @State private var photoError: String?

  private var guest: Bool { store.role == "guest" }
  private var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "" }
  private var openTasks: Int { store.tasks.filter { !$0.closed }.count }
  private var modsOn: Int { FeatureKey.allCases.filter { store.features[$0] }.count }
  private var finishSetup: Bool {
    guard !guest, let id = store.workspace?.id else { return false }
    return ReadyList.showsFinishSetup(id, agentCount: store.agents.count)
  }

  var body: some View {
    NavigationStack(path: $path) {
      VStack(spacing: 0) {
        HStack {
          Spacer()
          CircleButton(symbol: "xmark", label: "Close", size: 36, id: "profile-close") { dismiss() }
        }
        .padding(.horizontal, 16).padding(.top, 14)
        ScrollView {
          VStack(spacing: 18) {
            header
            if guest { guestNote }
            work
            if !guest { fromMods }
            if !guest { usage }
            settings
            CardGroup {
              link("Help and fixes", id: "profile-help") { HelpView() }
              NavigationLink { WorkspacePage() } label: { ProfileRow(title: "Workspace", value: store.workspace?.name) }
                .buttonStyle(.plain).accessibilityIdentifier("profile-workspace")
              Button { confirmSignOut = true } label: { ProfileRow(title: "Sign out", chevron: false, tint: Palette.red) }
                .buttonStyle(.plain).accessibilityIdentifier("you-sign-out")
            }
            footer
          }
          .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 30)
        }
      }
      .background(Palette.sheet.ignoresSafeArea())
      .toolbar(.hidden, for: .navigationBar)
      .chatDestinations()
      .navigationDestination(for: ProfilePage.self) { page in
        switch page {
        case .agents: AgentsScreen { push($0) }
        }
      }
      .navigationDestination(isPresented: tourShows(.usage)) { UsageView() }
      .navigationDestination(isPresented: tourShows(.ai)) { HarnessesView() }
      .navigationDestination(isPresented: tourShows(.mods)) { FeaturesView() }
      .navigationDestination(isPresented: tourShows(.inbox)) { InboxView() }
    }
    .environment(\.closeProfile, SheetOpener(open: { dismiss() }))
    .onChange(of: TourRun.shared.nav, initial: true) {
      guard TourRun.shared.active, let place = TourRun.shared.place, place.inSettings else { return }
      tourPage = place == .settings ? nil : place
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
    .confirmCard($confirmSignOut, title: "Sign out of Bubble AI on this iPhone?", message: "Your agents keep working. To come back, scan the QR code in Bubble AI on your computer.", confirm: "Sign out") {
      dismiss(); store.signOut()
    }
    .task {
      await store.setUpPush()
      guard !guest else { return }
      try? await store.refreshAllowance()
      if store.features.tasks { try? await store.refreshTasks() }
    }
  }

  /** an agent from All agents opens on this stack; its chat opens in Chats */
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

  // MARK: parts

  /** your photo (a tap picks another), then your name and email (a tap edits your profile) */
  private var header: some View {
    HStack(spacing: 14) {
      YourPhotoPicker(size: 56, error: $photoError)
      NavigationLink { ProfileSettingsView() } label: {
        HStack(spacing: 8) {
          VStack(alignment: .leading, spacing: 2) {
            Text(store.me?.preferredName ?? store.me?.name ?? "You").font(.system(size: 19, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
            Text(store.me?.email ?? "").font(.system(size: 14)).foregroundStyle(Palette.muted).lineLimit(1)
            if let photoError { Text(photoError).font(.system(size: 13)).foregroundStyle(Palette.red).lineLimit(2) }
          }
          Spacer(minLength: 0)
          Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("you-profile")
    }
  }

  private var guestNote: some View {
    Text("You're a guest. Agents, computers and settings belong to the owner.")
      .font(.system(size: 14)).foregroundStyle(Palette.muted).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 14)
  }

  private var work: some View {
    VStack(spacing: 6) {
      CardGroup {
        if !guest {
          NavigationLink(value: ProfilePage.agents) { ProfileRow(title: "Agents", value: "\(store.agents.count)") }
            .buttonStyle(.plain).accessibilityIdentifier("profile-agents")
        }
        NavigationLink(value: ChatsScreen.inbox) { ProfileRow(title: "Needs you", badge: store.needsYouCount) }
          .buttonStyle(.plain).accessibilityIdentifier("profile-needs-you")
        if !guest && store.features.tasks {
          link("Tasks", value: openTasks > 0 ? "\(openTasks) open" : nil, id: "profile-tasks") { TasksView() }
        }
        if finishSetup {
          link("Finish setup", id: "profile-finish-setup") { HereView() }
        }
      }
    }
  }

  /** a page for each mod that adds one, while it's on */
  @ViewBuilder private var fromMods: some View {
    if store.features.storage || store.features.apple {
      VStack(spacing: 6) {
        CardGroup {
          if store.features.storage { link("Storage", id: "profile-storage") { StorageView() } }
          if store.features.apple { link("Apple", id: "profile-apple") { AppleView() } }
        }
      }
    }
  }

  /** "Today": the share of the daily limit used today, or the tokens when there's no limit */
  private var usage: some View {
    let a = store.allowance
    let share: Double? = a.flatMap { a in a.dailyTokens.map { $0 > 0 ? min(1, Double(a.todayTokens) / Double($0)) : 0 } }
    return CardGroup {
      NavigationLink { UsageView() } label: {
        VStack(alignment: .leading, spacing: 8) {
          HStack {
            Text("Today").font(.system(size: 15)).foregroundStyle(Palette.text)
            Spacer()
            if let share { Text("\(Int((share * 100).rounded()))%").font(.system(size: 15)).foregroundStyle(Palette.faint) }
            else if let a { Text(UsageFormat.compact(a.todayTokens)).font(.system(size: 15)).foregroundStyle(Palette.faint) }
          }
          if let share {
            GeometryReader { g in
              ZStack(alignment: .leading) {
                Capsule().fill(Palette.text.opacity(0.12))
                Capsule().fill(Palette.text).frame(width: max(4, g.size.width * share))
              }
            }
            .frame(height: 4)
          }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("you-usage")
    }
  }

  private var settings: some View {
    VStack(spacing: 6) {
      CardGroup {
        link("You", id: "profile-settings-you") { PreferencesSettingsPage() }
        if !guest {
          link("Agents", id: "profile-settings-agents") { AgentsSettingsPage() }
          link("Devices", value: store.nodes.isEmpty ? nil : "\(store.nodes.count)", id: "profile-settings-devices") { DevicesSettingsPage() }
          link("Mods", value: "\(modsOn) on", id: "profile-settings-mods") { FeaturesView() }
        }
        link("Privacy", id: "profile-settings-privacy") { PrivacySettingsPage() }
        link("About", value: version.isEmpty ? nil : version, id: "profile-settings-about") { UpdatesView() }
      }
    }
  }

  private var footer: some View {
    VStack(spacing: 4) {
      Image("Mark").resizable().frame(width: 30, height: 30).accessibilityHidden(true)
      Text("Bubble AI").font(.system(size: 15, weight: .semibold)).tracking(-0.45).foregroundStyle(Palette.text)
      if !version.isEmpty { Text(version).font(.system(size: 13)).foregroundStyle(Palette.faint) }
    }.padding(.top, 6)
  }

  private func link<D: View>(_ title: String, value: String? = nil, id: String, @ViewBuilder destination: @escaping () -> D) -> some View {
    NavigationLink { destination() } label: { ProfileRow(title: title, value: value) }
      .buttonStyle(.plain).accessibilityIdentifier(id)
  }
}

/** A row of the profile: a title, a grey value or a blue count, and a chevron. */
struct ProfileRow: View {
  var title: String
  var value: String? = nil
  var badge = 0
  var chevron = true
  var tint: Color = Palette.text

  var body: some View {
    HStack(spacing: 8) {
      Text(title).font(.system(size: 16)).foregroundStyle(tint)
      Spacer(minLength: 8)
      if let value { Text(value).font(.system(size: 15)).foregroundStyle(Palette.faint).lineLimit(1) }
      if badge > 0 {
        Text(badge > 99 ? "99+" : "\(badge)").font(.system(size: 12, weight: .semibold)).foregroundStyle(.white)
          .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 20)
          .background(Capsule().fill(ChatDot.blue))
          .accessibilityLabel("\(badge) waiting")
      }
      if chevron { Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint) }
    }
    .padding(.horizontal, 14)
    .frame(minHeight: 46)
    .contentShape(Rectangle())
  }
}

/** Your picture, or your initials on a plain circle, for the top of your profile. */
struct ProfileInitials: View {
  @Environment(Store.self) private var store
  var size: CGFloat = 46

  var body: some View {
    if let id = LookPhoto.fileId(store.me?.photo) { LookPhoto(id: id, size: size) } else { letters }
  }

  private var letters: some View {
    let name = store.me?.preferredName ?? store.me?.name ?? ""
    let letters = name.split(separator: " ").prefix(2).compactMap { $0.first }
    return Text(letters.isEmpty ? "?" : String(letters).uppercased())
      .font(.system(size: size * 0.34, weight: .semibold))
      .foregroundStyle(Palette.text)
      .frame(width: size, height: size)
      .background(Circle().fill(Palette.card))
      .overlay(Circle().strokeBorder(Palette.cardBorder))
      .accessibilityHidden(true)
  }
}

/**
 * Your picture as a button: pick a photo and it's squared and uploaded like an agent's face
 * (LookPhoto.jpeg), then saved as your picture. A small camera sits on its edge, ringed in `ring`
 * (the page behind it).
 */
struct YourPhotoPicker: View {
  @Environment(Store.self) private var store
  var size: CGFloat
  @Binding var error: String?
  var ring: Color = Palette.sheet
  @State private var item: PhotosPickerItem?
  @State private var busy = false

  var body: some View {
    // read here: the picker's label is built off the main actor
    let dim = busy ? 0.6 : 1.0
    let size = size, ring = ring
    PhotosPicker(selection: $item, matching: .images) {
      ProfileInitials(size: size)
        .opacity(dim)
        .overlay(alignment: .bottomTrailing) {
          Image(systemName: "camera")
            .font(.system(size: max(9, size * 0.17), weight: .semibold))
            .foregroundStyle(Palette.text)
            .frame(width: max(18, size * 0.36), height: max(18, size * 0.36))
            .background(Circle().fill(Palette.card))
            .padding(2.5)
            .background(Circle().fill(ring))
            .offset(x: 3, y: 3)
        }
    }
    .buttonStyle(.plain)
    .disabled(busy)
    .accessibilityLabel(store.me?.photo == nil ? "Add a photo" : "Change photo")
    .accessibilityIdentifier("profile-photo")
    .onChange(of: item) { _, item in if let item { upload(item) } }
  }

  private func upload(_ item: PhotosPickerItem) {
    busy = true
    error = nil
    Task {
      defer { busy = false; self.item = nil }
      do {
        guard let data = try await item.loadTransferable(type: Data.self), let jpeg = LookPhoto.jpeg(data) else {
          error = "That photo couldn't be read."
          return
        }
        let up = try await store.uploadFile(jpeg, name: "face.jpg", mime: "image/jpeg")
        try await store.savePhoto("/api/files/\(up.id)")
      } catch {
        self.error = "That photo didn't save."
      }
    }
  }
}
