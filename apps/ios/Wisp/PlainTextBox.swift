import SwiftUI
import UIKit

/**
 * A text box that grows from `lines.lowerBound` to `lines.upperBound` lines and then scrolls: what
 * `TextField(..., axis: .vertical)` did, on TextKit 1.
 *
 * On iOS 26 SwiftUI's vertical TextField is a TextKit 2 UITextView, and SwiftUI sizes it on every layout pass
 * through `UITextView._intrinsicSizeWithinSize` -> `NSTextLayoutManager.ui_contentSizeForLastContainerView`,
 * which walks every caret position of the whole text (`enumerateCaretOffsets`, one
 * `locationFromLocation:withOffset:` each). With a long draft that is seconds per pass, and the chat lays the
 * message bar out several times per pass (the keyboard, a new message, the light and dark snapshots taken when
 * the app goes to the background): the 0x8BADF00D scene-update and process-exit kills of 0.1.17.
 *
 * Here the view is made on a TextKit 1 stack of its own (an NSLayoutManager), so it never has an
 * NSTextLayoutManager, and its height comes from `TextBoxMeasure`: a separate TextKit 1 layout that only lays out as many lines as the box
 * can show, whatever the length of the text and whatever width SwiftUI proposes.
 */
struct PlainTextBox: UIViewRepresentable {
  var placeholder: String
  @Binding var text: String
  var font: UIFont = .systemFont(ofSize: 15)
  var textColor = UIColor(Palette.text)
  var lines: ClosedRange<Int> = 1...8
  /** follows the keyboard focus both ways, like `.focused($flag)` */
  var focused: Binding<Bool>? = nil
  /** where the caret is, in UTF-16 units (`NSRange.location`); written as it moves */
  var caret: Binding<Int>? = nil
  /** moves the caret there, once per request */
  var placeCaret: CaretRequest? = nil
  var identifier: String? = nil

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> Box {
    let view = Box()
    view.delegate = context.coordinator
    view.backgroundColor = .clear
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    view.isScrollEnabled = true
    view.alwaysBounceVertical = false
    view.showsVerticalScrollIndicator = true
    view.adjustsFontForContentSizeCategory = false
    view.font = font
    view.textColor = textColor
    view.text = text
    view.placeholderLabel.font = font
    view.placeholderLabel.text = placeholder
    view.placeholderLabel.isHidden = !text.isEmpty
    view.accessibilityIdentifier = identifier
    view.accessibilityLabel = placeholder
    // focus asked for before the box was on screen (`.onAppear { focused = true }`) is taken once it is
    view.wantsFocus = { [weak coordinator = context.coordinator] in coordinator?.parent.focused?.wrappedValue == true }
    return view
  }

  func updateUIView(_ view: Box, context: Context) {
    let coordinator = context.coordinator
    coordinator.parent = self
    coordinator.applying = true
    defer { coordinator.applying = false }
    var caretMoved = false
    if view.text != text {
      view.text = text
      caretMoved = true
    }
    if view.font != font { view.font = font; view.placeholderLabel.font = font }
    if view.textColor != textColor { view.textColor = textColor }
    if view.placeholderLabel.text != placeholder { view.placeholderLabel.text = placeholder; view.accessibilityLabel = placeholder }
    view.placeholderLabel.isHidden = !text.isEmpty
    if view.accessibilityIdentifier != identifier { view.accessibilityIdentifier = identifier }
    if let request = placeCaret, request.id != coordinator.placed {
      coordinator.placed = request.id
      let length = (view.text as NSString).length
      view.selectedRange = NSRange(location: min(max(0, request.offset), length), length: 0)
      caretMoved = true
    }
    // the delegate is quiet while SwiftUI sets the text, so tell the binding afterwards (not during this update)
    if caretMoved { DispatchQueue.main.async { [weak view] in if let view { coordinator.reportCaret(view) } } }
    if let wanted = focused?.wrappedValue, wanted != view.isFirstResponder {
      // a responder change inside a SwiftUI update makes the keyboard lay everything out again from within it
      DispatchQueue.main.async { [weak view] in
        guard let view, view.window != nil, coordinator.parent.focused?.wrappedValue == wanted, wanted != view.isFirstResponder else { return }
        if wanted { view.becomeFirstResponder() } else { view.resignFirstResponder() }
      }
    }
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: Box, context: Context) -> CGSize? {
    let measure = TextBoxMeasure.usable(proposal.width) ?? TextBoxMeasure.usable(uiView.bounds.width)
    let height = context.coordinator.measure.height(text, font: font, width: measure, lines: lines)
    // flexible across, like the TextField it replaces: whatever width is offered, else the one it has
    return CGSize(width: proposal.width ?? measure ?? 0, height: height)
  }

  /** The UITextView, on TextKit 1, with its placeholder drawn inside it. */
  final class Box: UITextView {
    /** a text view doesn't keep its text storage alive itself */
    private let storage = NSTextStorage()

    /**
     * A TextKit 1 stack handed in, rather than `UITextView(usingTextLayoutManager: false)`: on a subclass that
     * class method skips Swift's own initialisation and left `placeholderLabel` nil.
     */
    init() {
      let layout = NSLayoutManager()
      let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
      container.widthTracksTextView = true
      layout.addTextContainer(container)
      storage.addLayoutManager(layout)
      super.init(frame: .zero, textContainer: container)
    }

    required init?(coder: NSCoder) { nil }

    let placeholderLabel: UILabel = {
      let label = UILabel()
      label.textColor = .placeholderText
      label.numberOfLines = 1
      label.isAccessibilityElement = false
      label.isUserInteractionEnabled = false
      return label
    }()

