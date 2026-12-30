import SwiftUI

// The smaller pages of an agent: who can message it, its apps and skills, memory, activity and a run.

// MARK: who can message

/** Who can message (agent-Access.dc.html): only me, anyone, or picked people; plus the device's own rule. */
struct AgentWhoPage: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var agent: Agent
  @State private var mode = "anyone"
  @State private var people: Set<String> = []
  @State private var loaded = false
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var device: AgentNode? { store.nodes.first { $0.id == current.nodeId } }
  private var canSet: Bool { (store.isOwner || current.settings?.createdBy == store.me?.id) && (store.features.invite || store.members.count > 1) }
  private var saved: String { AgentLine.askMode(current, device: device) }
  /** on someone else's private device only they can open it up */
  private var locked: Bool { device?.mine != true && device?.shared != true && current.settings?.anyoneCanAsk != true && saved == "me" && device != nil && store.harnessOnDevice(current) }
  private var savedPeople: Set<String> { Set(current.settings?.respondPeople ?? []) }
  private var dirty: Bool { mode != saved || (mode == "people" && people != savedPeople) }

  var body: some View {
    AgentFrame(title: "Who can message", subtitle: current.name) {
      if canSet && !locked {
        CardGroup {
          ChoiceRow(title: "Only me", selected: mode == "me") { mode = "me" }
          ChoiceRow(title: "Anyone", subtitle: "Everyone in \(store.workspace?.name ?? "this workspace")", selected: mode == "anyone") { mode = "anyone" }
          ChoiceRow(title: "Picked people", selected: mode == "people") { mode = "people" }
        }.disabled(action.busy)
        if mode == "people" {
          CardCaption("Picked people")
          if store.otherPeople.isEmpty && store.me == nil {
            AgentCard { Text("Nobody else is here yet.").font(.system(size: 15)).foregroundStyle(Palette.muted) }
          } else {
            CardGroup {
              ForEach(store.members) { member in
                ChoiceRow(title: member.preferredName ?? member.name, subtitle: member.id == store.me?.id ? "\(member.role.capitalized) · you" : member.role.capitalized, selected: people.contains(member.id), action: {
                  if people.contains(member.id) { people.remove(member.id) } else { people.insert(member.id) }
                }, leading: { initials(member) })
              }
            }.disabled(action.busy)
            CardCaption("People you pick can message @\(current.handle) in chats and teams. Nobody else here yet? Invite people first from Settings.")
          }
        }
        AgentError(text: action.error)
        PillButton(title: "Save", busy: action.busy, id: "who-save") {
          action.run { _ = try await store.updateAgent(current.id, ["settings": AnyEncodable(AskWho.settings(mode, people: people))]); dismiss() }
        }.disabled(!dirty || action.busy || (mode == "people" && people.isEmpty))
      }
      if locked, let device {
        AgentCard { Text("Only \(device.ownerName ?? "its owner") can ask it, because it runs on their device \"\(device.name)\". They can open it up here.").font(.system(size: 15)).foregroundStyle(Palette.muted) }
      }
    }
    .onAppear {
      guard !loaded else { return }
      mode = saved; people = savedPeople; loaded = true
    }
  }

  private func initials(_ member: Member) -> some View {
    InitialsDot(name: member.preferredName ?? member.name, size: 36, photo: member.photo)
  }
}

// MARK: apps and skills

/**
 * Apps and skills (agent-Apps.dc.html, agent-Skills.dc.html): one page for both. Turn Apple, each
 * connected app and each skill on or off for this agent only; Connect an app and Browse skills open the Marketplace.
 */
