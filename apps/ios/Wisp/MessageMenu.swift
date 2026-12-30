import QuickLook
import SwiftUI
import UIKit

// Press and hold a message: the chat blurs behind it, the bubble lifts and its actions show
// below it ("Reply in thread" opens its thread). The screen (a chat or a thread) draws the menu over everything, its
// composer and top bar too, so a row only says which message was held and where it is.

/** What a chat or thread screen does with its messages: the held one's menu, editing, deleting, opening a thread. */
@MainActor @Observable final class MessageActions {
  struct Held: Equatable {
    var message: Message
    /** the bubble's frame on screen when it was held */
    var frame: CGRect
    var mine: Bool
    /** the bubble's own frame (false: the row had no bubble, so a plain one stands in) */
    var bubble: Bool
    var thread: ThreadRef?
    /** the thread whose message bar "Reply" fills (nil: the chat's own) */
    var composerThread: String?
  }

  var held: Held?
  var editing: Message?
  var deleting: Message?
  /** a thread to open (the menu's "Reply in thread") */
  var thread: ThreadRef?
  var failure: String?
  /** what a tapped link in a message led to: a file or note in Bubble AI, or an attached file */
  var opened: LinkedPlace?
  var preview: URL?

  func setPinned(_ message: Message, _ pinned: Bool, store: Store) {
    Task {
      do { try await store.setPinned(message, pinned) } catch { failure = error.localizedDescription }
    }
  }

  func copy(_ message: Message) { UIPasteboard.general.string = message.body }
}

private struct MessageActionsKey: EnvironmentKey { nonisolated(unsafe) static let defaultValue: MessageActions? = nil }
extension EnvironmentValues {
  var messageActions: MessageActions? {
    get { self[MessageActionsKey.self] }
    set { self[MessageActionsKey.self] = newValue }
  }
}

extension View {
  /** A screen of messages: draws the held message's menu over everything, and the edit sheet, delete question and thread they lead to. */
  func messageActionsHost() -> some View { modifier(MessageActionsHost()) }
}

private struct MessageActionsHost: ViewModifier {
  @Environment(Store.self) private var store
  @State private var actions = MessageActions()

  func body(content: Content) -> some View {
    @Bindable var actions = actions
    content
      .environment(\.messageActions, actions)
      .overlay {
        if let held = actions.held {
          MessageMenuOverlay(held: held).environment(\.messageActions, actions)
        }
      }
      .sheet(item: $actions.editing) { EditMessageSheet(message: $0) }
      .confirmationDialog("Delete this message?", isPresented: Binding(get: { actions.deleting != nil }, set: { if !$0 { actions.deleting = nil } }), titleVisibility: .visible, presenting: actions.deleting) { m in
        Button("Delete message", role: .destructive) {
          Task {
            do { try await store.deleteMessage(m) } catch { actions.failure = error.localizedDescription }
          }
        }
      } message: { _ in Text("Everyone will see “This message was deleted.” instead. Replies in its thread stay.") }
      .alert("Couldn't do that", isPresented: Binding(get: { actions.failure != nil }, set: { if !$0 { actions.failure = nil } })) {
        Button("OK") {}
      } message: { Text(actions.failure ?? "") }
      .navigationDestination(item: $actions.thread) { ThreadView(ref: $0) }
      .navigationDestination(item: $actions.opened) { LinkedPlaceView(place: $0) }
      .quickLookPreview($actions.preview)
  }
}

// MARK: the menu

/** A held message over the blurred chat: the lifted bubble, its actions below. */
struct MessageMenuOverlay: View {
  @Environment(Store.self) private var store
  @Environment(\.messageActions) private var actions
  var held: MessageActions.Held
  /** menus open and close instantly (round 6): only the bubbles move */
  private let reduceMotion = true
  @State private var shown = false

  private struct Item: Identifiable {
    var id: String { title }
    var title: String
    var symbol: String
    var destructive = false
    var action: () -> Void
  }

  private var message: Message { store.message(held.message.id, in: held.message.channelId) ?? held.message }

  private var items: [Item] {
    let m = message
    var out: [Item] = []
    if store.canReply(m) { out.append(Item(title: "Reply", symbol: "arrowshape.turn.up.left") { close { store.startReply(m, thread: held.composerThread) } }) }
    if let thread = held.thread, m.deletedAt == nil { out.append(Item(title: "Reply in thread", symbol: "bubble.left") { close { actions?.thread = thread } }) }
    if !m.body.isEmpty { out.append(Item(title: "Copy", symbol: "doc.on.doc") { close { actions?.copy(m) } }) }
    if store.canPin(m) {
      let pinned = store.isPinned(m)
      out.append(Item(title: pinned ? "Unpin" : "Pin to team", symbol: pinned ? "pin.slash" : "pin") { close { actions?.setPinned(m, !pinned, store: store) } })
    }
    if store.canEdit(m) { out.append(Item(title: "Edit", symbol: "pencil") { close { actions?.editing = m } }) }
    return out
  }

  private var canDelete: Bool { store.canDelete(message) }
  private static let menuWidth: CGFloat = 220
  private static let rowHeight: CGFloat = 40
  private static let gap: CGFloat = 8

