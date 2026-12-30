import Foundation
import Observation

// Records what a person does on an agent's computer, to teach it a task: the web app's
// apps/web/src/views/teachRecorder.ts, kept in step with it. What goes into a password, code or card box
// is never kept and never leaves the phone: the recorder asks which box typing goes to, holds the words
// in memory only until it knows, and where it can't know, judges by the words. Pictures that could still
// show a private box are left out. Paused, or full, nothing more is kept, but private boxes are still
// watched so a later picture can't show one.
// No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** Something done on the screen, in its own pixels. Typing begins with `typing()`, before its first `type`. */
struct ScreenInput: Equatable, Sendable {
  enum Kind: String, Sendable { case click, doubleClick = "double_click", rightClick = "right_click", drag, scroll, type, key, note }
  var kind: Kind
  var x: Double? = nil
  var y: Double? = nil
  var toX: Double? = nil
  var toY: Double? = nil
  /** type: the characters; note: its words */
  var text: String? = nil
  /** key: "Tab", "cmd+a", "Backspace" */
  var keys: String? = nil
  var direction: TaughtStep.Direction? = nil
}

/** The box typing goes to on a computer (`focused`): never what's in it. */
struct TeachBox: Decodable, Equatable, Sendable {
  /** a password, a code, a card: never keep what's typed there */
  var secret: Bool = false
  /** textbox, combobox, button, link, document… */
  var role: String = ""
  var name: String? = nil
  /** the page's address, without its query or fragment */
  var url: String = ""
  var title: String? = nil
}

/** A recorded step as it's kept here, with its picture still to upload. `say`: words said while showing it. */
struct TeachStep: Equatable, Sendable {
  enum Kind: String, Sendable { case click, doubleClick = "double_click", rightClick = "right_click", drag, scroll, type, key, note, say }
  var at: Double
  var kind: Kind
  var x: Double? = nil
  var y: Double? = nil
  var toX: Double? = nil
  var toY: Double? = nil
  var text: String? = nil
  var keys: String? = nil
  var direction: TaughtStep.Direction? = nil
  var element: PageElement? = nil
  var secret = false
  /** they marked it as the part that matters */
  var important = false
  /** the screen just before it, as a JPEG */
  var picture: Data? = nil
}

/** What the recorder needs from the computer and the clock. */
struct TeachSources {
  /** which box typing goes to on the computer now; nil: it can't tell */
  var focused: @MainActor () async throws -> TeachBox?
  /** what's at a point of the screen; left out for a computer with no pages to look in */
  var inspect: (@MainActor (_ x: Double, _ y: Double) async throws -> PageElement?)? = nil
  /** the screen as it looks now, as a JPEG */
  var picture: @MainActor () -> Data?
  /** the size of the screen the points are in */
  var size: @MainActor () -> ScreenSize?
  /** milliseconds */
  var now: @MainActor () -> Double = { Date().timeIntervalSince1970 * 1000 }
  var sleep: @MainActor (_ ms: Double) async throws -> Void = { try await Task.sleep(for: .milliseconds($0)) }
}

/** What the bar shows of a recording now. */
struct TeachState: Equatable {
  /** `typing`: what goes into it isn't known to be private or not yet */
  struct Last: Equatable { var step: TeachStep; var typing: Bool }
  var steps: Int
  var last: Last?
  /** something was done that can be marked: a step that isn't a note or something said */
  var markable: Bool
  /** the last thing done is marked as the part that matters */
  var marked: Bool
  /** it holds the most it can: nothing more is kept until a step is taken back */
  var full: Bool
  var paused: Bool
}

/** The recording as it's to be sent. */
struct TeachResult: Equatable {
  var steps: [TeachStep]
  var screen: ScreenSize?
}

@MainActor @Observable
final class TeachRecorder {
  private static let mostPictures = 40
  /** what the server takes in one step */
  private static let mostText = 5000
  /** typing that stops this long is asked about again: the focus may have moved by itself */
  private static let pauseMs = 600.0
  /** the server gives up on an answer after 10 s */
  private static let answerMs = 12_000.0

