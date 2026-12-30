import Foundation

// The things pointed at in a message box, as plain data: how many, their numbers (always 1..n in
// order), the numbers in the words that mean one of them (and so move with it), and what of them is
// sent. The web's components/composer/pickText.ts, without its paste and HTML parts.
// No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** A pick in a message box: the pick itself, and its pictures' bytes (JPEG) until it's sent. In memory only. */
struct DraftPick: Hashable, Identifiable, Sendable {
  var pick: ScreenPick
  var image: Data? = nil
  var around: Data? = nil

  var id: String { pick.id }
  var n: Int { pick.n }
  var name: String { pick.name }
}

enum PickText {
  /** One message points at nine things at most: each is numbered with one digit. */
  static let maxInBox = 9
  static let tooMany = "Up to \(maxInBox) at a time."

  /**
   * More typed words, after what's there: a space between them unless one's already, or they're
   * punctuation. Words that `follows` were typed on from the last ones, maybe inside a word: none then.
   */
  static func joinText(_ a: String, _ b: String, follows: Bool = false) -> String {
    let joinsItself = a.unicodeScalars.last.map(CharacterSet.whitespacesAndNewlines.contains) == true
      || b.unicodeScalars.first.map { CharacterSet.whitespacesAndNewlines.contains($0) || ".,!?;:)".unicodeScalars.contains($0) } == true
    return follows || a.isEmpty || b.isEmpty || joinsItself ? a + b : "\(a) \(b)"
  }

  /** A number in the words that means a pick. */
  struct Numeral: Equatable {
    var range: Range<String.Index>
    var n: Int
  }

  /** Whether one character (none past either end) is one of these. */
  private struct Chars: Sendable {
    let re: NSRegularExpression
    init(_ pattern: String) { re = try! NSRegularExpression(pattern: pattern) }
    func callAsFunction(_ c: Unicode.Scalar?) -> Bool {
      guard let c else { return false }
      let s = String(c)
      return re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }
  }

