// Watching what's shared while its person shares it: which app comes forward, the window and its page, that
// something looks different (and what, when the app says), what they click, where windows go, and when what's
// shared goes away. It all comes from events: macOS's notices, the app's own, and a small picture of what's
// shared that macOS only fills when something in it was redrawn (changes.swift tells a change from it), so
// nothing runs while nothing happens. Only what's shared is told, never anything private or Bubble AI's own,
// and nothing is kept or recorded.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

/// Which app was in front, as last told.
private enum Front: Equatable { case on(pid_t), elsewhere }
/// The window in use, as last told.
private struct Told: Equatable { let id: CGWindowID, title: String, url: String? }
/// What the app said changed, kept for the picture that shows it (or told as it is, without pictures).
private struct Notice { let e: AXUIElement?, why: String, at: TimeInterval }
/// Something opening or closing says most: where the typing went and what's in it follow from it.
private let weight = ["opened": 3, "closed": 3, "value": 2, "focus": 1]
private func seconds() -> TimeInterval { ProcessInfo.processInfo.systemUptime }
/// Is there still such a window, on screen or not? Looking one up by its number finds only what's showing.
private func exists(_ id: CGWindowID) -> Bool {
  var one: UnsafeRawPointer? = UnsafeRawPointer(bitPattern: UInt(id))
  guard let ids = CFArrayCreate(nil, &one, 1, nil) else { return false }
  return (CGWindowListCreateDescriptionFromArray(ids) as? [Any])?.isEmpty == false
}
/// What the open eye looks at, as it was set up, and the windows since found fine to look at (by their titles).
private struct Sight {
  let rules: Rules
  let captures: (Win) -> Bool
  var fine: [CGWindowID: String]
}
private func same(_ a: Rules, _ b: Rules) -> Bool { a.own == b.own && a.privates == b.privates && a.secret == b.secret && a.browsers == b.browsers && a.banners == b.banners && a.avoid == b.avoid && a.only == b.only }
/// Digits and little else, eight or more: maybe a card or account number half typed, which no rule knows yet.
private func mayBeNumber(_ v: String) -> Bool { v.filter(\.isNumber).count >= 8 && v.allSatisfy { $0.isNumber || " -".contains($0) } }

/// The app's notices that matter. That a window is going is said by the window itself (listen, below).
private let appNotices = [
  kAXFocusedWindowChangedNotification, kAXMainWindowChangedNotification, kAXFocusedUIElementChangedNotification, kAXValueChangedNotification, kAXTitleChangedNotification,
  kAXWindowCreatedNotification, kAXWindowMovedNotification, kAXWindowResizedNotification, kAXWindowMiniaturizedNotification, kAXWindowDeminiaturizedNotification,
  kAXSheetCreatedNotification, kAXMenuOpenedNotification, kAXMenuClosedNotification, kAXLayoutChangedNotification, kAXCreatedNotification,
  kAXApplicationHiddenNotification, kAXApplicationShownNotification,
]

final class Watching {
  private let work = DispatchQueue(label: "watching", qos: .userInitiated)
  /// start() and stop() count this up: whatever was still on its way says nothing.
  private let gate = NSLock()
  private var turn = 0

  // Everything below is only touched on `work`. An app that hangs holds it up, never the main loop.
  private var surface: Surface?, mine = 0
  private var heard: [NSObjectProtocol] = []
  private var observer: AXObserver?, listening: pid_t = 0, wanted: pid_t = 0, exits: [pid_t: DispatchSourceProcess] = [:]
  private var tap: Tap?
  private var eye: AnyObject?, eyes = 0, opening = false, sight: Sight?, frames = Frames(), redrawn = false
  /// pictures that couldn't be had: how many in a row, and when the last try failed
  private var failures = 0, failedAt = -Double.infinity
  /// windows the eye has been opened again without, once each
  private var barred = Set<CGWindowID>()
  private var pace = Pace(), due: DispatchWorkItem?, notice: Notice?
  /// an app said something changed before there was a picture to see it in
  private var early = false
  private var sharedPid: pid_t = 0, sharedElement: AXUIElement?, sharedSize = CGSize.zero
  /// why the shared window isn't showing, when it isn't
  private var away: String?
  private var front: Front?, told: Told?, telling: DispatchWorkItem?
  /// another look is on its way, for what couldn't be told
  private var waiting = false
  private var places: [CGWindowID: CGRect] = [:], follower: DispatchSourceTimer?, movedAt: TimeInterval = 0
  /// on a shared screen, windows marks may be on: their apps, and the window as its app knows it
  private var tracked: [CGWindowID: (pid: pid_t, element: AXUIElement?)] = [:]
  /// windows their app said are no more
  private var destroyed = Set<CGWindowID>()

