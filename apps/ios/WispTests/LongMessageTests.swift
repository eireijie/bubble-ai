import SwiftUI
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

  /**
   * A message is never wider than its room, not by a fraction of a point either: 0.3 too wide, and the page lays itself
   * out anew at 310.3, 310.33 and 310.63, with every message on it and the message box (leaving a chat took twice as long).
   */
  @MainActor func testBlocksStayWithinTheirRoom() {
    let words = "The venue has a **step-free entrance**, a room for thirty, and `catering` from [next door](https://example.com/menu). "
    let samples = ["- \(words)\n  - \(words)\n- short", "1. \(words)\n10. \(words)", "> \(words)\n> - \(words)", "## \(words)\n\n\(words)\n\n- \(words)"]
    for text in samples {
      for width in stride(from: 280.0, through: 340.0, by: 5.0) {
        let asked = Asked()
        let host = UIHostingController(rootView: Ask(width: width, asked: asked) { MarkdownText(text, selectable: false).environment(\.inBubble, true) })
        _ = host.sizeThatFits(in: CGSize(width: 1000, height: 100_000))
        XCTAssertGreaterThan(asked.width, 200)
        XCTAssertLessThanOrEqual(asked.width, width, "\(text.prefix(12))… in \(width)")
      }
    }
  }

  private final class Asked { var width: CGFloat = 0 }
  /** what a view says it needs in a room this wide (a hosting controller cuts that to the room before anyone sees it) */
  private struct Ask: Layout {
    var width: CGFloat
    var asked: Asked
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
      let size = subviews[0].sizeThatFits(ProposedViewSize(width: width, height: nil))
      asked.width = max(asked.width, size.width)
      return size
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
      subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(width: width, height: nil))
    }
  }
}

/** A message's headings, lists, tables and code are drawn, not shown as signs. */
final class MessageBlocksTests: XCTestCase {
  func testPlainWritingIsStillOneText() {
    for plain in ["", "hi", "Two lines\nof words\n\nand **bold** `code` [a](https://a.com)", "#hashtag | a pipe, 3-4 and ```inline``` code", "a\n--\nb"] {
      XCTAssertNil(DrawnBlock.of(plain), plain)
      XCTAssertFalse(MarkdownText.laidOut(plain), plain)
    }
  }

  func testBlocksAreFound() {
    XCTAssertEqual(MarkdownBlock.split("```js\nconst a = 1;\n\nif (a) {\n  go();\n}\n```"), [.code("const a = 1;\n\nif (a) {\n  go();\n}")])
    XCTAssertEqual(MarkdownBlock.split("1. Run:\n   ```\n   make\n     all\n   ```"), [.item(marker: "1.", text: "Run:", indent: 0), .code("make\n  all")])
    XCTAssertEqual(MarkdownBlock.split("a\n\n---\n* * *\n___"), [.paragraph("a"), .rule, .rule, .rule])
    XCTAssertEqual(MarkdownBlock.split("Title\n---\n## Closed ##\n## C#"), [.heading(2, "Title"), .heading(2, "Closed"), .heading(2, "C#")])
  }

  func testTables() {
    XCTAssertEqual(MarkdownBlock.split("| Fruit | N |\n|:---|--:|\n| Pear \\| Fig | 2 |\n| Plum |\nafter"),
                   [.table([["Fruit", "N"], ["Pear | Fig", "2"], ["Plum"]], [.leading, .trailing]), .paragraph("after")])
    XCTAssertEqual(MarkdownBlock.split("a | b\n--|:-:\n1 | 2 | extra"), [.table([["a", "b"], ["1", "2"]], [.leading, .center])])
    // a pipe in a sentence, and a delimiter that doesn't fit the header, are words
    XCTAssertEqual(MarkdownBlock.split("a | b\nc | d"), [.paragraph("a | b\nc | d")])
    XCTAssertEqual(MarkdownBlock.split("| a | b |\n|---|"), [.paragraph("| a | b |\n|---|")])
  }

  func testAShortRowIsFilledOutOnlyWhenItIsDrawn() {
    guard case .table(let rows, _)? = DrawnBlock.of("|a|b|c|\n|-|-|-|\n|1|")?.first else { return XCTFail("not a table") }
    XCTAssertEqual(rows.map(\.count), [3, 3])
  }

