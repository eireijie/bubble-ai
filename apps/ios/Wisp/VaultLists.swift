import SwiftUI

/** One line in the sheet's list: an icon, a name in full, and what's at its end. */
struct VaultLine<Leading: View>: View {
  var title: String
  var sub: String? = nil
  var value: String = ""
  var bold = false
  var indent: CGFloat = 0
  @ViewBuilder var leading: Leading

  var body: some View {
    HStack(spacing: 14) {
      leading.frame(width: 24)
      VStack(alignment: .leading, spacing: 1) {
        Text(title).font(.system(size: 16, weight: bold ? .semibold : .regular)).foregroundStyle(Palette.text)
        if let sub, !sub.isEmpty { Text(sub).font(.system(size: 13.5)).foregroundStyle(Palette.faint).lineLimit(2) }
      }
      .multilineTextAlignment(.leading)
      Spacer(minLength: 4)
      if !value.isEmpty { Text(value).font(.system(size: 14)).foregroundStyle(Palette.faint) }
    }
    .padding(.leading, 4 + indent).padding(.trailing, 6).padding(.vertical, 6)
    .frame(minHeight: 48)
    .contentShape(Rectangle())
  }
}

/** A file's whole name, as it's written everywhere: "Hollis Mill.md". */
func vaultFileName(_ path: String) -> String { (path as NSString).lastPathComponent }

/** Whose notes there are, each opening to its folders and notes. */
struct VaultTree: View {
  var notes: [MemoryNote]
  var places: [VaultPlace]
  var faces: [String: VaultPlaceFace]
  var viewAs: String?
  @Binding var expanded: Set<String>
  var open: (String) -> Void

  struct Inside { var count = 0; var folders: [String] = []; var notes: [String] = [] }

  /** what each place holds: its notes, and the folders and notes right inside it */
  static func inside(_ paths: [String], places: [String]) -> [String: Inside] {
    var out: [String: Inside] = [:]
    var seen: Set<String> = []
    let keys = Set(places)
    for path in paths {
      var key = VaultMapLayout.placeKey(path)
      if key.hasPrefix("agents/") && !keys.contains(key) { key = VaultMapLayout.gone }
      let root = key == VaultMapLayout.gone ? "agents" : key
      let rest = root.isEmpty ? path : String(path.dropFirst(root.count + 1))
      out[key, default: Inside()].count += 1
      if let slash = rest.firstIndex(of: "/") {
        let folder = (root.isEmpty ? "" : root + "/") + rest[..<slash]
        if seen.insert(folder).inserted { out[key, default: Inside()].folders.append(folder) }
      } else if !VaultNoteAccess.isAgentsNote(path) {
        out[key, default: Inside()].notes.append(path)
      }
    }
    for key in out.keys {
      out[key]!.folders.sort { $0.localizedStandardCompare($1) == .orderedAscending }
      out[key]!.notes.sort { $0.localizedStandardCompare($1) == .orderedAscending }
    }
    return out
  }

  var body: some View {
    let inside = Self.inside(notes.map(\.path), places: places.map(\.key))
    ForEach(places) { place in
      let held = inside[place.key] ?? Inside()
      let isOpen = expanded.contains(place.key)
      Button { if isOpen { expanded.remove(place.key) } else { expanded.insert(place.key) } } label: {
        VaultLine(title: place.kind == .me ? "Only you" : place.name, value: String(held.count), bold: true) {
          if place.agentId != nil { AgentFace(agent: faces[place.key]?.agent, size: 24) }
          else { KitIcon(VaultFace.symbol(place.kind)) }
        }
      }
      .buttonStyle(.plain)
      .accessibilityValue(isOpen ? "Open" : "Closed")
      .accessibilityIdentifier("vault-group-\(place.key)")
      if isOpen {
        ForEach(held.folders, id: \.self) { folder in
          NavigationLink { MemoryFolderView(folder: folder, viewAs: viewAs) } label: {
            VaultLine(title: vaultFileName(folder), indent: 30) { KitIcon("folder") }
          }
          .buttonStyle(.plain).accessibilityIdentifier("memory-folder")
        }
        ForEach(held.notes, id: \.self) { path in
          Button { open(path) } label: { VaultLine(title: vaultFileName(path), indent: 30) { KitIcon("doc.text") } }
            .buttonStyle(.plain).accessibilityIdentifier("note-row")
        }
        if held.count == 0 { Text("No notes yet").font(.system(size: 14)).foregroundStyle(Palette.faint).padding(.leading, 48).frame(minHeight: 40) }
      }
    }
  }
}

