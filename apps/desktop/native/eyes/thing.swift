// The thing under a point, told the way a person would: not the deepest scrap of text but the button it's
// on, not a cell but whose price it is. Windows come from the window server front to back, so Bubble AI's
// own windows on top are looked through; then the app itself says what's there.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

/// What a point holds. `hidden` and `busy` still say which window, never what's in it.
enum Under { case nothing, hidden(Win), busy(Win), window(Win), thing(Found) }
struct Found {
  let win: Win
  let thing: Facts
  /// what holds it, nearest first, up to its window
  let above: [Facts]
  /// how many steps out from the thing itself this is
  let up: Int
  let page: URL?
  /// what the pointer is really on, when that's a scrap of the thing
  let deepest: Facts
}

// MARK: words for things

private let subroles: [String: String] = [
  "AXSwitch": "switch", "AXToggle": "switch", "AXTabButton": "tab", "AXSearchField": "search box", "AXCloseButton": "close button", "AXMinimizeButton": "minimize button",
  "AXZoomButton": "zoom button", "AXFullScreenButton": "full screen button", "AXDefinitionList": "list", "AXContentList": "list", "AXLandmarkNavigation": "navigation", "AXLandmarkSearch": "search", "AXDialog": "dialog", "AXSystemDialog": "dialog", "AXApplicationAlert": "alert", "AXWebApplication": "web app",
]
/// Beyond what bubble-hands presses: what people point at.
private let moreRoles: [String: String] = [
  "AXGroup": "area", "AXUnknown": "area", "AXGenericElement": "area", "AXLayoutArea": "area", "AXLayoutItem": "item", "AXSplitGroup": "area", "AXScrollArea": "scrolling area", "AXWindow": "window", "AXToolbar": "toolbar", "AXDockItem": "Dock item",
  "AXMenuBar": "menu bar", "AXMenuBarItem": "menu", "AXMenu": "menu", "AXPopover": "popover", "AXRadioGroup": "choices", "AXColumn": "column", "AXBrowser": "columns", "AXProgressIndicator": "progress", "AXBusyIndicator": "progress", "AXLevelIndicator": "level", "AXValueIndicator": "value", "AXScrollBar": "scroll bar", "AXSplitter": "divider", "AXRuler": "ruler", "AXCanvas": "picture", "AXHelpTag": "tooltip", "AXApplication": "app",
]
func roleOf(_ f: Facts) -> String {
  if f.isPassword { return "password box" }
  if let w = subroles[f.subrole] { return w }
  if let w = roleWords[f.role] ?? moreRoles[f.role] { return w }
  // "AXSomethingNew" as words
  return f.role.replacingOccurrences(of: "^AX", with: "", options: .regularExpression).replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression).lowercased()
}

private let pressed: Set<String> = [kAXButtonRole, kAXCheckBoxRole, kAXRadioButtonRole, kAXPopUpButtonRole, kAXMenuButtonRole, kAXMenuItemRole, kAXMenuBarItemRole, "AXLink", kAXSliderRole, kAXIncrementorRole, kAXDisclosureTriangleRole, kAXColorWellRole, "AXDockItem", "AXDateTimeArea", "AXSwitch", "AXTab"]
/// Something a person uses: what a label or a picture inside it belongs to.
func isControl(_ f: Facts) -> Bool { pressed.contains(f.role) || f.isText }
/// Holds others and says nothing itself.
private let plainBoxes: Set<String> = ["AXGroup", "AXUnknown", "AXGenericElement", "AXLayoutArea", "AXLayoutItem", "AXSplitGroup", "AXScrollArea", "AXCanvas"]
/// Named by the words in them when they have no name.
private let namedByWords: Set<String> = [kAXRowRole, kAXCellRole, "AXLink", kAXButtonRole, kAXMenuButtonRole, kAXRadioButtonRole, kAXCheckBoxRole, "AXHeading", kAXMenuItemRole, "AXTab"]

