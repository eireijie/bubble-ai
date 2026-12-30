import SwiftUI

/**
 * What an agent thinks with, loaded once for a page: its models, and saving the model, effort, speed
 * and the app's own settings. The profile's Setup tab and the message box each have one.
 */
@MainActor @Observable
final class AgentThink {
  private(set) var info: AgentModels?
  private(set) var loaded = false
  private(set) var loadError: String?
  let action = FormAction()
  /** shows the slider's effort before the hub answers */
  private(set) var pending: String?
  @ObservationIgnored private var resting: Task<Void, Never>?

  /** What changes the list: a move, another app, another connection. */
  static func key(_ a: Agent) -> String { "\(a.harness)|\(a.settings?.connectionId ?? "")|\(a.nodeId ?? "")|\(a.computerId ?? "")" }

  func load(_ store: Store, _ id: String) async {
    do { info = try await store.agentModels(id); loadError = nil }
    catch { loadError = error.localizedDescription }
    loaded = true
  }

  func effort(_ agent: Agent) -> String? { pending ?? AgentModelList.effort(agent, info) }

  func setModel(_ store: Store, _ agent: Agent, _ id: String) {
    guard id != (agent.model ?? "") else { return }
    save(store, agent, AgentModelList.change(agent, info, to: id))
  }

  /** The slider moved: it shows at once, and is saved when the slider rests (also if the card is gone by then). */
  func slide(_ store: Store, _ agent: Agent, to value: String) {
    pending = value
    action.error = nil
    resting?.cancel()
    resting = Task {
      try? await Task.sleep(for: .milliseconds(350))
      if Task.isCancelled { return }
      do { _ = try await store.updateAgent(agent.id, ["settings": AnyEncodable(["effort": value])]) }
      catch { action.error = error.localizedDescription }
      // a later move is still on its way: what's shown is that one's
      if !Task.isCancelled { pending = nil }
    }
  }

  /** A level picked from the menu ("" is Automatic). */
  func setEffort(_ store: Store, _ agent: Agent, _ value: String) {
    guard value != (agent.settings?.effort ?? "") else { return }
    resting?.cancel()
    pending = nil
    save(store, agent, ["settings": AnyEncodable(["effort": AnyEncodable.nullable(value)])])
  }

  /** The app picks the model and effort again, at its usual speed. */
  func setAutomatic(_ store: Store, _ agent: Agent) {
    resting?.cancel()
    pending = nil
    save(store, agent, ["model": .null, "settings": AnyEncodable(["effort": AnyEncodable.null, "fast": AnyEncodable(false)])])
  }

  func setFast(_ store: Store, _ agent: Agent, _ on: Bool) {
    save(store, agent, ["settings": AnyEncodable(["fast": on])])
  }

  func setOption(_ store: Store, _ agent: Agent, _ id: String, _ value: JSONAny) {
    save(store, agent, ["settings": AnyEncodable(["harnessSettings": [id: value]])])
  }

  private func save(_ store: Store, _ agent: Agent, _ fields: Fields) {
    action.run { [self] in
      defer { pending = nil }
      _ = try await store.updateAgent(agent.id, fields)
    }
  }
}

/** Why someone can't change this agent: it runs straight on another person's own device (agentPages.ts heldBy). */
enum AgentHold {
  static func by(_ agent: Agent, _ device: AgentNode?) -> String? {
    guard let device, device.mine != true, device.shared != true, device.ownerId != nil else { return nil }
    if Readiness.runsInVm(agent.harness), agent.settings?.runIn == "computer", agent.computerId != nil { return nil }
    return device.ownerName ?? "Its owner"
  }

  @MainActor static func canEdit(_ store: Store, _ agent: Agent) -> Bool {
    store.canManage && by(agent, store.nodes.first { $0.id == agent.nodeId }) == nil
  }
}

/** The model card's own colours, as on the desktop (ModelMenu.css). */
enum ModelLook {
  static let fill = Color(light: 0x6A4FC0, dark: 0x7C5CF0)
  static let word = Color(light: 0x6A4FC0, dark: 0xC4B6FF)
  static let track = Color(light: 0xDCDCE4, dark: 0x3A3A3A)
}

