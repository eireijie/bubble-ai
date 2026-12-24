import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

/** The Files part of the Vault tab: it opens on Shared. */
struct VaultFilesPane: View {
  var body: some View { DriveFolderView() }
}

/** Places only the title's menu at the top can open. */
enum DrivePush: Hashable {
  case recent, trash
  case storage(id: String, name: String)
}

/**
 * One folder, as pictures or as a list. The first one sits under the Vault's bar and its title picks
 * whose files these are; folders inside it are pushed pages with a Back button.
 */
struct DriveFolderView: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.dynamicTypeSize) private var typeSize
  /** nil for the first page */
  var folder: DriveEntry?

  @AppStorage("wisp.vault.files.list") private var asList = false
  @AppStorage("wisp.vault.files.sort") private var sort = DriveSort.changed
  @State private var root = "shared"
  @State private var current: DriveEntry?
  @State private var entries: [DriveEntry]?
  @State private var roots: [DriveEntry] = []
  @State private var places: [DrivePlace] = []
  @State private var error: String?
  @State private var searching = false
  @State private var words = ""
  @State private var found: [DriveEntry]?
  @State private var picking = false
  @State private var adding = false
  @State private var more = false
  @State private var push: DrivePush?
  @State private var ask: DriveAsk?
  @State private var showingAccess = false
  @State private var computer: String?
  @State private var naming: NewThing?
  @State private var newName = ""
  @State private var writing: DriveEntry?
  @State private var pickingFiles = false
  @State private var pickingPhotos = false
  @State private var photos: [PhotosPickerItem] = []
  @State private var uploads = DriveUploads()

  enum NewThing { case folder, doc }

  private var pushed: Bool { folder != nil }
  private var guest: Bool { store.role == "guest" }
  private var who: DriveWho { DriveWho(store) }
  /** the folder's path: what new things go under */
  private var path: String { current?.path ?? folder?.path ?? root }
  /** what to list by: an inner folder's id survives a rename */
  private var ref: String { folder.map(\.ref) ?? root }
  private var shownFolder: DriveEntry? { pushed ? (current ?? folder) : roots.first { $0.path == root } }
  private var canEdit: Bool { shownFolder?.canEdit ?? false }
  private var title: String { pushed ? (shownFolder?.name ?? "") : DriveLogic.rootName(root, who) }
  private var columns: [GridItem] { Array(repeating: GridItem(.flexible(), spacing: 10, alignment: .top), count: typeSize.isAccessibilitySize ? 1 : 2) }

  var body: some View {
    VStack(spacing: 0) {
      if pushed {
        TopBar {
          CircleButton(symbol: "chevron.left", label: "Back", id: "page-back") { dismiss() }
        } center: { EmptyView() } trailing: { EmptyView() }
      }
      if searching { searchBar } else { header }
      ScrollView {
        VStack(alignment: .leading, spacing: 16) { content }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16).padding(.bottom, 24)
      }
      .scrollDismissesKeyboard(.interactively)
      .bubbleRefresh { await load() }
    }
    .background(Palette.ground.ignoresSafeArea())
    .toolbar(.hidden, for: .navigationBar)
    .toolbar(pushed ? .hidden : .automatic, for: .tabBar)
    .navigationBarBackButtonHidden(true)
    .kitDrop(isOpen: $picking, alignment: .topLeading, insets: EdgeInsets(top: 52, leading: 16, bottom: 16, trailing: 16), width: 280, label: "Whose files") { placesMenu }
    .kitDrop(isOpen: $adding, insets: menuInsets, width: 250, label: "New") {
      KitMenuRow("photo", "Add photos") { adding = false; pickingPhotos = true }
      KitMenuRow("arrow.up.doc", "Add files") { adding = false; pickingFiles = true }
      KitMenuLine()
      KitMenuRow("folder.badge.plus", "New folder") { adding = false; newName = ""; naming = .folder }
      KitMenuRow("square.and.pencil", "New doc") { adding = false; newName = ""; naming = .doc }
    }
    .kitDrop(isOpen: $more, insets: menuInsets, width: 270, label: "More") { moreMenu }
    .navigationDestination(item: rootPush) { place in
      switch place {
      case .recent: DriveRecentView()
      case .trash: DriveTrashView()
      case .storage(let id, let name): DriveStorageView(id: id, name: name, path: "/")
      }
    }
    .driveAsks($ask) { old, new in
      // this folder itself was renamed, moved or thrown away
      if old.id == shownFolder?.id { if let new { current = new } else { dismiss() } }
      Task { await load() }
    }
    .sheet(isPresented: $showingAccess) { DriveAccessSheet(ref: path) }
    .sheet(item: Binding(get: { computer.map(DriveID.init) }, set: { computer = $0?.id })) { ComputerFilesView(computerId: $0.id) }
    .sheet(item: $writing, onDismiss: { Task { await load() } }) { DriveDocSheet(entry: $0) }
    .alert(naming == .folder ? "New folder" : "New doc", isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } })) {
      TextField("Name", text: $newName)
      Button("Cancel", role: .cancel) {}
      Button("Create") { [naming] in create(naming) }
    }
    .fileImporter(isPresented: $pickingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
      switch result {
      case .success(let urls): add(urls.map { url in DriveUploads.Item(name: url.lastPathComponent) { try DriveUploads.read(url) } })
      case .failure(let e): error = DriveLogic.problem(e, "add")
      }
    }
    .photosPicker(isPresented: $pickingPhotos, selection: $photos, maxSelectionCount: 20, matching: .any(of: [.images, .videos]))
    .onChange(of: photos) { _, items in
      guard !items.isEmpty else { return }
      photos = []
      add(items.map { item in DriveUploads.Item(name: nil) { try await ComputerFilesView.photo(item).1 } named: { try await ComputerFilesView.photo(item).0 } })
    }
    .alert("\(uploads.clash ?? "It") is already there", isPresented: Binding(get: { uploads.clash != nil }, set: { _ in })) {
      Button("Keep both") { uploads.answer(.both) }
      Button("Replace") { uploads.answer(.replace) }
      Button("Skip", role: .cancel) { uploads.answer(.skip) }
    }
    .task(id: root) { await load() }
    .task(id: words) { await search() }
    .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await load() } } }
    // changed by an agent, or on another screen
    .task(id: store.driveVersion) {
      guard store.driveVersion > 0 else { return }
      // several at once (a folder full of uploads) is one look
      try? await Task.sleep(for: .milliseconds(400))
      if !Task.isCancelled { await load() }
    }
  }

  private var menuInsets: EdgeInsets { EdgeInsets(top: pushed ? 112 : 52, leading: 16, bottom: 16, trailing: 16) }
  /** only the first page is allowed to push these, so inner folders don't declare them twice */
  private var rootPush: Binding<DrivePush?> { pushed ? .constant(nil) : $push }

  // MARK: the top

  private var header: some View {
    HStack(spacing: 8) {
      if pushed {
        titleWords
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .accessibilityAddTraits(.isHeader)
      } else {
        Button { picking = true } label: {
          HStack(spacing: 6) {
            titleWords
            Image(systemName: "chevron.down").font(.system(size: 14, weight: .semibold)).foregroundStyle(Palette.muted)
          }
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title), whose files").accessibilityIdentifier("drive-places")
      }
      CircleButton(symbol: "magnifyingglass", label: "Search files", id: "drive-search") { searching = true }
      CircleButton(symbol: asList ? "square.grid.2x2" : "list.bullet", label: asList ? "Show as pictures" : "Show as a list", id: "drive-view") { asList.toggle() }
      if canEdit { CircleButton(symbol: "plus", label: "New", id: "drive-new") { adding = true } }
      CircleButton(symbol: "ellipsis", label: "More", id: "drive-more") { more = true }
    }
    .padding(.horizontal, 16).padding(.top, 2).padding(.bottom, 12)
  }

  private var titleWords: some View {
    Text(title).font(.system(size: 20, weight: .bold)).foregroundStyle(Palette.text)
      .lineLimit(2).minimumScaleFactor(0.7).multilineTextAlignment(.leading)
  }

  private var searchBar: some View {
    HStack(spacing: 8) {
      KitSearch(prompt: "Search files", text: $words)
      KitPill(title: "Cancel") { searching = false; words = ""; found = nil }
    }
    .padding(.horizontal, 16).padding(.top, 2).padding(.bottom, 12)
  }

  @ViewBuilder private var placesMenu: some View {
    DrivePlaceRow(title: "Recent", symbol: "clock") { picking = false; push = .recent }
    ForEach(DriveLogic.shownRoots(roots, who, at: root)) { r in
      let parts = r.path.split(separator: "/").map(String.init)
      DrivePlaceRow(title: DriveLogic.rootName(r.path, who),
                    symbol: parts[0] == "shared" ? "folder" : parts[0] == "teams" ? "person.2" : parts.last == store.me?.id ? "lock" : "person",
                    agent: parts[0] == "agents" ? store.agent(parts[1]) : nil, picked: r.path == root) {
        picking = false
        if r.path != root { entries = nil; error = nil; root = r.path }
      }
    }
    let storage = places.filter { $0.kind == "storage" }
    // only a computer that's on can show its files
    let computers = places.filter { $0.kind == "computer" && $0.online != false }
    if !storage.isEmpty || !computers.isEmpty { KitMenuLine() }
    ForEach(storage) { p in DrivePlaceRow(title: p.name, symbol: "externaldrive") { picking = false; push = .storage(id: p.id, name: p.name) } }
    ForEach(computers) { p in
      DrivePlaceRow(title: p.name, symbol: store.computers.first { $0.id == p.id }?.kind == "device" ? "laptopcomputer" : "desktopcomputer") { picking = false; computer = p.id }
    }
    if !guest {
      KitMenuLine()
      DrivePlaceRow(title: "Trash", symbol: "trash") { picking = false; push = .trash }
    }
  }

  @ViewBuilder private var moreMenu: some View {
    ForEach(DriveSort.allCases, id: \.self) { s in
      Button { sort = s; more = false } label: {
        KitRow(s == .changed ? "clock" : s == .name ? "textformat" : "arrow.up.arrow.down", "By \(s.title.lowercased())", minHeight: 44) {
          if sort == s { Image(systemName: "checkmark").foregroundStyle(Palette.text) }
        }
      }
      .buttonStyle(.plain).accessibilityAddTraits(sort == s ? [.isButton, .isSelected] : .isButton)
    }
    if !guest {
      KitMenuLine()
      KitMenuRow("person.2", "Who can open this") { more = false; showingAccess = true }
    }
    if pushed, let f = shownFolder, f.canEdit {
      KitMenuLine()
      KitMenuRow("pencil", "Rename") { more = false; ask = .rename(f) }
      KitMenuRow("folder", "Move") { more = false; ask = .move(f) }
      KitMenuRow("trash", "Delete", destructive: true) { more = false; ask = .trash(f) }
    }
  }

  // MARK: what's inside

  @ViewBuilder private var content: some View {
    if let said = uploads.doing {
      HStack(spacing: 8) { ProgressView(); VaultNote(said) }
    }
    if let failed = uploads.error { VaultError(failed) }
    if searching, !words.trimmed.isEmpty {
      if let found {
        if found.isEmpty { VaultNote("No file called “\(words.trimmed)”") }
        else { DriveRows(entries: found, ask: $ask) { DriveLogic.place(DriveLogic.parent(of: $0.path), who) } }
      } else if error == nil {
        VaultNote("Looking…")
      }
      if let error { VaultError(error) }
    } else {
      if let error { VaultError(error) { Task { await load() } } }
      if !pushed, shownFolder != nil, !canEdit { VaultNote("You can only read this") }
      if let entries {
        let sorted = DriveLogic.sorted(entries, by: sort)
        if sorted.isEmpty {
          VaultNote(canEdit ? "This folder is empty" : "This folder is empty. You can only read it")
        } else if asList {
          DriveRows(entries: sorted, ask: $ask) { $0.isFolder ? DriveLogic.folderSize($0) : who.changed($0) }
        } else {
          grid(sorted)
        }
      } else if error == nil {
        VaultNote("Loading…")
      }
    }
  }

  private func grid(_ sorted: [DriveEntry]) -> some View {
    VStack(spacing: 16) {
      let folders = sorted.filter(\.isFolder), files = sorted.filter { !$0.isFolder }
      if !folders.isEmpty {
        LazyVGrid(columns: columns, spacing: 10) {
          ForEach(folders) { e in DriveLink(entry: e, ask: $ask) { DriveFolderTile(entry: e) } }
        }
      }
      if !files.isEmpty {
        LazyVGrid(columns: columns, spacing: 18) {
          ForEach(files) { e in DriveLink(entry: e, ask: $ask) { DriveFileCard(entry: e, sub: who.changed(e)) } }
        }
      }
    }
  }

  // MARK: loading and changing

  private func load() async {
    do {
      if !pushed {
        roots = try await store.driveList("")
        // where else to look; a failure only leaves those out of the menu
        places = (try? await store.drivePlaces()) ?? places
      }
      let list = try await store.driveList(ref)
      entries = list
      error = nil
    } catch {
      if let said = DriveLogic.problem(error, "load") { self.error = said }
    }
  }

  private func search() async {
    let q = words.trimmed
    found = nil
    guard !q.isEmpty else { return }
    try? await Task.sleep(for: .milliseconds(250))
    guard !Task.isCancelled else { return }
    do {
      let list = try await store.driveSearch(q)
      if !Task.isCancelled { found = list; error = nil }
    } catch {
      if let said = DriveLogic.problem(error, "search") { self.error = said }
    }
  }

  private func create(_ thing: NewThing?) {
    let name = DriveLogic.cleanName(newName)
    guard let thing, !name.isEmpty else { return }
    Task {
      do {
        if thing == .folder {
          try await store.driveMakeFolder("\(path)/\(name)")
        } else {
          let stem = ["md", "markdown"].contains((name as NSString).pathExtension.lowercased()) ? (name as NSString).deletingPathExtension : name
          writing = try await store.driveSaveDoc("\(path)/\(stem).md", text: "# \(stem)\n\n", ifVersion: 0)
        }
        await load()
      } catch {
        self.error = DriveLogic.problem(error, "make")
      }
    }
  }

  private func add(_ items: [DriveUploads.Item]) {
    let folder = path
    Task {
      await uploads.run(items, into: folder, store: store)
      await load()
    }
  }
}