struct AgentAppsPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var action = FormAction()
  @State private var loaded = false
  @State private var skillsLoaded = false

  var body: some View {
    AgentFrame(title: "Apps and skills", subtitle: agent.name) {
      CardCaption("Apps")
      // Apple, once added: on for every agent; this agent is the exception when switched off here
      if store.features.apple, let apple = store.apple, apple.on != false {
        CardGroup {
          SwitchRow(title: "Apple", subtitle: "iMessage, Contacts, Calendar, Reminders, Location",
                    isOn: Binding(get: { apple.settings.allows(agent.id) }, set: { on in action.run { try await store.setAppleAgent(agent.id, on: on) } }), id: "app-apple")
        }
        .disabled(!store.isOwner || action.busy)
      }
      if store.connectors.isEmpty {
        AgentCard { Text(loaded ? "No apps are connected yet." : "Loading…").font(.system(size: 15)).foregroundStyle(Palette.muted) }
      } else {
        CardGroup {
          ForEach(store.connectors) { app in
            if app.forAll {
              SwitchRow(title: app.name, subtitle: "All agents", isOn: .constant(true), id: "app-\(app.id)").disabled(true)
            } else {
              SwitchRow(title: app.name, subtitle: app.needsSignIn ? "Needs sign-in" : app.description ?? app.category,
                        isOn: Binding(get: { app.agentIds?.contains(agent.id) == true }, set: { on in set(app, on) }), id: "app-\(app.id)")
            }
          }
        }
        .disabled(!store.canManage || action.busy)
      }
      NavigationLink { ConnectorsView() } label: { PillLabel(title: "Connect an app", kind: .secondary) }
        .buttonStyle(.plain).accessibilityIdentifier("apps-connect")
      CardCaption("Skills")
      if store.skills.isEmpty {
        AgentCard { Text(skillsLoaded ? "No skills yet." : "Loading…").font(.system(size: 15)).foregroundStyle(Palette.muted) }
      } else {
        CardGroup {
          ForEach(store.skills) { skill in
            if skill.forAll {
              SwitchRow(title: skill.name, subtitle: "All agents", isOn: .constant(true), id: "skill-\(skill.id)").disabled(true)
            } else {
              SwitchRow(title: skill.name, subtitle: skill.plain?.does ?? skill.description,
                        isOn: Binding(get: { skill.agentIds?.contains(agent.id) == true }, set: { on in set(skill, on) }), id: "skill-\(skill.id)")
            }
          }
        }
        .disabled(!store.canManage || action.busy)
      }
      NavigationLink { MarketplaceView(start: .skills) } label: { PillLabel(title: "Browse skills", kind: .secondary) }
        .buttonStyle(.plain).accessibilityIdentifier("skills-browse")
      CardCaption("Turning one off takes it from \(agent.name) only. Other agents keep it.")
      AgentError(text: action.error)
    }
    .task {
      if store.features.apple && store.apple == nil { await store.refreshApple() }
      try? await store.refreshConnectors()
      loaded = true
      try? await store.refreshSkills()
      skillsLoaded = true
    }
  }

  private func set(_ app: AppConnector, _ on: Bool) {
    var ids = Set(app.agentIds ?? [])
    if on { ids.insert(agent.id) } else { ids.remove(agent.id) }
    action.run { _ = try await store.saveConnector(app.id, ["agentIds": AnyEncodable(ids.sorted())]) }
  }

  private func set(_ skill: HelperSkill, _ on: Bool) {
    var ids = Set(skill.agentIds ?? [])
    if on { ids.insert(agent.id) } else { ids.remove(agent.id) }
    action.run { _ = try await store.saveSkill(skill.id, ["agentIds": AnyEncodable(ids.sorted())]) }
  }
}

// MARK: memory

/** Memory (agent-Memory.dc.html): its notes folder, recent notes, what loads at startup, who can edit. */
struct AgentMemoryPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  /** opened from its profile, which has its instructions and character on Info and who can edit them under Permissions */
  var onProfile = false

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var folder: String { "agents/\(current.id)" }
  private var recent: [MemoryNote] {
    Array(store.notes.filter { $0.path.hasPrefix(folder + "/") && $0.path != SoulText.path(current.id) }
      .sorted { ($0.updatedAt ?? 0) > ($1.updatedAt ?? 0) }.prefix(5))
  }

  var body: some View {
    AgentFrame(title: "Memory", subtitle: current.name) {
      CardGroup {
        NavigationLink { MemoryFolderView(folder: folder) } label: {
          RowLabel(title: "\(current.name)'s notes", leading: { rowIcon("folder") })
        }.buttonStyle(.plain).accessibilityIdentifier("memory-folder-row")
      }
      CardCaption("Recent notes")
      if recent.isEmpty {
        AgentCard { Text("No notes yet. \(current.name) writes here as it learns.").font(.system(size: 15)).foregroundStyle(Palette.muted) }
      } else {
        CardGroup {
          ForEach(recent) { note in
            NavigationLink { NoteView(path: note.path) } label: {
              RowLabel(title: note.name, subtitle: edited(note))
            }.buttonStyle(.plain)
          }
        }
      }
      if !onProfile {
        CardCaption("Always remind it")
        CardGroup {
          NavigationLink { AgentPersonalityPage(agent: current) } label: { RowLabel(title: "Personality") }.buttonStyle(.plain)
          NavigationLink { AgentInstructionsPage(agent: current) } label: { RowLabel(title: "Instructions") }.buttonStyle(.plain)
        }
        CardGroup {
          NavigationLink { AgentPermissions(agent: current) } label: {
            RowLabel(title: "Who can edit its notes", value: current.settings?.soulLocked == true ? "Only people" : "People and \(current.name)")
          }.buttonStyle(.plain)
        }
      }
      NavigationLink { MemoryFolderView(folder: folder) } label: { PillLabel(title: "Open in Vault", kind: .secondary) }
        .buttonStyle(.plain).accessibilityIdentifier("memory-open")
    }
    .task { try? await store.refreshNotes() }
  }

  private func edited(_ note: MemoryNote) -> String {
    guard let ms = note.updatedAt else { return "Edited" }
    return "Edited " + Date(timeIntervalSince1970: ms / 1000).formatted(.relative(presentation: .named))
  }
}

