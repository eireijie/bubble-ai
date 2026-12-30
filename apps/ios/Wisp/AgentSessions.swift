import SwiftUI

/**
 * What agents are working on (GET /api/sessions): one row for each chat or thread an agent works in, with
 * its helpers. One agent can have several at once, all with the same memory, skills and apps. The store
 * loads the list with everything else and the live connection keeps it current.
 */
struct AgentHelper: Codable, Identifiable, Equatable, Sendable {
  var id: String
  var name: String
  var task: String
  /** working, done, failed or stopped */
  var state: String
  var step: String?
  var startedAt: String
  var endedAt: String?
}

struct AgentSession: Codable, Identifiable, Equatable, Hashable, Sendable {
  struct App: Codable, Equatable, Sendable { var harness: String; var label: String; var model: String? }
  struct Device: Codable, Equatable, Sendable { var id: String; var name: String; var online: Bool }

  /** one agent in one chat or thread: stays the same from one piece of work to the next */
  var id: String
  var runId: String
  var agentId: String
  var agentName: String
  var channelId: String
  /** the thread it lives in; none for the agent's main chat (or a team's) */
  var threadId: String?
  var channelName: String
  var dm: Bool
  /** what it's called: the words that started it */
  var title: String?
  /** what it was asked last */
  var asked: String
  /** the last thing the agent said in it, short: what a finished one shows */
  var last: String?
  /** working, waiting, paused, queued, done, failed or stopped */
  var state: String
  var note: String?
  var messagesWaiting: Int?
  var app: App
  var device: Device?
  var startedAt: String
  var finishedAt: String?
  var lastActivityAt: String
  var step: String?
  var subAgents: [AgentHelper]
  var background: Bool
  var retryable: Bool
  /** something new in it you haven't opened */
  var unread: Bool?

  func hash(into hasher: inout Hasher) { hasher.combine(id) }

  var name: String { title.flatMap { $0.isEmpty ? nil : $0 } ?? (asked.isEmpty ? "Chat" : asked) }
  var working: Bool { state == "working" }
  var paused: Bool { state == "paused" }
  /** at work, waiting for you or its turn, or paused: not over */
  var going: Bool { ["working", "waiting", "paused", "queued"].contains(state) }
  var isToday: Bool { Wire.date(finishedAt ?? lastActivityAt).map { Calendar.current.isDateInToday($0) } ?? false }

  /** The line under its name while it's going: "3 helpers on it", "Paused. 2 messages waiting", what it does now. */
  var line: String {
    switch state {
    case "paused":
      let n = messagesWaiting ?? 0
      return n == 0 ? "Paused" : "Paused. \(n) \(n == 1 ? "message" : "messages") waiting"
    case "waiting": return note.flatMap { $0.isEmpty ? nil : $0 } ?? "Needs you"
    case "queued": return note ?? "Waiting for its turn."
    case "failed": return note ?? "It didn't work"
    case "stopped": return note ?? "Stopped"
    case "working":
      let on = subAgents.count
      if subAgents.contains(where: { $0.state == "working" }) { return on == 1 ? "1 helper on it" : "\(on) helpers on it" }
      return step ?? "Thinking"
    default: return last ?? asked
    }
  }

  /** 4:12, or 1:03:20 past an hour, for one that's working. */
  func clock(_ now: Date = Date()) -> String {
    guard let start = Wire.date(startedAt) else { return "" }
    let s = max(0, Int(now.timeIntervalSince(start)))
    let tail = String(format: "%02d:%02d", (s / 60) % 60, s % 60)
    return s >= 3600 ? "\(s / 3600):\(tail)" : String(format: "%d:%02d", s / 60, s % 60)
  }

  static func order(_ a: AgentSession, _ b: AgentSession) -> Bool {
    let rank = ["working": 0, "waiting": 1, "paused": 2, "queued": 3]
    let (x, y) = (rank[a.state] ?? 4, rank[b.state] ?? 4)
    if x != y { return x < y }
    return a.lastActivityAt != b.lastActivityAt ? a.lastActivityAt > b.lastActivityAt : a.id < b.id
  }
}