/**
 * The model over the message box, the way ChatGPT shows it (board "1 on iPhone", 2026-12-26): fast mode, the
 * effort and model by name, back to automatic, and a slider with a dot for each effort level. The model's
 * name opens the list. The profile's Setup tab has plain rows instead (AgentSetupTab).
 */
struct AgentModelCard: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var think: AgentThink
  var onList: () -> Void

  var body: some View {
    let offer = AgentModelList.offered(think.info, agent.model)
    let level = think.effort(agent)
    let name = think.loaded || agent.model != nil ? AgentModelList.value(agent, think.info) : " "
    let effort: String? = offer.efforts.isEmpty ? nil : level.map(AgentModelList.effortFull) ?? "Automatic"
    let fast = agent.settings?.fast == true
    let automatic = (agent.model ?? "").isEmpty && (think.pending ?? agent.settings?.effort ?? "").isEmpty && !fast
    VStack(spacing: 12) {
      HStack(spacing: 6) {
        if let quick = offer.model?.fast {
          Button { think.setFast(store, agent, !fast) } label: { side(fast ? "bolt.fill" : "bolt", fast ? ModelLook.word : Palette.muted) }
            .buttonStyle(.plain).disabled(think.action.busy)
            .accessibilityLabel("Fast mode").accessibilityHint(AgentModelList.fastWords(quick.description))
            .accessibilityAddTraits(fast ? [.isButton, .isSelected] : .isButton).accessibilityIdentifier("model-fast")
        } else {
          Color.clear.frame(width: 44, height: 44)
        }
        Spacer(minLength: 0)
        Button(action: onList) { words(effort, name) }
          .buttonStyle(.plain).accessibilityElement(children: .combine).accessibilityHint("Shows the models").accessibilityIdentifier("model-name")
        Spacer(minLength: 0)
        Button { think.setAutomatic(store, agent) } label: { side("arrow.counterclockwise", Palette.muted) }
          .buttonStyle(.plain).disabled(automatic || think.action.busy).opacity(automatic ? 0.35 : 1)
          .accessibilityLabel("Back to automatic").accessibilityIdentifier("model-reset")
      }
      if offer.efforts.count > 1 {
        EffortSlider(levels: offer.efforts, value: level) { think.slide(store, agent, to: $0) }
      }
    }
    .padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 16)
  }

  private func side(_ symbol: String, _ tint: Color) -> some View {
    Image(systemName: symbol).font(.system(size: 18)).foregroundStyle(tint).frame(width: 44, height: 44).contentShape(Rectangle())
  }

  private func words(_ effort: String?, _ name: String) -> some View {
    VStack(spacing: 0) {
      Text(effort ?? name).font(.system(size: 17, weight: .semibold)).foregroundStyle(ModelLook.word)
      HStack(spacing: 3) {
        Text(effort == nil ? "Change model" : name).font(.system(size: 14))
        Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).accessibilityHidden(true)
      }
      .foregroundStyle(Palette.muted)
    }
    .lineLimit(1).frame(minHeight: 44).contentShape(Rectangle())
  }
}

/**
 * A pill track with a dot per level and a thumb that jumps from level to level (EffortSlider.tsx). `value`
 * nil: the app picks the level and doesn't say which, so there's no thumb until you pick one.
 */
struct EffortSlider: View {
  var levels: [String]
  var value: String?
  var onChange: (String) -> Void
  @ReduceMotion private var reduceMotion
  private let bar: CGFloat = 32, thumb: CGFloat = 38

  /** The level under a finger at `x`, on a track `width` wide. */
  static func level(at x: CGFloat, width: CGFloat, count: Int, thumb: CGFloat) -> Int {
    guard count > 1, width > thumb else { return 0 }
    let part = (x - thumb / 2) / (width - thumb)
    return Int((min(1, max(0, part)) * CGFloat(count - 1)).rounded())
  }