/// What it's called. Never what's in a secret box: its label only.
func nameOf(_ f: Facts) -> String {
  func real(_ s: String?) -> String? {
    guard let s, s.lowercased() != roleWords[f.role], s.lowercased() != "group" else { return nil }
    return s
  }
  // a text's own words are its name; some apps give those as its title too
  if f.role == kAXStaticTextRole as String { return short((attr(f.e, kAXValueAttribute) as? String).flatMap(clean) ?? f.title ?? f.desc ?? "", 300) }
  if let t = real(f.title) ?? (isControl(f) ? real(f.titledBy) : nil) ?? real(f.desc) ?? f.placeholder { return short(clean(t) ?? "", 300) }
  if !f.isText, namedByWords.contains(f.role) {
    let w = wordsIn(f, limit: 40)
    if !w.isEmpty { return short(w, 300) }
  }
  return short(real(f.help).flatMap(clean) ?? "", 300)
}
/// One line, nothing hidden in it.
func clean(_ s: String) -> String? {
  let t = s.components(separatedBy: CharacterSet.whitespacesAndNewlines.union(.controlCharacters)).filter { !$0.isEmpty }.joined(separator: " ")
  return t.isEmpty ? nil : t
}
/// The words of what's in something small, a few things deep.
private func wordsIn(_ f: Facts, limit: Int) -> String {
  var words: [String] = [], next = elements(f.e, kAXChildrenAttribute), seen = 0
  while !next.isEmpty, seen < limit {
    let e = next.removeFirst()
    seen += 1
    guard let k = Facts(e, kids: true) else { continue }
    if k.isSecret { continue }
    if k.role == kAXStaticTextRole as String {
      if let v = (attr(k.e, kAXValueAttribute) as? String).flatMap(clean) ?? k.title { words.append(v) }
    } else if let t = k.title ?? k.desc { words.append(t) } else if k.isText { if let v = said(k, max: 200) { words.append(v) } } else { next = k.kids + next }
  }
  return clean(words.joined(separator: " ")) ?? ""
}

// MARK: finding it

/// What an app says is at a point, in its windows. Nil when it says nothing.
func hit(_ pid: pid_t, _ p: CGPoint) -> AXUIElement? {
  if isStuck(pid) { return nil }
  var e: AXUIElement?
  let began = Date()
  let err = AXUIElementCopyElementAtPosition(apps.element(pid), Float(p.x), Float(p.y), &e)
  note(err, from: pid, since: began)
  return err == .success ? e : nil
}

/// The same by looking: down through whatever holds the point, for apps that don't answer or stop at a box.
func walk(_ from: AXUIElement, _ p: CGPoint, until end: Date) -> AXUIElement {
  var here = from, seen = 0
  while Date() < end, let f = Facts(here, kids: true), !f.isText {
    // the last one is drawn on top; a thing without a place may hold one that has
    var inside: AXUIElement?
    for k in f.kids.reversed() {
      seen += 1
      if seen > 800 || Date() > end { return here }
      if let r = frame(k), r.contains(p) { inside = k; break }
    }
    guard let next = inside, !CFEqual(next, here) else { return here }
    here = next
  }
  return here
}

/// Down from a box that says nothing to what's really at the point. Empty when what's there doesn't answer yet.
private func deeper(_ from: AXUIElement, _ p: CGPoint) -> [Facts] { chain(walk(from, p, until: Date().addingTimeInterval(0.25))) }
/// Is the first of these really at the point?
private func holds(_ steps: [Facts], _ p: CGPoint) -> Bool { steps.first?.frame?.insetBy(dx: -4, dy: -4).contains(p) ?? false }
/// Is a page there still waking? It's asked for the first time by the question itself, and then goes from an empty box,
/// to one with a place that doesn't say what it is or where its things are, to a page. Taken as it is before that, a
/// password box in it would be only "the window", and not private.
private func waking(_ steps: [Facts], _ p: CGPoint, in w: CGWindowID) -> Bool {
  guard holds(steps, p), let f = steps.first else { return Waking.maySpeak(w) }
  guard bare(f), let r = f.frame, Waking.mayWake(r, in: w), let k = Facts(f.e, kids: true) else { return false }
  return Waking.isBlank(k)
}

