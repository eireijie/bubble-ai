import SwiftUI

// What the taught screens decide, apart from how they draw it: apps/web/src/taught/PlanView.tsx,
// StepList.tsx, StepRow.tsx, Changes.tsx, EndCard.tsx, ScheduleDialog.tsx, Shown.tsx, TaughtCard.tsx,
// TaughtList.tsx and pictureCrop.ts.

enum TaughtViewRules {
  // MARK: the quiet lines about the whole task

  struct Note: Equatable, Identifiable {
    enum Action: Equatable { case openChat, writeAgain, lookOver }
    var text: String
    var bad = false
    /** the agent's bubble beside it: it's at work */
    var face = false
    var actions: [Action] = []
    var id: String { text }
  }

  /** In the web page's order. `said`: what the last thing they pressed answered. */
  static func notes(_ task: TaughtTask, draft: TaskPlan?, refused: TaughtProblem?, unsent: Bool, said: String?, agentName: String) -> [Note] {
    var out: [Note] = []
    let plan = draft ?? task.plan
    if task.writing { out.append(Note(text: "\(agentName) is writing it up again", face: true, actions: [.openChat])) }
    if let stopped = task.stopped, !stopped.isEmpty, !task.writing { out.append(Note(text: stopped, bad: true, actions: [.writeAgain, .openChat])) }
    if let refused, refused.stepId == nil, refused.inputKey == nil { out.append(Note(text: refused.text, bad: true)) }
    if unsent { out.append(Note(text: "Not saved yet. Trying again.")) }
    if let said { out.append(Note(text: said, bad: true)) }
    if let trying = task.trying, trying.step?.isEmpty != false {
      out.append(Note(text: trying.status == "waiting" ? "Waiting for your message in the chat" : "\(agentName) is trying it", face: true, actions: [.openChat]))
    }
    if let whole = TaughtStatus.wholeNote(task, draft) { out.append(Note(text: "Didn't work: \(whole)", bad: true)) }
    if TaughtStatus.olderRuns(task, draft) { out.append(Note(text: "The schedule still runs the version from before your changes.", actions: [.lookOver])) }
    // a phone can't try one that works on their Mac, so it says where
    if let why = plan.flatMap(TaughtTry.blocked) { out.append(Note(text: why)) }
    return out
  }

  // MARK: steps

  enum Mark: Equatable { case ok, failed, working }

  struct Row: Equatable, Identifiable {
    var step: PlanStep
    var n: Int
    /** its check, when it shows here (the last step's has a row of its own) */
    var check: String?
    /** what it does on failing differs from the rest */
    var differs: Bool
    /** the recorded step whose picture it shows */
    var picture: TaughtStep?
    var mark: Mark?
    var why: String?
    var problem: String?
    /** another step is being tried */
    var dim: Bool
    var id: String { step.id }
  }

  static let ifItFails = ["ask": "ask me", "again": "try once more", "skip": "skip it", "stop": "stop the task"]
  static let fails = [("ask", "Ask me"), ("again", "Try once more"), ("skip", "Skip it"), ("stop", "Stop the task")]

  /** The recorded step whose picture a plan step shows: the last one it came from that has one. */
  static func pictureStep(_ step: PlanStep, _ recording: Recording) -> TaughtStep? {
    step.from.reversed().lazy.compactMap { id in recording.steps.first { $0.id == id && $0.imageFileId?.isEmpty == false } }.first
  }

  /** `local`: what this screen refused about a step; `refused`: what the server did. */
  static func rows(_ task: TaughtTask, plan: TaskPlan, draft: TaskPlan?, local: TaughtProblem?, refused: TaughtProblem?) -> [Row] {
    let results = TaughtStatus.stepResults(task, draft)
    let common = TaughtPlanEdit.commonOtherwise(plan)
    let busy = task.trying?.step.flatMap { $0.isEmpty ? nil : $0 }
    return plan.steps.enumerated().map { i, step in
      let result = results[step.id]
      return Row(
        step: step, n: i + 1,
        check: i == plan.steps.count - 1 ? nil : step.check.flatMap { $0.isEmpty ? nil : $0 },
        differs: step.otherwise != common,
        picture: pictureStep(step, task.recording),
        mark: busy == step.id ? .working : result.map { $0.ok ? .ok : .failed },
        why: result?.why,
        problem: local?.stepId == step.id ? local?.text : refused?.stepId == step.id ? refused?.text : nil,
        dim: busy != nil && busy != step.id)
    }
  }

  /** What a step's menu offers now. */
  struct StepCan: Equatable { var tryIt: Bool; var up: Bool; var down: Bool; var add: Bool; var leave: Bool }

