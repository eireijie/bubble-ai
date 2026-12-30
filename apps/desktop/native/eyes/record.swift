// Recording what a person does while they show a task: what was clicked, what a box says once they leave it,
// where they went. By meaning, never by keystroke: a plain letter key only means "read that box again in a
// moment", and which letter it was is never looked at. What goes into a password, code or card box is told
// as `secret` and nothing else. Nothing is swallowed, slowed or changed.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreGraphics
import Foundation

private let namedKeys: [Int: String] = [
  kVK_Return: "enter", kVK_ANSI_KeypadEnter: "enter", kVK_Tab: "tab", kVK_Escape: "escape", kVK_Space: "space", kVK_Delete: "backspace", kVK_ForwardDelete: "delete",
  kVK_UpArrow: "up", kVK_DownArrow: "down", kVK_LeftArrow: "left", kVK_RightArrow: "right", kVK_Home: "home", kVK_End: "end", kVK_PageUp: "pageup", kVK_PageDown: "pagedown",
]
/// Shortcuts that only edit the text in a box: what it says at the end tells it all.
private let editing: Set<String> = ["cmd+a", "cmd+c", "cmd+v", "cmd+x", "cmd+z", "cmd+shift+z", "cmd+backspace", "cmd+left", "cmd+right", "cmd+up", "cmd+down"]

