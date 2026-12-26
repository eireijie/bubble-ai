import Foundation

/**
 * The models an agent can think with, and the little rules the model menu runs on: what each is called,
 * how they're grouped, and what picking one changes. The same rules as the desktop (agentPages.ts,
 * AgentThinking.tsx). No views, so it can be tested with made-up lists.
 */
enum AgentModelList {
  /** The list it can pick from: its connection's when it runs on one, else the app's own. */
  static func options(_ info: AgentModels?) -> [ModelOption] {
    let own = info?.catalog?.models ?? []
    guard let connected = info?.models else { return own }
    // a connection doesn't say which of its models have a fast tier; the app does
    return connected.map { m in
      ModelOption(id: m.id, label: m.label, description: m.description, efforts: m.efforts, defaultEffort: m.defaultEffort,
                  fast: own.first { $0.id == m.id }?.fast)
    }
  }

  /** What a model offers here: with none picked, the app's own default model when it says which that is. */
  static func offered(_ info: AgentModels?, _ id: String?) -> (model: ModelOption?, efforts: [String], usual: String?) {
    let catalog = info?.catalog
    let wanted = (id ?? "").isEmpty ? catalog?.defaultModel : id
    let model = options(info).first { $0.id == wanted }
    let efforts = model?.efforts ?? catalog?.efforts ?? []
    // the device's own effort wins over the model's, as in Codex
    let usual = [catalog?.defaultEffort, model?.defaultEffort].compactMap { $0 }.first { efforts.contains($0) }
    return (model, efforts, usual)
  }

  /** The effort it runs with: its own when this model has it, else the usual one. */
  static func effort(_ agent: Agent, _ info: AgentModels?) -> String? {
    let o = offered(info, agent.model)
    if let mine = agent.settings?.effort, o.efforts.contains(mine) { return mine }
    return o.usual
  }

  /**
   * What picking a model saves ("" is Automatic). As on the desktop, an effort the new model doesn't
   * offer goes back to its usual one with it.
   */
  static func change(_ agent: Agent, _ info: AgentModels?, to id: String) -> Fields {
    var fields: Fields = ["model": .nullable(id)]
    if let mine = agent.settings?.effort, !mine.isEmpty, info != nil, !offered(info, id).efforts.contains(mine) {
      fields["settings"] = AnyEncodable(["effort": AnyEncodable.null])
    }
    return fields
  }

  // MARK: names

