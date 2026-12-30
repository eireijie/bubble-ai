import SwiftUI
import UIKit

/** Whether a chat is scrolled up away from its end. Its own object, so a change redraws the button and not the chat. */
@MainActor @Observable final class ScrolledAway {
  var away = false
  /** how far from the end of what's built it last was; not watched by any view */
  @ObservationIgnored var band = ChatScroll.Band.near
}

/** The ↓ over the bottom of a chat that's scrolled up. */
struct JumpButton: View {
  var scrolled: ScrolledAway
  var hidden: Bool
  var action: () -> Void

  var body: some View {
    ZStack {
      if scrolled.away && !hidden {
        Button(action: action) {
          Image(systemName: "chevron.down").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
            // not interactive glass: inside a Button that glass takes the tap for itself and the jump never ran
            .frame(width: 38, height: 38).glassCircle(interactive: false)
            // the whole circle is the button: without this a tap off the chevron's own strokes did nothing
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Jump to the newest message")
        .accessibilityIdentifier("chat-jump")
        .padding(.bottom, 6)
        .transition(.opacity)
      }
    }
    // only the button fades; the animation is scoped to it, so it never reaches the list
    .animation(.easeOut(duration: 0.15), value: scrolled.away)
  }
}

/**
 * The messages of a chat or thread that are built into views: the newest few screens, then the few screens around
 * where you're reading.
 *
 * The list is a plain stack, not a lazy one. A LazyVStack under `.defaultScrollAnchor(.bottom)` guesses the
 * heights of the rows it hasn't built, and with rows as uneven as these SwiftUI could go on re-guessing without
 * end (LazySubviewPlacements / PositionState.mainID in the 0x8BADF00D reports): the app stuck at full CPU when
 * the keyboard came up, on scrolling, or when the app went to the background. A plain stack knows every height,
 * but measures every row it holds each time (several times over when the app is left), so what it holds is bounded:
 * by the length of the text, not only the number of messages, and at both ends. However long the chat is and
 * however far back you read, at most `most` pages are built.
 */
struct MessageWindow: Equatable {
  /** a page is this many messages… */
  static let page = 30
  /** …or fewer that are this long together (UTF-8 bytes, `weight`): several screens of text */
  static let pageWeight = 8_000
  /** at most this many pages are built. You read within a screen of one end of them, so what goes is far off screen */
  static let most = 3

  /**
   * When the oldest built one was written, once something is being read; nil: the newest page, moving along
   * with new ones. A time rather than an id, so deleting that message doesn't lose the place.
   */
  private(set) var since: String?
  /** When the newest built one was written, far up in a chat; nil: built down to the end. */
  private(set) var until: String?

  /** Built down to the newest message: only then does the end of the list mean the end of the chat. */
  var reachesEnd: Bool { until == nil }

  // MARK: what's built

  /**
   * Where the built messages start in `list` (oldest first). Never further back than a window can reach while it moves,
   * whatever `since` says: coming back to a chat that got eighty long replies meanwhile builds the newest of them, not
   * all of them at once.
   */
  func start(_ list: [Message]) -> Int {
    let end = end(list)
    guard let since, let i = list.firstIndex(where: { $0.createdAt >= since }) else { return Self.back(from: end, in: list) }
    return max(min(i, end), (0..<Self.most + 2).reduce(end) { i, _ in Self.back(from: i, in: list) })
  }

  /** Where they end: one past the last built one. */
  func end(_ list: [Message]) -> Int {
    guard let until, let i = list.lastIndex(where: { $0.createdAt <= until }) else { return list.count }
    return i + 1
  }

  func range(_ list: [Message]) -> Range<Int> { start(list)..<end(list) }

  /** How many of `list` are built. */
  func built(_ list: [Message]) -> Int { range(list).count }

  // MARK: moving it

  /** Keeps what's built now built, whatever is added after it (or before it). */
  mutating func pin(_ list: [Message]) { if since == nil, !list.isEmpty { since = list[min(start(list), list.count - 1)].createdAt } }

