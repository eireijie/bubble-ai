import SwiftUI

/** The tabs of an agent's profile, in the order of the desktop's (agentPages.ts PROFILE_TABS). */
enum AgentTab: String, CaseIterable, Identifiable {
  case info, model, computer, permissions, memory, apps, routines, files, look, activity
  var id: Self { self }
  var name: String { rawValue.prefix(1).uppercased() + rawValue.dropFirst() }
}

/** The strip of tabs, as on a person's card in Messages: it scrolls sideways, and the open one is a pill kept in the middle. */
struct AgentTabStrip: View {
  @Binding var tab: AgentTab

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView(.horizontal) {
        HStack(spacing: 2) {
          ForEach(AgentTab.allCases) { t in
            let on = t == tab
            Button { tab = t } label: {
              Text(t.name).font(.system(size: 15.5, weight: .semibold))
                .foregroundStyle(on ? Palette.text : Palette.muted)
                .padding(.horizontal, 15).frame(height: 40)
                .background(Capsule().fill(Palette.text.opacity(on ? 0.13 : 0)))
                .overlay(Capsule().strokeBorder(Palette.text.opacity(on ? 0.17 : 0)))
                .frame(minHeight: 44).contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
            .accessibilityIdentifier("agent-tab-\(t.rawValue)")
            .id(t)
          }
        }
        .padding(.leading, 14).padding(.trailing, 46)
      }
      .scrollIndicators(.hidden)
      // the names fade out at the end, so you can tell there are more
      .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.045), .init(color: .black, location: 0.88), .init(color: .clear, location: 1)], startPoint: .leading, endPoint: .trailing))
      .onAppear { proxy.scrollTo(tab, anchor: .center) }
      .onChange(of: tab) { _, t in proxy.scrollTo(t, anchor: .center) }
    }
    .accessibilityElement(children: .contain).accessibilityLabel("Profile sections")
  }
}

/** What one tab shows: it scrolls on its own under the strip. */
struct AgentTabScroll<Content: View>: View {
  var spacing: CGFloat
  @ViewBuilder var content: Content

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: spacing) { content }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.top, 16).padding(.bottom, 60)
    }
    .scrollDismissesKeyboard(.interactively)
    .bubbleRefreshSlot()
  }
}

/**
 * Info: its name, what it does and its handle (saved as you leave them); how it works with you; whether
 * it may tell you things and who it answers; then connecting another app as it, and removing it.
 */
struct AgentInfoTab: View {
  @Environment(Store.self) private var store
  var agent: Agent
  var remove: () -> Void
  @State private var action = FormAction()

  private var current: Agent { store.agent(agent.id) ?? agent }
  private var device: AgentNode? { store.nodes.first { $0.id == current.nodeId } }
  private var canEdit: Bool { AgentHold.canEdit(store, current) }

  var body: some View {
    let who = AgentLine.respond(current, device: device)
    AgentTabScroll(spacing: 20) {
      VStack(alignment: .leading, spacing: 8) {
        KitCard {
          field("tag", "Name", current.name, id: "info-name", limit: 80) { name in
            guard !name.isEmpty else { action.error = "It needs a name."; return false }
            save(["name": AnyEncodable(name)]); return true
          }
          field("briefcase", "What it does", current.settings?.role ?? "", prompt: "In a few words", id: "info-role", limit: 60) { role in
            save(["settings": AnyEncodable(["role": role])]); return true
          }
          field("at", "Handle", current.handle, id: "info-handle", limit: 32, typing: ManagementText.typingHandle) { typed in
            let handle = ManagementText.handle(typed)
            guard let why = Self.handleProblem(handle, of: current, in: store.agents) else { save(["handle": AnyEncodable(handle)]); return true }
            action.error = why; return false
          }
        }
        AgentError(text: action.error)
      }
      KitCard {
        AgentLink(symbol: "text.alignleft", title: "Instructions", id: "agent-instructions") { AgentInstructionsPage(agent: current) }
        AgentLink(symbol: "face.smiling", title: "Who it is", sub: "Its character, in its own words", id: "agent-soul") { AgentPersonalityPage(agent: current) }
      }
      KitCard {
        KitSwitch("bell", "Tell me", sub: "When \(current.name) finishes or needs you", isOn: AgentNotify.binding(store, current, action))
          .disabled(action.busy).accessibilityIdentifier("agent-notifications")
        if AgentShortList.canAsk(store, current) {
          AgentLink(symbol: "bubble.left", title: "Who it answers", value: who, id: "agent-who") { AgentWhoPage(agent: current) }
        } else {
          KitRow("bubble.left", "Who it answers", value: who, end: .none)
        }
      }
      if store.canManage {
        KitCard(inset: 16) {
          NavigationLink { AgentConnect(agent: current) } label: { words("Connect another app", Palette.accent) }
            .buttonStyle(.plain).accessibilityIdentifier("agent-connect")
        }
        KitCard(inset: 16) {
          Button(action: remove) { words("Remove \(current.name)", Palette.red) }
            .buttonStyle(.plain).accessibilityIdentifier("agent-remove")
        }
      }
    }
  }

