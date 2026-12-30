import SwiftUI
import ImageIO
import QuickLookThumbnailing

/** What can be asked about a file or folder, from a long press or a "…". */
enum DriveAsk: Identifiable {
  case rename(DriveEntry), move(DriveEntry), trash(DriveEntry), share(DriveEntry), send(DriveEntry)
  var id: String {
    switch self {
    case .rename(let e): "rename:\(e.id)"
    case .move(let e): "move:\(e.id)"
    case .trash(let e): "trash:\(e.id)"
    case .share(let e): "share:\(e.id)"
    case .send(let e): "send:\(e.id)"
    }
  }
}

/** Opens a folder or a file; holding it shows what else can be done. */
struct DriveLink<Label: View>: View {
  @Environment(Store.self) private var store
  var entry: DriveEntry
  @Binding var ask: DriveAsk?
  @ViewBuilder var label: Label

  var body: some View {
    NavigationLink {
      if entry.isFolder { DriveFolderView(folder: entry) } else { DriveFileView(entry: entry) }
    } label: { label }
    .buttonStyle(.plain)
    .contextMenu {
      // a top folder can't be renamed or thrown away
      if entry.itemId != nil, entry.canEdit {
        Button("Rename", systemImage: "pencil") { ask = .rename(entry) }
        Button("Move", systemImage: "folder") { ask = .move(entry) }
      }
      if !entry.isFolder {
        Button("Share", systemImage: "square.and.arrow.up") { ask = .share(entry) }
        if store.role != "guest" { Button("Send to a chat", systemImage: "paperplane") { ask = .send(entry) } }
      }
      if entry.itemId != nil, entry.canEdit { Button("Delete", systemImage: "trash", role: .destructive) { ask = .trash(entry) } }
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("drive-\(entry.name)")
  }
}

/** The list view: folders and files in one card. */
struct DriveRows: View {
  var entries: [DriveEntry]
  @Binding var ask: DriveAsk?
  var sub: (DriveEntry) -> String

  var body: some View {
    KitCard(inset: 58) {
      ForEach(entries) { e in
        DriveLink(entry: e, ask: $ask) {
          KitRow(e.name, sub: sub(e), minHeight: 58) {
            Image(systemName: e.isFolder ? "folder.fill" : DriveThumb.symbol(e.name))
              .font(.system(size: 20)).foregroundStyle(e.isFolder ? Palette.muted : Kit.icon).frame(width: 28).accessibilityHidden(true)
          } trailing: { KitValue() }
        }
      }
    }
  }
}

struct DriveFolderTile: View {
  var entry: DriveEntry
  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: "folder.fill").font(.system(size: 24)).foregroundStyle(Palette.muted).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 0) {
        Text(entry.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(2)
        Text(DriveLogic.folderSize(entry)).font(.system(size: 13)).foregroundStyle(Palette.faint)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 14).padding(.vertical, 8)
    .frame(maxWidth: .infinity, minHeight: 60)
    .background(RoundedRectangle(cornerRadius: Kit.radius, style: .continuous).fill(Kit.card))
    .contentShape(Rectangle())
  }
}

struct DriveFileCard: View {
  var entry: DriveEntry
  var sub: String
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      DriveThumb(entry: entry)
      Text(entry.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text).multilineTextAlignment(.leading).lineLimit(3).padding(.top, 8)
      Text(sub).font(.system(size: 13.5)).foregroundStyle(Palette.faint).multilineTextAlignment(.leading)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .contentShape(Rectangle())
  }
}

/** A file's picture on its card: the photo, or its page, and a plain icon until then (or if there isn't one). */
struct DriveThumb: View {
  @Environment(Store.self) private var store
  var entry: DriveEntry
  @State private var made: Made?

  enum Made {
    case photo(UIImage), page(UIImage), words([String]), table([[String]])
  }

  private final class Box { let made: Made; init(_ made: Made) { self.made = made } }
  @MainActor private static let cache: NSCache<NSString, Box> = {
    let c = NSCache<NSString, Box>()
    c.countLimit = 80
    return c
  }()

  static func symbol(_ name: String) -> String {
    switch (name as NSString).pathExtension.lowercased() {
    case "png", "jpg", "jpeg", "gif", "webp", "heic", "svg": "photo"
    case "pdf": "doc.richtext"
    case "csv", "tsv", "xlsx", "xls": "tablecells"
    case "mp4", "mov", "webm": "film"
    case "mp3", "m4a", "wav": "waveform"
    case "zip": "doc.zipper"
    default: "doc.text"
    }
  }