/** What the search found. */
struct VaultHits: View {
  @Environment(Store.self) private var store
  var hits: [MemoryNote]
  var query: String
  var open: (String) -> Void

  static func plain(_ snippet: String) -> String {
    snippet.replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression).replacingOccurrences(of: "&amp;", with: "&")
      .replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">").replacingOccurrences(of: "**", with: "")
  }

  var body: some View {
    ForEach(hits) { note in
      Button { open(note.path) } label: {
        VaultLine(title: vaultFileName(note.path), sub: [store.placeName(note.path), note.snippet.map(Self.plain)].compactMap { $0 }.joined(separator: " · ")) { KitIcon("doc.text") }
      }
      .buttonStyle(.plain).accessibilityIdentifier("note-row")
    }
    if hits.isEmpty { Text("No notes match").font(.system(size: 15)).foregroundStyle(Palette.muted).padding(12) }
  }
}

/** One agent: what it starts every chat with, and what it can open when it needs to. */
struct VaultAgentList: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var reads: VaultNoteAccess.Reads?
  var canAdd: Bool
  var busy: Bool
  var mayRemove: (String) -> Bool
  var add: () -> Void
  var remove: (VaultRule) -> Void
  var open: (String) -> Void

  /** whose note it is, or why it's loaded */
  private func from(_ s: VaultNoteAccess.Start) -> String {
    switch s.why {
    case .everyone: return "Everyone"
    case .own: return "Its own"
    case .group(let name): return name.isEmpty ? "Its team" : name
    case .added: break
    }
    let parts = VaultMapLayout.placeKey(s.path).split(separator: "/").map(String.init)
    let top = parts.first ?? "", id = parts.count > 1 ? parts[1] : ""
    switch top {
    case "shared": return "Shared"
    case "agents": return id == agent.id ? "Its own" : store.agent(id)?.name ?? "Removed agent"
    case "people": return id == store.me?.id ? "Only you" : store.members.first { $0.id == id }?.name ?? "Someone"
    default: return id.isEmpty ? top : id
    }
  }

  var body: some View {
    HStack {
      Text("Starts every chat with").font(.system(size: 14)).foregroundStyle(Palette.muted).accessibilityAddTraits(.isHeader)
      Spacer()
      if canAdd {
        Button(action: add) { Text("Add").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text).padding(.horizontal, 16).frame(height: 44).contentShape(Rectangle()) }
          .buttonStyle(.plain).accessibilityLabel("Add a note \(agent.name) starts with").accessibilityIdentifier("vault-add")
      }
    }
    .frame(minHeight: 44)
    if let reads {
      VStack(spacing: 0) {
        ForEach(Array(reads.starts.enumerated()), id: \.element.id) { i, s in
          if i > 0 { Rectangle().fill(Kit.line).frame(height: 1).padding(.leading, 50) }
          row(s)
        }
        if reads.starts.isEmpty { Text("Nothing yet").font(.system(size: 15)).foregroundStyle(Palette.muted).frame(maxWidth: .infinity, alignment: .leading).padding(16) }
      }
      .background(Kit.field, in: RoundedRectangle(cornerRadius: Kit.radius, style: .continuous))
      HStack {
        Text("Opens when it needs to")
        Spacer()
        Text("\(reads.later.count) \(reads.later.count == 1 ? "note" : "notes")").foregroundStyle(Palette.muted)
      }
      .font(.system(size: 15)).foregroundStyle(Palette.text)
      .padding(.horizontal, 4).frame(minHeight: 48)
      .accessibilityElement(children: .combine)
      ForEach(reads.later, id: \.self) { path in
        Button { open(path) } label: { VaultLine(title: vaultFileName(path), value: store.placeName(path).components(separatedBy: " / ").last ?? "") { KitIcon("doc.text") } }
          .buttonStyle(.plain)
      }
    } else {
      ProgressView().frame(maxWidth: .infinity).padding(24)
    }
  }

  private func row(_ s: VaultNoteAccess.Start) -> some View {
    let name = VaultNoteAccess.isAgentsNote(s.path) ? "AGENTS.md" : vaultFileName(s.path)
    let symbol = VaultNoteAccess.isAgentsNote(s.path) ? "scroll" : s.why == .own ? "touchid" : "doc.text"
    let removable = s.rule != nil && mayRemove(s.path)
    return HStack(spacing: 0) {
      Button { open(s.path) } label: {
        HStack(spacing: 14) {
          KitIcon(symbol)
          Text(name).font(.system(size: 16)).foregroundStyle(Palette.text).multilineTextAlignment(.leading)
          Spacer(minLength: 4)
          if !removable { Text(from(s)).font(.system(size: 14)).foregroundStyle(Palette.faint) }
        }
        .padding(.leading, 16).padding(.trailing, removable ? 4 : 16).padding(.vertical, 8)
        .frame(minHeight: 50).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      if removable, let rule = s.rule {
        Button { remove(rule) } label: { Image(systemName: "xmark").font(.system(size: 14, weight: .medium)).foregroundStyle(Palette.muted).frame(width: 48, height: 50).contentShape(Rectangle()) }
          .buttonStyle(.plain).disabled(busy).accessibilityLabel("Stop starting with \(name)")
      }
    }
  }
}