  // MARK: starting and stopping, on the main thread

  /// Says no at once when there's nothing it may watch; the rest happens on its own queue.
  func start(_ s: Surface) throws {
    guard let r = rules.now else { throw fail("Bubble AI hasn't said yet what's private.", "no-rules") }
    guard mayLook() || CGPreflightScreenCaptureAccess() else { throw fail("Bubble AI needs Accessibility turned on in System Settings, Privacy & Security.", "no-permission") }
    switch s {
    case .window(let id):
      guard let w = window(id, r) else { throw fail("That window isn't on screen any more.", "gone") }
      // a browser's window is looked into off the main loop, and all that's told is checked there anyway
      if r.hides(app: w.app, name: w.name) { throw fail("That window is private.", "private") }
    case .display(let id):
      guard displays().contains(where: { $0.id == id }) else { throw fail("That screen isn't there.", "gone") }
    }
    let n = next(), me = Unmanaged.passUnretained(self).toOpaque()
    CGDisplayRemoveReconfigurationCallback(reconfigured, me)
    CGDisplayRegisterReconfigurationCallback(reconfigured, me)
    work.async { self.begin(s, n) }
  }

  /// Nothing is told after this returns.
  func stop() {
    _ = next()
    CGDisplayRemoveReconfigurationCallback(reconfigured, Unmanaged.passUnretained(self).toOpaque())
    work.async { self.end() }
  }

  private func next() -> Int { gate.lock(); defer { gate.unlock() }; turn += 1; return turn }
  private func current() -> Bool { gate.lock(); defer { gate.unlock() }; return surface != nil && turn == mine }
  private func send(_ event: String, _ d: [String: Any]) {
    gate.lock(); defer { gate.unlock() }
    if surface != nil && turn == mine { tell(event, d) }
  }

