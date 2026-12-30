import Foundation
import Observation

// A finished recording on its way to the server: apps/web/src/taught/sending.ts. The task's page opens at
// once and shows its steps while the pictures go up, then the task is made (or, for Record again, the one
// step of its plan is replaced). Nothing is lost when the connection drops: it's kept here until it's
// sent or thrown away, and pictures that went up lately aren't sent twice.
// No UIKit here: scripts/logic-tests.sh runs it on a Mac.

@MainActor @Observable
final class TaughtSending {
  struct Sending: Equatable {
    var agentId: String
    /** with the pictures that are up named on their steps */
    var recording: Recording
    var busy: Bool
    var error: String?
  }

  /** what's on its way now; nil: nothing */
  private(set) var now: Sending?
  /** the task the shown one became, for the page to go on to (`arrivedSeen` once it has) */
  private(set) var arrived: String?

  private static let atOnce = 3
  /** The server won't ever take these, so asking again wouldn't help: not a picture, or too big. */
  private static let never: Set<Int> = [400, 413, 415, 422]
  /** The server clears a picture no task has named within a day: one this old goes up again. */
  private static let stillUp = 12.0 * 60 * 60

  private final class Job {
    var agentId: String
    /** what was handed over, to tell the same one handed in twice */
    let from: Recording
    /** without anything private */
    let recording: Recording
    let pictures: [String: Data]
    /** pictures that are up, by step id, and when each went */
    var files: [String: (id: String, at: Date)] = [:]
    /** pictures that can never go up: their steps go without one */
    var refused: Set<String> = []
    let again: TaughtAgain?
    var error: String?
    var working: Task<Void, Never>?
    /** thrown away while it was being sent */
    var dropped = false
    /** the task it became */
    var taskId: String?
    init(agentId: String, from: Recording, recording: Recording, pictures: [String: Data], again: TaughtAgain?) {
      self.agentId = agentId; self.from = from; self.recording = recording; self.pictures = pictures; self.again = again
    }
  }

  private final class Queue {
    var next = 0
    var failure: Error?
  }

  /** what `now` shows; a newer recording takes its place and the failed one waits behind */
  @ObservationIgnored private var current: Job?
  @ObservationIgnored private var waiting: [Job] = []
  @ObservationIgnored private let call: TaughtCall
  /** puts a picture up privately and answers with its file's id */
  @ObservationIgnored private let upload: @MainActor (_ picture: Data, _ name: String) async throws -> String
  @ObservationIgnored private let clock: @MainActor () -> Date

  init(call: @escaping TaughtCall, upload: @escaping @MainActor (_ picture: Data, _ name: String) async throws -> String, clock: @escaping @MainActor () -> Date = { Date() }) {
    self.call = call
    self.upload = upload
    self.clock = clock
  }

  private struct Stop: LocalizedError {
    var message: String
    var errorDescription: String? { message }
  }