// MARK: activity

/**
 * Activity: its recent work (tap one for what happened), its newest files, then how much room your chat
 * with it has left and what's left of its plan.
 */
struct AgentActivityTab: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var runs: [AgentRun]?
  @State private var error: String?
  /** every run, not only the newest few */
  @State private var all = false
  @State private var files: [AgentLibraryPage.LibraryFile]?
  @State private var used: AgentContextInfo?
  @State private var preview: URL?
  @State private var action = FormAction()

  /** how many runs show before the rest is asked for */
  static let few = 5

  var body: some View {
    AgentTabScroll(spacing: 20) {
      VStack(spacing: 0) {
        KitCaption("Recent work")
        if let runs { work(runs) } else if error == nil { ProgressView().frame(maxWidth: .infinity).padding(.top, 20) }
        AgentError(text: error)
        if error != nil { PillButton(title: "Try again", kind: .secondary) { Task { await load() } } }
      }
      made
      use
    }
    .quickLookPreview($preview)
    .task(id: agent.status) { await load() }
    .bubbleRefresh { await load() }
  }

  private func work(_ runs: [AgentRun]) -> some View {
    KitCard(inset: 16) {
      if runs.isEmpty { KitRow("Nothing yet", leading: { EmptyView() }) { EmptyView() } }
      ForEach(all ? runs : Array(runs.prefix(Self.few))) { run in
        NavigationLink { AgentRunPage(agent: agent, run: run) } label: { runRow(run) }
          .buttonStyle(.plain).accessibilityIdentifier("activity-run")
      }
      if !all, runs.count > Self.few {
        Button { all = true } label: { KitRow("Show more", leading: { EmptyView() }) { EmptyView() } }
          .buttonStyle(.plain).accessibilityIdentifier("activity-more")
      }
    }
  }

  private var made: some View {
    VStack(spacing: 0) {
      KitCaption("Files")
      KitCard(inset: 16) {
        ForEach((files ?? []).prefix(3)) { f in
          Button { action.run { preview = try await store.localFile(f.id, name: f.name) } } label: {
            KitRow(f.name, leading: { EmptyView() }) { KitValue(f.createdAt.flatMap(Wire.date).map { $0.formatted(.relative(presentation: .named)) } ?? "") }
          }
          .buttonStyle(.plain)
        }
        NavigationLink { AgentLibraryPage(agent: agent) } label: { KitRow("All its files", leading: { EmptyView() }) { KitValue(files.map { $0.isEmpty ? "None yet" : "\($0.count)" } ?? "") } }
          .buttonStyle(.plain).accessibilityIdentifier("agent-files")
      }
      AgentError(text: action.error)
    }
  }

  @ViewBuilder private var use: some View {
    if used?.fraction != nil || used?.plan != nil {
      KitCard {
        if let f = used?.fraction { KitRow("chart.pie", "Room left in this chat", value: "\(100 - Int((f * 100).rounded()))%", end: .none) }
        if let plan = used?.plan { KitRow("hourglass", "Plan", value: ModelWords.planLine(plan), end: .none) }
      }
    }
  }

  private func runRow(_ run: AgentRun) -> some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(RunLine.title(run)).font(.system(size: 15)).foregroundStyle(Palette.text).lineLimit(2).multilineTextAlignment(.leading)
        Text(when(run)).font(.system(size: 13)).foregroundStyle(Palette.faint).lineLimit(1)
        if let why = RunLine.reason(run, harness: agent.harness, device: device?.name) {
          Text(why).font(.system(size: 13)).foregroundStyle(Palette.statusProblemText).lineLimit(2)
        }
      }
      Spacer(minLength: 8)
      VStack(alignment: .trailing, spacing: 3) {
        StatusPill(run: run)
        if let time = RunLine.duration(from: run.createdAt, to: run.finishedAt) {
          Text(run.status == "running" ? "\(time) so far" : time).font(.system(size: 13)).foregroundStyle(Palette.faint)
        }
      }
      Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint)
    }
    .padding(.horizontal, 16).padding(.vertical, 10).frame(minHeight: 68).contentShape(Rectangle())
  }

  private func when(_ run: AgentRun) -> String {
    let place = placeName(run).map { " · in \($0)" } ?? ""
    if run.status == "running" { return "Now" + place }
    guard let date = run.createdAt.flatMap(Wire.date) else { return place.isEmpty ? "" : String(place.dropFirst(3)) }
    return RunLine.day(date) + place
  }

  private var device: AgentNode? { store.nodes.first { $0.id == (store.agent(agent.id) ?? agent).nodeId } }

  private func placeName(_ run: AgentRun) -> String? {
    RunLine.place(channelName: run.channelName, title: run.channelId.flatMap { id in store.channels.first { $0.id == id } }.map { store.title(of: $0) })
  }

  private func load() async {
    do { runs = try await store.agentRuns(agent.id); error = nil }
    catch { self.error = error.localizedDescription }
    if let fresh = try? await store.agentFiles(agent.id) { files = fresh }
    if let dm = AgentNotify.chat(store, agent.id), let fresh = try? await store.agentContext(agent.id, channel: dm.id, thread: nil) { used = fresh }
  }
}

