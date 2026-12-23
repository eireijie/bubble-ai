import SwiftUI
import UIKit
import XCTest
@testable import Wisp

/**
 * The message box is a TextKit 1 UITextView (PlainTextBox), never SwiftUI's TextKit 2 TextField(axis: .vertical),
 * which hung 0.1.17 in `enumerateCaretOffsets` sizing a long draft (0x8BADF00D, scene-update and process-exit).
 */
@MainActor
final class TextBoxTests: XCTestCase {
  private let font = UIFont.systemFont(ofSize: 15)
  private var line: CGFloat { font.lineHeight }
  /** one long paragraph: the worst case for TextKit 2's caret walk */
  private let essay = String(repeating: "The venue has a step-free entrance and a room for thirty. ", count: 3500)

  // MARK: measuring

  func testEmptyAndShortTextAreOneLine() {
    let measure = TextBoxMeasure()
    XCTAssertEqual(measure.height("", font: font, width: 300, lines: 1...8), ceil(line))
    XCTAssertEqual(measure.height("hello", font: font, width: 300, lines: 1...8), ceil(line))
  }

  func testGrowsALineAtATime() {
    let measure = TextBoxMeasure()
    let two = measure.height("one\ntwo", font: font, width: 300, lines: 1...8)
    let three = measure.height("one\ntwo\nthree", font: font, width: 300, lines: 1...8)
    XCTAssertEqual(two, ceil(line * 2), accuracy: 1)
    XCTAssertEqual(three, ceil(line * 3), accuracy: 1)
    // a newline at the end starts the next line, where the caret goes
    XCTAssertEqual(measure.height("one\n", font: font, width: 300, lines: 1...8), ceil(line * 2), accuracy: 1)
  }

  func testStopsAtItsMostLinesAndScrolls() {
    let measure = TextBoxMeasure()
    XCTAssertEqual(measure.height(essay, font: font, width: 300, lines: 1...8), ceil(line * 8))
    XCTAssertEqual(measure.height("a", font: font, width: 300, lines: 3...14), ceil(line * 3), "at least its fewest lines")
  }

  /** ~200k characters in one paragraph, at many widths: only the lines the box shows are ever laid out. */
  func testALongDraftCostsNoMoreThanAShortOne() {
    let measure = TextBoxMeasure()
    let start = CACurrentMediaTime()
    for width in stride(from: 120.0, through: 400.0, by: 7.0) {
      XCTAssertEqual(measure.height(essay, font: font, width: width, lines: 1...8), ceil(line * 8))
    }
    let elapsed = CACurrentMediaTime() - start
    XCTAssertLessThan(elapsed, 1.0, "41 measurements of a 200k-character draft took \(elapsed) s")
  }

  /** SwiftUI asks with no width, zero, infinity: none of them lays the text out one character per line. */
  func testWidthsThatCannotBeLaidOutGiveTheSmallestBox() {
    let measure = TextBoxMeasure()
    for width: CGFloat? in [nil, 0, 0.5, -10, .infinity, .nan] {
      XCTAssertEqual(measure.height(essay, font: font, width: width, lines: 1...8), ceil(line), "width \(String(describing: width))")
    }
    XCTAssertNil(TextBoxMeasure.usable(.infinity))
    XCTAssertEqual(TextBoxMeasure.usable(320), 320)
  }

  // MARK: the view

  /** Hosted in a window, sized and laid out again in light and dark (what the background snapshots do). */
  func testTheBoxIsTextKit1AndSizesALongDraftQuickly() throws {
    var text = essay
    let box = PlainTextBox(placeholder: "Message Nova", text: Binding(get: { text }, set: { text = $0 }), font: font, lines: 1...8, identifier: "composer-field")
    let host = UIHostingController(rootView: HStack(spacing: 2) { Color.red.frame(width: 34, height: 34); box; Color.blue.frame(width: 34, height: 34) }.padding(5))
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
    window.rootViewController = host
    window.makeKeyAndVisible()
    defer { window.isHidden = true }

    let start = CACurrentMediaTime()
    for (i, width) in [402.0, 375, 320, 0, 874, 402].enumerated() {
      _ = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
      host.view.frame.size.width = max(width, 1)
      window.overrideUserInterfaceStyle = i % 2 == 0 ? .dark : .light
      host.view.setNeedsLayout()
      host.view.layoutIfNeeded()
    }
    let elapsed = CACurrentMediaTime() - start
    XCTAssertLessThan(elapsed, 2.0, "laying the box out with a long draft took \(elapsed) s")

    let views = textViews(in: host.view)
    XCTAssertEqual(views.count, 1)
    let view = try XCTUnwrap(views.first)
    XCTAssertNil(view.textLayoutManager, "TextKit 2 is what hung")
    XCTAssertEqual(view.accessibilityIdentifier, "composer-field")
    XCTAssertEqual(view.text, essay)
    XCTAssertLessThanOrEqual(view.bounds.height, ceil(line * 8) + 0.5, "8 lines at most, then it scrolls")
  }

