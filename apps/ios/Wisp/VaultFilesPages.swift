import SwiftUI
import QuickLook

/** The system's own viewer for pictures, text, PDFs, sound, video and office files. */
struct DriveQuickLook: UIViewControllerRepresentable {
  var url: URL
  final class Source: NSObject, QLPreviewControllerDataSource {
    var url: URL
    init(_ url: URL) { self.url = url }
    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
    func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
  }
  func makeCoordinator() -> Source { Source(url) }
  func makeUIViewController(context: Context) -> QLPreviewController {
    let c = QLPreviewController()
    c.dataSource = context.coordinator
    return c
  }
  func updateUIViewController(_ controller: QLPreviewController, context: Context) {
    if context.coordinator.url != url { context.coordinator.url = url; controller.reloadData() }
  }
}

/** One file, looked at. */
struct DriveFileView: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State var entry: DriveEntry
  @State private var url: URL?
  @State private var error: String?
  @State private var more = false
  @State private var ask: DriveAsk?
  @State private var editing = false
  @State private var versions = false

  var body: some View {
    VStack(spacing: 0) {
      TopBar(inset: 112) {
        CircleButton(symbol: "chevron.left", label: "Back", id: "page-back") { dismiss() }
      } center: {
        Text(entry.name).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(2).multilineTextAlignment(.center).accessibilityAddTraits(.isHeader)
      } trailing: {
        HStack(spacing: 8) {
          CircleButton(symbol: "square.and.arrow.up", label: "Share", id: "drive-share") { ask = .share(entry) }
          CircleButton(symbol: "ellipsis", label: "More", id: "drive-file-more") { more = true }
        }
      }
      Group {
        if let url { DriveQuickLook(url: url).ignoresSafeArea(edges: .bottom) }
        else if let error { VaultError(error) { Task { await load() } }.padding(.horizontal, 16) }
        else { VaultNote("Loading…").padding(.horizontal, 16) }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
    .background(Palette.ground.ignoresSafeArea())
    .toolbar(.hidden, for: .navigationBar)
    .toolbar(.hidden, for: .tabBar)
    .navigationBarBackButtonHidden(true)
    .kitDrop(isOpen: $more, width: 260, label: "More") {
      if entry.canEdit, DriveLogic.isText(entry.name) { KitMenuRow("square.and.pencil", "Edit") { more = false; editing = true } }
      if store.role != "guest" { KitMenuRow("paperplane", "Send to a chat") { more = false; ask = .send(entry) } }
      KitMenuRow("clock.arrow.circlepath", "Earlier versions") { more = false; versions = true }
      if entry.canEdit {
        KitMenuLine()
        KitMenuRow("pencil", "Rename") { more = false; ask = .rename(entry) }
        KitMenuRow("folder", "Move") { more = false; ask = .move(entry) }
        KitMenuRow("trash", "Delete", destructive: true) { more = false; ask = .trash(entry) }
      }
    }
    .driveAsks($ask) { _, new in
      if let new { entry = new; url = nil; Task { await load() } } else { dismiss() }
    }
    .sheet(isPresented: $editing, onDismiss: { Task { await reload() } }) { DriveDocSheet(entry: entry) }
    .sheet(isPresented: $versions, onDismiss: { Task { await reload() } }) { DriveVersionsSheet(entry: entry) }
    .task { await load() }
  }

  /** after a change made in a sheet: the newest version */
  private func reload() async {
    guard let now = try? await store.driveInfo(entry.ref), now.version != entry.version else { return }
    entry = now
    url = nil
    await load()
  }

  private func load() async {
    error = nil
    do { url = try await store.driveLocalFile(entry) } catch { self.error = DriveLogic.problem(error, "open") }
  }
}

/** A doc or other text file, changed as plain text. A save over someone else's change is refused. */
struct DriveDocSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var entry: DriveEntry
  @State private var text: String?
  @State private var saved = ""
  @State private var version = 0
  @State private var error: String?
  @State private var busy = false
  @State private var leaving = false

  var body: some View {
    VStack(spacing: 0) {
      TopBar(inset: 90) {
        CircleButton(symbol: "xmark", label: "Close", id: "page-back") { if let text, text != saved { leaving = true } else { dismiss() } }
      } center: {
        Text(entry.name).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1).accessibilityAddTraits(.isHeader)
      } trailing: {
        KitPill(title: busy ? "Saving…" : "Save", main: true) { save() }.disabled(busy || text == nil || text == saved).accessibilityIdentifier("drive-save")
      }
      if let error { VaultError(error).padding(.horizontal, 16) }
      if text != nil {
        TextEditor(text: Binding(get: { text ?? "" }, set: { text = $0 }))
          .font(.system(size: 16)).foregroundStyle(Palette.text).scrollContentBackground(.hidden).padding(.horizontal, 12)
          .accessibilityLabel(entry.name)
      } else {
        if error == nil { VaultNote("Loading…").padding(.horizontal, 16) }
        Spacer()
      }
    }
    .background(Palette.ground.ignoresSafeArea())
    .interactiveDismissDisabled(text != nil && text != saved)
    .alert("Leave without saving?", isPresented: $leaving) {
      Button("Keep editing", role: .cancel) {}
      Button("Leave", role: .destructive) { dismiss() }
    }
    .task {
      do {
        let doc = try await store.driveReadDoc(entry.ref)
        text = doc.text; saved = doc.text; version = doc.entry.version ?? 0
      } catch { self.error = DriveLogic.problem(error, "open") }
    }
  }

  private func save() {
    guard let text, !busy else { return }
    busy = true
    error = nil
    Task {
      do {
        _ = try await store.driveSaveDoc(entry.path, text: text, ifVersion: version)
        dismiss()
      } catch { self.error = DriveLogic.problem(error, "save") }
      busy = false
    }
  }
}

