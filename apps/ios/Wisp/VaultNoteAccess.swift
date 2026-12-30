import Foundation

/**
 * What an agent starts every chat with, and what it can open when it needs to, worked out from the same
 * rules the server goes by (packages/core access.ts; the web's views/memory/agentStarts.ts).
 */

/** A rule as the server sends it: the built-in defaults have no id. */
struct VaultRule: Decodable {
  var id: String?
  var path: String
  var subject: MemorySubject
  var level: String
  var startup: Bool?
  var builtin: Bool?
}
struct VaultAgentRules: Decodable { var rules: [VaultRule] }

enum VaultNoteAccess {
  static let agentsNote = "shared/AGENTS.md"
  static let levels = ["none", "read", "edit", "manage"]
  static func isAgentsNote(_ path: String) -> Bool { path.lowercased() == agentsNote.lowercased() }
  /** skills are listed in an agent's instructions by name; they aren't notes it reads */
  static func isSkill(_ path: String) -> Bool { path.range(of: "(^|/)skills/[^/]+/SKILL\\.md$", options: [.regularExpression, .caseInsensitive]) != nil }

  private static func key(_ path: String) -> String { path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased() }
  static func covers(_ rule: String, _ path: String) -> Bool {
    let r = key(rule), p = key(path)
    return r.isEmpty || p == r || p.hasPrefix(r + "/")
  }

  /** Who is asking: one agent (with the teams and roles its rules name) or a person. */
  struct Viewer {
    var agent: String?
    var user: String?
    var role: String?
    var teams: [String] = []
    var roles: [(String, String)] = []

    /** 4 = by name, 3 = by team role, 2 = by team, 1 = by kind, 0 = not at all */
    func specificity(_ s: MemorySubject) -> Int {
      if let user {
        switch s.kind {
        case "user": return s.id == user ? 4 : 0
        case "members": return role == "owner" || role == "member" ? 1 : 0
        case "guests": return role == "guest" ? 1 : 0
        default: return 0
        }
      }
      switch s.kind {
      case "agent": return s.id == agent ? 4 : 0
      case "role": return roles.contains { $0.0.lowercased() == s.team?.lowercased() && $0.1.lowercased() == s.role?.lowercased() } ? 3 : 0
      case "team": return teams.contains { $0.lowercased() == s.name?.lowercased() } ? 2 : 0
      case "all_agents": return 1
      default: return 0
      }
    }
  }

  static func viewer(agent: String, _ rules: [VaultRule]) -> Viewer {
    Viewer(agent: agent, teams: rules.compactMap { $0.subject.kind == "team" ? $0.subject.name : nil },
      roles: rules.compactMap { r in r.subject.kind == "role" ? r.subject.team.flatMap { t in r.subject.role.map { (t, $0) } } : nil })
  }

  /** The level a viewer has on a path: the deepest rule wins, then the most specific, then a stored one over a default. */
  static func checker(_ v: Viewer, _ rules: [VaultRule]) -> (String) -> String {
    if v.user != nil && v.role == "owner" { return { _ in "manage" } }
    let mine = rules.map { (rule: $0, key: key($0.path), spec: v.specificity($0.subject)) }
      .filter { $0.spec > 0 }
      .sorted { a, b in
        let da = a.key.isEmpty ? 0 : a.key.split(separator: "/").count, db = b.key.isEmpty ? 0 : b.key.split(separator: "/").count
        if da != db { return da > db }
        if a.spec != b.spec { return a.spec > b.spec }
        if (a.rule.builtin ?? false) != (b.rule.builtin ?? false) { return !(a.rule.builtin ?? false) }
        return (levels.firstIndex(of: a.rule.level) ?? 0) > (levels.firstIndex(of: b.rule.level) ?? 0)
      }
    return { path in
      let p = key(path)
      guard let hit = mine.first(where: { $0.key.isEmpty || p == $0.key || p.hasPrefix($0.key + "/") }) else { return "none" }
      var level = hit.rule.level
      // agents never manage access; guests only ever read
      if v.agent != nil && level == "manage" { level = "edit" }
      if v.role == "guest" && (level == "edit" || level == "manage") { level = "read" }
      return level
    }
  }

  private static func starting(_ v: Viewer, _ rules: [VaultRule]) -> [VaultRule] {
    rules.filter { ($0.startup ?? false) && !($0.builtin ?? false) && v.specificity($0.subject) > 0 }
  }

  struct Start: Identifiable {
    enum Why: Equatable { case everyone, own, added, group(String) }
    var path: String
    var why: Why
    /** the rule on this very note for this very agent, when that's the one: it can be taken back */
    var rule: VaultRule?
    var id: String { path }
  }
  struct Reads {
    var starts: [Start] = []
    /** what it can open and doesn't start with */
    var later: [String] = []
  }

