import Foundation

// How a task stands, what the server refused, and whether it can be tried from here: apps/web/src/taught/
// status.ts, problems.ts, the line of TaughtCard.tsx and what tryTask.ts decides.
// No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** One quiet line about a task. */
struct TaughtLine: Equatable, Sendable {
  enum Tone: Sendable { case ok, bad }
  var text: String
  var tone: Tone? = nil
}

/** What the page's words and buttons come from: how the task stands, never worked out twice in different ways. */
enum TaughtStatus {
  /** What runs: renaming it or what you'd say doesn't change that (the server's own rule for what a try counts for). */
  private static func behaviour(_ plan: TaskPlan) -> TaskPlan {
    var p = plan
    p.name = ""; p.description = ""; p.says = []; p.extra = [:]
    for i in p.steps.indices { p.steps[i].from = [] }
    return p
  }

  /** Do the changes not on the server yet leave a try's results standing? */
  static func sameRuns(_ task: TaughtTask, _ draft: TaskPlan?) -> Bool {
    guard let draft, let plan = task.plan else { return true }
    return behaviour(draft) == behaviour(plan)
  }

  private static func capital(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }

  /** Beside the name: "Not tried yet", "Worked today 2:14 PM", "Didn't work". nil while it's being tried. */
  static func head(_ task: TaughtTask, _ draft: TaskPlan?, now: Date = Date(), clock: TaughtDates.Clock = .auto) -> TaughtLine? {
    if task.trying != nil { return nil }
    if sameRuns(task, draft), let tried = task.tried {
      if !tried.ok { return TaughtLine(text: "Didn't work", tone: .bad) }
      let steps = (draft ?? task.plan)?.steps ?? []
      let passed = steps.filter { s in tried.steps.contains { $0.id == s.id && $0.ok } }
      let when = TaughtDates.when(tried.at, now: now, clock: clock)
      // a step or two tried isn't the whole task working
      if task.lastTry?.step?.isEmpty == false && passed.count < steps.count {
        let text = passed.count == 1 ? "Step \((steps.firstIndex { $0.id == passed[0].id } ?? 0) + 1) worked \(when)" : "\(passed.count) of \(steps.count) steps worked"
        return TaughtLine(text: text, tone: .ok)
      }
      return TaughtLine(text: "Worked \(when)", tone: .ok)
    }
    return TaughtLine(text: task.tried != nil || task.lastTry != nil ? "Changed since it was tried" : "Not tried yet")
  }