/// It, and everything that holds it up to its window.
func chain(_ e: AXUIElement) -> [Facts] {
  var out: [Facts] = [], at: AXUIElement? = e
  while let x = at, out.count < 80, let f = Facts(x) {
    if f.role == kAXApplicationRole as String { break }
    out.append(f)
    if f.role == kAXWindowRole as String { break }
    at = f.parent
  }
  return out
}
private func bare(_ f: Facts?) -> Bool {
  guard let f else { return true }
  return f.role == kAXWindowRole as String || f.role == "AXWebArea" || plainBoxes.contains(f.role) && f.title == nil && f.desc == nil
}

func thingUnder(_ p: CGPoint, up: Int = 0, _ rules: Rules) -> Under {
  for w in onScreen(rules) where w.frame.contains(p) {
    if isPrivate(w, rules) {
      if seesThrough(w), !coversPoint(w, p) { continue }
      return .hidden(w)
    }
    guard mayLook() else { if seesThrough(w) { continue }; return .window(w) }
    var steps = hit(w.pid, p).map(chain) ?? []
    // Chrome and the like need a moment before they say what's in a page
    let end = Date().addingTimeInterval(0.9)
    while bare(steps.first), apps.stillOpening(w.pid), !isStuck(w.pid), Date() < end { usleep(60_000); steps = hit(w.pid, p).map(chain) ?? steps }
    if isStuck(w.pid) { if seesThrough(w) { continue }; return .busy(w) }
    // down into a box that says nothing, and past what a page says before it's awake
    let early = !holds(steps, p) && steps.first.map { pid(of: $0.e) != w.pid } == true
    if bare(steps.first) || early, !seesThrough(w) || !steps.isEmpty, let from = steps.first?.e ?? axWindow(w) {
      var found = early ? steps : deeper(from, p)
      while waking(found, p, in: w.id), Date() < end, !isStuck(w.pid) {
        usleep(60_000)
        let now = hit(w.pid, p).map(chain) ?? []
        found = bare(now.first) ? deeper(now.first?.e ?? from, p) : now
      }
      if waking(found, p, in: w.id) { if holds(found, p), let r = found.first?.frame { Waking.stays(r, in: w.id) } else { Waking.saysNothing(w.id) } }
      if !found.isEmpty { steps = found }
    }
    if steps.contains(where: { isOwnPage($0, rules.avoid) }) { return .hidden(w) }
    if seesThrough(w), steps.allSatisfy(bare) { continue }
    if isStuck(w.pid) { return .busy(w) }
    // a thing that isn't really there, or belongs to another of the app's windows, says nothing about this point
    guard let first = steps.first, holds(steps, p) else { return .window(w) }
    let page = steps.last { $0.role == "AXWebArea" }.flatMap { attr($0.e, "AXURL") as? URL }
    var at = useful(steps), took = 0
    while took < up, let next = holder(steps, over: at) { at = next; took += 1 }
    return .thing(Found(win: w, thing: steps[at], above: Array(steps.dropFirst(at + 1)), up: took, page: page, deepest: first))
  }
  return .nothing
}
/// Would a click here land on one of Bubble AI's own windows? Reading looks through those, but what's done on them
/// isn't done to the app underneath. Its marks and outlines let clicks through, and macOS knows which do.
func landsOnOwn(_ p: CGPoint, _ rules: Rules) -> Bool {
  if rules.own.isEmpty { return false }
  // AppKit counts up from the bottom of the main display
  let n = NSWindow.windowNumber(at: NSPoint(x: p.x, y: CGDisplayBounds(CGMainDisplayID()).height - p.y), belowWindowWithWindowNumber: 0)
  guard n > 0, let w = (CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(n)) as? [[String: Any]])?.first else { return false }
  return (w[kCGWindowOwnerPID as String] as? NSNumber).map { rules.own.contains($0.int32Value) } ?? false
}
func isOwnPage(_ f: Facts, _ avoid: Set<String>) -> Bool { f.role == "AXWebArea" && isOwnPage(f.e, avoid) }

