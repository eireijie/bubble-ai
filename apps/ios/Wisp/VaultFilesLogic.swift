import Foundation

/** Who the top folders belong to, to name them. */
struct DriveWho {
  var meId: String?
  var members: [String: String] = [:]
  var agents: [String: String] = [:]
  var teams: [String: String] = [:]
}

enum DriveSort: String, CaseIterable {
  case changed, name, size
  var title: String {
    switch self {
    case .changed: "Newest"
    case .name: "Name"
    case .size: "Size"
    }
  }
}

/** What Files works out, with no views in it (the desktop's files/paths.ts). */
enum DriveLogic {
  static let maxBytes = 100 * 1024 * 1024

  /** A query string with everything but plain characters encoded: "+" and "&" are part of names. */
  static func query(_ items: [(String, String)]) -> String {
    let safe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~/")
    return items.map { "\($0.0)=\($0.1.addingPercentEncoding(withAllowedCharacters: safe) ?? "")" }.joined(separator: "&")
  }

  static func root(of path: String) -> String {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    if parts.first == "shared" || parts.count < 2 { return parts.first ?? "" }
    return "\(parts[0])/\(parts[1])"
  }

  static func isRoot(_ path: String) -> Bool { !path.isEmpty && root(of: path) == path }

  static func parent(of path: String) -> String {
    guard !isRoot(path), let cut = path.lastIndex(of: "/") else { return "" }
    return String(path[..<cut])
  }

  static func rootName(_ root: String, _ who: DriveWho) -> String {
    let parts = root.split(separator: "/").map(String.init)
    if parts.first == "shared" { return "Shared" }
    let id = parts.count > 1 ? parts[1] : ""
    switch parts.first {
    case "people": return id == who.meId ? "Only you" : (who.members[id] ?? "Someone")
    case "agents": return who.agents[id] ?? "Removed agent"
    default: return who.teams[id] ?? "Removed team"
    }
  }

  /** "Recipes / Bread": where something is. */
  static func place(_ path: String, _ who: DriveWho) -> String {
    guard !path.isEmpty else { return "" }
    let top = root(of: path)
    let rest = path == top ? [] : path.dropFirst(top.count + 1).split(separator: "/").map(String.init)
    return ([rootName(top, who)] + rest).joined(separator: " / ")
  }

  /** The top folders listed: another person's only once there's something in it. Shared first, then yours, agents, teams. */
  static func shownRoots(_ roots: [DriveEntry], _ who: DriveWho, at path: String) -> [DriveEntry] {
    let mine = "people/\(who.meId ?? "")"
    func order(_ p: String) -> Int { p == "shared" ? 0 : p == mine ? 1 : p.hasPrefix("agents/") ? 2 : p.hasPrefix("teams/") ? 3 : 4 }
    return roots.enumerated()
      .filter { !$0.element.path.hasPrefix("people/") || $0.element.path == mine || ($0.element.items ?? 0) > 0 || root(of: path) == $0.element.path }
      .sorted { (order($0.element.path), $0.offset) < (order($1.element.path), $1.offset) }
      .map(\.element)
  }

  /** Folders first; then by what was picked. Folders under "Newest" go by name. */
  static func sorted(_ entries: [DriveEntry], by sort: DriveSort) -> [DriveEntry] {
    func byName(_ a: DriveEntry, _ b: DriveEntry) -> Bool { a.name.localizedStandardCompare(b.name) == .orderedAscending }
    return entries.sorted { a, b in
      if a.isFolder != b.isFolder { return a.isFolder }
      switch sort {
      case .name: return byName(a, b)
      case .changed:
        if !a.isFolder, (a.updatedAt ?? "") != (b.updatedAt ?? "") { return (a.updatedAt ?? "") > (b.updatedAt ?? "") }
        return byName(a, b)
      case .size:
        let x = a.size ?? a.items ?? 0, y = b.size ?? b.items ?? 0
        return x != y ? x > y : byName(a, b)
      }
    }
  }

