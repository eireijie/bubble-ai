import Foundation
import Observation

// One taught task as its page holds it: apps/web/src/taught/keeper.ts, with the changes PlanView.tsx
// makes through it. No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** What the server said no with. Any other failure is the connection. */
protocol TaughtHubError: LocalizedError { var hubStatus: Int { get } }

/** One request to the server, answered with its body. */
typealias TaughtCall = @MainActor (_ method: String, _ path: String, _ body: (any Encodable & Sendable)?) async throws -> Data

enum TaughtTrouble {
  static func status(_ error: Error) -> Int? { (error as? TaughtHubError)?.hubStatus }
  /** Would asking again help: nothing answered, or the server is having trouble. */
  static func offline(_ error: Error) -> Bool { status(error).map { $0 < 100 || $0 >= 500 } ?? true }
  /** An error as a person reads it: the server's sentence, else the connection. */
  static func said(_ error: Error) -> String { offline(error) ? "Couldn't reach Bubble AI. Check your connection and try again." : error.localizedDescription }
}

/**
 * What the server last said, and the person's own changes on their way there. Changes are kept shortly
 * after they're made, one request at a time, so nothing is lost by leaving. A slow or older answer never
 * puts back what they've typed since, and if the agent hands in a new plan while they're editing, theirs stays.
 */
@MainActor @Observable
final class TaughtKeeper {
  enum Phase: Equatable { case loading, ready, missing, failed }
  private static let firstRetry = 2000.0, lastRetry = 30_000.0

  let taskId: String
  private(set) var task: TaughtTask?
  private(set) var phase = Phase.loading
  /** why it couldn't be loaded */
  private(set) var error: String?
  /** their changes not on the server yet: the page shows these */
  private(set) var draft: TaskPlan?
  /** the server wouldn't keep the draft, and why */
  private(set) var refused: TaughtProblem?
  /** the last try to keep it didn't reach the server: it's being tried again */
  private(set) var unsent = false
  /** where the try asked for here is going on */
  private(set) var tryChat: (channelId: String, threadId: String?)?

  /** what the page shows: theirs, else the server's */
  var plan: TaskPlan? { draft ?? task?.plan }
  /** Would leaving for good lose something: a change the server hasn't taken. */
  var lost: Bool { draft != nil && (refused != nil || unsent) }

  @ObservationIgnored private let call: TaughtCall
  @ObservationIgnored private let delay: Double
  @ObservationIgnored private let sleep: @MainActor (Double) async throws -> Void
  /** requests numbered as they're made: of two answers as new, the later asked wins */
  @ObservationIgnored private var asked = 0
  @ObservationIgnored private var taken = 0
  @ObservationIgnored private var edits = 0
  @ObservationIgnored private var timer: Task<Void, Never>?
  @ObservationIgnored private var retry = TaughtKeeper.firstRetry
  @ObservationIgnored private var sending: Task<Bool, Never>?
  @ObservationIgnored private var holders = 0
  @ObservationIgnored private var dead = false

  init(taskId: String, delay: Double = 700, sleep: @escaping @MainActor (Double) async throws -> Void = { try await Task.sleep(for: .milliseconds($0)) }, call: @escaping TaughtCall) {
    self.taskId = taskId
    self.delay = delay
    self.sleep = sleep
    self.call = call
  }

  private var path: String { "/api/taught/\(taskId)" }
  private func number() -> Int { asked += 1; return asked }

  private func fetch(_ method: String, _ path: String, _ body: (any Encodable & Sendable)? = nil) async throws -> TaughtTask {
    try JSONDecoder().decode(TaughtTask.self, from: try await call(method, path, body))
  }

  private func apply(_ next: TaughtTask, _ order: Int) {
    if let now = task, next.updatedAt < now.updatedAt || (next.updatedAt == now.updatedAt && order < taken) { return }
    taken = max(taken, order)
    task = next
    phase = .ready
    error = nil
  }