  /** Builds a page more before the oldest built one. What's too far below then goes with `trimLater`, a moment later. */
  mutating func grow(_ list: [Message]) {
    if !list.isEmpty { since = list[Self.back(from: start(list), in: list)].createdAt }
  }

  /** Lets go of what's too far below the start of what's built. */
  mutating func trimLater(_ list: [Message]) {
    let furthest = (0..<Self.most).reduce(start(list)) { i, _ in Self.forward(from: i, in: list) }
    if furthest > 0 && furthest < end(list) { until = list[furthest - 1].createdAt }
  }

  /** Builds a page more after the newest built one. What's too far above then goes with `trimEarlier`, a moment later. */
  mutating func growLater(_ list: [Message]) {
    guard !reachesEnd else { return }
    let end = Self.forward(from: end(list), in: list)
    until = end < list.count ? list[end - 1].createdAt : nil
  }

  /** The oldest messages it should hold, counting back from the end of what's built. */
  private func earliest(_ list: [Message]) -> Int {
    (0..<Self.most).reduce(end(list)) { i, _ in Self.back(from: i, in: list) }
  }

  /** More is built above than it should hold. */
  func holdsTooMuch(_ list: [Message]) -> Bool { start(list) < earliest(list) }

  /** Lets go of what's too far above the end of what's built. */
  mutating func trimEarlier(_ list: [Message]) {
    let i = earliest(list)
    if i < list.count && i > start(list) { since = list[i].createdAt }
  }

  /** A message that's in `list` but not built. */
  func isMissing(_ id: String, in list: [Message]) -> Bool {
    list.firstIndex { $0.id == id }.map { !range(list).contains($0) } ?? false
  }

  /** Builds a message that isn't, with a page before it and two after. */
  mutating func reveal(_ id: String, in list: [Message]) {
    guard isMissing(id, in: list), let i = list.firstIndex(where: { $0.id == id }) else { return }
    let end = Self.forward(from: Self.forward(from: i, in: list), in: list)
    since = list[Self.back(from: i, in: list)].createdAt
    until = end < list.count ? list[end - 1].createdAt : nil
  }

  /** What it was built around isn't in the list any more (reloaded with only newer messages): the newest page again. */
  mutating func fit(_ list: [Message]) {
    if let until, let first = list.first, first.createdAt > until { release() }
  }

  mutating func release() {
    since = nil
    until = nil
  }

  // MARK: pages

  /**
   * What a message costs to build, roughly: its text, and something for the row itself and what it shows. Only what it
   * shows: an agent's reply has a part for every tool it called, all behind one "Ran 40 tools" line, and counting them
   * made pages of a few short rows, less than a screen, which the window then moved back and forth over without end.
   */
  static func weight(_ m: Message) -> Int {
    let pointed = m.pointed
    return m.parts.reduce(100 + min(m.body.utf8.count, MarkdownText.mostShown)) { total, part in
      switch part {
      case .toolCall, .other, .closed, .summary: total
      // what was pointed at is tiles, three across; its pictures aren't shown again as files
      case .screen(let picks): total + 200 * ((picks.count + 2) / 3)
      case .file(let id, _): MessagePicks.isPicture(id, of: pointed) ? total : total + 200
      default: total + 200
      }
    }
  }

  /** Where the page that ends just before `end` starts. Always at least one message, if there is one. */
  static func back(from end: Int, in list: [Message]) -> Int {
    var i = min(end, list.count), total = 0, count = 0
    while i > 0 && count < page && total < pageWeight { i -= 1; count += 1; total += weight(list[i]) }
    return i
  }

