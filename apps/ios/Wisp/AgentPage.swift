import QuickLook
import SwiftUI
import PhotosUI

/**
 * An agent's profile (board "A on iPhone", 2026-12-28): its bubble and what you can do with it, then Info,
 * Setup and Activity, which you press or swipe. A row says what it's set to, and anything with more to it opens a page.
 */
struct AgentPage: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agent: Agent
  @State private var tab: AgentTab? = .info
  @State private var chat: Channel?
  @State private var removing = false
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var device: AgentNode? { store.nodes.first { $0.id == current.nodeId } }

  var body: some View {
    VStack(spacing: 0) {
      header
      KitSeg(options: AgentTab.allCases.map { ($0, $0.name) }, selection: Binding(get: { tab ?? .info }, set: { tab = $0 }), label: "Profile sections", height: 40, ids: { "agent-tab-\($0.rawValue)" })
        .padding(.horizontal, 16).padding(.bottom, 10)
      ScrollView(.horizontal) {
        LazyHStack(spacing: 0) {
          ForEach(AgentTab.allCases) { t in
            page(t).containerRelativeFrame([.horizontal, .vertical]).id(t)
          }
        }
        .scrollTargetLayout()
      }
      .scrollTargetBehavior(.paging)
      .scrollPosition(id: $tab)
      .scrollIndicators(.hidden)
      // each tab reaches the bottom of the screen; with the home bar's room left in, a page would be taller than its place
      .ignoresSafeArea(.container, edges: .bottom)
    }
    .background { profileBackground }
    .environment(\.hasWall, photoWall)
    .toolbar(.hidden, for: .navigationBar)
    .toolbar(.hidden, for: .tabBar)
    .navigationBarBackButtonHidden(true)
    .navigationDestination(item: $chat) { ChannelView(channel: $0) }
    .sheet(isPresented: $removing) { AgentRemoveSheet(agent: current, isPresented: $removing) { dismiss() } }
    .task {
      await AgentShortList.reload(store, current)
      await store.refreshWork()
    }
    .onChange(of: store.agents.contains { $0.id == agent.id }) { _, exists in if !exists { dismiss() } }
  }

  @ViewBuilder private func page(_ t: AgentTab) -> some View {
    switch t {
    case .info: AgentInfoTab(agent: current) { removing = true }
    case .setup: AgentSetupTab(agent: current)
    case .activity: AgentActivityTab(agent: current)
    }
  }

  /** a picture wallpaper behind the profile gets a frosted veil, like the chat list (see ChatsView) */
  private var photoWall: Bool { store.background(agentId: current.id).kind == "photo" }

  @ViewBuilder private var profileBackground: some View {
    if photoWall {
      ZStack {
        ChatWallView(background: store.background(agentId: current.id), frosted: true, blur: 40)
        Color(light: 0xF6F6F8, lightAlpha: 0.62, dark: 0x000000, darkAlpha: 0.50).ignoresSafeArea().allowsHitTesting(false)
      }
    } else {
      Palette.ground.ignoresSafeArea()
    }
  }

  private var header: some View {
    ZStack(alignment: .topLeading) {
      VStack(spacing: 0) {
        AgentAvatar(agent: current, size: 92, showStatus: false, interactive: true)
        Text(current.name).font(.system(size: 26, weight: .bold)).tracking(-0.26).foregroundStyle(Palette.text)
          .lineLimit(1).minimumScaleFactor(0.7).padding(.top, 8).accessibilityAddTraits(.isHeader)
        Text(AgentLine.app(current))
          .font(.system(size: 15)).foregroundStyle(Palette.muted).multilineTextAlignment(.center).padding(.top, 1)
          .accessibilityIdentifier("agent-subtitle")
        if let held = AgentHold.by(current, device) {
          Text("Only \(held) can change \(current.name). It runs on \(device?.name ?? "their device").")
            .font(.system(size: 14)).foregroundStyle(Palette.muted).multilineTextAlignment(.center).padding(.top, 6)
        }
        todo.padding(.top, 14)
        AgentError(text: action.error).padding(.top, action.error == nil ? 0 : 8)
      }
      .frame(maxWidth: .infinity)
      .padding(.horizontal, 44)
      CircleButton(symbol: "chevron.left", label: "Back", id: "agent-back") { dismiss() }
    }
    .padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 14)
  }

  /** Message, call, watch its computer, and its sessions with how many are going on. */
  private var todo: some View {
    HStack(spacing: 16) {
      CircleButton(symbol: "bubble.left", label: "Message", size: 52, id: "agent-message") { action.run { chat = try await store.dm(with: current) } }
        .disabled(action.busy)
      CircleButton(symbol: "phone", label: "Call", size: 52, id: "agent-call") {
        action.run { store.startCall(agent: current, channel: try await store.dm(with: current)) }
      }
      .disabled(action.busy || store.call != nil)
      if store.canViewComputers {
        NavigationLink { AgentComputerView(agent: current) } label: { CircleLabel(symbol: "desktopcomputer", size: 52) }
          .buttonStyle(.press).accessibilityLabel("Watch its computer").accessibilityIdentifier("agent-computer")
      }
      if store.role != "guest" { AgentSessionsButton(agent: current) }
    }
  }
}