/** Working, Done or Failed in a small pill. */
struct StatusPill: View {
  var run: AgentRun
  var body: some View {
    let text = RunLine.status(run)
    let color: Color = RunLine.isGood(run) ? Palette.statusOnline : RunLine.isBad(run) ? Palette.red : run.status == "running" ? Palette.accent : Palette.muted
    Text(text).font(.system(size: 12, weight: .semibold)).foregroundStyle(color)
      .padding(.horizontal, 10).frame(height: 24).background(Capsule().fill(color.opacity(0.16)))
  }
}

/** Run (agent-Run.dc.html): status, where, which device, and what happened as a timeline. */
struct AgentRunPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var run: AgentRun
  @State private var chat: Channel?
  @State private var thread: ThreadRef?

  private var device: AgentNode? { store.nodes.first { $0.id == (store.agent(agent.id) ?? agent).nodeId } }
  private var channel: Channel? { run.channelId.flatMap { id in store.channels.first { $0.id == id } } }

  var body: some View {
    AgentFrame(title: "Run", subtitle: RunLine.title(run)) {
      CardGroup {
        info("Status", RunLine.status(run))
        if let place = RunLine.place(channelName: run.channelName, title: channel.map { store.title(of: $0) }) { info("Where", place) }
        if let device { info("Ran on", device.name) }
        if let time = RunLine.duration(from: run.createdAt, to: run.finishedAt) { info("Took", time) }
      }
      CardCaption("What it did")
      AgentCard {
        VStack(alignment: .leading, spacing: 0) {
          step(symbol: "bubble.left", title: asked, detail: [started, RunLine.place(channelName: run.channelName, title: channel.map { store.title(of: $0) }).map { "from \($0)" }].compactMap { $0 }.joined(separator: " · "), last: false)
          if run.status == "running" {
            step(symbol: "ellipsis", title: store.activity[agent.id].flatMap { $0 == "started" ? nil : $0 } ?? "Working on it", detail: RunLine.duration(from: run.createdAt, to: nil).map { "\($0) so far" } ?? "", last: true)
          } else {
            step(symbol: RunLine.isBad(run) ? "exclamationmark.circle" : "checkmark.circle", title: outcome, detail: finish, last: true, bad: RunLine.isBad(run))
          }
        }
      }
      if channel != nil {
        Button { RunOpen.open(run, channel: channel, chat: &chat, thread: &thread) } label: { PillLabel(title: "Open the conversation", kind: .secondary) }.buttonStyle(.plain)
      }
    }
    .navigationDestination(item: $chat) { ChannelView(channel: $0) }
    .navigationDestination(item: $thread) { ThreadView(ref: $0) }
  }

  private var asked: String {
    let text = (run.trigger ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return run.kind == "background" ? "It checked in on its own" : text.isEmpty ? "You asked" : "You asked: \(text)"
  }

  private var started: String? { run.createdAt.flatMap(Wire.date).map { RunLine.day($0) } }

  private var outcome: String {
    if let why = RunLine.reason(run, harness: agent.harness, device: device?.name) { return why }
    return RunLine.status(run) == "Stopped" ? "Stopped before it finished" : "Finished"
  }

  private var finish: String {
    let time = RunLine.duration(from: run.createdAt, to: run.finishedAt)
    return time.map { RunLine.isBad(run) ? "Stopped after \($0)" : "Done in \($0)" } ?? ""
  }

  private func info(_ title: String, _ value: String) -> some View {
    HStack { Text(title).font(.system(size: 15)).foregroundStyle(Palette.text); Spacer(); Text(value).font(.system(size: 15)).foregroundStyle(Palette.faint).lineLimit(1) }
      .padding(.horizontal, 18).frame(minHeight: 54)
  }

  private func step(symbol: String, title: String, detail: String, last: Bool, bad: Bool = false) -> some View {
    HStack(alignment: .top, spacing: 12) {
      VStack(spacing: 0) {
        Image(systemName: symbol).font(.system(size: 14, weight: .medium)).foregroundStyle(bad ? Palette.red : Palette.muted)
          .frame(width: 28, height: 28).background(Circle().fill(Palette.control))
        if !last { Rectangle().fill(Palette.separator).frame(width: 1).frame(minHeight: 18) }
      }
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.system(size: 15)).foregroundStyle(bad ? Palette.red : Palette.text).fixedSize(horizontal: false, vertical: true)
        if !detail.isEmpty { Text(detail).font(.system(size: 13)).foregroundStyle(Palette.faint) }
      }.padding(.bottom, last ? 0 : 14)
      Spacer(minLength: 0)
    }
  }
}