  var body: some View {
    Kit.card
      .frame(height: 132)
      .overlay(alignment: .bottom) { picture }
      .clipShape(RoundedRectangle(cornerRadius: Kit.radius, style: .continuous))
      .accessibilityHidden(true)
      .task(id: "\(entry.id):\(entry.version ?? 0)") { await make() }
  }

  @ViewBuilder private var picture: some View {
    switch made {
    case .photo(let image): Color.clear.overlay(Image(uiImage: image).resizable().scaledToFill()).clipped()
    case .page(let image): Image(uiImage: image).resizable().scaledToFill().frame(width: 104, height: 122, alignment: .top).clipped().background(.white).clipShape(paper).overlay(paper.stroke(edge))
    case .words(let lines):
      VStack(alignment: .leading, spacing: 2) {
        ForEach(Array(lines.enumerated()), id: \.offset) { i, line in
          Text(verbatim: line).font(.system(size: 6.5, weight: i == 0 ? .bold : .regular)).foregroundStyle(Color(white: i == 0 ? 0.25 : 0.45)).lineLimit(1)
        }
      }
      .dynamicTypeSize(.large)
      .frame(width: 80, height: 96, alignment: .topLeading).padding(.horizontal, 12).padding(.top, 13)
      .background(Color(white: 0.98)).clipShape(paper).overlay(paper.stroke(edge))
    case .table(let rows):
      Grid(horizontalSpacing: 0, verticalSpacing: 0) {
        ForEach(Array(rows.enumerated()), id: \.offset) { y, row in
          GridRow {
            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
              Text(verbatim: cell).font(.system(size: 6.5, weight: y == 0 ? .bold : .regular)).foregroundStyle(Color(white: 0.35)).lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 15, alignment: .leading).padding(.horizontal, 3)
                .border(Color(white: 0.85), width: 0.5)
            }
          }
        }
      }
      .dynamicTypeSize(.large)
      .frame(width: 150, height: 116, alignment: .top).clipped().background(Color(white: 0.98)).clipShape(paper).overlay(paper.stroke(edge))
    case nil:
      Image(systemName: Self.symbol(entry.name)).font(.system(size: 34, weight: .light)).foregroundStyle(Palette.faint).frame(maxHeight: .infinity)
    }
  }

  /** a white page needs an edge on a light card */
  private var edge: Color { Color(light: 0xDCDCE4, dark: 0x1F1F1F) }
  private var paper: UnevenRoundedRectangle { UnevenRoundedRectangle(topLeadingRadius: 4, topTrailingRadius: 4) }

  private func make() async {
    let key = "\(entry.id):\(entry.version ?? 0)" as NSString
    if let kept = Self.cache.object(forKey: key) { made = kept.made; return }
    // a big file isn't fetched just to draw its card
    guard (entry.size ?? .max) <= 4_000_000 else { return }
    let ext = (entry.name as NSString).pathExtension.lowercased()
    guard !["zip", "mp3", "m4a", "wav", "mp4", "mov", "webm", "svg"].contains(ext) else { return }
    guard let url = try? await store.driveLocalFile(entry), !Task.isCancelled else { return }
    var out: Made?
    if UploadedFile.isImage(entry.name) {
      out = await AttachmentThumbnail.image(at: url).map(Made.photo)
    } else if DriveLogic.isText(entry.name) {
      guard let handle = try? FileHandle(forReadingFrom: url), let head = try? handle.read(upToCount: 1500) else { return }
      let lines = String(decoding: head, as: UTF8.self).split(separator: "\n").prefix(9).map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "#*- \r")) }
      if ext == "csv" || ext == "tsv" {
        let cells = lines.prefix(7).map { $0.split(separator: ext == "tsv" ? "\t" : ",", omittingEmptySubsequences: false).prefix(3).map(String.init) }
        let width = cells.map(\.count).max() ?? 0
        out = width > 0 ? .table(cells.map { $0 + Array(repeating: "", count: width - $0.count) }) : nil
      } else {
        out = lines.isEmpty ? nil : .words(lines.map { String($0.prefix(40)) })
      }
    } else {
      let request = QLThumbnailGenerator.Request(fileAt: url, size: CGSize(width: 208, height: 244), scale: 2, representationTypes: .thumbnail)
      out = (try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request)).map { .page($0.uiImage) }
    }
    guard let out, !Task.isCancelled else { return }
    Self.cache.setObject(Box(out), forKey: key)
    made = out
  }
}

