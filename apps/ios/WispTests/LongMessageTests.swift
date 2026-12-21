import XCTest
@testable import Wisp

/** A long message is drawn in pieces, so one reply never becomes one huge image. */
final class LongMessageTests: XCTestCase {
  private func paragraphs(_ n: Int) -> [String] {
    (1...n).map { "Paragraph \($0) **bold** and `code`. " + String(repeating: "Lorem ipsum dolor sit amet. ", count: 8) }
  }

  func testShortMessageIsOnePiece() {
    let text = "Hello\n\nthere"
    XCTAssertEqual(MarkdownText.pieces(text), [.init(text: text)])
  }

  func testLongMessageCutsAtBlankLinesWithoutLosingWords() {
    let paras = paragraphs(80)
    let text = paras.joined(separator: "\n\n")
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 5)
    XCTAssertFalse(pieces[0].gap)
    XCTAssertTrue(pieces.dropFirst().allSatisfy(\.gap))
    // every cut is at a blank line: joining with one blank line gives the message back
    XCTAssertEqual(pieces.map(\.text).joined(separator: "\n\n"), text)
    XCTAssertTrue(pieces.allSatisfy { $0.text.utf8.count < MarkdownText.pieceSize * 2 })
  }

  func testNeverCutsInsideACodeBlock() {
    let block = "```\n" + (1...200).map { "line \($0)" }.joined(separator: "\n\n") + "\n```"
    let text = paragraphs(10).joined(separator: "\n\n") + "\n\n" + block + "\n\nafter"
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 1)
    // each piece opens and closes its own ``` fences
    for p in pieces { XCTAssertEqual(p.text.components(separatedBy: "\n").filter { $0.hasPrefix("```") }.count % 2, 0) }
  }

  func testOneHugeParagraphIsCutAtLineBreaks() {
    let text = (1...3000).map { "line \($0) of a long log" }.joined(separator: "\n")
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 1)
    XCTAssertTrue(pieces.allSatisfy { !$0.gap })
    XCTAssertEqual(pieces.map(\.text).joined(separator: "\n"), text)
  }

  // MARK: messages that used to slip through as one piece (one giant image: a Jetsam risk)

  /** The pieces put back together: their breaks, and the fences a cut inside a ``` block added, undone. */
  private func reassemble(_ pieces: [MarkdownText.Piece]) -> String {
    var texts = pieces.map(\.text)
    for i in texts.indices where pieces[i].reopened {
      // the opened-again fence starts this piece, and the piece before closes the block on its last line
      texts[i] = String(texts[i].drop { $0 != "\n" }.dropFirst())
      if let cut = texts[i - 1].lastIndex(of: "\n") { texts[i - 1] = String(texts[i - 1][..<cut]) }
    }
    var out = ""
    for (i, p) in pieces.enumerated() {
      if i > 0 { out += p.continues ? "" : p.gap ? "\n\n" : "\n" }
      out += texts[i]
    }
    return out
  }

  private func assertCapped(_ pieces: [MarkdownText.Piece], file: StaticString = #filePath, line: UInt = #line) {
    for (i, p) in pieces.enumerated() {
      XCTAssertLessThanOrEqual(p.text.utf8.count, MarkdownText.hardCap, "piece \(i) of \(pieces.count)", file: file, line: line)
    }
  }

  private func fenceLines(_ text: String) -> Int {
    text.split(separator: "\n", omittingEmptySubsequences: false).filter { $0.trimmingCharacters(in: .whitespaces).hasPrefix("```") }.count
  }

  func testWindowsLineEndsAreLineBreaks() {
    let text = (1...800).map { "2026-12-20 10:00:\($0) INFO a line of a Windows log" }.joined(separator: "\r\n")
    XCTAssertEqual(text.split(separator: "\n").count, 1, "\\r\\n is one Character, never equal to \\n")
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 5)
    assertCapped(pieces)
    XCTAssertFalse(pieces.contains { $0.text.contains("\r") })
    XCTAssertEqual(reassemble(pieces), text.replacingOccurrences(of: "\r\n", with: "\n"))
  }

  func testWindowsParagraphsStillCutAtBlankLines() {
    let text = paragraphs(60).joined(separator: "\r\n\r\n")
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 3)
    XCTAssertTrue(pieces.dropFirst().allSatisfy(\.gap))
    XCTAssertEqual(reassemble(pieces), text.replacingOccurrences(of: "\r\n", with: "\n"))
  }

  func testOtherLineBreaksCount() {
    let text = (1...600).map { "line \($0) with an old Mac line end" }.joined(separator: "\r") + "\u{2028}" + (1...600).map { "line \($0) after a line separator" }.joined(separator: "\u{2028}")
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 5)
    assertCapped(pieces)
  }

  /** A code block double-spaced all the way down was never cut: every line had a blank line before it. */
  func testACodeBlockWithBlankLinesIsCutAndEachPieceIsStillCode() {
    let block = "```swift\n" + (1...900).map { "let value\($0) = compute(\($0))" }.joined(separator: "\n\n") + "\n```"
    let text = "Here it is:\n\n" + block + "\n\nThat's all."
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 5)
    assertCapped(pieces)
    for p in pieces { XCTAssertEqual(fenceLines(p.text) % 2, 0, "each piece opens and closes its own fences") }
    XCTAssertTrue(pieces.contains(where: \.reopened))
    XCTAssertEqual(reassemble(pieces), text)
  }

  func testALongFenceKeepsItsBackticks() {
    let block = "`````\n" + (1...2_000).map { "x\($0)" }.joined(separator: "\n\n") + "\n`````"
    let pieces = MarkdownText.pieces(block)
    XCTAssertGreaterThan(pieces.count, 1)
    for p in pieces { XCTAssertTrue(p.text.hasPrefix("`````")); XCTAssertTrue(p.text.hasSuffix("`````")) }
    XCTAssertEqual(reassemble(pieces), block)
  }

  func testOneGiantLineIsCutInsideTheLine() {
    let text = String(repeating: "abcdefghij", count: 2_000)
    let pieces = MarkdownText.pieces(text)
    XCTAssertEqual(pieces.count, Int((Double(text.utf8.count) / Double(MarkdownText.hardCap)).rounded(.up)))
    assertCapped(pieces)
    XCTAssertTrue(pieces.dropFirst().allSatisfy(\.continues))
    XCTAssertEqual(reassemble(pieces), text)
  }

  func testAGiantLineBetweenParagraphs() {
    let family: Character = "👨‍👩‍👧" // five scalars, one Character
    let text = paragraphs(3).joined(separator: "\n\n") + "\n\n" + String(repeating: "é漢\(family)", count: 3_000) + "\nafter"
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 10)
    assertCapped(pieces)
    XCTAssertEqual(reassemble(pieces), text)
    // cut at Character boundaries: an emoji cut in two would leave neither piece holding it whole
    XCTAssertEqual(pieces.reduce(0) { $0 + $1.text.filter { $0 == family }.count }, 3_000)
  }

  func testAGiantLineInsideACodeBlock() {
    let text = "```\n" + String(repeating: "0123456789", count: 2_000) + "\n```"
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 4)
    assertCapped(pieces)
    for p in pieces { XCTAssertEqual(fenceLines(p.text) % 2, 0) }
    XCTAssertEqual(reassemble(pieces), text)
  }

  func testOneCharacterBiggerThanAPiece() {
    // one base letter with 5,000 combining accents is a single Character of 10,001 bytes
    let huge = "a" + String(repeating: "\u{0301}", count: 5_000)
    let text = "before\n" + huge + "\nafter"
    let pieces = MarkdownText.pieces(text)
    assertCapped(pieces)
    XCTAssertEqual(reassemble(pieces).unicodeScalars.count, text.unicodeScalars.count)
  }

  func testThousandsOfBlankLinesStayCapped() {
    let text = "top\n" + String(repeating: "\n", count: 12_000) + "bottom"
    assertCapped(MarkdownText.pieces(text))
  }

  func testAnUnclosedBlockAtTheEndIsLeftAsWritten() {
    let text = paragraphs(10).joined(separator: "\n\n") + "\n\n```\n" + (1...400).map { "still streaming \($0)" }.joined(separator: "\n")
    let pieces = MarkdownText.pieces(text)
    assertCapped(pieces)
    XCTAssertFalse(pieces.last!.text.hasSuffix("\n```"), "no closing fence is made up at the end")
    XCTAssertEqual(reassemble(pieces), text)
  }
}
