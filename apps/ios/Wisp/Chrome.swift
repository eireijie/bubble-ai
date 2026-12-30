import SwiftUI

// The shared pieces every screen is built from: glass circle buttons, the pill header, grouped cards,
// sheet headers, and the overlapped ghosts a team shows. They follow the approved design (Main, Chat,
// Settings), so later screens only compose them.

/** A round glass button's face: a line icon in a circle (52pt in the design). Use it as a Button or Menu label. */
struct CircleLabel: View {
  var symbol: String
  var size: CGFloat = 44
  var weight: Font.Weight = .medium
  var tint: Color = Palette.text
  /** false for a Menu's label at the top of the home: interactive glass takes the first tap for itself */
  var interactive = true

  var body: some View {
    Image(systemName: symbol)
      .font(.system(size: size * 0.38, weight: weight))
      .foregroundStyle(tint)
      .frame(width: size, height: size)
      .glassCircle(interactive: interactive)
      .contentShape(Circle())
  }
}

extension View {
  /** Liquid Glass in a circle (a solid control with a hairline before iOS 26). Inside a plain Button pass interactive: false, or the glass takes the tap. */
  @ViewBuilder func glassCircle(interactive: Bool = true) -> some View {
    if #available(iOS 26, *) {
      self.glassEffect(interactive ? .regular.interactive() : .regular, in: .circle)
    } else {
      self.background(Circle().fill(Palette.control)).overlay(Circle().strokeBorder(Palette.hairline))
    }
  }

  /**
   * The nearly clear Liquid Glass of the home's initials and + (round 11): Apple's clear glass on
   * iOS 26, else a thin blur with a bright rim, brighter at the top left and bottom right, and a soft shadow.
   * Not interactive, so a Button or Menu around it gets the first tap.
   */
  @ViewBuilder func clearGlassCircle() -> some View {
    if #available(iOS 26, *) {
      self.glassEffect(.clear, in: .circle)
    } else {
      self.background(.ultraThinMaterial, in: Circle())
        .overlay(Circle().strokeBorder(LinearGradient(stops: [
          .init(color: .white.opacity(0.9), location: 0), .init(color: .white.opacity(0.15), location: 0.3),
          .init(color: .white.opacity(0), location: 0.5), .init(color: .white.opacity(0.12), location: 0.7),
          .init(color: .white.opacity(0.6), location: 1),
        ], startPoint: .topLeading, endPoint: .bottomTrailing), lineWidth: 1))
        .shadow(color: .black.opacity(0.22), radius: 8, y: 6)
    }
  }

  /** The light surface a pill (name, tab bar) sits on. */
  // inside a Button pass interactive: false: interactive glass takes the first tap for itself, so the button needed two
  @ViewBuilder func glassPill(interactive: Bool = true) -> some View {
    if #available(iOS 26, *) {
      self.glassEffect(interactive ? .regular.interactive() : .regular, in: .capsule)
    } else {
      self.background(Capsule().fill(Palette.control)).overlay(Capsule().strokeBorder(Palette.hairline))
    }
  }
}

/** A glass circle button with a line icon. */
struct CircleButton: View {
  var symbol: String
  var label: String
  var size: CGFloat = 44
  var id: String? = nil
  var tint: Color = Palette.text
  var action: () -> Void

  var body: some View {
    Button(action: action) { CircleLabel(symbol: symbol, size: size, tint: tint) }
      .buttonStyle(.press)
      .accessibilityLabel(label)
      .accessibilityIdentifier(id ?? "")
  }
}

/** Your picture (or initials) in a glass circle: opens settings. */
struct ProfileCircle: View {
  @Environment(Store.self) private var store
  var size: CGFloat = 44
  /** false inside a navigation bar, which already draws its buttons on glass */
  var glass = true