  /** Letters that make a number part of a word ("v1", "1st"). Not Chinese or Japanese, which don't space words. */
  private static let letter = Chars(#"[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Georgian}]"#)
  /** A price, a tag, a path, a negative number: what stands right before it. */
  private static let before = Chars(#"[\p{Sc}#@_%+=/\\~−-]"#)
  private static let digit = Chars("[0-9]")
  private static let separator = Chars("[.,:]")
  private static let sum = Chars(#"[-−/+×*=]"#)
  private static let digitOrLatin = Chars(#"[0-9\p{Script=Latin}]"#)
  private static let unit = Chars(#"[\p{Sc}%‰°_]"#)
  private static let space = Chars(#"\s"#)

  private static func standsAlone(_ text: [Unicode.Scalar], _ from: Int, _ to: Int) -> Bool {
    func at(_ i: Int) -> Unicode.Scalar? { text.indices.contains(i) ? text[i] : nil }
    let b3 = at(from - 3), b2 = at(from - 2), b1 = at(from - 1)
    let a1 = at(to), a2 = at(to + 1)
    if letter(b1) || letter(a1) || digit(a1) { return false }
    if before(b1) || unit(a1) { return false }
    // "1.5", "1,000", "10:1", "1-2" and "1/2" are one thing, not two
    if separator(b1) && digit(b2) { return false }
    if separator(a1) && digit(a2) { return false }
    if sum(a1) && digitOrLatin(a2) { return false }
    // ".5", "p.1", "x[1]", "f(1)"
    if b1 == "." && (b2 == nil || space(b2) || b2 == "(" || (letter(b2) && !letter(b3))) { return false }
    if (b1 == "(" || b1 == "[") && (letter(b2) || b2 == ")" || b2 == "]") { return false }
    // the number of a list item: "1. Call them" or "2) Send it" at the start of a line
    if (a1 == "." || a1 == ")") && (a2 == nil || space(a2)) {
      let line = text[..<from].reversed().prefix { $0 != "\n" }
      if line.allSatisfy({ space($0) }) { return false }
    }
    return true
  }

  /** The numbers in the words that mean a pick: a one or two digit number standing on its own. */
  static func numeralsIn(_ text: String, _ numbers: Set<Int>) -> [Numeral] {
    guard !numbers.isEmpty else { return [] }
    let scalars = Array(text.unicodeScalars)
    var found: [Numeral] = []
    var i = 0
    var index = text.unicodeScalars.startIndex
    while i < scalars.count {
      guard digit(scalars[i]) else { i += 1; text.unicodeScalars.formIndex(after: &index); continue }
      var end = i
      while end < scalars.count && digit(scalars[end]) { end += 1 }
      let upper = text.unicodeScalars.index(index, offsetBy: end - i)
      let digits = String(text.unicodeScalars[index..<upper])
      if digits.count <= 2, let n = Int(digits), digits == String(n), numbers.contains(n), standsAlone(scalars, i, end) {
        found.append(Numeral(range: index..<upper, n: n))
      }
      i = end
      index = upper
    }
    return found
  }

  /** Rewrite the numbers that mean picks, all at once (swapping two is safe). Nothing else changes. */
  static func rewriteNumerals(_ text: String, _ numbers: Set<Int>, _ to: (Int) -> String) -> String {
    var out = ""
    var from = text.startIndex
    for m in numeralsIn(text, numbers) {
      out += String(text.unicodeScalars[from..<m.range.lowerBound]) + to(m.n)
      from = m.range.upperBound
    }
    return out + String(text.unicodeScalars[from...])
  }

  private static func numbered(_ picks: [DraftPick]) -> [DraftPick] {
    picks.enumerated().map { i, p in
      var p = p
      p.pick.n = i + 1
      return p
    }
  }

  private static func numbers(_ picks: [DraftPick]) -> Set<Int> { Set(picks.map(\.n)) }

  /** A pick moves to another place, and the words follow the numbers. */
  static func movePick(text: String, picks: [DraftPick], id: String, to: Int) -> (text: String, picks: [DraftPick]) {
    let at = max(0, min(picks.count - 1, to))
    guard let from = picks.firstIndex(where: { $0.id == id }), from != at else { return (text, picks) }
    var order = picks
    order.insert(order.remove(at: from), at: at)
    let next = Dictionary(order.enumerated().map { ($1.n, $0 + 1) }, uniquingKeysWith: { a, _ in a })
    return (rewriteNumerals(text, numbers(picks)) { String(next[$0] ?? $0) }, numbered(order))
  }

  private static func plainName(_ p: DraftPick) -> String {
    let name = p.name.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return name.isEmpty ? ownName(p.pick) : name
  }

  /** What a pick is called when nobody named it. */
  private static func ownName(_ p: ScreenPick) -> String { ScreenPick.nameFor(kind: p.kind, element: p.element, app: p.app, window: p.window, text: p.text) }

  /** One is taken out: the others move up, and where the words said its number they now say its name. */
  static func removePick(text: String, picks: [DraftPick], id: String) -> (text: String, picks: [DraftPick]) {
    guard let gone = picks.first(where: { $0.id == id }) else { return (text, picks) }
    let rest = picks.filter { $0.id != id }
    let next = Dictionary(rest.enumerated().map { ($1.n, $0 + 1) }, uniquingKeysWith: { a, _ in a })
    let name = plainName(gone)
    return (rewriteNumerals(text, numbers(picks)) { $0 == gone.n ? name : String(next[$0] ?? $0) }, numbered(rest))
  }

  /** A new name; an empty one keeps the old. */
  static func renamePick(_ picks: [DraftPick], id: String, name: String) -> [DraftPick] {
    let clean = String(name.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(120))
    guard !clean.isEmpty else { return picks }
    return picks.map { p in
      var p = p
      if p.id == id { p.pick.name = clean }
      return p
    }
  }

  /** Newly pointed at, after the ones already there, numbered in order. Past nine they're dropped. */
  static func addPicks(_ picks: [DraftPick], _ incoming: [DraftPick]) -> (picks: [DraftPick], added: [DraftPick], dropped: [DraftPick]) {
    var seen = Set(picks.map(\.id))
    // one that arrived without a name is called by what it is
    let fresh = incoming.filter { seen.insert($0.id).inserted }.map { p in
      var p = p
      if p.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { p.pick.name = ownName(p.pick) }
      return p
    }
    let room = max(0, maxInBox - picks.count)
    return (numbered(picks + fresh.prefix(room)), Array(fresh.prefix(room)), Array(fresh.dropFirst(room)))
  }

  /**
   * One box's words and picks after another's (what was just pointed at and typed): the newcomers take
   * the next numbers, and where their words said the old number they now say the new one (or the name,
   * past nine).
   */
  static func joinDrafts(text: String, picks: [DraftPick], from: (text: String, picks: [DraftPick]), follows: Bool = false) -> (text: String, picks: [DraftPick], dropped: [DraftPick]) {
    let added = addPicks(picks, from.picks)
    let now = Dictionary(from.picks.map { p in (p.n, (new: added.picks.first { $0.id == p.id }?.n, name: p.name)) }, uniquingKeysWith: { a, _ in a })
    let words = rewriteNumerals(from.text, Set(now.keys)) { n in now[n]?.new.map(String.init) ?? now[n]?.name ?? String(n) }
    return (joinText(text, words, follows: follows), added.picks, added.dropped)
  }

  /** A picture's file name: the pick's name, without what a file name can't hold. */
  static func pictureName(_ name: String, suffix: String = "") -> String {
    let banned = CharacterSet(charactersIn: "<>:\"/\\|?*\u{7f}").union(CharacterSet(charactersIn: "\u{0}"..."\u{1f}"))
    var clean = name.components(separatedBy: banned).filter { !$0.isEmpty }.joined(separator: " ")
      .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    clean = String(clean.drop { $0 == "." }).trimmingCharacters(in: .whitespaces)
    // by scalar, as the web counts; never half a character
    var short = ""
    for c in clean { if short.unicodeScalars.count + c.unicodeScalars.count > 60 { break }; short.append(c) }
    short = short.trimmingCharacters(in: .whitespaces)
    return "\(short.isEmpty ? "Picture" : short)\(suffix).jpg"
  }
}