  private func textViews(in view: UIView) -> [UITextView] {
    (view as? UITextView).map { [$0] } ?? view.subviews.flatMap(textViews)
  }

  // MARK: the caret

  func testCaretBetweenCharactersAndUTF16() {
    XCTAssertEqual(Caret.characters(3, in: "hello"), 3)
    XCTAssertEqual(Caret.utf16(3, in: "hello"), 3)
    let family = "hi 👨‍👩‍👧 ok"
    let after = Caret.utf16(4, in: family)
    XCTAssertEqual(after, 3 + "👨‍👩‍👧".utf16.count)
    XCTAssertEqual(Caret.characters(after, in: family), 4)
  }

  /** A caret from before the text changed (a send, a draft, a mention that merged with what followed) never traps. */
  func testCaretOutsideTheTextIsClamped() {
    XCTAssertEqual(Caret.characters(99, in: "ab"), 2)
    XCTAssertEqual(Caret.characters(-4, in: "ab"), 0)
    XCTAssertEqual(Caret.utf16(99, in: "ab"), 2)
    XCTAssertEqual(Caret.utf16(-1, in: "ab"), 0)
    XCTAssertEqual(Caret.characters(5, in: ""), 0)
    // a mention ending in a space, then a combining mark: joined, they're one Character shorter than counted
    let joined = "@nova " + "\u{301}x"
    XCTAssertEqual(Caret.utf16("@nova ".count, in: joined), Caret.utf16(joined.count, in: joined) - 1)
  }

  // MARK: other traps found on the way

  /** The hub sending an agent twice used to trap in agents.didSet (Dictionary(uniqueKeysWithValues:)). */
  func testTheSameAgentTwiceDoesNotTrap() throws {
    let store = Store(loadSession: false, persistToken: { _ in })
    let nova = try Wire.decoder.decode(Agent.self, from: Data(#"{"id":"a1","handle":"nova","name":"Nova","harness":"codex","status":"busy"}"#.utf8))
    store.agents = [nova, nova]
    var done = nova
    done.status = .online
    store.agents = [done]
    XCTAssertEqual(store.agents.count, 1)
  }

  /** Markdown is parsed once per piece of text: a streamed reply doesn't re-parse what it already showed. */
  func testMarkdownIsParsedOncePerPiece() {
    let piece = "Some **bold** and `code` \(UUID().uuidString)"
    let first = MarkdownText.attributed(piece)
    XCTAssertEqual(MarkdownText.attributed(piece), first)
    XCTAssertEqual(String(first.characters).contains("**"), false)
  }

  func testTheWindowCountsWhatIsBuilt() {
    let list = (0..<200).map { Message(id: "m\($0)", channelId: "c1", author: Actor(kind: .user, id: "u1"), body: "", parts: [], createdAt: String(format: "2026-10-01T00:%06d", $0 + 1000)) }
    var window = MessageWindow()
    XCTAssertEqual(window.built(list), MessageWindow.page)
    window.reveal("m10", in: list)
    XCTAssertEqual(window.built(list), 200)
    window.release()
    XCTAssertEqual(window.built(list), MessageWindow.page)
  }

  /**
   * Rows added above move the scroll once by their height, and never again: a watch left alive re-added the
   * same height on every later layout (UIKit reports contentSize again unchanged), and the offset ran away.
   */
  func testHoldingThePlaceMovesTheScrollOnce() {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 800))
    let scroll = UIScrollView(frame: window.bounds)
    scroll.contentSize = CGSize(width: 400, height: 2000)
    scroll.contentOffset.y = 300
    let keeper = PlaceKeeper()
    let probe = PlaceKeeperView.Probe()
    probe.keeper = keeper
    window.addSubview(scroll)
    window.isHidden = false
    scroll.addSubview(probe)
    defer { window.isHidden = true }

    keeper.hold()
    scroll.contentSize.height = 2600
    XCTAssertEqual(scroll.contentOffset.y, 900, "moved by what was added above")
    scroll.contentSize.height = 2600
    scroll.contentSize.height = 2700
    scroll.contentSize = scroll.contentSize
    XCTAssertEqual(scroll.contentOffset.y, 900, "and only once")

    // a newer hold replaces an older one; only the newer one moves anything
    keeper.hold()
    keeper.hold()
    scroll.contentSize.height = 2800
    XCTAssertEqual(scroll.contentOffset.y, 1000)
    scroll.contentSize.height = 2900
    XCTAssertEqual(scroll.contentOffset.y, 1000)
  }
}