struct DriveID: Identifiable { var id: String }

/** Things on their way in, one at a time; a name that's taken is asked about. */
@MainActor @Observable
final class DriveUploads {
  struct Item {
    var name: String?
    var data: () async throws -> Data
    var named: (() async throws -> String)?
    init(name: String?, data: @escaping () async throws -> Data, named: (() async throws -> String)? = nil) {
      self.name = name; self.data = data; self.named = named
    }
  }
  enum Answer { case both, replace, skip }

  var doing: String?
  var error: String?
  var clash: String?
  private var waiting: CheckedContinuation<Answer, Never>?

  func answer(_ a: Answer) {
    clash = nil
    waiting?.resume(returning: a)
    waiting = nil
  }

  static func read(_ url: URL) throws -> Data {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    if let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > DriveLogic.maxBytes { throw API.Failure(status: 413, message: "\(url.lastPathComponent) is over 100 MB") }
    return try Data(contentsOf: url)
  }

  func run(_ items: [Item], into folder: String, store: Store) async {
    guard doing == nil else { error = "Wait for the last ones to finish."; return }
    error = nil
    defer { doing = nil }
    for (i, item) in items.enumerated() {
      doing = items.count == 1 ? "Adding…" : "Adding \(i + 1) of \(items.count)…"
      do {
        var name: String
        if let given = item.name { name = given } else { name = try await item.named?() ?? "File" }
        var replace = false
        let taken = try await store.driveList(folder).map(\.name)
        if taken.contains(where: { $0.lowercased() == name.lowercased() }) {
          switch await withCheckedContinuation({ waiting = $0; clash = name }) {
          case .skip: continue
          case .replace: replace = true
          case .both: name = DriveLogic.freeName(name, taken)
          }
        }
        let data = try await item.data()
        guard data.count <= DriveLogic.maxBytes else { throw API.Failure(status: 413, message: "\(name) is over 100 MB") }
        try await store.driveUpload(data, name: name, folder: folder, replace: replace)
      } catch {
        self.error = DriveLogic.problem(error, "add")
      }
    }
  }
}

extension DriveWho {
  @MainActor init(_ store: Store) {
    meId = store.me?.id
    members = Dictionary(store.members.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
    agents = Dictionary(store.agents.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
    teams = Dictionary(store.teams.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
  }

  /** "Atlas, 12:48 AM" */
  func changed(_ e: DriveEntry) -> String {
    [DriveLogic.changer(e.updatedBy, self), DriveLogic.when(e.updatedAt.flatMap(Wire.date))].filter { !$0.isEmpty }.joined(separator: ", ")
  }
}