  func testAWideTableOverEmptyRowsStaysAsSmallAsTheMessage() {
    let head = String(repeating: "|a", count: 140) + "|\n" + String(repeating: "|-", count: 140) + "|\n"
    // rows of nothing, and rows of empty cells with one word at the far end
    for row in ["|", String(repeating: "|", count: 140) + "x|"] {
      let text = head + String(repeating: row + "\n", count: 12_000 / (row.count + 1))
      let began = Date()
      for piece in MarkdownText.pieces(text) {
        guard case .code(let drawn)? = DrawnBlock.of(piece.drawn)?.first else { return XCTFail("a big table is one block of text") }
        XCTAssertLessThan(drawn.utf8.count, 5 * piece.drawn.utf8.count + 4_000)
      }
      XCTAssertLessThan(MarkdownBlock.words(text).utf8.count, 2 * text.utf8.count)
      XCTAssertLessThan(Date().timeIntervalSince(began), 1)
    }
  }

  func testCodePastTheMostBlocksKeepsEveryCharacter() {
    let code = "__init__ = a**2 + b**2"
    for tail in ["```\n" + code + "\n```", "> ```\n> " + code + "\n> ```"] {
      guard case .text(let rest)? = DrawnBlock.of(String(repeating: "- x\n", count: DrawnBlock.mostBlocks) + "\n" + tail)?.last else { return XCTFail("no rest") }
      XCTAssertTrue(String(rest.characters).contains(code), String(rest.characters))
    }
  }

  func testATableWithAShortDelimiterIsNeverAHeaderForLaterPieces() {
    let rows = (1...600).map { "row \($0) | some words here" }.joined(separator: "\n")
    for head in ["| a | b | c |\n|---|---|", "> a | b\n|---|---|", "# a | b\n|---|---|"] {
      let pieces = MarkdownText.pieces(head + "\n" + rows)
      XCTAssertGreaterThan(pieces.count, 2)
      XCTAssertTrue(pieces.allSatisfy { $0.head == nil }, head)
    }
  }

  @MainActor func testALoneLineHasTheHeightOfALineAndAQuoteIsMarkedEditedOnce() {
    func height(_ text: String, edited: Bool = false) -> CGFloat {
      UIHostingController(rootView: MarkdownText(text, edited: edited)).sizeThatFits(in: CGSize(width: 300, height: CGFloat.greatestFiniteMagnitude)).height
    }
    for line in ["---", "***", "> ---"] { XCTAssertGreaterThan(height(line), 15, line) }
    XCTAssertEqual(height("> a quoted line", edited: true), height("> a quoted line"), accuracy: 2)
  }

  func testListsNestByTheirIndent() {
    guard case .item(_, let a, _)? = DrawnBlock.of("- a\n  - b\n    - c\n  - d\n- e")?[0] else { return XCTFail("not a list") }
    XCTAssertEqual(a, 0)
    XCTAssertEqual(DrawnBlock.of("- a\n  - b\n    - c\n  - d\n- e")?.map { if case .item(_, let level, _) = $0 { level } else { -1 } }, [0, 1, 2, 1, 0])
  }

  func testHugeTablesAndListsStayCheap() {
    let table = "|a|b|\n|-|-|\n" + String(repeating: "|1|22|\n", count: 500)
    guard case .code(let text)? = DrawnBlock.of(table)?.first else { return XCTFail("a big table is one block of text") }
    XCTAssertTrue(text.hasPrefix("a  b\n1  22\n"))
    let list = String(repeating: "- x\n", count: 1_000)
    XCTAssertEqual(DrawnBlock.of(list)?.count, DrawnBlock.mostBlocks + 1)
  }