  /** Why a handle can't be used, or nil. */
  static func handleProblem(_ handle: String, of agent: Agent, in agents: [Agent]) -> String? {
    if handle.range(of: "^[a-z][a-z0-9-]{0,31}$", options: .regularExpression) == nil { return "Start with a letter a to z. Use letters, numbers and dashes." }
    return agents.contains { $0.handle == handle && $0.id != agent.id } ? "@\(handle) is taken. Pick another." : nil
  }

  private func words(_ text: String, _ color: Color) -> some View {
    Text(text).font(.system(size: 16)).foregroundStyle(color)
      .padding(.horizontal, 16).frame(maxWidth: .infinity, minHeight: 52, alignment: .leading).contentShape(Rectangle())
  }

  @ViewBuilder private func field(_ symbol: String, _ title: String, _ value: String, prompt: String = "", id: String, limit: Int, typing: @escaping (String) -> String = { $0 }, save: @escaping (String) -> Bool) -> some View {
    if canEdit {
      KitRow(symbol, title) { AgentField(title: title, value: value, prompt: prompt, id: id, limit: limit, typing: typing, save: save) }
    } else {
      KitRow(symbol, title, value: value, end: .none)
    }
  }

  private func save(_ fields: Fields) {
    action.run { _ = try await store.updateAgent(current.id, fields) }
  }
}

/** Text changed where it stands: saved on Return or when you leave it; words that can't be saved go back. */
private struct AgentField: View {
  var title: String
  var value: String
  var prompt: String
  var id: String
  var limit: Int
  var typing: (String) -> String
  var save: (String) -> Bool
  @State private var draft = ""
  @FocusState private var focused: Bool

  var body: some View {
    TextField(prompt, text: Binding(get: { draft }, set: { draft = String(typing($0).prefix(limit)) }))
      .multilineTextAlignment(.trailing).font(.system(size: 16)).foregroundStyle(focused ? Palette.text : Palette.muted)
      .frame(minHeight: 44).focused($focused).submitLabel(.done).onSubmit(done)
      .accessibilityLabel(title).accessibilityIdentifier(id)
      .onAppear { draft = value }
      .onChange(of: value) { _, new in if !focused { draft = new } }
      .onChange(of: focused) { _, on in if !on { done() } }
      .onDisappear(perform: done)
  }

  private func done() {
    let next = draft.trimmed
    guard next != value.trimmed else { return }
    if !save(next) { draft = value }
  }
}

/** What it keeps up with by itself, under its routines: the apps it watches, and its background checks. */
struct AgentKeepsUp: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var watching: WatchingInfo?

  var body: some View {
    KitCard {
      AgentLink(symbol: "eye", title: "Watching", value: AgentLine.watching(watching), id: "agent-watching") { AgentWatchingPage(agent: agent) }
      if store.features.background {
        AgentLink(symbol: "moon", title: "Background checks", id: "agent-background") { BackgroundView(agent: agent) }
      }
    }
    .task(id: store.backgroundVersion) { watching = await store.watchingInfo(agent.id) ?? watching }
  }
}