    var wantsFocus: () -> Bool = { false }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard window != nil else { return }
      DispatchQueue.main.async { [weak self] in
        guard let self, self.window != nil, !self.isFirstResponder, self.wantsFocus() else { return }
        self.becomeFirstResponder()
      }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      if placeholderLabel.superview == nil { addSubview(placeholderLabel) }
      let inset = textContainerInset
      let left = inset.left + textContainer.lineFragmentPadding
      placeholderLabel.frame = CGRect(x: left, y: inset.top, width: max(0, bounds.width - left - inset.right), height: placeholderLabel.font.lineHeight)
    }
  }

  @MainActor final class Coordinator: NSObject, UITextViewDelegate {
    var parent: PlainTextBox
    /** SwiftUI is setting the view: its own changes aren't the person's */
    var applying = false
    var placed: UUID?
    let measure = TextBoxMeasure()

    init(_ parent: PlainTextBox) { self.parent = parent }

    func reportCaret(_ view: UITextView) {
      guard let caret = parent.caret, caret.wrappedValue != view.selectedRange.location else { return }
      caret.wrappedValue = view.selectedRange.location
    }

    func textViewDidChange(_ view: UITextView) {
      guard !applying else { return }
      (view as? Box)?.placeholderLabel.isHidden = !view.text.isEmpty
      if parent.text != view.text { parent.text = view.text }
    }

    func textViewDidChangeSelection(_ view: UITextView) {
      guard !applying else { return }
      reportCaret(view)
    }

    func textViewDidBeginEditing(_ view: UITextView) {
      if let focused = parent.focused, !focused.wrappedValue { focused.wrappedValue = true }
    }

    func textViewDidEndEditing(_ view: UITextView) {
      if let focused = parent.focused, focused.wrappedValue { focused.wrappedValue = false }
    }
  }
}

/** A request to put the caret somewhere (UTF-16 offset); a new id each time, so the same place can be asked for twice. */
struct CaretRequest: Equatable {
  var id = UUID()
  var offset: Int
}

/**
 * How tall a PlainTextBox is: its text laid out with TextKit 1, in a layout of its own (never the view's, so
 * measuring at a width the view doesn't have yet changes nothing on screen). Only the lines the box can show
 * are laid out, so a draft of any length costs the same, and the last answer is kept for the next pass.
 */
@MainActor final class TextBoxMeasure {
  private let storage = NSTextStorage()
  private let layout = NSLayoutManager()
  private let container = NSTextContainer(size: .zero)
  private var last: (text: String, font: UIFont, width: CGFloat, lines: ClosedRange<Int>, height: CGFloat)?

  init() {
    container.lineFragmentPadding = 0
    container.maximumNumberOfLines = 0
    layout.allowsNonContiguousLayout = false
    layout.addTextContainer(container)
    storage.addLayoutManager(layout)
  }

  /** A width that can be laid out in: finite and at least a point. */
  static func usable(_ width: CGFloat?) -> CGFloat? {
    guard let width, width.isFinite, width >= 1 else { return nil }
    return width
  }

  /** The box's height for `text` at `width`: `lines` clamps it; no usable width means its smallest. */
  func height(_ text: String, font: UIFont, width: CGFloat?, lines: ClosedRange<Int>) -> CGFloat {
    let line = font.lineHeight
    let low = ceil(line * CGFloat(max(1, lines.lowerBound)))
    let high = ceil(line * CGFloat(max(lines.lowerBound, lines.upperBound, 1)))
    guard let width = Self.usable(width), !text.isEmpty else { return low }
    if let last, last.width == width, last.font == font, last.lines == lines, last.text == text { return last.height }
    // Its first characters are enough when they already fill the box: no character is narrower than a point, so
    // this many fill every line it can show (only text of zero-width characters is measured whole).
    let enough = Int(ceil(width)) * (lines.upperBound + 2)
    var height = lay(text.count > enough ? String(text.prefix(enough)) : text, font: font, width: width, low: low, high: high, line: line)
    if height < high && text.count > enough { height = lay(text, font: font, width: width, low: low, high: high, line: line) }
    last = (text, font, width, lines, height)
    return height
  }

  private func lay(_ text: String, font: UIFont, width: CGFloat, low: CGFloat, high: CGFloat, line: CGFloat) -> CGFloat {
    container.size = CGSize(width: width, height: .greatestFiniteMagnitude)
    storage.setAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
    // lay out only down to one line past the tallest the box gets
    layout.ensureLayout(forBoundingRect: CGRect(x: 0, y: 0, width: width, height: high + line), in: container)
    let used = ceil(layout.usedRect(for: container).height)
    return min(max(used, low), high)
  }
}

/** Caret positions: UIKit counts UTF-16 units, the composer's mention and slash code counts Characters. */
enum Caret {
  /** How many Characters come before a UTF-16 offset (clamped to the text). */
  static func characters(_ utf16: Int, in text: String) -> Int {
    let units = text.utf16
    let i = units.index(units.startIndex, offsetBy: max(0, utf16), limitedBy: units.endIndex) ?? units.endIndex
    return text[..<i].count
  }

  /** The UTF-16 offset of a Character offset (clamped to the text). */
  static func utf16(_ characters: Int, in text: String) -> Int {
    let i = text.index(text.startIndex, offsetBy: max(0, characters), limitedBy: text.endIndex) ?? text.endIndex
    return text.utf16.distance(from: text.utf16.startIndex, to: i)
  }
}