  func testATableCutBetweenPiecesKeepsItsHeader() {
    let text = "| Name | Note |\n|---|---|\n" + (1...600).map { "| row \($0) | some words here |" }.joined(separator: "\n")
    let pieces = MarkdownText.pieces(text)
    XCTAssertGreaterThan(pieces.count, 2)
    XCTAssertEqual(pieces.map(\.text).joined(separator: "\n"), text, "the words are untouched")
    for p in pieces {
      XCTAssertEqual(MarkdownBlock.split(p.drawn).count, 1)
      XCTAssertLessThanOrEqual(p.drawn.utf8.count, MarkdownText.hardCap + MarkdownText.longestHead + 1)
    }
    XCTAssertTrue(pieces.dropFirst().allSatisfy { $0.head == "| Name | Note |\n|---|---|" })
  }

  func testEveryPieceOfACutBlockIsStillCode() {
    let lines = (1...700).map { "# line \($0) | x" }.joined(separator: "\n\n")
    for text in ["```sh\n" + lines + "\n```", "~~~\n" + lines + "\n~~~", "````md\n```\n" + lines + "\n```\n````"] {
      let pieces = MarkdownText.pieces(text)
      XCTAssertGreaterThan(pieces.count, 1)
      for (i, p) in pieces.enumerated() {
        let blocks = MarkdownBlock.split(p.drawn)
        XCTAssertTrue(blocks.count == 1 && { if case .code = blocks[0] { true } else { false } }(), "piece \(i) of \(text.prefix(8))")
        XCTAssertEqual(p.joinsAbove, i > 0)
      }
    }
  }

  func testAPreviewHasTheWordsWithoutTheSigns() {
    let body = "## Plan\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\n> - [x] done\n\n```js\ngo();\n```"
    XCTAssertEqual(SearchText.clean(MarkdownBlock.words(body)), "Plan a b 1 2 done go();")
  }
}

/** A path in a message's link opens inside the app; only web, mail and phone addresses leave it. */
final class MessageLinkTests: XCTestCase {
  private let who = MessageLink.Owners(me: "agents/agt_1", person: "people/usr_1")

  /** what a link written this way asks for, through the Markdown parser a message goes through */
  private func ref(_ link: String) -> MessageLink.Ref? {
    let text = MarkdownText.parse("[x](\(link))")
    return text.runs.compactMap(\.link).first.flatMap(MessageLink.inApp).map { MessageLink.parse($0, who) }
  }

  func testTheWaysAPathIsWritten() {
    for link in ["shared/x.pdf", "/shared/x.pdf", "./shared/x.pdf", "Shared/x.pdf", "files/shared/x.pdf", "bubble-file://shared/x.pdf", "bubble-file:///shared/x.pdf", "file://shared/x.pdf", "sandbox:/shared/x.pdf", "shared/x.pdf:12", "shared/x.pdf#L12-L20", "#/files/shared/x.pdf"] {
      XCTAssertEqual(ref(link)?.files.first, "shared/x.pdf", link)
    }
    XCTAssertEqual(ref("me/notes/a.md")?.files.first, "agents/agt_1/notes/a.md")
    XCTAssertEqual(ref("person/Taxes.pdf")?.files.first, "people/usr_1/Taxes.pdf")
    XCTAssertEqual(ref("teams/Design%20crew/a.pdf")?.files.first, "teams/Design crew/a.pdf")
    XCTAssertEqual(ref("shared/Scanned letter.pdf")?.files.first, "shared/Scanned letter.pdf")
    XCTAssertEqual(ref("<shared/Report #2.pdf>")?.files.first, "shared/Report #2.pdf")
    XCTAssertEqual(ref("#/vault/shared/a.md")?.files, [])
    XCTAssertEqual(ref("#/vault/shared/a.md")?.notes, ["shared/a.md"])
    XCTAssertEqual(ref("/api/files/fil_9")?.fileId, "fil_9")
    for web in ["https://a.com/shared/x.pdf", "HTTP://a.com", "mailto:a@b.co", "tel:123", "//a.com/x"] { XCTAssertNil(ref(web), web) }
  }