  var body: some View {
    let at = value.flatMap { levels.firstIndex(of: $0) }
    GeometryReader { geo in
      let step = (geo.size.width - thumb) / CGFloat(max(1, levels.count - 1))
      ZStack(alignment: .leading) {
        Capsule().fill(ModelLook.track).frame(height: bar)
        if let at { Capsule().fill(ModelLook.fill).frame(width: thumb + CGFloat(at) * step, height: bar) }
        ForEach(levels.indices, id: \.self) { i in
          Circle().fill(at.map { i <= $0 } == true ? Color.white.opacity(0.6) : Palette.text.opacity(0.35))
            .frame(width: 4, height: 4).offset(x: thumb / 2 - 2 + CGFloat(i) * step)
        }
        if let at {
          Circle().fill(.white).shadow(color: .black.opacity(0.25), radius: 3, y: 1)
            .frame(width: thumb, height: thumb).offset(x: CGFloat(at) * step)
        }
      }
      .frame(height: thumb)
      .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: at)
      .contentShape(Rectangle())
      // it takes the drag before the page (which scrolls) and the tabs (which swipe) can
      .highPriorityGesture(DragGesture(minimumDistance: 0).onChanged { g in
        let next = levels[Self.level(at: g.location.x, width: geo.size.width, count: levels.count, thumb: thumb)]
        if next != value { onChange(next) }
      })
    }
    .frame(height: thumb)
    .sensoryFeedback(.selection, trigger: value)
    .accessibilityElement()
    .accessibilityLabel("Effort").accessibilityValue(value.map(AgentModelList.effortFull) ?? "Automatic")
    .accessibilityAdjustableAction { direction in
      let now = at ?? (levels.count - 1) / 2
      let next = at == nil ? now : direction == .increment ? now + 1 : now - 1
      if levels.indices.contains(next), levels[next] != value { onChange(levels[next]) }
    }
    .accessibilityIdentifier("model-effort")
  }
}

/**
 * The models to pick from: Automatic, then the newest under whose they are, and "All 38 models" for the rest
 * with a box to search a long list; a check on the one in use. `cards` (the profile's page): each part on a
 * card of its own; without it (over the message box) they run on.
 */
struct AgentModelRows: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var think: AgentThink
  var cards = false
  var picked: () -> Void = {}
  @State private var all = false
  @State private var query = ""

  var body: some View {
    let models = AgentModelList.options(think.info)
    let whole = all || models.count <= AgentModelList.few
    let now = agent.model ?? ""
    let sections = AgentModelList.sections(whole ? AgentModelList.matching(models, query) : models)
    VStack(alignment: .leading, spacing: cards ? 14 : 0) {
      if whole, models.count > AgentModelList.searchAbove { KitSearch(prompt: "Search models", text: $query).padding(.bottom, cards ? 0 : 6) }
      if query.isEmpty {
        part(nil) {
          row("", "Automatic", AgentModelList.usual(agent, think.info), now.isEmpty)
          // a model picked before that the list doesn't have still shows as itself
          if !now.isEmpty, !models.contains(where: { $0.id == now }) {
            row(now, AgentModelList.short(now), think.loaded && !models.isEmpty ? "Not in its list" : nil, true)
          }
        }
      }
      ForEach(sections) { section in
        let shown = whole ? section.models : section.models.filter { m in m.id == now || section.newest.contains { $0.id == m.id } }
        if !shown.isEmpty { part(section.name) { ForEach(shown) { row($0.id, $0.name, nil, $0.id == now) } } }
      }
      if sections.isEmpty { note(query.isEmpty ? empty : "No model matches") }
      if let error = think.loadError {
        note(error)
        Button("Try again") { Task { await think.load(store, agent.id) } }
          .font(.system(size: 15, weight: .semibold)).frame(maxWidth: .infinity, minHeight: 44).buttonStyle(.plain)
      }
      if !cards { KitMenuLine() }
      if models.count > AgentModelList.few || (cards && whole) {
        part(nil) {
          if models.count > AgentModelList.few {
            Button { all.toggle(); query = "" } label: { more(all ? "Fewer models" : "All \(models.count) models", all ? "chevron.up" : "chevron.down") }
              .buttonStyle(.plain).accessibilityIdentifier("model-more")
          }
          if cards, whole {
            NavigationLink { AgentTypeModelPage(agent: agent, think: think) } label: { more("Type a model's name", "chevron.right") }
              .buttonStyle(.plain).accessibilityIdentifier("model-type")
          }
        }
      }
    }
    .foregroundStyle(Palette.text)
  }

  @ViewBuilder private func part<Rows: View>(_ title: String?, @ViewBuilder rows: () -> Rows) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      if let title {
        Text(title).font(.system(size: 14)).foregroundStyle(Palette.muted).accessibilityAddTraits(.isHeader)
          .padding(.horizontal, cards ? 16 : 12).padding(.top, cards ? 0 : 10).padding(.bottom, cards ? 7 : 3)
      }
      VStack(spacing: 0) { rows() }
        .padding(cards ? 5 : 0)
        .background(RoundedRectangle(cornerRadius: Kit.radius, style: .continuous).fill(cards ? Kit.card : .clear))
    }
  }

  private var empty: String {
    if !think.loaded { return "Loading…" }
    if think.loadError != nil { return "No models" }
    let device = store.nodes.first { $0.id == agent.nodeId }
    if agent.nodeId == nil { return "Its models show once it has a computer" }
    if let device, !device.online { return "\(device.name) is offline" }
    return "No models reported yet"
  }

  private func note(_ text: String) -> some View {
    Text(text).font(.system(size: 14)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
      .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 44)
  }

  private func more(_ title: String, _ symbol: String) -> some View {
    HStack {
      Text(title).font(.system(size: 16)).foregroundStyle(Palette.muted)
      Spacer(minLength: 8)
      Image(systemName: symbol).font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint).accessibilityHidden(true)
    }
    .padding(.horizontal, 12).frame(minHeight: cards ? 46 : 44).contentShape(Rectangle())
  }

  private func row(_ id: String, _ name: String, _ sub: String?, _ on: Bool) -> some View {
    Button {
      think.setModel(store, agent, id)
      picked()
    } label: {
      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 0) {
          Text(name).font(.system(size: 16)).multilineTextAlignment(.leading)
          if let sub { Text(sub).font(.system(size: 13.5)).foregroundStyle(Palette.muted) }
        }
        Spacer(minLength: 8)
        if on { Image(systemName: "checkmark").font(.system(size: 15, weight: .semibold)).accessibilityHidden(true) }
      }
      .padding(.horizontal, 12).padding(.vertical, 4).frame(minHeight: cards ? 46 : 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(think.action.busy)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    .accessibilityIdentifier(id.isEmpty ? "model-automatic" : "model-\(id)")
    .id(id)
  }
}

