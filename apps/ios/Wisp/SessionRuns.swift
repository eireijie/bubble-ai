import Foundation

// One agent can work in several chats and threads at once. What a chat or thread shows about it goes by
// the run and where it runs, never by the agent alone.

/** Where a run is working, without what it's doing: changes only when a run starts, moves or ends. */
struct RunPlace: Equatable, Sendable {
  var runId: String
  var agentId: String
  var channelId: String
  /** none at the top of a channel */
  var threadId: String?
  /** the threads above that one, outermost first */
  var path: [String] = []

  /** Working in this thread or a sub-thread under it. */
  func under(_ thread: String) -> Bool { threadId == thread || path.contains(thread) }
}

/** What one run is doing. */
struct RunNow: Equatable, Sendable {
  var activity: String?
  var steps: [String] = []
  var since = Date()
}

extension Store {
  /** An agent's run in this chat: the one in `thread` (or a sub-thread under it), else at the top of the chat first. */
  func run(of agentId: String, in channelId: String, thread: String? = nil) -> RunPlace? {
    let here = runPlaces.filter { $0.agentId == agentId && $0.channelId == channelId }
    if let thread { return here.first { $0.threadId == thread } ?? here.first { $0.under(thread) } }
    return here.first { $0.threadId == nil } ?? here.first
  }

  /** What it's doing in this chat, or nil when what's known is about something else it's on. */
  func doing(_ agentId: String, in channelId: String, thread: String? = nil) -> String? {
    guard let run = run(of: agentId, in: channelId, thread: thread), activityRun[agentId] == run.runId else { return nil }
    return activity[agentId]
  }

  /** Runs working in threads of this channel. */
  func threadRuns(in channelId: String) -> [RunPlace] {
    runPlaces.filter { $0.channelId == channelId && $0.threadId != nil }
  }

  /** The agents of these runs that are at work, each once. */
  func agents(of runs: [RunPlace]) -> [Agent] {
    if runs.isEmpty { return [] }
    let ids = Set(runs.map(\.agentId))
    return agents.filter { ids.contains($0.id) && $0.status == .busy }
  }

  /** A run event: where it is, and whether it's one not seen before. */
  @discardableResult
  func trackRun(_ run: RunPlace) -> Bool {
    let new = runNow[run.runId] == nil
    if new { runNow[run.runId] = RunNow() }
    if let i = runPlaces.firstIndex(where: { $0.runId == run.runId }) {
      if runPlaces[i] != run { runPlaces[i] = run }
    } else {
      runPlaces.append(run)
    }
    return new
  }

  func noteRun(_ runId: String, activity: String?, step: String?) {
    guard var now = runNow[runId] else { return }
    now.activity = activity
    if let step, now.steps.last != step { now.steps = Array((now.steps + [step]).suffix(30)) }
    runNow[runId] = now
  }

  /**
   * The agent-wide values other screens read follow one run, the one at the top of a chat else the
   * oldest, so two runs at once don't flip them back and forth with every word.
   */
  func projectRun(_ agentId: String) {
    let mine = runPlaces.filter { $0.agentId == agentId }
    let front = mine.first { $0.threadId == nil } ?? mine.first
    note(\.activityChannel, agentId, front?.channelId)
    note(\.activityThread, agentId, front?.threadId)
    note(\.activityPath, agentId, front?.path)
    note(\.activity, agentId, front.flatMap { runNow[$0.runId]?.activity })
    // with nowhere left it keeps its last steps until it's no longer busy
    guard let front, let now = runNow[front.runId] else { return }
    note(\.activityRun, agentId, front.runId)
    note(\.activitySteps, agentId, now.steps)
    note(\.activitySince, agentId, now.since)
  }

  /** It said something there: the run that was writing there shows no more. Its other runs go on. */
  func leftRun(agent agentId: String, channel: String, thread: String?) {
    let here = { (p: RunPlace) in p.agentId == agentId && p.channelId == channel && p.threadId == thread }
    if runPlaces.contains(where: here) { runPlaces.removeAll(where: here) }
    projectRun(agentId)
  }

  /** A run that's over (stopped, paused or done), whatever else its agent is doing. */
  func endRun(_ runId: String) {
    guard let place = runPlaces.first(where: { $0.runId == runId }) else { return }
    runPlaces.removeAll { $0.runId == runId }
    if liveRuns[runId] != nil { liveRuns[runId] = nil }
    projectRun(place.agentId)
  }

  /** The agent isn't busy any more: nothing of it is running. */
  func endRuns(agent agentId: String) {
    for p in runPlaces where p.agentId == agentId { runNow[p.runId] = nil }
    if let run = activityRun[agentId] { runNow[run] = nil }
    if runPlaces.contains(where: { $0.agentId == agentId }) { runPlaces.removeAll { $0.agentId == agentId } }
    activity[agentId] = nil
    activityChannel[agentId] = nil
    activityThread[agentId] = nil
    activityPath[agentId] = nil
    activitySteps[agentId] = nil
    activityRun[agentId] = nil
    activitySince[agentId] = nil
  }

  func clearRuns() {
    if !runPlaces.isEmpty { runPlaces = [] }
    runNow = [:]
  }

  /** What was going before this phone heard any of it (after opening the app, or a reconnect). */
  func seedRuns(_ sessions: [AgentSession]) {
    for s in sessions where s.state == "working" && !s.background && !runPlaces.contains(where: { $0.runId == s.runId }) {
      trackRun(RunPlace(runId: s.runId, agentId: s.agentId, channelId: s.channelId, threadId: s.threadId, path: s.threadId.map { [$0] } ?? []))
      noteRun(s.runId, activity: s.step, step: nil)
      projectRun(s.agentId)
    }
  }

  /** Whether words or work in this place belong on the chat's own bubble: a session in a DM is its own place. */
  func showsOnChat(_ channelId: String, thread: String?) -> Bool {
    thread == nil || !(channels.first { $0.id == channelId }.map { dmAgent($0) != nil } ?? false)
  }
}