  func testNothingElseIsLookedUp() {
    for link in ["../secret", "shared/../people/usr_2/x.pdf", "shared/%2e%2e/x.pdf", "shared/a%5Cb.pdf", "shared/a%00.pdf", "/Users/x/shared/report.pdf", "~/shared/report.pdf", "javascript:alert(1)", "bubble://pair?code=1", "report.pdf"] {
      let found = ref(link)
      XCTAssertNotNil(found, "\(link) stays in the app")
      XCTAssertEqual(found?.files.filter { !$0.contains("%") }, [], link)
    }
    XCTAssertEqual(MessageLink.parse("person/a.pdf", .init()).files, [])
    XCTAssertEqual(MessageLink.parse("shared/a..b.pdf", who).files, ["shared/a..b.pdf"])
  }

  func testAnAttachmentIsFoundByNameOrItsAddress() {
    let files = [MessageLink.File(id: "f1", name: "Plan.pdf")]
    XCTAssertEqual(MessageLink.attached(MessageLink.parse("/Users/x/out/plan.pdf", who), in: files)?.id, "f1")
    XCTAssertEqual(MessageLink.attached(MessageLink.parse("/api/files/f1", who), in: files)?.id, "f1")
    XCTAssertNil(MessageLink.attached(MessageLink.parse("shared/plan.md", who), in: files))
  }

  func testANoteIsMatchedAsTheWebDoes() {
    let notes = ["agents/agt_1/Ideas.md", "shared/Plan.md"]
    XCTAssertEqual(MessageLink.note("Shared/plan", in: notes, agents: []), "shared/Plan.md")
    XCTAssertEqual(MessageLink.note("agents/@nova/ideas.md", in: notes, agents: [(id: "agt_1", handle: "nova")]), "agents/agt_1/Ideas.md")
    XCTAssertNil(MessageLink.note("shared/other", in: notes, agents: []))
    XCTAssertTrue(MessageLink.isTopFolder("shared"))
    XCTAssertTrue(MessageLink.isTopFolder("teams/web"))
    XCTAssertFalse(MessageLink.isTopFolder("shared/x"))
  }

  func testCodeIsNotRewrittenForSpaces() {
    for code in ["`[a](shared/a b.pdf)`", "`[[House rules]]`", "\\[[House rules]]"] { XCTAssertEqual(MessageLink.written(code), code) }
    XCTAssertEqual(MessageLink.written("see [a](shared/a b.pdf)."), "see [a](<shared/a b.pdf>).")
    for plain in ["[a](https://x.com/a b)", "[a](shared/a.md \"T\")", "(not a link) [x] (y z)"] { XCTAssertEqual(MessageLink.written(plain), plain) }
  }

  func testWordsThatAreNoPathStayOnScreen() {
    for words in ["Call f[x](t - 0.5) then stop", "[Note](ask Sam about the bill from example.com) thanks", "[Update](fixed the typo in README.md)", "[a](/ hour, see plan.md)"] {
      XCTAssertEqual(MessageLink.written(words), words)
      XCTAssertEqual(String(MarkdownText.parse(words).characters), words)
    }
    for (link, name) in [("[My Report.pdf](out/My Report.pdf)", "My Report.pdf"), ("[My Report](out/My Report.pdf)", "My Report.pdf"), ("[a](/Users/x/My Report.pdf)", "My Report.pdf"), ("[a](shared/My Plan.md#Goals)", "My Plan.md")] {
      let url = MarkdownText.parse(link).runs.compactMap(\.link).first
      XCTAssertEqual(url.flatMap(MessageLink.inApp).map { MessageLink.parse($0, who).names.first }, name, link)
    }
  }

