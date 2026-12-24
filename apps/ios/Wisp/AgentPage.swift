import QuickLook
import SwiftUI
import PhotosUI

/**
 * An agent's profile (the PhoneProfile drawing): its bubble, name and app; Message, Sessions and Edit;
 * what it thinks with, where it works and what it knows; then All settings. Recent work, files, who can
 * message, background checks, connections and remove are under ⋯.
 */
struct AgentPage: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agent: Agent
  @State private var chat: Channel?
  @State private var editing = false
  @State private var more = false
  @State private var page: AgentMorePage?
  @State private var removing = false
  @State private var action = FormAction()
  @State private var think = AgentThink()
  @State private var models = false
  @State private var watching: WatchingInfo?
  @State private var sharedId: String?

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var device: AgentNode? { store.nodes.first { $0.id == current.nodeId } }
  private var computer: Computer? { store.computers.first { $0.id == current.computerId } }
  private var canEdit: Bool { AgentHold.canEdit(store, current) }
  private var outside: Bool { Readiness.runsOutside(current.harness) }

  var body: some View {
    VStack(spacing: 0) {
      TopBar {
        CircleButton(symbol: "chevron.left", label: "Back", id: "agent-back") { dismiss() }
      } center: {
        EmptyView()
      } trailing: {
        CircleButton(symbol: "ellipsis", label: "More", id: "agent-more") { more = true }
      }
      ScrollView {
        VStack(spacing: 22) {
          header
          if let held = AgentHold.by(current, device) {
            Text("Only \(held) can change \(current.name). It runs on \(device?.name ?? "their device").")
              .font(.system(size: 14)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
          }
          thinking
          place
          knows
          KitCard { link("slider.horizontal.3", "All settings", id: "agent-all-settings") { AgentAllSettings(agent: current) } }
          AgentError(text: action.error ?? think.action.error)
        }
        .padding(.horizontal, 16).padding(.bottom, 60)
      }
      .bubbleRefresh { await reload() }
    }
    .background { profileBackground }
    .environment(\.hasWall, photoWall)
    .toolbar(.hidden, for: .navigationBar)
    .toolbar(.hidden, for: .tabBar)
    .navigationBarBackButtonHidden(true)
    .kitDrop(isOpen: $more, label: "More") { moreRows }
    .modifier(AgentModelDrop(agent: current, think: think, open: $models))
    .navigationDestination(item: $chat) { ChannelView(channel: $0) }
    .navigationDestination(isPresented: $editing) { AgentEditPage(agent: current) }
    .navigationDestination(item: $page) { AgentMoreDestination(agent: current, page: $0) }
    .sheet(isPresented: $removing) { AgentRemoveSheet(agent: current, isPresented: $removing) { dismiss() } }
    .task { await reload() }
    .task(id: AgentThink.key(current)) { await think.load(store, agent.id) }
    .task(id: store.backgroundVersion) { watching = await store.watchingInfo(agent.id) ?? watching }
    .task(id: current.computerId) { sharedId = (try? await store.computerSettings())?.sharedComputerId }
    .onAppear { Task { watching = await store.watchingInfo(agent.id) ?? watching } }
    .onChange(of: store.agents.contains { $0.id == agent.id }) { _, exists in if !exists { dismiss() } }
  }

  private func reload() async {
    await AgentShortList.reload(store, current)
    await store.refreshWork()
  }

  @ViewBuilder private var moreRows: some View {
    KitMenuRow("list.bullet", "Recent work", chevron: true) { open(.runs) }.accessibilityIdentifier("agent-activity")
    KitMenuRow("folder", "Files", chevron: true) { open(.files) }.accessibilityIdentifier("agent-library")
    if AgentShortList.canAsk(store, current) { KitMenuRow("person.2", "Who can message", chevron: true) { open(.who) }.accessibilityIdentifier("agent-who") }
    if store.features.background { KitMenuRow("moon", "Background checks", chevron: true) { open(.background) }.accessibilityIdentifier("agent-background") }
    KitMenuRow("link", "Connect another app", chevron: true) { open(.connections) }.accessibilityIdentifier("agent-connect")
    if store.canManage {
      KitMenuLine()
      KitMenuRow("trash", "Remove \(current.name)", destructive: true) { more = false; removing = true }.accessibilityIdentifier("agent-remove")
    }
  }

  private func open(_ p: AgentMorePage) { more = false; page = p }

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
    VStack(spacing: 0) {
      AgentAvatar(agent: current, size: 96, showStatus: false, interactive: true)
      Text(current.name).font(.system(size: 28, weight: .bold)).tracking(-0.28).foregroundStyle(Palette.text)
        .lineLimit(1).minimumScaleFactor(0.7).padding(.top, 8).accessibilityAddTraits(.isHeader)
      Text(AgentLine.app(current))
        .font(.system(size: 15)).foregroundStyle(Palette.muted).multilineTextAlignment(.center).padding(.top, 2)
        .accessibilityIdentifier("agent-subtitle")
      HStack(spacing: 10) {
        KitPill(title: "Message", main: true) { action.run { chat = try await store.dm(with: current) } }
          .disabled(action.busy).accessibilityIdentifier("agent-message")
        if store.role != "guest" { AgentSessionsPill(agent: current) }
        if canEdit { KitPill(title: "Edit") { editing = true }.accessibilityIdentifier("agent-edit") }
      }.padding(.top, 14)
    }
    .frame(maxWidth: .infinity)
    .padding(.top, 2)
  }

  private var thinking: some View {
    let efforts = AgentModelList.offered(think.info, current.model).efforts
    let access = AgentAccess.from(current.settings?.access)
    let mode = think.info?.catalog?.mode(for: current.settings)?.label
    return section("Thinking") {
      AgentModelRow(agent: current, think: think, canEdit: canEdit, open: $models)
      if !outside, !efforts.isEmpty {
        if efforts.count <= 5 {
          VStack(spacing: 0) {
            // no level of its own and none the app calls usual: the app picks
            KitRow("gauge.with.dots.needle.50percent", "Effort") { if think.loaded, think.effort(current) == nil { KitValue("Automatic", end: .none) } }
            AgentEffortBar(agent: current, think: think, canEdit: canEdit, track: Kit.well).padding(.horizontal, 12).padding(.bottom, 12)
          }
        } else {
          link("gauge.with.dots.needle.50percent", "Effort", value: think.effort(current).map(AgentLine.effort) ?? "Automatic", id: "agent-effort") { AgentThinkingPage(agent: current) }
        }
      }
      link("shield", "Permissions", value: think.loaded ? mode ?? access.label : "", id: "agent-permissions") { AgentPermissions(agent: current) }
    }
  }

  private var place: some View {
    let row = AgentLine.window(agent: current, computer: computer, sharedId: sharedId)
    return section("Where it works") {
      if store.canViewComputers {
        link(row.symbol, row.label, value: row.value, id: "agent-computer") { AgentComputerView(agent: current) }
      }
      if !outside {
        let value = AgentLine.runsOn(current, sharedId: sharedId, computers: store.computers, nodes: store.nodes)
        if store.canManage {
          link("laptopcomputer", "Runs on", value: value, id: "agent-runs-on") { AgentRunsOnPage(agent: current) }
        } else {
          KitRow("laptopcomputer", "Runs on", value: value, end: .none)
        }
      }
      link("eye", "Watching", value: AgentLine.watching(watching), id: "agent-watching") { AgentWatchingPage(agent: current) }
    }
  }

  private var knows: some View {
    let counts = AgentCounts(store, current)
    return section("What it knows") {
      link("brain", "Memory", value: counts.notesText, id: "agent-memory") { AgentMemoryPage(agent: current) }
      link("powerplug", "Apps and skills", value: counts.usable > 0 ? "\(counts.usable)" : "", id: "agent-apps") { AgentAppsPage(agent: current) }
      if store.features.routines {
        link("calendar.badge.clock", "Routines", value: counts.routines > 0 ? "\(counts.routines)" : "", id: "agent-routines") { RoutinesView(agent: current) }
      }
    }
  }

  private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
    VStack(spacing: 0) {
      KitCaption(title)
      KitCard(content: content)
    }
  }

  private func link<D: View>(_ symbol: String, _ title: String, value: String = "", id: String, @ViewBuilder _ destination: () -> D) -> some View {
    AgentLink(symbol: symbol, title: title, value: value, id: id, destination: destination)
  }
}