/** The model in the message box of an agent's own chat: "Opus 5.6". It opens the card over the box, and the card's name opens the list. */
struct AgentModelChip: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var think = AgentThink()
  @State private var open = false
  @State private var list = false

  var body: some View {
    // nothing until there's a name to say, so it doesn't change under you
    let name = agent.model != nil || think.info != nil ? AgentModelList.value(agent, think.info) : nil
    Group {
      if let name {
        Button { list = false; open = true } label: {
          HStack(spacing: 4) {
            if agent.settings?.fast == true { Image(systemName: "bolt.fill").font(.system(size: 11)).foregroundStyle(ModelLook.word).accessibilityHidden(true) }
            Text(name).font(.system(size: 14.5)).foregroundStyle(Palette.text).lineLimit(1)
          }
          .padding(.horizontal, 10).frame(maxWidth: 150).frame(height: 40).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize(horizontal: true, vertical: false)
        .accessibilityLabel("Model, \(AgentModelList.summary(agent, think.info))")
        .accessibilityIdentifier("composer-model")
        .popover(isPresented: $open, arrowEdge: .bottom) { card.presentationCompactAdaptation(.popover).presentationBackground(Kit.menu.opacity(0.94)) }
      } else {
        Color.clear.frame(width: 0, height: 0)
      }
    }
    .task(id: AgentThink.key(agent)) { await think.load(store, agent.id) }
  }

  @ViewBuilder private var card: some View {
    if list {
      VStack(alignment: .leading, spacing: 0) {
        ScrollViewReader { proxy in
          ScrollView { AgentModelRows(agent: agent, think: think) { list = false }.padding(8) }
            .scrollBounceBehavior(.basedOnSize)
            .onAppear { proxy.scrollTo(agent.model ?? "", anchor: .center) }
        }
        .frame(maxHeight: 380)
      }
      .frame(width: 310)
    } else {
      VStack(spacing: 0) {
        AgentModelCard(agent: agent, think: think) { list = true }
        if let error = think.action.error { AgentError(text: error).padding(.horizontal, 14).padding(.bottom, 12) }
      }
      .frame(width: 310)
    }
  }
}
