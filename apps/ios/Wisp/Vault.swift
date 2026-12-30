import SwiftUI

/** The parts of the Vault. */
enum VaultSection: Hashable {
  case notes, files, passwords
  /** guests get no passwords, like the web */
  static func shown(guest: Bool) -> [(VaultSection, String)] {
    [(.notes, "Notes"), (.files, "Files")] + (guest ? [] : [(.passwords, "Passwords")])
  }
}

/** Where the Vault's menu and rows lead. */
enum VaultRoute: Hashable {
  case graph, activity, access, about, storage, bring, linked
  case note(String, edit: Bool)
}

/** The Vault tab: Notes, Files and Passwords. Notes opens on the map with a sheet to pull up. */
struct VaultHome: View {
  @Environment(Store.self) private var store
  @Environment(\.colorScheme) private var scheme
  @State private var section: VaultSection = .notes
  @State private var browse = MemoryBrowse()
  @State private var model = VaultMapModel()
  @State private var version = 0
  @State private var rules: [VaultRule] = []
  @State private var picked: String?
  @State private var agentRules: (id: String, rules: [VaultRule])?
  @State private var detent: VaultDetent = .rest
  @State private var query = ""
  @State private var hits: [MemoryNote] = []
  @State private var expanded: Set<String> = ["shared"]
  @State private var menu = false
  @State private var creating = false
  @State private var picking = false
  @State private var adding = false
  @State private var route: VaultRoute?
  @State private var fitAll = 0
  /** a finger is on the list, and it was pulled down past its top */
  @State private var scrollHeld = false
  @State private var pulledDown = false
  @State private var cardHeight: CGFloat = 56
  @State private var headHeight: CGFloat = 44
  @State private var action = FormAction()
  @State private var cardError: String?
  @FocusState private var searching: Bool

  private static let segBottom: CGFloat = 60

  private var guest: Bool { store.role == "guest" }
  private var viewAs: String? { browse.viewAs }
  private var notes: [MemoryNote] { browse.notes ?? store.notes }
  private var viewingAgent: Agent? { viewAs.flatMap { v in store.agents.first { "agent:\($0.id)" == v } } }
  private var pickedAgent: Agent? { picked.flatMap { key in store.agents.first { "agents/\($0.id)" == key } } }

