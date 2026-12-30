import Foundation

/**
 * One task being shown on an agent's computer, from the phone: the recorder, and the order things have to
 * happen in. A phone sends a whole line at once, where a keyboard sends letters, so what's asked about a
 * box is asked and answered before anything goes into it: otherwise Enter has already left the box when the
 * answer comes, and nobody can say whether a password went in.
 */
@MainActor @Observable
final class TeachRun {
  let recorder: TeachRecorder
  /** Record again: the one step of a task this is for */
  let again: TaughtAgain?
  /** control was taken for this, so it goes back when it's over; what they had already stays theirs */
  let took: Bool
  /** Done was pressed */
  private(set) var finishing = false
  var problem: String?
  /** how long something done waits for the answer about it, in seconds */
  @ObservationIgnored private let patience: Double
  /**
   * The screen, photographed when it's asked for. The live picture can be seconds old, and an old one may still show
   * what went into a box on a page that has moved on since.
   */
  @ObservationIgnored private let photograph: (@MainActor () async throws -> Data?)?
  @ObservationIgnored private let now: Now

  @MainActor private final class Now {
    /** questions the computer hasn't answered yet */
    var asked = 0
    var picture: Data?
  }

  init(_ sources: TeachSources, photograph: (@MainActor () async throws -> Data?)? = nil, again: TaughtAgain? = nil, took: Bool = true, patience: Double = 4) {
    self.patience = patience; self.photograph = photograph; self.again = again; self.took = took
    let now = Now()
    self.now = now
    var s = sources
    s.focused = { now.asked += 1; defer { now.asked -= 1 }; return try await sources.focused() }
    if let inspect = sources.inspect { s.inspect = { x, y in now.asked += 1; defer { now.asked -= 1 }; return try await inspect(x, y) } }
    if photograph != nil { s.picture = { now.picture } }
    recorder = TeachRecorder(s)
  }

  private func wait(_ still: () -> Bool) async {
    let until = Date().addingTimeInterval(patience)
    while still(), Date() < until { try? await Task.sleep(for: .milliseconds(25)) }
  }

  /** Until the computer has said what's there, or it has taken too long. */
  private func answered() async {
    // the recorder asks in a task of its own: let it begin
    for _ in 0..<3 { await Task.yield() }
    await wait { now.asked > 0 }
  }

  /** What was noted, to take back when it turns out it didn't happen. */
  struct Noted { fileprivate var steps: Int }

  /** A tap, a key or a scroll: noted, and what's there asked about, before it's done. */
  func before(_ input: ScreenInput) async -> Noted? {
    let was = recorder.state().steps
    let pointer = input.x != nil && input.kind != .scroll
    if pointer || input.keys == "Enter", !recorder.state().paused, let photograph {
      let shot = Shot()
      let taking = Task { shot.picture = try? await photograph(); shot.done = true }
      await wait { !shot.done }
      taking.cancel()
      now.picture = shot.done ? shot.picture : nil
    }
    if pointer { recorder.press() }
    recorder.input(input)
    now.picture = nil
    if input.kind != .scroll { await answered() }
    return noted(was)
  }

  @MainActor private final class Shot { var picture: Data?; var done = false }

  /** A line about to be typed: which box it goes to is asked first. */
  func beforeTyping(_ text: String) async -> Noted? {
    let was = recorder.state().steps
    recorder.line()
    recorder.typing()
    await answered()
    recorder.input(ScreenInput(kind: .type, text: text))
    return noted(was)
  }

  private func noted(_ was: Int) -> Noted? {
    let steps = recorder.state().steps
    return steps > was ? Noted(steps: steps) : nil
  }

  /** It didn't happen: the step isn't kept, unless something else has been done since. */
  func didntHappen(_ noted: Noted?) {
    if let noted, recorder.state().steps == noted.steps { recorder.undo() }
  }

  /** The recording, ready to be sent, once what's still being done has been (`after`); nil when nothing was done, and `problem` says so. */
  func finish(computerId: String, after doing: Task<Void, Never>? = nil) async -> TaughtRecorded? {
    guard !finishing else { return nil }
    finishing = true
    problem = nil
    await doing?.value
    let took = recorder.elapsed(), was = recorder.state().paused
    recorder.pause()
    let result = await recorder.finish()
    guard !result.steps.isEmpty else {
      problem = "Nothing was recorded."
      finishing = false
      if !was { recorder.resume() }
      return nil
    }
    return TaughtFromRecorder.recording(computerId: computerId, result: result, durationMs: took)
  }
}
