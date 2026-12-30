// bubble-eyes: how Bubble AI sees this Mac's screen, once its person points at something or shares it.
// It reads and never acts: nothing here presses, types, moves the pointer or brings an app forward. It also
// takes "Ask Bubble" from other apps' Services menus (asked.swift), which only hands it what was chosen there.
// One JSON request per line on stdin, one JSON answer per line on stdout; also events, which have
// `event` and no `id`. Coordinates are global screen points, origin at the top left of the main
// display. The Mac app starts it (src/eyes.cjs) and first says what is never read (rules.swift); what
// holds passwords is built in. The whole protocol is in docs/everywhere.md.
//
//   {"id":1,"op":"at","x":400,"y":300}
//   {"id":1,"ok":true,"app":{...},"window":{...},"element":{"role":"button","name":"Send",...},"sure":1}

import AppKit
import ApplicationServices
import Foundation

signal(SIGPIPE, SIG_DFL)
// started a second time to get macOS's better text reader ready (words.swift): that's all that copy does
prepareWordsIfAsked()
/// Answers come from several threads: one line at a time.
private let out = NSLock()
func say(_ d: [String: Any]) {
  guard JSONSerialization.isValidJSONObject(d), var line = try? JSONSerialization.data(withJSONObject: d) else { return }
  line.append(0x0A)
  out.lock(); defer { out.unlock() }
  FileHandle.standardOutput.write(line)
}
/// Something happened: while watching or recording, a followed window's wheel, or "Ask Bubble".
func tell(_ event: String, _ d: [String: Any] = [:]) { say(d.merging(["event": event]) { a, _ in a }) }

/// What is never read, from the last `rules`. Each request keeps the ones it began with; watching and recording look again at every event.
/// Nil until it has been told: then nothing that reads answers, since nobody said yet what's private.
let rules = Locked<Rules?>(nil)

