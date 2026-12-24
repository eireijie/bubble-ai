import Foundation

/** One row of Passwords: a Vault item or a 1Password login. Never holds a saved secret. */
struct VaultEntry: Identifiable, Hashable {
  /** what grants and history are kept by: "vault:<id>" or "op:<id>" */
  var ref: String
  /** the Vault item's id, "" for a password manager's login */
  var itemId: String
  var type: String
  var name: String
  var site: String?
  var username: String?
  var hasTotp = false
  var keys: [String] = []
  var hosts: [String] = []
  var grants: [VaultGrant] = []
  var blocked: [String] = []
  var id: String { ref }
  /** kept in 1Password: changed there, not here */
  var managed: Bool { itemId.isEmpty }
}

enum VaultAccess: String, CaseIterable {
  case always, ask, no
  var title: String {
    switch self {
    case .always: "Always"
    case .ask: "Ask me"
    case .no: "No"
    }
  }
  var symbol: String {
    switch self {
    case .always: "checkmark.circle"
    case .ask: "hand.raised"
    case .no: "nosign"
    }
  }
}

struct VaultAccessRequest: Equatable {
  var method: String
  var path: String
}

/** The small forms: what each asks for. */
enum VaultFormKind: Equatable, Identifiable {
  case login, key, note
  case edit(VaultEntry)
  case code(VaultEntry)
  var id: String {
    switch self {
    case .login: "login"
    case .key: "key"
    case .note: "note"
    case .edit(let e): "edit:\(e.ref)"
    case .code(let e): "code:\(e.ref)"
    }
  }
}

struct VaultField: Identifiable {
  var key: String
  var label: String
  var secret = false
  var area = false
  var prompt = ""
  var initial = ""
  var web = false
  var id: String { key }
}

/** What Passwords works out, with no views in it (the desktop's passwords/logic.ts). */
enum VaultLogic {
  static func entries(_ data: VaultData) -> [VaultEntry] {
    let own = data.items.map { VaultEntry(ref: "vault:\($0.id)", itemId: $0.id, type: $0.type, name: $0.name, site: $0.site, username: $0.username, hasTotp: $0.hasTotp, keys: $0.keys, hosts: $0.hosts, grants: $0.grants, blocked: $0.blocked ?? []) }
    let theirs = data.logins.map { VaultEntry(ref: $0.ref, itemId: "", type: "login", name: $0.name, site: $0.site, username: $0.username.isEmpty ? nil : $0.username, hosts: [$0.site], grants: $0.grants, blocked: $0.blocked ?? []) }
    let order = ["login": 0, "credential": 1, "note": 2]
    return (own + theirs).sorted {
      let a = order[$0.type] ?? 3, b = order[$1.type] ?? 3
      return a != b ? a < b : $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending
    }
  }

  static func matches(_ e: VaultEntry, _ query: String) -> Bool {
    let q = query.trimmingCharacters(in: .whitespaces).lowercased()
    if q.isEmpty { return true }
    return ([e.name, e.site ?? "", e.username ?? ""] + e.hosts + e.keys).contains { $0.lowercased().contains(q) }
  }

  static func symbol(_ type: String) -> String { type == "login" ? "key" : type == "credential" ? "curlybraces" : "doc" }

  static func names(_ list: [String]) -> String {
    if list.count <= 1 { return list.first ?? "" }
    if list.count > 3 { return "\(list[0]), \(list[1]) and \(list.count - 2) others" }
    return "\(list.dropLast().joined(separator: ", ")) and \(list.last!)"
  }

  /** Agents that can use it without asking right now. */
  static func holders(_ e: VaultEntry, _ agents: [(id: String, name: String)]) -> [String] {
    agents.filter { a in e.grants.contains { $0.agentId == a.id } }.map(\.name)
  }

  /** The grey line under a name. */
  static func sub(_ e: VaultEntry, _ agents: [(id: String, name: String)], owner: Bool) -> String {
    switch e.type {
    case "login":
      let line = e.name.lowercased() == e.site?.lowercased() ? (e.username ?? e.site ?? "") : (e.site ?? "")
      return e.managed ? "\(line) · 1Password" : line
    case "credential": return e.hosts.first ?? e.keys.joined(separator: ", ")
    default:
      let held = names(holders(e, agents))
      return held.isEmpty ? (owner ? "Only you" : "No agents") : held
    }
  }