  static func can(_ task: TaughtTask, _ plan: TaskPlan, _ index: Int) -> StepCan {
    StepCan(tryIt: plan.runs != "mine" && task.trying == nil, up: index > 0, down: index < plan.steps.count - 1, add: plan.steps.count < TaughtPlanEdit.mostSteps, leave: plan.steps.count > 1)
  }

  // MARK: changing words

  enum Field: String, Equatable { case say, when, check, instead }

  static func title(_ field: Field, step n: Int) -> String {
    switch field {
    case .say: "Words of step \(n)"
    case .when: "Only do step \(n) if"
    case .check: "How to tell step \(n) worked"
    case .instead: "A faster way to do step \(n)"
    }
  }

  static func placeholder(_ field: Field) -> String {
    switch field {
    case .say: "What to do"
    case .when: "there are more pages"
    case .check: "the total matches the page"
    case .instead: "use the till's own report"
    }
  }

  static func words(_ field: Field, _ step: PlanStep) -> String {
    switch field {
    case .say: step.say
    case .when: step.when ?? ""
    case .check: step.check ?? ""
    case .instead: step.instead ?? ""
    }
  }

  /** The plan with those words, or nil when they're what was there. Throws what's wrong with them. */
  static func finishEdit(_ base: TaskPlan, _ id: String, _ field: Field, _ text: String) throws -> TaskPlan? {
    guard let step = base.steps.first(where: { $0.id == id }), TaughtPlanEdit.tidy(text) != words(field, step) else { return nil }
    switch field {
    case .say: return try TaughtPlanEdit.setSay(base, id, text)
    case .when: return try TaughtPlanEdit.setCondition(base, id, .when, text)
    case .check: return try TaughtPlanEdit.setCondition(base, id, .check, text)
    case .instead: return try TaughtPlanEdit.setCondition(base, id, .instead, text)
    }
  }

  /** What the "Changes each time" sheet keeps. nil: a new one that was only opened. */
  static func keepInput(_ plan: TaskPlan, key: String?, label: String, usual: String) throws -> TaskPlan? {
    if let key { return try TaughtPlanEdit.updateInput(plan, key, .init(label: label, usual: usual)) }
    if TaughtPlanEdit.tidy(label).isEmpty && TaughtPlanEdit.tidy(usual).isEmpty { return nil }
    return try TaughtPlanEdit.addInput(plan, .init(label: label, kind: usual.trimmed.isEmpty ? "text" : TaughtPlanEdit.guessKind(usual), usual: usual)).plan
  }

  // MARK: the rest of what the agent follows

  enum Words: String, CaseIterable, Identifiable {
    case description, says, needs, logins, result
    var id: String { rawValue }
    var title: String {
      switch self {
      case .description: "What it's for"
      case .says: "You can say"
      case .needs: "Uses"
      case .logins: "Sign-ins"
      case .result: "At the end"
      }
    }
    /** one to a line */
    var isList: Bool { self == .says || self == .needs || self == .logins }
  }

  static func lines(_ words: Words, _ plan: TaskPlan) -> [String] {
    switch words {
    case .says: plan.says
    case .needs: plan.needs
    case .logins: plan.logins
    case .description, .result: []
    }
  }

  /** What its row reads; "" shows no row. A sentence keeps its {{blanks}}, for drawing as pills. */
  static func text(_ words: Words, _ plan: TaskPlan) -> String {
    switch words {
    case .description: plan.description
    case .result: plan.result
    case .says: plan.says.map { "“\($0)”" }.joined(separator: ", ")
    case .needs, .logins: lines(words, plan).joined(separator: ", ")
    }
  }

  static func keep(_ plan: TaskPlan, _ words: Words, _ text: String) throws -> TaskPlan {
    switch words {
    case .description: try TaughtPlanEdit.setText(plan, .description, text)
    case .result: try TaughtPlanEdit.setText(plan, .result, text)
    case .says: try TaughtPlanEdit.setList(plan, .says, text.components(separatedBy: "\n"))
    case .needs: try TaughtPlanEdit.setList(plan, .needs, text.components(separatedBy: "\n"))
    case .logins: try TaughtPlanEdit.setList(plan, .logins, text.components(separatedBy: "\n"))
    }
  }

  /** A step dragged elsewhere in the system's own reordering (`to` counts the list as it was). */
  static func moved(_ plan: TaskPlan, from: IndexSet, to: Int) -> TaskPlan {
    var next = plan
    next.steps.move(fromOffsets: from, toOffset: to)
    return next
  }

