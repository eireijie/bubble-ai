import SwiftUI

/** The blue that says something needs you, on your initials and the tab bar. */
enum ChatDot {
  static let blue = Color(hex: 0x0A84FF)
}

/** Connected apps (on, and signed in when they need it) that Bubble AI carries a logo for, newest first. */
enum ConnectedLogos {
  static func of(_ connectors: [AppConnector], max: Int = 3) -> [BundledLogo] {
    var out: [BundledLogo] = []
    for c in connectors.reversed() where c.enabled != false && !c.needsSignIn {
      if let l = BrandLogos.find(c.catalogId, c.name), !out.contains(l) { out.append(l) }
      if out.count >= max { break }
    }
    return out
  }
}

/** Up to three connected logos: small white rounded squares overlapping a little (the web's LogoStack). */
struct LogoStack: View {
  var logos: [BundledLogo]
  var size: CGFloat = 20
  var body: some View {
    HStack(spacing: -5) {
      ForEach(logos, id: \.self) { l in
        SVGShape(box: CGRect(x: 0, y: 0, width: 24, height: 24), commands: l.path)
          .fill(BrandLogos.isDark(l.hex) ? Color(hex: 0x111111) : ChatWall.color("#" + l.hex))
          .frame(width: size * 0.6, height: size * 0.6)
          .frame(width: size, height: size)
          .background(Color.white, in: RoundedRectangle(cornerRadius: (size * 0.3).rounded(), style: .continuous))
          .overlay(RoundedRectangle(cornerRadius: (size * 0.3).rounded(), style: .continuous).stroke(Color(light: 0xE4E4E8, dark: 0x2B2B2B), lineWidth: 1.5))
      }
    }
    .accessibilityHidden(true)
  }
}

/** A plain line icon on the same white square as a logo's (skills, items, things on your computers). */
struct LineTile: View {
  var symbol: String
  var size: CGFloat = 42
  var body: some View {
    Image(systemName: symbol)
      .font(.system(size: size * 0.43, weight: .regular))
      .foregroundStyle(Palette.text)
      .frame(width: size, height: size)
      .background(Color(light: 0xFFFFFF, dark: 0x2D2D2D), in: RoundedRectangle(cornerRadius: size * 0.27, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: size * 0.27, style: .continuous).strokeBorder(Color(light: 0x000000, lightAlpha: 0.08, dark: 0xFFFFFF, darkAlpha: 0.09)))
      .accessibilityHidden(true)
  }
}

extension View {
  /**
   * Every custom menu and pop-up's one surface (web round 6): translucent glass with a blur, a thin
   * light rim and a soft shadow, in the app's colours for light and dark. Menus open and close
   * instantly; only the bubbles move.
   */
  func popGlass(radius: CGFloat = 15) -> some View {
    let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
    return self
      .background(Color(light: 0xFAFAFC, lightAlpha: 0.74, dark: 0x242424, darkAlpha: 0.76), in: shape)
      .background(.ultraThinMaterial, in: shape)
      .overlay(shape.strokeBorder(Color(light: 0xFFFFFF, lightAlpha: 0.8, dark: 0xFFFFFF, darkAlpha: 0.14)))
      .shadow(color: .black.opacity(0.18), radius: 16, y: 8)
  }
}

/** The one line under a chat's name, and how it reads (the desktop's chat list words each state the same way). */
struct ChatLine: Equatable {
  enum Tone: Equatable { case working, needs, quiet, done, said }
  var text: String
  var tone: Tone

  /** Can't be reached or can't work at all: its bubble goes grey and sad. A paused session isn't this: it can go on. */
  @MainActor static func away(_ agent: Agent, store: Store) -> Bool {
    store.isOffline(agent) || store.computers.contains { $0.id == agent.computerId && $0.paused == true }
  }