  var body: some View {
    GeometryReader { geo in
      let origin = geo.frame(in: .global).origin
      let insets = Self.windowInsets
      let size = geo.size
      let f = held.frame.offsetBy(dx: -origin.x, dy: -origin.y)
      let menuHeight = CGFloat(items.count + (canDelete ? 1 : 0)) * Self.rowHeight + (canDelete && !items.isEmpty ? 9 : 0) + 10
      let top = insets.top + 8
      let bottom = size.height - insets.bottom - 8
      let room = bottom - top - menuHeight - Self.gap * 2
      let bubbleHeight = min(f.height, max(room, 60))
      let lowest = bottom - menuHeight - Self.gap - bubbleHeight
      let highest = top
      let y = min(max(f.minY, highest), max(lowest, highest))
      let lifted = shown || reduceMotion
      let bubbleY = lifted ? y : f.minY
      let x = { (width: CGFloat) in
        min(max(held.mine ? f.maxX - width : f.minX, 12), size.width - 12 - width)
      }

      ZStack(alignment: .topLeading) {
        Button { close() } label: {
          ZStack {
            Rectangle().fill(.ultraThinMaterial)
            Color.black.opacity(0.28)
          }
        }
        .buttonStyle(.plain)
        .opacity(shown ? 1 : 0)
        .accessibilityLabel("Close")
        .accessibilityIdentifier("message-menu-close")

        preview(width: f.width, height: bubbleHeight)
          .scaleEffect(shown && !reduceMotion ? 1.03 : 1, anchor: held.mine ? .trailing : .leading)
          .shadow(color: .black.opacity(shown && !reduceMotion ? 0.45 : 0), radius: 20, y: 12)
          .offset(x: f.minX, y: bubbleY)
          .allowsHitTesting(false)
          .accessibilityHidden(true)

        menu(height: menuHeight)
          .offset(x: x(Self.menuWidth), y: bubbleY + bubbleHeight + Self.gap)
      }
      .frame(width: size.width, height: size.height, alignment: .topLeading)
    }
    .ignoresSafeArea()
    .accessibilityAddTraits(.isModal)
    .accessibilityAction(.escape) { close() }
    .onAppear {
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
      shown = true
    }
  }

  /** The held bubble, drawn again on top of the blur at the same width. */
  private func preview(width: CGFloat, height: CGFloat) -> some View {
    let m = message
    return Group {
      if held.bubble {
        Bubble(side: held.mine ? .mine : .theirs) {
          VStack(alignment: .leading, spacing: 6) {
            if let quote = m.replyTo { QuoteBlock(quote: quote, side: held.mine ? .mine : .theirs, chat: m.conversationId) }
            if !m.body.isEmpty { MarkdownText(m.body, edited: m.editedAt != nil, selectable: false) }
          }
        }
        .frame(width: width, alignment: held.mine ? .trailing : .leading)
      } else {
        Bubble(side: held.mine ? .mine : .theirs) {
          Text(ChatFormat.snippet(m).isEmpty ? "Message" : ChatFormat.snippet(m)).font(.system(size: 15)).lineLimit(3)
        }
        .frame(maxWidth: min(width, 300), alignment: .leading)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(height: height, alignment: .top)
    .clipShape(BubbleShape(mine: held.mine))
  }

  private func menu(height: CGFloat) -> some View {
    VStack(spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
        row(item, first: i == 0)
      }
      if canDelete {
        if !items.isEmpty { Rectangle().fill(Palette.separator).frame(height: 1).padding(.horizontal, 8).padding(.vertical, 4) }
        row(Item(title: "Delete", symbol: "trash", destructive: true) { close { actions?.deleting = message } }, first: items.isEmpty)
      }
    }
    .padding(5)
    .frame(width: Self.menuWidth)
    .popGlass(radius: 15)
    .scaleEffect(shown || reduceMotion ? 1 : 0.6, anchor: held.mine ? .topTrailing : .topLeading)
    .opacity(shown ? 1 : 0)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Message actions")
  }

  private func row(_ item: Item, first: Bool) -> some View {
    Button(action: item.action) {
      HStack(spacing: 10) {
        Image(systemName: item.symbol).font(.system(size: 15)).frame(width: 18)
          .foregroundStyle(item.destructive ? Palette.red : Palette.muted)
        Text(item.title).font(.system(size: 15))
        Spacer(minLength: 0)
      }
      .foregroundStyle(item.destructive ? Palette.red : Palette.text)
      .padding(.horizontal, 10)
      .frame(height: Self.rowHeight)
      .contentShape(Rectangle())
    }
    .buttonStyle(MenuRowStyle())
    .accessibilityIdentifier("message-menu-\(item.title.lowercased().replacingOccurrences(of: " ", with: "-"))")
  }

  /** Puts the bubble back and fades the rest, then does what was picked. */
  private func close(_ then: (() -> Void)? = nil) {
    shown = false
    actions?.held = nil
    then?()
  }

  private static var windowInsets: UIEdgeInsets {
    let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.isKeyWindow }
    return window?.safeAreaInsets ?? UIEdgeInsets(top: 59, left: 0, bottom: 34, right: 0)
  }
}

/** A menu row: a soft highlight while pressed. */
private struct MenuRowStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(configuration.isPressed ? Palette.hairline : .clear))
  }
}

// MARK: gestures

/** Press and hold (0.4s), as a UIKit recognizer so it never holds up the chat's scrolling. */
struct HoldGesture: UIGestureRecognizerRepresentable {
  var onHold: () -> Void

  func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
    let g = UILongPressGestureRecognizer()
    g.minimumPressDuration = 0.4
    return g
  }

  func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
    if recognizer.state == .began { onHold() }
  }
}


/** A frame kept off to the side: read when a message is held, so scrolling never redraws a row. */
final class FrameBox {
  var frame: CGRect = .zero
}