/** A row that opens a page: icon, words, what's there, chevron. */
struct AgentLink<D: View>: View {
  var symbol: String
  var title: String
  var value: String
  var sub: String?
  var id: String
  var destination: D

  init(symbol: String, title: String, value: String = "", sub: String? = nil, id: String, @ViewBuilder destination: () -> D) {
    self.symbol = symbol; self.title = title; self.value = value; self.sub = sub; self.id = id; self.destination = destination()
  }

  var body: some View {
    NavigationLink { destination } label: { KitRow(symbol, title, value: value, sub: sub) }
      .buttonStyle(.plain)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier(id)
  }
}

/** Sessions, with how many are going on. On its own so a session's change redraws only this. */
struct AgentSessionsButton: View {
  @Environment(Store.self) private var store
  var agent: Agent

  var body: some View {
    let count = store.work.going(agent.id).count
    NavigationLink { AgentSessionsPage(agent: agent) } label: {
      CircleLabel(symbol: "square.stack.3d.up", size: 52)
        .overlay(alignment: .topTrailing) { if count > 0 { KitCount(count, size: 20).offset(x: 5, y: -4) } }
    }
    .buttonStyle(.press)
    .accessibilityLabel(count > 0 ? "Sessions, \(count) going on" : "Sessions")
    .accessibilityIdentifier("agent-sessions")
  }
}

/** "Remove Scout?", from Info. */
struct AgentRemoveSheet: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @Binding var isPresented: Bool
  var removed: () -> Void
  @State private var action = FormAction()

  var body: some View {
    AgentConfirm(agent: agent, title: "Remove \(agent.name)?", message: "Its memory notes and personality stay in the vault. Its routines and chats with you stop.",
                 confirm: "Remove \(agent.name)", destructive: true, busy: action.busy, error: action.error) {
      action.run { try await store.deleteAgent(agent.id); isPresented = false; removed() }
    }
  }
}

/**
 * The agent's short list in the chat's swipe-in panel: Library, Computer and Watching; under Set up,
 * Apps and skills, Routines, Memory and All settings; then Notifications.
 */
struct AgentShortList: View {
  @Environment(Store.self) private var store
  var agent: Agent
  /** the panel says less under the switch */
  var compact = false
  @State private var action = FormAction()
  @State private var watching: WatchingInfo?

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var device: AgentNode? { store.nodes.first { $0.id == current.nodeId } }
  private var computer: Computer? { store.computers.first { $0.id == current.computerId } }
  private var routines: [Routine] { store.routines.filter { $0.agentId == current.id } }

  /** what it does, in a line ("Health and sleep") */
  static func does(_ a: Agent) -> String? {
    let line = (a.settings?.role ?? a.settings?.roleNotes ?? a.settings?.description ?? "").trimmed
    return line.isEmpty ? nil : line
  }

