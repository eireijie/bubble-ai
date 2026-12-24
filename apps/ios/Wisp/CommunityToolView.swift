import SwiftUI
import UniformTypeIdentifiers

/** One tool, open. */
struct CommunityToolPage: View {
  var shelf: CommunityShelf
  var id: String

  var body: some View {
    if let mod = shelf.mod(id) {
      // new code is a new tool: it opens again from the start
      CommunityToolContent(mod: mod, shelf: shelf).id(mod.hash)
    } else {
      KitPage("Community") { Text("It was removed.").font(.system(size: 15)).foregroundStyle(Palette.muted) }
    }
  }
}

/** What the tool shows and asks for, then what it may do and who may use it. The rest is behind "…". */
private struct CommunityToolContent: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var mod: InstalledMod
  var shelf: CommunityShelf
  @State private var tool: CommunityTool
  @State private var more = false
  @State private var step: CommunityStep?
  @State private var removing = false
  @State private var saving = false
  @FocusState private var typing: String?

  init(mod: InstalledMod, shelf: CommunityShelf) {
    self.mod = mod; self.shelf = shelf
    _tool = State(initialValue: CommunityTool(mod, shelf: shelf))
  }

  private var owner: Bool { store.isOwner }
  private var package: ModPackage { tool.mod.package }

  var body: some View {
    KitPage(package.name, spacing: 22) {
      CircleButton(symbol: "ellipsis", label: "More for \(package.name)", id: "community-more") { typing = nil; more = true }
    } content: {
      shows
      can
      who
      InlineError(error: tool.saveProblem).padding(.horizontal, 4)
    }
    .kitDrop(isOpen: $more, insets: EdgeInsets(top: 62, leading: 16, bottom: 16, trailing: 16), width: 280, label: "More") {
      KitMenuRow("chevron.left.forwardslash.chevron.right", "See the code") { more = false; step = .code(package, hash: tool.mod.hash) }
      KitMenuRow("square.and.arrow.down", "Save as a file") { more = false; saving = true }
      if owner {
        KitMenuRow("pencil", "Change it") { more = false; step = .paste(text: Community.json(package), was: tool.mod) }
        if tool.mod.published {
          KitMenuRow("checkmark", "Listed for your workspace") { more = false }
        } else {
          KitMenuRow("square.and.arrow.up", "List it for your workspace") { more = false; Task { await tool.publish(store) } }
        }
        KitMenuLine()
        KitMenuRow("trash", "Remove", destructive: true) { more = false; removing = true }
      }
    }
    .alert("Remove \(package.name)?", isPresented: $removing) {
      Button("Cancel", role: .cancel) {}
      Button("Remove", role: .destructive) {
        let shelf = shelf, store = store, id = mod.id
        dismiss()
        Task { await shelf.remove(id, store) }
      }
    } message: {
      Text("Agents can't use it any more. What it saved comes back if you add it again.")
    }
    .fileExporter(isPresented: $saving, document: CommunityFile(text: Community.json(package)), contentType: .json, defaultFilename: "\(package.id).bubble-mod") { result in
      if case .failure(let error) = result { tool.saveProblem = error.localizedDescription }
    }
    .navigationDestination(item: $step) { s in
      CommunityStepPage(step: s, cancel: { step = nil }) { _ in
        step = nil
        Task { await shelf.load(store) }
      }
    }
    .task { if tool.output == nil { await tool.run("open", store) } }
    .onChange(of: mod) { _, next in tool.follow(next) }
  }

  // MARK: what the tool shows

  @ViewBuilder private var shows: some View {
    if let out = tool.output, !out.fields.isEmpty || !out.text.isEmpty || !out.actions.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        if let title = out.title, !title.isEmpty, title != package.name { KitCaption(title) }
        KitCard(inset: 16) {
          ForEach(out.fields) { field($0, out) }
          if !out.text.isEmpty && !out.besideButton {
            Text(out.text).font(.system(size: 16)).foregroundStyle(Palette.text).textSelection(.enabled)
              .padding(16).frame(maxWidth: .infinity, alignment: .leading)
          }
          if !out.actions.isEmpty || out.besideButton { end(out) }
        }
      }
    } else if tool.output == nil && tool.busy {
      ProgressView().frame(maxWidth: .infinity).accessibilityLabel("Loading")
    }
    if let problem = tool.problem {
      HStack(spacing: 12) {
        InlineError(error: problem).frame(maxWidth: .infinity, alignment: .leading)
        if tool.output == nil { KitPill(title: "Try again") { Task { await tool.run("open", store) } } }
      }
      .padding(.horizontal, 4)
    }
  }

  private func field(_ f: ModOutput.Field, _ out: ModOutput) -> some View {
    let value = Binding(get: { tool.values[f.id] ?? "" }, set: { tool.values[f.id] = String($0.prefix(4000)) })
    let long = value.wrappedValue.count > 8
    return HStack(spacing: 12) {
      Text(f.label).font(.system(size: 16)).foregroundStyle(Palette.text).frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityHidden(true)
      TextField("", text: value)
        .font(.system(size: 16)).multilineTextAlignment(.trailing)
        .textInputAutocapitalization(.never).autocorrectionDisabled()
        .focused($typing, equals: f.id)
        .submitLabel(out.actions.isEmpty ? .done : .go)
        .onSubmit { if let first = out.actions.first { run(first.id) } }
        .padding(.horizontal, 14).frame(height: 44)
        .frame(width: long ? 200 : 96)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Kit.well))
        .accessibilityLabel(f.label)
    }
    .padding(.leading, 16).padding(.trailing, 8).padding(.vertical, 6)
    .frame(minHeight: 56)
  }

  /** The answer beside its button; with more than one button, they take what room they need. */
  private func end(_ out: ModOutput) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) {
        answer(out).fixedSize()
        Spacer(minLength: 8)
        buttons(out)
      }
      VStack(alignment: .trailing, spacing: 8) {
        answer(out).frame(maxWidth: .infinity, alignment: .leading)
        buttons(out)
      }
    }
    .padding(.vertical, 12).padding(.trailing, 12).padding(.leading, 16)
  }

  @ViewBuilder private func answer(_ out: ModOutput) -> some View {
    if out.besideButton {
      Text(out.text).font(.system(size: 22, weight: .bold)).foregroundStyle(Palette.text).textSelection(.enabled)
        .accessibilityIdentifier("community-answer")
    }
  }

  private func buttons(_ out: ModOutput) -> some View {
    ForEach(Array(out.actions.enumerated()), id: \.offset) { i, a in
      KitPill(title: a.label, main: i == 0) { run(a.id) }.disabled(tool.busy)
    }
  }

  private func run(_ event: String) {
    typing = nil
    Task { await tool.run(event, store) }
  }

  // MARK: what it may do

  @ViewBuilder private var can: some View {
    if !package.asks.isEmpty {
      CommunityCanCard(title: "It can", asks: package.asks, grants: tool.grants,
        set: owner ? { tool.allow($0, $1, store) } : nil)
    }
  }

  private var who: some View {
    CommunityWhoCard(ids: tool.agentIds, set: owner ? { tool.allow(agent: $0, $1, store) } : nil)
  }
}

/** A tool saved to the phone's files: its text, nothing that runs. */
struct CommunityFile: FileDocument {
  static let readableContentTypes: [UTType] = [.json]
  var text: String
  init(text: String) { self.text = text }
  init(configuration: ReadConfiguration) throws { text = String(decoding: configuration.file.regularFileContents ?? Data(), as: UTF8.self) }
  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: Data(text.utf8)) }
}