  static func reads(agent: String, rules: [VaultRule], paths: [String]) -> Reads {
    let v = viewer(agent: agent, rules)
    let check = checker(v, rules)
    let can = paths.filter { check($0) != "none" }
    let loading = starting(v, rules)
    let soul = "agents/\(agent)/soul.md"
    var out = Reads()
    for path in can {
      if path.lowercased() == soul.lowercased() { out.starts.append(Start(path: path, why: .own)); continue }
      let by = loading.filter { covers($0.path, path) }
      guard !by.isEmpty else { continue }
      // the one rule that loads it is on this very note: taking it back stops it
      let direct = by.count == 1 && by[0].path.lowercased() == path.lowercased() ? by[0] : nil
      if let group = by.first(where: { $0.subject.kind != "agent" }) {
        let why: Start.Why = group.subject.kind == "all_agents" ? .everyone : .group((group.subject.kind == "team" ? group.subject.name : group.subject.role) ?? "")
        out.starts.append(Start(path: path, why: why))
      } else { out.starts.append(Start(path: path, why: .added, rule: direct)) }
    }
    // AGENTS.md, then its own SOUL.md, then the rest by name
    func rank(_ s: Start) -> Int { isAgentsNote(s.path) ? 0 : s.why == .own ? 1 : 2 }
    out.starts.sort { rank($0) != rank($1) ? rank($0) < rank($1) : $0.path.localizedStandardCompare($1.path) == .orderedAscending }
    let first = Set(out.starts.map(\.path))
    out.later = can.filter { !first.contains($0) && !isSkill($0) }.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    return out
  }

  /** What to send to change what an agent starts with. */
  enum Change {
    case put(path: String, subject: MemorySubject, level: String, startup: Bool)
    case remove(id: String)
  }

  /** Start every chat with a note: what the agent may do with it stays as it is. */
  static func startWith(agent: String, rules: [VaultRule], path: String) -> Change {
    let level = checker(viewer(agent: agent, rules), rules)(path)
    return .put(path: path, subject: MemorySubject(kind: "agent", id: agent), level: level == "none" ? "read" : level, startup: true)
  }

  /** Stop starting with one: the rule goes, unless it's also what lets the agent open the note. */
  static func stopStarting(agent: String, rules: [VaultRule], rule: VaultRule) -> Change {
    let without = rules.filter { !($0.id == rule.id && $0.path == rule.path) }
    let after = checker(viewer(agent: agent, without), without)(rule.path)
    if after == rule.level, let id = rule.id { return .remove(id: id) }
    return .put(path: rule.path, subject: rule.subject, level: rule.level, startup: false)
  }

  /** Does every agent start with AGENTS.md? */
  static func everyoneStarts(_ rules: [VaultRule]) -> Bool {
    rules.contains { ($0.startup ?? false) && !($0.builtin ?? false) && $0.level != "none" && $0.subject.kind == "all_agents" && covers($0.path, agentsNote) }
  }
  /** every agent starts with AGENTS.md and only reads it: people write it */
  static var startEveryone: Change { .put(path: agentsNote, subject: MemorySubject(kind: "all_agents"), level: "read", startup: true) }

  /** May this person change who can open this (and so what an agent starts with)? */
  static func canManage(me: String, role: String, rules: [VaultRule], path: String) -> Bool {
    let mine = "people/\(me)"
    let defaults = [
      VaultRule(path: "", subject: MemorySubject(kind: "members"), level: "edit", builtin: true),
      VaultRule(path: "shared", subject: MemorySubject(kind: "guests"), level: "read", builtin: true),
      VaultRule(path: mine, subject: MemorySubject(kind: "user", id: me), level: "manage", builtin: true),
    ]
    return checker(Viewer(user: me, role: role), defaults + rules.filter { !($0.builtin ?? false) })(path) == "manage"
  }
}

extension Store {
  /** the rules people set, on what this person can read */
  func vaultRules() async throws -> [VaultRule] { try await fetch { try await $0.get("/api/access/rules") } }
  /** every rule that names one agent, the defaults too */
  func vaultAgentRules(_ id: String) async throws -> [VaultRule] {
    let got: VaultAgentRules = try await fetch { try await $0.get("/api/access/agents/\(id)") }
    return got.rules
  }
  func apply(_ change: VaultNoteAccess.Change) async throws {
    switch change {
    case .put(let path, let subject, let level, let startup): try await setMemoryAccess(path: path, subject: subject, level: level, startup: startup)
    case .remove(let id):
      try await fetch { try await $0.delete("/api/access/\(id)") }
      memoryVersion += 1
    }
  }
}
