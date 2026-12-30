import Foundation

// Every change a person makes to a plan, as pure functions: a new plan comes out, the old one is left
// alone, and the same plan comes back when nothing changed. What would break the plan's limits is
// refused in words for its person, never cut down quietly. apps/web/src/taught/planEdit.ts and
// editorText.ts, and core's unknownInputs. No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** A change that can't be made, said for its person. */
struct EditRefused: LocalizedError, Equatable {
  var message: String
  var errorDescription: String? { message }
}

/** A sentence as it's drawn: words, and the things that change each time (pills). `known`: something fills it. */
enum PlanPiece: Equatable, Sendable {
  case words(String)
  case pill(key: String, raw: String, known: Bool)
}

enum TaughtPlanEdit {
  static let mostSteps = 100, mostInputs = 20
  private static let mostName = 80, mostSay = 1000, mostNote = 300, mostLabel = 60, mostValue = 300

  private static func no(_ why: String) -> EditRefused { EditRefused(message: why) }
  /** as the server counts */
  private static func long(_ s: String) -> Int { s.utf16.count }
  private static func within(_ text: String, _ max: Int, _ what: String) throws -> String {
    if long(text) > max { throw no("\(what) can be up to \(max >= 1000 ? "\(max / 1000),\(String(format: "%03d", max % 1000))" : "\(max)") characters.") }
    return text
  }
  private static let spaces = Pattern(#"\s+"#)
  /** One line, as typed: line breaks, tabs and runs of spaces are one space. */
  static func tidy(_ text: String) -> String { spaces.replace(in: text, with: " ").trimmed }

  // MARK: sentences and their pills

  private static let blank = Pattern(#"\{\{\s*([^{}]*?)\s*\}\}"#)

  static func pieces(_ text: String, _ inputs: [PlanInput]) -> [PlanPiece] {
    let keys = Set(inputs.map(\.key))
    var out: [PlanPiece] = []
    var at = text.startIndex
    // "{{}}" names nothing: it's only what they typed
    for m in blank.found(in: text) where !m.group.isEmpty {
      if m.range.lowerBound > at { out.append(.words(String(text[at..<m.range.lowerBound]))) }
      out.append(.pill(key: m.group, raw: String(text[m.range]), known: keys.contains(m.group)))
      at = m.range.upperBound
    }
    if at < text.endIndex { out.append(.words(String(text[at...]))) }
    return out
  }

  /** Back to the words as stored: joining what `pieces` gave is the very same text. */
  static func joined(_ pieces: [PlanPiece]) -> String {
    pieces.map { switch $0 { case .words(let w): w; case .pill(_, let raw, _): raw } }.joined()
  }

  /** A blank nothing fills, named from what was in it: "month_end" is "Month end". */
  static func nameOfKey(_ key: String) -> String {
    let words = key.replacingOccurrences(of: "_", with: " ").trimmed
    return words.isEmpty ? key : words.prefix(1).uppercased() + words.dropFirst()
  }

  /** What a pill says: the usual value, else its name (it's asked each time). */
  static func valueWords(_ input: PlanInput) -> String {
    let usual = input.usual?.trimmed ?? ""
    return usual.isEmpty ? input.label : usual
  }

  static func pillWords(_ key: String, _ inputs: [PlanInput]) -> String {
    inputs.first { $0.key == key }.map(valueWords) ?? "(\(nameOfKey(key)))"
  }

  private static func shown(_ piece: PlanPiece, _ inputs: [PlanInput]) -> String {
    switch piece { case .words(let w): w; case .pill(let key, _, _): pillWords(key, inputs) }
  }

  /** The sentence as it reads, pills and all: for lists, the clipboard and VoiceOver. */
  static func readable(_ text: String, _ inputs: [PlanInput]) -> String { pieces(text, inputs).map { shown($0, inputs) }.joined() }

  /**
   * Where a selection in the sentence as it reads (`readable`, in UTF-16, as a text view counts) is in the
   * stored one. Inside a pill counts as before it at its start, else after it. nil: it isn't in the sentence.
   */
  static func storedRange(_ selection: NSRange, in text: String, inputs: [PlanInput]) -> Range<String.Index>? {
    let list = pieces(text, inputs)
    func stored(_ offset: Int) -> Int? {
      var at = 0, was = 0
      for piece in list {
        let now = long(shown(piece, inputs)), raw = long(joined([piece]))
        if offset <= at + now {
          if case .words = piece { return was + offset - at }
          return offset > at ? was + raw : was
        }
        at += now; was += raw
      }
      return offset == at ? was : nil
    }
    guard selection.location >= 0, let a = stored(selection.location), let b = stored(selection.location + selection.length) else { return nil }
    return Range(NSRange(location: a, length: b - a), in: text)
  }

  /** Blanks a plan uses that nothing would fill ("{{Date}}" when the input is "date" too), so a save can say which. */
  static func unknownInputs(_ plan: TaskPlan) -> [String] {
    let known = Set(plan.inputs.map(\.key))
    let texts = [plan.description, plan.result] + plan.steps.flatMap { [$0.say, $0.when ?? "", $0.check ?? "", $0.instead ?? ""] }
    var out: [String] = []
    for text in texts {
      for m in blank.found(in: text) where !known.contains(m.group) && !out.contains(m.group) { out.append(m.group) }
    }
    return out
  }

  /** Names of the blanks nothing fills, for saying which: ["Location"]. */
  static func unknownNames(_ plan: TaskPlan) -> [String] {
    unknownInputs(plan).map { let n = nameOfKey($0); return n.isEmpty ? "something" : n }
  }

  private static let keyShape = Pattern("^[a-z][a-z0-9_]{0,39}$")

  /**
   * Is it a plan the server takes: nothing too long or empty (core's TaskPlan)? A word this version doesn't
   * know (a newer kind of input, say) is the server's to judge.
   */
  static func isWhole(_ plan: TaskPlan) -> Bool {
    func fits(_ s: String?, _ max: Int, least: Int = 0) -> Bool { s.map { long($0.trimmed) >= least && long($0.trimmed) <= max } ?? true }
    func all(_ list: [String], _ most: Int, _ max: Int) -> Bool { list.count <= most && list.allSatisfy { fits($0, max) } }
    return fits(plan.name, mostName, least: 1) && fits(plan.description, 500) && all(plan.says, 12, 120)
      && plan.inputs.count <= mostInputs && plan.inputs.allSatisfy { i in
        keyShape.isIn(i.key) && fits(i.label, mostLabel, least: 1) && fits(i.example, mostValue) && fits(i.usual, mostValue) && all(i.choices ?? [], 50, 120)
      }
      && !plan.steps.isEmpty && plan.steps.count <= mostSteps && plan.steps.allSatisfy { s in
        !s.id.isEmpty && long(s.id) <= 60 && fits(s.say, mostSay, least: 1) && fits(s.when, mostNote) && fits(s.check, mostNote) && fits(s.instead, mostNote) && s.from.count <= 100
      }
      && fits(plan.result, 500) && all(plan.needs, 20, 120) && all(plan.logins, 20, 120)
  }

  // MARK: steps

  private static func with(_ plan: TaskPlan, step id: String, _ change: (inout PlanStep) -> Void) -> TaskPlan {
    var next = plan
    for i in next.steps.indices where next.steps[i].id == id { change(&next.steps[i]) }
    return next
  }

  static func rename(_ plan: TaskPlan, _ name: String) throws -> TaskPlan {
    let next = tidy(name)
    // emptied: the old name stays
    if next.isEmpty || next == plan.name { return plan }
    var out = plan
    out.name = try within(next, mostName, "A name")
    return out
  }

  static func setSay(_ plan: TaskPlan, _ id: String, _ text: String) throws -> TaskPlan {
    let say = tidy(text)
    if say.isEmpty { throw no("A step needs words. Leave it out instead.") }
    _ = try within(say, mostSay, "A step")
    return with(plan, step: id) { s in
      if s.say == say { return }
      // the faster way was written for the old words, and would go on doing what they no longer say
      s.instead = nil
      s.on = s.on.map { stillNamed($0, say) }
      s.say = say
    }
  }

  private static let notWords = Pattern(#"[^\p{L}\p{N}]+"#)
  private static func plain(_ s: String) -> String { " \(notWords.replace(in: s.lowercased(), with: " ").trimmed) " }

  /**
   * What the step was done to, as long as its new words still say it. The agent is told it in a line of its own
   * that no page shows, so one the words don't hold would quietly go against them ("Pick Priya", then the option
   * "Sam Lee" as what was there): only the place is kept. Kept rather than dropped, or the server would fill it in again.
   */
  private static func stillNamed(_ on: TaughtTarget, _ now: String) -> TaughtTarget {
    if let name = on.name, !name.isEmpty, plain(now).contains(plain(name)) { return on }
    return TaughtTarget(app: on.app, window: on.window, url: on.url)
  }

  /** "Only if…" (when), "How to tell it worked" (check) and the faster way (instead). */
  enum Condition: String, Sendable {
    case when, check, instead
    var words: String { switch self { case .when: "Only if"; case .check: "How to tell it worked"; case .instead: "The faster way" } }
    var path: WritableKeyPath<PlanStep, String?> & Sendable { switch self { case .when: \.when; case .check: \.check; case .instead: \.instead } }
  }

  /** Emptied, it's gone. */
  static func setCondition(_ plan: TaskPlan, _ id: String, _ field: Condition, _ text: String) throws -> TaskPlan {
    let value = try within(tidy(text), mostNote, field.words)
    return with(plan, step: id) { s in
      if (s[keyPath: field.path] ?? "") != value { s[keyPath: field.path] = value.isEmpty ? nil : value }
    }
  }

  static func setFinal(_ plan: TaskPlan, _ id: String, _ final: Bool) -> TaskPlan {
    with(plan, step: id) { s in
      if (s.final ?? false) != final { s.final = final ? true : nil }
    }
  }

  /** `otherwise`: "ask", "again", "skip" or "stop" */
  static func setOtherwise(_ plan: TaskPlan, _ id: String, _ otherwise: String) -> TaskPlan {
    with(plan, step: id) { $0.otherwise = otherwise }
  }

  /** What most steps do when one doesn't work; "stop" is only ever a step's own. */
  static func commonOtherwise(_ plan: TaskPlan) -> String {
    let count = { (word: String) in plan.steps.filter { $0.otherwise == word }.count }
    let ask = count("ask"), again = count("again"), skip = count("skip")
    return again > ask && again >= skip ? "again" : skip > ask && skip > again ? "skip" : "ask"
  }

  /** "If something goes wrong": every step, except one that stops the whole task. */
  static func setOtherwiseAll(_ plan: TaskPlan, _ otherwise: String) -> TaskPlan {
    var next = plan
    for i in next.steps.indices where next.steps[i].otherwise != "stop" { next.steps[i].otherwise = otherwise }
    return next
  }

  static func moveStep(_ plan: TaskPlan, _ id: String, to: Int) -> TaskPlan {
    let at = max(0, min(plan.steps.count - 1, to))
    guard let from = plan.steps.firstIndex(where: { $0.id == id }), from != at else { return plan }
    var next = plan
    next.steps.insert(next.steps.remove(at: from), at: at)
    return next
  }

  /** "Leave out": the plan without it, and what putting it back needs. */
  static func leaveOut(_ plan: TaskPlan, _ id: String) throws -> (plan: TaskPlan, step: PlanStep, index: Int) {
    guard let index = plan.steps.firstIndex(where: { $0.id == id }) else { throw no("There's no step like that.") }
    if plan.steps.count == 1 { throw no("A task needs at least one step.") }
    var next = plan
    next.steps.removeAll { $0.id == id }
    return (next, plan.steps[index], index)
  }

  private static func freshStepId(_ taken: Set<String>) -> String {
    var n = 1
    while taken.contains("p\(n)") { n += 1 }
    return "p\(n)"
  }
  private static func ids(_ plan: TaskPlan) -> Set<String> { Set(plan.steps.map(\.id)) }
  private static func roomFor(_ count: Int) throws {
    if count > mostSteps { throw no("A task can have up to \(mostSteps) steps.") }
  }

  static func putBack(_ plan: TaskPlan, _ step: PlanStep, at index: Int) throws -> TaskPlan {
    try roomFor(plan.steps.count + 1)
    var step = step
    let taken = ids(plan)
    if taken.contains(step.id) { step.id = freshStepId(taken) }
    var next = plan
    next.steps.insert(step, at: max(0, min(next.steps.count, index)))
    return next
  }

  /** "Add a step below" `afterId` (nil: at the top). */
  static func addStep(_ plan: TaskPlan, after afterId: String?, _ text: String) throws -> (plan: TaskPlan, id: String) {
    let say = tidy(text)
    if say.isEmpty { throw no("A step needs words.") }
    _ = try within(say, mostSay, "A step")
    try roomFor(plan.steps.count + 1)
    let id = freshStepId(ids(plan))
    var next = plan
    let at = afterId.map { after in (next.steps.firstIndex { $0.id == after } ?? -1) + 1 } ?? 0
    next.steps.insert(PlanStep(id: id, say: say, otherwise: commonOtherwise(plan)), at: at)
    return (next, id)
  }

  /**
   * "Record again": the step is now what was just shown. Each recorded step still in becomes a step of
   * its own; when, check, what to do if it fails and "ask first" stay with the last of them, which also
   * keeps the old id. The new recording isn't kept with the task, so none of them points into it. What
   * they said or noted meanwhile explains what they did: it's only a step when they did nothing else.
   */
  static func replaceStep(_ plan: TaskPlan, _ stepId: String, with recorded: [TaughtStep], mac: Bool = true) throws -> TaskPlan {
    let all = recorded.filter { $0.left != true && !($0.secret == true && ($0.kind == .say || $0.kind == .note)) }
    let did = all.filter { $0.kind != .say && $0.kind != .note }
    let shown = did.isEmpty ? all : did
    guard let at = plan.steps.firstIndex(where: { $0.id == stepId }), !shown.isEmpty else { return plan }
    try roomFor(plan.steps.count - 1 + shown.count)
    let old = plan.steps[at]
    var taken = ids(plan)
    var made: [PlanStep] = shown.enumerated().map { i, r in
      let id = i == shown.count - 1 ? old.id : freshStepId(taken)
      taken.insert(id)
      var say = tidy(TaughtWords.step(r, mac: mac))
      // never half a character at the server's limit
      while long(say) > mostSay { say.removeLast() }
      return PlanStep(id: id, say: say.isEmpty ? "Do the next thing" : say, on: r.on)
    }
    let last = made.count - 1
    made[last].when = old.when.flatMap { $0.isEmpty ? nil : $0 }
    made[last].check = old.check.flatMap { $0.isEmpty ? nil : $0 }
    made[last].otherwise = old.otherwise
    made[last].final = old.final == true ? true : nil
    var next = plan
    next.steps.replaceSubrange(at...at, with: made)
    return next
  }

  // MARK: the rest of what the agent follows

  enum TextPart: Sendable { case description, result }
  /** What it's for, and what it hands over at the end. */
  static func setText(_ plan: TaskPlan, _ field: TextPart, _ text: String) throws -> TaskPlan {
    let value = try within(tidy(text), 500, field == .result ? "What it does at the end" : "What it's for")
    var next = plan
    if field == .result { next.result = value } else { next.description = value }
    return next
  }

  /** What people may say to have it done, the apps it uses and its sign-ins. */
  enum ListField: Sendable { case says, needs, logins }
  /** One to a line. */
  static func setList(_ plan: TaskPlan, _ field: ListField, _ lines: [String]) throws -> TaskPlan {
    let value = try lines.map { try within(tidy($0), 120, "Each line") }.filter { !$0.isEmpty }
    let (most, what) = switch field {
    case .says: (12, "ways to ask for it")
    case .needs: (20, "apps and services")
    case .logins: (20, "sign-ins")
    }
    if value.count > most { throw no("Up to \(most) \(what).") }
    var next = plan
    switch field {
    case .says: next.says = value
    case .needs: next.needs = value
    case .logins: next.logins = value
    }
    return next
  }

  // MARK: changes each time

  private static let marks = Pattern(#"[\u0300-\u036f]"#)
  private static let notKey = Pattern("[^a-z0-9]+")
  private static let startsWithLetter = Pattern("^[a-z]")

  /** A key from a name, the way core wants them, and one nothing else has. People never see it. */
  static func keyFor(_ label: String, _ taken: [String]) -> String {
    let underscore = CharacterSet(charactersIn: "_")
    var base = notKey.replace(in: marks.replace(in: label.decomposedStringWithCompatibilityMapping, with: "").lowercased(), with: "_").trimmingCharacters(in: underscore)
    if !startsWithLetter.isIn(base) { base = base.isEmpty ? "value" : "value_\(base)" }
    base = String(base.prefix(36))
    while base.hasSuffix("_") { base.removeLast() }
    var key = base
    var n = 2
    while taken.contains(key) { key = "\(base)_\(n)"; n += 1 }
    return key
  }

  struct InputEdit: Sendable {
    var label: String? = nil
    var kind: String? = nil
    var usual: String? = nil
    var example: String? = nil
    var choices: [String]? = nil
  }

  /** An input as it'll be kept: tidied, within its limits, empty things left off, a choice's usual value one of its choices. */
  private static func shaped(_ from: PlanInput, _ edit: InputEdit) throws -> PlanInput {
    var next = from
    if let label = edit.label { let t = try within(tidy(label), mostLabel, "A name"); next.label = t.isEmpty ? from.label : t }
    if let kind = edit.kind { next.kind = kind }
    if let choices = edit.choices { next.choices = try choices.map { try within(tidy($0), 120, "A choice") }.filter { !$0.isEmpty } }
    if let usual = edit.usual { let v = try within(tidy(usual), mostValue, "The usual value"); next.usual = v.isEmpty ? nil : v }
    if let example = edit.example { let v = try within(tidy(example), mostValue, "What it was"); next.example = v.isEmpty ? nil : v }
    if next.choices?.isEmpty == true { next.choices = nil }
    if next.kind == "choice", let usual = next.usual, let choices = next.choices, !choices.contains(usual) { throw no("\(next.label) has to be one of \(choices.joined(separator: ", ")).") }
    return next
  }

  static func addInput(_ plan: TaskPlan, _ edit: InputEdit) throws -> (plan: TaskPlan, key: String) {
    if plan.inputs.count >= mostInputs { throw no("Up to \(mostInputs) things can change each time.") }
    let label = tidy(edit.label ?? "")
    if label.isEmpty { throw no("Give it a name.") }
    let key = keyFor(label, plan.inputs.map(\.key))
    let input = try shaped(PlanInput(key: key, label: try within(label, mostLabel, "A name")), edit)
    var next = plan
    next.inputs.append(input)
    return (next, key)
  }

  static func updateInput(_ plan: TaskPlan, _ key: String, _ edit: InputEdit) throws -> TaskPlan {
    guard let at = plan.inputs.firstIndex(where: { $0.key == key }) else { return plan }
    var next = plan
    next.inputs[at] = try shaped(plan.inputs[at], edit)
    return next
  }

  /** Is it used anywhere in the plan's words? */
  static func usesInput(_ plan: TaskPlan, _ key: String) -> Bool {
    ([plan.description, plan.result] + plan.steps.flatMap { [$0.say, $0.when ?? "", $0.check ?? "", $0.instead ?? ""] })
      .contains { pieces($0, plan.inputs).contains { if case .pill(key, _, _) = $0 { true } else { false } } }
  }

  private static let openPair = Pattern(#"\{(?=\{)"#)
  private static let closePair = Pattern(#"\}(?=\})"#)

  /** "Remove": where it was used, its usual value (or what it was when shown) is written there as words. */
  static func removeInput(_ plan: TaskPlan, _ key: String) throws -> TaskPlan {
    guard let input = plan.inputs.first(where: { $0.key == key }) else { return plan }
    let first = [input.usual?.trimmed, input.example?.trimmed].compactMap { $0 }.first { !$0.isEmpty } ?? input.label
    // its own braces would be read as another blank
    let words = closePair.replace(in: openPair.replace(in: first, with: "{ "), with: "} ")
    func fill(_ text: String, _ max: Int, _ place: String) throws -> String {
      let next = joined(pieces(text, plan.inputs).map { if case .pill(key, _, _) = $0 { .words(words) } else { $0 } })
      if next != text && long(next) > max { throw no("\(input.label) doesn't fit in \(place). Make that shorter first.") }
      return next
    }
    var out = plan
    for n in out.steps.indices {
      let place = "step \(n + 1)"
      out.steps[n].say = try fill(out.steps[n].say, mostSay, place)
      out.steps[n].when = try out.steps[n].when.map { try fill($0, mostNote, place) }
      out.steps[n].check = try out.steps[n].check.map { try fill($0, mostNote, place) }
      out.steps[n].instead = try out.steps[n].instead.map { try fill($0, mostNote, place) }
    }
    out.description = try fill(plan.description, 500, "the description")
    out.result = try fill(plan.result, 500, "what it hands over")
    out.inputs.removeAll { $0.key == key }
    return out
  }

  private static let endsSpaced = Pattern(#"\s$"#)
  private static let startsClosed = Pattern(#"^[\s.,;:!?)\]}]"#)

  /** A sentence with one of the things put in at `at` (in the stored text), spaced like a word. */
  static func putValue(_ sentence: String, at: String.Index, _ key: String) -> String {
    let before = String(sentence[..<at]), after = String(sentence[at...])
    let lead = !before.isEmpty && !endsSpaced.isIn(before) ? " " : ""
    let trail = !after.isEmpty && !startsClosed.isIn(after) ? " " : ""
    return "\(before)\(lead){{\(key)}}\(trail)\(after)"
  }

  private static let amount = Pattern(#"^[-+]?[$€£¥]?[0-9][0-9,]*(\.[0-9]+)?%?$"#)
  private static let fileName = Pattern(#"\.(csv|xlsx?|pdf|docx?|txt|numbers|pages|png|jpe?g|zip|json)$"#, .caseInsensitive)

  /** What kind of thing the words look like, for a new one. */
  static func guessKind(_ value: String, today: Date = Date()) -> String {
    let t = value.trimmed
    if amount.isIn(t) { return "number" }
    if TaughtDates.read(t, today: today) != nil { return "date" }
    return fileName.isIn(t) ? "file" : "text"
  }

  private static let fieldLike = Pattern("combo|popup|pop up|menu|select|list|text ?(box|field|area)|radio|field", .caseInsensitive)
  private static let week = Pattern("week", .caseInsensitive)
  private static let year = Pattern("year", .caseInsensitive)
  private static let month = Pattern("month|january|february|march|april|may|june|july|august|september|october|november|december", .caseInsensitive)

  /** A name for a new one: what its words are, else what was recorded there. */
  private static func guessLabel(_ value: String, _ kind: String, _ step: PlanStep?) -> String {
    if kind == "number" { return "Number" }
    if kind == "file" { return "File" }
    if kind == "date" { return week.isIn(value) ? "Week" : year.isIn(value) ? "Year" : month.isIn(value) ? "Month" : "Date" }
    let on = step?.on.flatMap { t in t.name.flatMap { !$0.isEmpty && fieldLike.isIn(t.role ?? "") ? tidy($0) : nil } } ?? ""
    return !on.isEmpty && long(on) <= 30 && on.lowercased() != value.lowercased() ? on : "Item"
  }

  /** Words selected in a step (in the stored sentence) become something that changes each time. */
  static func makeValue(_ plan: TaskPlan, _ stepId: String, _ sentence: String, _ selection: Range<String.Index>) throws -> (plan: TaskPlan, key: String) {
    let chosen = String(sentence[selection])
    let value = tidy(chosen)
    if value.isEmpty || chosen.contains("{{") || chosen.contains("}}") { throw no("Select some words first.") }
    _ = try within(value, mostValue, "What changes")
    let from = sentence[selection].firstIndex { !$0.isWhitespace } ?? selection.lowerBound
    let to = sentence[selection].lastIndex { !$0.isWhitespace }.map { sentence.index(after: $0) } ?? selection.upperBound
    let step = plan.steps.first { $0.id == stepId }
    // words that are already one of the things are that thing, not a second one
    let same = plan.inputs.first { i in [i.usual, i.example].contains { $0?.trimmed.lowercased() == value.lowercased() } }
    var next = plan
    var key = same?.key ?? ""
    if same == nil {
      let kind = guessKind(value)
      (next, key) = try addInput(plan, InputEdit(label: guessLabel(value, kind, step), kind: kind, usual: value, example: value))
      // two called "Month" would be told apart by nothing
      let label = next.inputs[next.inputs.count - 1].label
      let n = next.inputs.filter { $0.label == label }.count
      if n > 1 { next = try updateInput(next, key, InputEdit(label: "\(label) \(n)")) }
    }
    return (try setSay(next, stepId, "\(sentence[..<from]){{\(key)}}\(sentence[to...])"), key)
  }
}