  /** Where the page that starts at `start` ends (one past its last message). */
  static func forward(from start: Int, in list: [Message]) -> Int {
    var i = max(0, start), total = 0, count = 0
    while i < list.count && count < page && total < pageWeight { total += weight(list[i]); i += 1; count += 1 }
    return i
  }
}

private struct KeepsPlaceKey: EnvironmentKey { nonisolated(unsafe) static let defaultValue: (@MainActor () -> Void)? = nil }
extension EnvironmentValues {
  /** For a row about to open further (Show more): what's on screen stays, even at the end of the chat. */
  var keepsPlace: (@MainActor () -> Void)? {
    get { self[KeepsPlaceKey.self] }
    set { self[KeepsPlaceKey.self] = newValue }
  }
}

extension View {
  /**
   * A chat's scroll view over its window of built messages: opens at the end, sticks to it while it's the end of the
   * chat, and moves the window along as a scroll nears either end of what's built, once the chat has `settled`: a page
   * more there, while what's far off at the other end goes.
   */
  func readsMessages(_ window: Binding<MessageWindow>, list: [Message], place: PlaceKeeper, when settled: Bool) -> some View {
    modifier(WindowMover(window: window, list: list, place: place, settled: settled))
  }
}

private struct WindowMover: ViewModifier {
  @Binding var window: MessageWindow
  var list: [Message]
  var place: PlaceKeeper
  var settled: Bool

  private struct Near: Equatable {
    var top = false
    var bottom = false
  }

  func body(content: Content) -> some View {
    content
      .environment(\.keepsPlace) { place.hold(moving: false) }
      // each role by name: `.defaultScrollAnchor(.bottom)` for all of them overrides the one for size changes below
      .defaultScrollAnchor(.bottom, for: .initialOffset)
      .defaultScrollAnchor(.bottom, for: .alignment)
      // PlaceKeeper alone moves the offset when the content changes size. Told `.bottom` here, iOS 27 moves it too
      // (iOS 26 only at the end) and the two add up. Never a value that depends on where the scroll is: changing the
      // anchor lays the list out again, which moves the scroll, which changes the anchor, without end.
      .defaultScrollAnchor(.top, for: .sizeChanges)
      .onChange(of: window.reachesEnd, initial: true) { _, reaches in place.sticks = reaches }
      .onChange(of: list.first?.id) { window.fit(list) }
      // a finger on the list: the window may move for it again, and what's already near an end won't say so by changing
      .onScrollPhaseChange { _, phase in if phase == .interacting && settled { place.touched($window, list) } }
      .onScrollGeometryChange(for: Near.self) { g in
        guard settled else { return Near() }
        // about a screen ahead, so there's always something to scroll into
        let screen = g.containerSize.height
        return Near(top: g.contentOffset.y + g.contentInsets.top < screen, bottom: ChatScroll.distance(g) < screen)
      } action: { _, near in
        if near.top && window.start(list) > 0 { place.earlier($window, list) }
        else if near.bottom && !window.reachesEnd { place.later($window, list) }
      }
  }
}

/**
 * Keeps what's on screen where it is when the content changes size, which SwiftUI does differently from one iOS to
 * the next. All of it happens as UIKit sets the new size, in the same layout pass, so nothing jumps and a fling
 * carries on:
 * - rows added above, or taken away there (`hold` just before the change): the scroll moves by as much;
 * - at the end of the chat, whatever grows (a new message, a reply being written, a picture that loads): it stays at
 *   the end, unless a finger is on it.
 */
@MainActor final class PlaceKeeper {
  fileprivate weak var scroll: UIScrollView? { didSet { if scroll !== oldValue { observe() } } }
  /** the end of the list is the end of the chat, so stay there */
  fileprivate var sticks = true

  /** What to do at the next change of the content's height. One at a time; it acts once. */
  private struct Hold {
    var id: Int
    var moving: Bool
    var then: (@MainActor () -> Void)?
  }
  private var held: Hold?
  private var holds = 0
  private var watch: NSKeyValueObservation?

