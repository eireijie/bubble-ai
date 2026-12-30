// The windows on this Mac, front to back, and which of them are never read.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct Win {
  let id: CGWindowID, pid: pid_t
  /// bundle id (empty for a program without one), the name people know, and where the app is, for its icon
  let app: String, name: String, path: String?
  let title: String, frame: CGRect, layer: Int
}

private struct Program { let app: String; let name: String; let path: String?; let at: Date }
private let programs = Locked<[pid_t: Program]>([:])
private func program(_ pid: pid_t, _ owner: String) -> Program {
  // looked up again now and then: a number can go to another program
  if let p = programs.now[pid], Date().timeIntervalSince(p.at) < 5 { return p }
  let r = NSRunningApplication(processIdentifier: pid)
  let p = Program(app: r?.bundleIdentifier ?? "", name: r?.localizedName ?? owner, path: r?.bundleURL?.path, at: Date())
  programs.with { $0[pid] = p }
  return p
}

func displays() -> [Display] {
  var ids = [CGDirectDisplayID](repeating: 0, count: 32), n: UInt32 = 0
  guard CGGetActiveDisplayList(32, &ids, &n) == .success else { return [] }
  return ids.prefix(Int(n)).map { id in
    let frame = CGDisplayBounds(id)
    let pixels = CGDisplayCopyDisplayMode(id).map { CGFloat($0.pixelWidth) } ?? frame.width
    return Display(id: id, frame: frame, scale: frame.width > 0 ? max(1, pixels / frame.width) : 1)
  }
}