/** A row that opens a page: icon, words, what's there, chevron. */
struct AgentLink<D: View>: View {
  var symbol: String
  var title: String
  var value: String
  var id: String
  var destination: D

  init(symbol: String, title: String, value: String = "", id: String, @ViewBuilder destination: () -> D) {
    self.symbol = symbol; self.title = title; self.value = value; self.id = id; self.destination = destination()
  }

  var body: some View {
    NavigationLink { destination } label: { KitRow(symbol, title, value: value) }
      .buttonStyle(.plain)
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier(id)
  }
}

/** Sessions, with how many are going on. On its own so a session's change redraws only this. */
struct AgentSessionsPill: View {
  @Environment(Store.self) private var store
  var agent: Agent

  var body: some View {
    let count = store.work.going(agent.id).count
    NavigationLink { AgentSessionsPage(agent: agent) } label: { KitPillLabel(title: "Sessions", count: count) }
      .buttonStyle(.press)
      .accessibilityLabel(count > 0 ? "Sessions, \(count) going on" : "Sessions")
      .accessibilityIdentifier("agent-sessions")
  }
}

/** What the profile and All settings count: only what the hub says. */
@MainActor struct AgentCounts {
  var notes: Int
  var usable: Int
  var routines: Int

  init(_ store: Store, _ agent: Agent) {
    notes = store.notes.filter { AgentLine.ownNote(agent.id, $0.path) }.count
    usable = store.skills.filter { $0.has(agent.id) }.count + store.connectors.filter { $0.has(agent.id) && $0.enabled != false }.count
    routines = store.routines.filter { $0.agentId == agent.id && $0.enabled != false }.count
  }