/** The last versions kept; one can come back as the newest. */
struct DriveVersionsSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var entry: DriveEntry
  @State private var versions: [DriveVersion]?
  @State private var error: String?
  @State private var opened: SharedFile?

  var body: some View {
    KitPage("Earlier versions", close: true) {
      if let error { VaultError(error) }
      if let versions {
        KitCard(inset: 16) {
          ForEach(versions) { v in
            HStack(spacing: 4) {
              Button { open(v) } label: {
                VStack(alignment: .leading, spacing: 1) {
                  Text(Wire.date(v.at).map { $0.formatted(date: .abbreviated, time: .shortened) } ?? "Version \(v.version)").font(.system(size: 16)).foregroundStyle(Palette.text)
                  Text("\(DriveLogic.changer(v.by, DriveWho(store))) · \(DriveLogic.size(v.size))").font(.system(size: 13.5)).foregroundStyle(Palette.faint)
                }
                .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading).contentShape(Rectangle())
              }
              .buttonStyle(.plain).accessibilityHint("Opens it")
              if v.version == entry.version { Text("Now").font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.trailing, 8) }
              else if entry.canEdit { KitPill(title: "Bring back") { restore(v) } }
            }
            .padding(.leading, 16).padding(.trailing, 8)
          }
        }
      } else if error == nil {
        VaultNote("Loading…")
      }
    }
    .quickLookPreview(Binding(get: { opened?.url }, set: { if $0 == nil { opened = nil } }))
    .task {
      do { versions = try await store.driveVersions(entry.ref) } catch { self.error = DriveLogic.problem(error, "load") }
    }
  }

  private func open(_ v: DriveVersion) {
    Task {
      do { opened = SharedFile(url: try await store.driveLocalFile(entry, version: v.version)) } catch { self.error = DriveLogic.problem(error, "open") }
    }
  }

  private func restore(_ v: DriveVersion) {
    Task {
      do {
        try await store.driveRestoreVersion(entry.ref, version: v.version)
        dismiss()
      } catch { self.error = DriveLogic.problem(error, "restore") }
    }
  }
}

/** Pick a folder to move into: the top folders you can change, then down. */
struct DriveMoveSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var entry: DriveEntry
  var moved: (DriveEntry) -> Void
  /** where we are: empty for the top folders */
  @State private var trail: [DriveEntry] = []
  @State private var folders: [DriveEntry]?
  @State private var error: String?
  @State private var busy = false

  private var here: DriveEntry? { trail.last }
  private var who: DriveWho { DriveWho(store) }
  private func name(_ e: DriveEntry) -> String { DriveLogic.isRoot(e.path) ? DriveLogic.rootName(e.path, who) : e.name }

  var body: some View {
    KitPage(here.map(name) ?? "Move to", close: true, spacing: 14) {
      if let error { VaultError(error) }
      if let here {
        HStack(spacing: 8) {
          KitPill(title: "Up", symbol: "chevron.left") { trail.removeLast() }
          KitPill(title: "Move here", main: true, grow: true) { move(into: here) }
            .disabled(busy || !here.canEdit || here.path == DriveLogic.parent(of: entry.path))
        }
        if here.path == DriveLogic.parent(of: entry.path) { VaultNote("It's already here") }
      }
      if let folders {
        if folders.isEmpty {
          VaultNote("No folders inside")
        } else {
          KitCard {
            ForEach(folders) { f in
              Button { trail.append(f) } label: { KitRow("folder", name(f)) { KitValue() } }.buttonStyle(.plain)
            }
          }
        }
      } else if error == nil {
        VaultNote("Loading…")
      }
    }
    .task(id: here?.path ?? "") {
      folders = nil
      do {
        let list = try await store.driveList(here?.ref ?? "")
        // never into itself
        let inside = list.filter { $0.isFolder && $0.id != entry.id && $0.canEdit }
        folders = here == nil ? DriveLogic.shownRoots(inside, who, at: "") : inside
        error = nil
      } catch { self.error = DriveLogic.problem(error, "load") }
    }
  }

  private func move(into folder: DriveEntry) {
    busy = true
    Task {
      do {
        moved(try await store.driveMove(entry.ref, to: "\(folder.path)/\(entry.name)"))
        dismiss()
      } catch { self.error = DriveLogic.problem(error, "move") }
      busy = false
    }
  }
}