/// A locked Mac may have someone else in front of it: nothing is read, and what was going on is over. The Mac app
/// ends it too; this holds even if it's late. Someone else signed in on this Mac counts as well.
private let locked = Locked(isLocked())
var lockedNow: Bool { locked.now }
private func isLocked() -> Bool {
  guard let d = CGSessionCopyCurrentDictionary() as? [String: Any] else { return true }
  return (d["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue == true || (d[kCGSessionOnConsoleKey as String] as? NSNumber)?.boolValue == false
}
private func lock(_ on: Bool) {
  locked.with { $0 = on }
  if on { watching.stop(); recording.stop {} }
}

/// Reading apps, one thing after another, so an answer is never about half of the last one.
private let reading = DispatchQueue(label: "reading", qos: .userInitiated)
/// Pictures and the words in them take longer: pointing doesn't wait for them.
private let looking = DispatchQueue(label: "looking", qos: .userInitiated)
/// Telling things apart, and finding them again, looks through a whole window: beside the rest, so pointing goes on.
private let finding = DispatchQueue(label: "finding", qos: .userInitiated)

/// {op:"person"}: which app they're in, and for how long they haven't touched the mouse or the keyboard. Only real
/// input counts, not what bubble-hands sends an app; never what it was.
func person(_ rules: Rules) -> [String: Any] {
  let kinds: [CGEventType] = [.leftMouseDown, .rightMouseDown, .otherMouseDown, .mouseMoved, .leftMouseDragged, .rightMouseDragged, .scrollWheel, .keyDown, .flagsChanged]
  let idle = kinds.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.filter { $0.isFinite && $0 >= 0 }.min() ?? 86_400
  var d: [String: Any] = ["idle": (min(idle, 86_400) * 100).rounded() / 100]
  if let a = activeApp(rules) {
    var front: [String: Any] = ["app": a.bundleIdentifier ?? "", "pid": Int(a.processIdentifier)]
    if let w = windowIn(a.processIdentifier, onScreen(rules))?.win { front["window"] = Int(w.id) }
    d["front"] = front
  }
  return d
}

func status() -> [String: Any] {
  ["accessibility": mayLook(), "screen": CGPreflightScreenCaptureAccess(), "keys": CGPreflightListenEventAccess(), "reading": wordsReady() ? "accurate" : "fast"]
}

private func absent(_ v: Any?) -> Bool { v == nil || v is NSNull }
/// A window's number.
private func number(_ v: Any?) -> CGWindowID? { (v as? NSNumber).flatMap { UInt32(exactly: $0.doubleValue) } }

private func surface(_ r: [String: Any]) throws -> Surface {
  guard let s = Surface(r["surface"]) else { throw fail("Say what to watch: a display or a window.", "bad") }
  return s
}

private func handle(_ r: [String: Any], _ op: String, _ rules: Rules) throws -> [String: Any] {
  switch op {
  case "windows": return windowList(rules)
  case "private":
    let window = number(r["window"])
    guard let app = r["app"] as? String, !app.isEmpty, absent(r["window"]) || window != nil else { throw fail("Say which app, and which window if one.", "bad") }
    return ["private": privacy(of: app, window: window, rules)]
  case "at":
    guard let x = sane(r["x"]), let y = sane(r["y"]) else { throw fail("Say where: x and y.", "bad") }
    return try thing(at: CGPoint(x: x, y: y), up: max(0, min(40, (r["up"] as? NSNumber)?.intValue ?? 0)), rules)
  case "region":
    guard let rect = sane(rect: r["rect"]) else { throw fail("Say which part of the screen.", "bad") }
    return try region(rect, window: (r["window"] as? NSNumber)?.uint32Value, rules)
  case "text":
    let window = number(r["window"]), app = r["app"] as? String
    guard absent(r["window"]) || window != nil, absent(r["app"]) || app?.isEmpty == false else { throw fail("Say which window or app, or neither.", "bad") }
    return try selectedText(rules, window: window, app: app)
  case "know":
    guard let window = number(r["window"]) else { throw fail("Say which window.", "bad") }
    if let rect = sane(rect: r["rect"]) { return try know(rect, in: window, rules) }
    guard let x = sane(r["x"]), let y = sane(r["y"]) else { throw fail("Say where: x and y, or a rect.", "bad") }
    return try know(at: CGPoint(x: x, y: y), up: max(0, min(40, (r["up"] as? NSNumber)?.intValue ?? 0)), in: window, rules)
  case "find":
    let asked = r["things"] as? [Any] ?? [], things = asked.compactMap(Known.init)
    guard let window = number(r["window"]), (1...2).contains(asked.count), things.count == asked.count else { throw fail("Say which window, and what to find in it.", "bad") }
    return try find(things, in: window, rules)
  case "follow":
    let asked = r["windows"] as? [Any], windows = (asked ?? []).compactMap(number)
    guard let asked, asked.count <= 50, windows.count == asked.count else { throw fail("Say which windows.", "bad") }
    try following.follow(windows, rules)
    return [:]
  case "picture": return try picture(try Shot(r, rules), rules)
  case "read": return try readWords(try Shot(r, rules), rules)
  default: throw fail("Bubble AI doesn't know how to \"\(short(op, 30))\".", "bad")
  }
}

private func answer(_ id: Int, _ body: () throws -> [String: Any]) {
  var d: [String: Any]
  do { d = try body(); d["ok"] = true } catch let p as Problem { d = ["ok": false, "error": p.text, "code": p.code] } catch { d = ["ok": false, "error": "Something went wrong on this Mac.", "code": "failed"] }
  d["id"] = id
  say(d)
}

private func take(_ line: String) {
  guard let data = line.data(using: .utf8), let r = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let id = (r["id"] as? NSNumber)?.intValue else { return }
  let op = r["op"] as? String ?? ""
  // read here, in the order they came: a request after `rules` never runs without them
  if op == "rules" { let new = Rules(r); rules.with { $0 = new }; answer(id) { [:] }; return }
  if op == "status" { answer(id) { status() }; return }
  guard let now = rules.now else { answer(id) { throw fail("Bubble AI hasn't said yet what's private.", "no-rules") }; return }
  // `private` and `asks` read nothing on the screen; the rest here only end something
  let ends = op == "follow" && (r["windows"] as? [Any])?.isEmpty == true
  if locked.now, !ends, !["private", "asks", "unwatch", "unrecord"].contains(op) { answer(id) { throw fail("This Mac is locked.", "locked") }; return }
  switch op {
  // it may have to ask an app about a sheet: beside the rest, so neither waits for the other
  case "person": DispatchQueue.global(qos: .userInitiated).async { answer(id) { person(now) } }
  // these live on the main loop, where macOS says what happens
  case "watch": DispatchQueue.main.async { answer(id) { try watching.start(surface(r)); return [:] } }
  case "unwatch": DispatchQueue.main.async { answer(id) { watching.stop(); return [:] } }
  case "record": DispatchQueue.main.async { answer(id) { try recording.start(surface(r)) } }
  case "unrecord": DispatchQueue.main.async { recording.stop { answer(id) { [:] } } }
  // macOS takes a service's provider on the main thread
  case "asks":
    DispatchQueue.main.async {
      answer(id) {
        guard let name = r["name"] as? String, !name.isEmpty, name.count <= 200 else { throw fail("Say under which name.", "bad") }
        asking.serve(name)
        return [:]
      }
    }
  case "know", "find": finding.async { answer(id) { try handle(r, op, now) } }
  case "picture", "read": looking.async { answer(id) { try handle(r, op, now) } }
  default: reading.async { answer(id) { try handle(r, op, now) } }
  }
}

// the window server has to know this program before it gives pictures; it has no window and no Dock icon
NSApplication.shared.setActivationPolicy(.prohibited)
// no question to any app takes longer than this
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), askSeconds)
NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main) { n in
  if let a = n.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { apps.forget(a.processIdentifier) }
}
for (name, on) in [("com.apple.screenIsLocked", true), ("com.apple.screenIsUnlocked", false)] {
  DistributedNotificationCenter.default().addObserver(forName: NSNotification.Name(name), object: nil, queue: .main) { _ in lock(on || isLocked()) }
}
for (name, on) in [(NSWorkspace.sessionDidResignActiveNotification, true), (NSWorkspace.sessionDidBecomeActiveNotification, false)] {
  NSWorkspace.shared.notificationCenter.addObserver(forName: name, object: nil, queue: .main) { _ in lock(on || isLocked()) }
}
Thread.detachNewThread {
  while let line = readLine(strippingNewline: true) { autoreleasepool { take(line) } }
  exit(0)
}
RunLoop.main.run()
