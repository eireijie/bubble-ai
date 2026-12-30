import XCTest
@testable import Wisp

/** The phone agrees with core about what's private: the same table of box names, and the same text checks. */
final class PrivateWordsTests: XCTestCase {
  private struct Table: Decodable, Equatable { var `private`: [String]; var ordinary: [String] }

  private func table() throws -> Table {
    let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "private-boxes-table", withExtension: "json"))
    return try JSONDecoder().decode(Table.self, from: Data(contentsOf: url))
  }

  /** packages/core, when the tests run from the repository. */
  private func core(_ name: String) -> URL? {
    var url = URL(fileURLWithPath: #filePath)
    for _ in 0..<4 { url.deleteLastPathComponent() }
    url.append(path: "packages/core/src/\(name)")
    return FileManager.default.fileExists(atPath: url.path) ? url : nil
  }

  func testEveryPrivateBoxInTheTableIsPrivate() throws {
    let table = try self.table()
    XCTAssertGreaterThan(table.private.count, 80)
    for name in table.private { XCTAssertTrue(PrivateWords.namesSecret(name), name) }
  }

  func testEveryOrdinaryBoxInTheTableIsNot() throws {
    let table = try self.table()
    XCTAssertGreaterThan(table.ordinary.count, 50)
    for name in table.ordinary { XCTAssertFalse(PrivateWords.namesSecret(name), name) }
  }

  func testTheCopyOfTheTableIsCoresTable() throws {
    guard let file = core("private-boxes.json") else { throw XCTSkip("packages/core isn't here") }
    XCTAssertEqual(try table(), try JSONDecoder().decode(Table.self, from: Data(contentsOf: file)), "copy packages/core/src/private-boxes.json to WispTests/private-boxes-table.json")
  }

  func testTheWordsAreCoresWordsInItsOrder() throws {
    guard let file = core("private-boxes.ts") else { throw XCTSkip("packages/core isn't here") }
    let source = try String(contentsOf: file, encoding: .utf8)
    let start = try XCTUnwrap(source.range(of: "export const PRIVATE_BOX = new RegExp(\n  [\n"))
    let end = try XCTUnwrap(source.range(of: "].join(\"|\")", range: start.upperBound..<source.endIndex))
    let lines = source[start.upperBound..<end.lowerBound].split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
    let words = Pattern(#""(?:[^"\\]|\\.)*""#).matches(in: lines.joined(separator: "\n")).map { try? JSONDecoder().decode(String.self, from: Data($0.utf8)) }
    XCTAssertEqual(words, PrivateWords.privateBoxWords)
  }

  func testAKeyACardOrALineThatNamesASecretIsOne() {
    for text in ["sk-abcdefghij0123456789", "use ghp_abcdefghij0123456789ABCD here", "AKIAABCDEFGHIJKLMNOP", "eyJhbGciOi.eyJzdWIiOi.SflKxwRJ", "-----BEGIN RSA PRIVATE KEY-----",
                 "password: swordfish", "- **API key** = abc", "1. GitHub token: x", "the list\nPIN=4821", "4242 4242 4242 4242", "card 4111-1111-1111-1111 ok"] {
      XCTAssertTrue(PrivateWords.holdsSecret(text), text)
    }
    for text in ["the password is wrong", "Order 4242424242", "4242 4242 4242 4241", "token limit", "1766912345678", "a task-force-meeting-notes-2026"] {
      XCTAssertFalse(PrivateWords.holdsSecret(text), text)
    }
    XCTAssertTrue(PrivateWords.holdsKey("sk_live_abc"))
    XCTAssertFalse(PrivateWords.holdsKey("password: swordfish"))
  }

  func testOneMixedWordOrSixDigitsLooksPrivate() {
    for text in ["s3cretpw", "Xy7!kq9z", "118822", "  g1tmpass!  ", "4242424242424242"] { XCTAssertTrue(PrivateWords.looksPrivate(text), text) }
    for text in ["", "letmein", "red lamp", "sam@example.com", "shop.example/login", "~/Documents", "sales-2026.csv", "$1,200.50", "12/24/2026", "well-known", "a1b2"] {
      XCTAssertFalse(PrivateWords.looksPrivate(text), text)
    }
  }

  func testAutocompleteNamesPrivateBoxes() {
    for value in ["current-password", "section-pay cc-number", "one-time-code", "cc-exp-year"] { XCTAssertTrue(PrivateWords.isPrivateAutocomplete(value), value) }
    for value in ["email", "cc-name", "username", "new-passwords"] { XCTAssertFalse(PrivateWords.isPrivateAutocomplete(value), value) }
  }
}