/** Send a file to an agent or a team, as a message of yours. */
struct DriveSendSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var entry: DriveEntry
  @State private var error: String?
  @State private var busy = false

  var body: some View {
    KitPage("Send to", close: true) {
      if let error { VaultError(error) }
      let teams = store.channels.filter { !$0.isDM && $0.joined != false }
      if store.agents.isEmpty && teams.isEmpty { VaultNote("No chats yet") }
      KitCard(inset: 58) {
        ForEach(store.agents) { agent in
          Button { send { try await store.dm(with: agent).id } } label: {
            KitRow(agent.name, leading: { AgentFace(agent: agent, size: 28).accessibilityHidden(true) }, trailing: { EmptyView() })
          }
          .buttonStyle(.plain)
        }
        ForEach(teams) { team in
          Button { send { team.id } } label: { KitRow(team.name, leading: { KitIcon("person.2").frame(width: 28) }, trailing: { EmptyView() }) }
            .buttonStyle(.plain)
        }
      }
      .disabled(busy)
      if busy { VaultNote("Sending…") }
    }
  }

  private func send(_ channel: @escaping () async throws -> String) {
    busy = true
    error = nil
    Task {
      do {
        try await store.driveSend(entry.ref, to: try await channel())
        dismiss()
      } catch { self.error = DriveLogic.problem(error, "send") }
      busy = false
    }
  }
}

/** Who can open the top folder this is in, as the hub says. */
struct DriveAccessSheet: View {
  @Environment(Store.self) private var store
  var ref: String
  @State private var list: DriveAccessList?
  @State private var error: String?

  var body: some View {
    KitPage("Who can open", close: true) {
      if let error { VaultError(error) }
      if let list {
        KitCard(inset: 58) {
          ForEach(list.people) { p in
            let member = store.members.first { $0.id == p.id }
            KitRow(p.id == store.me?.id ? "You" : (member?.name ?? "Someone"), leading: { KitIcon("person").frame(width: 28) }, trailing: { says(p.level) })
              .accessibilityElement(children: .combine)
          }
          ForEach(list.agents) { a in
            let agent = store.agent(a.id)
            KitRow(agent?.name ?? "Agent", leading: {
              if let agent { AgentFace(agent: agent, size: 28).accessibilityHidden(true) } else { KitIcon("circle").frame(width: 28) }
            }, trailing: { says(a.level) })
            .accessibilityElement(children: .combine)
          }
        }
        if list.root.hasPrefix("people/") {
          VaultNote(list.root == "people/\(store.me?.id ?? "")" ? "Agents can open it while they work for you" : "Agents can open it while they work for them")
        }
      } else if error == nil {
        VaultNote("Loading…")
      }
    }
    .task {
      do { list = try await store.driveAccess(ref) } catch { self.error = DriveLogic.problem(error, "load") }
    }
  }

  private func says(_ level: String) -> some View {
    Text(level == "edit" ? "Can change" : "Read only").font(.system(size: 15)).foregroundStyle(Palette.muted)
  }
}

/** The files changed last, wherever they are. */
struct DriveRecentView: View {
  @Environment(Store.self) private var store
  @State private var entries: [DriveEntry]?
  @State private var error: String?
  @State private var ask: DriveAsk?

  var body: some View {
    KitPage("Recent") {
      if let error { VaultError(error) { Task { await load() } } }
      if let entries {
        if entries.isEmpty { VaultNote("Nothing here yet") }
        else {
          let who = DriveWho(store)
          DriveRows(entries: entries, ask: $ask) { [DriveLogic.place(DriveLogic.parent(of: $0.path), who), who.changed($0)].joined(separator: " · ") }
        }
      } else if error == nil {
        VaultNote("Loading…")
      }
    }
    .driveAsks($ask) { _, _ in Task { await load() } }
    .task { await load() }
  }

  private func load() async {
    do {
      // the search takes a name: every file with an ending has a dot in it
      entries = try await store.driveSearch(".").filter { !$0.isFolder }
      error = nil
    } catch { self.error = DriveLogic.problem(error, "load") }
  }
}