  // MARK: looking it over

  struct ScheduleButtons: Equatable {
    var turnOff: Bool
    /** false: only "Done", which closes */
    var notNow: Bool
    var main: String
    var enabled: Bool
  }

  static func scheduleButtons(_ task: TaughtTask, draft: TaskPlan?, plan: TaskPlan, cron: String, timezone: String, values: [String: String], busy: Bool) -> ScheduleButtons {
    let on = task.schedule?.enabled == true
    if on && !TaughtSchedule.differs(task, draft, plan, cron: cron, timezone: timezone, values: values) { return ScheduleButtons(turnOff: true, notNow: false, main: "Done", enabled: true) }
    return ScheduleButtons(turnOff: on, notNow: true, main: on ? "Update" : "Turn on", enabled: !busy && TaughtSchedule.ready(task, plan, values: values))
  }

  // MARK: what was recorded, before there's a plan

  struct Shown: Equatable, Identifiable {
    var id: String
    /** nil: left out */
    var n: Int?
    var words: String
    var sub: String?
    var step: TaughtStep
  }

  static func shown(_ recording: Recording) -> [Shown] {
    let mac = recording.on.kind == "mine"
    var n = 0
    return recording.steps.map { s in
      let left = s.left == true
      if !left { n += 1 }
      let place = TaughtWords.place(s)
      return Shown(id: s.id, n: left ? nil : n, words: TaughtWords.step(s, mac: mac), sub: left ? "Left out" : place.isEmpty ? nil : "in \(place)", step: s)
    }
  }

  // MARK: the card in a chat, and the list

  struct Card: Equatable {
    var title: String
    var line: TaughtLine?
    var opens: Bool
  }

  /** `name`: what the message called it, shown until the task is read (or for someone who may not see it). */
  static func card(_ task: TaughtTask?, hidden: Bool, failed: Bool, name: String, now: Date = Date(), clock: TaughtDates.Clock = .auto) -> Card {
    let title = [task?.plan?.name, task?.recording.name, name].compactMap { $0 }.first { !$0.isEmpty } ?? "New task"
    return Card(title: title, line: task.map { TaughtStatus.standing($0, now: now, clock: clock) }, opens: !hidden && (task != nil || failed))
  }

  static func name(_ task: TaughtTask) -> String { [task.plan?.name, task.recording.name].compactMap { $0 }.first { !$0.isEmpty } ?? "New task" }

  /** Nothing at all when teaching isn't added and there are none; guests never see them. */
  static func listShows(guest: Bool, teach: Bool, tasks: Int, unsent: Bool) -> Bool { !guest && (teach || tasks > 0 || unsent) }

  // MARK: a step's picture

  struct Crop: Equatable {
    /** the picture's size on screen, and where its top left corner goes in the box */
    var size: CGSize
    var origin: CGPoint
    /** where it was done, in the box; nil: it isn't known */
    var mark: CGPoint?
  }

  /**
   * The part of the picture round the thing done to (`part`, fractions of the picture), filled into a box,
   * with a little of what's round it. Without a part, the whole picture fitted inside. The mark sits towards
   * the thing's lower right, so it doesn't cover its words; a part that's only a point is marked right there.
   */
  static func crop(natural: CGSize, box: CGSize, part: ScreenRect?) -> Crop {
    let w = natural.width, h = natural.height
    func clamp(_ v: CGFloat, _ lo: CGFloat, _ hi: CGFloat) -> CGFloat { min(max(v, lo), hi) }
    guard let part else {
      let s = min(box.width / w, box.height / h)
      return Crop(size: CGSize(width: w * s, height: h * s), origin: CGPoint(x: (box.width - w * s) / 2, y: (box.height - h * s) / 2), mark: nil)
    }
    let shape = box.width / box.height
    // wide enough for the thing with a little round it, never so close that nothing round it shows
    var cw = clamp(max(part.width * w * 1.15, part.height * h * 1.15 * shape), w * 0.1, w)
    var ch = cw / shape
    if ch > h { ch = h; cw = h * shape }
    let x = clamp((part.x + part.width / 2) * w - cw / 2, 0, w - cw)
    let y = clamp((part.y + part.height / 2) * h - ch / 2, 0, h - ch)
    let s = box.width / cw
    let mark = CGPoint(x: clamp(((part.x + part.width * 0.82) * w - x) * s, 0, box.width), y: clamp(((part.y + part.height * 0.72) * h - y) * s, 0, box.height))
    return Crop(size: CGSize(width: w * s, height: h * s), origin: CGPoint(x: -x * s, y: -y * s), mark: mark)
  }
}