/// Everything on screen, front to back, without Bubble AI's own windows (or, in a test, anything but the test's).
/// `titles` are the window server's; without Screen Recording it gives none.
func onScreen(_ rules: Rules, _ option: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements], _ id: CGWindowID = kCGNullWindowID) -> [Win] {
  let list = CGWindowListCopyWindowInfo(option, id) as? [[String: Any]] ?? []
  let all = list.compactMap { w -> Win? in
    guard let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value, !rules.skips(pid), let id = (w[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
      let b = w[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: b), frame.width >= 4, frame.height >= 4,
      (w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1 > 0.01 else { return nil }
    let owner = w[kCGWindowOwnerName as String] as? String ?? ""
    // the pointer, and the strips macOS itself draws
    if owner == "Window Server" { return nil }
    let p = program(pid, owner)
    return Win(id: id, pid: pid, app: p.app, name: p.name, path: p.path, title: w[kCGWindowName as String] as? String ?? "", frame: frame, layer: (w[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0)
  }
  let badges = sharingBadges(all.map { ($0.pid, $0.layer, $0.frame) })
  return badges.isEmpty ? all : all.enumerated().filter { !badges.contains($0.offset) }.map(\.element)
}
func window(_ id: CGWindowID, _ rules: Rules) -> Win? { onScreen(rules, [.optionIncludingWindow], id).first { $0.id == id } }

/// The same window as the app itself describes it.
func axWindow(_ w: Win) -> AXUIElement? {
  guard mayLook(), !isStuck(w.pid) else { return nil }
  let same = elements(apps.element(w.pid), kAXWindowsAttribute).compactMap { Facts($0) }.filter { f in
    guard let r = f.frame else { return false }
    return abs(r.minX - w.frame.minX) < 3 && abs(r.minY - w.frame.minY) < 3 && abs(r.width - w.frame.width) < 3 && abs(r.height - w.frame.height) < 3
  }
  return (same.count > 1 ? same.first { $0.title == w.title } ?? same.first : same.first)?.e
}

/// The app in front. A test's own never is, so there it's the one whose window is.
func activeApp(_ rules: Rules) -> NSRunningApplication? {
  if rules.only == nil { return NSWorkspace.shared.frontmostApplication }
  return onScreen(rules).first { $0.layer == 0 }.flatMap { NSRunningApplication(processIdentifier: $0.pid) }
}
/// A sheet, a popover or a bubble is a window of its own to macOS, in front of the one it hangs on: using it is using
/// that one. Gives that one, or the window itself when it hangs on none; nil when its app is too busy to say. Only a
/// window with another of its app's under it is asked about.
func holder(of w: Win, _ all: [Win]) -> Win? {
  let under = all.drop { $0.id != w.id }.dropFirst().filter { $0.pid == w.pid && $0.layer == 0 }
  if under.isEmpty || !mayLook() { return w }
  // an app that doesn't answer in time is known by this one, and isn't asked the rest
  let app = apps.element(w.pid)
  _ = ask(app, [kAXRoleAttribute])
  // a sheet lies over the one it hangs on
  for v in under where v.frame.intersects(w.frame) { if let e = axWindow(v), hasSheet(e, at: w.frame) { return v } }
  // A popover or a bubble may reach past its window. Its app lists no window there and never has it as its main one, as
  // it would a new one: so it goes with the main one under it.
  if !isStuck(w.pid), let main = element(app, kAXMainWindowAttribute).flatMap(frame), !near(main, w.frame),
    let v = under.first(where: { near($0.frame, main) }), axWindow(w) == nil, !isStuck(w.pid) { return v }
  return isStuck(w.pid) ? nil : w
}
private func hasSheet(_ e: AXUIElement, at place: CGRect, depth: Int = 0) -> Bool {
  elements(e, kAXChildrenAttribute).contains { k in
    guard str(k, kAXRoleAttribute) == kAXSheetRole as String else { return false }
    return frame(k).map { near($0, place) } == true || depth < 3 && hasSheet(k, at: place, depth: depth + 1)
  }
}
/// The window someone is in, in this app: the first of its ordinary ones, or what that one hangs on. Panels and
/// menus lie above those and don't count as going anywhere. Nil when it has none; `sure` is false when it was too busy to say.
func windowIn(_ pid: pid_t, _ all: [Win]) -> (win: Win, sure: Bool)? {
  guard let first = all.first(where: { $0.pid == pid && $0.layer == 0 }) else { return nil }
  let held = holder(of: first, all)
  return (held ?? first, held != nil)
}

// MARK: which of them are never read

/// What a browser's window shows: enough to know whether it may be read.
struct Page { let url: URL?; let isPrivate: Bool; let own: Bool; let checked: Bool }
/// `avoid`: the addresses it was checked against. After new rules it's checked again.
private struct Kept { let title: String; let avoid: Set<String>; let page: Page; let at: Date }
private let pages = Locked<[CGWindowID: Kept]>([:])

/// How long looking into browser windows may take for one list or picture, all together.
let browserTime: TimeInterval = 1

/// A private badge is a button or a label in the toolbar: never in a list, a table, a text or another button.
private let noBadgeIn: Set<String> = [kAXTableRole, kAXOutlineRole, kAXListRole, kAXTextAreaRole, kAXTextFieldRole, kAXStaticTextRole, kAXImageRole, kAXButtonRole, kAXMenuButtonRole, kAXPopUpButtonRole, kAXRadioButtonRole, kAXMenuRole, "AXLink"]

/// Windows being looked into again beside whoever asked.
private let checking = Locked<Set<CGWindowID>>([])

/// The page in a browser's window. Pointing and recording ask many times a second, and a busy Mac can take long to
/// answer: a window that was found fine is taken as it was for a few seconds more, as long as its title is the same,
/// while it's looked into again beside them. Whether it's a private one never changes, and Bubble AI's own page says
/// so in its title. One that couldn't be looked into counts as private and is tried again soon. Past `deadline` it
/// isn't looked into, which leaves it unchecked.
func page(_ w: Win, _ rules: Rules, until deadline: Date = .distantFuture) -> Page {
  if let k = pages.now[w.id], k.title == w.title, k.avoid == rules.avoid {
    let age = Date().timeIntervalSince(k.at)
    if age < (k.page.checked ? 2 : 0.25) { return k.page }
    if k.page.checked, !k.page.isPrivate, !k.page.own, age < 10 {
      if checking.with({ $0.insert(w.id).inserted }) {
        DispatchQueue.global(qos: .userInitiated).async {
          // one that fails now doesn't undo the last that didn't: after ten seconds that one doesn't count either
          let p = lookInto(w, rules, until: Date().addingTimeInterval(3))
          if p.checked || p.isPrivate || p.own { keep(p, w, rules) }
          checking.with { _ = $0.remove(w.id) }
        }
      }
      return k.page
    }
  }
  let p = lookInto(w, rules, until: min(Date().addingTimeInterval(1), deadline))
  keep(p, w, rules)
  return p
}
private func keep(_ p: Page, _ w: Win, _ rules: Rules) {
  pages.with { all in
    all[w.id] = Kept(title: w.title, avoid: rules.avoid, page: p, at: Date())
    if all.count > 200 { all = all.filter { Date().timeIntervalSince($0.value.at) < 60 } }
  }
}
/// `top`: the app's own window to look into, where its place alone doesn't say which of them `w` is.
private func lookInto(_ w: Win, _ rules: Rules, until end: Date, top given: AXUIElement? = nil) -> Page {
  var url: URL?, isPrivate = saysPrivate(title: w.title), own = w.title.localizedCaseInsensitiveContains("Bubble AI"), checked = false
  // no time left to look: not known, so it counts as private, and is looked at next time
  if !isPrivate && !own && Date() >= end && mayLook() { return Page(url: nil, isPrivate: false, own: false, checked: false) }
  var found = isPrivate || own ? nil : given ?? axWindow(w)
  // a window that only just opened isn't in its app's own list yet
  while found == nil, !isPrivate, !own, mayLook(), !isStuck(w.pid), Date() < end { usleep(50_000); found = axWindow(w) }
  if let top = found {
    // its toolbar and the page's address are near the top of it; what's in the page isn't looked at
    var next = [top], seen = 0
    checked = true
    while !next.isEmpty, seen < 600 {
      if Date() > end { checked = false; break }
      var after: [AXUIElement] = []
      for e in next {
        seen += 1
        guard let f = Facts(e, kids: true) else { if seen == 1 || isStuck(w.pid) { checked = false }; continue }
        if f.role == "AXWebArea" {
          let u = attr(e, "AXURL") as? URL
          if url == nil { url = u }
          if u.map({ isOwn($0, rules.avoid) }) == true || (f.title ?? f.desc ?? "").localizedCaseInsensitiveContains("Bubble AI") { own = true }
          continue
        }
        if f.role == kAXWindowRole as String, let t = f.title, saysPrivate(title: t) { isPrivate = true }
        if f.role != kAXWindowRole as String, [f.title, f.desc].contains(where: { $0.map(isPrivateBadge) == true }) { isPrivate = true }
        if !noBadgeIn.contains(f.role) { after += f.kids.prefix(80) }
      }
      if isPrivate || own { break }
      next = after
    }
    // so much in it that its page was never reached: whose page it is isn't known
    if !next.isEmpty, seen >= 600, url == nil, !isPrivate, !own { checked = false }
  }
  // without Accessibility nothing was checked: the title alone rarely says a window is private
  return Page(url: url, isPrivate: isPrivate, own: own, checked: checked)
}

/// Never read, never in a picture: an app that holds secrets or that its person keeps private, notification
/// banners, a private browser window, Bubble AI open in a browser. A browser that can't be checked right now,
/// or at all without Accessibility, counts as private.
func isPrivate(_ w: Win, _ rules: Rules, until deadline: Date = .distantFuture) -> Bool {
  if rules.hides(app: w.app, name: w.name) { return true }
  guard rules.isBrowser(w.app), w.layer < 20 else { return false }
  let p = page(w, rules, until: deadline)
  return p.isPrivate || p.own || !p.checked
}

/// The same asked of this very window of the app, for when two lie in one place.
func showsPrivate(_ top: AXUIElement, as w: Win, _ rules: Rules) -> Bool {
  guard rules.isBrowser(w.app) else { return false }
  let p = lookInto(w, rules, until: Date().addingTimeInterval(1), top: top)
  return p.isPrivate || p.own || !p.checked
}

/// {op:"private"}: is this app never read, or that window of it, or without one the window it has in front? Asked
/// before its person is asked about the app. Only a browser's window needs anything asked of the app.
func privacy(of app: String, window number: CGWindowID?, _ rules: Rules) -> Bool {
  if rules.hides(app: app, name: "") { return true }
  let found = number.map { window($0, rules) } ?? onScreen(rules).first { $0.app.lowercased() == app.lowercased() && $0.layer == 0 }
  // a browser that can't be looked into may be showing something private
  guard let w = found else { return rules.isBrowser(app) }
  return isPrivate(w, rules)
}

/// {op:"windows"}: what a person could pick from. A private one is there without its title.
func windowList(_ rules: Rules) -> [String: Any] {
  let all = onScreen(rules).filter { (0..<20).contains($0.layer) && $0.frame.width >= 40 && $0.frame.height >= 40 }
  // front to back, so it's the ones far behind that go unchecked when there are many
  let end = Date().addingTimeInterval(browserTime)
  return ["windows": all.map { w -> [String: Any] in
    let hidden = isPrivate(w, rules, until: end)
    var d: [String: Any] = ["id": Int(w.id), "pid": Int(w.pid), "app": w.app, "name": w.name, "title": hidden ? "" : short(w.title, 300), "frame": json(w.frame), "layer": w.layer, "private": hidden]
    if let p = w.path { d["path"] = p }
    return d
  }]
}
/// The Dock's window covers the whole screen, and so do some apps' invisible helpers: such a window is only there
/// where something in it is. One that floats over the others is an ordinary window.
func seesThrough(_ w: Win) -> Bool { w.layer != 0 && (!(1..<20).contains(w.layer) || displays().contains { share($0.frame, in: w.frame) > 0.9 }) }
func appJson(_ w: Win) -> [String: Any] { ["name": w.name, "id": w.app] }
func windowJson(_ w: Win) -> [String: Any] { ["id": Int(w.id), "title": short(w.title, 300), "frame": json(w.frame)] }

// MARK: windows that may be see-through

private let looked = Locked<[CGWindowID: (frame: CGRect, at: Date, parts: [CGRect])]>([:])

/// Where a window that may be see-through really has something: the outermost things in it that are banner
/// sized, or all of it when it is. Only frames and what's inside what are asked for, never a word of it.
func solidParts(_ w: Win) -> [CGRect] {
  if bannerSized(w.frame) { return [w.frame] }
  if let k = looked.now[w.id], k.frame == w.frame, Date().timeIntervalSince(k.at) < 0.5 { return k.parts }
  var parts: [CGRect] = []
  if mayLook(), !isStuck(w.pid) {
    let end = Date().addingTimeInterval(0.25)
    let app = apps.element(w.pid)
    var next = elements(app, kAXWindowsAttribute).filter { frame($0).map { near($0, w.frame) } ?? false }
    if next.isEmpty { next = elements(app, kAXChildrenAttribute).filter { frame($0)?.intersects(w.frame) ?? false } }
    var seen = 0
    while let e = next.popLast(), seen < 300, Date() < end {
      seen += 1
      for k in elements(e, kAXChildrenAttribute) {
        guard let box = frame(k) else { next.append(k); continue }
        let r = box.intersection(w.frame)
        if area(r) <= 0 { continue }
        // a big one is a list or the sheet itself: what's in it is what shows
        if bannerSized(r) { parts.append(r) } else { next.append(k) }
      }
    }
  }
  looked.with { all in
    all[w.id] = (w.frame, Date(), parts)
    if all.count > 50 { all = all.filter { Date().timeIntervalSince($0.value.at) < 60 } }
  }
  return parts
}

/// Is a window really there at this point? One that may be see-through is only where something in it is.
func coversPoint(_ w: Win, _ p: CGPoint) -> Bool {
  guard w.frame.contains(p) else { return false }
  guard (rules.now ?? Rules()).maySeeThrough(app: w.app, name: w.name, layer: w.layer) else { return true }
  return solidParts(w).contains { $0.contains(p) }
}