/** Pick a note for an agent to start every chat with. */
struct VaultAddStartSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var name: String
  var paths: [String]
  var pick: (String) -> Void
  @State private var query = ""

  var body: some View {
    let found = query.trimmed.isEmpty ? paths : paths.filter { $0.localizedCaseInsensitiveContains(query.trimmed) }
    VStack(spacing: 0) {
      SheetHeader(title: "Add a note \(name) starts with") { dismiss() }
      KitSearch(prompt: "Find a note", text: $query).padding(.horizontal, 16).padding(.bottom, 6)
      ScrollView {
        LazyVStack(spacing: 0) {
          ForEach(found, id: \.self) { path in
            Button { pick(path); dismiss() } label: { VaultLine(title: vaultFileName(path), sub: store.placeName(path)) { KitIcon("doc.text") } }
              .buttonStyle(.plain)
          }
          if found.isEmpty { Text("No notes match").foregroundStyle(Palette.muted).padding(16) }
        }
        .padding(.horizontal, 16)
      }
    }
    .background(Palette.sheet.ignoresSafeArea()).presentationBackground(Palette.sheet).presentationCornerRadius(Corner.sheet)
  }
}

/** The notes others link to most. */
struct VaultMostLinked: View {
  @Environment(Store.self) private var store
  var graph: GraphData

  var body: some View {
    KitPage("Most linked") {
      let hubs = graph.mostLinked(20)
      if hubs.isEmpty { Text("Nothing is linked yet").font(.system(size: 15)).foregroundStyle(Palette.muted).padding(.horizontal, 16) }
      else {
        KitCard {
          ForEach(hubs) { node in
            NavigationLink { NoteView(path: node.path ?? "") } label: {
              KitRow("doc.text", vaultFileName(node.path ?? node.title), value: "\(node.inboundCount)", sub: store.placeName(node.path ?? ""))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(vaultFileName(node.path ?? node.title)), \(node.inboundCount) \(node.inboundCount == 1 ? "note links" : "notes link") here")
          }
        }
      }
    }
  }
}
