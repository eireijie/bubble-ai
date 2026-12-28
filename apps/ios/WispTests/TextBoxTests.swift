import AVFoundation
import os
import Speech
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

  /** One layout pass asks for the same box at 272, 272.3 and 272.33: that's one answer, not three layouts. */
  func testAFractionOfAPointIsTheSameBox() {
    let measure = TextBoxMeasure()
    let heights = [272.0, 272.3, 272.3333333333333, 272.0].map { measure.height(essay, font: font, width: $0, lines: 1...8) }
    XCTAssertEqual(Set(heights).count, 1)
    XCTAssertEqual(measure.layouts, 1)
    _ = measure.height(essay, font: font, width: 200, lines: 1...8)
    XCTAssertEqual(measure.layouts, 2, "another width is laid out")
  }

  /** SwiftUI asks with no width, zero, infinity: none of them lays the text out one character per line. */
  func testWidthsThatCannotBeLaidOutGiveTheSmallestBox() {
    let measure = TextBoxMeasure()
    for width: CGFloat? in [nil, 0, 0.5, -10, .infinity, .nan] {
      XCTAssertEqual(measure.height(essay, font: font, width: width, lines: 1...8), ceil(line), "width \(String(describing: width))")
    }
    XCTAssertNil(TextBoxMeasure.usable(.infinity))
    // what it answers SwiftUI with
    XCTAssertEqual(PlainTextBox.width(.nan, has: 200), 200)
    XCTAssertEqual(PlainTextBox.width(-4, has: nil), 0)
    XCTAssertEqual(PlainTextBox.width(nil, has: 200), 200)
    XCTAssertEqual(PlainTextBox.width(0, has: 200), 0)
    XCTAssertEqual(PlainTextBox.width(320, has: 200), 320)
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

/** What ended the app at once rather than freezing it (found reading the code, 2026-12-23). */
final class SuddenEndTests: XCTestCase {
  /**
   * The audio thread calls the dictation tap. Written inside the main-actor Dictation, that closure belonged to the
   * main actor and Swift ended the app at the first buffer: tapping the microphone crashed it.
   */
  @MainActor func testTheDictationTapTakesSoundOnTheAudioThread() async throws {
    // a player stands in for the microphone, which a test machine may not have
    let engine = AVAudioEngine(), player = AVAudioPlayerNode()
    let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1))
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: format)
    try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 1024)
    let request = CountingRequest()
    Dictation.tap(player, format, into: request)
    try engine.start()
    let sound = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 44_100))
    sound.frameLength = 44_100
    player.scheduleBuffer(sound, completionHandler: nil)
    player.play()
    let out = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: engine.manualRenderingFormat, frameCapacity: 1024))
    let render = SendableBox((engine, out))
    try await Task.detached {
      for _ in 0..<40 { _ = try render.value.0.renderOffline(1024, to: render.value.1) }
    }.value
    try await Task.sleep(for: .milliseconds(300))
    player.removeTap(onBus: 0)
    engine.stop()
    XCTAssertGreaterThan(request.count.withLock { $0 }, 0, "the tap heard something, and the app is still here")
  }

  private final class CountingRequest: SFSpeechAudioBufferRecognitionRequest, @unchecked Sendable {
    let count = OSAllocatedUnfairLock(initialState: 0)
    override func append(_ buffer: AVAudioPCMBuffer) { count.withLock { $0 += 1 } }
  }
  private struct SendableBox<T>: @unchecked Sendable { let value: T; init(_ value: T) { self.value = value } }

  /** A small file can claim any size: unpacking one this wide would take 40 GB. */
  func testAPictureClaimingBillionsOfPixelsIsNotOpened() throws {
    // a PNG header for 100,000 x 100,000 pixels
    func chunk(_ type: String, _ data: Data) -> Data {
      func be(_ n: UInt32) -> Data { withUnsafeBytes(of: n.bigEndian) { Data($0) } }
      let body = Data(type.utf8) + data
      var crc: UInt32 = 0xFFFF_FFFF
      for byte in body { crc ^= UInt32(byte); for _ in 0..<8 { crc = crc & 1 == 1 ? (crc >> 1) ^ 0xEDB8_8320 : crc >> 1 } }
      return be(UInt32(data.count)) + body + be(crc ^ 0xFFFF_FFFF)
    }
    let side = withUnsafeBytes(of: UInt32(100_000).bigEndian) { Data($0) }
    let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) + chunk("IHDR", side + side + Data([8, 6, 0, 0, 0])) + chunk("IDAT", Data([0x78, 0x9C, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])) + chunk("IEND", Data())
    XCTAssertNil(Picture.decode(png, maxPixelSize: 780))
    XCTAssertNil(Picture.decode(Data("not a picture".utf8), maxPixelSize: 780))
  }

  func testAFileTooBigToSendIsNotRead() async throws {
    let url = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).mov")
    FileManager.default.createFile(atPath: url.path(), contents: nil)
    defer { try? FileManager.default.removeItem(at: url) }
    let handle = try FileHandle(forWritingTo: url)
    try handle.truncate(atOffset: UInt64(Store.mostUploadBytes) + 1)
    try handle.close()
    do { _ = try await Store.read(url); XCTFail("read a file the hub refuses") } catch let e as API.Failure { XCTAssertEqual(e.status, 413) }
  }

  /** Values the hub or a third party could send that used to trap. */
  func testOddValuesAreShownNotFatal() throws {
    let big = try JSONDecoder().decode([FrontValue].self, from: Data("[1e30, 3, 2.5]".utf8))
    XCTAssertEqual(big[1], .text("3"))
    XCTAssertEqual(big[2], .text("2.5"))
    let svg = "<svg viewBox='0 0 10 10'><path d='M0 0 A1e999 1e999 0 0 1 5 5 A1e200 1e200 0 0 1 9 9'/></svg>"
    _ = SVGShape.logo(from: Data(svg.utf8))
  }
}