  static func access(_ e: VaultEntry, _ agentId: String) -> VaultAccess {
    if e.blocked.contains(agentId) { return .no }
    // a one-time yes runs out: it asks again after, so it isn't "Always"
    return e.grants.contains { $0.agentId == agentId && $0.until == nil } ? .always : .ask
  }

  /** The request that moves an agent to `next`; nil when there's nothing to change. */
  static func request(_ e: VaultEntry, _ agentId: String, _ next: VaultAccess) -> VaultAccessRequest? {
    func at(_ kind: String, _ method: String) -> VaultAccessRequest { .init(method: method, path: "/api/vault/\(kind)/\(e.ref)/\(agentId)") }
    if next == access(e, agentId), !(next == .ask && e.grants.contains { $0.agentId == agentId }) { return nil }
    switch next {
    case .always: return at("grants", "PUT")
    case .no: return at("blocks", "PUT")
    case .ask: return at(e.blocked.contains(agentId) ? "blocks" : "grants", "DELETE")
    }
  }

  static func deleteWarning(_ e: VaultEntry, _ agents: [(id: String, name: String)]) -> String {
    let held = holders(e, agents)
    return held.isEmpty ? "No agent has it. This can't be undone." : "\(names(held)) \(held.count == 1 ? "loses" : "lose") it. This can't be undone."
  }

  /** "Atlas signed in to zendesk.com". */
  static func use(_ line: VaultAuditLine, _ e: VaultEntry, agent: String?) -> String {
    let who = agent ?? "A removed agent"
    let d = line.detail
    func after(_ prefix: String) -> String? { d.hasPrefix(prefix) ? String(d.dropFirst(prefix.count)) : nil }
    let words = d.split(separator: " ").map(String.init)
    let did: String
    if let site = after("filled on ") { did = "signed in to \(site)" }
    else if d.hasPrefix("nothing filled") { did = "tried to sign in to \(e.site ?? e.name)" }
    else if d == "read" { did = "read it" }
    else if words.count == 4, words[2] == "→" { did = "used it with \(words[1].split(separator: "/").first.map(String.init) ?? words[1])" }
    else if words.count == 3, words[2] == "failed" { did = "couldn't reach \(words[1])" }
    else if d.hasPrefix("ran ") { did = "used it in a command" }
    else { did = "used it" }
    return "\(who) \(did)"
  }

  // MARK: what was typed

  /** "https://www.zendesk.com/login" → "zendesk.com" (packages/core siteOf). */
  static func site(_ text: String) -> String? {
    let raw = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if raw.isEmpty || raw.contains(where: \.isWhitespace) { return nil }
    guard var host = URLComponents(string: raw.contains("://") ? raw : "https://\(raw)")?.host?.lowercased(), !host.isEmpty else { return nil }
    if !host.contains(".") && host != "localhost" { return nil }
    if host.hasPrefix("www.") { host.removeFirst(4) }
    return host
  }

  static func validHost(_ host: String) -> Bool {
    let h = host.trimmingCharacters(in: .whitespaces)
    return h.wholeMatch(of: /\*\.[A-Za-z0-9.\-]+\.[A-Za-z]+/) != nil || site(h) != nil
  }

  static func hosts(_ text: String) -> [String] { text.split { $0 == "," || $0.isWhitespace }.map(String.init) }

  static func validVariable(_ name: String) -> Bool { name.wholeMatch(of: /[A-Za-z_][A-Za-z0-9_]*/) != nil }

  static func validCode(_ input: String) -> Bool {
    let raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
    var key = raw
    if raw.lowercased().hasPrefix("otpauth:") {
      guard let url = URLComponents(string: raw), url.host?.lowercased() != "hotp" else { return false }
      key = url.queryItems?.first { $0.name == "secret" }?.value ?? ""
    }
    let clean = key.uppercased().filter { !$0.isWhitespace && $0 != "=" && $0 != "-" }
    return clean.count >= 16 && clean.allSatisfy { "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".contains($0) }
  }

  static func title(_ form: VaultFormKind) -> String {
    switch form {
    case .login: "New sign-in"
    case .key: "New key"
    case .note: "New note"
    case .edit: "Edit"
    case .code: "Login code"
    }
  }

