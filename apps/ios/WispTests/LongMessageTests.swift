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
}