  private var initials: String {
    let name = store.me?.preferredName ?? store.me?.name ?? ""
    let letters = name.split(separator: " ").prefix(2).compactMap { $0.first }
    return letters.isEmpty ? "?" : String(letters).uppercased()
  }

  @ViewBuilder private var face: some View {
    if let id = LookPhoto.fileId(store.me?.photo) {
      LookPhoto(id: id, size: size)
    } else {
      Text(initials)
        .font(.system(size: size * 0.31, weight: .semibold))
        .foregroundStyle(Palette.muted)
        .frame(width: size, height: size)
    }
  }

  var body: some View {
    Group {
      if glass { face.glassCircle() } else { face }
    }
    .contentShape(Circle())
    .accessibilityLabel("Your profile")
  }
}

/** The top of a page that has no navigation bar: a 44pt circle on each side, an optional centered pill or title between. */
struct TopBar<Leading: View, Center: View, Trailing: View>: View {
  /** room kept clear of the center on each side (wider when the trailing side has two things) */
  var inset: CGFloat = 64
  @ViewBuilder var leading: Leading
  @ViewBuilder var center: Center
  @ViewBuilder var trailing: Trailing

  var body: some View {
    ZStack {
      // centred on the screen: the same room kept clear on both sides, however many buttons the right side holds
      center.padding(.horizontal, inset).frame(maxWidth: .infinity)
      HStack { leading; Spacer(minLength: 0); trailing }
    }
    .padding(.horizontal, 18)
    .padding(.top, 8)
    .padding(.bottom, 8)
  }
}

/**
 * What sits behind a chat's top bar: a blur of the page that fades out at its bottom edge, so
 * messages scrolled up under it soften instead of running through the name.
 */
struct HeaderBackdrop: View {
  @Environment(\.hasWall) private var hasWall
  var body: some View {
    ZStack {
      Rectangle().fill(.ultraThinMaterial)
      // over a chat's background, a soft frost of it rather than a grey band
      if !hasWall { Palette.ground.opacity(0.72) }
    }
    .mask(LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.72), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
    .padding(.bottom, -16)
    .ignoresSafeArea(edges: .top)
    .allowsHitTesting(false)
  }
}

/** The name in the middle of a chat's top bar: the ghost and the name on a glass pill. */
struct NamePill<Icon: View>: View {
  var title: String
  @ViewBuilder var icon: Icon

  var body: some View {
    HStack(spacing: 10) {
      icon
      Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
    }
    .padding(.leading, 12).padding(.trailing, 18)
    .frame(height: 44)
    .glassPill(interactive: false)
    .contentShape(Capsule())
  }
}

/** The top of a sheet: a close circle on the left and a title in the middle. */
struct SheetHeader: View {
  var title: String = ""
  var close: () -> Void

  var body: some View {
    ZStack {
      Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
      HStack {
        CircleButton(symbol: "xmark", label: "Close", action: close)
        Spacer()
      }
    }
    .padding(.horizontal, 18)
    .padding(.top, 16)
    .padding(.bottom, 8)
  }
}

/** A grouped card of rows with hairlines between them, 12pt corners and a 1px border. */
struct CardGroup<Content: View>: View {
  @ViewBuilder var content: Content

