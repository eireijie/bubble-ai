// A recording's steps, by what was done rather than by event: two clicks are a double click, a long scroll is
// one step, going to another app comes before what was clicked there. Plain logic: record.swift says what
// happened, and check/logic.swift tries it without a screen. Steps are core's TaughtStepShape, without ids.
import CoreGraphics
import Foundation

struct Target: Equatable {
  var app: String?, window: String?, url: String?, role: String?, name: String?
  var path: [String] = []
  /// where it was, as fractions of what is recorded, for the small picture beside the step. For a private box too: where
  /// it is says nothing about what's in it.
  var part: CGRect?

  var json: [String: Any] {
    var d: [String: Any] = [:]
    for (k, v) in [("app", app), ("window", window), ("url", url), ("role", role), ("name", name)] { if let v, !v.isEmpty { d[k] = v } }
    if !path.isEmpty { d["path"] = path }
    if let p = part { d["part"] = ["x": Double(p.minX), "y": Double(p.minY), "width": Double(p.width), "height": Double(p.height)] }
    return d
  }
}

struct Step: Equatable {
  /// ms since the recording began
  var at: Int
  var kind: String
  var on: Target?, to: Target?
  var text: String?, keys: String?, direction: String?, after: String?
  var secret = false

  var json: [String: Any] {
    var d: [String: Any] = ["at": max(0, at), "kind": kind]
    if let on, !on.json.isEmpty { d["on"] = on.json }
    if let to, !to.json.isEmpty { d["to"] = to.json }
    // a secret box: that it was filled in, and nothing else
    if secret { d["secret"] = true; return d }
    for (k, v) in [("text", text), ("keys", keys), ("direction", direction), ("after", after)] { if let v { d[k] = v } }
    return d
  }
}

final class Steps {
  private let tell: (Step) -> Void
  /// one step waits for what may still change it: a click for its second, a scroll for its end
  private(set) var held: Step?
  private var heldUntil = 0
  private var travelled: CGFloat = 0
  private var last: Step?
  /// an app that came forward, until one of its windows is seen on what's recorded
  private var coming: (app: String, pid: Int32, opened: Bool, at: Int)?

  init(_ tell: @escaping (Step) -> Void) { self.tell = tell }

  private func out(_ s: Step) { last = s; tell(s) }
  /// A scroll too short to have gone anywhere isn't one.
  func flush() {
    guard let h = held else { return }
    held = nil
    if h.kind != "scroll" || travelled >= 12 { out(h) }
  }
  /// Lets go of what has waited long enough. Says when to come back, if something still waits.
  func tick(_ now: Int) -> Int? {
    if held != nil, now >= heldUntil { flush() }
    return held == nil ? nil : heldUntil
  }

  func click(_ on: Target, at: Int, count: Int, right: Bool = false, wait: Int = 500) {
    if !right, count == 2, let h = held, h.kind == "click", h.on == on { held?.kind = "double_click"; heldUntil = at + wait; return }
    // the third click of three picks a paragraph: still the same double click
    if !right, count > 2, let h = held ?? last, h.kind == "double_click", h.on == on { return }
    flush()
    let s = Step(at: at, kind: right ? "right_click" : "click", on: on)
    if right { out(s) } else { held = s; heldUntil = at + wait }
  }
  /// What the click just made changed: "it is on".
  func after(_ words: String, clicked at: Int) { if held?.at == at { held?.after = words } }

  func drag(_ on: Target, to: Target, at: Int) { flush(); out(Step(at: at, kind: "drag", on: on, to: to)) }

