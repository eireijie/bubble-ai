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

  /** Words that aren't just a capital letter and the rest. */
  private static let words = ["gpt": "GPT", "glm": "GLM", "oss": "OSS", "vl": "VL", "ai": "AI", "deepseek": "DeepSeek", "minimax": "MiniMax", "mimo": "MiMo", "qwq": "QwQ", "o1": "o1", "o3": "o3", "o4": "o4", "o5": "o5"]

  private static func has(_ text: String, _ pattern: String) -> Bool { text.range(of: pattern, options: .regularExpression) != nil }
  private static func cut(_ text: String, _ pattern: String) -> String { text.replacingOccurrences(of: pattern, with: "", options: .regularExpression) }

  /** An id without whose it is: "openai-codex:gpt-6-luna" and "openrouter/openai/gpt-6-luna" are both "gpt-6-luna" (core model-name.ts). */
  static func bare(_ id: String) -> String {
    let own = cut(cut(id, "^custom:[^:]+:(?=.)"), #"^[a-z][a-z-]*:(?=[a-z][^/]*\d|[^:]*/)"#)
    let last = own.hasSuffix("/") ? "" : own.split(separator: "/").last.map(String.init) ?? ""
    let out = cut(last, #"^(?:[a-z]{2,6}\.)?anthropic\."#)
    return out.isEmpty ? id : out
  }

  /**
   * A model's name the way people say it, whatever the app calls it (core shortModel): "Anthropic ·
   * claude-opus-5-5" → "Opus 5.5", "gpt-6.3-astra-900k" → "GPT-6.3 Astra 900K"; "Opus 5.6" stays.
   */
  static func short(_ said: String) -> String {
    let dot = said.range(of: " · ", options: .backwards)
    let own = (dot.map { String(said[$0.upperBound...]) } ?? said).trimmingCharacters(in: .whitespaces)
    // "Mixture of Agents · default": the part before it is the name
    if let dot, own.lowercased() == "default" { return String(said[..<dot.lowerBound]).trimmingCharacters(in: .whitespaces) }
    // already in words: only its maker comes off ("Anthropic: Claude Opus 5.6" → "Opus 5.6")
    if own.contains(where: \.isWhitespace) { return cut(cut(own, #"^[^:]{2,30}: (?=\S)"#), #"^Claude (?=(Fable|Opus|Sonnet|Haiku)\b)"#) }
    var id = cut(bare(own), #"-20\d\d-\d\d-\d\d$"#)
    if id.lowercased().hasPrefix("claude") { id = cut(id, #"-v\d+(:\d+)?$"#) }
    var out: [String] = []
    for w in cut(id, #"^claude-(?=[a-z\d])"#).split(whereSeparator: { "-_:[]".contains($0) }).map(String.init) {
      if has(w, #"^\d{8}$"#) { continue }   // a release date
      let known = words[w.lowercased()]
      if has(w, #"^\d{1,2}$"#), let last = out.last, has(last, #"^(GPT-)?\d{1,2}$"#) { out[out.count - 1] += ".\(w)" }
      // GPT wears its version with a dash
      else if out.last == "GPT", has(w, #"^(\d|oss$)"#) { out[out.count - 1] = "GPT-\(known ?? w)" }
      else { out.append(known ?? (has(w, #"^\d+(\.\d+)?[kmbt]$"#) ? w.uppercased() : w.prefix(1).uppercased() + w.dropFirst())) }
    }
    let joined = out.joined(separator: " ")
    return joined.isEmpty ? said : joined
  }

  /** A model by name, with its version showing: as its list calls it, else read from its id. */
  static func name(_ info: AgentModels?, _ id: String) -> String {
    guard let m = options(info).first(where: { $0.id == id }) else { return short(id) }
    return name(of: m)
  }

  static func name(of m: ModelOption) -> String {
    let label = short(m.label.isEmpty ? m.id : m.label)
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

  /** The Model row: the one picked, or "Automatic" with what that comes to when the app says it. */
  static func set(_ agent: Agent, _ info: AgentModels?, loaded: Bool) -> String {
    if let id = agent.model, !id.isEmpty { return name(info, id) }
    return info?.catalog?.defaultModel.map { "Automatic · \(name(info, $0))" } ?? (loaded ? "Automatic" : "")
  }

  /** What "Automatic" comes to: the app's usual model by name, or that the app picks. */
  static func usual(_ agent: Agent, _ info: AgentModels?) -> String {
    info?.catalog?.defaultModel.map { "\(name(info, $0)) for now" } ?? "\(HarnessChoice.label(agent.harness)) picks"
  }

  /** "Extra High" in full: the card has the room the old bar didn't. */
  static func effortFull(_ value: String) -> String { value.lowercased() == "xhigh" ? "Extra High" : AgentLine.effort(value) }

  /** A list this short shows whole. A longer one opens on the newest, the rest behind "All 38 models". */
  static let few = 8

  /** One maker's models in the list. No name when the list is one maker's alone. */
  struct Section: Identifiable, Equatable {
    var name: String?
    /** every one, a line at a time, newest first */
    var models: [Entry]
    /** the ones worth showing before anybody asks for the rest */
    var newest: [Entry]
    var id: String { name ?? "" }
  }

  /**
   * The list: a section for each maker the app names ("Claude", "ChatGPT"), and what's nobody's under
   * "Other". The newest of each line show first; from a list of dozens of makers, only the first few do.
   */
  static func sections(_ models: [ModelOption]) -> [Section] {
    var order: [String] = []
    var by: [String: [ModelOption]] = [:]
    for m in models {
      let maker = provider(m) ?? ""
      let key = maker == name(of: m) ? "" : maker
      if by[key] == nil, !key.isEmpty { order.append(key) }
      by[key, default: []].append(m)
    }
    let named = order.count
    if by[""] != nil { order.append("") }
    return order.enumerated().map { at, key in
      let list = by[key] ?? []
      let entries = sorted(list)
      let latest = latest(list)
      let room = named < 2 ? 8 : named > 3 ? 3 : 5
      let first = !key.isEmpty || named == 0 ? at < 4 : false
      return Section(name: named > 1 || (named > 0 && key.isEmpty) ? (key.isEmpty ? "Other" : key) : nil, models: entries,
                     newest: first ? Array(entries.filter { latest.contains($0.id) }.prefix(room)) : [])
    }
  }

  /**
   * The newest model in each line, and nothing from an older generation of the same maker ("gpt-5.6-terra"
   * once there's a GPT-6). A bigger window of a model that's there doesn't count as another (models.ts latestModels).
   */
  static func latest(_ models: [ModelOption]) -> Set<String> {
    let all = models.map { m -> (id: String, line: String, maker: String, version: [Int], big: Bool) in
      var p = parse(m.id)
      if p.version.isEmpty { p.version = parse(short(m.label)).version }
      return (m.id, p.line, claude.contains(p.line) ? "claude" : String(p.line.prefix { $0 != "-" }), p.version, has(bare(m.id).lowercased(), #"[-_:]\d+[km]($|[-_:])"#))
    }
    return Set(all.filter { m in
      if m.big, all.contains(where: { !$0.big && $0.line == m.line && $0.version == m.version }) { return false }
      if m.version.isEmpty { return true }
      let top = all.filter { $0.maker == m.maker }.compactMap(\.version.first).max()
      return !all.contains { $0.line == m.line && newer($0.version, m.version) } && m.version.first == top
    }.map(\.id))
  }

  // MARK: groups

  /** Claude's lines, in the order the menu shows them. */
  static let claude = ["fable", "opus", "sonnet", "haiku"]

  /** A model id as its line (the words without numbers) and its version, as the desktop reads it (models.ts). */
  static func parse(_ id: String) -> (line: String, version: [Int]) {
    let bare = bare(id).lowercased()
    var words: [String] = []
    var version: [Int] = []
    for (i, w) in bare.split(whereSeparator: { "-_: ".contains($0) }).map(String.init).enumerated() {
      let numbers = w.split(separator: ".").map { Int($0) }
      if w.count >= 8, Int(w) != nil { continue }   // a release date
      if i > 0, has(w, #"^\d+[km]$"#) { continue }   // a bigger window of the same model ("gpt-6-sol-900k")
      if !numbers.isEmpty, numbers.allSatisfy({ $0 != nil }), !words.isEmpty { version += numbers.compactMap { $0 }; continue }
      // "llama3.2": a name with its version stuck on
      if i == 0, let at = w.firstIndex(where: \.isNumber), at > w.startIndex, w[at...].allSatisfy({ $0.isNumber || $0 == "." }) {
        words.append(String(w[..<at])); version += w[at...].split(separator: ".").compactMap { Int($0) }
        continue
      }
      words.append(w)
    }
    if let family = claude.first(where: words.contains) { return (family, version) }
    return (words.joined(separator: "-"), version)
  }

  /** The names Hermes gives sign-ins, in the words Bubble AI uses for them everywhere (core MAKERS). */
  private static let makers = ["openai-codex": "openai", "xai-oauth": "xai", "x-ai": "xai", "gemini": "google"]

  /** Whose a model is, when its list says so: "Claude", "ChatGPT", "OpenRouter" (core modelMaker). */
  static func provider(_ m: ModelOption) -> String? {
    let said = m.label.range(of: " · ").map { String(m.label[..<$0.lowerBound]) }
    var id: String?
    if let colon = m.id.range(of: "^[a-z][a-z-]*:", options: .regularExpression) { id = String(m.id[colon].dropLast()) }
    else if m.id.contains("/") { id = cut(m.id, "^openrouter/").split(separator: "/").first.map(String.init) }
    if said == nil, id == nil || bare(m.id) == m.id { return nil }
    let known = id.map { makers[$0] ?? $0 } ?? ""
    if ModelWords.providers.contains(known) { return ModelWords.provider(known) }
    return said ?? (id == "custom" ? nil : id.map(short))
  }

  struct Entry: Identifiable, Equatable {
    var id: String
    var name: String
  }

  static func newer(_ a: [Int], _ b: [Int]) -> Bool {
    for i in 0..<max(a.count, b.count) {
      let (x, y) = (i < a.count ? a[i] : 0, i < b.count ? b[i] : 0)
      if x != y { return x > y }
    }
    return false
  }

  /** One maker's models a line at a time, in the order the app lists the lines (Claude's in its own), newest first in each. */
  static func sorted(_ models: [ModelOption]) -> [Entry] {
    let placed = models.enumerated().map { at, m -> (model: ModelOption, line: String, version: [Int], at: Int) in
      var p = parse(m.id)
      // a short id for the newest of its line ("opus", labelled "Opus 5.5") says its version in the label
      if p.version.isEmpty { p.version = parse(short(m.label)).version }
      return (m, p.line, p.version, at)
    }
    var lines: [String] = []
    for p in placed where !lines.contains(p.line) { lines.append(p.line) }
    let rank = { (line: String) in claude.firstIndex(of: line) ?? claude.count }
    lines = lines.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
    return lines.flatMap { line in
      placed.filter { $0.line == line }.sorted { $0.version == $1.version ? $0.at < $1.at : newer($0.version, $1.version) }
        .map { Entry(id: $0.model.id, name: name(of: $0.model)) }
    }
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
