// The words and things inside part of the screen, as they'd be read there: only what shows, in reading
// order, from the apps themselves. An app that describes nothing (a game, a drawn canvas) is read from
// its own window's picture instead, on this Mac.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// One thing that was read. `words`: what it adds to the text, if anything.
struct Piece { let role: String; let name: String; let value: String?; let words: String?; let frame: CGRect; let secret: Bool }

/// Reads down through an app's things, keeping to what shows.
struct Reader {
  let until: Date
  /// nil when Bubble AI's own page can't be in it: it was looked for already
  let rules: Rules?
  private(set) var pieces: [Piece] = []
  /// some of it came from a web page; some of it was Bubble AI's own page and was left out; there was more than there was time for
  private(set) var page = false, hidden = false, cut = false
  /// big parts that show and that the app says nothing about
  private(set) var blank: [CGRect] = []
  private var seen = 0

  init(until: Date, rules: Rules?) { self.until = until; self.rules = rules }

  /// `show`: the parts of the screen it may be read in, which don't overlap.
  mutating func read(_ e: AXUIElement, _ show: [CGRect], depth: Int = 0, inPage: Bool = false) {
    seen += 1
    if seen > 6000 || pieces.count >= 600 || depth > 90 || Date() > until { cut = true; return }
    guard let f = Facts(e, kids: true) else { if isStuck(pid(of: e)) { cut = true }; return }
    var show = show
    if let r = f.frame, area(r) > 0 {
      if f.role != kAXMenuBarRole as String, !show.contains(where: { $0.intersects(r) }) { return }
      // what's scrolled out of a box has a place too, outside it
      if f.role == kAXScrollAreaRole as String || f.role == "AXWebArea" || f.role == kAXWindowRole as String {
        show = show.compactMap { let c = $0.intersection(r); return c.isNull || area(c) == 0 ? nil : c }
        if show.isEmpty { return }
      }
    }
    if f.role == "AXWebArea" {
      if let rules, isOwnPage(f, rules.avoid) { hidden = true; return }
      page = true
    }
    if f.role == kAXScrollBarRole as String || f.role == kAXSplitterRole as String { return }
    if Waking.isBlank(f), let r = f.frame { blank += show.compactMap { let c = $0.intersection(r); return c.width >= 20 && c.height >= 10 ? c : nil }; return }
    let inPage = inPage || f.role == "AXWebArea"
    if f.isSecret { keep(f, nil, nil, show); return }
    if f.isText {
      let v = said(f)
      // what a text box is made of says nothing more
      keep(f, v, f.role == kAXTextAreaRole as String ? textShown(e, in: around(show)) : v, show)
      return
    }
    if f.role == kAXStaticTextRole as String { let n = nameOf(f), all = (attr(e, kAXValueAttribute) as? String) ?? n; keep(f, nil, all, show); return }
    if f.role == "AXHeading" { let n = nameOf(f); if !n.isEmpty { keep(f, nil, n, show); return } }
    if isControl(f) {
      let n = nameOf(f), v = said(f)
      keep(f, v, [n, f.role == kAXPopUpButtonRole as String || f.role == kAXSliderRole as String ? v ?? "" : ""].filter { !$0.isEmpty }.joined(separator: ": "), show)
      return
    }
    if f.role == kAXImageRole as String { if !nameOf(f).isEmpty { keep(f, nil, nil, show) }; return }
    var kids = f.kids
    if f.role == kAXTableRole as String || f.role == kAXOutlineRole as String {
      // a long table: only the rows in view. A web page's has its titles among its rows, and lists its columns too
      let inView = elements(e, kAXVisibleRowsAttribute), rows = inView.isEmpty ? elements(e, kAXRowsAttribute) : inView
      if !rows.isEmpty { kids = (inPage ? [] : [element(e, kAXHeaderAttribute)].compactMap { $0 }) + rows }
    }
    for k in kids { read(k, show, depth: depth + 1, inPage: inPage) }
  }
  private func around(_ show: [CGRect]) -> CGRect? { show.isEmpty ? nil : show.reduce(CGRect.null) { $0.union($1) } }
  private mutating func keep(_ f: Facts, _ value: String?, _ words: String?, _ show: [CGRect]) {
    guard let r = f.frame, area(r) > 0 else { return }
    // most of it has to show, or it holds the whole part that was picked
    guard shown(r, in: show) >= 0.4 || show.contains(where: { share($0, in: r) > 0.5 }) else { return }
    pieces.append(Piece(role: roleOf(f), name: nameOf(f), value: value, words: words, frame: r, secret: f.isSecret))
  }
  var text: String { lines(pieces.compactMap { p in p.words.map { ($0, p.frame) } }) }
}