  private func observe() {
    watch?.invalidate()
    watch = nil
    guard let scroll else { return }
    // as it was just before the change: with less content, UIKit pulls the offset in as it sets the new size
    var height = scroll.contentSize.height, offset = scroll.contentOffset.y, atEnd = false
    watch = scroll.observe(\.contentSize, options: .prior) { [weak self] scroll, change in
      MainActor.assumeIsolated {
        if change.isPrior {
          height = scroll.contentSize.height
          offset = scroll.contentOffset.y
          atEnd = Self.end(of: scroll) - offset <= ChatScroll.StreamFollow.atEnd
          return
        }
        // UIKit reports contentSize on every layout, changed or not
        let added = scroll.contentSize.height - height
        guard let self, added != 0 else { return }
        if let hold = self.held {
          self.held = nil
          if hold.moving { scroll.contentOffset.y = offset + added }
          if let then = hold.then { Task { @MainActor in then() } }
        } else if atEnd && self.sticks && !scroll.isTracking && !scroll.isDecelerating {
          scroll.contentOffset.y = Self.end(of: scroll)
        }
      }
    }
  }

  /** The offset at the very end of the content. */
  private static func end(of scroll: UIScrollView) -> CGFloat {
    max(-scroll.adjustedContentInset.top, scroll.contentSize.height + scroll.adjustedContentInset.bottom - scroll.bounds.height)
  }

  // MARK: moving the window

  /** counts lists, so that a move begun for one doesn't carry on in the next */
  private var generation = 0
  /**
   * A move is under way: the rows change in steps, and each has to be laid out before the next. Until then the scroll
   * still says it's near the end it was near, and acting on that again piled up rows (once, the whole chat).
   */
  private var moving = false
  /**
   * Moves made one right after the other since a finger was last on the list. Each ends by looking whether it has to go
   * on, and a list nobody scrolls has no reason to: whatever its rows look like, it stops after a few.
   */
  private var inARow = 0
  private var lastMove = 0.0
  private static let mostInARow = 12

  /** A finger is on the list. */
  func touched(_ window: Binding<MessageWindow>, _ list: [Message]) {
    inARow = 0
    if !moving { look(window, list) }
  }

  /** Forgets the list it was moving: another one takes its place. */
  func reset() {
    generation += 1
    moving = false
    inARow = 0
    finish()
  }

  /** A page more above, then what's too far below goes. */
  func earlier(_ window: Binding<MessageWindow>, _ list: [Message]) {
    run(window, list, moving: true) { $0.grow(list) } then: { place in
      await place.change(window, list, moving: false) { $0.trimLater(list) }.wait()
    }
  }

  /** A page more below, then what's too far above goes. */
  func later(_ window: Binding<MessageWindow>, _ list: [Message]) {
    run(window, list, moving: false) { $0.growLater(list) } then: { place in
      await place.change(window, list, moving: true) { $0.trimEarlier(list) }.wait()
    }
  }

  /** At rest at the end: what's built stays as more messages come, and what's too far above it goes. */
  func settle(_ window: Binding<MessageWindow>, _ list: [Message]) {
    run(window, list, moving: true) { if $0.reachesEnd { $0.trimEarlier(list) } } then: { _ in window.wrappedValue.pin(list) }
  }

  /**
   * Scrolls to a message. One that isn't built gets a new set of rows around it first; the scroll waits until they're
   * laid out, and goes straight there, as there's nothing in between to scroll through.
   */
  func show(_ id: String, in list: [Message], window: Binding<MessageWindow>, proxy: ScrollViewProxy) {
    guard window.wrappedValue.isMissing(id, in: list) else {
      withAnimation(.snappy) { proxy.scrollTo(id, anchor: .center) }
      return
    }
    // whatever was under way was about the rows this replaces
    reset()
    run(window, list, moving: false) { $0.reveal(id, in: list) } then: { _ in
      Bottom.jump(proxy, to: id, anchor: .center)
      try? await Task.sleep(for: .milliseconds(100))
    }
  }