extension RunLine {
  /** "Today 11:02 AM", "Yesterday 6:12 PM", "Oct 18 9:00 AM". */
  static func day(_ date: Date) -> String {
    let time = date.formatted(.dateTime.hour().minute())
    if Calendar.current.isDateInToday(date) { return "Today \(time)" }
    if Calendar.current.isDateInYesterday(date) { return "Yesterday \(time)" }
    return date.formatted(.dateTime.month(.abbreviated).day()) + " " + time
  }
}

/** Where "Open the conversation" goes: the run's own thread when it ran in one, else its chat. */
enum RunOpen {
  static func thread(for run: AgentRun) -> ThreadRef? {
    guard let channel = run.channelId, let root = run.threadId, !root.isEmpty else { return nil }
    return ThreadRef(channelId: channel, rootId: root)
  }
  static func open(_ run: AgentRun, channel: Channel?, chat: inout Channel?, thread: inout ThreadRef?) {
    if let ref = Self.thread(for: run) { thread = ref } else { chat = channel }
  }
}

// MARK: watching

/** What an agent watches for the person signed in (GET /api/agents/:id/watching). */
struct WatchingInfo: Decodable {
  struct Watched: Decodable, Identifiable {
    var watchId: String
    var app: String
    var what: String
    var paused: Bool
    var lastError: String?
    var id: String { watchId }
  }
  struct NotWatched: Decodable, Identifiable {
    var connectorId: String
    var name: String
    var word: String
    var id: String { connectorId }
  }
  var checksIn: Bool
  var everyMinutes: Int
  var watching: [Watched]
  var notWatching: [NotWatched]

  /** The profile's Watching value: the apps it watches, or "Nothing". */
  var word: String {
    var apps: [String] = []
    for w in watching where !w.paused && !apps.contains(w.app) { apps.append(w.app) }
    if apps.isEmpty { return "Nothing" }
    return apps.count <= 2 ? apps.joined(separator: ", ") : "\(apps.prefix(2).joined(separator: ", ")) +\(apps.count - 2)"
  }