/// Windows in front of this one that hide what's under them (picture.swift draws the same line).
private func hiding(_ all: ArraySlice<Win>) -> [CGRect] { all.filter { $0.layer == 0 }.map(\.frame) }

/// {op:"region"}
func region(_ rect: CGRect, window id: CGWindowID?, _ rules: Rules) throws -> [String: Any] {
  let all = onScreen(rules).filter { $0.frame.intersects(rect) || $0.id == id }
  var parts: [(win: Win, show: [CGRect])] = [], covered = false
  // floating windows that say something hide what's under them too; one that says nothing may be see-through
  var floating: [CGRect] = []
  if let id {
    guard let i = all.firstIndex(where: { $0.id == id }) else { throw fail("That window isn't on screen any more.", "gone") }
    let part = rect.intersection(all[i].frame)
    guard !part.isNull, area(part) > 0 else { throw fail("That part isn't in that window.", "bad") }
    parts = [(all[i], [part])]
    covered = hiding(all[..<i]).contains { area($0.intersection(part)) > 0 }
  } else {
    for (i, w) in all.enumerated() {
      let show = subtract(rect.intersection(w.frame), hiding(all[..<i]))
      if show.reduce(0, { $0 + area($1) }) >= 16 { parts.append((w, show)) }
    }
  }

  let until = Date().addingTimeInterval(2)
  var pieces: [Piece] = [], extra: [(String, CGRect)] = [], windows: [[String: Any]] = [], hidden = false, cut = false, page = false, picture = false
  for (w, all) in parts {
    let show = id == nil ? all.flatMap { subtract($0, floating) } : all
    if show.isEmpty { continue }
    if isPrivate(w, rules) {
      // see-through panels of a private app that have nothing here
      if rules.maySeeThrough(app: w.app, name: w.name, layer: w.layer), !solidParts(w).contains(where: { part in show.contains { $0.intersects(part) } }) { continue }
      hidden = true
      windows.append(["id": Int(w.id), "pid": Int(w.pid), "app": w.app, "name": w.name, "title": "", "frame": json(w.frame), "layer": w.layer, "private": true])
      continue
    }
    var r = Reader(until: until, rules: rules)
    if let top = axWindow(w) {
      r.read(top, show)
      // the first question wakes a web page, or a whole window of Chrome and the like; its answer comes a moment later
      let end = Date().addingTimeInterval(0.9)
      while Date() < end, r.text.isEmpty && apps.stillOpening(w.pid) || r.blank.contains(where: { Waking.mayWake($0, in: w.id) }) {
        usleep(100_000)
        r = Reader(until: until, rules: rules)
        r.read(top, show)
      }
      Waking.stays(r.blank, in: w.id)
    }
    // the Dock's window and the like: there, and nothing in it here
    if seesThrough(w), r.pieces.isEmpty, !r.hidden { continue }
    if w.layer != 0, !seesThrough(w), !r.pieces.isEmpty { floating.append(w.frame) }
    windows.append(["id": Int(w.id), "pid": Int(w.pid), "app": w.app, "name": w.name, "title": r.hidden ? "" : short(w.title, 300), "frame": json(w.frame), "layer": w.layer, "private": r.hidden])
    // its title is said once, with the window
    pieces += r.pieces.filter { $0.role != "text" || $0.name != clean(w.title) }
    page = page || r.page
    hidden = hidden || r.hidden
    cut = cut || r.cut
    // a good part of what was picked that the app says nothing about: read from that window's own picture
    let quiet = r.pieces.isEmpty ? show : r.blank
    if !r.hidden, quiet.reduce(0, { $0 + area($1) }) > area(rect) * 0.15, let taken = try? take(Shot(window: w), rules, max: nil) {
      // one that couldn't be checked may have a private box in it that nobody painted over: none of its words, then
      if taken.unsure { cut = true } else if let read = try? words(in: taken.image, of: taken.rect) {
        let here = read.filter { shown($0.frame, in: quiet) >= 0.5 }
        if !here.isEmpty { picture = true; extra += here.map { ($0.text, $0.frame) } }
      }
    }
  }
  if parts.isEmpty { throw fail("There's nothing there to read.", "none") }
  let said = [lines(pieces.compactMap { p in p.words.map { ($0, p.frame) } }), lines(extra)].filter { !$0.isEmpty }.joined(separator: "\n")
  var d: [String: Any] = ["text": short(said, 8000), "windows": windows, "elements": pieces.prefix(400).map { p -> [String: Any] in
    var e: [String: Any] = ["role": p.role, "name": p.name, "frame": json(p.frame)]
    if let v = p.value, v != p.name { e["value"] = v }
    if p.secret { e["secret"] = true }
    return e
  }]
  if !said.isEmpty { d["readBy"] = picture ? "picture" : page ? "page" : "app" }
  if hidden { d["private"] = true }
  if cut || said.count > 8000 || pieces.count > 400 { d["cut"] = true }
  if covered { d["covered"] = true }
  return d
}