  func scroll(_ on: Target, dx: CGFloat, dy: CGFloat, at: Int) {
    guard dx != 0 || dy != 0 else { return }
    // a wheel's up is positive, whichever way its person set it to feel
    let way = abs(dy) >= abs(dx) ? (dy > 0 ? "up" : "down") : (dx > 0 ? "left" : "right")
    let far = max(abs(dx), abs(dy))
    // a finger drifts, and a page bounces back at its end: too little to be a scroll of its own
    if let h = held, h.kind == "scroll", h.on == on, h.direction == way || far < 4 {
      if h.direction == way { travelled += far }
      heldUntil = at + 1200
      return
    }
    flush()
    held = Step(at: at, kind: "scroll", on: on, direction: way)
    travelled = far
    heldUntil = at + 1200
  }

  func key(_ keys: String, on: Target?, at: Int) {
    // an arrow held down, or pressed over and over to get somewhere: once
    if held == nil, let l = last, l.kind == "key", l.keys == keys, keys != "enter", !keys.contains("+") { return }
    flush()
    out(Step(at: at, kind: "key", on: on, keys: keys))
  }
  func fill(_ on: Target, _ text: String?, secret: Bool, at: Int) {
    flush()
    out(Step(at: at, kind: "fill", on: on, text: secret ? nil : text, secret: secret))
  }
  /// Another app came forward. That's only told once a window of it is on what's recorded (`here`): on another screen,
  /// not even its name is. One that just opened has no window yet, and one they leave first was never here.
  func came(_ app: String, pid: Int32, opened: Bool, at: Int) { coming = (app, pid, opened, at) }
  /// They went to something that isn't told of at all.
  func wentElsewhere() { coming = nil }
  /// The window they're using now, seen on what's recorded.
  func here(_ pid: Int32) {
    guard let c = coming, c.pid == pid else { return }
    coming = nil
    switched(c.app, opened: c.opened, at: c.at)
  }
  /// Another app came to the front. A click there, or on it in the Dock, is how they got there.
  func switched(_ app: String, opened: Bool, at: Int) {
    let kind = opened ? "open" : "switch"
    if held == nil, let l = last, l.kind == kind, l.on?.app == app { return }
    var there: Step?
    let until = heldUntil
    if let h = held, h.kind == "click" || h.kind == "double_click" {
      if h.on?.role == "Dock item" { held = nil } else if h.on?.app == app { there = h; held = nil }
    }
    flush()
    out(Step(at: there?.at ?? at, kind: kind, on: Target(app: app), text: opened ? app : nil))
    if let there { held = there; heldUntil = until }
  }
  /// A page opened: by a click, an address, or by itself.
  func page(_ url: String, on: Target, at: Int) {
    flush()
    if let l = last, l.kind == "open", l.text == url { return }
    out(Step(at: at, kind: "open", on: on, text: url))
  }
}

/// The part of a text that wasn't there before.
func changedPart(from was: String, to now: String) -> String {
  let a = Array(was), b = Array(now)
  var i = 0, j = 0
  while i < a.count, i < b.count, a[i] == b[i] { i += 1 }
  while j < a.count - i, j < b.count - i, a[a.count - 1 - j] == b[b.count - 1 - j] { j += 1 }
  return String(b[i..<(b.count - j)])
}
/// No longer than `limit` as JavaScript counts, and never half a character.
func cut(_ s: String, _ limit: Int) -> String {
  if s.utf16.count <= limit { return s }
  var used = 0
  return String(s.prefix { used += $0.utf16.count; return used <= limit })
}
/// What a box said once it was left, short enough to keep. Of a long text, only the part that changed.
func changedText(from was: String, to now: String, limit: Int = 4000) -> String {
  now.utf16.count <= limit ? now : cut(changedPart(from: was, to: now), limit)
}

/// The modifiers and one key, in the order bubble-hands reads them: cmd+shift+s.
func chord(cmd: Bool, ctrl: Bool, alt: Bool, shift: Bool, _ key: String) -> String {
  ([cmd ? "cmd" : nil, ctrl ? "ctrl" : nil, alt ? "alt" : nil, shift ? "shift" : nil].compactMap { $0 } + [key]).joined(separator: "+")
}