/** One line of the title's menu: an icon (or an agent's bubble), a name, a tick on where you are. */
struct DrivePlaceRow: View {
  var title: String
  var symbol: String
  var agent: Agent? = nil
  var picked = false
  var action: () -> Void
  var body: some View {
    Button(action: action) {
      HStack(spacing: 12) {
        if let agent { AgentFace(agent: agent, size: 20).accessibilityHidden(true) }
        else { KitIcon(symbol) }
        Text(title).font(.system(size: 16)).foregroundStyle(Palette.text).lineLimit(2)
        Spacer(minLength: 0)
        if picked { Image(systemName: "checkmark").font(.system(size: 14, weight: .semibold)).foregroundStyle(Palette.text) }
      }
      .padding(.horizontal, 12).frame(minHeight: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(picked ? [.isButton, .isSelected] : .isButton)
  }
}

/** Rename, move, delete (with a check first), share and send, wherever they were asked from. */
private struct DriveAsks: ViewModifier {
  @Environment(Store.self) private var store
  @Binding var ask: DriveAsk?
  /** the thing before, and as it is now (nil once it's in the trash) */
  var done: (DriveEntry, DriveEntry?) -> Void
  @State private var name = ""
  @State private var error: String?
  @State private var sharing: SharedFile?

  private var renaming: DriveEntry? { if case .rename(let e) = ask { e } else { nil } }
  private var trashing: DriveEntry? { if case .trash(let e) = ask { e } else { nil } }
  private var moving: Binding<DriveEntry?> { Binding(get: { if case .move(let e) = ask { e } else { nil } }, set: { if $0 == nil { ask = nil } }) }
  private var sending: Binding<DriveEntry?> { Binding(get: { if case .send(let e) = ask { e } else { nil } }, set: { if $0 == nil { ask = nil } }) }

  func body(content: Content) -> some View {
    content
      .alert("Rename", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { ask = nil } })) {
        TextField("Name", text: $name)
        Button("Cancel", role: .cancel) {}
        Button("Rename") { [renaming] in rename(renaming) }
      }
      .alert("Move “\(trashing?.name ?? "it")” to Trash?", isPresented: Binding(get: { trashing != nil }, set: { if !$0 { ask = nil } })) {
        Button("Cancel", role: .cancel) {}
        Button("Move to Trash", role: .destructive) { [trashing] in trash(trashing) }
      }
      .alert(error ?? "", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) { Button("OK") {} }
      .sheet(item: moving) { entry in DriveMoveSheet(entry: entry) { moved in done(entry, moved) } }
      .sheet(item: sending) { DriveSendSheet(entry: $0) }
      .sheet(item: $sharing) { ShareSheet(items: [$0.url]).ignoresSafeArea() }
      .onChange(of: ask?.id) { _, _ in
        if let renaming { name = renaming.name }
        if case .share(let e) = ask {
          ask = nil
          Task {
            do { sharing = SharedFile(url: try await store.driveLocalFile(e)) } catch { self.error = DriveLogic.problem(error, "share") }
          }
        }
      }
  }

  private func rename(_ entry: DriveEntry?) {
    guard let entry else { return }
    let new = DriveLogic.renamed(entry.name, to: name, folder: entry.isFolder)
    guard !new.isEmpty, new != entry.name else { return }
    Task {
      do { done(entry, try await store.driveMove(entry.ref, to: "\(DriveLogic.parent(of: entry.path))/\(new)")) }
      catch { self.error = DriveLogic.problem(error, "rename") }
    }
  }

  private func trash(_ entry: DriveEntry?) {
    guard let entry else { return }
    Task {
      do {
        try await store.driveTrash(entry.ref)
        done(entry, nil)
      } catch { self.error = DriveLogic.problem(error, "delete") }
    }
  }
}

extension View {
  func driveAsks(_ ask: Binding<DriveAsk?>, done: @escaping (DriveEntry, DriveEntry?) -> Void) -> some View { modifier(DriveAsks(ask: ask, done: done)) }
}