  var body: some View {
    VStack(spacing: 0) {
      Group(subviews: content) { subviews in
        ForEach(subviews.indices, id: \.self) { i in
          if i > 0 { Rectangle().fill(Palette.separator).frame(height: 1).padding(.leading, 14) }
          subviews[i]
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .clipShape(RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
  }
}

/** A row's face for a CardGroup: icon, title (and a smaller line under it), a value, and a chevron. */
struct RowLabel<Leading: View>: View {
  var title: String
  var subtitle: String? = nil
  var value: String? = nil
  var chevron = true
  var tint: Color = Palette.text
  @ViewBuilder var leading: Leading

  var body: some View {
    HStack(spacing: 12) {
      leading
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.system(size: 15)).foregroundStyle(tint)
        if let subtitle { Text(subtitle).font(.system(size: 13)).foregroundStyle(Palette.faint) }
      }
      Spacer(minLength: 8)
      if let value { Text(value).font(.system(size: 15)).foregroundStyle(Palette.faint).lineLimit(1) }
      if chevron { Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint) }
    }
    .padding(.horizontal, 14)
    .frame(minHeight: subtitle == nil ? 48 : 56)
    .contentShape(Rectangle())
  }
}

extension RowLabel where Leading == EmptyView {
  init(title: String, subtitle: String? = nil, value: String? = nil, chevron: Bool = true, tint: Color = Palette.text) {
    self.init(title: title, subtitle: subtitle, value: value, chevron: chevron, tint: tint) { EmptyView() }
  }
}

/** A small grey caption over a card. */
struct CardCaption: View {
  var text: String
  init(_ text: String) { self.text = text }
  var body: some View {
    Text(text).font(.system(size: 13)).foregroundStyle(Palette.faint).padding(.horizontal, 18).frame(maxWidth: .infinity, alignment: .leading)
  }
}

/** Where each face sits in a team's picture, and how big, as parts of the whole (the desktop's TeamPicture). */
enum TeamPictureLayout {
  static func places(_ count: Int) -> (d: CGFloat, at: [CGPoint]) {
    switch count {
    case 2: (0.66, [CGPoint(x: 0, y: 0), CGPoint(x: 0.34, y: 0.34)])
    case 3: (0.56, [CGPoint(x: 0.22, y: 0), CGPoint(x: 0, y: 0.42), CGPoint(x: 0.44, y: 0.42)])
    default: (0.54, [CGPoint(x: 0, y: 0), CGPoint(x: 0.46, y: 0), CGPoint(x: 0, y: 0.46), CGPoint(x: 0.46, y: 0.46)])
    }
  }

  /** You are shown only when that fills the square, and then you go first; four faces at most. */
  static func faces(agents: Int, youAreIn: Bool) -> (you: Bool, agents: Int) {
    let you = youAreIn && agents + 1 >= 4
    return (you, min(agents, you ? 3 : 4))
  }
}

/**
 * A team: its chosen image, else its members' bubbles overlapping, each one behind cut away around
 * the ones in front so there's a clear gap on any background (a single agent is one bubble). It never
 * moves: what a team is doing is said in words.
 */
struct TeamGhosts: View {
  @Environment(Store.self) private var store
  var agents: [Agent]
  /** unused now that a team with nobody on it shows a plain icon; kept so callers compile */
  var seed: String
  var size: CGFloat = 32
  var iconFileId: String? = nil
  /** you're a member: your face joins a full square */
  var youAreIn = false
  @State private var failedIcon: String?
  @State private var loadedIcon: (id: String, image: UIImage)?
  private static var loaded: [String: UIImage] = [:]

  var body: some View {
    Group {
      if let iconFileId, failedIcon != iconFileId { icon(iconFileId) }
      else if agents.count >= 2 { overlapped }
      else if let agent = agents.first { face(agent, size) }
      else {
        Image(systemName: "person.2.fill").font(.system(size: size * 0.4)).foregroundStyle(Palette.muted)
          .frame(width: size, height: size).background(Palette.faint.opacity(0.18), in: Circle())
      }
    }
    .frame(width: size * 1.14, height: size, alignment: .topLeading)
    .accessibilityHidden(true)
  }