// MARK: what's selected

/// The window a person is in: the front one of the app in front, below Bubble AI's own.
func frontWindow(_ rules: Rules) -> Win? {
  let all = onScreen(rules).filter { $0.layer == 0 }
  let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
  return all.first { $0.pid == front } ?? all.first
}

/// The window they're using right now, or nil while they're in Bubble AI itself. A test's own app is never in front.
func windowInUse(_ rules: Rules) -> Win? {
  guard let front = activeApp(rules)?.processIdentifier, !rules.own.contains(front) else { return nil }
  return windowIn(front, onScreen(rules))?.win
}
/// Do the keys go to one of Bubble AI's own windows? A small chat can have them while another app stays in front.
func typesIntoOwn(_ rules: Rules) -> Bool { element(AXUIElementCreateSystemWide(), kAXFocusedApplicationAttribute).map { rules.own.contains(pid(of: $0)) } ?? false }

/// What's selected in an app, and the window that's in. `text` is all of it, however long; a private one has none.
struct Selection { var window: Win; var hidden = false; var text = ""; var url: String?; var frame: CGRect? }

/// {op:"text"}: what's selected in the app in front, or in the app of `window` or `app`, in front or not.
func selectedText(_ rules: Rules, window id: CGWindowID? = nil, app: String? = nil) throws -> [String: Any] {
  let named = id != nil || app != nil
  guard let w = named ? askedAbout(id, app, rules) : frontWindow(rules) else { throw fail(named ? "That app has no window to read." : "There's no app in front to read.", "none") }
  let s = try selection(in: w, named: named, rules)
  var d: [String: Any] = ["app": appJson(s.window), "text": short(s.text, 8000)]
  if s.hidden {
    d["window"] = ["id": Int(s.window.id), "frame": json(s.window.frame)] as [String: Any]
    d["private"] = true
    return d
  }
  d["window"] = windowJson(s.window)
  if let u = s.url { d["url"] = u }
  if let f = s.frame { d["frame"] = json(f) }
  return d
}
/// The window that was named, or the one the named app has now when that window is gone.
private func askedAbout(_ id: CGWindowID?, _ app: String?, _ rules: Rules) -> Win? {
  let app = app?.lowercased()
  // a window's number can go to another app: that one is gone then
  if let id, let w = window(id, rules), app == nil || w.app.lowercased() == app { return w }
  let all = onScreen(rules)
  return all.first { $0.app.lowercased() == app && $0.layer == 0 }.flatMap { windowIn($0.pid, all)?.win }
}

