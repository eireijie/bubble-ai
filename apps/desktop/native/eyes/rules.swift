// What is never read, kept in one place and asked by every request. Bubble AI's Mac app sends its part
// (`rules`) before anything else; the rest is built in (shared/offlimits.swift). Plain logic, tried in
// check/logic.swift.
import Darwin
import Foundation

struct Rules {
  /// more apps that hold secrets, and the ones their person keeps private (bundle ids, without case)
  var secret = Set<String>(), privates = Set<String>()
  /// Bubble AI's own processes: never read, never in a picture, never in the way of what's under them
  var own = Set<pid_t>()
  /// hosts whose pages aren't read: Bubble AI itself, open in a browser
  var avoid = Set<String>()
  /// more apps to treat as browsers: their windows are checked for private browsing and those hosts
  var browsers = Set<String>()
  /// more apps whose windows are notification banners (macOS's own are built in, bannerApps below)
  var banners = Set<String>()
  /// pictures stay on this Mac: only words go anywhere
  var wordsOnly = false
  /// For tests: as if macOS hadn't allowed Accessibility.
  var blind = false
  /// For tests: only these processes exist. Everything else on this Mac isn't listed, read, watched, recorded or in a picture.
  var only: Set<pid_t>?

  init(_ r: [String: Any] = [:]) {
    func names(_ key: String) -> Set<String> { Set((r[key] as? [String] ?? []).map { $0.lowercased() }) }
    func pids(_ key: String) -> Set<pid_t>? { (r[key] as? [Any]).map { Set($0.compactMap { ($0 as? NSNumber).flatMap { pid_t(exactly: $0) } }) } }
    secret = names("secret"); privates = names("private"); avoid = names("avoid"); browsers = names("browsers"); banners = names("banners")
    wordsOnly = (r["pictures"] as? String).map { $0 != "send" } ?? false
    own = pids("own") ?? []
    only = pids("only")
    blind = r["blind"] as? Bool == true
  }

  /// As if it weren't there at all.
  func skips(_ pid: pid_t) -> Bool { own.contains(pid) || only.map { !$0.contains(pid) } ?? false }
  /// An app that's never read, whatever its window says.
  func hides(app: String, name: String) -> Bool {
    let id = app.lowercased()
    return (id.isEmpty ? secretNames.contains(name.lowercased()) : isSecretApp(id)) || secret.contains(id) || privates.contains(id) || isBanner(id)
  }
  func isBanner(_ app: String) -> Bool {
    let id = app.lowercased()
    return bannerApps.contains(id) || banners.contains(id)
  }
  /// Can a window of this app be see-through over much of the screen: a banner app's, or a private app's above
  /// the normal windows? Then only what's really in it is greyed or counts as covering.
  func maySeeThrough(app: String, name: String, layer: Int) -> Bool { isBanner(app) || layer > 0 && hides(app: app, name: name) }
  func isBrowser(_ app: String) -> Bool {
    let id = app.lowercased()
    return browsers.contains(id) || isBrowserApp(id)
  }
}

/// macOS's notification banners: what they say is other apps' and other people's. Never read, never in a picture.
let bannerApps: Set<String> = ["com.apple.notificationcenterui", "com.apple.usernotificationcenter"]

/// What browsers call a private window, in the languages this Mac is most likely to be in.
private let privateWords = [
  "incognito", "inprivate", "private browsing", "private window", "private", "inkognito", "privater modus", "privates fenster", "privates surfen", "navigation privée", "fenêtre privée", "privée",
  "navegación privada", "navegación de incógnito", "incógnito", "privado", "privada", "anônima", "navegação privada", "navigazione anonima", "in incognito", "navigazione privata", "incognitovenster", "privénavigatie",
  "privat", "privé", "privato", "シークレット", "シークレットモード", "シークレット モード", "无痕模式", "無痕模式", "시크릿 모드", "プライベート", "プライベートブラウズ", "无痕", "無痕", "无痕浏览", "隐私浏览", "私密浏览", "私密瀏覽", "시크릿", "개인정보 보호 브라우징", "инкогнито", "приватный просмотр", "частный доступ",
]
/// Does a window's title say it's private? Browsers put it at the end, after the page's own title: "News - Google Chrome (Incognito)".
/// A page about incognito mode isn't one, so only the end counts.
func saysPrivate(title: String) -> Bool {
  let t = title.lowercased().trimmingCharacters(in: .whitespaces)
  if t.hasSuffix(")") || t.hasSuffix("）") || t.hasSuffix("]"), let open = t.lastIndex(where: { "(（[".contains($0) }) {
    if privateWords.contains(String(t[t.index(after: open)...].dropLast()).trimmingCharacters(in: .whitespaces)) { return true }
  }
  // "… — Mozilla Firefox Private Browsing", "New tab - InPrivate - Microsoft Edge"
  let ends = t.components(separatedBy: CharacterSet(charactersIn: "-–—|")).map { $0.trimmingCharacters(in: CharacterSet.whitespaces.union(CharacterSet(charactersIn: "[]"))) }
  guard ends.count > 1 else { return false }
  return ends.dropFirst().suffix(2).contains { part in privateWords.contains(part) || ["private browsing", "privater modus", "privates surfen", "navigation privée", "navegación privada", "navegação privada", "navigazione anonima", "privénavigatie", "プライベートブラウジング", "приватный просмотр"].contains { part.hasSuffix($0) && part.contains("firefox") || part == $0 } }
}
/// A badge or button in a browser's own toolbar that says so (Chrome's "Incognito", Safari's "Private").
func isPrivateBadge(_ name: String) -> Bool {
  let n = name.lowercased().trimmingCharacters(in: .whitespaces)
  return privateWords.contains(n) || n.hasPrefix("you're incognito") || n.hasPrefix("you’re incognito") || n.hasPrefix("incognito (")
}

/// An address as it leaves this Mac: queries and fragments often carry keys and names, so they go (as screenUrl in core/screen.ts).
func plainAddress(_ url: URL?) -> String? {
  guard let url, let c = URLComponents(url: url, resolvingAgainstBaseURL: true), let scheme = c.scheme?.lowercased(), scheme == "http" || scheme == "https", let host = c.percentEncodedHost, !host.isEmpty else { return nil }
  let path = c.percentEncodedPath
  return short("\(scheme)://\(host.lowercased())\(c.port.map { ":\($0)" } ?? "")\(path.isEmpty ? "/" : path)", 600)
}