/** The list itself, kept apart from the store's own values so a step only redraws what shows sessions. */
@MainActor @Observable
final class SessionList {
  private(set) var all: [AgentSession] = [] {
    didSet {
      // kept apart, so a chat's list only hears of it when a helper card under a message comes or goes
      let next = HelperEnd.of(all)
      if next != ended { ended = next }
    }
  }
  private(set) var loaded = false
  /** why the list couldn't be loaded */
  var error: String?
  /** finished work that had helpers: its card stays under the message it ended on */
  private(set) var ended: [HelperEnd] = []
  /** what each run has done, oldest first, in the hub's plain words */
  private(set) var steps: [String: [String]] = [:]
  /** runs that have used a computer: the card stays while they go on */
  private(set) var usedComputer: Set<String> = []
  /** a line under one row: a Stop that failed, a device that is offline */
  var notes: [String: String] = [:]
  private(set) var busy: Set<String> = []
  private struct Changed: Decodable { var session: AgentSession }
  private struct Removed: Decodable { var id: String }
  private struct Progress: Decodable { var id: String; var runId: String; var step: String?; var lastActivityAt: String; var subAgents: [AgentHelper]? }
  struct Page: Decodable { var sessions: [AgentSession] }

  /** Agents at work anywhere, paused ones left out. */
  var working: [AgentSession] { all.filter(\.working) }
  func of(_ agentId: String) -> [AgentSession] { all.filter { $0.agentId == agentId && !$0.background } }
  func going(_ agentId: String) -> [AgentSession] { of(agentId).filter(\.going) }
  func one(_ channelId: String, thread: String?, agent: String? = nil) -> AgentSession? {
    all.first { $0.channelId == channelId && $0.threadId == thread && (agent == nil || $0.agentId == agent) }
  }

  func set(_ list: [AgentSession]) {
    let next = list.sorted(by: AgentSession.order)
    if next != all { all = next }
    loaded = true
    error = nil
    for s in next where s.going { note(s.step, run: s.runId) }
  }
  /** One agent's older ones, added to what's already here. */
  func merge(_ list: [AgentSession]) {
    let ids = Set(list.map(\.id))
    let next = (all.filter { !ids.contains($0.id) } + list).sorted(by: AgentSession.order)
    if next != all { all = next }
  }
  func clear() { all = []; loaded = false; error = nil; notes = [:]; busy = []; steps = [:]; usedComputer = [] }

  /** A step a run is on, added once. */
  func note(_ step: String?, run: String) {
    guard let step, !step.isEmpty else { return }
    if step == "Using its computer" && !usedComputer.contains(run) { usedComputer.insert(run) }
    if steps[run]?.last != step { steps[run] = Array(((steps[run] ?? []) + [step]).suffix(50)) }
  }

  /** The steps the hub kept for a run, then whatever came in live since. */
  func load(steps fetched: [String], run: String) {
    var next: [String] = []
    for step in fetched where !step.isEmpty && next.last != step { next.append(step) }
    let live = steps[run] ?? []
    if let last = live.last, next.last != last { next.append(last) }
    if fetched.contains("Using its computer") && !usedComputer.contains(run) { usedComputer.insert(run) }
    if steps[run] != next { steps[run] = next }
  }

  /** A session event from the live connection; false when it's some other event. */
  func handle(_ type: String, _ data: Data) -> Bool {
    let d = Wire.decoder
    switch type {
    case "session_changed":
      if let e = try? d.decode(Changed.self, from: data) {
        let next = (all.filter { $0.id != e.session.id } + [e.session]).sorted(by: AgentSession.order)
        if next != all { all = next }
        if e.session.going { note(e.session.step, run: e.session.runId) }
      }
    case "session_removed":
      if let e = try? d.decode(Removed.self, from: data) { all.removeAll { $0.id == e.id } }
    case "session_progress":
      // a step for a session it doesn't have, or an earlier run of it, changes nothing
      guard let e = try? d.decode(Progress.self, from: data), let i = all.firstIndex(where: { $0.id == e.id && $0.runId == e.runId }) else { return true }
      var s = all[i]
      s.step = e.step
      s.lastActivityAt = e.lastActivityAt
      for h in e.subAgents ?? [] { if let k = s.subAgents.firstIndex(where: { $0.id == h.id }) { s.subAgents[k] = h } else { s.subAgents.append(h) } }
      if s != all[i] { all[i] = s }
      note(e.step, run: e.runId)
    default: return false
    }
    return true
  }

  fileprivate func begin(_ id: String) -> Bool { busy.insert(id).inserted }
  fileprivate func end(_ id: String) { busy.remove(id) }
  fileprivate func markRead(_ id: String) { if let i = all.firstIndex(where: { $0.id == id && $0.unread == true }) { all[i].unread = nil } }
}

/** When a finished piece of work with helpers ran, to put its card under the right message. */
struct HelperEnd: Equatable {
  var id: String
  var channelId: String
  var threadId: String?
  var startedAt: String
  var finishedAt: String

