import SwiftUI
import UIKit

/** Whether a chat is scrolled up away from its end. Its own object, so a change redraws the button and not the chat. */
@MainActor @Observable final class ScrolledAway {
  var away = false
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
            .frame(width: 38, height: 38).glassCircle()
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
 * The messages of a chat or thread that are built into views: the newest `page`, and more as you read back.
 *
 * The list is a plain stack, not a lazy one. A LazyVStack under `.defaultScrollAnchor(.bottom)` guesses the
 * heights of the rows it hasn't built, and with rows as uneven as these SwiftUI could go on re-guessing without
 * end (LazySubviewPlacements / PositionState.mainID in the 0x8BADF00D reports): the app stuck at full CPU when
 * the keyboard came up, on scrolling, or when the app went to the background. A plain stack knows every
 * height, so it only has to be kept small.
 */
struct MessageWindow: Equatable {
  /** how many are built at first, and how many more each time you near the top of them */
  static let page = 30

  /**
   * When the oldest built one was written, once something is being read; nil: the newest `page`, moving along
   * with new ones. A time rather than an id, so deleting that message doesn't lose the place.
   */
  private(set) var since: String?

  /** Where the built messages start in `list` (oldest first). */
  func start(_ list: [Message]) -> Int {
    if let since, let i = list.firstIndex(where: { $0.createdAt >= since }) { return i }
    return max(0, list.count - Self.page)
  }

  /** How many of `list` are built. */
  func built(_ list: [Message]) -> Int { list.count - start(list) }

  /** Keeps what's built now built, whatever is added after it (or before it). */
  mutating func pin(_ list: [Message]) { build(from: start(list), in: list) }

  /** Builds `page` more before the oldest built one. */
  mutating func grow(_ list: [Message]) { build(from: start(list) - Self.page, in: list) }

  /** A message that's in `list` but not built yet. */
  func isBefore(_ id: String, in list: [Message]) -> Bool {
    list.firstIndex { $0.id == id }.map { $0 < start(list) } ?? false
  }

  /** Builds back to a message, with a page before it. */
  mutating func reveal(_ id: String, in list: [Message]) {
    if isBefore(id, in: list), let i = list.firstIndex(where: { $0.id == id }) { build(from: i - Self.page, in: list) }
  }

  mutating func release() { since = nil }

  private mutating func build(from i: Int, in list: [Message]) {
    if !list.isEmpty { since = list[min(max(0, i), list.count - 1)].createdAt }
  }
}

extension View {
  /** Builds older messages as a scroll nears the top of the built ones, once the chat has `settled`. */
  func growsEarlier(_ window: Binding<MessageWindow>, list: [Message], place: PlaceKeeper, when settled: Bool) -> some View {
    // about a screen ahead, so there's always something above to scroll into
    onScrollGeometryChange(for: Bool.self) { settled && $0.contentOffset.y + $0.contentInsets.top < $0.containerSize.height } action: { _, near in
      if near && window.wrappedValue.start(list) > 0 {
        place.hold()
        window.wrappedValue.grow(list)
      }
    }
  }
}

/**
 * Keeps what's on screen where it is while rows are added above it: SwiftUI keeps the offset, so without this
 * they'd push what you're reading away. `hold` just before adding them; when the content's height changes,
 * the scroll moves by as much, in the same layout pass, and a fling carries on.
 */
@MainActor final class PlaceKeeper {
  fileprivate weak var scroll: UIScrollView?
  private var watch: NSKeyValueObservation?
  /** counts holds, so a watch acts only for the newest one */
  private var holds = 0

  /** Scrolls to a message, building back to it first; the scroll waits until the new rows are laid out. */
  func show(_ id: String, in list: [Message], window: Binding<MessageWindow>, proxy: ScrollViewProxy) {
    let go: @MainActor () -> Void = { withAnimation(.snappy) { proxy.scrollTo(id, anchor: .center) } }
    if window.wrappedValue.isBefore(id, in: list) {
      hold(then: go)
      window.wrappedValue.reveal(id, in: list)
    } else {
      go()
    }
  }

  func hold(then: (@MainActor () -> Void)? = nil) {
    guard let scroll else {
      // no scroll view found: still scroll, once the new rows are in
      if let then { Task { @MainActor in then() } }
      return
    }
    release()
    holds += 1
    let hold = holds
    let height = scroll.contentSize.height
    watch = scroll.observe(\.contentSize) { [weak self] scroll, _ in
      MainActor.assumeIsolated {
        // one move, for this hold only: UIKit reports contentSize again on every layout, unchanged or not, so a
        // watch still alive after its move would add the same height again each time (and did, without end)
        guard let self, self.holds == hold, self.watch != nil else { return }
        let added = scroll.contentSize.height - height
        guard added != 0 else { return }
        self.release()
        scroll.contentOffset.y += added
        if let then { Task { @MainActor in then() } }
      }
    }
    // a hold whose rows never came mustn't move the chat later, when something else changes its height
    Task { @MainActor [weak self] in
      try? await Task.sleep(for: .seconds(1))
      if let self, self.holds == hold { self.release() }
    }
  }

  private func release() {
    watch?.invalidate()
    watch = nil
  }
}

/** Hands a PlaceKeeper the scroll view it's inside. */
struct PlaceKeeperView: UIViewRepresentable {
  var keeper: PlaceKeeper

  final class Probe: UIView {
    var keeper: PlaceKeeper?
    override func didMoveToWindow() {
      super.didMoveToWindow()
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