  /** A name nothing in `taken` has: "Menu.md", "Menu (2).md". */
  static func freeName(_ name: String, _ taken: [String]) -> String {
    let have = Set(taken.map { $0.lowercased() })
    guard have.contains(name.lowercased()) else { return name }
    let ext = (name as NSString).pathExtension
    let stem = ext.isEmpty ? name : (name as NSString).deletingPathExtension
    var n = 2
    while true {
      let next = "\(stem) (\(n))" + (ext.isEmpty ? "" : ".\(ext)")
      if !have.contains(next.lowercased()) { return next }
      n += 1
    }
  }

  /** A typed name, ready to be a file's: slashes can't be in one, and it can't be all dots. */
  static func cleanName(_ name: String) -> String {
    var out = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: "\\", with: "-").trimmingCharacters(in: .whitespacesAndNewlines)
    while out.hasSuffix(".") { out.removeLast() }
    return out
  }

  /** The new name for a rename: a doc keeps its ending when you leave it off. */
  static func renamed(_ old: String, to typed: String, folder: Bool) -> String {
    let name = cleanName(typed)
    let ext = (old as NSString).pathExtension
    if !folder, ["md", "markdown"].contains(ext.lowercased()), !["md", "markdown"].contains((name as NSString).pathExtension.lowercased()) { return "\(name).\(ext)" }
    return name
  }

  static func isText(_ name: String) -> Bool {
    ["md", "markdown", "txt", "log", "csv", "tsv", "json", "yaml", "yml", "xml", "html", "css", "js", "ts", "swift", "py", "sh", "toml", "ini", "conf", "env"].contains((name as NSString).pathExtension.lowercased())
  }

  static func size(_ bytes: Int?) -> String {
    guard let bytes else { return "" }
    if bytes < 1000 { return "\(bytes) B" }
    if bytes < 1_000_000 { return "\(Int((Double(bytes) / 1000).rounded())) KB" }
    let mb = Double(bytes) / 1_000_000
    if bytes < 1_000_000_000 { return "\(mb.formatted(.number.precision(.fractionLength(0...1)))) MB" }
    return "\((Double(bytes) / 1_000_000_000).formatted(.number.precision(.fractionLength(1)))) GB"
  }

  static func folderSize(_ e: DriveEntry) -> String {
    guard let items = e.items else { return "" }
    let word = (e.folders ?? 0) > 0 ? "item" : "file"
    return "\(items) \(word)\(items == 1 ? "" : "s")"
  }

  /** "now", "12:48 AM", "yesterday", "Saturday", "Dec 12": what follows who changed it. */
  static func when(_ date: Date?, now: Date = Date(), calendar: Calendar = .current, locale: Locale = Locale(identifier: "en_US")) -> String {
    guard let date else { return "" }
    if now.timeIntervalSince(date) < 60 { return "now" }
    let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
    var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
    if days <= 0 { style = style.hour().minute() }
    else if days == 1 { return "yesterday" }
    else if days < 7 { style = style.weekday(.wide) }
    else if calendar.component(.year, from: date) == calendar.component(.year, from: now) { style = style.month(.abbreviated).day() }
    else { style = style.month(.abbreviated).day().year() }
    return date.formatted(style)
  }

  /** "You", a person by their first name, or an agent by its. */
  static func changer(_ by: Actor?, _ who: DriveWho) -> String {
    guard let by else { return "" }
    if by.kind == .agent { return who.agents[by.id] ?? "Agent" }
    if by.id == who.meId { return "You" }
    return who.members[by.id]?.split(separator: " ").first.map(String.init) ?? "Someone"
  }

  /** A few plain words for something that didn't work: the hub's own when it answered. */
  static func problem(_ error: Error, _ verb: String) -> String? {
    if error is Store.Stale || error is CancellationError || (error as? URLError)?.code == .cancelled { return nil }
    guard let failure = error as? API.Failure, failure.status > 0 else { return "Couldn't \(verb) that. Check your connection." }
    if failure.status >= 500 { return "Couldn't \(verb) that. Try again." }
    let said = failure.message
    let line = said.prefix(1).uppercased() + said.dropFirst()
    return ".!?".contains(line.last ?? " ") ? line : line + "."
  }
}
