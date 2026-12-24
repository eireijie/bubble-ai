import SwiftUI

/**
 * An agent's computer in a chat, as the desktop shows it: a picture of its screen, what it's doing,
 * whose it is, and Take over or Watch. With `request` the agent asked for a hand.
 */
struct ChatComputerCard: View {
  @Environment(Store.self) private var store
  var computerId: String
  var agentId: String?
  var request: String? = nil
  @State private var image: UIImage?
  @State private var page: String?
  @State private var opening = false
  @State private var action = FormAction()

  static func address(_ url: String) -> String {
    var t = url.replacing(/^[A-Za-z]+:\/\//, with: "").replacing(/[?#].*$/, with: "")
    if t.hasSuffix("/") { t.removeLast() }
    return t
  }

  /** "Atlas's window" on a shared computer or a window of its own, else the computer's name. */
  static func whose(kind: String, name: String, users: Int, agent: String?) -> String {
    guard let agent else { return name }
    if kind == "window" { return "\(agent)'s window" }
    return users > 1 ? "\(agent)'s screen" : name
  }

  var body: some View {
    if store.canViewComputers, let c = store.computers.first(where: { $0.id == computerId }) {
      card(c)
    }
  }

  private func card(_ c: Computer) -> some View {
    let agent = agentId.flatMap { store.agent($0) }
    let shared = (c.agents?.count ?? 0) > 1
    let ask = request ?? (c.help?.agentId == agentId ? c.help?.request : nil)
    let asking = ask != nil && c.help != nil
    // its latest move on this computer, while it's fresh
    let moved = c.activity.flatMap { a in a.agentId == agentId && Date().timeIntervalSince(Wire.date(a.at) ?? .distantPast) < 60 ? a.text : nil }
    let doing = ask ?? moved ?? (agent?.status == .busy ? "Using its computer" : c.name)
    let why = asking ? "Needs you" : ask != nil ? "Helped" : c.code != nil ? "Locked" : c.status != "ready" || !c.isOnline ? (c.statusText.isEmpty ? "Off" : c.statusText) : nil
    let mine = c.controller.map { $0.id == store.me?.id } ?? false
    let canControl = store.role != "guest" && c.kind != "device" && c.isOnline && c.paused != true && c.status == "ready" && c.code == nil && (c.controller == nil || mine)
    return VStack(spacing: 0) {
      Button { opening = true } label: { picture(c) }.buttonStyle(.plain).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 10) {
        HStack(spacing: 10) {
          if let agent { AgentFace(agent: agent, size: 32) }
          VStack(alignment: .leading, spacing: 0) {
            Text(doing).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(3)
            (Text(Self.whose(kind: c.kind, name: c.name, users: c.agents?.count ?? 0, agent: agent?.name)).foregroundColor(Palette.muted)
              + Text(why.map { " · \($0)" } ?? "").foregroundColor(asking ? Palette.statusNeedsText : Palette.muted))
              .font(.system(size: 13.5))
          }
          Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        HStack(spacing: 10) {
          if canControl {
            KitPill(title: mine ? "Hand back" : "Take over", grow: true) {
              action.run {
                try await control(c, take: !mine, agent: shared ? agentId : nil)
                if !mine { opening = true }
              }
            }
            .disabled(action.busy)
          }
          KitPill(title: "Watch", main: true, grow: true) { opening = true }.accessibilityLabel("Watch \(c.name)")
        }
        InlineError(error: action.error)
      }
      .padding(16)
    }
    .background(Palette.card)
    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
    .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 4)
    .navigationDestination(isPresented: $opening) { ComputerDetail(computerId: c.id) }
    .task(id: "\(c.id):\(c.status):\(c.code ?? ""):\(store.session)") {
      image = nil
      page = nil
      // a screen with a code opens only with it, from its own page
      guard store.canViewComputers, c.status == "ready", c.code == nil else { return }
      while !Task.isCancelled {
        await look(c, agent: shared ? agentId : nil)
        do { try await Task.sleep(for: .seconds(4)) } catch { return }
      }
    }
  }

  private func picture(_ c: Computer) -> some View {
    VStack(spacing: 0) {
      if let page, image != nil {
        Text(page).font(.system(size: 13)).foregroundStyle(Color(hex: 0x55585A)).lineLimit(1)
          .padding(.horizontal, 18).padding(.vertical, 6)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(Color(hex: 0xE4E6E3))
      }
      Color(hex: 0x0D0D0F)
        .frame(height: 164)
        .overlay(alignment: .top) {
          if let image, c.isOnline, c.paused != true {
            Image(uiImage: image).resizable().scaledToFill()
          } else {
            Image(systemName: c.code != nil ? "lock" : c.status == "ready" ? "display" : "moon.zzz")
              .font(.system(size: 26)).foregroundStyle(Color.white.opacity(0.35)).frame(maxHeight: .infinity)
          }
        }
        .clipped()
    }
    .contentShape(Rectangle())
  }

  private func look(_ c: Computer, agent: String?) async {
    var query = ["maxAge": "3000"]
    if let agent { query["agent"] = agent }
    guard let (data, response) = try? await store.fetch({ try await $0.request("GET", "/api/computers/\(c.id)/screen", query: query, body: Optional<Empty>.none) }) else { return }
    image = UIImage(data: data)
    page = response.value(forHTTPHeaderField: "x-page-url")?.removingPercentEncoding.map(Self.address)
  }

  private func control(_ c: Computer, take: Bool, agent: String?) async throws {
    struct Body: Encodable { var take: Bool; var agent: String? }
    let updated: Computer = try await store.fetch { try await $0.post("/api/computers/\(c.id)/control", Body(take: take, agent: agent)) }
    if let i = store.computers.firstIndex(where: { $0.id == updated.id }) { store.computers[i] = updated }
  }
}