  var notesText: String { notes == 0 ? "" : "\(notes) \(notes == 1 ? "note" : "notes")" }
}

/** The pages under ⋯. */
enum AgentMorePage: Hashable, Identifiable { case runs, files, who, background, connections, app; var id: Self { self } }

struct AgentMoreDestination: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var page: AgentMorePage
  @State private var run = RunInfo()

  var body: some View {
    switch page {
    case .runs: AgentActivityPage(agent: agent)
    case .files: AgentLibraryPage(agent: agent)
    case .who: AgentWhoPage(agent: agent)
    case .background: BackgroundView(agent: agent)
    case .connections: AgentConnect(agent: agent)
    case .app:
      HarnessPicker(agent: agent, info: run).task {
        if let dm = store.channels.first(where: { $0.isDM && store.dmAgent($0)?.id == agent.id }) { await run.load(store, agent: agent, channel: dm.id, thread: nil) }
      }
    }
  }
}

/** "Remove Scout?", from ⋯. */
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
        link("Library", id: "agent-library", icon: "books.vertical") { AgentLibraryPage(agent: current) }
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
          // everything else, in one list (board 16c)
          link("All settings", id: "agent-all-settings", icon: "slider.horizontal.3") { AgentAllSettings(agent: current) }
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

  private var noteCount: Int { AgentCounts(store, current).notes }
  private var appsAndSkills: Int { AgentCounts(store, current).usable }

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
 * Edit (board 12): everything you'd change in one place. The bubble (tap for Bubble look), Name and
 * handle, Personality and Instructions; Look (Bubble, Chat background); Voice; Brain (Model, Harness,
 * Computer). Done saves the name and handle.
 */
