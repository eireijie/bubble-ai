import SwiftUI
import XCTest
@testable import Wisp

/**
 * A connector's logo is an SVG read by SVGShape.parse on the main thread, inside `path(in:)`.
 * Before, a character it didn't know (a "\r" from a Windows-saved file, junk, numbers after Z) was
 * neither skipped nor read, and the loop never moved on: the app froze until the watchdog killed it.
 */
final class SVGShapeTests: XCTestCase {
  /** Parses off the main thread and fails, instead of hanging the run, if it doesn't come back. */
  private func parse(_ d: String, file: StaticString = #filePath, line: UInt = #line) -> Path? {
    final class Box: @unchecked Sendable { var path: Path? }
    let done = expectation(description: "parse returns")
    let box = Box()
    Thread.detachNewThread {
      box.path = SVGShape.parse(d)
      done.fulfill()
    }
    let outcome = XCTWaiter().wait(for: [done], timeout: 5)
    XCTAssertEqual(outcome, .completed, "parse(\(d.debugDescription)) never returned", file: file, line: line)
    return outcome == .completed ? box.path : nil
  }

  func testWellFormedPathsStillParse() {
    XCTAssertEqual(parse("M0 0 L10 10")?.boundingRect, CGRect(x: 0, y: 0, width: 10, height: 10))
    XCTAssertEqual(parse("M0,0 h10 v10 h-10 z")?.boundingRect, CGRect(x: 0, y: 0, width: 10, height: 10))
    XCTAssertEqual(parse("M0 0L10 0 10 10")?.boundingRect, CGRect(x: 0, y: 0, width: 10, height: 10), "a repeated command needs no letter")
  }

  func testCarriageReturnsSeparateLikeAnyWhitespace() {
    XCTAssertEqual(parse("M0 0\rL10 10")?.boundingRect, CGRect(x: 0, y: 0, width: 10, height: 10))
    XCTAssertEqual(parse("M0 0\r\nL10 10\r\nZ")?.boundingRect, CGRect(x: 0, y: 0, width: 10, height: 10))
    XCTAssertEqual(parse("M0\u{A0}0 L10\u{2028}10")?.boundingRect, CGRect(x: 0, y: 0, width: 10, height: 10))
  }

  func testJunkStopsTheParseAndKeepsWhatCameBefore() {
    XCTAssertEqual(parse("M0 0 L10 10 ?? L20 20")?.boundingRect, CGRect(x: 0, y: 0, width: 10, height: 10))
    XCTAssertEqual(parse("M0 0 L10 10 # 5 5")?.boundingRect, CGRect(x: 0, y: 0, width: 10, height: 10))
    XCTAssertNotNil(parse("M0 0 L10 10 \u{1F642}"))
  }

  func testNumbersAfterZDoNotSpin() {
    XCTAssertEqual(parse("M0 0 L10 10 Z 5 5")?.boundingRect, CGRect(x: 0, y: 0, width: 10, height: 10))
  }

  func testNonASCIILettersAndDigitsAreNotCommands() {
    // "ß".uppercased() is "SS": Character("SS") would trap
    XCTAssertNotNil(parse("M0 0 ß 1 1"))
    XCTAssertNotNil(parse("M0 0 L٣ ٤"))
    XCTAssertNotNil(parse("M0 0 Ä1 1"))
  }

  func testCutOffInputEnds() {
    XCTAssertNotNil(parse("M0 0 A 5 5 0 1"), "an arc cut off before its flags")
    XCTAssertNotNil(parse("M0 0 A 5 5 0"))
    XCTAssertNotNil(parse("M0 0 L"))
    XCTAssertNotNil(parse("M-"))
    XCTAssertNotNil(parse("M1e"))
    XCTAssertEqual(parse("")?.isEmpty, true)
    XCTAssertEqual(parse(" \r\n\t ")?.isEmpty, true)
  }

  func testRandomJunkAlwaysReturns() {
    var rng = SystemRandomNumberGenerator()
    let alphabet = Array("MmLlHhVvCcSsQqTtAaZz0123456789.,-+eE \r\n\t\u{2028}ß٣?#\u{0301}")
    for _ in 0..<300 {
      let d = String((0..<Int.random(in: 0...60, using: &rng)).map { _ in alphabet.randomElement(using: &rng)! })
      XCTAssertNotNil(parse(d))
    }
  }
}