  private func begin(_ s: Surface, _ n: Int) {
    end()
    surface = s
    mine = n
    guard current(), let r = rules.now else { return }
    for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didTerminateApplicationNotification, NSWorkspace.didHideApplicationNotification, NSWorkspace.didUnhideApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
      heard.append(NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: nil) { [weak self] note in
        let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
        self?.work.async { self?.happened(name, app) }
      })
    }
    if case .window(let id) = s {
      guard let w = window(id, r) else {
        away = "closed"
        return send("gone", ["window": Int(id), "why": "closed"])
      }
      sharedPid = w.pid
      sharedSize = w.frame.size
      sharedElement = isPrivate(w, r) ? nil : axWindow(w)
      away = onScreen(r).contains { $0.id == id } ? nil : "hidden"
      watchExit(w.pid)
      listen(w.pid)
    } else if case .display = s, let w = windowInUse(r), onShared(w), !r.hides(app: w.app, name: w.name) {
      listen(w.pid)
    }
    // how things are now is what the first change is told against
    front = frontNow(activeApp(r))
    told = inUse().map { Told(id: $0.id, title: $0.title, url: address($0, r)) }
    for w in followed() { places[w.id] = w.frame }
    track()
    openEye()
    hearClicks()
  }

  private func end() {
    heard.forEach(NSWorkspace.shared.notificationCenter.removeObserver)
    heard = []
    listen(0)
    tap?.stop()
    tap = nil
    closeEye()
    exits.values.forEach { $0.cancel() }
    exits = [:]
    follower?.cancel()
    due?.cancel()
    telling?.cancel()
    (follower, due, telling) = (nil, nil, nil)
    surface = nil
    (sharedPid, sharedElement, sharedSize, away) = (0, nil, .zero, nil)
    early = false
    waiting = false
    (front, told, notice, redrawn, pace, failures, failedAt) = (nil, nil, nil, false, Pace(), 0, -Double.infinity)
    places = [:]
    tracked = [:]
    destroyed = []
    barred = []
  }

  // MARK: macOS's notices

  private func happened(_ name: NSNotification.Name, _ app: NSRunningApplication?) {
    guard current(), let r = rules.now else { return }
    if name == NSWorkspace.activeSpaceDidChangeNotification { return check() }
    guard let app else { return }
    switch name {
    case NSWorkspace.didActivateApplicationNotification: came(app, r)
    case NSWorkspace.didTerminateApplicationNotification: quit(app.processIdentifier)
    default: soon()
    }
  }

  private func came(_ app: NSRunningApplication, _ r: Rules) {
    // Bubble AI itself (in a test, anything else): nothing is said of it
    if r.skips(app.processIdentifier) { return }
    sayFront(app)
    if case .display? = surface {
      // heard while it's on the shared screen, behind a private window too, so coming back from one is heard
      let here = !r.hides(app: app.bundleIdentifier ?? "", name: app.localizedName ?? "") && onScreen(r).contains { $0.pid == app.processIdentifier && $0.layer == 0 && onShared($0) }
      listen(here ? app.processIdentifier : 0)
      for w in followed() { places[w.id] = w.frame }
      track()
      tellWindow()
      if eye == nil && !opening && failures <= 3 && seconds() - failedAt > 2 { openEye() }
    }
    soon()
  }

  /// `front`, when what's in front, as far as it's shared, has changed.
  private func sayFront(_ app: NSRunningApplication) {
    guard let to = frontNow(app), to != front else { return }
    front = to
    if case .on = to { send("front", ["shared": true, "app": ["name": app.localizedName ?? "", "id": app.bundleIdentifier ?? ""], "pid": Int(app.processIdentifier)]) } else { send("front", ["shared": false]) }
  }

  /// The same app is in front: is it still what's shared that they're in?
  private func stillFront(_ r: Rules) {
    if let app = activeApp(r), app.processIdentifier == (sharedPid != 0 ? sharedPid : listening) { sayFront(app) }
  }
  /// Once more in a moment. One wait at a time, or each look meanwhile would start a round of its own.
  private func again() {
    if waiting { return }
    waiting = true
    let n = mine
    work.asyncAfter(deadline: .now() + 1) { [self] in
      guard n == mine else { return }
      waiting = false
      // its title, its page and its pictures weren't looked at either
      if current() { tellWindow() }
    }
  }

  /// Is this app, come forward, on what's shared? Nil for one that isn't spoken of at all, and while the shared window
  /// can't be looked into: what was last said stands then.
  private func frontNow(_ app: NSRunningApplication?) -> Front? {
    guard let app, let s = surface, let r = rules.now, !r.skips(app.processIdentifier) else { return nil }
    let pid = app.processIdentifier
    if r.hides(app: app.bundleIdentifier ?? "", name: app.localizedName ?? "") { return .elsewhere }
    guard let (w, sure) = windowIn(pid, onScreen(r)) else { return .elsewhere }
    // whether it hangs on another couldn't be told: asked again until it can. Until then it's the front window itself
    if !sure { again() }
    switch s {
    // another window of the same app is somewhere else too
    case .window(let id):
      if w.id != id { return .elsewhere }
      // too busy to be looked into isn't leaving it, as a recording has it too
      if unchecked(w, r) { again(); return nil }
      return isPrivate(w, r) ? .elsewhere : .on(pid)
    case .display:
      // it may be a private one that only just came forward: not on what's shared until that's known
      if onShared(w), unchecked(w, r) { again() }
      return onShared(w) && !isPrivate(w, r) ? .on(pid) : .elsewhere
    }
  }
  /// A browser's window that couldn't be looked into in time: not known to be private, nor known not to be. Without
  /// Accessibility none ever can be, so that isn't this.
  private func unchecked(_ w: Win, _ r: Rules) -> Bool {
    guard mayLook(), r.isBrowser(w.app) else { return false }
    let p = page(w, r)
    return !p.checked && !p.isPrivate && !p.own
  }

  // MARK: the window in use

  /// The window in use that's on what's shared and may be told of.
  private func inUse() -> Win? {
    guard let r = rules.now else { return nil }
    switch surface {
    case .window(let id)?: return onScreen(r).first { $0.id == id && !isPrivate($0, r) }
    case .display?: return windowInUse(r).flatMap { onShared($0) && !isPrivate($0, r) ? $0 : nil }
    case nil: return nil
    }
  }
  /// Is a window on the shared screen? Most of it.
  private func onShared(_ w: Win) -> Bool {
    guard case .display(let id)? = surface else { return true }
    return displays().first { $0.id == id }.map { share(w.frame, in: $0.frame) > 0.5 } ?? false
  }
  private func address(_ w: Win, _ r: Rules) -> String? { r.isBrowser(w.app) ? plainAddress(page(w, r).url) : nil }

  /// The window in use, its title or its page may have changed. Looked at a moment later, once macOS has caught up.
  private func tellWindow() {
    if telling != nil { return }
    let item = DispatchWorkItem { [self] in
      telling = nil
      guard current(), let r = rules.now else { return }
      // within one app, another window or a private one can come forward and go again
      stillFront(r)
      guardEye()
      guard let w = inUse() else { return }
      let now = Told(id: w.id, title: w.title, url: address(w, r))
      if now == told { return }
      told = now
      var d: [String: Any] = ["app": appJson(w), "window": windowJson(w)]
      if let url = now.url { d["url"] = url }
      send("window", d)
    }
    telling = item
    work.asyncAfter(deadline: .now() + 0.1, execute: item)
  }

  // MARK: the app's own notices

  /// Hears this app (0: nobody). Its notices come on the main loop and are taken to `work`. A busy one doesn't
  /// take them all at once: it's asked again in a moment, a few times.
  private func listen(_ pid: pid_t, tries: Int = 0) {
    wanted = pid
    if pid == listening { return }
    if let observer { CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode) }
    observer = nil
    listening = 0
    guard pid != 0, mayLook() else { return }
    let app = apps.element(pid)
    // one that doesn't answer would make each notice asked for wait its turn
    _ = ask(app, [kAXRoleAttribute])
    var made: AXObserver?, missed = isStuck(pid)
    if !missed, AXObserverCreate(pid, noticed, &made) == .success, let made {
      let me = Unmanaged.passUnretained(self).toOpaque()
      for name in appNotices where AXObserverAddNotification(made, app, name as CFString, me) == .cannotComplete { missed = true }
      // the shared window by itself too: the app's list leaves out windows on another desktop
      if pid == sharedPid, let e = sharedElement, AXObserverAddNotification(made, e, kAXUIElementDestroyedNotification as CFString, me) == .cannotComplete { missed = true }
      for w in elements(app, kAXWindowsAttribute) where AXObserverAddNotification(made, w, kAXUIElementDestroyedNotification as CFString, me) == .cannotComplete { missed = true }
      CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(made), .defaultMode)
      observer = made
      listening = pid
      watchExit(pid)
    }
    if missed && tries < 3 {
      let n = mine
      work.asyncAfter(deadline: .now() + 2.5) { [self] in
        guard n == mine, current(), wanted == pid else { return }
        listening = 0
        listen(pid, tries: tries + 1)
      }
    }
  }

  /// That an app ended, however it did: NSWorkspace says nothing of ones without a Dock icon.
  private func watchExit(_ pid: pid_t) {
    if pid == 0 || exits[pid] != nil { return }
    let source = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: work)
    source.setEventHandler { [self] in
      exits[pid]?.cancel()
      exits[pid] = nil
      if current() { quit(pid) }
    }
    exits[pid] = source
    source.resume()
  }

  fileprivate func notified(_ e: AXUIElement, _ name: String) { work.async { self.app(e, said: name) } }

  private func app(_ e: AXUIElement, said name: String) {
    guard current() else { return }
    switch name {
    case kAXWindowMovedNotification, kAXWindowResizedNotification: follow()
    case kAXTitleChangedNotification: tellWindow()
    case kAXFocusedWindowChangedNotification, kAXMainWindowChangedNotification:
      tellWindow()
      soon()
    case kAXWindowMiniaturizedNotification, kAXWindowDeminiaturizedNotification, kAXApplicationHiddenNotification, kAXApplicationShownNotification: soon()
    case kAXUIElementDestroyedNotification:
      if case .window(let id)? = surface, sharedElement.map({ CFEqual($0, e) }) == true { destroyed.insert(id) }
      for (id, mark) in tracked where mark.element.map({ CFEqual($0, e) }) == true { destroyed.insert(id) }
      soon()
      explain(nil, "closed")
    case kAXMenuClosedNotification: explain(nil, "closed")
    case kAXWindowCreatedNotification:
      if let observer { AXObserverAddNotification(observer, e, kAXUIElementDestroyedNotification as CFString, Unmanaged.passUnretained(self).toOpaque()) }
      for w in followed() where places[w.id] == nil { places[w.id] = w.frame }
      track()
      explain(e, "opened")
    case kAXSheetCreatedNotification, kAXMenuOpenedNotification: explain(e, "opened")
    case kAXValueChangedNotification: explain(e, "value")
    case kAXFocusedUIElementChangedNotification: explain(e, "focus")
    default: explain(e, "content")
    }
  }

  // MARK: something looks different

  /// What the app says changed: kept for the picture that shows it, or told as it is without pictures.
  private func explain(_ e: AXUIElement?, _ why: String) {
    let t = seconds()
    if let n = notice, t - n.at < 1, weight[n.why, default: 0] > weight[why, default: 0] { return }
    notice = Notice(e: e, why: why, at: t)
    if !frames.begun {
      early = true
      pace.saw(t)
      schedule()
    }
  }

  /// A picture of what's shared, redrawn. `origin` and `scale`: where it is on the screen and its points a pixel.
  private func saw(_ picture: Picture, at origin: CGPoint, scale: CGFloat) {
    guard current(), let r = rules.now else { return }
    // something that mustn't be looked at got in: this picture is dropped
    guard stillFine(r) else { return }
    failures = 0
    glance()
    var news = frames.news(picture, scale: scale, said: notice.map { seconds() - $0.at < 2 } ?? false)
    // on a shared screen, what changes in a private window is nobody's news
    if case .display? = surface { news = outsidePrivate(news.map { $0.offsetBy(dx: origin.x, dy: origin.y) }) }
    if news.isEmpty { return }
    redrawn = true
    pace.saw(seconds())
    schedule()
  }
  /// What apps don't always say (or a busy one never got to): a window moved, or went.
  private func glance() {
    if followed().contains(where: { w in places[w.id].map { $0 != w.frame } ?? false }) { follow() }
    if case .display? = surface, !tracked.isEmpty, let r = rules.now {
      let showing = Set(onScreen(r).map(\.id))
      if !tracked.keys.allSatisfy(showing.contains) { soon() }
    }
  }

  private func outsidePrivate(_ boxes: [CGRect]) -> [CGRect] {
    guard !boxes.isEmpty, let r = rules.now else { return [] }
    let all = onScreen(r)
    return boxes.filter { box in
      let p = CGPoint(x: box.midX, y: box.midY)
      // the ordinary window on top there, or a private one of any kind
      return all.first { ($0.layer == 0 || isPrivate($0, r)) && coversPoint($0, p) }.map { !isPrivate($0, r) } ?? true
    }
  }

  private func schedule() {
    if due != nil { return }
    let t = seconds()
    let item = DispatchWorkItem { [self] in
      due = nil
      flush()
    }
    due = item
    // never at once: a moment for the app to say what it was
    work.asyncAfter(deadline: .now() + max(0.15, pace.next(t) - t), execute: item)
  }

  /// Says that something looks different, with what the app pointed at when that's on what's shared.
  private func flush() {
    // without a picture to compare with, or before the first one came, what the app says is all there is
    let blind = !frames.begun || early
    early = false
    guard current(), let r = rules.now, redrawn || blind && notice != nil else { return }
    let t = seconds(), what = notice.flatMap { t - $0.at < 2.5 ? $0 : nil }
    redrawn = false
    notice = nil
    var w = inUse(), on: [String: Any]?
    // a shared window that's private now, or not showing: not even that it changed
    if case .window? = surface, w == nil { return }
    if let e = what?.e {
      let steps = chain(e)
      if let held = holding(steps, r), let thing = steps.first {
        w = held
        // while they type into a password, code or card box, only that something changed
        if !typingSecret() { on = describe(thing) }
      } else if blind {
        // with no picture, a notice from what isn't shared or is private is nothing to tell
        return
      }
    }
    if blind && w == nil { return }
    var d: [String: Any] = ["why": what?.why ?? "content"]
    if let w {
      d["app"] = appJson(w)
      d["window"] = windowJson(w)
      // a page can change without its window saying so
      if r.isBrowser(w.app) { tellWindow() }
    }
    if let on { d["on"] = on }
    pace.told(t)
    send("changed", d)
  }

  /// The window what the app pointed at is in, when that's on what's shared and may be told of.
  private func holding(_ steps: [Facts], _ r: Rules) -> Win? {
    guard let top = steps.last, let s = surface else { return nil }
    // a menu is no window's: it's part of using the app
    guard top.role == kAXWindowRole as String else { return inUse() }
    guard let at = top.frame, let w = onScreen(r).first(where: { $0.pid == listening && near($0.frame, at) }), belongs(s, w, nil, r), onShared(w), !isPrivate(w, r) else { return nil }
    return w
  }

  private func typingSecret() -> Bool {
    if IsSecureEventInputEnabled() { return true }
    guard listening != 0, !isStuck(listening), let e = element(apps.element(listening), kAXFocusedUIElementAttribute), let f = Facts(e) else { return false }
    return f.isSecret || f.isText && (str(e, kAXValueAttribute).map(isCardNumber) ?? false)
  }

  private func describe(_ f: Facts) -> [String: Any] {
    var on: [String: Any] = ["role": roleOf(f), "name": nameOf(f)]
    // a text's words are its name already
    if f.role != kAXStaticTextRole as String, let v = said(f, max: 200), !mayBeNumber(v) { on["value"] = v }
    return on
  }

  // MARK: windows that move

  /// A window moved or changed size: followed on the window server, at most 30 times a second, until still a moment.
  private func follow() {
    movedAt = seconds()
    if follower != nil { return }
    let timer = DispatchSource.makeTimerSource(queue: work)
    timer.schedule(deadline: .now(), repeating: .milliseconds(34), leeway: .milliseconds(2))
    timer.setEventHandler { [self] in step() }
    follower = timer
    timer.resume()
  }

  private func step() {
    guard current() else { return }
    for w in followed() {
      if let was = places[w.id], was != w.frame {
        movedAt = seconds()
        send("moved", ["window": Int(w.id), "frame": json(w.frame)])
      }
      places[w.id] = w.frame
    }
    guard seconds() - movedAt > 0.3 else { return }
    follower?.cancel()
    follower = nil
    // a window of another size is a picture of another size
    if case .window(let id)? = surface, let r = rules.now, let w = window(id, r), w.frame.size != sharedSize {
      sharedSize = w.frame.size
      openEye()
    }
  }

  /// The windows whose moves are told: the shared one, or the front app's on a shared screen.
  private func followed() -> [Win] {
    guard let r = rules.now else { return [] }
    switch surface {
    case .window(let id)?: return onScreen(r).filter { $0.id == id && !isPrivate($0, r) }
    case .display?: return onScreen(r).filter { $0.pid == listening && $0.layer < 20 && onShared($0) && !isPrivate($0, r) }
    case nil: return []
    }
  }

  // MARK: windows that go

  private func track() {
    guard case .display? = surface else { return }
    for w in followed() where tracked[w.id] == nil {
      // windows their app knows, not the ones macOS makes for an animation
      let e = axWindow(w)
      if e != nil || !mayLook() { tracked[w.id] = (w.pid, e) }
    }
  }

  /// What goes takes a moment to: a window being minimized is still on screen while it shrinks, and an app
  /// that's quitting closes its windows before it ends, which is "quit" and not "closed".
  private func soon() {
    let n = mine
    work.asyncAfter(deadline: .now() + 0.7) { [self] in if n == mine { check() } }
  }

  /// Is what's shared, and each window marks may be on, still showing? Said once when it goes, and the shared
  /// window is told as `window` again when it comes back.
  private func check() {
    guard current(), let r = rules.now else { return }
    if observer == nil, case .window? = surface { listen(sharedPid) }
    guardEye()
    // a slow app's windows change places after it said so
    stillFront(r)
    let showing = Set(onScreen(r).map(\.id))
    if case .window(let id)? = surface {
      if showing.contains(id) { destroyed.remove(id) }
      let why = showing.contains(id) ? nil : absence(id)
      // said once when it goes, then only that it's back, or that a hidden one is now gone for good
      if (why == nil) == (away == nil), !(away == "hidden" && why == "closed") { return }
      away = why
      if let why {
        send("gone", ["window": Int(id), "why": why])
        if why == "closed" { closeEye() }
      } else {
        told = nil
        tellWindow()
        openEye()
      }
    } else {
      for id in tracked.keys where !showing.contains(id) {
        send("gone", ["window": Int(id), "why": absence(id)])
        tracked[id] = nil
        destroyed.remove(id)
      }
      track()
    }
  }

  /// Why a window that isn't showing isn't. Closed only when that's certain (there's no such window, or its app
  /// said it's no more); otherwise it's hidden: minimized, its app hidden, or on another desktop.
  private func absence(_ id: CGWindowID) -> String { !exists(id) || destroyed.contains(id) ? "closed" : "hidden" }

  private func quit(_ pid: pid_t) {
    if case .window(let id)? = surface, pid == sharedPid {
      if away == nil || away == "hidden" { send("gone", ["window": Int(id), "why": "quit"]) }
      away = "quit"
      closeEye()
    }
    for (id, mark) in tracked where mark.pid == pid {
      tracked[id] = nil
      send("gone", ["window": Int(id), "why": "quit"])
    }
    if listening == pid { listen(0) }
  }

  fileprivate func screensChanged() {
    work.asyncAfter(deadline: .now() + 0.5) { [self] in
      // unplugged, not asleep: a sleeping screen is still there
      guard current(), case .display(let id)? = surface, CGDisplayIsOnline(id) == 0 else { return }
      send("gone", ["display": String(id), "why": "closed"])
      end()
    }
  }

  // MARK: the picture

  private func closeEye() {
    eyes += 1
    if #available(macOS 12.3, *) { (eye as? Eye)?.close() }
    eye = nil
    opening = false
    sight = nil
    frames = Frames()
  }

  /// A small picture of what's shared, at most once a second and only when something in it was redrawn. Without
  /// Screen Recording only the apps can say what changed. A private shared window (a private browser window,
  /// Bubble AI's own page) is never looked at. `keeping`: the last picture is still the one to compare with.
  private func openEye(keeping: Bool = false) {
    let kept = frames
    closeEye()
    if keeping { frames = kept }
    guard #available(macOS 12.3, *), CGPreflightScreenCaptureAccess(), let s = surface, let r = rules.now else { return }
    if case .window(let id) = s, window(id, r).map({ isPrivate($0, r) }) != false { return }
    opening = true
    let n = eyes
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { [self] content, _ in
      work.async { [self] in
        guard n == eyes else { return }
        opening = false
        guard current() else { return }
        guard let content, let (filter, area, look) = seeing(s, content, r) else {
          failedAt = seconds()
          return
        }
        sight = look
        eye = Eye(filter, area.size) { [weak self] picture, scale in
          self?.work.async { if self?.eyes == n { self?.saw(picture, at: area.origin, scale: scale) } }
        } left: { [weak self] in
          self?.work.async { if self?.eyes == n { self?.soon() } }
        } stopped: { [weak self] in
          self?.work.async {
            guard let self, self.eyes == n, self.current() else { return }
            self.closeEye()
            self.failures += 1
            self.failedAt = seconds()
            self.soon()
            let k = self.eyes
            // once more in a moment, and only a few times: one that keeps failing isn't worth waking up for
            if self.failures <= 3 { self.work.asyncAfter(deadline: .now() + 2) { if k == self.eyes && self.current() && self.away == nil { self.openEye() } } }
          }
        }
      }
    }
  }

  /// A shared window that turns private is no longer looked at, and one that stops being private is again.
  private func guardEye() {
    guard case .window(let id)? = surface, let r = rules.now, let w = window(id, r) else { return }
    if isPrivate(w, r) {
      if eye != nil || opening { closeEye() }
    } else if eye == nil && !opening && away == nil && failures <= 3 && seconds() - failedAt > 2 { openEye() }
  }

  /// Is the open eye still looking at nothing it mustn't? When a window of Bubble AI's own or a private one came
  /// up in what it sees, or the rules changed, the eye is opened again without it.
  private func stillFine(_ r: Rules) -> Bool {
    guard var look = sight, same(look.rules, r) else {
      openEye(keeping: true)
      return false
    }
    if case .window(let id)? = surface {
      if window(id, r).map({ !isPrivate($0, r) }) == true { return true }
      // which doesn't open while it's private
      openEye()
      return false
    }
    var all = r
    all.own = []
    for w in onScreen(all) where look.captures(w) && look.fine[w.id] != w.title {
      if r.own.contains(w.pid) || isPrivate(w, r) {
        // one still seen after that can't be left out: nothing is looked at, until another app comes forward
        if barred.insert(w.id).inserted {
          openEye(keeping: true)
        } else {
          closeEye()
          failedAt = seconds()
        }
        return false
      }
      look.fine[w.id] = w.title
    }
    sight = look
    return true
  }

  // MARK: their clicks

  /// Their own left click on what's shared: heard, never changed (tap.swift), and never recorded.
  private func hearClicks() {
    guard let r = rules.now, mayLook() else { return }
    let n = mine
    tap = Tap([.leftMouseDown], only: r.only) { [weak self] _, event in
      let p = event.location
      self?.work.async { self?.clicked(p, n) }
    }
  }

  private func clicked(_ p: CGPoint, _ n: Int) {
    guard n == mine, current(), let s = surface, let r = rules.now, !landsOnOwn(p, r) else { return }
    if case .display(let id) = s, displays().first(where: { $0.id == id })?.frame.contains(p) != true { return }
    // a click can close what's shared: look once it has had its effect
    work.asyncAfter(deadline: .now() + 0.5) { [self] in if n == mine { check() } }
    guard case .thing(let f) = thingUnder(p, r), belongs(s, f.win, f, r) else { return }
    let t = f.thing
    if t.isSecret || t.isText && (str(t.e, kAXValueAttribute).map(isCardNumber) ?? false) { return }
    let cell = isCell(f)
    send("pressed", ["app": appJson(f.win), "window": windowJson(f.win), "on": ["role": cell ? "cell" : roleOf(t), "name": cell ? said(t, max: 300) ?? "" : nameOf(t)]])
  }
}
let watching = Watching()

