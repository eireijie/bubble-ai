// "Ask Bubble" in other apps' Services menus. The Mac app's Info.plist puts it there under a port name, which this
// helper takes (`asks`): macOS then hands it the words or files that were chosen, and nothing goes back to that app.
// Where they came from is told only when that's certain. macOS doesn't say who asked, and any program of this person's
// may call a service, so what comes is never trusted.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// As much of some words as is taken, without the space round them. It never goes through all of them: the app that asks
/// waits meanwhile, and they may be a whole book.
func taken(_ words: String) -> (text: String, more: Bool) {
  let space = { (c: Character) in c.isWhitespace || c.isNewline }
  let from = words.drop(while: space)
  let end = from.index(from.startIndex, offsetBy: 8000, limitedBy: from.endIndex) ?? from.endIndex
  var text = from[..<end]
  while let c = text.last, space(c) { text.removeLast() }
  return (String(text), end < from.endIndex)
}

/// What was handed over: files, or else words.
struct Given: Equatable {
  var text = "", files: [String] = [], more = false
  /// Nil when there's nothing in it. Finder gives a file's name as words too: then it's the files.
  init?(files urls: [URL], text words: String?) {
    if !urls.isEmpty {
      files = urls.prefix(20).map { ($0 as NSURL).filePathURL?.path ?? $0.path }
      more = urls.count > 20
      return
    }
    guard let words = words.map(taken), !words.text.isEmpty else { return nil }
    (text, more) = words
  }
}

/// Did their own hand do it just now: a click was the last thing they did, within 1.5 s. `click` and `key`: how many
/// seconds ago. Not keys, even a shortcut of theirs for this: any program can see that something was copied, and call this
/// with those very words while Command is still down.
func byHand(click: Double, key: Double) -> Bool { click <= 1.5 && click < key }

/// What's told of what was handed over, or nil for nothing at all. `own`: Bubble AI itself was in front, so this isn't
/// another app's menu. `selected`: what the app in front says is selected in it, when it could be asked.
func askedTells(_ given: Given, own: Bool, isPrivate: Bool, selected: Selection?, chosen: Bool) -> [String: Any]? {
  if own { return nil }
  // a card's number on its own is private, wherever it was
  if isPrivate || selected?.hidden == true || isCardNumber(given.text) { return ["private": true, "chosen": chosen] }
  var d: [String: Any] = ["chosen": chosen]
  if given.more { d["more"] = true }
  if !given.files.isEmpty {
    d["files"] = given.files
    return d
  }
  d["text"] = given.text
  // certain where it came from: the app says this very text is what's selected in it
  if let s = selected, taken(s.text).text == given.text {
    d["app"] = appJson(s.window)
    d["window"] = windowJson(s.window)
    if let u = s.url { d["url"] = u }
    if let f = s.frame { d["frame"] = json(f) }
  }
  return d
}

/// The app that was in front.
private struct Asker { let pid: pid_t; let app: String; let name: String }

/// Is the app in front, its window, or what's under the pointer private? Then nothing of it is told.
private func isPrivateThere(_ front: Asker?, _ p: CGPoint?, _ all: [Win], _ rules: Rules) -> Bool {
  func isSecretThing(_ e: AXUIElement) -> Bool { Facts(e)?.isSecret == true || inOwnPage(e, rules.avoid) }
  if let front {
    if rules.hides(app: front.app, name: front.name) { return true }
    if let w = windowIn(front.pid, all)?.win {
      if isPrivate(w, rules) { return true }
    } else if rules.isBrowser(front.app) { return true }
    // what's in a secret box they're typing in may be what was chosen
    if mayLook(), let e = element(apps.element(front.pid), kAXFocusedUIElementAttribute), isSecretThing(e) { return true }
  }
  // the first ordinary window there: not the menu they chose from, or the Dock's, which covers the whole screen
  guard let p, !landsOnOwn(p, rules), let w = all.first(where: { $0.frame.contains(p) && ($0.layer < 20 && !seesThrough($0) || rules.hides(app: $0.app, name: $0.name) && coversPoint($0, p)) }) else { return false }
  if isPrivate(w, rules) { return true }
  guard mayLook(), let e = hit(w.pid, p) else { return false }
  return isSecretThing(e)
}

/// What the app says is selected in the window they're in. Chrome and the like need a moment before they say what's in
/// a page. Nil when it can't be asked.
private func selectedThere(_ w: Win, _ rules: Rules) -> Selection? {
  let end = Date().addingTimeInterval(0.9)
  var s = try? selection(in: w, named: true, rules)
  while let now = s, !now.hidden, now.text.isEmpty, apps.stillOpening(w.pid), !isStuck(w.pid), Date() < end {
    usleep(60_000)
    s = try? selection(in: w, named: true, rules)
  }
  return s
}

final class Asking: NSObject {
  /// where the app that asked is looked into, once it has been let go
  let after = DispatchQueue(label: "asked", qos: .userInitiated)
  private var last = -Double.infinity
  private var port: String?

  /// {op:"asks"}, on the main thread: takes the service under this name, once, until this helper ends.
  func serve(_ name: String) {
    guard port == nil else { return }
    port = name
    NSRegisterServicesProvider(self, name)
  }

  /// The service (NSMessage askBubble). The app that asks waits until this returns, so asking it anything here would
  /// only time out: what was handed over, and how things are this moment, then the rest on another queue.
  @objc(askBubble:userData:error:)
  func askBubble(_ pboard: NSPasteboard, userData: String?, error: AutoreleasingUnsafeMutablePointer<NSString>) {
    guard !lockedNow, let r = rules.now else { return }
    let now = ProcessInfo.processInfo.systemUptime
    // one at a time
    guard now - last >= 1 else { return }
    let urls = pboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
    guard let given = Given(files: urls, text: urls.isEmpty ? pboard.string(forType: .string) : nil) else { return }
    last = now
    // who's in front, where the pointer is and what their hand just did: now, since macOS may change it right after
    let front = activeApp(r).map { Asker(pid: $0.processIdentifier, app: $0.bundleIdentifier ?? "", name: $0.localizedName ?? "") }
    let point = CGEvent(source: nil)?.location
    let ago = { (type: CGEventType) in CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: type) }
    let clicked = [CGEventType.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp].map(ago).min() ?? .infinity
    let chosen = byHand(click: clicked, key: ago(.keyDown))
    let all = onScreen(r)
    after.async {
      let own = front.map { r.own.contains($0.pid) } ?? false
      let hidden = !own && isPrivateThere(front, point, all, r)
      var selected: Selection?
      if !own, !hidden, given.files.isEmpty, let front, let w = windowIn(front.pid, all)?.win { selected = selectedThere(w, r) }
      // it may have locked meanwhile
      guard !lockedNow, let d = askedTells(given, own: own, isPrivate: hidden, selected: selected, chosen: chosen) else { return }
      tell("asked", d)
    }
  }
}
let asking = Asking()