/// What's selected in this window's app. Asked of the app: the clipboard isn't touched. `named`: someone asked about this
/// window, not simply the one in front, so what has the focus may be in another of the app's windows. The answer, and
/// what's private, are then about the one it's really in.
func selection(in w: Win, named: Bool, _ rules: Rules) throws -> Selection {
  var found = Selection(window: w)
  func hidden() -> Selection { Selection(window: found.window, hidden: true) }
  // an app that's never read isn't asked anything; a window that was only named is looked at once it's known to be the one
  if named ? rules.hides(app: w.app, name: w.name) : isPrivate(w, rules) { return hidden() }
  guard mayLook() else {
    if named, isPrivate(w, rules) { return hidden() }
    throw fail("Bubble AI needs Accessibility turned on in System Settings, Privacy & Security.", "no-permission")
  }
  guard let focused = element(apps.element(w.pid), kAXFocusedUIElementAttribute) else {
    if named, isPrivate(w, rules) { return hidden() }
    if isStuck(w.pid) { throw fail("The app didn't answer in time. It may be busy; try again in a moment.", "busy") }
    return found
  }
  // the window and the page that hold it: only what each step is, nothing it says
  var at: AXUIElement? = focused, top: AXUIElement?, page: AXUIElement?
  for _ in 0..<80 {
    guard let x = at else { break }
    let role = str(x, kAXRoleAttribute)
    if role == "AXWebArea" { page = x }
    if role == kAXWindowRole as String, top == nil { top = x }
    at = element(x, kAXParentAttribute)
  }
  if named {
    let there = top.map { lying($0, of: w.pid, rules) } ?? []
    let title = top.flatMap { str($0, kAXTitleAttribute) } ?? ""
    guard let top, let holder = there.first(where: { $0.id == w.id && $0.title == title }) ?? there.first(where: { $0.title == title }) ?? there.first(where: { $0.id == w.id }) ?? there.first else {
      // which window it's in can't be told, so neither can whether that one is private: nothing of it is
      return isPrivate(w, rules) ? hidden() : found
    }
    found.window = holder
    // two windows in one place (maximized, one of them private): only the app's own for it says which this is
    if isPrivate(holder, rules) || there.count > 1 && showsPrivate(top, as: holder, rules) { return hidden() }
  }
  guard let f = Facts(focused) else {
    if isStuck(w.pid) { throw fail("The app didn't answer in time. It may be busy; try again in a moment.", "busy") }
    return found
  }
  if inOwnPage(focused, rules.avoid) { return hidden() }
  if f.isSecret { return found }
  if let page { found.url = plainAddress(attr(page, "AXURL") as? URL) }
  // a page keeps its selection as marks in it, not on what has the focus
  for e in [focused, page].compactMap({ $0 }) {
    var out: CFTypeRef?
    let marks = attr(e, "AXSelectedTextMarkerRange"), range = attr(e, kAXSelectedTextRangeAttribute)
    var s = attr(e, kAXSelectedTextAttribute) as? String ?? ""
    if s.isEmpty, let marks, AXUIElementCopyParameterizedAttributeValue(e, "AXStringForTextMarkerRange" as CFString, marks, &out) == .success { s = out as? String ?? "" }
    if s.isEmpty { continue }
    if isCardNumber(s.trimmingCharacters(in: .whitespacesAndNewlines)) { return found }
    found.text = s
    for (name, about) in [(kAXBoundsForRangeParameterizedAttribute, range), ("AXBoundsForTextMarkerRange", marks)] {
      if found.frame == nil, let about, AXUIElementCopyParameterizedAttributeValue(e, name as CFString, about, &out) == .success { found.frame = place(out, in: found.window) }
    }
    return found
  }
  return found
}
/// The app's windows on the window server, showing or not, that lie where this one of its own does: usually one.
private func lying(_ top: AXUIElement, of pid: pid_t, _ rules: Rules) -> [Win] {
  guard let r = frame(top) else { return [] }
  return onScreen(rules, [.optionAll, .excludeDesktopElements]).filter { $0.pid == pid && $0.layer < 20 && near($0.frame, r) }
}
/// Where a selection is, when it's a real place in its window.
private func place(_ v: CFTypeRef?, in w: Win) -> CGRect? {
  var r = CGRect.zero
  guard let v, CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetValue(v as! AXValue, .cgRect, &r) else { return nil }
  let cut = r.intersection(w.frame)
  return !cut.isNull && cut.width >= 1 && cut.height >= 1 ? cut : nil
}