  func load() async {
    if dead { return }
    let order = number()
    do { apply(try await fetch("GET", path), order) }
    catch let failure {
      if order < taken { return }
      if TaughtTrouble.status(failure) == 404 {
        phase = .missing
        task = nil; draft = nil; refused = nil; unsent = false
      } else if task == nil {
        phase = .failed
        error = TaughtTrouble.said(failure)
      }
    }
  }

  // MARK: while a page shows it

  /** A page showing it: it's read now, and again whenever the server says it changed. */
  func start() {
    holders += 1
    Task { await load() }
  }

  /** That page is gone: what's left is sent. */
  func leave() {
    holders -= 1
    Task { await flush() }
  }

  /** The server said this task changed (nil: a routine did, and a schedule is one). */
  func heard(_ id: String?) {
    if holders > 0 && (id == nil || id == taskId) { Task { await load() } }
  }

  /** The connection is back. */
  func reconnected() {
    retry = Self.firstRetry
    if draft != nil && refused == nil { Task { await flush() } }
    Task { await load() }
  }

  /** Signed out or away to another organization: nothing more is sent. */
  func stop() {
    dead = true
    timer?.cancel()
  }

  // MARK: their changes

  private func later(_ ms: Double) {
    timer?.cancel()
    let sleep = sleep
    timer = Task {
      try? await sleep(ms)
      if Task.isCancelled { return }
      timer = nil
      await flush()
    }
  }

  /** Their change: shown at once, kept on the server shortly after. */
  func edit(_ next: TaskPlan) {
    if next == plan || dead { return }
    edits += 1
    draft = next
    refused = nil
    later(delay)
  }

  private struct PlanBody: Encodable, Sendable { var plan: TaskPlan }

  private func send() async -> Bool {
    guard let draft else { return true }
    let rev = edits
    let blank = TaughtPlanEdit.unknownInputs(draft)
    if !blank.isEmpty || !TaughtPlanEdit.isWhole(draft) {
      refused = blank.isEmpty ? .from("Something in it is too long or empty.", draft) : .unfilled(blank, draft)
      return false
    }
    let order = number()
    do {
      let next = try await fetch("PUT", "\(path)/plan", PlanBody(plan: draft))
      retry = Self.firstRetry
      apply(next, order)
      if edits == rev { self.draft = nil; refused = nil }
      unsent = false
      return true
    } catch {
      if dead { return false }
      if !TaughtTrouble.offline(error) {
        // not asked again until they change it: the answer would be the same
        if edits == rev { refused = .from(error.localizedDescription, draft); unsent = false }
        if TaughtTrouble.status(error) == 404 { Task { await load() } }
        return false
      }
      unsent = true
      later(retry)
      retry = min(retry * 2, Self.lastRetry)
      return false
    }
  }

  /** Keep their changes now; false when the server didn't take them (they're still shown here). */
  @discardableResult
  func flush() async -> Bool {
    timer?.cancel()
    while draft != nil && !dead {
      if refused != nil { return false }
      let going = sending ?? Task {
        let ok = await send()
        sending = nil
        return ok
      }
      sending = going
      if !(await going.value) { return false }
    }
    return true
  }

  /** A change the server makes itself: its answer is taken like any other. */
  private func act(_ method: String, _ sub: String, _ body: (any Encodable & Sendable)? = nil) async throws -> TaughtTask {
    let order = number()
    let next = try await fetch(method, "\(path)\(sub)", body)
    apply(next, order)
    return next
  }

  /** nil when it's done; else why not, in words to show. */
  private func ask(_ change: () async throws -> Void) async -> String? {
    do {
      try await change()
      return nil
    } catch {
      return TaughtProblem.from(TaughtTrouble.said(error), plan).text
    }
  }

  // MARK: what the plan's page does

  private static let notKeptFirst = "Your last change isn't kept yet. Put it right first."

