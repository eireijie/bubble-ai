import SwiftUI
import UniformTypeIdentifiers

/** Community: small tools people made. The list, or three ways to add the first one. */
struct CommunityView: View {
  @Environment(Store.self) private var store
  @Environment(\.scenePhase) private var scenePhase
  /** beside Skills and apps in the Marketplace tab; nil on its own page */
  var tab: Binding<Bool>? = nil
  @State private var shelf = CommunityShelf()
  @State private var step: CommunityStep?
  @State private var open: CommunityOpen?
  @State private var adding = false
  @State private var picking = false
  /** the tool just added, opened once the pages that added it have gone */
  @State private var added: String?

  private var mods: [InstalledMod] { shelf.mods ?? [] }
  private var empty: Bool { shelf.mods?.isEmpty == true }

  var body: some View {
    Group {
      if let tab {
        VStack(spacing: 0) {
          HStack(spacing: 10) {
            Text("Marketplace").font(.system(size: 20, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 6)
            add
          }
          .frame(minHeight: 44)
          .padding(.horizontal, 18).padding(.vertical, 8)
          MarketTabs(community: tab)
          ScrollView {
            VStack(alignment: .leading, spacing: 12) { content }
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 40)
          }
        }
        .background(Palette.sheet.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
      } else {
        KitPage("Community", spacing: 12) { add } content: { content }
      }
    }
    .refreshable { await shelf.load(store) }
    .kitDrop(isOpen: $adding, insets: EdgeInsets(top: 62, leading: 16, bottom: 16, trailing: 16), width: 240, label: "Add") {
      KitMenuRow("doc.badge.plus", "Add from a file") { adding = false; pickFile() }
      KitMenuRow("doc.on.clipboard", "Paste one") { adding = false; paste() }
      KitMenuRow("sparkles", "Try an example") { adding = false; tryExample() }
    }
    .fileImporter(isPresented: $picking, allowedContentTypes: [.json]) { result in
      if case .success(let url) = result { read(url) }
    }
    .navigationDestination(item: $open) { CommunityToolPage(shelf: shelf, id: $0.id) }
    .navigationDestination(item: $step) { s in
      CommunityStepPage(step: s, cancel: { step = nil }) { id in
        added = id
        step = nil
      }
    }
    .task { await shelf.load(store) }
    .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await shelf.load(store) } } }
    .onChange(of: step) { _, now in
      guard now == nil, let id = added else { return }
      added = nil
      Task {
        await shelf.load(store)
        if shelf.mod(id) != nil { open = CommunityOpen(id: id) }
      }
    }
  }

  @ViewBuilder private var add: some View {
    if store.isOwner && !mods.isEmpty {
      KitPill(title: "Add", symbol: "plus") { adding = true }
        .accessibilityIdentifier("community-add")
    }
  }

  @ViewBuilder private var content: some View {
    InlineError(error: shelf.problem).padding(.horizontal, 4)
    if shelf.mods == nil {
      if shelf.failed {
        HStack {
          Text("Couldn't load Community.").font(.system(size: 15)).foregroundStyle(Palette.muted)
          Spacer()
          KitPill(title: "Try again") { Task { await shelf.load(store) } }
        }
      } else {
        ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Loading")
      }
    } else if empty {
      nothingYet
    } else {
      list
    }
  }

  private var list: some View {
    let icons = Community.icons(mods.map(\.package))
    return KitCard {
      ForEach(mods) { m in
        Button { open = CommunityOpen(id: m.id) } label: {
          KitRow(icons[m.id] ?? Community.spare[0], m.package.name, sub: m.package.description, bold: true, minHeight: 64) {
            KitValue()
          }
        }
        .buttonStyle(.pressRow)
      }
    }
  }

  private var nothingYet: some View {
    VStack(spacing: 22) {
      HStack(spacing: 12) {
        ForEach(["laurel.leading", "stopwatch", "square.and.pencil"], id: \.self) { symbol in
          Image(systemName: symbol).font(.system(size: 24)).foregroundStyle(Kit.icon)
            .frame(width: 60, height: 60).background(RoundedRectangle(cornerRadius: 17, style: .continuous).fill(Kit.card))
        }
      }
      .accessibilityHidden(true)
      Text("Small tools people made").font(.system(size: 20, weight: .semibold)).foregroundStyle(Palette.text).multilineTextAlignment(.center)
      if store.isOwner {
        VStack(spacing: 10) {
          KitPill(title: "Add from a file", main: true, grow: true, height: 50) { pickFile() }
          KitPill(title: "Paste one", grow: true, height: 50) { paste() }
          Button { tryExample() } label: {
            Text("Try an example").font(.system(size: 16)).underline().foregroundStyle(Palette.accent)
              .frame(minHeight: 44).contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        }
      } else {
        Text("Your workspace has none yet.").font(.system(size: 15)).foregroundStyle(Palette.muted)
      }
    }
    .padding(.horizontal, 24).padding(.bottom, 70)
    .frame(maxWidth: .infinity)
    .containerRelativeFrame(.vertical) { height, _ in max(420, height - 68) }
  }

  private func pickFile() { shelf.problem = nil; picking = true }
  private func paste() { shelf.problem = nil; step = .paste(text: "", was: nil) }
  private func tryExample() { shelf.problem = nil; step = .look(Community.example, was: shelf.mod(Community.example.id)) }

  private func read(_ url: URL) {
    switch Community.readFile(url) {
    case .success(let pkg): step = .look(pkg, was: shelf.mod(pkg.id))
    case .failure(let p): shelf.problem = p.words
    }
  }
}

extension Community {
  /** A picked file, weighed before it's read. */
  static func readFile(_ url: URL) -> Result<ModPackage, ModProblem> {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    guard let handle = try? FileHandle(forReadingFrom: url) else { return .failure(ModProblem(words: "That file couldn't be opened.")) }
    defer { try? handle.close() }
    // one byte past the limit is enough to know it's too big
    let data = (try? handle.read(upToCount: maxFile + 1)) ?? Data()
    if data.count > maxFile { return .failure(ModProblem(words: "That file is too big to be a tool.")) }
    return readPackage(String(decoding: data, as: UTF8.self))
  }
}

struct CommunityOpen: Hashable, Identifiable { var id: String }
