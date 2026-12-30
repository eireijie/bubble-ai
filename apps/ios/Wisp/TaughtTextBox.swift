import SwiftUI
import UIKit

// A sentence with its pills, as it reads (SwiftUI text) and while it's being changed (a text view):
// the web's StepText.tsx. The things that change each time behave like one letter: the cursor goes past
// them, Delete takes one whole. Keys and {{ }} never reach a person.

/** The sentence as it's drawn: its words, and each thing that changes each time on a tint of the accent. */
enum TaughtSay {
  static func attributed(_ text: String, _ inputs: [PlanInput]) -> AttributedString {
    var out = AttributedString()
    for piece in TaughtPlanEdit.pieces(text, inputs) {
      switch piece {
      case .words(let words): out += AttributedString(words)
      case .pill(let key, _, let known):
        // no break inside a pill's words
        var pill = AttributedString("\u{2009}" + TaughtPlanEdit.pillWords(key, inputs).replacingOccurrences(of: " ", with: "\u{00A0}") + "\u{2009}")
        pill.backgroundColor = (known ? Palette.accent : Palette.red).opacity(0.16)
        pill.foregroundColor = known ? Palette.accent : Palette.red
        out += pill
      }
    }
    return out
  }
}

/** A pill in the text view: what it stands for. Each is its own object, so two the same side by side stay two. */
final class TaughtPill: NSObject {
  let raw: String
  init(_ raw: String) { self.raw = raw }
}

extension NSAttributedString.Key {
  static let taughtPill = NSAttributedString.Key("ai.bubbleai.taughtPill")
}

/** The text view's words and the stored sentence, both ways. */
enum TaughtSentence {
  static var words: [NSAttributedString.Key: Any] { [.font: UIFont.systemFont(ofSize: 17), .foregroundColor: UIColor(Palette.text)] }
  private static func pill(_ known: Bool) -> [NSAttributedString.Key: Any] {
    let tint = UIColor(known ? Palette.accent : Palette.red)
    return [.font: UIFont.systemFont(ofSize: 17, weight: .medium), .foregroundColor: tint, .backgroundColor: tint.withAlphaComponent(0.16)]
  }

  static func attributed(_ sentence: String, _ inputs: [PlanInput]) -> NSAttributedString {
    let out = NSMutableAttributedString()
    for piece in TaughtPlanEdit.pieces(sentence, inputs) {
      switch piece {
      case .words(let text): out.append(NSAttributedString(string: text, attributes: words))
      case .pill(let key, let raw, let known):
        var look = pill(known)
        look[.taughtPill] = TaughtPill(raw)
        out.append(NSAttributedString(string: TaughtPlanEdit.pillWords(key, inputs), attributes: look))
      }
    }
    return out
  }

  private static func runs(_ text: NSAttributedString) -> [(range: NSRange, pill: TaughtPill?)] {
    var out: [(NSRange, TaughtPill?)] = []
    text.enumerateAttribute(.taughtPill, in: NSRange(location: 0, length: text.length)) { value, range, _ in out.append((range, value as? TaughtPill)) }
    return out
  }

  /** The stored sentence: typed words as they are, each pill as its blank. */
  static func read(_ text: NSAttributedString) -> String {
    runs(text).map { $0.pill?.raw ?? (text.string as NSString).substring(with: $0.range) }.joined()
  }

  /** A selection that cuts a pill takes the whole of it. */
  static func whole(_ selection: NSRange, in text: NSAttributedString) -> NSRange {
    var start = selection.location, end = selection.location + selection.length
    for run in runs(text) where run.pill != nil {
      let a = run.range.location, b = a + run.range.length
      if selection.length == 0 {
        // the cursor never stands inside one
        if start > a && start < b { start = b; end = b }
      } else {
        if start > a && start < b { start = a }
        if end > a && end < b { end = b }
      }
    }
    return NSRange(location: start, length: end - start)
  }

  /** Where a selection of the view is in the stored sentence. */
  static func stored(_ selection: NSRange, in text: NSAttributedString) -> Range<String.Index> {
    let sentence = read(text)
    func offset(_ at: Int) -> Int {
      var stored = 0
      for run in runs(text) {
        let raw = run.pill.map { $0.raw.utf16.count }
        if at < run.range.location + run.range.length { return stored + (raw == nil ? at - run.range.location : at > run.range.location ? raw! : 0) }
        stored += raw ?? run.range.length
      }
      return stored
    }
    let start = offset(selection.location), end = offset(selection.location + selection.length)
    return Range(NSRange(location: start, length: end - start), in: sentence) ?? sentence.endIndex..<sentence.endIndex
  }