/** What was thrown away: put it back, or (an owner) delete it for good. */
struct DriveTrashView: View {
  @Environment(Store.self) private var store
  @State private var entries: [DriveTrashEntry]?
  @State private var error: String?
  @State private var emptying = false
  @State private var taken: DriveTrashEntry?
  @State private var name = ""
  @State private var busy = false

  var body: some View {
    KitPage("Trash") {
      if store.isOwner, entries?.isEmpty == false { KitPill(title: "Empty") { emptying = true }.disabled(busy) }
    } content: {
      if let error { VaultError(error) { Task { await load() } } }
      if let entries {
        if entries.isEmpty { VaultNote("Trash is empty") }
        else {
          let who = DriveWho(store)
          KitCard(inset: 16) {
            ForEach(entries) { e in
              HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 1) {
                  Text(e.name).font(.system(size: 16)).foregroundStyle(Palette.text)
                  Text("\(DriveLogic.place(DriveLogic.parent(of: e.path), who)) · \(DriveLogic.changer(e.trashedBy, who)), \(DriveLogic.when(Wire.date(e.trashedAt)))").font(.system(size: 13.5)).foregroundStyle(Palette.faint)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                KitPill(title: "Put back") { restore(e) }.disabled(busy).accessibilityLabel("Put back \(e.name)")
              }
              .padding(.leading, 16).padding(.trailing, 8).padding(.vertical, 7).frame(minHeight: 58)
            }
          }
        }
      } else if error == nil {
        VaultNote("Loading…")
      }
    }
    .alert("Empty Trash?", isPresented: $emptying) {
      Button("Cancel", role: .cancel) {}
      Button("Delete for good", role: .destructive) { empty() }
    } message: {
      Text("\(VaultLogic.names((entries ?? []).map(\.name))) will be deleted for good. This can't be undone.")
    }
    .alert("That name is taken", isPresented: Binding(get: { taken != nil }, set: { if !$0 { taken = nil } })) {
      TextField("Name", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Put back") { [taken] in
        guard let taken, !DriveLogic.cleanName(name).isEmpty else { return }
        run("restore") { try await store.driveRestore(taken.id, to: "\(DriveLogic.parent(of: taken.path))/\(DriveLogic.cleanName(name))") }
      }
    }
    .task { await load() }
  }

  private func load() async {
    do { entries = try await store.driveTrashList(); error = nil }
    catch { self.error = DriveLogic.problem(error, "load") }
  }

  private func restore(_ e: DriveTrashEntry) {
    busy = true
    Task {
      do {
        try await store.driveRestore(e.id)
        await load()
      } catch let failure as API.Failure where failure.status == 409 {
        // something else has its name now: ask for another
        let there = (try? await store.driveList(DriveLogic.parent(of: e.path)).map(\.name)) ?? [e.name]
        name = DriveLogic.freeName(e.name, there)
        taken = e
      } catch { self.error = DriveLogic.problem(error, "restore") }
      busy = false
    }
  }

  private func empty() { run("delete") { try await store.driveEmptyTrash() } }

  private func run(_ verb: String, _ work: @escaping () async throws -> Void) {
    busy = true
    Task {
      do {
        try await work()
        await load()
      } catch { self.error = DriveLogic.problem(error, verb) }
      busy = false
    }
  }
}

/** Connected storage (the owner's), to look through. */
struct DriveStorageView: View {
  @Environment(Store.self) private var store
  var id: String
  var name: String
  var path: String
  @State private var entries: [StorageEntry]?
  @State private var error: String?

  var body: some View {
    KitPage(path == "/" ? name : (path as NSString).lastPathComponent) {
      if let error { VaultError(error) { Task { await load() } } }
      if let entries {
        if entries.isEmpty { VaultNote("This folder is empty") }
        else {
          KitCard {
            ForEach(entries) { e in
              if e.type == "folder" {
                NavigationLink { DriveStorageView(id: id, name: name, path: e.path) } label: { KitRow("folder", e.name) { KitValue() } }.buttonStyle(.plain)
              } else {
                KitRow(DriveThumb.symbol(e.name), e.name) { EmptyView() }
              }
            }
          }
        }
      } else if error == nil {
        VaultNote("Loading…")
      }
    }
    .task { await load() }
  }

  private func load() async {
    do {
      entries = try await store.driveStorage(id, path: path).sorted {
        ($0.type == "folder" ? 0 : 1, $0.name.lowercased()) < ($1.type == "folder" ? 0 : 1, $1.name.lowercased())
      }
      error = nil
    } catch { self.error = DriveLogic.problem(error, "load") }
  }
}
