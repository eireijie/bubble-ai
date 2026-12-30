import PhotosUI
import SwiftUI

/** How a screen opens one of the home's sheets (your settings, Explore); MainTabs holds them. */
struct SheetOpener: Sendable {
  var open: @Sendable @MainActor () -> Void = {}
  @MainActor func callAsFunction() { open() }
}
private struct OpenSettingsKey: EnvironmentKey { static let defaultValue = SheetOpener() }
private struct OpenExploreKey: EnvironmentKey { static let defaultValue = SheetOpener() }
private struct CloseProfileKey: EnvironmentKey { static let defaultValue = SheetOpener() }

extension EnvironmentValues {
  /** opens your settings, the sheet from your initials */
  var openSettings: SheetOpener {
    get { self[OpenSettingsKey.self] }
    set { self[OpenSettingsKey.self] = newValue }
  }

  /** opens Explore, the sheet from the compass */
  var openExplore: SheetOpener {
    get { self[OpenExploreKey.self] }
    set { self[OpenExploreKey.self] = newValue }
  }

  /** closes your settings from any page pushed inside it */
  var closeProfile: SheetOpener {
    get { self[CloseProfileKey.self] }
    set { self[CloseProfileKey.self] = newValue }
  }
}

/**
 * Your settings, one sheet from your initials: your photo (a tap changes it), name and email, Search,
 * the Settings pages, the workspace and Sign out. Everything else is in Explore (ExploreSheet).
 */
struct ProfileSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  /** the tabs, for Search (absent where the sheet is shown on its own) */
  @Environment(MainBarModel.self) private var bar: MainBarModel?
  @State private var confirmSignOut = false
  /** the page Show me around opened */
  @State private var tourPage: Tour.Place?
  @State private var photoError: String?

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
    NavigationStack {
      ScrollView {
        VStack(spacing: 16) {
          header
          if guest { guestNote }
          search
          settings
          KitCard(lines: false) {
            link("building.2", "Workspace", value: store.workspace?.name ?? "", id: "profile-workspace") { WorkspacePage() }
            Button { confirmSignOut = true } label: {
              KitRow("Sign out", tint: Palette.red, leading: { KitIcon("rectangle.portrait.and.arrow.right", tint: Palette.red) }) { EmptyView() }
            }
            .buttonStyle(.plain).accessibilityIdentifier("you-sign-out")
          }
        }
        .padding(.horizontal, 16).padding(.top, 18).padding(.bottom, 30)
      }
      .background(Palette.sheet.ignoresSafeArea())
      .toolbar(.hidden, for: .navigationBar)
      .chatDestinations()
      .navigationDestination(isPresented: tourShows(.ai)) { HarnessesView() }
    }
    .environment(\.closeProfile, SheetOpener(open: { dismiss() }))
    .onChange(of: TourRun.shared.nav, initial: true) {
      guard TourRun.shared.active, let place = TourRun.shared.place, place.inSettings else { return }
      tourPage = place == .settings ? nil : place
    }
    .tint(Palette.text)
    .presentationBackground(Palette.sheet)
    .presentationCornerRadius(Corner.sheet)
    .presentationDragIndicator(.hidden)
    .confirmCard($confirmSignOut, title: "Sign out of Bubble AI on this iPhone?", message: "Your agents keep working. To come back, scan the QR code in Bubble AI on your computer.", confirm: "Sign out") {
      dismiss(); store.signOut()
    }
    .task { await store.setUpPush() }
  }

  private func tourShows(_ page: Tour.Place) -> Binding<Bool> {
    Binding(get: { tourPage == page }, set: { if !$0 && tourPage == page { tourPage = nil } })
  }

  // MARK: parts

  /** your photo (a tap picks another), your name and email (a tap edits your profile), and Close */
  private var header: some View {
    HStack(spacing: 14) {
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

  /** the search box is on Chats: this closes your settings and puts the keyboard there */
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

  private var settings: some View {
    KitCard(lines: false) {
      link("person", "You", id: "profile-settings-you") { PreferencesSettingsPage() }
      if !guest {
        link("slider.horizontal.3", "Agents", id: "profile-settings-agents") { AgentsSettingsPage() }
        link("laptopcomputer.and.iphone", "Devices", value: store.nodes.isEmpty ? "" : "\(store.nodes.count)", id: "profile-settings-devices") { DevicesSettingsPage() }
      }
      link("checkmark.shield", "Privacy", id: "profile-settings-privacy") { PrivacySettingsPage() }
      link("info.circle", "About", id: "profile-settings-about") { UpdatesView() }
    }
  }

  private func link<D: View>(_ symbol: String, _ title: String, value: String = "", id: String, @ViewBuilder destination: @escaping () -> D) -> some View {
    NavigationLink { destination() } label: { KitRow(symbol, title, value: value) }
      .buttonStyle(.plain).accessibilityIdentifier(id)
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