private let noticed: AXObserverCallback = { _, element, name, me in
  guard let me else { return }
  Unmanaged<Watching>.fromOpaque(me).takeUnretainedValue().notified(element, name as String)
}
private let reconfigured: CGDisplayReconfigurationCallBack = { _, _, me in
  guard let me else { return }
  Unmanaged<Watching>.fromOpaque(me).takeUnretainedValue().screensChanged()
}

// MARK: the picture stream

/// What the stream looks at: the shared window alone, or the shared screen without Bubble AI's own windows,
/// banners and private windows. With `only` (a test) just the named processes, so nothing of this Mac's owner
/// is ever looked at.
@available(macOS 12.3, *)
private func seeing(_ s: Surface, _ content: SCShareableContent, _ r: Rules) -> (SCContentFilter, CGRect, Sight)? {
  switch s {
  case .window(let id):
    return content.windows.first { $0.windowID == id }.map { (SCContentFilter(desktopIndependentWindow: $0), $0.frame, Sight(rules: r, captures: { $0.id == id }, fine: [:])) }
  case .display(let id):
    guard let d = content.displays.first(where: { $0.displayID == id }) else { return nil }
    var all = r
    all.own = []
    let windows = onScreen(all)
    let hidden = Set(windows.filter { r.own.contains($0.pid) || isPrivate($0, r) }.map(\.id))
    let never = content.applications.filter { r.own.contains($0.processID) || r.hides(app: $0.bundleIdentifier, name: $0.applicationName) }
    let out = Set(never.map(\.processID))
    // apps left out whole or, in a test, the ones put in
    let named = r.only.map { only in content.applications.filter { only.contains($0.processID) && !out.contains($0.processID) } } ?? never
    let pids = Set(named.map(\.processID)), test = r.only != nil
    let looked = { (pid: pid_t) in pids.contains(pid) == test }
    // "excepting" turns a window's fate round, so these are the hidden windows of apps looked at: they go out
    let except = content.windows.filter { w in hidden.contains(w.windowID) && w.owningApplication.map { looked($0.processID) } == true }
    let without = Set(except.map(\.windowID))
    if test && named.isEmpty { return nil }
    let filter = test ? SCContentFilter(display: d, including: named, exceptingWindows: except) : SCContentFilter(display: d, excludingApplications: named, exceptingWindows: except)
    let captures = { (w: Win) in looked(w.pid) && !without.contains(w.id) }
    let fine = Dictionary(windows.filter { captures($0) && !hidden.contains($0.id) }.map { ($0.id, $0.title) }, uniquingKeysWith: { a, _ in a })
    return (filter, d.frame, Sight(rules: r, captures: captures, fine: fine))
  }
}