struct AgentEditPage: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agent: Agent
  @State private var name = ""
  @State private var handle = ""
  @State private var loaded = false
  @State private var voiceSheet = false
  @State private var models: AgentModels?
  @State private var run = RunInfo()
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var device: AgentNode? { store.nodes.first { $0.id == current.nodeId } }
  private var computer: Computer? { store.computers.first { $0.id == current.computerId } }
  private var finalHandle: String { ManagementText.handle(handle) }
  private var handleTaken: Bool { store.agents.contains { $0.handle == finalHandle && $0.id != current.id } }
  private var handleValid: Bool { finalHandle.range(of: "^[a-z][a-z0-9-]{0,31}$", options: .regularExpression) != nil }
  private var valid: Bool { !name.trimmed.isEmpty && name.count <= 80 && handleValid && !handleTaken }
  private var dmChannel: Channel? { store.channels.first { $0.isDM && store.dmAgent($0)?.id == current.id } }

  var body: some View {
    AgentFrame(title: "Edit \(current.name)", trailing: {
      Button { save() } label: {
        Text(action.busy ? "Saving" : "Done").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.sheet)
          .padding(.horizontal, 16).frame(height: 36).background(Capsule().fill(Palette.text))
      }
      .buttonStyle(.press).disabled(!valid || action.busy).opacity(valid ? 1 : 0.4)
      .accessibilityIdentifier("edit-save")
    }) {
      NavigationLink { BubbleLookPage(agent: current) } label: {
        AgentAvatar(agent: current, size: 96, showStatus: false)
          .overlay(alignment: .bottomTrailing) {
            Image(systemName: "pencil").font(.system(size: 12, weight: .semibold)).foregroundStyle(Palette.text)
              .frame(width: 28, height: 28).background(Circle().fill(Palette.card)).overlay(Circle().strokeBorder(Palette.cardBorder))
          }
      }
      .buttonStyle(.press).frame(maxWidth: .infinity).padding(.vertical, 4)
      .accessibilityLabel("Bubble look").accessibilityIdentifier("edit-look")

      caption("Name")
      NameField(placeholder: current.name, text: $name, id: "edit-name")
      CardGroup {
        HStack(spacing: 2) {
          Text("@").foregroundStyle(Palette.faint)
          TextField("handle", text: Binding(get: { handle }, set: { handle = ManagementText.typingHandle($0.replacingOccurrences(of: "@", with: "")) }))
            .textInputAutocapitalization(.never).autocorrectionDisabled().foregroundStyle(Palette.muted)
        }
        .font(.system(size: 15)).padding(.horizontal, 14).frame(height: 44).accessibilityIdentifier("edit-handle")
      }
      if handleTaken { AgentError(text: "@\(finalHandle) is taken. Pick another.") }
      else if !handle.isEmpty && !handleValid { AgentError(text: "Start with a letter a to z. Use letters, numbers and dashes.") }
      CardGroup {
        NavigationLink { AgentPersonalityPage(agent: current) } label: { RowLabel(title: "Personality") }
          .buttonStyle(.plain).accessibilityIdentifier("edit-personality")
        NavigationLink { AgentInstructionsPage(agent: current) } label: { RowLabel(title: "Instructions", value: AgentShortList.does(current)) }
          .buttonStyle(.plain).accessibilityIdentifier("edit-instructions")
      }

      caption("Look")
      CardGroup {
        NavigationLink { BubbleLookPage(agent: current) } label: { RowLabel(title: "Bubble") }
          .buttonStyle(.plain).accessibilityIdentifier("edit-bubble")
        NavigationLink {
          AgentFrame(title: "Chat background", subtitle: current.name) { AgentBackgroundTab(agent: current) }
        } label: { RowLabel(title: "Chat background", value: backgroundValue) }
          .buttonStyle(.plain).accessibilityIdentifier("edit-background")
      }

      caption("Voice calls")
      CardGroup {
        Button { voiceSheet = true } label: { RowLabel(title: "Voice", value: voiceValue) }
          .buttonStyle(.plain).accessibilityIdentifier("edit-voice")
      }

      caption("Brain")
      CardGroup {
        NavigationLink { AgentThinkingPage(agent: current) } label: { RowLabel(title: "Thinking", value: AgentModelList.summary(current, models)) }
          .buttonStyle(.plain).accessibilityIdentifier("edit-thinking")
        NavigationLink { HarnessPicker(agent: current, info: run).task { if let dm = dmChannel { await run.load(store, agent: current, channel: dm.id, thread: nil) } } } label: {
          RowLabel(title: "Harness", value: HarnessChoice.label(current.harness))
        }.buttonStyle(.plain).accessibilityIdentifier("agent-harness")
        if store.canViewComputers {
          NavigationLink { AgentComputerView(agent: current) } label: {
            RowLabel(title: "Computer", value: AgentLine.computer(agent: current, computer: computer, device: device))
          }.buttonStyle(.plain).accessibilityIdentifier("agent-computer-settings")
        }
      }
      AgentError(text: action.error)
    }
    .sheet(isPresented: $voiceSheet) { AgentVoiceSheet(agent: current) }
    .task {
      guard !loaded else { return }
      name = current.name; handle = current.handle; loaded = true
      models = try? await store.agentModels(current.id)
    }
  }

  private func caption(_ text: String) -> some View {
    Text(text).font(.system(size: 13)).foregroundStyle(Palette.faint).padding(.horizontal, 14).padding(.bottom, -6)
  }

  private var backgroundValue: String {
    switch current.settings?.background?.value {
    case .none: "Default"
    case .some(.none): "None"
    case .some(.color): "Colour"
    case .some(.photo): "Photo"
    }
  }

  private var voiceValue: String {
    let voice = current.settings?.voice
    if let id = voice?.openai, !id.isEmpty { return id.prefix(1).uppercased() + id.dropFirst() }
    if voice?.elevenlabs?.isEmpty == false { return "ElevenLabs" }
    if voice?.device?.isEmpty == false { return "On device" }
    return "Automatic"
  }

  private func save() {
    action.run {
      var fields: Fields = [:]
      if name.trimmed != current.name { fields["name"] = AnyEncodable(name.trimmed) }
      if finalHandle != current.handle { fields["handle"] = AnyEncodable(finalHandle) }
      if !fields.isEmpty { _ = try await store.updateAgent(current.id, fields) }
      dismiss()
    }
  }
}