  /** Words are selected that could become something that changes each time: not empty, and no pill among them. */
  static func canMake(_ selection: NSRange, in text: NSAttributedString) -> Bool {
    guard selection.length > 0, selection.location + selection.length <= text.length, !(text.string as NSString).substring(with: selection).trimmed.isEmpty else { return false }
    return !runs(text).contains { $0.pill != nil && NSIntersectionRange($0.range, selection).length > 0 }
  }
}

/** What the editor holds: the sentence as it's typed, and what's selected in it. */
@MainActor @Observable
final class TaughtTyping {
  var text: NSAttributedString
  var selection: NSRange
  /** bumps when the words are set from outside, so the view takes them */
  private(set) var set = 0

  init(_ sentence: String, _ inputs: [PlanInput]) {
    let shown = TaughtSentence.attributed(sentence, inputs)
    text = shown
    selection = NSRange(location: shown.length, length: 0)
  }

  var sentence: String { TaughtSentence.read(text) }
  var canMake: Bool { TaughtSentence.canMake(selection, in: text) }

  /** `at`: where the cursor goes, in the view; nil: the end */
  func show(_ sentence: String, _ inputs: [PlanInput], at: Int? = nil) {
    text = TaughtSentence.attributed(sentence, inputs)
    selection = NSRange(location: min(at ?? text.length, text.length), length: 0)
    set += 1
  }

  /** One of the things that change each time, put in where the cursor is, spaced like a word. */
  func put(_ key: String, _ inputs: [PlanInput]) {
    let was = sentence
    let at = TaughtSentence.stored(selection, in: text).lowerBound
    let before = TaughtSentence.attributed(String(was[..<at]), inputs).length
    let next = TaughtPlanEdit.putValue(was, at: at, key)
    let raw = "{{\(key)}}"
    let spaced = next.utf16.distance(from: next.startIndex, to: next[next.index(next.startIndex, offsetBy: was.distance(from: was.startIndex, to: at))...].range(of: raw)!.lowerBound)
    let lead = spaced - was.utf16.distance(from: was.startIndex, to: at)
    show(next, inputs, at: before + lead + TaughtPlanEdit.pillWords(key, inputs).utf16.count)
  }
}

/** The sentence, typed in place: one line's worth of words that wraps, pasting as plain words. */
struct TaughtTextBox: UIViewRepresentable {
  var typing: TaughtTyping
  var placeholder: String
  var label: String
  /** Return keeps it */
  var done: () -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UITextView {
    let view = UITextView(usingTextLayoutManager: false)
    view.delegate = context.coordinator
    view.backgroundColor = .clear
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    view.isScrollEnabled = false
    view.returnKeyType = .done
    view.attributedText = typing.text
    view.typingAttributes = TaughtSentence.words
    view.accessibilityLabel = label
    view.accessibilityHint = placeholder
    view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    DispatchQueue.main.async { [weak view] in
      guard let view, view.window != nil else { return }
      view.becomeFirstResponder()
      view.selectedRange = typing.selection
    }
    return view
  }

  func updateUIView(_ view: UITextView, context: Context) {
    context.coordinator.parent = self
    guard context.coordinator.seen != typing.set else { return }
    context.coordinator.seen = typing.set
    view.attributedText = typing.text
    view.selectedRange = typing.selection
    view.typingAttributes = TaughtSentence.words
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
    let width = proposal.width.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? 320
    return CGSize(width: width, height: max(22, uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height))
  }

  @MainActor final class Coordinator: NSObject, UITextViewDelegate {
    var parent: TaughtTextBox
    var seen = 0
    init(_ parent: TaughtTextBox) { self.parent = parent }

    func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
      if text == "\n" { parent.done(); return false }
      let whole = TaughtSentence.whole(range, in: view.attributedText)
      let oneLine = text.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " ")
      let cut = whole != range, pasted = text.contains(where: \.isNewline)
      if !cut && !pasted { view.typingAttributes = TaughtSentence.words; return true }
      let next = NSMutableAttributedString(attributedString: view.attributedText)
      next.replaceCharacters(in: whole, with: NSAttributedString(string: pasted ? oneLine : text, attributes: TaughtSentence.words))
      view.attributedText = next
      view.selectedRange = NSRange(location: whole.location + (pasted ? oneLine : text).utf16.count, length: 0)
      textViewDidChange(view)
      return false
    }

    func textViewDidChange(_ view: UITextView) {
      parent.typing.text = view.attributedText
      parent.typing.selection = view.selectedRange
      view.invalidateIntrinsicContentSize()
    }

    func textViewDidChangeSelection(_ view: UITextView) {
      let whole = TaughtSentence.whole(view.selectedRange, in: view.attributedText)
      if whole != view.selectedRange { view.selectedRange = whole }
      parent.typing.selection = whole
      view.typingAttributes = TaughtSentence.words
    }
  }
}
