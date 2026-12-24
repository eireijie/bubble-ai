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
 * Your profile, one sheet from your initials that holds everything that isn't a tab: your photo (a tap
 * changes it), name and email, Search, then what's working, what needs you, your agents and tasks,
 * today's use, the Settings pages, Help, the workspace and Sign out. Every feature has one home. Files
 * and Passwords live in the Vault tab.
 */
struct ProfileSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  /** the tabs, for Search (absent where the sheet is shown on its own) */
  @Environment(MainBarModel.self) private var bar: MainBarModel?
  @State private var path = NavigationPath()
  @State private var confirmSignOut = false
  /** the page Show me around opened */
  @State private var tourPage: Tour.Place?
  @State private var photoError: String?

  private var guest: Bool { store.role == "guest" }
  private var openTasks: Int { store.tasks.filter { !$0.closed }.count }
  private var finishSetup: Bool {
    guard !guest, let id = store.workspace?.id else { return false }
    return ReadyList.showsFinishSetup(id, agentCount: store.agents.count)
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
      ScrollView {
        VStack(spacing: 16) {
          header
          if guest { guestNote }
          search
          work
          if !guest { usage }
          settings
          KitCard {
            link("lifepreserver", "Help and fixes", id: "profile-help") { HelpView() }
            link("building.2", "Workspace", value: store.workspace?.name ?? "", id: "profile-workspace") { WorkspacePage() }
            Button { confirmSignOut = true } label: {
              KitRow("rectangle.portrait.and.arrow.right", "Sign out", tint: Palette.red) { EmptyView() }
            }
            .buttonStyle(.plain).accessibilityIdentifier("you-sign-out")
          }
        }
        .padding(.horizontal, 16).padding(.top, 18).padding(.bottom, 30)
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

  // MARK: parts

  /** your photo (a tap picks another), your name and email (a tap edits your profile), and Close */
  private var header: some View {
    HStack(alignment: .top, spacing: 14) {
      YourPhotoPicker(size: 56, error: $photoError)
      NavigationLink { ProfileSettingsView() } label: {
        VStack(alignment: .leading, spacing: 2) {
          Text(store.me?.preferredName ?? store.me?.name ?? "You").font(.system(size: 19, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(2)
          Text(store.me?.email ?? "").font(.system(size: 14)).foregroundStyle(Palette.muted).lineLimit(1)
          if let photoError { Text(photoError).font(.system(size: 13)).foregroundStyle(Palette.red).lineLimit(2) }
        }
        .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("you-profile")
      CircleButton(symbol: "xmark", label: "Close", id: "profile-close") { dismiss() }
    }
  }

  private var guestNote: some View {
    Text("You're a guest. Agents, computers and settings belong to the owner.")
      .font(.system(size: 14)).foregroundStyle(Palette.muted).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16)
  }

  /** the search box is on Chats: this closes your profile and puts the keyboard there */
  private var search: some View {
    Button {
      bar?.tab = .chats
      bar?.newRequest = "search"
      dismiss()
    } label: {
      KitSearch(prompt: "Search", text: .constant("")).allowsHitTesting(false).contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Search")
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("profile-search")
  }

  private var work: some View {
    KitCard {
      if !guest {
        link("waveform.path.ecg", "Working now", value: store.work.working.isEmpty ? "" : "\(store.work.working.count)", id: "profile-working") { WorkingNowView() }
      }
      NavigationLink(value: ChatsScreen.inbox) {
        KitRow("tray", "Needs you") {
          HStack(spacing: 8) {
            if store.needsYouCount > 0 { NeedsCount(n: store.needsYouCount) }
            KitValue()
          }
        }
      }
      .buttonStyle(.plain).accessibilityIdentifier("profile-needs-you")
      if !guest {
        NavigationLink(value: ProfilePage.agents) { KitRow("person.2", "Agents", value: "\(store.agents.count)") }
          .buttonStyle(.plain).accessibilityIdentifier("profile-agents")
      }
      if !guest && store.features.tasks {
        link("checklist", "Tasks", value: openTasks > 0 ? "\(openTasks) open" : "", id: "profile-tasks") { TasksView() }
      }
      if finishSetup {
        link("flag", "Finish setup", id: "profile-finish-setup") { HereView() }
      }
    }
  }

  /** "Today": the share of the daily limit used today, or the tokens when there's no limit */
  private var usage: some View {
    let a = store.allowance
    let value: String = a.map { a in
      a.dailyTokens.map { "\(Int(((($0 > 0 ? min(1, Double(a.todayTokens) / Double($0)) : 0)) * 100).rounded()))%" } ?? UsageFormat.compact(a.todayTokens)
    } ?? ""
    return KitCard {
      link("chart.bar", "Today", value: value, id: "you-usage") { UsageView() }
    }
  }

  private var settings: some View {
    KitCard {
      link("person", "You", id: "profile-settings-you") { PreferencesSettingsPage() }
      if !guest {
        link("sparkles", "Agents", id: "profile-settings-agents") { AgentsSettingsPage() }
        link("laptopcomputer.and.iphone", "Devices", value: store.nodes.isEmpty ? "" : "\(store.nodes.count)", id: "profile-settings-devices") { DevicesSettingsPage() }
      }
      link("shield", "Privacy", id: "profile-settings-privacy") { PrivacySettingsPage() }
      link("info.circle", "About", id: "profile-settings-about") { UpdatesView() }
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