  /**
   * One move at a time: `first` at once, so that whatever else changes with it (Show earlier messages goes as the older
   * ones come) is laid out with it, and `then` once that's in. At its end, whether it left the scroll near an end of
   * what's built, and so needs another.
   */
  private func run(_ window: Binding<MessageWindow>, _ list: [Message], moving moves: Bool, _ first: (inout MessageWindow) -> Void, then: @escaping @MainActor (PlaceKeeper) async -> Void) {
    guard !moving else { return }
    let now = CACurrentMediaTime()
    inARow = now - lastMove > 1 ? 1 : inARow + 1
    guard inARow <= Self.mostInARow else { return }
    moving = true
    let mine = generation, before = window.wrappedValue.range(list)
    let begun = change(window, list, moving: moves, first)
    Task { @MainActor [weak self] in
      await begun.wait()
      guard let self, self.generation == mine else { return }
      await then(self)
      guard self.generation == mine else { return }
      self.moving = false
      self.lastMove = CACurrentMediaTime()
      // on to the next only if this one did something
      if window.wrappedValue.range(list) != before { self.look(window, list) }
    }
  }

  /** A page more if what's on screen is near an end of what's built. */
  private func look(_ window: Binding<MessageWindow>, _ list: [Message]) {
    if nearTop && window.wrappedValue.start(list) > 0 { earlier(window, list) }
    else if nearBottom && !window.wrappedValue.reachesEnd { later(window, list) }
  }

  /** Changes which rows are built; the answer says when they're laid out. */
  private func change(_ window: Binding<MessageWindow>, _ list: [Message], moving: Bool, _ edit: (inout MessageWindow) -> Void) -> Layout {
    let layout = Layout()
    let now = window.wrappedValue
    var next = now
    edit(&next)
    if next.range(list) == now.range(list) { layout.done() } else { hold(moving: moving) { layout.done() } }
    if next != now { window.wrappedValue = next }
    return layout
  }

  /** A layout to wait for. */
  @MainActor private final class Layout {
    private var isDone = false
    private var waiting: CheckedContinuation<Void, Never>?

    func done() {
      isDone = true
      waiting?.resume()
      waiting = nil
    }

    func wait() async {
      if !isDone { await withCheckedContinuation { waiting = $0 } }
    }
  }

  /** At the end of what's built, as far as the ↓ button goes. */
  var atEnd: Bool { scroll.map { Self.end(of: $0) - $0.contentOffset.y < ChatScroll.awayOff } ?? true }

  private var nearTop: Bool {
    guard let scroll else { return false }
    return scroll.contentOffset.y + scroll.adjustedContentInset.top < scroll.bounds.height
  }
  private var nearBottom: Bool {
    guard let scroll else { return false }
    return Self.end(of: scroll) - scroll.contentOffset.y < scroll.bounds.height
  }

  // MARK: waiting for a layout

  /**
   * At the next change of the content's height, moves the scroll by as much (`moving`; not for rows added below), then
   * runs `then` once the rows are in. With no change within a second it's over, so that something else changing the
   * height later doesn't move the chat. `then` always runs, once.
   */
  func hold(moving: Bool = true, then: (@MainActor () -> Void)? = nil) {
    finish()
    guard scroll != nil else {
      if let then { Task { @MainActor in then() } }
      return
    }
    holds += 1
    let id = holds
    held = Hold(id: id, moving: moving, then: then)
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: .seconds(1))
      if let self, self.held?.id == id { self.finish() }
    }
  }

  /** Ends a hold that's still waiting. */
  private func finish() {
    let then = held?.then
    held = nil
    then?()
  }
}

/** Hands a PlaceKeeper the scroll view it's inside. */
struct PlaceKeeperView: UIViewRepresentable {
  var keeper: PlaceKeeper

  final class Probe: UIView {
    var keeper: PlaceKeeper?
    override func didMoveToWindow() {
      super.didMoveToWindow()
      // a list on its way out (↓ made a new one) mustn't take the keeper back from the list that replaced it
      guard window != nil else { return }
      var view = superview
      while let v = view, !(v is UIScrollView) { view = v.superview }
      keeper?.scroll = view as? UIScrollView
    }
  }

  func makeUIView(context: Context) -> Probe {
    let view = Probe()
    view.keeper = keeper
    view.isUserInteractionEnabled = false
    return view
  }

  func updateUIView(_ view: Probe, context: Context) {}
}