  /** "Every 15 min", "Every hour", "Every 3 hours" */
  var every: String {
    if everyMinutes < 60 { return "Every \(everyMinutes) min" }
    let h = Int((Double(everyMinutes) / 60).rounded())
    return h == 1 ? "Every hour" : "Every \(h) hours"
  }
}

extension Store {
  func watchingInfo(_ agentId: String) async -> WatchingInfo? {
    try? await fetch { try await $0.get("/api/agents/\(agentId)/watching") }
  }

  /** This agent stops watching it; a watch nobody else is on goes away. */
  func stopWatching(_ watchId: String, agentId: String) async throws {
    let rest = (await watches()).first { $0.id == watchId }?.agentIds.filter { $0 != agentId } ?? []
    if rest.isEmpty { try await fetch { _ = try await $0.delete("/api/watches/\(watchId)") } }
    else { try await fetch { _ = try await $0.raw("PATCH", "/api/watches/\(watchId)", body: ["agentIds": rest]) } }
  }
}

/** Watching: whether it checks in on its own, what it tells you about (each with Stop), and the apps it doesn't watch. */
struct AgentWatchingPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var info: WatchingInfo?
  @State private var action = FormAction()

  var body: some View {
    AgentFrame(title: "Watching") {
      if let info {
        CardGroup {
          Toggle(isOn: Binding(get: { info.checksIn }, set: { on in checkIns(on) })) {
            HStack(spacing: 8) {
              Text("Checks in on its own").font(.system(size: 15)).foregroundStyle(Palette.text)
              Spacer(minLength: 8)
              if info.checksIn { Text(info.every).font(.system(size: 15)).foregroundStyle(Palette.faint).lineLimit(1) }
            }
          }
          .tint(Palette.statusOnline)
          .padding(.horizontal, 14).frame(minHeight: 48)
          .disabled(action.busy || !store.features.background)
          .accessibilityIdentifier("watching-checks-in")
        }
        if !info.watching.isEmpty {
          section("Tells you when") {
            CardGroup {
              ForEach(info.watching) { w in
                HStack(spacing: 12) {
                  VStack(alignment: .leading, spacing: 2) {
                    Text(w.app).font(.system(size: 15)).foregroundStyle(Palette.text).lineLimit(1)
                    Text(w.lastError ?? (w.paused ? "Paused" : w.what)).font(.system(size: 13)).foregroundStyle(w.lastError == nil ? Palette.faint : Palette.statusNeeds).lineLimit(1)
                  }
                  Spacer(minLength: 8)
                  Button { stop(w.watchId) } label: {
                    Text("Stop").font(.system(size: 13, weight: .medium)).foregroundStyle(Palette.text)
                      .padding(.horizontal, 12).frame(height: 30)
                      .background(Capsule().fill(Color(light: 0xE3E3EA, dark: 0x2F2F2F)))
                      .contentShape(Capsule())
                  }
                  .buttonStyle(.plain)
                  .disabled(action.busy)
                  .accessibilityLabel("Stop watching \(w.app)")
                  .accessibilityIdentifier("watching-stop-\(w.watchId)")
                }
                .padding(.horizontal, 14).padding(.vertical, 8).frame(minHeight: 56)
              }
            }
          }
        }
        if !info.notWatching.isEmpty {
          section("Not watched") {
            CardGroup {
              ForEach(info.notWatching) { n in
                RowLabel(title: n.name, value: n.word, chevron: false)
              }
            }
          }
        }
      }
      AgentError(text: action.error)
    }
    .task(id: store.backgroundVersion) { await load() }
  }

  private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title).font(.system(size: 13)).foregroundStyle(Palette.faint).padding(.horizontal, 14)
      content()
    }
  }

  private func load() async {
    if let fresh = await store.watchingInfo(agent.id) { info = fresh }
  }

  private func checkIns(_ on: Bool) {
    info?.checksIn = on
    action.run {
      defer { Task { await load() } }
      try await store.saveBackground(agent.id, ["enabled": AnyEncodable(on)])
    }
  }

  private func stop(_ watchId: String) {
    info?.watching.removeAll { $0.watchId == watchId }
    action.run {
      defer { Task { await load() } }
      try await store.stopWatching(watchId, agentId: agent.id)
    }
  }
}