  private var overlapped: some View {
    let shown = TeamPictureLayout.faces(agents: agents.count, youAreIn: youAreIn && store.me != nil)
    let count = shown.agents + (shown.you ? 1 : 0)
    let layout = TeamPictureLayout.places(count)
    let d = layout.d * size
    let gap = max(1.2, size * 0.03)
    return ZStack(alignment: .topLeading) {
      ForEach(0..<count, id: \.self) { i in
        Group {
          if shown.you && i == 0 { ProfileInitials(size: d) }
          else { face(agents[i - (shown.you ? 1 : 0)], d) }
        }
        .mask {
          // a hole a little bigger than each face drawn after this one
          Canvas { context, box in
            var keep = Path(CGRect(x: -d, y: -d, width: box.width + d * 2, height: box.height + d * 2))
            let at = layout.at[i]
            for later in layout.at.dropFirst(i + 1) {
              let hole = CGRect(x: (later.x - at.x) * size, y: (later.y - at.y) * size, width: d, height: d).insetBy(dx: -gap, dy: -gap)
              keep = keep.subtracting(Path(ellipseIn: hole))
            }
            context.fill(keep, with: .color(.black))
          }
        }
        .offset(x: layout.at[i].x * size, y: layout.at[i].y * size)
      }
    }
    .frame(width: size, height: size, alignment: .topLeading)
  }

  @ViewBuilder private func face(_ agent: Agent, _ d: CGFloat) -> some View {
    let current = store.agent(agent.id) ?? agent
    if ChatLine.away(current, store: store) { AwayBubble(agent: current, size: d) }
    else { GhostView(look: current.settings?.appearance, seed: current.handle, size: d, animate: false) }
  }

  private func icon(_ id: String) -> some View {
    let image = Self.loaded[id] ?? (loadedIcon?.id == id ? loadedIcon?.image : nil)
    return Group {
      if let image { Image(uiImage: image).resizable().scaledToFill() }
      else { Palette.faint.opacity(0.2) }
    }
    .frame(width: size, height: size)
    .clipShape(Circle())
    .task(id: id) {
      guard Self.loaded[id] == nil else { return }
      do {
        let url = try await store.localFile(id, name: "team-icon")
        guard let picture = await Picture.load(url, maxPixelSize: 512) else { failedIcon = id; return }
        Self.loaded[id] = picture
        loadedIcon = (id, picture)
      } catch is CancellationError {
      } catch { failedIcon = id }
    }
  }
}

/** One agent's ghost at the size a chat row uses. */
struct SoloGhost: View {
  var agent: Agent
  var size: CGFloat = 32
  var body: some View {
    AgentAvatar(agent: agent, size: size, showStatus: false)
      .frame(width: size * 1.14, height: size, alignment: .leading)
  }
}

extension UINavigationController: @retroactive UIGestureRecognizerDelegate {
  override open func viewDidLoad() {
    super.viewDidLoad()
    // screens with their own top bar hide the system one; the swipe back should still work
    interactivePopGestureRecognizer?.delegate = self
    // iOS 26: a swipe right from anywhere on the screen goes back, the last screen following the
    // finger (round 11, board 10). Earlier versions keep the swipe from the edge.
    if #available(iOS 26, *) { interactiveContentPopGestureRecognizer?.delegate = self }
  }

  public func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    // never while a push or pop is still animating: a swipe back started mid-transition leaves the
    // navigation controller stuck between screens, frozen until the app is killed
    viewControllers.count > 1 && !BackSwipe.paused && transitionCoordinator == nil
  }
}

/** While a chat's agent panel is open a swipe right closes the panel, so the swipe back waits. */
@MainActor enum BackSwipe {
  static var paused = false
}

/** Dots that pulse while an agent works. */
struct WorkingDots: View {
  var color: Color = Palette.statusWorking
  @State private var on = false
  @ReduceMotion private var reduceMotion

  var body: some View {
    HStack(spacing: 3) {
      ForEach(0..<3, id: \.self) { i in
        Circle().fill(color).frame(width: 5, height: 5)
          .opacity(reduceMotion ? 0.8 : on ? 1 : 0.3)
          .animation(reduceMotion ? nil : .easeInOut(duration: 0.6).repeatForever().delay(Double(i) * 0.2), value: on)
      }
    }
    .onAppear { on = true }
    .accessibilityHidden(true)
  }
}