/// Which of these a person means: the control a label is on, the cell a word is in, else the thing itself.
private func useful(_ steps: [Facts]) -> Int {
  let one: (Facts) -> Bool = { isControl($0) || [kAXCellRole, kAXRowRole, "AXHeading"].contains($0.role) }
  if one(steps[0]) { return 0 }
  var i = 0
  while i + 1 < min(steps.count, 6) {
    let f = steps[i + 1]
    // the words of a text one writes in are the paragraph pointed at; the whole text is one step out
    if f.role == kAXTextAreaRole as String { return steps[0].role == kAXStaticTextRole as String ? 0 : i + 1 }
    if one(f) { return i + 1 }
    // past a list, a toolbar or a page it isn't one thing any more
    guard plainBoxes.contains(f.role) || [kAXStaticTextRole, kAXImageRole].contains(f.role) else { break }
    i += 1
  }
  return 0
}
/// The next one out that a person would call another thing: bigger, or with a name or a purpose of its own.
private func holder(_ steps: [Facts], over i: Int) -> Int? {
  let now = steps[i]
  for j in steps.indices.dropFirst(i + 1) {
    let f = steps[j]
    let bigger = area(f.frame ?? .zero) > area(now.frame ?? .zero) * 1.15
    if f.role == kAXWindowRole as String || bigger || (!plainBoxes.contains(f.role) && !near(f.frame ?? .zero, now.frame ?? .zero)) { return j }
  }
  return nil
}

// MARK: telling it

/// {op:"at"}
func thing(at p: CGPoint, up: Int, _ rules: Rules) throws -> [String: Any] {
  switch thingUnder(p, up: up, rules) {
  case .nothing: throw fail("There's nothing there to read.", "none")
  case .hidden(let w): return ["app": appJson(w), "window": ["id": Int(w.id), "frame": json(w.frame)] as [String: Any], "private": true, "sure": 1, "up": 0]
  case .busy(let w): return ["app": appJson(w), "window": windowJson(w), "sure": 0.1, "up": 0, "busy": true]
  case .window(let w): return ["app": appJson(w), "window": windowJson(w), "sure": 0.2, "up": 0]
  case .thing(let f):
    var d: [String: Any] = ["app": appJson(f.win), "window": windowJson(f.win), "up": f.up, "sure": sureness(f)]
    if let u = plainAddress(f.page) { d["url"] = u }
    let t = f.thing, (role, name) = called(f)
    var e: [String: Any] = ["role": role, "name": name, "path": path(f), "can": can(t), "frame": json(inView(f))]
    if t.isSecret { e["secret"] = true } else if !isCell(f) {
      if let v = said(t), v != name { e["value"] = v }
      if let words = textOf(f, at: p), words != name { d["text"] = words }
    }
    if !t.enabled { e["off"] = true }
    d["element"] = e
    return d
  }
}

/// A table drawn the old way has boxes with no name for cells.
func isCell(_ f: Found) -> Bool { f.thing.isText && !f.thing.isSecret && f.above.first?.role == kAXRowRole as String && nameOf(f.thing).isEmpty }
/// What kind of thing it is and what it's called. A table drawn the old way has boxes with no name for cells, so each
/// is called what it says.
func called(_ f: Found) -> (role: String, name: String) { isCell(f) ? ("cell", said(f.thing, max: 300) ?? "") : (roleOf(f.thing), nameOf(f.thing)) }
/// Where it shows: a long table's own place goes on far below the box it scrolls in.
func inView(_ f: Found) -> CGRect {
  let whole = f.thing.frame ?? .zero
  let cut = f.above.filter { [kAXScrollAreaRole, "AXWebArea", kAXWindowRole].contains($0.role) }.compactMap(\.frame).reduce(whole) { $0.intersection($1) }
  return cut.isNull || area(cut) <= 0 ? whole : cut
}