  /** A tick or a reason for each step, from the last try of the plan as it is. */
  static func stepResults(_ task: TaughtTask, _ draft: TaskPlan?) -> [String: TaughtTask.Tried.Step] {
    guard let tried = task.tried, sameRuns(task, draft), task.trying == nil else { return [:] }
    return Dictionary(tried.steps.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
  }

  /**
   * What the last try said went wrong with the whole. The server keeps each step's newest result across
   * tries, so a failed step from before doesn't mean this one blamed it: only its own reason repeats it.
   */
  static func wholeNote(_ task: TaughtTask, _ draft: TaskPlan?) -> String? {
    guard task.trying == nil, let tried = task.tried, !tried.ok, sameRuns(task, draft), let last = task.lastTry, last.status == "failed" else { return nil }
    let blamed = tried.steps.filter { !$0.ok }
    if let note = last.note, !note.isEmpty { return blamed.contains { $0.why == note } ? nil : note }
    return blamed.isEmpty ? "It didn't work." : nil
  }

  /** Didn't the last try pass? Then it can't run by itself until one does. */
  static func lastTryFailed(_ task: TaughtTask) -> Bool { task.tried.map { !$0.ok } ?? (task.lastTry?.status == "failed") }

  /** Why a schedule can't be turned on, in a few words. */
  static func scheduleBlock(_ task: TaughtTask, _ plan: TaskPlan) -> String? {
    if plan.runs == "mine" { return "Runs on your Mac with you, so it can't run by itself" }
    return lastTryFailed(task) ? "Last try didn't work" : nil
  }

  /** The schedule's "Last try" row: "Today 2:14 PM, worked". */
  static func lastTryWords(_ task: TaughtTask, _ draft: TaskPlan?, now: Date = Date(), clock: TaughtDates.Clock = .auto) -> TaughtLine {
    if let tried = task.tried, sameRuns(task, draft) {
      return TaughtLine(text: "\(capital(TaughtDates.when(tried.at, now: now, clock: clock))), \(tried.ok ? "worked" : "didn't work")", tone: tried.ok ? .ok : .bad)
    }
    if let last = task.lastTry, last.status == "failed" { return TaughtLine(text: "\(capital(TaughtDates.when(last.at, now: now, clock: clock))), didn't work", tone: .bad) }
    return TaughtLine(text: task.tried != nil || task.lastTry != nil ? "Changed since it was tried" : "Not tried yet")
  }

  /** Save says "Saved" when there's nothing new to make a version of. */
  static func nothingToSave(_ task: TaughtTask, _ draft: TaskPlan?) -> Bool { task.version > 0 && !task.changed && draft == nil }

  /** The schedule runs a version older than what's on the page now. */
  static func olderRuns(_ task: TaughtTask, _ draft: TaskPlan?) -> Bool {
    guard let s = task.schedule, s.enabled, let version = s.version else { return false }
    return version < task.version || task.changed || draft != nil
  }

  /** How a task stands, in the one quiet line under its name: what it's waiting for, or how the last go went. */
  static func standing(_ task: TaughtTask, now: Date = Date(), clock: TaughtDates.Clock = .auto) -> TaughtLine {
    if task.writing { return TaughtLine(text: "Writing it up") }
    if task.plan == nil { return task.stopped?.isEmpty == false ? TaughtLine(text: "Couldn't write it up", tone: .bad) : TaughtLine(text: "Writing it up") }
    if let trying = task.trying { return TaughtLine(text: trying.status == "waiting" ? "Waiting for you to start it" : "Trying it now") }
    let head = head(task, nil, now: now, clock: clock)!
    if head.tone == .bad {
      // what the last try said, else the step it blamed
      let note = task.lastTry?.status == "failed" ? task.lastTry?.note : nil
      let why = [note, task.tried?.steps.first { !$0.ok && $0.why?.isEmpty == false }?.why].compactMap { $0 }.first { !$0.isEmpty }
      return TaughtLine(text: why.map { "Didn't work: \($0)" } ?? "Didn't work", tone: .bad)
    }
    if let s = task.schedule, s.enabled { return TaughtLine(text: TaughtSchedule.words(s.schedule, clock: clock)) }
    if task.tried != nil || task.lastTry != nil { return head }
    return TaughtLine(text: task.status == "saved" ? "Not tried yet" : "Ready to read")
  }
}

/** A refusal, said about the step or the pill it's about, so the page can show it there. */
struct TaughtProblem: Equatable, Sendable {
  var text: String
  var stepId: String? = nil
  var inputKey: String? = nil
}

extension TaughtProblem {
  private static let blank = Pattern(#"\{\{\s*([^{}]*?)\s*\}\}"#)
  private static func and(_ list: [String]) -> String { list.count < 2 ? (list.first ?? "") : "\(list.dropLast().joined(separator: ", ")) or \(list.last!)" }

  /** "Nothing says what (Location) is": for blanks nothing fills. */
  static func unfilled(_ keys: [String], _ plan: TaskPlan?) -> TaughtProblem {
    let names = keys.map { key in let n = TaughtPlanEdit.nameOfKey(key); return "(\(n.isEmpty ? "something" : n))" }
    let many = names.count > 1
    let step = plan?.steps.first { s in
      [s.say, s.when ?? "", s.check ?? "", s.instead ?? ""].contains { TaughtPlanEdit.pieces($0, []).contains { if case .pill(keys.first, _, _) = $0 { true } else { false } } }
    }
    return TaughtProblem(text: "Nothing says what \(and(names)) \(many ? "are" : "is"). Add \(many ? "them" : "it") above, or take \(many ? "them" : "it") out.", stepId: step?.id)
  }

  private static let fields = ["say": "its words", "when": "only if", "check": "how to tell it worked", "instead": "the faster way"]
  private static let nothing = Pattern("^Nothing fills in ")
  private static let labels = [Pattern("^(.*?) under what changes each time "), Pattern("^(.*?) is a choice:"), Pattern("^(.*?)'s usual value has to be ")]
  private static let stepNumber = Pattern(#"^Step ([0-9]+)\b"#)
  private static let stepField = Pattern(#"^Step ([0-9]+), ([A-Za-z_]+):"#)
  private static let name = Pattern("^name:")

  /**
   * What the server said, in the page's words: keys and {{ }} never reach a person, and it's pinned to the
   * step or the thing it names when it names one.
   */
  static func from(_ message: String, _ plan: TaskPlan?) -> TaughtProblem {
    if nothing.isIn(message) { return unfilled(blank.found(in: message).map(\.group), plan) }
    let label = labels.lazy.compactMap { $0.groups(message)?[1] }.first
    let input = label.flatMap { l in plan?.inputs.first { $0.label == l } }
    var inStep: PlanStep?
    if let n = stepNumber.groups(message)?[1].flatMap({ Int($0) }), let plan, plan.steps.indices.contains(n - 1) { inStep = plan.steps[n - 1] }
    var text = message
    for m in blank.found(in: text).reversed() {
      text.replaceSubrange(m.range, with: "(\(plan?.inputs.first { $0.key == m.group }?.label ?? TaughtPlanEdit.nameOfKey(m.group)))")
    }
    if let g = stepField.groups(text), let field = fields[g[2]!], let range = text.range(of: g[0]!) { text.replaceSubrange(range, with: "Step \(g[1]!), \(field):") }
    text = name.replace(in: text, with: "The name")
    if input != nil, let range = text.range(of: " under what changes each time") { text.removeSubrange(range) }
    return TaughtProblem(text: text, stepId: inStep?.id, inputKey: input?.key)
  }
}

/**
 * "Try it all" and "Try this step" from a phone. A task on their own Mac starts with their live session
 * there, so it can't be tried from here: it can be read and changed.
 */
enum TaughtTry {
  static let onMac = "Open the Bubble AI app on your Mac to try this one"
  static let againOnMac = "Open the Bubble AI app on your Mac to show a task there."
  static let notKept = "Your last change isn't kept yet. Put it right, then try."

  /** Why it can't be tried from here. */
  static func blocked(_ plan: TaskPlan) -> String? { plan.runs == "mine" ? onMac : nil }

  /** A step can't be shown again from here: it was shown on their Mac, or the task works there. */
  static func againBlocked(_ task: TaughtTask, _ plan: TaskPlan) -> String? { plan.runs == "mine" || task.recording.on.kind == "mine" ? againOnMac : nil }

  /** Asked first only when something changes each time. */
  static func asksFirst(_ plan: TaskPlan) -> Bool { !plan.inputs.isEmpty }

  /** What a try is given: only what was typed or changed (the rest is each thing's usual value). */
  static func values(_ inputs: [PlanInput], _ typed: [String: String]) -> [String: String] {
    var out: [String: String] = [:]
    for i in inputs {
      let v = (typed[i.key] ?? "").trimmed
      if !v.isEmpty && v != i.usual?.trimmed { out[i.key] = v }
    }
    return out
  }

  /** Something with no usual value and nothing shown to fall back on has to be given. */
  static func ready(_ inputs: [PlanInput], _ typed: [String: String]) -> Bool {
    inputs.allSatisfy { i in [i.usual, i.example, typed[i.key]].contains { $0?.trimmed.isEmpty == false } }
  }
}