  static func fields(_ form: VaultFormKind) -> [VaultField] {
    let keep = "Empty keeps it"
    switch form {
    case .login:
      return [.init(key: "site", label: "Website", prompt: "example.com", web: true), .init(key: "username", label: "Username or email"),
              .init(key: "password", label: "Password", secret: true), .init(key: "name", label: "Name", prompt: "Optional")]
    case .key:
      return [.init(key: "name", label: "Name", prompt: "Stripe"), .init(key: "value", label: "Key", secret: true),
              .init(key: "variable", label: "Variable name", initial: "API_KEY"), .init(key: "hosts", label: "Website it's for", prompt: "api.stripe.com", web: true)]
    case .note: return [.init(key: "name", label: "Name", prompt: "Alarm code"), .init(key: "body", label: "Note", area: true)]
    case .code: return [.init(key: "totp", label: "Setup key from the site", secret: true)]
    case .edit(let e):
      var out = [VaultField(key: "name", label: "Name", initial: e.name)]
      if e.type == "login" {
        out += [.init(key: "site", label: "Website", initial: e.site ?? "", web: true), .init(key: "username", label: "Username or email", initial: e.username ?? ""),
                .init(key: "password", label: "New password", secret: true, prompt: keep)]
      }
      if e.type == "credential" {
        out.append(.init(key: "hosts", label: "Website it's for", initial: e.hosts.joined(separator: ", "), web: true))
        out += e.keys.map { .init(key: "value:\($0)", label: "New \($0)", secret: true, prompt: keep) }
      }
      if e.type == "note" { out.append(.init(key: "body", label: "New note", area: true, prompt: keep)) }
      return out
    }
  }

  /** What's wrong with what was typed, and the body to send when nothing is. */
  static func check(_ form: VaultFormKind, _ v: [String: String]) -> (errors: [String: String], body: Fields?) {
    var errors: [String: String] = [:]
    var body: Fields = [:]
    func raw(_ k: String) -> String { v[k] ?? "" }
    func trimmed(_ k: String) -> String { raw(k).trimmingCharacters(in: .whitespacesAndNewlines) }
    func put(_ k: String, _ value: any Encodable & Sendable) { body[k] = AnyEncodable(value) }
    switch form {
    case .login:
      let found = site(raw("site"))
      if found == nil { errors["site"] = "Enter a website, like example.com." }
      if raw("password").isEmpty { errors["password"] = "Enter the password." }
      put("type", "login"); put("name", trimmed("name").isEmpty ? (found ?? "") : trimmed("name")); put("site", trimmed("site")); put("password", raw("password"))
      if !trimmed("username").isEmpty { put("username", trimmed("username")) }
    case .key:
      let list = hosts(raw("hosts"))
      if trimmed("name").isEmpty { errors["name"] = "Give it a name." }
      if trimmed("value").isEmpty { errors["value"] = "Enter the key." }
      if !validVariable(trimmed("variable")) { errors["variable"] = "Use letters, numbers and _ only, like API_KEY." }
      if !list.allSatisfy(validHost) { errors["hosts"] = "Enter websites, like api.stripe.com." }
      put("type", "credential"); put("name", trimmed("name")); put("values", [trimmed("variable"): trimmed("value")]); put("hosts", list)
    case .note:
      if trimmed("name").isEmpty { errors["name"] = "Give it a name." }
      if trimmed("body").isEmpty { errors["body"] = "Write the note." }
      put("type", "note"); put("name", trimmed("name")); put("body", raw("body"))
    case .code:
      if !validCode(raw("totp")) { errors["totp"] = "That isn't a setup key." }
      put("totp", trimmed("totp"))
    case .edit(let e):
      if trimmed("name").isEmpty { errors["name"] = "Give it a name." }
      else if trimmed("name") != e.name { put("name", trimmed("name")) }
      if e.type == "login" {
        if let found = site(raw("site")) { if found != e.site { put("site", trimmed("site")) } }
        else { errors["site"] = "Enter a website, like example.com." }
        if trimmed("username") != (e.username ?? "") { body["username"] = .nullable(trimmed("username")) }
        if !raw("password").isEmpty { put("password", raw("password")) }
      }
      if e.type == "credential" {
        let list = hosts(raw("hosts"))
        if !list.allSatisfy(validHost) { errors["hosts"] = "Enter websites, like api.stripe.com." }
        else if list != e.hosts { put("hosts", list) }
        // the names go along with every value; the empty ones keep what's saved
        let values = Dictionary(uniqueKeysWithValues: e.keys.map { ($0, trimmed("value:\($0)")) })
        if values.values.contains(where: { !$0.isEmpty }) { put("values", values) }
      }
      if e.type == "note", !trimmed("body").isEmpty { put("body", raw("body")) }
    }
    return (errors, errors.isEmpty ? body : nil)
  }
}