  /** Whether there's anything to set on Who can message. */
  static func canAsk(_ store: Store, _ agent: Agent) -> Bool {
    let device = store.nodes.first { $0.id == agent.nodeId }
    return ((store.isOwner || agent.settings?.createdBy == store.me?.id) && (store.features.invite || store.members.count > 1)) ||
      (device != nil && store.harnessOnDevice(agent))
  }

  private var notifications: Binding<Bool> { AgentNotify.binding(store, current, action) }

  var body: some View {
    VStack(spacing: 14) {
      CardGroup {
        link("Files", id: "agent-library", icon: "folder") { AgentLibraryPage(agent: current) }
        if store.canViewComputers {
          link("Computer", id: "agent-computer", icon: "desktopcomputer", value: computerValue) { AgentComputerView(agent: current) }
        }
        link("Watching", id: "agent-watching", icon: "eye", value: watching?.word) { AgentWatchingPage(agent: current) }
      }
      VStack(alignment: .leading, spacing: 6) {
        Text("Set up").font(.system(size: 13)).foregroundStyle(Palette.faint).padding(.horizontal, 14)
        CardGroup {
          link("Apps and skills", id: "agent-apps", icon: "powerplug", value: AgentLine.count(appsAndSkills)) { AgentAppsPage(agent: current) }
          if store.features.routines {
            link("Routines", id: "agent-routines", icon: "clock", value: routinesValue) { RoutinesView(agent: current) }
          }
          link("Memory", id: "agent-memory", icon: "book", value: noteCount > 0 ? (compact ? "\(noteCount)" : "\(noteCount) \(noteCount == 1 ? "note" : "notes")") : nil) { AgentMemoryPage(agent: current) }
          // everything else is on its profile
          link("All settings", id: "agent-all-settings", icon: "slider.horizontal.3") { AgentPage(agent: current) }
        }
      }
      VStack(alignment: .leading, spacing: 8) {
        CardGroup {
          Toggle(isOn: notifications) {
            Label { Text("Notifications").font(.system(size: 15)).foregroundStyle(Palette.text) } icon: { rowIcon("bell") }
          }
          .tint(Palette.statusOnline)
          .padding(.horizontal, 14).frame(minHeight: 50)
          .disabled(action.busy)
          .accessibilityIdentifier("agent-notifications")
        }
        if !compact { CardCaption("Tells you when \(current.name) finishes or needs you.") }
      }
      AgentError(text: action.error)
    }
    .task(id: store.backgroundVersion) { watching = await store.watchingInfo(current.id) ?? watching }
    .onAppear { Task { watching = await store.watchingInfo(current.id) ?? watching } }
  }

  private var noteCount: Int { store.notes.filter { AgentLine.ownNote(current.id, $0.path) }.count }
  private var appsAndSkills: Int {
    store.skills.filter { $0.has(current.id) }.count + store.connectors.filter { $0.has(current.id) && $0.enabled != false }.count
  }

  private var computerValue: String? {
    guard let computer else { return AgentLine.computer(agent: current, computer: nil, device: device) }
    let s = store.state(of: computer)
    return s.working ? "Working" : computer.isOnline ? "Idle" : s.label
  }

  private var routinesValue: String? {
    let on = routines.filter { $0.enabled != false }.count
    return routines.isEmpty ? nil : "\(on) on"
  }

  private func link<Destination: View>(_ title: String, id: String, icon: String, value: String? = nil, @ViewBuilder _ destination: () -> Destination) -> some View {
    NavigationLink { destination() } label: {
      RowLabel(title: title, value: value?.isEmpty == true ? nil : value, leading: { rowIcon(icon) })
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier(id)
  }

  /** Everything the list counts, fetched again. */
  static func reload(_ store: Store, _ agent: Agent) async {
    try? await store.refreshManagement()
    try? await store.refreshRoutines()
    try? await store.refreshSkills()
    try? await store.refreshConnectors()
    try? await store.refreshNotes()
  }
}

/** Notifications for one agent: its direct chat, muted or not. */
@MainActor enum AgentNotify {
  static func chat(_ store: Store, _ id: String) -> Channel? { store.channels.first { $0.isDM && store.dmAgent($0)?.id == id } }

