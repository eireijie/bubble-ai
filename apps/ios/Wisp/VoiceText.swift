import Foundation

/** Text helpers for calls, ported from the web's voice/text.ts. */
enum VoiceText {
  private static func regex(_ pattern: String, multiline: Bool = false) -> NSRegularExpression {
    // the patterns are constants, so a bad one is a programming error
    try! NSRegularExpression(pattern: pattern, options: multiline ? [.anchorsMatchLines] : [])
  }
  private static func strip(_ text: String, _ re: NSRegularExpression, with replacement: String = "") -> String {
    re.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: replacement)
  }

  private static let steps: [NSRegularExpression] = [
    regex("(`{3,}|~{3,})[^\\n]*\\n[\\s\\S]*?(?:\\1|$)"),
    regex("^(?: {4}|\\t).*$", multiline: true),
    regex("^.*\\|.*$", multiline: true),
    regex("!?\\[[^\\]]*\\]\\([^)]*\\)"),
    regex("!?\\[[^\\]]*\\]\\[[^\\]]*\\]"),
    regex("^\\s*\\[[^\\]]+\\]:.*$", multiline: true),
    regex("https?://\\S+|www\\.\\S+"),
    regex("<[^>]*>"),
    regex("[`*_~]"),
    // only this line's own spaces: the blank line before a list is what ends the part read out
    regex("^[ \\t]*(?:#{1,6}[ \\t]+|>[ \\t]*|[-+][ \\t]+|\\d+[.)][ \\t]+)", multiline: true),
  ]
  private static let sentence = regex("[^.!?]+(?:[.!?]+(?=\\s|$)|$)")
  private static let paragraphBreak = regex("\\n\\s*\\n")
  private static let spaces = regex("\\s+")

  /** A small spoken answer; the complete Markdown stays in chat. */
  static func spokenReply(_ markdown: String) -> String {
    var plain = markdown
    for step in steps { plain = strip(plain, step) }
    plain = plain.trimmingCharacters(in: .whitespacesAndNewlines)
    let paragraphs = paragraphBreak.stringByReplacingMatches(in: plain, range: NSRange(plain.startIndex..., in: plain), withTemplate: "\u{0}").components(separatedBy: "\u{0}")
    let first = paragraphs.first { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? ""
    let paragraph = strip(first, spaces, with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    let matches = sentence.matches(in: paragraph, range: NSRange(paragraph.startIndex..., in: paragraph))
    var text = matches.prefix(2).compactMap { Range($0.range, in: paragraph).map { String(paragraph[$0]) } }.joined().trimmingCharacters(in: .whitespacesAndNewlines)
    if matches.isEmpty { text = paragraph }
    guard text.count > 480 else { return text }
    var cut = String(text.prefix(477))
    if let space = cut.lastIndex(where: { $0.isWhitespace }) { cut = String(cut[..<space]) }
    return cut + "…"
  }

  private static let trailing = Set("and but or so because cause the a an to of for with from in on at by my your our their his her its this that these those is are was were am be been i im we you they he she if when while as than then like um uh about into only very really just".split(separator: " ").map(String.init))
  private static let asks: Set<String> = ["what", "whats", "where", "who", "whos", "how", "which"]
  private static let neverLast: Set<String> = ["the", "a", "an", "my", "your", "and", "but", "or", "because"]
  /** Said up to a pause in the middle of a thought: "The only…", "so I was thinking, maybe", "send it to the". */
  static func unfinished(_ text: String) -> Bool {
    let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if t.hasSuffix("...") || t.last.map({ "…,;:–—-".contains($0) }) == true { return true }
    if t.last.map({ "?!".contains($0) }) == true { return false }
    let words = plainWords(t)
    // one or two words alone ("I am") are an answer more often than a start, and "what is that for" is whole
    guard words.count > 2, let last = words.last, trailing.contains(last) else { return false }
    return !asks.contains(words[0]) || neverLast.contains(last)
  }

  private static let firstSentenceRe = regex("^.{8,}?[.!?]+(?=\\s)")
  /** The first whole sentence of a reply that is still streaming (it must be followed by whitespace), or nil. */
  static func firstSentence(_ excerpt: String) -> String? {
    guard let m = firstSentenceRe.firstMatch(in: excerpt, range: NSRange(excerpt.startIndex..., in: excerpt)), let r = Range(m.range, in: excerpt) else { return nil }
    return String(excerpt[r])
  }

  private static let chunkRe = regex("\\S[\\s\\S]*?(?:[.!?…]+[\"')\\]]*(?=\\s|$)|$)")
  /** A reply split into sentences, so the first can play while the rest are still being made (speechChunks in providers.ts). */
  static func speechChunks(_ text: String) -> [String] {
    let parts = chunkRe.matches(in: text, range: NSRange(text.startIndex..., in: text))
      .compactMap { Range($0.range, in: text).map { String(text[$0]).trimmingCharacters(in: .whitespacesAndNewlines) } }.filter { !$0.isEmpty }
    var chunks: [String] = []
    // fold tiny pieces ("Sure.") into the next so playback doesn't stutter between requests
    for p in parts { if let last = chunks.last, last.count < 24 { chunks[chunks.count - 1] = "\(last) \(p)" } else { chunks.append(p) } }
    return chunks.isEmpty ? [text] : chunks
  }

  /** A stable pick from `count` choices for a seed, so an agent keeps one voice. */
  static func voiceIndex(_ seed: String, _ count: Int) -> Int {
    var hash: UInt32 = 0
    for unit in seed.utf16 { hash = hash &* 31 &+ UInt32(unit) }
    return count > 0 ? Int(hash % UInt32(count)) : 0
  }

  /** Words only, lower case: for comparing what was said with what was heard. */
  static func plainWords(_ s: String) -> [String] {
    s.lowercased().unicodeScalars.filter { CharacterSet.letters.contains($0) || CharacterSet.decimalDigits.contains($0) || CharacterSet.whitespacesAndNewlines.contains($0) }
      .map(String.init).joined().split(whereSeparator: \.isWhitespace).map(String.init)
  }

  private static let stopRe = regex("^(?:(?:ok|okay|hey|no|oh) )?(?:stop|wait|never ?mind)(?: (?:stop|wait))*(?: please)?$")
  /** Just "stop", "wait" or "never mind". */
  static func isStopCommand(_ text: String) -> Bool {
    let said = plainWords(text).joined(separator: " ")
    return stopRe.firstMatch(in: said, range: NSRange(said.startIndex..., in: said)) != nil
  }

  private static let numbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]
  /** The recogniser writes "10" for "ten"; and "let me know" heard back as "no" is not an answer. */
  private static func sameWord(_ w: String) -> String { numbers.firstIndex(of: w).map(String.init) ?? (w == "know" ? "no" : w) }

  private static let yesRe = regex("^(?:(?:yes|yeah|yep|yup|sure)(?: (?:go ahead|do it|go for it))?|go ahead|do it|go for it|allow it|allow)(?: please| thanks| thank you)?$")
  private static let noRe = regex("^(?:(?:no|nope|nah)(?: (?:not yet|not now|dont|dont do it|hold off))?|not yet|not now|dont|dont do it|do not|hold off)(?: please| thanks| thank you)?$")
  private static let thanksRe = regex("^(?:(?:ok|okay|thanks|thank you|got it|cool|great|nice|perfect|alright|all right|sounds good) ?)+$")
  /** "Okay, thanks": nothing new is being asked. */
  static func isAcknowledgement(_ text: String) -> Bool {
    let said = plainWords(text).joined(separator: " ")
    return thanksRe.firstMatch(in: said, range: NSRange(said.startIndex..., in: said)) != nil
  }

  /** A plain yes or no and nothing else: "yes", "go ahead", "not yet". Anything longer is something to say to the agent, never an answer given for the person. */
  static func spokenAnswer(_ text: String) -> Bool? {
    let said = plainWords(text).joined(separator: " "), all = NSRange(said.startIndex..., in: said)
    return yesRe.firstMatch(in: said, range: all) != nil ? true : noRe.firstMatch(in: said, range: all) != nil ? false : nil
  }

  /** `miss`: heard words in a row that aren't its own; more than two aren't misheard, someone spoke. */
  private struct Run { var score = 0, hits = 0, miss = 0, i = -1, j = -1, toI = -1, toJ = -1 }

  /**
   * Recognition can hear the speakers: of what was heard, only the words that aren't the agent's own.
   * A run of its words, in order and with a few misheard or dropped, is taken out. A word on its own that
   * it happened to say too stays, unless everything heard is in what it said. `inARow`: leave out shorter
   * stretches of what remains, which can be its words misheard.
   */
  static func withoutEcho(heard: String, spoken: String, inARow: Int = 1) -> String {
    let tokens = heard.split(whereSeparator: \.isWhitespace).map(String.init)
    let a: [(w: String, at: Int)] = tokens.enumerated().flatMap { at, token in plainWords(token).map { (sameWord($0), at) } }
    let b = plainWords(spoken).map(sameWord)
    if a.isEmpty || " \(b.joined(separator: " ")) ".contains(" \(a.map(\.w).joined(separator: " ")) ") { return "" }
    var theirs = Set<Int>(), used = Set<Int>(), gone = Set<Int>()
    while !b.isEmpty {
      // local alignment (Smith-Waterman) of what's left of each: the best run that is clearly its own
      var above = [Run](repeating: Run(), count: b.count)
      var best = Run()
      for i in a.indices {
        var row = [Run](repeating: Run(), count: b.count)
        for j in b.indices where !theirs.contains(i) && !used.contains(j) {
          let hit = a[i].w == b[j]
          let before = j > 0 ? above[j - 1] : Run()
          for (n, (from, add)) in [(before, hit ? 2 : -1), (above[j], -1), (j > 0 ? row[j - 1] : Run(), -1)].enumerated() {
            let gained = n == 0 && hit ? 1 : 0
            let miss = gained == 1 ? 0 : from.miss + (n == 2 ? 0 : 1)
            if from.score + add <= row[j].score || (from.score == 0 && gained == 0) || miss > 2 { continue }
            row[j] = Run(score: from.score + add, hits: from.hits + gained, miss: miss, i: from.score > 0 ? from.i : i, j: from.score > 0 ? from.j : j)
          }
          let run = row[j], span = i - run.i + 1
          let own = hit && run.hits * 5 >= span * 3 && (run.hits >= 3 || (run.hits == 2 && span * 2 > a.count))
          if own && run.score > best.score { best = run; best.toI = i; best.toJ = j }
        }
        above = row
      }
      if best.score == 0 { break }
      for i in best.i...best.toI { theirs.insert(i); gone.insert(a[i].at) }
      for j in best.j...best.toJ { used.insert(j) }
    }
    if gone.isEmpty && a.count >= inARow { return heard }
    var stretches: [[String]] = [[]]
    for (at, token) in tokens.enumerated() {
      if gone.contains(at) { stretches.append([]) } else if !plainWords(token).isEmpty { stretches[stretches.count - 1].append(token) }
    }
    return stretches.filter { $0.count >= inARow }.flatMap { $0 }.joined(separator: " ")
  }

  /**
   * A quick, short answer heard once the agent has finished: "Should I send it?" "Yes." It runs on from
   * the agent's last words ("should I send it yes"), or is a plain yes, no or thanks by itself. A
   * misheard last word ("what's on your mine") is still the agent's.
   */
  static func quickAnswer(heard: String, spoken: String) -> String {
    let tokens = heard.split(whereSeparator: \.isWhitespace).map(String.init).filter { !plainWords($0).isEmpty }
    let a = tokens.map { plainWords($0).map(sameWord).joined() }, b = plainWords(spoken).map(sameWord)
    if spokenAnswer(heard) != nil || isAcknowledgement(heard) { return withoutEcho(heard: heard, spoken: spoken) }
    // for every start of what was heard, how many words differ from the end of what was said
    var row = [Int](repeating: 0, count: b.count + 1), best = (end: 0, off: Int.max)
    for (i, w) in a.enumerated() {
      var next = [i + 1]
      for (j, v) in b.enumerated() { next.append(min(row[j] + (w == v ? 0 : 1), row[j + 1] + 1, next[j] + 1)) }
      row = next
      let off = row[b.count], end = i + 1
      if end > 1, off * 10 <= end * 3, off <= best.off { best = (end, off) }
    }
    if best.end == 0 { return "" }
    let rest = tokens[best.end...]
    // "go a head" for "go ahead" leaves a "head": where its last words were misheard, one more word proves nothing
    let answer = rest.joined(separator: " ")
    return best.off == 0 || rest.count > best.off || spokenAnswer(answer) != nil ? answer : ""
  }

  /**
   * What someone said who went on after it had stopped. Its own words in front are cut only when they are the
   * end of what it said, from the start of a sentence on ("should I send it? Send it to Sam"): "the long version,
   * but funny" and "send it to Sam tomorrow" are answers, whoever said the words first.
   */
  static func answerAfter(heard: String, spoken: String) -> String {
    let tokens = heard.split(whereSeparator: \.isWhitespace).map(String.init).filter { !plainWords($0).isEmpty }
    let a = tokens.map { plainWords($0).map(sameWord).joined() }
    var own: [String] = [], starts: [Int] = [], begins = true
    for token in spoken.split(whereSeparator: \.isWhitespace) {
      let words = plainWords(String(token)).map(sameWord)
      if begins && !words.isEmpty { starts.append(own.count); begins = false }
      own += words
      if let end = token.last(where: { !"\"')]”’".contains($0) }), ".!?…".contains(end) { begins = true }
    }
    for start in starts {
      let last = own[start...]
      if last.count >= 3, a.count > last.count, a.prefix(last.count).elementsEqual(last) { return tokens.dropFirst(last.count).joined(separator: " ") }
    }
    return heard
  }

  /** Nothing of the person's is left in it. */
  static func isSpeechEcho(heard: String, spoken: String) -> Bool {
    !plainWords(heard).isEmpty && plainWords(withoutEcho(heard: heard, spoken: spoken)).isEmpty
  }

  static let openaiVoices = ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"]
  static let elevenVoices = ["JBFqnCBsd6RMkjVDRZzb", "EXAVITQu4vr4xnSDxMaL", "21m00Tcm4TlvDq8ikWAM"]
}