  /** "GPT-6.1-Sol" → "GPT-6.1 Sol"; "OpenAI Codex · gpt-6" → "gpt-6". */
  static func pretty(_ label: String) -> String {
    let own = label.range(of: " · ").map { String(label[$0.upperBound...]) } ?? label
    return own.replacingOccurrences(of: #"(\d)-(?=[A-Z])"#, with: "$1 ", options: .regularExpression)
  }

  /** An id in words when no list names it: "claude-opus-5-5" → "Opus 5.5" (core friendlyModel). */
  static func friendly(_ id: String) -> String {
    var out: [String] = []
    for part in id.replacingOccurrences(of: "^claude-", with: "", options: .regularExpression).split(separator: "-").map(String.init) {
      let number = part.allSatisfy { $0.isNumber || $0 == "." }
      if number, part.count < 8, let last = out.last, last.allSatisfy({ $0.isNumber || $0 == "." }) { out[out.count - 1] += ".\(part)" }
      else if number { if part.count < 8 { out.append(part) } }
      else { out.append(part.lowercased() == "gpt" ? "GPT" : part.prefix(1).uppercased() + part.dropFirst()) }
    }
    let joined = out.joined(separator: " ")
    return joined.isEmpty ? id : joined
  }

  /** A model by name, with its version showing: as its list calls it, else read from its id. */
  static func name(_ info: AgentModels?, _ id: String) -> String {
    guard let m = options(info).first(where: { $0.id == id }) else { return friendly(id) }
    return name(of: m)
  }

  static func name(of m: ModelOption) -> String {
    let label = pretty(m.label == m.id && m.id.contains("/") ? String(m.id.split(separator: "/").last ?? "") : m.label)
    let version = parse(m.id).version
    // "Sonnet" for claude-sonnet-4-5 still says which one
    if label.contains(where: \.isNumber) || version.isEmpty { return label }
    return "\(label) \(version.map(String.init).joined(separator: "."))"
  }

  /** The model row: what it thinks with, "Automatic" when that's the app's pick and it doesn't say which. */
  static func value(_ agent: Agent, _ info: AgentModels?) -> String {
    if Readiness.runsOutside(agent.harness) { return "Set in \(HarnessChoice.label(agent.harness))" }
    if let id = agent.model, !id.isEmpty { return name(info, id) }
    if let id = info?.catalog?.defaultModel { return name(info, id) }
    return "Automatic"
  }

  /** "Opus 5.6, High": the model in the message box, said in full. */
  static func summary(_ agent: Agent, _ info: AgentModels?) -> String {
    if Readiness.runsOutside(agent.harness) { return value(agent, info) }
    // its saved effort stands in only until the list loads: a model with no effort levels shows none
    let effort = info == nil ? agent.settings?.effort : effort(agent, info)
    return [value(agent, info), effort.flatMap { $0.isEmpty ? nil : effortFull($0) }].compactMap { $0 }.joined(separator: ", ")
  }

  /** What "Automatic" comes to: the app's usual model by name, or that the app picks. */
  static func usual(_ agent: Agent, _ info: AgentModels?) -> String {
    info?.catalog?.defaultModel.map { "\(name(info, $0)) for now" } ?? "\(HarnessChoice.label(agent.harness)) picks"
  }

  /** "Extra High" in full: the card has the room the old bar didn't. */
  static func effortFull(_ value: String) -> String { value.lowercased() == "xhigh" ? "Extra High" : AgentLine.effort(value) }

  /** The Model tab shows this many at once; more wait behind "More models". */
  static let atOnce = 7

  /** The newest of each line, and the one in use wherever it is in the list. */
  static func newest(_ entries: [Entry], with now: String) -> [Entry] {
    let leads = Set(entries.filter(\.newest).prefix(atOnce - 1).map(\.id))
    let short = entries.filter { leads.contains($0.id) || $0.id == now }
    // a list with no lines in it: its first few
    return leads.isEmpty ? entries.enumerated().filter { $0.offset < atOnce - 1 || $0.element.id == now }.map(\.element) : short
  }

  // MARK: groups

  /** Claude's lines, in the order the menu shows them, with Bubble AI's few words for each. */
  static let claude: [(line: String, words: String)] = [("fable", "Hardest work"), ("opus", "Deep reasoning"), ("sonnet", "Everyday"), ("haiku", "Quick and cheap")]

  /** A model id as its line (the words without numbers) and its version, as the desktop reads it (models.ts). */
  static func parse(_ id: String) -> (line: String, version: [Int]) {
    let bare = id.lowercased().split(separator: "/").last.map(String.init) ?? id.lowercased()
    var words: [String] = []
    var version: [Int] = []
    for (i, w) in bare.split(whereSeparator: { "-_: ".contains($0) }).map(String.init).enumerated() {
      let numbers = w.split(separator: ".").map { Int($0) }
      if w.count >= 8, Int(w) != nil { continue }   // a release date
      if !numbers.isEmpty, numbers.allSatisfy({ $0 != nil }), !words.isEmpty { version += numbers.compactMap { $0 }; continue }
      // "llama3.2": a name with its version stuck on
      if i == 0, let at = w.firstIndex(where: \.isNumber), at > w.startIndex, w[at...].allSatisfy({ $0.isNumber || $0 == "." }) {
        words.append(String(w[..<at])); version += w[at...].split(separator: ".").compactMap { Int($0) }
        continue
      }
      words.append(w)
    }
    if let family = claude.first(where: { words.contains($0.line) }) { return (family.line, version) }
    return (words.joined(separator: "-"), version)
  }

  /** Whose model it is, when the list mixes makers: "anthropic/claude-…", or "OpenAI Codex · …". */
  static func provider(_ m: ModelOption) -> String? {
    if let dot = m.label.range(of: " · ") { return String(m.label[..<dot.lowerBound]) }
    guard let slash = m.id.firstIndex(of: "/") else { return nil }
    return String(m.id[..<slash])
  }

  struct Entry: Identifiable, Equatable {
    var id: String
    var name: String
    /** a few words at the right of the newest in a line */
    var words: String?
    var newest: Bool
  }

  static func newer(_ a: [Int], _ b: [Int]) -> Bool {
    for i in 0..<max(a.count, b.count) {
      let (x, y) = (i < a.count ? a[i] : 0, i < b.count ? b[i] : 0)
      if x != y { return x > y }
    }
    return false
  }

  /**
   * The menu's groups, a thin line between each: one per line of models (per provider when the list
   * names them), newest first in each. Lines of a single model sit together rather than each in a group
   * of its own, except Claude's.
   */
  static func groups(_ models: [ModelOption]) -> [[Entry]] {
    typealias Item = (model: ModelOption, line: String, version: [Int], at: Int)
    var order: [String] = []
    var byKey: [String: [Item]] = [:]
    let providers = models.contains { provider($0) != nil }
    for (at, m) in models.enumerated() {
      var p = parse(m.id)
      // a short id for the newest of its line ("opus", labelled "Opus 5.5") says its version in the label
      if p.version.isEmpty { p.version = parse(pretty(m.label)).version }
      let key = providers ? (provider(m) ?? "") : p.line
      if byKey[key] == nil { order.append(key) }
      byKey[key, default: []].append((m, p.line, p.version, at))
    }
    let rank = { (key: String) in claude.firstIndex { $0.line == key } ?? claude.count }
    let keys = order.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
    var out: [[Entry]] = []
    var loose = false
    for key in keys {
      let items = byKey[key] ?? []
      var lines: [String] = []
      for i in items where !lines.contains(i.line) { lines.append(i.line) }
      let sorted: [Item] = lines.flatMap { line in
        items.filter { $0.line == line }.sorted { a, b in a.version == b.version ? a.at < b.at : newer(a.version, b.version) }
      }
      let single = !providers && sorted.count == 1 && rank(key) == claude.count
      var seen: Set<String> = []
      let entries = sorted.enumerated().map { index, item -> Entry in
        let first = seen.insert(item.line).inserted
        let bold = first && !single
        let family = claude.first { $0.line == item.line }?.words
        let short = item.model.description?.trimmingCharacters(in: CharacterSet(charactersIn: ". ")) ?? ""
        let words = providers && index == 0 ? provider(item.model) : bold ? (family ?? (short.isEmpty || short.count > 24 ? nil : short)) : nil
        return Entry(id: item.model.id, name: name(of: item.model), words: words, newest: bold)
      }
      if single, loose { out[out.count - 1] += entries } else { out.append(entries) }
      loose = single
    }
    return out
  }

  /** A list this long gets a search box. */
  static let searchAbove = 25

  static func matching(_ models: [ModelOption], _ query: String) -> [ModelOption] {
    let words = query.lowercased().split(separator: " ")
    if words.isEmpty { return models }
    return models.filter { m in
      let hay = "\(name(of: m)) \(m.id) \(provider(m) ?? "")".lowercased()
      return words.allSatisfy { hay.contains($0) }
    }
  }

  /** What its faster tier costs, in the app's words when it has a number. */
  static func fastWords(_ description: String?) -> String {
    guard let d = description, d.contains(where: \.isNumber) else { return "Quicker answers, more usage" }
    return d.prefix(1).uppercased() + d.dropFirst()
  }
}
