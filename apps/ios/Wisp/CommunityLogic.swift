import Foundation

// Community: the shapes the hub sends and the desktop's rules for them (views/community.ts there),
// so both say the same thing about a stranger's tool. None of a tool's code ever runs on the phone.

/** What a small tool may do with your notes. The order is how the rows are listed. */
enum ModCapability: String, Codable, CaseIterable, Hashable {
  case search = "memory.search", read = "memory.read", write = "memory.write"

  var words: String {
    switch self {
    case .search: "Search your notes"
    case .read: "Read your notes"
    case .write: "Change your notes"
    }
  }
  var symbol: String {
    switch self {
    case .search: "magnifyingglass"
    case .read: "book"
    case .write: "pencil"
    }
  }
}

struct ModPackage: Codable, Hashable {
  var format = "bubble-mod"
  var apiVersion = 1
  var id: String
  var name: String
  var publisher: String
  var version: String
  var description: String
  var capabilities: [ModCapability]
  var code: String

  /** what it asked for, in the list's order, each once */
  var asks: [ModCapability] { ModCapability.allCases.filter(capabilities.contains) }
}

struct InstalledMod: Codable, Hashable, Identifiable {
  var package: ModPackage
  var hash: String
  var grants: [ModCapability]
  var agentIds: [String]
  var published: Bool
  var id: String { package.id }
}

/** What a tool says it shows: words, boxes to fill and buttons. It's drawn by the app; there's no page or script in it. */
struct ModOutput: Decodable, Equatable {
  struct Field: Decodable, Equatable, Identifiable {
    var id: String
    var label: String
    var value: String
  }
  struct Action: Decodable, Equatable, Identifiable {
    var id: String
    var label: String
  }
  var title: String?
  var text: String
  var fields: [Field]
  var actions: [Action]

  enum CodingKeys: CodingKey { case title, text, fields, actions }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    title = try c.decodeIfPresent(String.self, forKey: .title)
    text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
    fields = try c.decodeIfPresent([Field].self, forKey: .fields) ?? []
    actions = try c.decodeIfPresent([Action].self, forKey: .actions) ?? []
  }

  /** Whether what it says fits beside its button ("6 bags"), or needs lines of its own. */
  var besideButton: Bool { !text.isEmpty && text.utf16.count <= 48 && !text.contains("\n") && actions.count <= 1 }
}

struct ModProblem: Error, Equatable { var words: String }

enum Community {
  /** The most a package file may weigh. */
  static let maxFile = 80_000