/// Their one box is everything ever said in them: only what was written now is a step, a line at a time.
private let terminals: Set<String> = ["com.apple.Terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "net.kovidgoyal.kitty", "org.alacritty", "co.zeit.hyper", "com.github.wez.wezterm", "dev.warp.Warp-Stable"]

final class Recording {
  private let work = DispatchQueue(label: "recording", qos: .userInitiated)
  private var tap: Tap?, heard: [NSObjectProtocol] = []

  // Everything below is only touched on `work`.
  private var surface: Surface?, began = Date(), steps = Steps { _ in }
  /// counts up with every start and stop: what was still on its way for the last one is dropped
  private var turn = 0
  private var box: Box?, down: Down?, front: pid_t = 0, launched: (app: String, at: Int)?
  /// the page each browser window last showed
  private var pages: [CGWindowID: String] = [:]
  private var menuOpen = false, hovered: (p: CGPoint, under: Under, at: Date)?
  private var scrolling: (target: Target, at: Date)?
  private var reading = false
  /// where the recorded window was when it was last looked at
  private var shown: CGRect?

  /// The box being written in: what it said when they came to it, and what it said last.
  private struct Box {
    let facts: Facts, target: Target, secret: Bool
    var start: String, now: String
    /// how many characters a secret one had: only compared with itself later, to know something went in. Never told.
    let count: Int
    /// keys were pressed in it: something went in, even if it's as long as before. Which keys isn't known.
    var typed = false
    /// it was only looked at a while after they went into it, so what it said before they wrote isn't known
    let late: Bool
    var at: Int, clicked: Int?
    /// a browser's own box for addresses; a terminal
    let address: Bool, terminal: Bool
  }
  /// `place`: where what's recorded was then. The click itself may move the window or make it another size, and what was
  /// clicked is known as it was before that.
  private struct Down { let when: Date; let p: CGPoint; let under: Under; let at: Int; let frame: CGRect; let place: CGRect?; let count: Int }

  func start(_ s: Surface) throws -> [String: Any] {
    guard mayLook() else { throw fail("Bubble AI needs Accessibility turned on in System Settings, Privacy & Security.", "no-permission") }
    guard let now = rules.now else { throw fail("Bubble AI hasn't said yet what's private.", "no-rules") }
    if case .window(let id) = s {
      guard let w = window(id, now) else { throw fail("That window isn't on screen any more.", "gone") }
      if isPrivate(w, now) { throw fail("That window is private.", "private") }
    }
    silence()
    work.sync {
      turn += 1
      surface = s
      began = Date()
      steps = Steps { tell("step", ["step": $0.json]) }
      box = nil; down = nil; launched = nil; pages = [:]; menuOpen = false; hovered = nil; scrolling = nil; reading = false; shown = nil
      front = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
    }
    // hearing keys without leave would make macOS ask its person: without them, boxes still say what was written
    let keys = CGPreflightListenEventAccess()
    let mouse: [CGEventType] = [.leftMouseDown, .leftMouseUp, .rightMouseDown, .mouseMoved, .leftMouseDragged, .scrollWheel]
    guard let tap = Tap(keys ? mouse + [.keyDown] : mouse, only: now.only, { [weak self] type, event in self?.hear(type, event) }) else {
      work.sync { turn += 1; surface = nil }
      throw fail("macOS didn't let Bubble AI see what is clicked.", "no-permission")
    }
    self.tap = tap
    for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didLaunchApplicationNotification] {
      heard.append(NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: nil) { [weak self] n in
        guard let self, let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
        self.work.async { self.came(a, opened: name == NSWorkspace.didLaunchApplicationNotification) }
      })
    }
    work.async { self.look(self.turn) }
    return ["keys": keys]
  }
  private func silence() {
    tap?.stop()
    tap = nil
    heard.forEach(NSWorkspace.shared.notificationCenter.removeObserver)
    heard = []
  }
  /// `done` once the last step was told: a box they're still in says what it says now.
  func stop(_ done: @escaping () -> Void) {
    silence()
    work.async { [self] in
      if surface != nil { leave(); steps.flush() }
      turn += 1
      surface = nil
      done()
    }
  }
  private var ms: Int { ms(Date()) }
  private func ms(_ when: Date) -> Int { max(0, Int(when.timeIntervalSince(began) * 1000)) }

  // MARK: what's heard

  /// On the tap's thread. Only what a step needs is taken from an event, and from a key only a shortcut or a named key.
  private func hear(_ type: CGEventType, _ event: CGEvent) {
    let p = event.location, when = Date()
    switch type {
    case .leftMouseDown, .rightMouseDown:
      let count = Int(event.getIntegerValueField(.mouseEventClickState))
      work.async { self.pressed(p, right: type == .rightMouseDown, count: count, when) }
    case .leftMouseUp: work.async { self.released(p) }
    case .mouseMoved, .leftMouseDragged: work.async { self.moved(p, when) }
    case .scrollWheel:
      let dy = event.getDoubleValueField(.scrollWheelEventPointDeltaAxis1), dx = event.getDoubleValueField(.scrollWheelEventPointDeltaAxis2)
      work.async { self.scrolled(p, CGFloat(dx), CGFloat(dy)) }
    case .keyDown:
      // keys are only heard while recording, never while only watching (tap.swift)
      // a password box is in use somewhere: keys aren't looked at at all
      if IsSecureEventInputEnabled() { return }
      let f = event.flags, code = Int(event.getIntegerValueField(.keyboardEventKeycode))
      let cmd = f.contains(.maskCommand), ctrl = f.contains(.maskControl)
      var key = namedKeys[code]
      if key == nil, cmd || ctrl {
        // a shortcut's own letter, as this keyboard has it; a letter typed as text is never looked at
        key = NSEvent(cgEvent: event)?.charactersIgnoringModifiers?.lowercased()
        if key?.count != 1 || key?.first?.isWhitespace == true { return }
      }
      let name = key.map { chord(cmd: cmd, ctrl: ctrl, alt: f.contains(.maskAlternate), shift: f.contains(.maskShift), $0) }
      work.async { self.key(name, when) }
    default: break
    }
  }

  /// What's under a point, when it may be recorded at all: on what's shared, not private, not Bubble AI's.
  private func under(_ p: CGPoint, _ when: Date = Date()) -> Under? {
    guard let s = surface, let now = rules.now, !landsOnOwn(p, now) else { return nil }
    if case .display(let id) = s, displays().first(where: { $0.id == id })?.frame.contains(p) != true { return nil }
    var u = thingUnder(p, now)
    // an app that's only busy says what it was a moment later; when it happened is known already
    if case .busy(let w) = u, isShared(w, nil), Date().timeIntervalSince(when) < 4 { waitWhileStuck(w.pid, 2.5); u = thingUnder(p, now) }
    switch u {
    case .nothing, .hidden: return nil
    case .busy(let w), .window(let w): return isShared(w, nil) ? u : nil
    case .thing(let f): return isShared(f.win, f) ? u : nil
    }
  }
  private func isShared(_ w: Win, _ f: Found?) -> Bool {
    guard let s = surface, let now = rules.now else { return false }
    return belongs(s, w, f, now)
  }

  // MARK: the mouse

  private func pressed(_ p: CGPoint, right: Bool, count: Int, _ when: Date) {
    guard surface != nil else { return }
    scrolling = nil
    var u = under(p, when)
    // together with what's under it, before anything else is asked of the app
    let place = whole()
    // a menu is gone the moment something in it is picked: then it's what the pointer was on just before
    if menuOpen, !isCommand(u), let h = hovered, when.timeIntervalSince(h.at) < 2, hypot(h.p.x - p.x, h.p.y - p.y) < 12, isCommand(h.under) { u = h.under }
    if case .thing(let f)? = u, let b = box, CFEqual(b.facts.e, f.thing.e) { refresh() } else { leave() }
    down = nil
    guard let u, let w = win(u) else { menuOpen = false; return }
    if right {
      menuOpen = true
      steps.click(target(u, p, in: place), at: ms(when), count: 1, right: true)
    } else { down = Down(when: when, p: p, under: u, at: ms(when), frame: w.frame, place: place, count: count) }
  }

  private func released(_ p: CGPoint) {
    guard surface != nil, let d = down else { return }
    down = nil
    arrive()
    let far = hypot(p.x - d.p.x, p.y - d.p.y) >= 6
    if far, menuOpen || opensMenu(d.under) {
      // from a menu's title straight to a command in it, in one movement
      let near = hovered.flatMap { h in hypot(h.p.x - p.x, h.p.y - p.y) < 12 && isCommand(h.under) ? h.under : nil }
      if let to = near ?? under(p), isCommand(to) { menuOpen = false; steps.click(target(to, p, in: d.place), at: d.at, count: 1); return wake() }
    }
    if far { return dragged(d, p) }
    if case .thing(let f) = d.under {
      let t = f.thing
      // opening a menu isn't the step: what's picked in it is, and says which menu
      if t.role == kAXMenuBarItemRole as String || t.role == kAXMenuItemRole as String && !isCommand(d.under) { menuOpen = true; return }
      menuOpen = opensMenu(d.under)
      // going into a box isn't a step of its own when something is then written there
      if t.isText, !isCell(f) { return enter(f, in: d.place, clicked: d.at, late: Date().timeIntervalSince(d.when) > 0.3) }
      if [kAXCheckBoxRole, kAXRadioButtonRole].contains(t.role) || t.subrole == "AXSwitch" || t.subrole == "AXToggle" {
        let mine = turn
        work.asyncAfter(deadline: .now() + 0.25) { [self] in if mine == turn, let v = said(t) { steps.after("it is \(v)", clicked: d.at) } }
      }
    }
    steps.click(target(d.under, d.p, in: d.place), at: d.at, count: d.count, wait: Int(NSEvent.doubleClickInterval * 1000))
    wake()
  }

  private func dragged(_ d: Down, _ p: CGPoint) {
    guard case .thing(let f) = d.under else { return }
    let t = f.thing
    // moving a slider is choosing its value
    if t.role == kAXSliderRole as String { if let v = said(t) { steps.fill(target(d.under, d.p, in: d.place), v, secret: false, at: d.at) }; return }
    if t.isText || [kAXWindowRole, kAXScrollBarRole, kAXSplitterRole, kAXValueIndicatorRole, kAXToolbarRole].contains(t.role) { return }
    // the window went along: they moved it, or made it another size
    if let now = rules.now, let w = window(f.win.id, now), !near(w.frame, d.frame, by: 1) { return }
    guard let to = under(p) else { return }
    let place = whole()
    // within one window's text it only picks words
    if t.role == kAXStaticTextRole as String, case .thing(let g) = to, g.win.id == f.win.id { return }
    steps.drag(target(d.under, d.p, in: d.place), to: target(to, p, in: place), at: d.at)
  }

  /// Only while a menu is open, and not at every twitch: what's about to be picked in it.
  private func moved(_ p: CGPoint, _ when: Date) {
    guard menuOpen, surface != nil, Date().timeIntervalSince(when) < 0.2 else { return }
    if let h = hovered, when.timeIntervalSince(h.at) < 0.07 { return }
    if let u = under(p) { hovered = (p, u, when) }
  }

  private func scrolled(_ p: CGPoint, _ dx: CGFloat, _ dy: CGFloat) {
    guard surface != nil else { return }
    if scrolling.map({ Date().timeIntervalSince($0.at) > 1 }) ?? true {
      guard let u = under(p) else { return }
      leave()
      arrive()
      scrolling = (scrolled(u), Date())
    }
    scrolling?.at = Date()
    if let s = scrolling { steps.scroll(s.target, dx: dx, dy: dy, at: ms) }
    wake()
  }

  // MARK: keys

  /// `name`: a shortcut or a named key; nil for any other, which only says that something is being written.
  private func key(_ name: String?, _ when: Date) {
    guard surface != nil, let now = rules.now, let w = windowInUse(now), !typesIntoOwn(now) else { return }
    var may = mayRecord(w, now)
    // a shortcut happens once: an app that's only busy is asked again for a moment. When it was pressed is known already
    while may == nil, name != nil, Date().timeIntervalSince(when) < 4 { usleep(100_000); may = mayRecord(w, now) }
    guard let may else {
      // too busy to look at right now, but something did go into the box they're in
      if name == nil { box?.typed = true }
      return
    }
    if !may { return }
    steps.here(w.pid)
    follow(w, now)
    guard let name else { box?.typed = true; return refresh(soon: 0.15) }
    if ["cmd+tab", "cmd+shift+tab", "cmd+space", "ctrl+space"].contains(name) { return }
    let at = ms(when), mine = turn
    if let b = box {
      if name == "enter" {
        if b.terminal {
          refresh()
          leave()
          return steps.key("enter", on: nil, at: at)
        }
        if b.facts.role != kAXTextAreaRole as String { refresh(); leave(sent: true); return steps.key("enter", on: nil, at: at) }
        // in a long text it's a new line, unless the text is gone a moment later: then it was sent
        let had = text(b).flatMap { $0.isEmpty ? nil : $0 } ?? b.now
        box?.now = had
        work.asyncAfter(deadline: .now() + 0.3) { [self] in
          guard mine == turn, let b = box, had.count > 1, (text(b) ?? "").count < had.count / 2 else { return }
          box?.now = had
          leave(sent: true)
          steps.key("enter", on: nil, at: at)
        }
        return
      }
      // what's pressed in a private box is its own affair, a shortcut like save isn't
      if b.secret, !name.contains("cmd+") && !name.contains("ctrl+") || editing.contains(name) {
        if name != "tab", name != "shift+tab", name != "escape" { box?.typed = true }
        return
      }
      if editing.contains(name) || name != "escape" && !name.contains("cmd+") && !name.contains("ctrl+") { return refresh(soon: 0.15) }
      // save, find, send: what the box says by now comes first
      save()
    }
    if name == "tab" || name == "shift+tab" { return }
    steps.key(name, on: Target(app: w.name, window: short(w.title, 300), url: pages[w.id]), at: at)
  }

  // MARK: boxes

  private func text(_ b: Box) -> String? { b.secret ? nil : attr(b.facts.e, kAXValueAttribute) as? String }
  /// A Mac app's password box doesn't say how many characters it has; what it gives as its value is only dots.
  private func count(_ f: Facts) -> Int {
    if let n = (attr(f.e, kAXNumberOfCharactersAttribute) as? NSNumber)?.intValue { return n }
    return f.isPassword ? (attr(f.e, kAXValueAttribute) as? String)?.count ?? 0 : 0
  }

  private func enter(_ f: Found, in place: CGRect?, clicked: Int?, late: Bool = false) {
    let t = f.thing
    if let b = box, CFEqual(b.facts.e, t.e) { return }
    leave()
    let says = t.isSecret ? nil : attr(t.e, kAXValueAttribute) as? String
    let secret = t.isSecret || says.map { isCardNumber($0.trimmingCharacters(in: .whitespacesAndNewlines)) } == true
    let bar = rules.now?.isBrowser(f.win.app) == true && !f.above.contains { $0.role == "AXWebArea" }
    box = Box(facts: t, target: target(.thing(f), t.frame?.origin ?? .zero, in: place), secret: secret, start: secret ? "" : says ?? "", now: secret ? "" : says ?? "", count: secret ? count(t) : 0, late: late, at: clicked ?? ms, clicked: clicked, address: bar, terminal: terminals.contains(f.win.app))
  }
  /// Reads the box again, now or shortly: several keys in a row are one look.
  private func refresh(soon: TimeInterval = 0) {
    if soon == 0 { if let b = box, let v = text(b), !v.isEmpty || b.now.count < 2 { box?.now = v }; return }
    if reading { return }
    reading = true
    let mine = turn
    work.asyncAfter(deadline: .now() + soon) { [self] in reading = false; if mine == turn { refresh() } }
  }
  /// They're done with it. After sending, some boxes are already empty: what one last said is what was sent.
  private func leave(sent: Bool = false) {
    guard var b = box else { return }
    box = nil
    if !sent, let v = text(b) { b.now = v }
    tellBox(b)
  }
  /// What it says so far, and they carry on in it.
  private func save() {
    refresh()
    guard var b = box, !b.secret else { return }
    tellBox(b)
    b.start = b.now
    b.at = ms
    b.clicked = nil
    box = b
  }
  private func tellBox(_ b: Box) {
    let secret = b.secret || isCardNumber(b.now.trimmingCharacters(in: .whitespacesAndNewlines))
    guard b.secret ? b.typed || count(b.facts) != b.count : b.now != b.start || b.typed && b.late else {
      if let c = b.clicked { steps.click(b.target, at: c, count: 1); wake() }
      return
    }
    if secret { return steps.fill(b.target, nil, secret: true, at: b.at) }
    if b.terminal {
      // what they wrote, not what the command then said
      if let line = changedPart(from: b.start, to: b.now).split(whereSeparator: \.isNewline).first { steps.fill(b.target, cut(String(line), 4000), secret: false, at: b.at) }
      return
    }
    var words = changedText(from: b.start, to: b.now)
    // an address they typed is kept as any other, without what follows a ?
    if b.address {
      let typed = words.trimmingCharacters(in: .whitespaces)
      if !typed.contains(" "), typed.contains("."), let u = plainAddress(URL(string: typed.contains("://") ? typed : "https://\(typed)")) { words = u }
    }
    steps.fill(b.target, words, secret: false, at: b.at)
  }

  // MARK: where they are

  /// May what they do in this window be recorded? Nil when the app is too busy to say: then it isn't, but they
  /// haven't gone anywhere either.
  private func mayRecord(_ w: Win, _ now: Rules) -> Bool? {
    if !isShared(w, nil) || now.hides(app: w.app, name: w.name) { return false }
    if case .display(let id)? = surface, displays().first(where: { $0.id == id }).map({ share(w.frame, in: $0.frame) > 0.5 }) != true { return false }
    if now.isBrowser(w.app) {
      let p = page(w, now)
      if p.isPrivate || p.own { return false }
      if !p.checked { return nil }
    }
    return isStuck(w.pid) ? nil : true
  }
  /// The box that has the focus now, however they got there: a click, Tab, or the app itself.
  private func follow(_ w: Win, _ now: Rules) {
    guard let e = element(apps.element(w.pid), kAXFocusedUIElementAttribute) else { return }
    if let b = box, CFEqual(b.facts.e, e) { return }
    // one that doesn't answer in time hasn't been left
    guard let f = Facts(e) else { return }
    let place = whole()
    if !f.isText { return leave() }
    let steps = chain(e)
    if steps.contains(where: { isOwnPage($0, now.avoid) }) { return leave() }
    let found = Found(win: w, thing: f, above: Array(steps.dropFirst()), up: 0, page: steps.last { $0.role == "AXWebArea" }.flatMap { attr($0.e, "AXURL") as? URL }, deepest: f)
    guard isShared(w, found) else { return leave() }
    enter(found, in: place, clicked: nil)
  }
  /// A few times a second: the box in use and the page open, since apps don't all say when these change.
  private func look(_ mine: Int) {
    guard mine == turn, surface != nil else { return }
    _ = whole()
    let now = rules.now, w = now.flatMap(windowInUse), may = now.flatMap { r in w.map { mayRecord($0, r) } } ?? false
    if let now, let w, may == true {
      steps.here(w.pid)
      if down == nil, !menuOpen { follow(w, now) }
      refresh()
      if now.isBrowser(w.app), let u = plainAddress(page(w, now).url), pages[w.id] != u {
        // the page that was already open isn't something they did
        if pages[w.id] != nil { leave(); steps.page(u, on: Target(app: w.name, window: short(w.title, 300), url: u), at: ms) }
        pages[w.id] = u
      }
    } else if may == false { leave() }
    wake()
    work.asyncAfter(deadline: .now() + 0.35) { self.look(mine) }
  }
  private func came(_ a: NSRunningApplication, opened: Bool) {
    guard case .display? = surface, let now = rules.now else { return }
    guard !now.skips(a.processIdentifier), let name = a.localizedName, a.activationPolicy == .regular || now.only != nil, !now.hides(app: a.bundleIdentifier ?? "", name: name) else { return steps.wentElsewhere() }
    if !opened, a.processIdentifier == front { return }
    front = a.processIdentifier
    if !opened, let l = launched, l.app == name, ms - l.at < 5000 { return }
    if opened { launched = (name, ms) }
    leave()
    steps.came(name, pid: a.processIdentifier, opened: opened, at: ms)
    arrive()
    wake()
  }
  /// Is the window they're using on what's recorded? Then they're there. Asked before anything done there is told.
  private func arrive() { if let now = rules.now, let w = windowInUse(now), mayRecord(w, now) == true { steps.here(w.pid) } }
  /// Lets a waiting step go when its time is up.
  private func wake() {
    guard let when = steps.tick(ms) else { return }
    let mine = turn
    work.asyncAfter(deadline: .now() + .milliseconds(max(20, when - ms + 10))) { [self] in if mine == turn { _ = steps.tick(ms) } }
  }

  // MARK: naming things

  private func win(_ u: Under) -> Win? {
    switch u {
    case .hidden(let w), .busy(let w), .window(let w): return w
    case .thing(let f): return f.win
    case .nothing: return nil
    }
  }
  /// Something in a menu that does something, not one that opens more.
  private func isCommand(_ u: Under?) -> Bool { if case .thing(let f)? = u { return f.thing.role == kAXMenuItemRole as String && elements(f.thing.e, kAXChildrenAttribute).isEmpty }; return false }
  private func opensMenu(_ u: Under) -> Bool { if case .thing(let f) = u { return [kAXMenuBarItemRole, kAXPopUpButtonRole, kAXMenuButtonRole, kAXMenuItemRole].contains(f.thing.role) }; return false }

  /// `place`: where what's recorded was when `u` was looked at, never later.
  private func target(_ u: Under, _ p: CGPoint, in place: CGRect?) -> Target {
    guard let w = win(u) else { return Target() }
    var t = Target(app: w.name, window: short(w.title, 300)), spot = CGRect(origin: p, size: .zero)
    if case .thing(let f) = u {
      t.url = plainAddress(f.page)
      t.role = isCell(f) ? "cell" : roleOf(f.thing)
      t.name = isCell(f) ? said(f.thing, max: 300) : nameOf(f.thing)
      t.path = path(f)
      if f.thing.frame != nil { spot = inView(f) }
    }
    if let d = place, d.width > 0, d.height > 0 {
      let c = spot.intersection(d)
      if !c.isNull { t.part = CGRect(x: (c.minX - d.minX) / d.width, y: (c.minY - d.minY) / d.height, width: c.width / d.width, height: c.height / d.height) }
    }
    return t
  }
  /// What a place is a fraction of: what's recorded, since that's what the pictures are of. So in a window it stays the
  /// same place wherever the window goes. One that just closed (its Close was the click) is where it last was.
  private func whole() -> CGRect? {
    guard let s = surface, let now = rules.now else { return nil }
    switch s {
    case .window(let id):
      if let f = window(id, now)?.frame { shown = f }
      return shown
    case .display(let id): return displays().first { $0.id == id }?.frame
    }
  }
  /// What scrolls: the list or the text the pointer is on, not the row that happened to be there.
  private func scrolled(_ u: Under) -> Target {
    guard let w = win(u) else { return Target() }
    var t = Target(app: w.name, window: short(w.title, 300))
    guard case .thing(let f) = u else { return t }
    t.url = plainAddress(f.page)
    if let h = ([f.thing] + f.above).first(where: { [kAXTableRole, kAXOutlineRole, kAXListRole, kAXTextAreaRole, kAXBrowserRole].contains($0.role) }) { t.role = roleOf(h); t.name = nameOf(h) }
    return t
  }
}
let recording = Recording()