/// How sure it is that this is what they mean: a named control is, a bare box or a drawn window isn't.
private func sureness(_ f: Found) -> Double {
  let t = f.thing, named = !nameOf(t).isEmpty
  if t.role == kAXWindowRole as String { return f.up > 0 ? 1 : 0.2 }
  if isControl(t) { return named || isCell(f) ? 1 : 0.8 }
  if [kAXStaticTextRole, "AXHeading", kAXCellRole, kAXRowRole].contains(t.role) { return named ? 1 : 0.6 }
  if t.role == kAXImageRole as String { return named ? 0.9 : 0.5 }
  if !bare(t) { return named ? 0.9 : 0.7 }
  // a box around everything says no more than the window does
  return area(t.frame ?? .zero) > area(f.win.frame) * 0.6 ? 0.2 : 0.35
}

private func can(_ f: Facts) -> [String] {
  if !f.enabled || f.isSecret { return [] }
  let does = actions(f.e)
  var out: [String] = []
  if !f.isText && does.contains(kAXPressAction) || does.contains(kAXPickAction) || f.role == kAXPopUpButtonRole as String { out.append("press") }
  if f.isText && can(f.e, set: kAXValueAttribute) { out.append("edit") }
  if does.contains("AXOpen") || f.role == "AXLink" { out.append("open") }
  if does.contains(kAXIncrementAction) { out.append("adjust") }
  return out
}

/// What it sits in, outermost first: named things and the ones whose kind says something. A cell also says its row and column.
func path(_ f: Found) -> [String] {
  var out: [String] = []
  let own = nameOf(f.thing)
  for h in f.above {
    if h.role == kAXWindowRole as String { break }
    let telling = [kAXTableRole, kAXOutlineRole, kAXListRole, kAXToolbarRole, kAXSheetRole, "AXPopover", kAXMenuItemRole, kAXMenuBarItemRole, kAXTabGroupRole].contains(h.role) || ["AXLandmarkNavigation", "AXLandmarkSearch", "AXDialog", "AXApplicationAlert"].contains(h.subrole)
    guard var name = clean(h.title ?? h.desc ?? "") ?? (telling ? roleOf(h) : nil) else { continue }
    // the page's title is the window's
    if h.role == "AXWebArea", f.win.title.contains(name) || name.isEmpty { continue }
    name = short(name, 120)
    if name != own, name != out.last, name.lowercased() != "group" { out.append(name) }
    if out.count == 6 { break }
  }
  out.reverse()
  // a box or a link in a cell is in that row and column as well
  let all = [f.thing] + f.above
  if let i = all.prefix(5).firstIndex(where: { $0.role == kAXCellRole as String }) ?? (isCell(f) ? 0 : nil) {
    let place = cellPlace(all[i], Array(all.dropFirst(i + 1)))
    out += [place.row.map { short("row \($0)", 120) }, place.column.map { short("column \($0)", 120) }].compactMap { $0 }
  }
  return out
}

/// The names of a cell's row and column, where the app has any: web tables say headers, native ones have a header row.
private func cellPlace(_ cell: Facts, _ above: [Facts]) -> (row: String?, column: String?) {
  func named(_ list: [AXUIElement]) -> String? { list.first.flatMap { Facts($0) }.map(nameOf).flatMap { $0.isEmpty ? nil : $0 } }
  var column = named(elements(cell.e, "AXColumnHeaderUIElements")), row = named(elements(cell.e, "AXRowHeaderUIElements"))
  guard let line = above.first(where: { $0.role == kAXRowRole as String }), let table = above.first(where: { [kAXTableRole, kAXOutlineRole].contains($0.role) }) else { return (row, column) }
  let cells = elements(line.e, kAXChildrenAttribute)
  let i = cells.firstIndex { CFEqual($0, cell.e) }
  if column == nil, let i {
    let columns = elements(table.e, kAXColumnsAttribute)
    column = columns.indices.contains(i) ? (element(columns[i], kAXHeaderAttribute).flatMap { Facts($0) }.map(nameOf) ?? str(columns[i], kAXTitleAttribute)) : nil
    if column == nil, let head = element(table.e, kAXHeaderAttribute) { let names = elements(head, kAXChildrenAttribute); if names.indices.contains(i) { column = named([names[i]]) } }
  }
  // a row goes by its first cell, unless that's the one pointed at
  if row == nil, let i, i > 0, let first = cells.first.flatMap({ Facts($0) }) { let n = nameOf(first); row = n.isEmpty ? nil : n }
  return (row.flatMap { $0.isEmpty ? nil : $0 }, column.flatMap { $0.isEmpty ? nil : $0 })
}