  private static let boxes = Pattern("^(textbox|searchbox|combobox|spinbutton)$")
  /** things that say "password" without being where one is typed */
  private static let notBoxes = Pattern("^(button|link|checkbox|radio|menuitem|tab)$")
  private static let lockKeys = Pattern("^(CapsLock|NumLock|ScrollLock|Unidentified|Process)$")
  /** keys that edit or move inside a box, leaving the focus where it was (so what's private stays private) */
  private static let editing = Pattern(#"^((shift|ctrl|alt|cmd)\+)*(Backspace|Delete|Insert|Left|Right|Up|Down|Home|End|PageUp|PageDown)$|^(ctrl|cmd)\+[acxvzy]$"#, .caseInsensitive)
  /** a paste fills a box too; what was pasted is never read */
  private static let paste = Pattern(#"^((ctrl|cmd)\+v|shift\+Insert)$"#, .caseInsensitive)
  private static let backspace = Pattern(#"^(shift\+)?Backspace$"#)
  private static let enter = Pattern(#"(^|\+)Enter$"#)
  private static let tab = Pattern(#"(^|\+)Tab$"#)
  private static let oneWord = Pattern(#"^\S+$"#)
  private static let sixDigits = Pattern("^[0-9]{6}$")

  private final class Kept {
    var step: TeachStep
    /** when its picture was taken, or would have been */
    var shotAt: Int?
    init(_ step: TeachStep) { self.step = step }
  }

  /** The box typing goes to, until the focus moves on. */
  private final class Box {
    enum By { case tab, click, other }
    /** a password, a code or a card: nothing typed into it is kept */
    var secret = false
    /** how the focus got here */
    var by: By?
    /** the click that got here */
    var click: Kept?
    /** what's known of the box, from inspect or from asking; never what's in it */
    var element: PageElement?
    /** inspect is still looking */
    var looking = false
    init(_ by: By? = nil) { self.by = by }
  }

  /**
   * What went into one box: typed, and then it's one step. Without a step, only pictures care: a paste, or a
   * private box clicked into, where the browser may offer what it saved.
   */
  private final class Run {
    var step: Kept?
    var isPrivate = false
    var box: Box
    /** only held while it isn't known whether it may be kept */
    var text = ""
    /** the part of it typed while recording, which is what a step keeps; all of `text` unless paused */
    var kept = ""
    /** more may come: the focus hasn't moved */
    var open: Bool
    var enter = false
    var answers: [(box: TeachBox, stale: Bool)] = []
    var pending = 0
    /** when its last characters came and when it was last asked about, in the order things happened */
    var typedAt: Int
    var askedAt = 0
    /** the page's address before it began */
    var before: String?
    var done = false
    init(step: Kept?, box: Box, open: Bool, typedAt: Int) { self.step = step; self.box = box; self.open = open; self.typedAt = typedAt }
  }

  /** counts what a view would draw again for */
  private var revision = 0
  @ObservationIgnored private let sources: TeachSources
  @ObservationIgnored private let onCount: ((Int) -> Void)?
  @ObservationIgnored var onChange: (() -> Void)?
  @ObservationIgnored private var start = 0.0
  @ObservationIgnored private var steps: [Kept] = []
  @ObservationIgnored private var runs: [Run] = []
  /** everything asked, to wait for */
  @ObservationIgnored private var waiting: [Task<Void, Never>] = []
  /** when each picture was taken, or would have been, in that order */
  @ObservationIgnored private var shots: [Int] = []
  /** the addresses answers have shown: when each was asked for and when it was known */
  @ObservationIgnored private var seen: [(asked: Int, known: Int, url: String)] = []
  /** orders what was typed, pictured, asked and answered */
  @ObservationIgnored private var order = 0
  /** counts whatever may have moved the focus: an answer asked before one may be about another box */
  @ObservationIgnored private var moves = 0
  @ObservationIgnored private var box = Box()
  @ObservationIgnored private var run: Run?
  @ObservationIgnored private var pauseTimer: Task<Void, Never>?
  /** when typing last began: text that arrives long after has already paused */
  @ObservationIgnored private var typingAt = 0.0
  /** false once a computer didn't answer: it isn't asked again */
  @ObservationIgnored private var asking = true
  @ObservationIgnored private var pictures = 0
  @ObservationIgnored private var screen: ScreenSize?
  @ObservationIgnored private var stopped = false
  /** when it was paused (nil: it isn't), and how long pauses have taken */
  @ObservationIgnored private var pausedAt: Double?
  @ObservationIgnored private var away = 0.0

  init(_ sources: TeachSources, onCount: ((Int) -> Void)? = nil, onChange: (() -> Void)? = nil) {
    self.sources = sources
    self.onCount = onCount
    self.onChange = onChange
    start = sources.now()
  }

  // MARK: what's done

  /** Something done on the screen. */
  func input(_ i: ScreenInput) {
    if stopped { return }
    let at = elapsed()
    if i.x != nil { screen = sources.size() ?? screen }
    switch i.kind {
    case .type: typed(i.text ?? "", at)
    case .key: key(i.keys ?? "", at)
    case .scroll, .note:
      // turning the wheel on is one step, not one for every notch
      let last = steps.last?.step
      if recording && !(i.kind == .scroll && last?.kind == .scroll && last?.direction == i.direction) { push(Kept(step(i, at))) }
    default: pointer(i, at)
    }
  }

  /** Typing began: called at its first character, without it. */
  func typing() {
    if stopped { return }
    pauseTimer?.cancel()
    typingAt = sources.now()
    if run == nil { begin(elapsed()) }
  }

  /** Another line is about to be typed, maybe much later: a page can have moved on to another box by itself, so it's asked about afresh. What's known of this box stays known. */
  func line() {
    guard !stopped, let r = run else { return }
    pauseTimer?.cancel()
    run = nil
    close(r)
  }

  /** A pointer button went down: typing may go somewhere else from here. */
  func press() {
    if stopped { return }
    leave()
    box = Box(.other)
  }

  /** Stop keeping what's done, with the time standing still, until resumed. */
  func pause() {
    if stopped || pausedAt != nil { return }
    pausedAt = sources.now()
    changed()
  }

  func resume() {
    guard !stopped, let since = pausedAt else { return }
    // a box begun while paused starts a step of its own from here
    if let r = run, r.step == nil {
      run = nil
      close(r)
    }
    away += sources.now() - since
    pausedAt = nil
    changed()
  }

  /** Take the last step back, however often. */
  func undo() {
    guard !stopped, let step = steps.popLast() else { return }
    if step.step.picture != nil { pictures -= 1 }
    // typing still going into it: its words are forgotten, but whether its box was private isn't
    if let r = run, r.step === step {
      pauseTimer?.cancel()
      run = nil
      close(r)
    }
    onCount?(steps.count)
    changed()
  }

  /** Mark the last thing done as the part that matters; again to take the mark off. */
  func important() {
    guard !stopped, let step = lastDone else { return }
    step.step.important.toggle()
    changed()
  }

  /** A note for the agent; false when it isn't added: empty, full, or it holds a secret. */
  @discardableResult
  func note(_ text: String) -> Bool {
    let words = text.trimmed
    if stopped || words.isEmpty || full || PrivateWords.holdsSecret(words) { return false }
    push(Kept(TeachStep(at: elapsed(), kind: .note, text: words)))
    return true
  }

  /** Words said while showing it. */
  func say(_ text: String) {
    let words = text.trimmed
    if stopped || words.isEmpty || !recording { return }
    let secret = PrivateWords.holdsSecret(words)
    push(Kept(TeachStep(at: elapsed(), kind: .say, text: secret ? nil : words, secret: secret)))
  }

  /** How long it has been recording in ms, pauses left out. */
  func elapsed() -> Double { (pausedAt ?? sources.now()) - start - away }

  func state() -> TeachState {
    _ = revision
    var last: TeachState.Last?
    if let kept = steps.last {
      let r = kept.step.kind == .type ? runs.first { $0.step === kept } : nil
      // what's typed is never shown before it's known whether it may be kept
      if let r, !r.done { last = TeachState.Last(step: TeachStep(at: kept.step.at, kind: .type), typing: true) }
      else {
        var shown = kept.step
        if let r, let element = elementOf(r) { shown.element = element }
        last = TeachState.Last(step: shown, typing: false)
      }
    }
    let mark = lastDone
    return TeachState(steps: steps.count, last: last, markable: mark != nil, marked: mark?.step.important ?? false, full: full, paused: pausedAt != nil)
  }

  /** The recording as it's to be sent, once everything asked has been answered; can be asked again. */
  func finish() async -> TeachResult {
    pauseTimer?.cancel()
    if let r = run, !stopped {
      run = nil
      close(r)
    }
    for task in waiting { await task.value }
    runs.forEach(label)
    let out = steps.flatMap { kept -> [TeachStep] in
      var sent = kept.step
      if sent.picture != nil, kept.shotAt.map(shows) != false { sent.picture = nil }
      if sent.kind != .type || sent.secret { return [sent] }
      var rest = Substring(sent.text ?? "")
      var pieces: [TeachStep] = []
      while !rest.isEmpty {
        var piece = sent
        piece.text = String(rest.prefix(Self.mostText))
        rest = rest.dropFirst(Self.mostText)
        pieces.append(piece)
      }
      return pieces
    }
    return TeachResult(steps: out, screen: screen)
  }

  /** Leaving: forget everything. */
  func stop() {
    stopped = true
    pauseTimer?.cancel()
    run = nil
    for r in runs { r.text = ""; r.kept = "" }
    steps = []; runs = []; waiting = []; seen = []; shots = []
  }

  // MARK: how it works

  private var full: Bool { steps.count >= Recording.mostSteps }
  /** whether what's done now becomes a step */
  private var recording: Bool { pausedAt == nil && !full }
  private var lastDone: Kept? { steps.last { $0.step.kind != .note && $0.step.kind != .say } }

  private func changed() {
    if stopped { return }
    revision += 1
    onChange?()
  }

  private func push(_ step: Kept) {
    steps.append(step)
    onCount?(steps.count)
    changed()
  }

  private func step(_ i: ScreenInput, _ at: Double) -> TeachStep {
    TeachStep(at: at, kind: TeachStep.Kind(rawValue: i.kind.rawValue)!, x: i.x, y: i.y, toX: i.toX, toY: i.toY, text: i.text, keys: i.keys, direction: i.direction)
  }

  private func next() -> Int { order += 1; return order }

  private func saw(_ asked: Int, _ address: String) {
    if let url = ScreenPick.address(address) { seen.append((asked, next(), url)) }
  }

  private static func privateBox(_ b: TeachBox) -> Bool { b.secret || PrivateWords.namesSecret(b.name ?? "") }
  /** A box inspect found that's private by what it is or what it says. */
  private static func privateElement(_ e: PageElement) -> Bool {
    e.secret == true || (!notBoxes.isIn(e.role) && (PrivateWords.namesSecret(e.name) || PrivateWords.namesSecret(e.selector ?? "")))
  }
  /** A name, unless it holds a secret. */
  private static func safeName(_ name: String) -> String { PrivateWords.holdsSecret(name) || sixDigits.isIn(name.trimmed) ? "" : String(name.prefix(200)) }
  private static func safeTitle(_ title: String?) -> String? {
    guard let title, !title.isEmpty, !PrivateWords.holdsSecret(title) else { return nil }
    return String(title.prefix(300))
  }
  private static func fromBox(_ b: TeachBox) -> PageElement {
    PageElement(url: ScreenPick.address(b.url) ?? "", title: safeTitle(b.title), role: String(b.role.prefix(40)), name: safeName(b.name ?? ""))
  }
  /**
   * What inspect found, without anything that could be what's in a box: a computer names a box after
   * its content when nothing else names it, so a box keeps its name only when the name says it's
   * private. Its label comes from asking once something is typed into it.
   */
  private static func fromElement(_ e: PageElement) -> PageElement {
    PageElement(url: ScreenPick.address(e.url) ?? "", title: safeTitle(e.title), role: String(e.role.prefix(40)),
                name: boxes.isIn(e.role) && !PrivateWords.namesSecret(e.name) ? "" : safeName(e.name),
                selector: e.selector.flatMap { $0.isEmpty ? nil : String($0.prefix(300)) })
  }

  /** The answer, or a failure when none comes: one that's lost mustn't keep the recording waiting. */
  private func within<T: Sendable>(_ ask: @escaping @MainActor () async throws -> T) async throws -> T {
    let once = Once<T>()
    let sleep = sources.sleep
    return try await withCheckedThrowingContinuation { continuation in
      once.continuation = continuation
      once.timer = Task { @MainActor in
        try? await sleep(Self.answerMs)
        if !Task.isCancelled { once.finish(.failure(NoAnswer())) }
      }
      Task { @MainActor in
        do { once.finish(.success(try await ask())) } catch { once.finish(.failure(error)) }
      }
    }
  }

  private struct NoAnswer: Error {}

  @MainActor private final class Once<T: Sendable> {
    var continuation: CheckedContinuation<T, Error>?
    var timer: Task<Void, Never>?
    func finish(_ result: Result<T, Error>) {
      guard let waiting = continuation else { return }
      continuation = nil
      timer?.cancel()
      waiting.resume(with: result)
    }
  }

  /** The address of the page a private box was on, when the computer gives any. */
  private func address(of r: Run) -> String? {
    let own = r.answers.filter { !$0.stale }
    let url = (own.first { Self.privateBox($0.box) } ?? own.first)?.box.url ?? r.box.element?.url ?? r.before ?? r.answers.first?.box.url
    return url.flatMap { ScreenPick.address($0) }
  }

  /**
   * Whether the picture taken at `at` may still show what went into a private box: until the page is
   * another one, or, where there are no addresses to go by, in the next picture after it.
   */
  private func shows(_ at: Int) -> Bool {
    runs.contains { r in
      if !r.isPrivate || r.typedAt > at { return false }
      if let url = address(of: r) { return !seen.contains { $0.asked > r.typedAt && $0.known < at && $0.url != url } }
      return shots.first { $0 > r.typedAt } == at
    }
  }

  private func snap(_ step: Kept) {
    let at = next()
    step.shotAt = at
    shots.append(at)
    if pictures >= Self.mostPictures || shows(at) { return }
    guard let picture = sources.picture() else { return }
    step.step.picture = picture
    pictures += 1
  }

  private func keepPrivate(_ r: Run) {
    r.done = true
    r.isPrivate = true
    r.text = ""; r.kept = ""
    r.step?.step.secret = true
    r.box.secret = true
    changed()
  }

  private func keep(_ r: Run) {
    r.done = true
    r.step?.step.text = r.kept
    r.text = ""; r.kept = ""
    changed()
  }

  /** Decides what to keep of a run, as soon as enough is known. */
  private func settle(_ r: Run) {
    if r.done || stopped { return }
    // a late answer that names a private box counts against the typing too
    if r.box.secret || r.answers.contains(where: { Self.privateBox($0.box) }) || PrivateWords.holdsSecret(r.text) || PrivateWords.holdsSecret(r.kept) { return keepPrivate(r) }
    if r.open || r.pending > 0 || r.box.looking { return }
    let known = r.answers.last { !$0.stale && $0.box.role != "document" }?.box
    // a box with a label speaks for itself; otherwise the words do, and one word after Tab, then Enter, is a sign-in
    if known?.name?.isEmpty == false { return keep(r) }
    if PrivateWords.looksPrivate(r.text) || PrivateWords.looksPrivate(r.kept) || (r.box.by == .tab && r.enter && (Self.oneWord.isIn(r.text) || Self.oneWord.isIn(r.kept))) { return keepPrivate(r) }
    keep(r)
  }

  private func ask(_ r: Run) {
    if !asking { return }
    let asked = next()
    let before = moves
    r.askedAt = asked
    r.pending += 1
    let focused = sources.focused
    waiting.append(Task {
      do {
        if let found = try await within(focused), !stopped {
          let stale = moves != before
          r.answers.append((found, stale))
          if !stale && Self.privateBox(found) { r.box.element = Self.fromBox(found) }
          saw(asked, found.url)
        }
      } catch {
        asking = false
      }
      r.pending -= 1
      settle(r)
    })
  }

  /** Something going into `into` from `at` on. */
  private func fill(_ into: Box, _ at: Int, _ step: Kept? = nil, open: Bool = false) -> Run {
    let r = Run(step: step, box: into, open: open, typedAt: at)
    r.before = seen.last?.url
    runs.append(r)
    if into.secret { keepPrivate(r) }
    return r
  }

  @discardableResult
  private func begin(_ at: Double) -> Run {
    // not recording: it's still followed, so a private box shows no later picture
    let step = recording ? Kept(TeachStep(at: at, kind: .type)) : nil
    let r = fill(box, next(), step, open: true)
    run = r
    if let step { push(step) }
    // even where it's already private: the answer has the box's label, never what's in it
    ask(r)
    return r
  }

  /** Closes a run while the focus hasn't moved from it, so where it went can be asked once more. */
  private func close(_ r: Run) {
    if !r.done && r.askedAt < r.typedAt { ask(r) }
    r.open = false
    settle(r)
  }

  /** What was typed so far is one step, and answers still on their way may be about another box. */
  private func leave(enter: Bool = false) {
    moves += 1
    pauseTimer?.cancel()
    guard let r = run else { return }
    run = nil
    r.open = false
    r.enter = enter
    settle(r)
  }

  private func typed(_ text: String, _ at: Double) {
    pauseTimer?.cancel()
    let r = run ?? begin(at)
    r.typedAt = next()
    if !r.done {
      r.text += text
      if r.step != nil && pausedAt == nil { r.kept += text }
    }
    settle(r)
    if r.done { return }
    let again = { @MainActor [self] in
      if !r.done && r.askedAt < r.typedAt { ask(r) }
    }
    // a live screen holds what's typed until it's quiet: then there's nothing to wait for
    if sources.now() - typingAt >= Self.pauseMs { again() }
    else {
      let sleep = sources.sleep
      pauseTimer = Task {
        try? await sleep(Self.pauseMs)
        if !Task.isCancelled { again() }
      }
    }
  }

  private static func dropLast(_ s: inout String) {
    if !s.isEmpty { s.unicodeScalars.removeLast() }
  }

  private func key(_ keys: String, _ at: Double) {
    if Self.lockKeys.isIn(keys) { return }
    // Backspace takes back the last character of what's kept
    if Self.backspace.isIn(keys), let r = run {
      if !r.done {
        Self.dropLast(&r.text)
        if pausedAt == nil { Self.dropLast(&r.kept) }
      }
      typingAt = sources.now()
      return typed("", at)
    }
    let step = recording ? Kept(TeachStep(at: at, kind: .key, keys: keys)) : nil
    if let step, keys == "Enter" { snap(step) }
    leave(enter: Self.enter.isIn(keys))
    if let step { push(step) }
    if !Self.editing.isIn(keys) { box = Box(Self.tab.isIn(keys) ? .tab : .other) }
    if !Self.paste.isIn(keys) { return }
    let r = fill(box, next())
    if r.done { return }
    ask(r)
    settle(r)
  }

  private func pointer(_ i: ScreenInput, _ at: Double) {
    leave()
    let here = Box(.click)
    box = here
    let made = recording ? Kept(step(i, at)) : nil
    if let made {
      snap(made)
      push(made)
    }
    guard i.kind != .drag, let x = i.x, let y = i.y, let inspect = sources.inspect else { return }
    let asked = next()
    here.click = made
    here.looking = true
    waiting.append(Task {
      if let found = try? await within({ try await inspect(x, y) }), !stopped {
        let element = Self.fromElement(found)
        made?.step.element = element
        here.element = here.element ?? element
        saw(asked, found.url)
        if Self.privateElement(found) {
          here.secret = true
          _ = fill(here, asked)
        }
      }
      here.looking = false
      runs.filter { $0.box === here }.forEach(settle)
      changed()
    })
  }

  /** The box a run went into, as far as it's known. */
  private func elementOf(_ r: Run) -> PageElement? {
    let own = r.answers.filter { !$0.stale && $0.box.role != "document" }.reversed()
    let found = (r.isPrivate ? own.first { Self.privateBox($0.box) } : nil) ?? own.first
    if let found { return Self.fromBox(found.box) }
    return r.isPrivate ? r.box.element : nil
  }

  /** The box each step went into, and the label of a box clicked into and then typed in. */
  private func label(_ r: Run) {
    guard let step = r.step else { return }
    let element = elementOf(r)
    if let element { step.step.element = element }
    guard let click = r.box.click, var clicked = click.step.element, clicked.name.isEmpty, Self.boxes.isIn(clicked.role), let name = element?.name, !name.isEmpty,
          runs.first(where: { o in o.box === r.box && o.step.map { s in steps.contains { $0 === s } } == true }) === r else { return }
    clicked.name = name
    click.step.element = clicked
  }
}