  /** "Save": a version of the skill. A change the server wouldn't keep shows by itself (`refused`). */
  func save() async -> String? {
    guard let plan else { return nil }
    let blank = TaughtPlanEdit.unknownInputs(plan)
    if !blank.isEmpty { return TaughtProblem.unfilled(blank, plan).text }
    if !(await flush()) { return nil }
    return await ask { _ = try await act("POST", "/save") }
  }

  /** Schedules exactly the version on the page, saving it first when there's something new. */
  func turnOn(_ schedule: String, timezone: String, inputs: [String: String]) async -> String? {
    struct Body: Encodable, Sendable { var version: Int; var schedule: String; var timezone: String; var inputs: [String: String] }
    if !(await flush()) { return Self.notKeptFirst }
    return await ask {
      guard var now = task else { return }
      if now.version == 0 || now.changed { now = try await act("POST", "/save") }
      _ = try await act("POST", "/schedule", Body(version: now.version, schedule: schedule, timezone: timezone, inputs: inputs))
    }
  }

  func turnOff() async -> String? { await ask { _ = try await act("DELETE", "/schedule") } }

  /** "Write it up again", with what to do differently. */
  func writeAgain(_ note: String) async -> String? {
    if !(await flush()) { return Self.notKeptFirst }
    let note = note.trimmed
    return await ask { _ = try await act("POST", "/write", note.isEmpty ? [String: String]() : ["note": note]) }
  }

  /** An older version takes the place of what's here, their unsent changes too. */
  func bringBack(_ version: Int) async -> String? {
    await ask {
      discard()
      _ = try await act("POST", "/versions/\(version)/restore")
    }
  }

  func versions() async throws -> [TaughtVersion] {
    try JSONDecoder().decode([TaughtVersion].self, from: try await call("GET", "\(path)/versions", nil))
  }

  /** Before it's saved: a recorded step left out (or put back), or marked as the part that matters. */
  func markStep(_ id: String, left: Bool? = nil, important: Bool? = nil) async -> String? {
    struct Body: Encodable, Sendable { var id: String; var left: Bool?; var important: Bool? }
    return await ask { _ = try await act("PATCH", "/steps", Body(id: id, left: left, important: important)) }
  }

  /** "Try it all" and "Try this step": their changes go up first. nil when it started; else why not. */
  func tryIt(step: String? = nil, inputs: [String: String] = [:]) async -> String? {
    struct Body: Encodable, Sendable { var step: String?; var inputs: [String: String]? }
    guard let plan else { return nil }
    if let why = TaughtTry.blocked(plan) { return why }
    if !(await flush()) { return TaughtTry.notKept }
    var why: String?
    do {
      let data = try await call("POST", "\(path)/try", Body(step: step, inputs: inputs.isEmpty ? nil : inputs))
      let started = try JSONDecoder().decode(TaughtTryStarted.self, from: data)
      tryChat = (started.channelId, started.threadId)
    } catch {
      why = TaughtTrouble.said(error)
    }
    await load()
    return why
  }

  /** May one step be shown again now? nil: yes, go and record it. */
  func recordAgain() -> String? {
    guard let task, let plan else { return nil }
    if let why = TaughtTry.againBlocked(task, plan) { return why }
    // a change still waiting would later overwrite what's recorded now
    if refused != nil || unsent { return "Your last change isn't kept yet. Record it again once it is." }
    Task { await flush() }
    return nil
  }

  /** Their unsent changes are dropped: something else is taking their place. */
  func discard() {
    timer?.cancel()
    edits += 1
    draft = nil; refused = nil; unsent = false
  }

  /** Delete it: nothing more is sent. nil when it's gone. */
  func delete() async -> String? {
    await ask {
      timer?.cancel()
      _ = try await call("DELETE", path, nil)
      dead = true
      draft = nil; refused = nil; unsent = false
    }
  }
}
