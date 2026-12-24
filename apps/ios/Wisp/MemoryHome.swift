import SwiftUI

/** What the Vault's note screens share: the graph and its layout, the recent changes, and whose eyes memory is seen through. */
@MainActor @Observable final class MemoryBrowse {
  /** "agent:<id>" while an owner views memory as that agent, otherwise nil */
  var viewAs: String? { didSet { if viewAs != oldValue { graph = nil; positions = [:]; notes = nil } } }
  var graph: GraphData?
  var positions: [String: CGPoint] = [:]
  var notes: [MemoryNote]?
  var changes: [MemoryChange]?
  var loading = false
  var error: String?
  private var generation = 0

  /** Paths this view of memory can open; nil means everything the person can (no filtering needed). */
  var visible: Set<String>? { viewAs == nil ? nil : notes.map { Set($0.map(\.path)) } }

  /** `layout` false leaves the Graph page's spots alone: the Vault's map lays its own out */
  func reload(_ store: Store, layout: Bool = true) async {
    generation += 1
    let gen = generation
    let viewer = viewAs
    loading = true
    defer { if gen == generation { loading = false } }
    async let graphResult: GraphData? = try? await store.vaultGraph(as: viewer)
    async let changeResult: [MemoryChange]? = try? await store.vaultChanges(limit: 40)
    async let noteResult: [MemoryNote]? = viewer == nil ? nil : try? await store.vaultNotes(as: viewer)
    let (g, c, n) = await (graphResult, changeResult, noteResult)
    guard gen == generation else { return }
    changes = c ?? []
    notes = n
    graph = g
    error = g == nil ? "Couldn't load the graph." : nil
    guard let g else { positions = [:]; return }
    guard layout else { return }
    let placed = await Task.detached(priority: .userInitiated) { GraphLayout.positions(for: g) }.value
    if gen == generation { positions = placed }
  }
}

/** The blue strip that says memory is being seen the way one agent sees it. */
struct ViewingBanner: View {
  var agent: Agent
  var stop: () -> Void
  var body: some View {
    HStack(spacing: 10) {
      AgentAvatar(agent: agent, size: 28, showStatus: false)
      Text("Viewing as @\(agent.handle). Only the notes it can read are listed.").font(.system(size: 15, weight: .semibold)).foregroundStyle(Color(light: 0x0B3D8F, dark: 0xDCE9FF)).fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 4)
      Button(action: stop) { Text("Stop").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.sheet).padding(.horizontal, 18).frame(height: 40).background(Capsule().fill(Palette.text)) }
        .buttonStyle(.plain).accessibilityIdentifier("memory-view-as-stop")
    }
    .padding(.horizontal, 14).padding(.vertical, 10)
    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(light: 0xDCE9FF, dark: 0x1F3A66)))
  }
}

/** "View memory as": pick yourself or one agent, and see how much of memory it can read. */
struct ViewAsSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var current: String?
  var onPick: (String?) -> Void
  @State private var pick: String = ""
  @State private var readable: Int?

  var body: some View {
    VStack(spacing: 0) {
      SheetHeader(title: "View memory as") { dismiss() }
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          SectionCaption("Agent")
          CardGroup {
            Button { pick = "" } label: {
              HStack(spacing: 12) { Image(systemName: "person").font(.system(size: 18)).foregroundStyle(Palette.muted).frame(width: 40); Text("You").font(.system(size: 17)); Spacer(); RadioMark(on: pick.isEmpty) }
                .padding(.horizontal, 18).frame(minHeight: 62).contentShape(Rectangle())
            }.buttonStyle(.plain).foregroundStyle(Palette.text)
            ForEach(store.agents) { agent in
              Button { pick = "agent:\(agent.id)" } label: {
                HStack(spacing: 12) { AgentAvatar(agent: agent, size: 40, showStatus: false); Text(agent.name).font(.system(size: 15)); Spacer(); RadioMark(on: pick == "agent:\(agent.id)") }
                  .padding(.horizontal, 18).frame(minHeight: 62).contentShape(Rectangle())
              }.buttonStyle(.plain).foregroundStyle(Palette.text).accessibilityIdentifier("view-as-\(agent.handle)")
            }
          }
          if let agent = store.agents.first(where: { "agent:\($0.id)" == pick }) {
            SectionCaption("Result")
            VStack(alignment: .leading, spacing: 6) {
              if let readable { Text("\(agent.name) can read \(readable) of \(store.notes.count) notes").font(.system(size: 15, weight: .bold)).foregroundStyle(Palette.text) }
              else { ProgressView() }
              Text("The notes it can't read stay hidden while you look.").font(.system(size: 15)).foregroundStyle(Palette.muted)
            }.padding(18).frame(maxWidth: .infinity, alignment: .leading).background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
          }
        }.padding(.horizontal, 18).padding(.top, 6)
      }
      PillAction(title: viewLabel, symbol: pick.isEmpty ? nil : "eye", id: "view-as-apply") { onPick(pick.isEmpty ? nil : pick); dismiss() }.padding(.vertical, 12)
    }
    .background(Palette.sheet.ignoresSafeArea()).presentationBackground(Palette.sheet).presentationCornerRadius(Corner.sheet)
    .onAppear { pick = current ?? "" }
    .task(id: pick) {
      readable = nil
      guard !pick.isEmpty else { return }
      let notes = try? await store.vaultNotes(as: pick)
      if !Task.isCancelled { readable = notes?.count }
    }
  }
  private var viewLabel: String {
    guard let agent = store.agents.first(where: { "agent:\($0.id)" == pick }) else { return "View as you" }
    return "View as \(agent.name)"
  }
}