  func testAnAttachedFileCanBeLinkedByItsName() throws {
    func message(_ body: String) throws -> Message {
      try JSONDecoder().decode(Message.self, from: Data(#"{"id":"m","channelId":"c","author":{"kind":"agent","id":"a"},"body":"\#(body)","parts":[{"type":"file","fileId":"f","name":"Weekly report.md","mime":"text/markdown","size":4}],"createdAt":"2026-01-01T00:00:00.000Z"}"#.utf8))
    }
    XCTAssertEqual(MessageLink.body(try message("See [the report](Weekly report.md).")), "See [the report](<Weekly report.md>).")
    for same in ["See [the report](Other report.md).", "Weekly report.md", "[a](x) Weekly report.md"] { XCTAssertEqual(MessageLink.body(try message(same)), same) }
  }

  func testANotesNameIsALink() {
    let text = MarkdownText.parse("They're in [[House rules]], and [[me/ideas#Later|my *ideas*]].")
    XCTAssertEqual(String(text.characters), "They're in House rules, and my ideas.")
    XCTAssertEqual(text.runs.compactMap(\.link).compactMap(MessageLink.inApp).compactMap(MessageLink.noteName).first, "House rules")
    XCTAssertEqual(text.runs.compactMap(\.link).compactMap(MessageLink.inApp).compactMap(MessageLink.noteName).last, "me/ideas")
    for name in ["Why? 100% [no", "a/b & c", "Überblick 🌍"] where !name.contains("[") {
      XCTAssertEqual(MarkdownText.parse("[[\(name)]]").runs.compactMap(\.link).first.flatMap(MessageLink.inApp).flatMap(MessageLink.noteName), name)
    }
    for raw in ["[[]]", "[[ ]]", "[[a", "[[a]"] { XCTAssertEqual(String(MarkdownText.parse(raw).characters), raw) }
    XCTAssertNil(MessageLink.noteName("shared/x.md"))
    XCTAssertEqual(SearchText.clean("They're in [[House rules]] and [[a/b|the other]]."), "They're in House rules and the other.")
  }

  func testSourcesAndCodeInDoubleBracketsStayAsWritten() {
    let text = MarkdownText.parse("Paris is the capital[[1]](https://en.wikipedia.org/wiki/Paris), see [[2]](https://b.com).")
    XCTAssertEqual(String(text.characters), "Paris is the capital[1], see [2].")
    XCTAssertEqual(text.runs.compactMap(\.link).map(\.absoluteString), ["https://en.wikipedia.org/wiki/Paris", "https://b.com"])
    for code in ["Run if [[ -z $x ]]; then echo; fi", "df[[name]]", "grid = [[0]]", "m = [[1, 2.5]]", #"a = [["x","y"]]"#, "[[$x]]"] {
      XCTAssertEqual(MessageLink.written(code), code)
      XCTAssertEqual(SearchText.clean("so " + code), "so " + code)
    }
    XCTAssertEqual(SearchText.clean("Paris is the capital[[1]](https://en.wikipedia.org/wiki/Paris_(city))."), "Paris is the capital[1].")
    XCTAssertEqual(MarkdownText.parse("[[Page]](draft)").runs.compactMap(\.link).first.flatMap(MessageLink.inApp).flatMap(MessageLink.noteName), "Page")
    for name in ["2026-12-26", "Plan 2", "C# notes".replacingOccurrences(of: "#", with: "")] {
      XCTAssertEqual(MarkdownText.parse("([[\(name)]])").runs.compactMap(\.link).first.flatMap(MessageLink.inApp).flatMap(MessageLink.noteName), name)
    }
  }

  func testAPicturesWordsLinkToIt() {
    let text = MarkdownText.parse("![chart](shared/My Chart.png) and ![](https://a.com/x.png)")
    XCTAssertEqual(String(text.characters), "chart and Image")
    XCTAssertEqual(text.runs.compactMap(\.link).first.flatMap(MessageLink.inApp).map { MessageLink.parse($0, who).files.first }, "shared/My Chart.png")
  }

  func testAHeadingInAFileIsTheFile() {
    XCTAssertEqual(ref("shared/Plan.md#Goals")?.files.first, "shared/Plan.md")
    XCTAssertEqual(ref("<shared/Report #2.pdf>")?.files.first, "shared/Report #2.pdf")
  }

  func testNoneOfSeveralAttachmentsWithOneNameIsPicked() {
    let files = [MessageLink.File(id: "f1", name: "notes.txt"), MessageLink.File(id: "f2", name: "Notes.txt")]
    let link = MessageLink.parse("/Users/k/v2/notes.txt", who)
    XCTAssertNil(MessageLink.attached(link, in: files))
    XCTAssertEqual(MessageLink.named(link, in: files).count, 2)
    XCTAssertEqual(MessageLink.attached(MessageLink.parse("/api/files/f2", who), in: files)?.id, "f2")
    XCTAssertNil(MessageLink.attached(MessageLink.parse("other.txt", who), in: files))
  }
}