/// The small picture itself, at most 640 pixels wide. It's compared in memory and goes nowhere.
@available(macOS 12.3, *)
private final class Eye: NSObject, SCStreamOutput, SCStreamDelegate {
  private var stream: SCStream?, last: SCFrameStatus?
  private let points: CGFloat
  private let pictured: (Picture, CGFloat) -> Void, left: () -> Void, stopped: () -> Void

  init(_ filter: SCContentFilter, _ size: CGSize, pictured: @escaping (Picture, CGFloat) -> Void, left: @escaping () -> Void, stopped: @escaping () -> Void) {
    points = size.width
    self.pictured = pictured
    self.left = left
    self.stopped = stopped
    super.init()
    let c = SCStreamConfiguration()
    let shrink = min(1, 640 / max(size.width, 1))
    c.width = max(2, Int(size.width * shrink))
    c.height = max(2, Int(size.height * shrink))
    c.minimumFrameInterval = CMTime(value: 1, timescale: 1)
    c.pixelFormat = kCVPixelFormatType_32BGRA
    c.showsCursor = false
    if #available(macOS 14.0, *) { c.ignoreShadowsSingleWindow = true }
    let s = SCStream(filter: filter, configuration: c, delegate: self)
    do { try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "watching.pictures", qos: .utility)) } catch {
      stopped()
      return
    }
    s.startCapture { error in if error != nil { stopped() } }
    stream = s
  }

  func close() {
    stream?.stopCapture { _ in }
    stream = nil
  }

  func stream(_: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, let info = (CMSampleBufferGetSampleAttachmentsArray(buffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
      let raw = info[.status] as? Int, let status = SCFrameStatus(rawValue: raw) else { return }
    // macOS says when what's looked at leaves the screen
    if status != last && (status == .suspended || status == .blank) { left() }
    last = status
    guard status == .complete || status == .started, let pixels = CMSampleBufferGetImageBuffer(buffer), let picture = smallPicture(pixels) else { return }
    pictured(picture, points / CGFloat(picture.width))
  }

  func stream(_: SCStream, didStopWithError _: Error) { stopped() }
}

private func smallPicture(_ pixels: CVPixelBuffer) -> Picture? {
  CVPixelBufferLockBaseAddress(pixels, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
  guard let base = CVPixelBufferGetBaseAddress(pixels) else { return nil }
  let w = CVPixelBufferGetWidth(pixels), h = CVPixelBufferGetHeight(pixels), row = CVPixelBufferGetBytesPerRow(pixels)
  var bytes = [UInt8](repeating: 0, count: w * h * 4)
  bytes.withUnsafeMutableBytes { out in
    for y in 0..<h { memcpy(out.baseAddress! + y * w * 4, base + y * row, w * 4) }
  }
  return Picture(width: w, height: h, bytes: bytes)
}