  var body: some View {
    GeometryReader { proxy in
      let h = proxy.size.height
      let fullTop = Self.segBottom + 6
      let restPeek = max(164, 30 + headHeight + 8 + cardHeight + 24)
      let midPeek = max(restPeek, min(320, h - fullTop - 100))
      var tops: [VaultDetent: CGFloat] = [.full: fullTop, .rest: max(fullTop, h - (pickedAgent == nil ? restPeek : 90))]
      if pickedAgent != nil { tops[.mid] = max(fullTop, h - midPeek) }
      let top = tops[detent] ?? tops[.rest]!
      return ZStack(alignment: .top) {
        notesLayer(topInset: proxy.safeAreaInsets.top, shows: h - Self.segBottom - (pickedAgent == nil ? restPeek : midPeek))
          .opacity(section == .notes ? 1 : 0).allowsHitTesting(section == .notes)
          // read from the top down: the bar, the map, then the sheet that lies over it (which so takes its own touches)
          .accessibilityElement(children: .contain).accessibilitySortPriority(1).accessibilityHidden(section != .notes)
        if section == .files { VaultFilesPane().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).padding(.top, Self.segBottom) }
        if section == .passwords { VaultPasswordsPane().frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top).padding(.top, Self.segBottom) }
        if section == .notes {
          VaultSheet(detent: $detent, tops: tops, height: h - fullTop + 140,
            head: sheetHead,
            content: sheetList(bottom: top - fullTop + 140 + (searching ? 280 : 0)))
          // the bar floats on the sheet's own colour, with no rows showing through it
          Kit.card.frame(height: 140).offset(y: h).accessibilityHidden(true)
        }
        KitSeg(options: VaultSection.shown(guest: guest), selection: $section, label: "What to show")
          .padding(.horizontal, 16).padding(.vertical, 8)
          .accessibilitySortPriority(2)
      }
      // the sheet reaches down behind the bar; the screen itself stays its own size, so the menu lands right
      .frame(width: proxy.size.width, height: h, alignment: .top)
      .kitDrop(isOpen: $menu, alignment: detent == .full ? .topTrailing : .bottomTrailing,
        insets: detent == .full ? EdgeInsets(top: fullTop + 80, leading: 16, bottom: 16, trailing: 16) : EdgeInsets(top: 8, leading: 16, bottom: max(8, h - top - 30), trailing: 16),
        width: 290, label: "More") { menuItems }
    }
    .mainBar()
    .ignoresSafeArea(.keyboard, edges: section == .notes ? .bottom : [])
    .background(Palette.ground.ignoresSafeArea())
    .toolbar(.hidden, for: .navigationBar)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("screen-memory")
    .navigationDestination(item: $route) { destination($0) }
    .sheet(isPresented: $creating) {
      NewNoteSheet(folder: picked ?? "people/\(store.me?.id ?? "")") { route = .note($0, edit: false) }
    }
    .sheet(isPresented: $picking) { ViewAsSheet(current: viewAs) { browse.viewAs = $0; picked = nil; detent = .rest } }
    .sheet(isPresented: $adding) {
      VaultAddStartSheet(name: pickedAgent?.name ?? "", paths: addable) { path in
        guard let agent = pickedAgent, let rules = agentRules?.rules else { return }
        change(VaultNoteAccess.startWith(agent: agent.id, rules: rules, path: path))
      }
    }
    .onChange(of: searching) { _, on in if on { detent = .full } }
    .onChange(of: section) { _, _ in menu = false; searching = false }
    .task { try? await store.connection().post("/api/vault/sync", Empty()) }
    .task(id: "\(store.memoryVersion)|\(viewAs ?? "")") { await load() }
    .task(id: mapKey) { await layOut() }
    .task(id: "\(picked ?? "")|\(store.memoryVersion)") { await loadAgent() }
    .task(id: query) {
      guard !query.trimmed.isEmpty else { hits = []; return }
      do {
        try await Task.sleep(for: .milliseconds(200))
        let found = try await store.searchNotes(query)
        if !Task.isCancelled { hits = found }
      } catch { if !Task.isCancelled && !(error is CancellationError) { action.error = error.localizedDescription } }
    }
  }

  // MARK: - the map

  private func notesLayer(topInset: CGFloat, shows: CGFloat) -> some View {
    VaultMapView(model: model, version: version, faces: faces, picked: picked, coverTop: topInset + Self.segBottom + (viewingAgent == nil ? 0 : 56), shows: shows - (viewingAgent == nil ? 0 : 56), fitAll: fitAll,
      onPick: { pick($0) }, onOpen: { route = .note($0, edit: false) })
      .ignoresSafeArea(edges: .top)
      .overlay {
        if browse.graph == nil {
          VStack(spacing: 12) {
            if browse.error != nil {
              Text("Couldn't load your notes").font(.system(size: 15)).foregroundStyle(Palette.muted)
              KitPill(title: "Try again") { Task { await load() } }
            } else { ProgressView() }
          }
          .padding(.bottom, 160)
        }
      }
      .overlay(alignment: .top) {
        if let agent = viewingAgent { ViewingBanner(agent: agent) { browse.viewAs = nil }.padding(.horizontal, 16).padding(.top, Self.segBottom) }
      }
  }

  private var faces: [String: VaultPlaceFace] {
    var out: [String: VaultPlaceFace] = [:]
    let dark = scheme == .dark
    for place in model.places {
      let agent = place.agentId.flatMap { store.agent($0) }
      let color: Color
      switch place.kind {
      case .shared: color = Kit.icon
      case .me: color = GraphKind.groups.color(dark: dark)
      case .person: color = GraphKind.people.color(dark: dark)
      case .agent: color = Color(hex: (agent?.settings?.appearance ?? GhostLook.defaultAppearance(agent?.handle ?? "agent")).resolved.color).mix(with: Palette.text, by: 0.22)
      case .team, .group: color = GraphKind.teams.color(dark: dark)
      case .gone, .folder: color = GraphKind.other.color(dark: dark)
      }
      out[place.key] = VaultPlaceFace(color: color, agent: agent)
    }
    return out
  }

  private var places: [VaultPlace] {
    VaultMapLayout.places(paths: notes.map(\.path), agents: store.agents.map { ($0.id, $0.name) },
      people: Dictionary(store.members.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a }), me: store.me?.id, guest: guest)
  }

  /** changes only when what's drawn does */
  private var mapKey: Int {
    var h = Hasher()
    for n in notes { h.combine(n.path) }
    for n in browse.graph?.nodes ?? [] { h.combine(n.id); h.combine(n.linkCount) }
    h.combine(browse.graph?.edges.count ?? -1)
    for a in store.agents { h.combine(a.id); h.combine(a.name) }
    h.combine(store.members.count); h.combine(store.me?.id); h.combine(guest)
    return h.finalize()
  }

  private func layOut() async {
    guard let graph = browse.graph else { model = VaultMapModel(); return }
    let places = places, ids = Set(store.agents.map(\.id))
    let nodes = Dictionary(graph.nodes.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    // the graph leaves out what runs an agent: its SOUL.md belongs in the picture, skills don't
    let list: [VaultMapNote] = notes.compactMap { n in
      guard nodes[n.path] != nil || n.path.range(of: "^agents/[^/]+/SOUL\\.md$", options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
      return VaultMapNote(id: n.path, path: n.path, title: n.name, place: VaultMapLayout.place(of: n.path, agents: ids), links: nodes[n.path]?.linkCount ?? 0)
    }
    let before = Dictionary(model.dots.map { ($0.id, CGPoint(x: $0.x, y: $0.y)) }, uniquingKeysWith: { a, _ in a })
    let edges = graph.edges
    let built = await Task.detached(priority: .userInitiated) { VaultMapLayout.build(notes: list, edges: edges, places: places, aspect: 0.8, before: before) }.value
    guard !Task.isCancelled else { return }
    model = built
    version += 1
  }

  private func pick(_ key: String?) {
    picked = key
    query = ""; searching = false
    detent = key == nil ? .rest : .mid
  }

  // MARK: - loading

  private func load() async {
    do { try await store.refreshNotes(); action.error = nil } catch { if !(error is Store.Stale) { action.error = error.localizedDescription } }
    if let got = try? await store.vaultRules() { rules = got }
    await browse.reload(store, layout: false)
  }

  private func loadAgent() async {
    guard let agent = pickedAgent else { agentRules = nil; return }
    if agentRules?.id != agent.id { agentRules = nil }
    do {
      let got = try await store.vaultAgentRules(agent.id)
      if !Task.isCancelled { agentRules = (agent.id, got) }
    } catch { if !Task.isCancelled && !(error is Store.Stale) { action.error = error.localizedDescription } }
  }

  private func change(_ c: VaultNoteAccess.Change) {
    action.run {
      try await store.apply(c)
      await loadAgent()
      rules = try await store.vaultRules()
    }
  }

  private func mayManage(_ path: String) -> Bool {
    guard let me = store.me?.id else { return false }
    return VaultNoteAccess.canManage(me: me, role: store.role, rules: rules, path: path)
  }

  private var agentReads: VaultNoteAccess.Reads? {
    guard let agent = pickedAgent, let got = agentRules, got.id == agent.id else { return nil }
    return VaultNoteAccess.reads(agent: agent.id, rules: got.rules, paths: notes.map(\.path))
  }

  /** notes it can open already: adding one here never opens a note to an agent that couldn't read it */
  private var addable: [String] {
    guard viewAs == nil, let reads = agentReads else { return [] }
    return reads.later.filter(mayManage)
  }

  // MARK: - the sheet

  private var sheetHead: some View {
    Group {
      if let agent = pickedAgent {
        HStack(spacing: 12) {
          AgentFace(agent: agent, size: 36)
          Text(agent.name).font(.system(size: 18, weight: .semibold)).foregroundStyle(Palette.text).accessibilityAddTraits(.isHeader)
          Spacer(minLength: 0)
          CircleButton(symbol: "xmark", label: "Back to everyone", id: "vault-back") { pick(nil) }
        }
      } else {
        HStack(spacing: 8) {
          KitSearch(prompt: "Search every note", text: $query)
            .focused($searching)
            .tourTarget("memory-search")
            .accessibilityIdentifier("memory-search")
          if store.canManage && viewAs == nil { CircleButton(symbol: "plus", label: "New note", id: "new-note") { creating = true } }
          CircleButton(symbol: "ellipsis", label: "More", id: "memory-more") { searching = false; menu = true }
        }
      }
    }
    .padding(.horizontal, 16)
    .frame(minHeight: 44)
    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { headHeight = $0 }
  }

  private func sheetList(bottom: CGFloat) -> some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        InlineError(error: action.error).padding(.vertical, 4)
        if let agent = pickedAgent {
          VaultAgentList(agent: agent, reads: agentReads, canAdd: !addable.isEmpty && !action.busy, busy: action.busy,
            mayRemove: { viewAs == nil && mayManage($0) }, add: { adding = true },
            remove: { rule in
              guard let rules = agentRules?.rules else { return }
              change(VaultNoteAccess.stopStarting(agent: agent.id, rules: rules, rule: rule))
            },
            open: { route = .note($0, edit: false) })
        } else if !query.trimmed.isEmpty {
          VaultHits(hits: shownHits, query: query.trimmed, open: { route = .note($0, edit: false) })
        } else {
          agentsCard.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { cardHeight = $0 }
          VaultTree(notes: notes, places: places, faces: faces, viewAs: viewAs, expanded: $expanded, open: { route = .note($0, edit: false) })
        }
      }
      .padding(.horizontal, 16).padding(.top, 8)
    }
    .tourTarget("memory-page")
    .contentMargins(.bottom, max(0, bottom), for: .scrollContent)
    .scrollDisabled(detent != .full)
    .scrollDismissesKeyboard(.interactively)
    // pulled down past its top, the list gives way to the map
    .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top < -50 } action: { _, past in
      if past && scrollHeld { pulledDown = true }
    }
    .onScrollPhaseChange { _, new in
      scrollHeld = new == .interacting
      if new == .interacting { pulledDown = false }
      else if pulledDown {
        pulledDown = false
        searching = false
        detent = pickedAgent == nil ? .rest : .mid
      }
    }
  }

  private var shownHits: [MemoryNote] {
    guard let visible = browse.visible else { return hits }
    return hits.filter { visible.contains($0.path) }
  }

  @ViewBuilder private var agentsCard: some View {
    let note = notes.first { VaultNoteAccess.isAgentsNote($0.path) }
    let on = VaultNoteAccess.everyoneStarts(rules)
    if !(guest && note == nil) {
      let may = mayManage(VaultNoteAccess.agentsNote) && viewAs == nil
      let says = cardError ?? (on && note != nil ? "For every agent" : may ? (note != nil ? "Not on yet" : "Not written yet") : note != nil ? "An owner turns it on" : "Not written yet")
      HStack(spacing: 14) {
        Image(systemName: "scroll").font(.system(size: 17)).foregroundStyle(Palette.accent).frame(width: 20).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 1) {
          Text("AGENTS.md").font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text)
          Text(says).font(.system(size: 13.5)).foregroundStyle(cardError == nil ? Palette.muted : Palette.red)
        }
        .accessibilityElement(children: .combine)
        Spacer(minLength: 4)
        if guest || viewAs != nil {
          if let note { KitPill(title: "Open") { route = .note(note.path, edit: false) } }
        } else {
          KitPill(title: "Edit") { editAgents(note: note, on: on, may: may) }
            .disabled(action.busy)
            .accessibilityLabel("Edit AGENTS.md").accessibilityIdentifier("vault-agents-edit")
        }
      }
      .padding(.leading, 4).frame(minHeight: 56)
    }
  }

  /** makes AGENTS.md when it isn't there yet, and makes sure every agent really starts with it */
  private func editAgents(note: MemoryNote?, on: Bool, may: Bool) {
    cardError = nil
    action.run {
      do {
        if note == nil { try await store.saveNote(path: VaultNoteAccess.agentsNote, content: "# For every agent\n\n", message: "Create \(VaultNoteAccess.agentsNote)") }
        if !on && may {
          try await store.apply(VaultNoteAccess.startEveryone)
          rules = try await store.vaultRules()
        }
        route = .note(note?.path ?? VaultNoteAccess.agentsNote, edit: true)
      } catch { cardError = error.localizedDescription }
    }
  }

  // MARK: - menu and pages

  @ViewBuilder private var menuItems: some View {
    KitMenuRow("clock", "Recent changes") { go(.activity) }
    KitMenuRow("lock", "Who can see what") { go(.access) }
    KitMenuRow("point.3.connected.trianglepath.dotted", "Graph") { go(.graph) }
    KitMenuRow("link", "Most linked") { go(.linked) }
    KitMenuRow("arrow.up.left.and.arrow.down.right", "Show the whole map") { menu = false; pick(nil); fitAll += 1 }
    KitMenuLine()
    KitMenuRow("person", "About you") { go(.about) }
    if !guest { KitMenuRow("square.and.arrow.down", "Import memory") { go(.bring) } }
    if store.isOwner && !store.agents.isEmpty { KitMenuRow("eye", "View as…") { menu = false; picking = true } }
    KitMenuLine()
    KitMenuRow("arrow.triangle.2.circlepath", "Obsidian and storage") { go(.storage) }
    KitMenuRow("arrow.clockwise", "Refresh") {
      menu = false
      action.run { try await store.connection().post("/api/vault/sync", Empty()); await load() }
    }
  }

  private func go(_ to: VaultRoute) { menu = false; route = to }

  @ViewBuilder private func destination(_ route: VaultRoute) -> some View {
    switch route {
    case .graph: MemoryGraphScreen(browse: browse, initialKind: nil)
    case .activity: MemoryActivityView(visible: browse.visible)
    case .access: MemoryAccessRulesView()
    case .about: AboutYouView()
    case .storage: MemoryStorageView()
    case .bring: ImportMemoryView()
    case .linked: VaultMostLinked(graph: browse.graph ?? .empty)
    case .note(let path, let edit): NoteView(path: path, editFirst: edit)
    }
  }
}