  /** What an agent is doing now comes first, then what stops it, then what waits on you, then what was said. */
  @MainActor static func of(_ entry: ChatEntry, store: Store) -> ChatLine {
    let channel = entry.channel.flatMap { c in store.channels.first { $0.id == c.id } } ?? entry.channel
    let agent: Agent? = if case .agent(let a) = entry.kind { store.agent(a.id) ?? a } else { nil }
    if let agent {
      // joined from outside: there is no computer of yours to reach it on
      let outside = HarnessChoice.all.first { $0.id == agent.harness }?.protocolName == "mcp"
      if away(agent, store: store) && !outside { return ChatLine(text: "Can't be reached", tone: .quiet) }
      let mine = store.work.of(agent.id)
      let running = mine.first { $0.working && $0.channelId == channel?.id } ?? mine.first(where: \.working)
      if agent.status == .busy || running != nil {
        let doing = store.activity[agent.id].flatMap { $0 == "started" ? nil : $0 }
        return ChatLine(text: running?.line ?? ActivityText.line(doing), tone: .working)
      }
      if let paused = mine.first(where: { $0.paused && $0.channelId == channel?.id }) { return ChatLine(text: paused.line, tone: .needs) }
      if agent.needsSignIn, let signIn = agent.signIn {
        return ChatLine(text: "Needs sign-in · \(HarnessChoice.label(signIn.harness)) on \(signIn.where_)", tone: .needs)
      }
    } else if let id = channel?.id, let working = store.activityChannel.lazy.compactMap({ agentId, ch in ch == id ? store.agent(agentId) : nil }).first(where: { $0.status == .busy }) {
      return ChatLine(text: "\(working.name) is working", tone: .working)
    }
    if store.role != "guest", let id = channel?.id, let waiting = store.pendingApprovals.first(where: { $0.channelId == id }) {
      let who = entry.isTeam ? store.agent(waiting.agentId).map { " · \($0.name)" } ?? "" : ""
      return ChatLine(text: "Needs approval" + who, tone: .needs)
    }
    let said = ChatRow.line(entry, store: store)
    if let channel, case .done = Loops.listLine(channel) { return ChatLine(text: said, tone: .done) }
    return ChatLine(text: said, tone: .said)
  }

  /** Something new in one of this agent's sessions: its row reads as unread too. */
  @MainActor static func newSessions(_ entry: ChatEntry, store: Store) -> [AgentSession] {
    guard case .agent(let a) = entry.kind else { return [] }
    return store.work.of(a.id).filter { $0.unread == true }
  }
}

/** An agent that can't be reached: its own shape, grey, with the sad face, completely still. */
struct AwayBubble: View {
  var agent: Agent
  var size: CGFloat
  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    let look = agent.settings?.appearance
    if let photo = LookPhoto.fileId(look?.photo) {
      LookPhoto(id: photo, size: size, dim: true).saturation(0)
    } else {
      // the bubble's own painter, held on one frame: nothing here ever moves
      let overflow = max(8, size * 0.3)
      let dark = colorScheme == .dark
      let shape = BubbleForm(look)
      Canvas { context, _ in
        var context = context
        context.translateBy(x: overflow, y: overflow)
        // facing you, or the sad eyes are too far round to read
        var frame = BubbleFrame.still(.front)
        frame.expr = .still(.sad)
        BubblePainter(shape: shape, color: "#8a8a8a", mood: .awake, size: size, dark: dark, frame: frame, ground: Palette.ground).draw(context)
      }
      .frame(width: size + overflow * 2, height: size + overflow * 2)
      .saturation(0)
      .frame(width: size, height: size)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
    }
  }
}

/** A pin has nothing behind it: a soft grey square shows only while a finger is on it. */
struct PinPress: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(configuration.isPressed ? Kit.card : .clear))
      .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
  }
}

/** A pinned agent or team: a big picture and its name. New things: a blue dot on its edge and a bold name. */
struct PinTile: View {
  @Environment(Store.self) private var store
  var entry: ChatEntry
  /** unread messages, or marked unread by you */
  var marked: Bool
  var needs: Bool
  var open: () -> Void
  var hold: (CGRect) -> Void

  /** the picture: 94pt, or what its column holds on a narrow screen */
  var size: CGFloat = largest

  static let largest: CGFloat = 94
  static let dot: CGFloat = 14
  static func size(column: CGFloat) -> CGFloat { column > 0 ? min(largest, column - 8) : largest }
  /** how far in from the top right corner the dot sits, so its middle is on the bubble's round edge */
  static func dotInset(_ size: CGFloat) -> CGFloat { size / 2 * (1 - 0.7071) - dot / 2 }

