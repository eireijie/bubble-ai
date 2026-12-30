import Foundation

// What the recorder keeps (screen pixels, the older kinds of step) as the recording every task is made
// from: steps on the things they were done to, typing into one box as one step, places as fractions of
// the screen. apps/web/src/taught/fromComputer.ts, kept in step with it (and with the server's
// taught-clean.ts). No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** A finished recording and the pictures still to upload, by step id. */
struct TaughtRecorded: Equatable, Sendable {
  var recording: Recording
  var pictures: [String: Data]
}

/** One step of a plan shown once more (Record again), instead of a new task. */
struct TaughtAgain: Equatable, Sendable {
  var taskId: String
  var stepId: String
}

enum TaughtFromRecorder {
  /** AltGr on a keyboard: "ctrl+alt+@" is a character typed, not a shortcut. */
  private static let typedKey = Pattern(#"(^|\+)alt\+.$"#, .caseInsensitive)
  private static let movesOn = Pattern(#"^(shift\+)?(tab|enter)$"#, .caseInsensitive)

  /** No longer than `max` (as the server counts), and never half a character. */
  private static func cut(_ s: String, _ max: Int) -> String {
    if s.utf16.count <= max { return s }
    var out = String.UnicodeScalarView(), count = 0
    for scalar in s.unicodeScalars {
      count += scalar.value > 0xFFFF ? 2 : 1
      if count > max { break }
      out.append(scalar)
    }
    return String(out)
  }
  private static func seen(_ s: String?, _ max: Int) -> String? { s.map { cut($0.trimmed, max) } }

  private static func parsed(_ t: TaughtTarget?) -> TaughtTarget? {
    guard var t else { return nil }
    t.app = seen(t.app, 120); t.window = seen(t.window, 300); t.role = seen(t.role, 60); t.name = seen(t.name, 300); t.selector = seen(t.selector, 300)
    t.url = ScreenPick.address(t.url)
    t.path = t.path.map { $0.prefix(12).compactMap { seen($0, 120) } }
    t.part = t.part.map { ScreenRect(x: min(1, max(0, $0.x)), y: min(1, max(0, $0.y)), width: min(1, max(0, $0.width)), height: min(1, max(0, $0.height))) }
    return t
  }

  /** Cleaned the way the server will: what a private step was told goes. */
  private static func parsed(_ s: TaughtStep) -> TaughtStep {
    var s = s
    s.on = parsed(s.on)
    s.to = parsed(s.to)
    s.text = seen(s.text, 4000)
    s.keys = seen(s.keys, 60)
    return s.cleaned
  }

  private static func target(_ screen: ScreenSize?, _ e: PageElement?, _ x: Double?, _ y: Double?) -> TaughtTarget? {
    var t = TaughtTarget()
    if let e {
      t.url = ScreenPick.address(e.url)
      t.role = e.role
      t.window = e.title
      t.selector = e.selector
      t.path = e.path.map { Array($0.prefix(12)) }
      // an older device names a box after what's in it when nothing else names it: a private one keeps only a label
      if !e.name.isEmpty && (e.secret == true || !PrivateWords.namesSecret("\(e.selector ?? "") \(e.role)") || PrivateWords.namesSecret(e.name)) { t.name = e.name }
    }
    if let screen, let x, let y { t.part = ScreenRect(x: min(1, x / screen.width), y: min(1, y / screen.height), width: 0, height: 0) }
    return t == TaughtTarget() ? nil : t
  }

  /** The steps, and their pictures by step id. */
  static func steps(_ steps: [TeachStep], screen: ScreenSize?) -> (steps: [TaughtStep], pictures: [String: Data]) {
    var out: [TaughtStep] = []
    var pictures: [String: Data] = [:]
    /** the box last clicked, while typing still goes to it */
    var box: (on: TaughtTarget?, secret: Bool)?
    for (i, s) in steps.enumerated() {
      let id = "s\(i + 1)"
      let on = target(screen, s.element, s.x, s.y)
      func add(_ kind: TaughtStep.Kind, _ change: (inout TaughtStep) -> Void) {
        var step = TaughtStep(id: id, at: s.at, kind: kind)
        change(&step)
        if s.important { step.important = true }
        out.append(step)
        if let picture = s.picture, !picture.isEmpty { pictures[id] = picture }
      }
      let typing = out.last?.kind == .fill
      if s.kind == .type || (s.kind == .key && typing && typedKey.isIn(s.keys ?? "")) {
        let more = s.kind == .type ? (s.text ?? "") : (s.keys?.last).map(String.init) ?? ""
        let secret = s.secret || s.element?.secret == true || box?.secret == true
        if typing, let last = out.indices.last, !(s.element != nil && out[last].on != nil && on?.name != out[last].on?.name) {
          out[last].text = (out[last].text ?? "") + more
          if secret { out[last].secret = true }
          if s.important { out[last].important = true }
        } else {
          add(.fill) { $0.text = more; $0.on = on ?? box?.on; if secret { $0.secret = true } }
        }
      } else if s.kind == .key && s.keys == "Backspace" && typing {
        var text = out[out.count - 1].text ?? ""
        if !text.isEmpty { text.unicodeScalars.removeLast() }
        out[out.count - 1].text = text
      } else if s.kind == .key {
        add(.key) { $0.keys = s.keys }
        // Tab and Enter move on to a box nobody looked at
        if movesOn.isIn(s.keys ?? "") { box = nil }
      } else if s.kind == .note || s.kind == .say {
        add(s.kind == .note ? .note : .say) { if s.secret { $0.secret = true } else { $0.text = s.text } }
      } else if s.kind == .drag {
        let to = target(screen, nil, s.toX, s.toY)
        add(.drag) { $0.on = on; $0.to = to }
      } else if s.kind == .scroll {
        add(.scroll) { $0.direction = s.direction; $0.on = on }
      } else if let kind = TaughtStep.Kind(rawValue: s.kind.rawValue) {
        add(kind) { $0.on = on }
        box = s.element.map { (on, $0.secret == true) }
      }
    }
    let clean = out.map(parsed)
    for s in clean where s.secret == true { pictures[s.id] = nil }
    return (clean, pictures)
  }

  /** A finished recording on an agent's computer: what sending takes. */
  static func recording(computerId: String, result: TeachResult, durationMs: Double) -> TaughtRecorded {
    let made = steps(result.steps, screen: result.screen)
    let on = Recording.On(kind: "computer", computerId: computerId)
    return TaughtRecorded(recording: Recording(name: "", on: on, steps: made.steps, durationMs: max(0, durationMs.rounded())), pictures: made.pictures)
  }

  /** The last step, for the bar: as it would be kept, in the words a task's steps are said in. */
  static func barStep(_ step: TeachStep) -> TaughtStep? {
    var step = step
    step.picture = nil
    return steps([step], screen: nil).steps.first
  }
}