  static func binding(_ store: Store, _ agent: Agent, _ action: FormAction) -> Binding<Bool> {
    Binding(get: { chat(store, agent.id)?.isMuted != true }, set: { on in
      action.run {
        let channel: Channel
        if let existing = chat(store, agent.id) { channel = existing } else { channel = try await store.dm(with: agent) }
        try await store.setChannelPrefs(channel.id, ["notify": AnyEncodable(on ? "default" : "mute")])
      }
    })
  }
}

/**
 * Look and voice, a page of the profile: its bubble big, then Colour (twelve, your own, or back to its
 * default), Shape, Describe or Photo, each pick saved as it's made; then its chat background and voice.
 */
struct BubbleLookPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var look: GhostLook
  @State private var voiceSheet = false
  @State private var tab = "colour"
  @State private var action = FormAction()
  @State private var words = ""
  @State private var photoItem: PhotosPickerItem?
  @State private var uploading = false
  private let seed: String

  /** the six bubble colours, then six more (board 12's second row) */
  static let swatches: [(name: String, hex: String)] = BubbleColors.all + [
    ("Red", "#ff6b6b"), ("Sand", "#c9a27e"), ("Teal", "#5fd3e6"), ("Purple", "#d38cf5"), ("Lime", "#9ad86b"), ("Rose", "#f7a8d8"),
  ]

  init(agent: Agent) {
    self.agent = agent
    seed = agent.handle
    let saved = Self.shown(agent)
    _look = State(initialValue: saved)
    _tab = State(initialValue: saved.photo == nil ? "colour" : "photo")
  }

  private var color: String { BubbleColors.color(look, seed: seed).lowercased() }

  var body: some View {
    KitPage("Look and voice", spacing: 14) {
      Segments(options: [("colour", "Colour"), ("shape", "Shape"), ("describe", "Describe"), ("photo", "Photo")], selection: $tab, id: "look-tab")
        .disabled(!store.canManage)
      GhostView(look: look, seed: seed, size: 104, interactive: true)
        .frame(width: 104, height: 104).frame(maxWidth: .infinity).padding(.vertical, 6)
        .accessibilityLabel("\(agent.name)'s bubble")
      Group {
        switch tab {
        case "shape": shapes
        case "describe": describe
        case "photo": photo
        default: colours
        }
      }
      .disabled(!store.canManage)
      AgentError(text: action.error)
      rest
    }
    // a pick is saved once you stop picking
    .task(id: look) {
      guard store.canManage, look != kept else { return }
      try? await Task.sleep(for: .milliseconds(350))
      guard !Task.isCancelled else { return }
      do { try await store.saveLook(look, for: agent); action.error = nil } catch { action.error = error.localizedDescription }
    }
    .onDisappear {
      // leaving before that saves it too
      guard store.canManage, look != kept else { return }
      let last = look
      Task { try? await store.saveLook(last, for: agent) }
    }
  }

  /** its look as it's saved now */
  private var kept: GhostLook { Self.shown(store.agent(agent.id) ?? agent) }

  /** The look its bubble has everywhere on the iPhone: with none saved, the colour its handle gives. */
  static func shown(_ agent: Agent) -> GhostLook {
    if let saved = agent.settings?.appearance { return saved.resolved }
    var look = GhostLook.defaultAppearance(agent.handle).resolved
    look.color = BubbleColors.color(nil, seed: agent.handle)
    look.color2 = nil
    look.bubble = BubbleForm(nil).rawValue
    return look
  }

  private var rest: some View {
    KitCard {
      AgentLink(symbol: "photo", title: "Chat background", id: "agent-wallpaper") {
        AgentFrame(title: "Chat background", subtitle: agent.name) { AgentBackgroundTab(agent: agent) }
      }
      Button { voiceSheet = true } label: { KitRow("waveform", "Voice") }.buttonStyle(.plain).accessibilityIdentifier("agent-voice")
    }
    .disabled(!store.canManage)
    .sheet(isPresented: $voiceSheet) { AgentVoiceSheet(agent: agent) }
  }