  var body: some View {
    let unread = marked || !ChatLine.newSessions(entry, store: store).isEmpty
    let away: Bool = if case .agent(let a) = entry.kind { ChatLine.away(store.agent(a.id) ?? a, store: store) } else { false }
    // a bubble waiting on your OK wears its own dot in that corner: not two on top of each other
    let waiting: Bool = if case .agent(let a) = entry.kind { store.mood(for: store.agent(a.id) ?? a) == .waiting } else { false }
    Button(action: open) {
      VStack(spacing: 9) {
        ChatAvatar(entry: entry, size: size)
          .overlay(alignment: .topTrailing) {
            if (unread || needs) && !waiting {
              Circle().fill(ChatDot.blue).frame(width: Self.dot, height: Self.dot)
                .background(Circle().fill(Palette.ground).padding(-2))
                .offset(x: -Self.dotInset(size), y: Self.dotInset(size))
            }
          }
        Text(entry.name).font(.system(size: 15, weight: unread || needs ? .semibold : .regular))
          .foregroundStyle(unread || needs ? Palette.text : Palette.muted).lineLimit(1)
      }
      .padding(.horizontal, 4).padding(.vertical, 4)
      .frame(maxWidth: .infinity)
    }
    .buttonStyle(PinPress())
    .liftOnHold(hold)
    .accessibilityLabel("\(entry.name), pinned\(unread ? ", unread" : "")\(needs ? ", needs you" : "")\(away ? ", can't be reached" : "")")
    .accessibilityIdentifier("pin")
  }
}

/** The line under a row's name: its own view, so an agent's steps redraw it alone. */
struct ChatRowLine: View {
  @Environment(Store.self) private var store
  var entry: ChatEntry
  var unread: Bool

  var body: some View {
    let line = ChatLine.of(entry, store: store)
    let new = unread || !ChatLine.newSessions(entry, store: store).isEmpty
    switch line.tone {
    case .working: words(line.text, Palette.accent)
    case .needs: words(line.text, Palette.statusNeedsText, lines: 2)
    case .quiet: words(line.text, Palette.faint)
    case .done:
      HStack(alignment: .firstTextBaseline, spacing: 5) {
        Image(systemName: "checkmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(Palette.statusOnline).accessibilityLabel("Done")
        said(line.text, new)
      }
    case .said: said(line.text, new)
    }
  }

  private func words(_ text: String, _ color: Color, lines: Int = 1) -> some View {
    Text(text).font(.system(size: 15)).foregroundStyle(color).lineLimit(lines)
  }
  private func said(_ text: String, _ new: Bool) -> some View {
    Text(ChatRow.mentioned(text)).font(.system(size: 15)).foregroundStyle(new ? Palette.text : Palette.muted).lineLimit(1)
  }
}

/** A row's end: how many new messages, or a dot when there's something new or waiting but no count. */
struct ChatRowMark: View {
  @Environment(Store.self) private var store
  var entry: ChatEntry
  var unread: Bool
  var needs: Bool

  var body: some View {
    if entry.badge > 0 {
      KitCount(entry.badge).accessibilityLabel("\(entry.badge) new")
    } else if needs || unread || !ChatLine.newSessions(entry, store: store).isEmpty {
      Circle().fill(Palette.accent).frame(width: 10, height: 10).padding(.horizontal, 6)
        .accessibilityLabel(needs ? "Needs you" : "Unread")
    }
  }
}

/** "3 working" at the top of Chats, only while something works. Its own view: a step doesn't redraw the list. */
struct WorkingPill: View {
  @Environment(Store.self) private var store
  var open: () -> Void

  var body: some View {
    let n = store.work.working.count
    if n > 0 {
      Button(action: open) {
        HStack(spacing: 8) {
          Circle().fill(Palette.accent).frame(width: 8, height: 8)
          Text("\(n) working").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text).monospacedDigit().lineLimit(1)
        }
        .padding(.horizontal, 16).frame(height: 44)
        .glassPill(interactive: false)
        .contentShape(Capsule())
      }
      .buttonStyle(.press)
      .accessibilityIdentifier("home-working")
    }
  }
}

/** Pages Chats opens by value. */
enum HomePage: Hashable { case working }