  static func of(_ all: [AgentSession]) -> [HelperEnd] {
    all.compactMap { s in
      guard !s.going, !s.subAgents.isEmpty, let end = s.finishedAt else { return nil }
      return HelperEnd(id: s.id, channelId: s.channelId, threadId: s.threadId, startedAt: s.startedAt, finishedAt: end)
    }
  }

  /** Message id → the sessions whose helpers go under it: the last one written by the time they ended. */
  static func spots(_ ends: [HelperEnd], in messages: [Message]) -> [String: [String]] {
    var out: [String: [String]] = [:]
    for e in ends {
      // the reply is saved a moment after the run is marked over
      guard let end = Wire.date(e.finishedAt)?.addingTimeInterval(5), let start = Wire.date(e.startedAt)?.addingTimeInterval(-60),
            let at = messages.last(where: { $0.date <= end }), at.date >= start else { continue }
      out[at.id, default: []].append(e.id)
    }
    return out
  }
}

extension Store {
  func refreshWork() async {
    guard role != "guest" else { return }
    do {
      let page: SessionList.Page = try await fetch { try await $0.get("/api/sessions", ["limit": "200"]) }
      work.set(page.sessions)
      seedRuns(page.sessions)
    } catch is Stale {
    } catch { if !work.loaded { work.error = error.localizedDescription } }
  }

  /** Everything one agent has worked on, for its sessions page. */
  func refreshSessions(of agentId: String) async {
    guard role != "guest" else { return }
    do {
      let page: SessionList.Page = try await fetch { try await $0.get("/api/sessions", ["agent": agentId, "limit": "200"]) }
      if work.loaded { work.merge(page.sessions) } else { await refreshWork(); work.merge(page.sessions) }
    } catch is Stale {
    } catch { if !work.loaded { work.error = error.localizedDescription } }
  }

  /** What a session has done so far; live events add to it. */
  func loadSteps(_ s: AgentSession) async {
    struct Step: Decodable { var text: String; var subAgentId: String? }
    struct One: Decodable { var steps: [Step] }
    guard let one: One = try? await fetch({ try await $0.get("/api/sessions/\(s.id)") }) else { return }
    work.load(steps: one.steps.filter { $0.subAgentId == nil }.map(\.text), run: s.runId)
  }

  private struct Answer: Decodable { var message: String?; var offline: [String]? }

  private func act(_ s: AgentSession, _ what: String, failed: String) async {
    guard work.begin(s.id) else { return }
    defer { work.end(s.id) }
    work.notes[s.id] = nil
    do {
      let res: Answer = try await fetch { try await $0.post("/api/sessions/\(s.id)/\(what)", Empty()) }
      // it simply worked: the row already shows it. Only a computer that's away is worth a line
      if let away = res.offline, !away.isEmpty { work.notes[s.id] = res.message }
    } catch { work.notes[s.id] = "\(failed) \(error.localizedDescription)" }
  }

  func pause(_ s: AgentSession) async { await act(s, "pause", failed: "Couldn't pause it.") }
  func resume(_ s: AgentSession) async { await act(s, "resume", failed: "Couldn't resume it.") }
  func stop(_ s: AgentSession) async { await act(s, "stop", failed: "Couldn't stop it.") }
  func retry(_ s: AgentSession) async { await act(s, "retry", failed: "Couldn't try again.") }
  /** A chat that's over: the agent's next reply there starts clean. */
  func startFresh(_ s: AgentSession) async { await act(s, "fresh", failed: "Couldn't start fresh.") }

  /** Every agent at once (owners only). What the hub said, when there's something to say. */
  func stopEverything() async throws -> String? {
    struct Confirm: Encodable { var confirm = true }
    let res: Answer = try await fetch { try await $0.post("/api/sessions/stop-all", Confirm()) }
    await refreshWork()
    return (res.offline ?? []).isEmpty ? nil : res.message
  }

  /** Give an agent something else to do while it goes on with the rest: a new session, opened by this message. */
  func startSession(with agentId: String, text: String, fileIds: [String] = []) async throws -> ThreadRef {
    struct Body: Encodable { var text: String; var fileIds: [String] }
    struct Started: Decodable { var channelId: String; var threadId: String; var message: Message }
    let s: Started = try await fetch { try await $0.post("/api/agents/\(agentId)/sessions", Body(text: text, fileIds: fileIds)) }
    roots[s.threadId] = s.message
    return ThreadRef(channelId: s.channelId, rootId: s.threadId)
  }

  /** You opened it: nothing in it is new any more, here or on your other screens. */
  func readSession(_ s: AgentSession) {
    guard s.unread == true else { return }
    work.markRead(s.id)
    Task {
      let _: Data? = try? await fetch { try await $0.post("/api/sessions/\(s.id)/read", Empty()) }
    }
  }
}