  private static let field = Pattern(#"^[A-Za-z0-9_.]+: "#)

  /** What went wrong, in words to show: the server says its own refusals, the rest is the connection. */
  static func why(_ error: Error) -> String {
    if error is Stop || error is EditRefused { return error.localizedDescription }
    guard let status = TaughtTrouble.status(error), status >= 100 else { return "Couldn't reach Bubble AI. Check your connection and try again." }
    if status >= 500 { return "Bubble AI couldn't take it just now. Try again." }
    if status == 413 { return "That's too much to send at once." }
    let said = error.localizedDescription.trimmed
    // a field's name and a rule about it, from a check nobody should ever see
    if field.isIn(said) { return "Bubble AI couldn't read that recording." }
    return "\(said.prefix(1).uppercased())\(said.dropFirst())\(said.hasSuffix(".") || said.hasSuffix("!") || said.hasSuffix("?") ? "" : ".")"
  }

  /** Spoken words and notes that hold a password, a key or a card never leave: only that something was said. */
  private static func withoutPrivateWords(_ recording: Recording) -> Recording {
    var out = recording
    out.steps = out.steps.map { s in
      var s = s
      if (s.kind == .say || s.kind == .note) && PrivateWords.holdsSecret(s.text ?? "") { s.secret = true }
      return s.cleaned
    }
    return out
  }

  private func withPictures(_ job: Job) -> Recording {
    var out = job.recording
    for i in out.steps.indices { out.steps[i].imageFileId = job.files[out.steps[i].id]?.id }
    return out
  }

  private func publish() {
    now = current.map { Sending(agentId: $0.agentId, recording: withPictures($0), busy: $0.working != nil, error: $0.error) }
  }

  private func takeBack(_ ids: [String]) {
    for id in ids { Task { _ = try? await call("DELETE", "/api/files/\(id)", nil) } }
  }

  /** Send a recording. Handing in the same one twice sends it once. Returns when it has gone, or couldn't. */
  func send(agentId: String, recording: Recording, pictures: [String: Data], again: TaughtAgain? = nil) async {
    if let same = ([current].compactMap { $0 } + waiting).first(where: { $0.from == recording && $0.agentId == agentId }) {
      await same.working?.value
      return
    }
    let job = Job(agentId: agentId, from: recording, recording: Self.withoutPrivateWords(recording), pictures: pictures, again: again)
    if let current { waiting.append(current) }
    current = job
    arrived = nil
    publish()
    await run(job)
  }

  /** After an error. */
  func sendAgain() async {
    if let current { await run(current) }
  }

  /** The page has gone on to the task. */
  func arrivedSeen() { arrived = nil }

  /** Forget it, here and on the server: the pictures that are up go too (with the task, if it was made meanwhile). */
  func throwAway() {
    guard let job = current else { return }
    job.dropped = true
    takeBack(job.files.values.map(\.id))
    current = waiting.popLast()
    publish()
  }

  /** Signed out: none of it belongs to whoever is next, and nothing more is sent. */
  func forget() {
    for job in [current].compactMap({ $0 }) + waiting { job.dropped = true }
    current = nil; waiting = []; arrived = nil
    publish()
  }

  private func run(_ job: Job) async {
    if let working = job.working { return await working.value }
    job.error = nil
    let working = Task {
      do {
        try await deliver(job)
        finished(job)
      } catch {
        job.working = nil
        if job.dropped { return }
        job.error = Self.why(error)
        publish()
      }
    }
    job.working = working
    publish()
    await working.value
  }

  private struct Made: Encodable, Sendable { var agentId: String; var recording: Recording }

  private func deliver(_ job: Job) async throws {
    if let again = job.again { return try await replace(job, again) }
    try await putUp(job)
    if job.dropped { return }
    struct Answer: Decodable { struct Task: Decodable { var id: String }; var task: Task }
    let data = try await call("POST", "/api/taught", Made(agentId: job.agentId, recording: withPictures(job)))
    job.taskId = try JSONDecoder().decode(Answer.self, from: data).task.id
  }

  /** Every picture that isn't up yet, a few at a time. One failing for good is left out; the connection failing stops it all. */
  private func putUp(_ job: Job) async throws {
    let todo = job.recording.steps.enumerated().filter { _, s in
      job.pictures[s.id] != nil && s.secret != true && !job.refused.contains(s.id) && clock().timeIntervalSince(job.files[s.id]?.at ?? .distantPast) >= Self.stillUp
    }.map { (n: $0.offset + 1, id: $0.element.id) }
    let queue = Queue()
    let workers = (0..<min(Self.atOnce, todo.count)).map { _ in Task { await work(job, todo, queue) } }
    for worker in workers { await worker.value }
    if let failure = queue.failure { throw failure }
  }

  private func work(_ job: Job, _ todo: [(n: Int, id: String)], _ queue: Queue) async {
    while queue.failure == nil && !job.dropped && queue.next < todo.count {
      let step = todo[queue.next]
      queue.next += 1
      guard let picture = job.pictures[step.id], !picture.isEmpty else {
        job.refused.insert(step.id)
        continue
      }
      // one from too long ago may be gone: nothing names it from here on
      if let old = job.files.removeValue(forKey: step.id) { takeBack([old.id]) }
      do {
        let id = try await upload(picture, "step-\(step.n).jpg")
        // thrown away while it went up: it goes again
        if job.dropped { return takeBack([id]) }
        job.files[step.id] = (id, clock())
        publish()
      } catch {
        if Self.never.contains(TaughtTrouble.status(error) ?? 0) { job.refused.insert(step.id) }
        else { queue.failure = error }
      }
    }
  }

  private struct PlanBody: Encodable, Sendable { var plan: TaskPlan }

  /** Record again: the one step of a plan gets what was shown in its place. A plan holds no pictures, so none go up. */
  private func replace(_ job: Job, _ again: TaughtAgain) async throws {
    let task = try JSONDecoder().decode(TaughtTask.self, from: try await call("GET", "/api/taught/\(again.taskId)", nil))
    guard let plan = task.plan else { throw Stop(message: "That task isn't written up yet. Try again in a moment.") }
    guard plan.steps.contains(where: { $0.id == again.stepId }) else { throw Stop(message: "That step isn't in the task anymore.") }
    if job.dropped { return }
    _ = try await call("PUT", "/api/taught/\(again.taskId)/plan", PlanBody(plan: try TaughtPlanEdit.replaceStep(plan, again.stepId, with: job.recording.steps)))
    job.taskId = again.taskId
  }

  /** It went (or was thrown away while it went): off the list, and on to the task. */
  private func finished(_ job: Job) {
    job.working = nil
    let shown = current === job
    if shown { current = waiting.popLast() } else { waiting.removeAll { $0 === job } }
    if job.dropped {
      // made anyway, after they said no: take it back
      if let id = job.taskId, job.again == nil { Task { _ = try? await call("DELETE", "/api/taught/\(id)", nil) } }
    } else if shown, let id = job.taskId {
      arrived = id
    }
    publish()
  }
}