/**
 * Bubble look (board 12): the bubble big, then Colour (twelve, your own, or back to its default) or
 * Shape. Done saves it.
 */
struct BubbleLookPage: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agent: Agent
  @State private var look: GhostLook
  @State private var tab = "colour"
  @State private var action = FormAction()
  @State private var words = ""
  @State private var photoItem: PhotosPickerItem?
  @State private var uploading = false
  private let original: GhostLook
  private let seed: String

  /** the six bubble colours, then six more (board 12's second row) */
  static let swatches: [(name: String, hex: String)] = BubbleColors.all + [
    ("Red", "#ff6b6b"), ("Sand", "#c9a27e"), ("Teal", "#5fd3e6"), ("Purple", "#d38cf5"), ("Lime", "#9ad86b"), ("Rose", "#f7a8d8"),
  ]

  init(agent: Agent) {
    self.agent = agent
    seed = agent.handle
    original = (agent.settings?.appearance ?? GhostLook.defaultAppearance(agent.handle)).resolved
    _look = State(initialValue: original)
    _tab = State(initialValue: original.photo == nil ? "colour" : "photo")
  }

  private var color: String { BubbleColors.color(look, seed: seed).lowercased() }

  var body: some View {
    AgentFrame(title: "Bubble", trailing: {
      Button { save() } label: {
        Text(action.busy ? "Saving" : "Done").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.sheet)
          .padding(.horizontal, 16).frame(height: 36).background(Capsule().fill(Palette.text))
      }
      .buttonStyle(.press).disabled(action.busy || !store.canManage)
      .accessibilityIdentifier("look-save")
    }) {
      Segments(options: [("colour", "Colour"), ("shape", "Shape"), ("describe", "Describe"), ("photo", "Photo")], selection: $tab, id: "look-tab")
      GhostView(look: look, seed: seed, size: 120, interactive: true)
        .frame(width: 120, height: 120).frame(maxWidth: .infinity).padding(.vertical, 8)
        .accessibilityLabel("\(agent.name)'s bubble")
      switch tab {
      case "shape": shapes
      case "describe": describe
      case "photo": photo
      default: colours
      }
      AgentError(text: action.error)
    }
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

  private func save() {
    action.run {
      if look != original { try await store.saveLook(look, for: agent) }
      dismiss()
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
    AgentFrame(title: "Library", subtitle: agent.name) {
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
      let all: [LibraryFile] = try await store.fetch { try await $0.get("/api/files") }
      files = all.filter { $0.uploader?.kind == "agent" && $0.uploader?.id == agent.id }.sorted { ($0.createdAt ?? "") > ($1.createdAt ?? "") }
    } catch { action.error = error.localizedDescription; files = [] }
  }

  private func open(_ f: LibraryFile) {
    action.run { preview = try await store.localFile(f.id, name: f.name) }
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
