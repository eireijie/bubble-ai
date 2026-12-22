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

  func testAHugeCodeBlockStaysCodeInEveryPiece() {
    let code = (1...3000).map { "line \($0) of a long log" }
    let pieces = MarkdownText.pieces("```sh\n" + code.joined(separator: "\n") + "\n```")
    XCTAssertGreaterThan(pieces.count, 1)
    var seen: [String] = []
    for p in pieces {
      let segments = ChatMarkdown.segments(p.text)
      XCTAssertEqual(segments.count, 1)
      guard case .code(_, let body)? = segments.first else { return XCTFail("not code: \(p.text.prefix(40))") }
      seen += body.components(separatedBy: "\n")
    }
    XCTAssertEqual(seen, code)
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

  // MARK: a fence too long to copy at every cut

  /** Codex's case: a 3,000-backtick fence around 1,000 characters made 6,001- and 6,258-byte pieces. */
  func testAThreeThousandBacktickFenceStaysCapped() {
    let fence = String(repeating: "`", count: 3_000)
    let text = fence + "\n" + String(repeating: "a", count: 1_000) + "\n" + fence
    let pieces = MarkdownText.pieces(text)
    assertCapped(pieces)
    XCTAssertFalse(pieces.contains(where: \.reopened), "a fence that long is never copied")
    XCTAssertEqual(reassemble(pieces), text)
  }

  func testAFiveThousandBacktickFenceStaysCapped() {
    let fence = String(repeating: "`", count: 5_000)
    let body = (1...600).map { "row \($0) " + String(repeating: "z", count: 40) }.joined(separator: "\n\n")
    let text = "Look:\n\n" + fence + "\n" + body + "\n" + String(repeating: "q", count: 9_000) + "\n" + fence + "\n\nend"
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 5)
    assertCapped(pieces)
    XCTAssertEqual(reassemble(pieces), text, "every character is still there, in order")
    XCTAssertEqual(pieces.reduce(0) { $0 + $1.text.filter { $0 == "`" }.count }, 10_000, "the fences aren't copied")
  }

  /** Either side of the longest fence that is still copied at a cut, and the fences around it. */
  func testFenceLengthsAroundTheLimitStayCapped() {
    let longest = (MarkdownText.hardCap - MarkdownText.minLine) / 2 - 1
    for count in [3, 500, 2_000, longest, longest + 1, 3_000, 4_499, 4_500, 4_501, 5_000] {
      let fence = String(repeating: "`", count: count)
      let body = (1...200).map { "line \($0) " + String(repeating: "y", count: 60) }.joined(separator: "\n\n")
      let text = fence + "\n" + body + "\n" + String(repeating: "w", count: 7_000) + "\n" + fence
      let pieces = MarkdownText.pieces(text)
      for (i, p) in pieces.enumerated() {
        XCTAssertLessThanOrEqual(p.text.utf8.count, MarkdownText.hardCap, "fence \(count): piece \(i) of \(pieces.count)")
      }
      XCTAssertEqual(reassemble(pieces), text, "fence \(count)")
      if count <= longest { XCTAssertTrue(pieces.contains(where: \.reopened), "fence \(count) is still copied at cuts") }
      else { XCTAssertFalse(pieces.contains(where: \.reopened), "fence \(count) is not") }
    }
  }

  // MARK: a fence line with an info string (the closing and opened-again copies are the bare fence)

  /** Codex's case: a 2,121-backtick fence (the longest still copied) with a 300-character info string made a 4,543-byte first piece. */
  func testALongFenceWithAnInfoStringStaysCapped() {
    let fence = String(repeating: "`", count: 2_121)
    let text = fence + String(repeating: "x", count: 300) + "\n" + String(repeating: "a", count: 1_000) + "\n" + fence
    let pieces = MarkdownText.pieces(text)
    assertCapped(pieces)
    XCTAssertEqual(reassemble(pieces), text)
  }

  /** Fence lengths either side of the limit, each with info strings short to nearly a whole piece. */
  func testFencesWithInfoStringsAroundTheLimitStayCapped() {
    let longest = (MarkdownText.hardCap - MarkdownText.minLine) / 2 - 1
    for count in [3, 10, 1_000, longest - 1, longest, longest + 1, 3_000] {
      for info in [0, 5, 300, 1_000, 2_000, 2_378, 2_379, 2_380, 4_000, 4_490, 4_496 - count] where info >= 0 {
        let fence = String(repeating: "`", count: count)
        let opening = fence + String(repeating: "x", count: info)
        guard opening.utf8.count <= MarkdownText.hardCap else { continue }
        for body in [String(repeating: "a", count: 1_000),
                     (1...120).map { "line \($0) " + String(repeating: "y", count: 60) }.joined(separator: "\n\n")] {
          let text = "Intro\n\n" + opening + "\n" + body + "\n" + fence + "\n\nafter"
          let pieces = MarkdownText.pieces(text)
          for (i, p) in pieces.enumerated() {
            XCTAssertLessThanOrEqual(p.text.utf8.count, MarkdownText.hardCap, "fence \(count) info \(info): piece \(i) of \(pieces.count)")
          }
          XCTAssertEqual(reassemble(pieces), text, "fence \(count) info \(info)")
        }
      }
    }
  }

  /** An ordinary block with a language name is still closed and opened again at a cut. */
  func testAnOrdinaryFenceWithALanguageStillWraps() {
    let text = "```swift\n" + (1...400).map { "let v\($0) = \($0)" }.joined(separator: "\n") + "\n```"
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 1)
    XCTAssertTrue(pieces.dropFirst().allSatisfy(\.reopened))
    for p in pieces { XCTAssertEqual(fenceLines(p.text) % 2, 0) }
    assertCapped(pieces)
    XCTAssertEqual(reassemble(pieces), text)
  }

  /** ~~~ fences aren't code blocks to the splitter: their lines are cut like any other lines, and stay capped. */
  func testTildeFencesStayCapped() {
    for count in [3, 2_121, 3_000] {
      let fence = String(repeating: "~", count: count)
      for info in [0, 300, 1_500] {
        let body = (1...150).map { "row \($0) " + String(repeating: "z", count: 50) }.joined(separator: "\n\n")
        let text = fence + String(repeating: "x", count: info) + "\n" + body + "\n" + String(repeating: "q", count: 6_000) + "\n" + fence
        let pieces = MarkdownText.pieces(text)
        assertCapped(pieces)
        XCTAssertFalse(pieces.contains(where: \.reopened), "~~~ is never copied")
        XCTAssertEqual(reassemble(pieces), text, "tilde \(count) info \(info)")
      }
    }
  }
}