  /** The example someone can add with one tap: the desktop's, to the letter. */
  static let example = ModPackage(
    id: "community.focus-counter", name: "Focus counter", publisher: "Bubble AI", version: "1.0.0",
    description: "Counts the focus sessions you finish.", capabilities: [],
    code: #"(input) => { const count = Number(input.state || 0) + (input.event === "done" ? 1 : 0); return { title: "A little progress, every day", text: count + " focus sessions completed", state: count, actions: [{id:"done",label:"Finished a session"}] }; }"#)

  /** Who made it. Nobody checks these, and the page says so; the example is ours. */
  static func madeBy(_ pkg: ModPackage) -> (text: String, checked: Bool) {
    pkg.id == example.id && pkg.code == example.code
      ? ("An example from Bubble AI.", true)
      : ("Made by \(pkg.publisher). Nobody has checked it.", false)
  }

  /**
   * A pasted or picked package, or why it can't be used. The same limits as the hub: anything extra or
   * missing is refused here, never quietly dropped.
   */
  static func readPackage(_ text: String) -> Result<ModPackage, ModProblem> {
    func no(_ words: String) -> Result<ModPackage, ModProblem> { .failure(ModProblem(words: words)) }
    guard let data = text.data(using: .utf8), let raw = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) else {
      return no(text.trimmed.isEmpty ? "Paste a tool here first." : "That isn't a whole tool. Copy all of it, from the first { to the last }.")
    }
    guard let o = raw as? [String: Any], o["format"] as? String == "bubble-mod" else { return no("That isn't a Bubble tool.") }
    func wrong(_ part: String) -> Result<ModPackage, ModProblem> { no("Something in it isn't right: \(part).") }
    if let extra = o.keys.sorted().first(where: { !["format", "apiVersion", "id", "name", "publisher", "version", "description", "capabilities", "code"].contains($0) }) { return wrong(String(extra.prefix(40))) }
    // JSON true would pass for 1
    guard let api = o["apiVersion"] as? NSNumber, CFGetTypeID(api) != CFBooleanGetTypeID(), api.doubleValue == 1 else { return wrong("apiVersion") }
    func string(_ key: String, _ lengths: ClosedRange<Int>, trim: Bool = false) -> String? {
      guard var s = o[key] as? String else { return nil }
      if trim { s = s.trimmingCharacters(in: .whitespacesAndNewlines) }
      return lengths.contains(s.utf16.count) ? s : nil
    }
    guard let id = string("id", 3...80), id.wholeMatch(of: /[a-z0-9][a-z0-9.\-]{2,79}/) != nil else { return wrong("id") }
    guard let name = string("name", 1...80, trim: true) else { return wrong("name") }
    guard let publisher = string("publisher", 1...80, trim: true) else { return wrong("publisher") }
    guard let version = string("version", 1...17), version.wholeMatch(of: /[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}/) != nil else { return wrong("version") }
    guard let description = string("description", 0...240) else { return wrong("description") }
    var capabilities: [ModCapability] = []
    if let listed = o["capabilities"] {
      guard let names = listed as? [String], names.count <= 3 else { return wrong("capabilities") }
      for n in names {
        guard let c = ModCapability(rawValue: n) else { return wrong("capabilities") }
        capabilities.append(c)
      }
    }
    guard let code = string("code", 1...64_000) else { return wrong("code") }
    return .success(ModPackage(id: id, name: name, publisher: publisher, version: version, description: description, capabilities: capabilities, code: code))
  }

  /** The file or the text for "Change it": the whole tool, readable. */
  static func json(_ pkg: ModPackage) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    return (try? encoder.encode(pkg)).map { String(decoding: $0, as: UTF8.self) } ?? ""
  }

  /** What went wrong while a tool worked, in the desktop's words. */
  static func ran(_ said: String) -> String {
    said.hasPrefix("This mod couldn't") ? "That didn't work. The tool may be broken." : said
  }

  // MARK: icons

  private static let words: [(String, String)] = [
    ("flour|bread|bake|baking|recipe|dough|wheat", "laurel.leading"),
    ("timer?|clock|countdown|focus|minute|stopwatch|pomodoro", "stopwatch"),
    ("calculat|convert|sum|math|percent", "plus.forwardslash.minus"),
    ("note|journal|diary|write|writing|draft", "square.and.pencil"),
    ("calendar|date|schedule|day|week", "calendar"),
    ("mail|letter|message|reply", "envelope"),
    ("money|budget|price|invoice|cost|tip|tax", "creditcard"),
    ("list|todo|task|check|habit", "checklist"),
    ("chart|graph|stat|count|track", "chart.bar"),
    ("find|search|lookup", "magnifyingglass"),
    ("map|place|route|travel|trip", "map"),
    ("music|song|chord|play", "music.note"),
    ("health|sleep|water|walk|mood", "heart"),
  ]
  /** the plain ones for tools whose words say nothing; the first is the fallback */
  static let spare = ["puzzlepiece", "wrench", "star", "flag", "leaf", "cup.and.saucer", "diamond", "square.on.circle"]
  static var symbols: [String] { words.map(\.1) + spare }

  /**
   * An icon for each tool, from what its name (then its line) says it's about; a tool can't pick its own.
   * No two in the list get the same one while there are spares.
   */
  static func icons(_ tools: [ModPackage]) -> [String: String] {
    let rules = words.map { (try? NSRegularExpression(pattern: "\\b(\($0.0))\\w*", options: .caseInsensitive), $0.1) }
    func said(_ text: String) -> [String] {
      rules.filter { $0.0?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil }.map(\.1)
    }
    var used = Set<String>(), out: [String: String] = [:]
    for t in tools {
      let fits = said(t.name) + said(t.description)
      let icon = fits.first { !used.contains($0) } ?? spare.first { !used.contains($0) } ?? fits.first ?? spare[0]
      used.insert(icon)
      out[t.id] = icon
    }
    return out
  }
}