  private var colours: some View {
    VStack(alignment: .leading, spacing: 14) {
      LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 6), spacing: 12) {
        ForEach(Self.swatches, id: \.hex) { c in
          let on = c.hex == color
          Button { look.color = c.hex; look.color2 = nil; look.photo = nil } label: {
            Circle().fill(Color(hex: c.hex)).frame(width: 34, height: 34)
              .overlay { if on { Circle().stroke(Palette.text, lineWidth: 2).padding(-4) } }
              .frame(width: 44, height: 44).contentShape(Circle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(c.name)
          .accessibilityAddTraits(on ? .isSelected : [])
        }
      }
      HStack(spacing: 14) {
        ColorPicker("Your own colour", selection: Binding(get: { Color(hex: color) }, set: { look.color = $0.hexString; look.color2 = nil; look.photo = nil }), supportsOpacity: false)
          .font(.system(size: 15)).foregroundStyle(Palette.text)
      }
      Button("Reset to default") { look = GhostLook.defaultAppearance(agent.handle).resolved }
        .font(.system(size: 15, weight: .medium)).foregroundStyle(ChatDot.blue).buttonStyle(.plain)
        .accessibilityIdentifier("look-reset")
    }
    .padding(16)
    .background(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).fill(Palette.card))
  }

  private var shapes: some View {
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 4), spacing: 8) {
      ForEach(BubbleForm.allCases) { s in
        let on = s == BubbleForm(look)
        Button { look.bubble = s.rawValue; look.photo = nil } label: {
          VStack(spacing: 6) {
            GhostView(look: { var l = look; l.bubble = s.rawValue; l.photo = nil; return l }(), seed: seed, size: 40, animate: false).frame(width: 40, height: 40)
            Text(s.name).font(.system(size: 12, weight: on ? .semibold : .regular)).foregroundStyle(on ? Palette.text : Palette.muted)
          }
          .frame(maxWidth: .infinity).frame(height: 84)
          .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(on ? Palette.hairline : .clear))
          .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Shape: \(s.name)")
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("look-shape-\(s.rawValue)")
      }
    }
  }

  /** a few words, four bubbles to pick from (LookWords) */
  private var describe: some View {
    VStack(alignment: .leading, spacing: 14) {
      TextField("A calm green bubble with freckles", text: $words)
        .font(.system(size: 15)).foregroundStyle(Palette.text)
        .padding(.horizontal, 14).frame(height: 44)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Palette.hairline))
        .submitLabel(.done)
        .accessibilityLabel("Describe its look")
        .accessibilityIdentifier("look-words")
      let options = LookWords.looks(words, palette: Self.swatches.map(\.hex))
      HStack(spacing: 8) {
        ForEach(Array(options.enumerated()), id: \.offset) { i, option in
          let on = look.photo == nil && option.color == look.color && option.bubble == look.bubble && option.eyes == look.eyes
          Button { look = option } label: {
            GhostView(look: option, seed: seed, size: 52, animate: false).frame(width: 52, height: 52)
              .frame(maxWidth: .infinity).frame(height: 84)
              .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(on ? Palette.hairline : .clear))
              .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Look \(i + 1)")
          .accessibilityAddTraits(on ? .isSelected : [])
          .accessibilityIdentifier("look-option-\(i)")
        }
      }
      Text(words.isEmpty ? "Try a colour, a shape or a smile." : "Tap one to use it.")
        .font(.system(size: 13)).foregroundStyle(Palette.muted)
    }
    .padding(16)
    .background(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).fill(Palette.card))
  }

  /** a photo from the phone instead of the bubble */
  private var photo: some View {
    VStack(spacing: 10) {
      PhotosPicker(selection: $photoItem, matching: .images) {
        Label(uploading ? "Uploading…" : look.photo == nil ? "Choose a photo" : "Choose another photo", systemImage: "photo")
          .font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
          .frame(maxWidth: .infinity).frame(height: 44)
          .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Palette.hairline))
      }
      .buttonStyle(.plain).disabled(uploading)
      .accessibilityIdentifier("look-photo-pick")
      if look.photo != nil {
        Button("Use the bubble instead") { look.photo = nil }
          .font(.system(size: 15, weight: .medium)).foregroundStyle(ChatDot.blue).buttonStyle(.plain)
          .accessibilityIdentifier("look-photo-remove")
      }
    }
    .padding(16)
    .background(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).fill(Palette.card))
    .onChange(of: photoItem) { _, item in if let item { upload(item) } }
  }

  private func upload(_ item: PhotosPickerItem) {
    uploading = true
    action.error = nil
    Task {
      defer { uploading = false; photoItem = nil }
      do {
        guard let data = try await item.loadTransferable(type: Data.self), let jpeg = LookPhoto.jpeg(data) else {
          action.error = "That photo couldn't be read."
          return
        }
        let up = try await store.uploadFile(jpeg, name: "face.jpg", mime: "image/jpeg")
        look.photo = "/api/files/\(up.id)"
      } catch {
        action.error = "That photo didn't upload."
      }
    }
  }

}