/// The words that go with it: the line pointed at in a long text, the words in a cell, a row or a part of a page.
private func textOf(_ f: Found, at p: CGPoint) -> String? {
  let t = f.thing
  if t.role == kAXTextAreaRole as String {
    if f.up == 0, f.deepest.role == kAXStaticTextRole as String, let v = attr(f.deepest.e, kAXValueAttribute) as? String { return short(v, 8000) }
    return (f.up == 0 ? line(of: t.e, at: p) : nil) ?? textShown(t.e, in: nil)
  }
  if t.role == kAXStaticTextRole as String { return (attr(t.e, kAXValueAttribute) as? String).map { short($0, 8000) } }
  // a window's bare part holds everything in it, which nobody pointed at
  if isControl(t) || t.role == kAXImageRole as String || t.role == kAXWindowRole as String && f.up == 0 { return nil }
  var r = Reader(until: Date().addingTimeInterval(0.4), rules: nil)
  r.read(t.e, [t.frame ?? f.win.frame], inPage: f.page != nil)
  let words = r.text
  return words.isEmpty ? nil : short(words, 8000)
}

// MARK: long texts

private func ask<T>(_ e: AXUIElement, _ name: String, _ about: AnyObject) -> T? {
  var out: CFTypeRef?
  return AXUIElementCopyParameterizedAttributeValue(e, name as CFString, about, &out) == .success ? out as? T : nil
}
private func range(_ v: AnyObject?) -> CFRange? { var r = CFRange(); guard let v, CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetValue(v as! AXValue, .cfRange, &r), r.location >= 0, r.length >= 0, r.location < Int.max / 2 else { return nil }; return r }
private func place(_ e: AXUIElement, _ p: CGPoint) -> Int? { var q = p; return AXValueCreate(.cgPoint, &q).flatMap { ask(e, kAXRangeForPositionParameterizedAttribute, $0) as AnyObject? }.flatMap(range)?.location }
private func words(_ e: AXUIElement, _ r: CFRange) -> String? { var q = r; return AXValueCreate(.cfRange, &q).flatMap { ask(e, kAXStringForRangeParameterizedAttribute, $0) } }
/// The line under a point in an editor, a terminal or a document.
private func line(of e: AXUIElement, at p: CGPoint) -> String? {
  guard let i = place(e, p), let n: NSNumber = ask(e, kAXLineForIndexParameterizedAttribute, i as NSNumber), let r = range(ask(e, kAXRangeForLineParameterizedAttribute, n) as AnyObject?), r.length < 20_000 else { return nil }
  return words(e, r)?.trimmingCharacters(in: .newlines)
}
/// What's in view of a long text, or of the part of it in `rect`, by whole lines.
func textShown(_ e: AXUIElement, in rect: CGRect?) -> String? {
  guard var r = range(attr(e, kAXVisibleCharacterRangeAttribute)), r.length > 0 else { return (attr(e, kAXValueAttribute) as? String).map { short($0, 8000) } }
  if let rect, let box = frame(e), !rect.contains(box) {
    let cut = rect.intersection(box).insetBy(dx: 2, dy: 2)
    guard !cut.isNull else { return nil }
    if let a = place(e, CGPoint(x: cut.minX, y: cut.minY)), let b = place(e, CGPoint(x: cut.maxX, y: cut.maxY)), b >= a {
      func lineRange(_ i: Int) -> CFRange? { (ask(e, kAXLineForIndexParameterizedAttribute, i as NSNumber) as NSNumber?).flatMap { range(ask(e, kAXRangeForLineParameterizedAttribute, $0) as AnyObject?) } }
      let from = lineRange(a)?.location ?? a, last = lineRange(b), to = last.map { $0.location + $0.length } ?? b
      r = CFRange(location: max(0, from), length: max(0, to - from))
    }
  }
  r.length = min(r.length, 12_000)
  return words(e, r).map { short($0, 8000) }
}