/** Library (board 12): the files an agent made, newest first, and the notes it keeps. */
struct AgentLibraryPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var files: [LibraryFile]?
  @State private var preview: URL?
  @State private var action = FormAction()

  struct LibraryFile: Decodable, Identifiable {
    struct Who: Decodable { var kind: String; var id: String }
    var id: String
    var name: String
    var size: Int?
    var createdAt: String?
    var uploader: Who?
  }

  var body: some View {
    AgentFrame(title: "Files", subtitle: agent.name) {
      CardGroup {
        NavigationLink { MemoryFolderView(folder: "agents/\(agent.id)") } label: {
          RowLabel(title: "Pages \(agent.name) wrote", leading: { rowIcon("doc.text") })
        }.buttonStyle(.plain).accessibilityIdentifier("library-pages")
      }
      CardCaption("Files")
      if let files {
        if files.isEmpty {
          AgentCard { Text("No files yet. What \(agent.name) makes for you shows here.").font(.system(size: 15)).foregroundStyle(Palette.muted) }
        } else {
          CardGroup {
            ForEach(files) { f in
              Button { open(f) } label: {
                RowLabel(title: f.name, subtitle: f.createdAt.flatMap(Wire.date).map { $0.formatted(.relative(presentation: .named)) }, chevron: false, leading: { rowIcon("doc") })
              }.buttonStyle(.plain)
            }
          }
        }
      } else {
        ProgressView().frame(maxWidth: .infinity).padding(20)
      }
      AgentError(text: action.error)
    }
    .quickLookPreview($preview)
    .task { await load() }
  }

  private func load() async {
    do {
      files = try await store.agentFiles(agent.id)
    } catch { action.error = error.localizedDescription; files = [] }
  }

  private func open(_ f: LibraryFile) {
    action.run { preview = try await store.localFile(f.id, name: f.name) }
  }
}

extension Store {
  /** The files an agent sent in chats, newest first. */
  func agentFiles(_ id: String) async throws -> [AgentLibraryPage.LibraryFile] {
    let all: [AgentLibraryPage.LibraryFile] = try await fetch { try await $0.get("/api/files") }
    return all.filter { $0.uploader?.kind == "agent" && $0.uploader?.id == id }.sorted { ($0.createdAt ?? "") > ($1.createdAt ?? "") }
  }
}

/**
 * A name you can tell is editable (board 16, "Rename"): a field with a hairline border and a pencil
 * on the right. While typing, the border darkens and the pencil hides.
 */
struct NameField: View {
  var placeholder: String
  @Binding var text: String
  var id: String? = nil
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 8) {
      TextField(placeholder, text: $text)
        .accessibilityIdentifier(id ?? "")
        .font(.system(size: 16)).foregroundStyle(Palette.text)
        .focused($focused)
        .submitLabel(.done)
        .accessibilityLabel("Name")
      if !focused {
        Image(systemName: "pencil").font(.system(size: 14)).foregroundStyle(Palette.faint)
          .accessibilityHidden(true)
      }
    }
    .padding(.horizontal, 14).frame(height: 48)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(focused ? Palette.text.opacity(0.55) : Palette.hairline, lineWidth: focused ? 1.5 : 1))
    .contentShape(Rectangle())
    .onTapGesture { focused = true }
  }
}
