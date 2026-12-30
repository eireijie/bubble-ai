import Foundation

// Teach a task: what a person did once, step by step (a recording), and the plan made from it, which
// they read, change, try and save as a skill (packages/core/src/taught.ts and taught-view.ts). What goes
// in a password, code or card box is never recorded: the recorder leaves it out (TeachRecorder.swift),
// `cleaned` drops it again before anything is sent, and the server a third time.
// No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** Fields a newer server sends that this version doesn't know, kept as they came: a plan saved from here loses nothing. */
struct AnyKey: CodingKey {
  var stringValue: String
  var intValue: Int? { nil }
  init(_ s: String) { stringValue = s }
  init?(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { nil }
}

/** Any JSON value, kept as it came. */
indirect enum KeptValue: Codable, Hashable, Sendable {
  case string(String), number(Double), bool(Bool), array([KeptValue]), object([String: KeptValue]), null

  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() { self = .null }
    else if let v = try? c.decode(Bool.self) { self = .bool(v) }
    else if let v = try? c.decode(Double.self) { self = .number(v) }
    else if let v = try? c.decode(String.self) { self = .string(v) }
    else if let v = try? c.decode([KeptValue].self) { self = .array(v) }
    else { self = .object(try c.decode([String: KeptValue].self)) }
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .string(let v): try c.encode(v)
    case .number(let v): if v == v.rounded(), abs(v) < 1e15 { try c.encode(Int(v)) } else { try c.encode(v) }
    case .bool(let v): try c.encode(v)
    case .array(let v): try c.encode(v)
    case .object(let v): try c.encode(v)
    case .null: try c.encodeNil()
    }
  }
}

private extension KeyedDecodingContainer where K == AnyKey {
  func opt<T: Decodable>(_ key: String, _ type: T.Type = T.self) -> T? { (try? decodeIfPresent(T.self, forKey: AnyKey(key))) ?? nil }
  func rest(_ known: Set<String>) -> [String: KeptValue] {
    var out: [String: KeptValue] = [:]
    for key in allKeys where !known.contains(key.stringValue) { out[key.stringValue] = try? decode(KeptValue.self, forKey: key) }
    return out
  }
}

/** What a step was done to: the thing itself, so it's found again when it moves. */
struct TaughtTarget: Codable, Hashable, Sendable {
  var app: String? = nil
  var window: String? = nil
  var url: String? = nil
  var role: String? = nil
  var name: String? = nil
  var path: [String]? = nil
  var selector: String? = nil
  /** where it was, as fractions of what was recorded */
  var part: ScreenRect? = nil
  var extra: [String: KeptValue] = [:]
}

extension TaughtTarget {
  private static let known: Set<String> = ["app", "window", "url", "role", "name", "path", "selector", "part"]
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    self.init(app: c.opt("app"), window: c.opt("window"), url: c.opt("url"), role: c.opt("role"), name: c.opt("name"), path: c.opt("path"), selector: c.opt("selector"), part: c.opt("part"), extra: c.rest(Self.known))
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: AnyKey.self)
    for (k, v) in extra { try c.encode(v, forKey: AnyKey(k)) }
    try c.encodeIfPresent(app, forKey: AnyKey("app"))
    try c.encodeIfPresent(window, forKey: AnyKey("window"))
    try c.encodeIfPresent(url, forKey: AnyKey("url"))
    try c.encodeIfPresent(role, forKey: AnyKey("role"))
    try c.encodeIfPresent(name, forKey: AnyKey("name"))
    try c.encodeIfPresent(path, forKey: AnyKey("path"))
    try c.encodeIfPresent(selector, forKey: AnyKey("selector"))
    try c.encodeIfPresent(part, forKey: AnyKey("part"))
  }
}

/** One recorded step. */
struct TaughtStep: Codable, Hashable, Identifiable, Sendable {
  enum Kind: String, Codable, Sendable { case click, doubleClick = "double_click", rightClick = "right_click", drag, scroll, fill, key, open, `switch`, file, say, note }
  enum Direction: String, Codable, Sendable { case up, down, left, right }

  var id: String
  /** ms since it began, pauses left out */
  var at: Double
  var kind: Kind
  var on: TaughtTarget? = nil
  /** fill: what the box said at the end; say and note: their words; file: its name; open: the address or app */
  var text: String? = nil
  /** a password, a code, a card: that it was filled in is kept, what it was never is */
  var secret: Bool? = nil
  var keys: String? = nil
  var direction: Direction? = nil
  var to: TaughtTarget? = nil
  /** they marked it as the part that matters */
  var important: Bool? = nil
  /** they left it out: kept so it can be put back, never used */
  var left: Bool? = nil
  var before: String? = nil
  var after: String? = nil
  var imageFileId: String? = nil

  /** What a private step may say: that something was filled in, where, and when (core cleanStep). */
  var cleaned: TaughtStep {
    var s = self
    if s.secret == true {
      s.text = nil; s.keys = nil; s.before = nil; s.after = nil; s.imageFileId = nil
    } else if s.kind == .open, let t = s.text, t.lowercased().hasPrefix("http:") || t.lowercased().hasPrefix("https:") {
      s.text = ScreenPick.address(t)
    }
    return s
  }
}

struct Recording: Codable, Hashable, Sendable {
  /** where it was done: the person's own computer ("mine"), or an agent's ("computer") */
  struct On: Codable, Hashable, Sendable { var kind: String; var device: String? = nil; var computerId: String? = nil }
  static let mostSteps = 500

  var name: String = ""
  var on: On
  var steps: [TaughtStep]
  var durationMs: Double
}

extension Recording {
  private enum K: String, CodingKey { case name, on, steps, durationMs }
  init(from decoder: Decoder) throws {
    struct Lossy: Decodable { var step: TaughtStep?; init(from d: Decoder) throws { step = try? TaughtStep(from: d) } }
    let c = try decoder.container(keyedBy: K.self)
    self.init(name: (try? c.decode(String.self, forKey: .name)) ?? "", on: (try? c.decode(On.self, forKey: .on)) ?? On(kind: "mine"),
              steps: ((try? c.decode([Lossy].self, forKey: .steps)) ?? []).compactMap(\.step), durationMs: (try? c.decode(Double.self, forKey: .durationMs)) ?? 0)
  }
}

/** Something that changes from one time to the next: {{date}} in a step's words. */
struct PlanInput: Codable, Hashable, Identifiable, Sendable {
  /** "text", "date", "number", "choice" or "file"; one a newer server has stays as it came */
  var key: String
  var label: String
  var kind: String = "text"
  /** what it was when they showed it */
  var example: String? = nil
  /** used when nobody says otherwise; dates may be words: "yesterday" */
  var usual: String? = nil
  var choices: [String]? = nil
  var extra: [String: KeptValue] = [:]
  var id: String { key }
}

extension PlanInput {
  private static let known: Set<String> = ["key", "label", "kind", "example", "usual", "choices"]
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    self.init(key: try c.decode(String.self, forKey: AnyKey("key")), label: c.opt("label") ?? "", kind: c.opt("kind") ?? "text", example: c.opt("example"), usual: c.opt("usual"), choices: c.opt("choices"), extra: c.rest(Self.known))
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: AnyKey.self)
    for (k, v) in extra { try c.encode(v, forKey: AnyKey(k)) }
    try c.encode(key, forKey: AnyKey("key"))
    try c.encode(label, forKey: AnyKey("label"))
    try c.encode(kind, forKey: AnyKey("kind"))
    try c.encodeIfPresent(example, forKey: AnyKey("example"))
    try c.encodeIfPresent(usual, forKey: AnyKey("usual"))
    try c.encodeIfPresent(choices, forKey: AnyKey("choices"))
  }
}

struct PlanStep: Codable, Hashable, Identifiable, Sendable {
  var id: String
  /** one plain sentence, with {{inputs}} in it: "Pick {{date}} in the date box" */
  var say: String
  var on: TaughtTarget? = nil
  /** done only when this is so: "there are more pages" */
  var when: String? = nil
  /** how it knows the step worked: "the file sales.csv is in Downloads" */
  var check: String? = nil
  /** what to do when it doesn't work: "ask", "again", "skip" or "stop" */
  var otherwise: String = "ask"
  /** sends, buys, deletes or changes something for good: always asked about first */
  var final: Bool? = nil
  /** a faster way than the screen, when the agent knows one */
  var instead: String? = nil
  /** the recorded steps it came from */
  var from: [String] = []
  var extra: [String: KeptValue] = [:]
}

extension PlanStep {
  private static let known: Set<String> = ["id", "say", "on", "when", "check", "otherwise", "final", "instead", "from"]
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    self.init(id: try c.decode(String.self, forKey: AnyKey("id")), say: c.opt("say") ?? "", on: try c.decodeIfPresent(TaughtTarget.self, forKey: AnyKey("on")), when: c.opt("when"), check: c.opt("check"), otherwise: c.opt("otherwise") ?? "ask",
              final: c.opt("final"), instead: c.opt("instead"), from: c.opt("from") ?? [], extra: c.rest(Self.known))
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: AnyKey.self)
    for (k, v) in extra { try c.encode(v, forKey: AnyKey(k)) }
    try c.encode(id, forKey: AnyKey("id"))
    try c.encode(say, forKey: AnyKey("say"))
    try c.encodeIfPresent(on, forKey: AnyKey("on"))
    try c.encodeIfPresent(when, forKey: AnyKey("when"))
    try c.encodeIfPresent(check, forKey: AnyKey("check"))
    try c.encode(otherwise, forKey: AnyKey("otherwise"))
    try c.encodeIfPresent(final, forKey: AnyKey("final"))
    try c.encodeIfPresent(instead, forKey: AnyKey("instead"))
    try c.encode(from, forKey: AnyKey("from"))
  }
}

struct TaskPlan: Codable, Hashable, Sendable {
  var name: String
  var description: String = ""
  /** what a person may say to have it done */
  var says: [String] = []
  var inputs: [PlanInput] = []
  var steps: [PlanStep]
  /** what it hands over at the end */
  var result: String = ""
  /** apps and connected services it needs, by name */
  var needs: [String] = []
  /** sign-ins it uses, by the name they have in the Vault: never what's in them */
  var logins: [String] = []
  /** where it runs: "own" (the agent's computer) or "mine" (together, on this person's Mac) */
  var runs: String = "own"
  var extra: [String: KeptValue] = [:]
}

extension TaskPlan {
  private static let known: Set<String> = ["name", "description", "says", "inputs", "steps", "result", "needs", "logins", "runs"]
  /** Strict about its steps and what changes each time: a plan read with some missing, then saved, would lose them. */
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: AnyKey.self)
    self.init(name: c.opt("name") ?? "", description: c.opt("description") ?? "", says: c.opt("says") ?? [], inputs: try c.decodeIfPresent([PlanInput].self, forKey: AnyKey("inputs")) ?? [],
              steps: try c.decode([PlanStep].self, forKey: AnyKey("steps")), result: c.opt("result") ?? "", needs: c.opt("needs") ?? [], logins: c.opt("logins") ?? [], runs: c.opt("runs") ?? "own", extra: c.rest(Self.known))
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: AnyKey.self)
    for (k, v) in extra { try c.encode(v, forKey: AnyKey(k)) }
    try c.encode(name, forKey: AnyKey("name"))
    try c.encode(description, forKey: AnyKey("description"))
    try c.encode(says, forKey: AnyKey("says"))
    try c.encode(inputs, forKey: AnyKey("inputs"))
    try c.encode(steps, forKey: AnyKey("steps"))
    try c.encode(result, forKey: AnyKey("result"))
    try c.encode(needs, forKey: AnyKey("needs"))
    try c.encode(logins, forKey: AnyKey("logins"))
    try c.encode(runs, forKey: AnyKey("runs"))
  }
}

/** A taught task as the app shows it (GET /api/taught/:id). Only the server writes one, so it's only ever read. */
struct TaughtTask: Decodable, Identifiable, Equatable, Sendable {
  struct Tried: Codable, Equatable, Sendable {
    struct Step: Codable, Equatable, Sendable { var id: String; var ok: Bool; var why: String? }
    var version: Int
    var at: String
    var ok: Bool
    var steps: [Step]
  }
  /** where the agent was asked: a session of its own in its teacher's chat with it */
  struct Chat: Codable, Equatable, Sendable { var channelId: String; var threadId: String }
  struct Schedule: Codable, Equatable, Sendable {
    var routineId: String
    /** false: off, or still waiting for someone to look it over */
    var enabled: Bool
    var schedule: String
    var timezone: String
    /** the version it runs; nil: nobody has looked it over yet */
    var version: Int?
    var inputs: [String: String]?
  }
  /** `step`: one being tried, nil for all of it; `status`: "waiting" or "running" */
  struct Trying: Codable, Equatable, Sendable { var id: String; var step: String?; var status: String; var since: String }
  /** `status`: "worked" or "failed" */
  struct LastTry: Codable, Equatable, Sendable { var id: String; var step: String?; var status: String; var note: String?; var at: String }

  var id: String
  var agentId: String
  var createdBy: String
  /** "draft": the agent is still writing the plan; "review": theirs to read and save; "saved": a skill */
  var status: String
  var plan: TaskPlan?
  /** in a list its steps are left out: `recorded` says how many there were */
  var recording: Recording
  var skillId: String?
  var tried: Tried?
  var version: Int
  var createdAt: String
  var updatedAt: String
  var recorded: Int?
  /** the agent is writing (or rewriting) the plan now, or waiting for an answer before it hands one in */
  var writing: Bool
  /** why there's no plan yet (or no new one) */
  var stopped: String?
  var chat: Chat?
  /** the plan differs from the last save (or has never been saved) */
  var changed: Bool
  var schedule: Schedule?
  var trying: Trying?
  var lastTry: LastTry?
}

/** A saved version (GET /api/taught/:id/versions). */
struct TaughtVersion: Decodable, Identifiable, Equatable, Sendable {
  struct By: Codable, Equatable, Sendable { var kind: String; var id: String }
  var version: Int
  var plan: TaskPlan
  var by: By
  var createdAt: String
  var id: Int { version }
}

/** What POST /api/taught/:id/try answers. `say`: a task on their own computer starts when that sentence is sent. */
struct TaughtTryStarted: Decodable, Equatable, Sendable {
  var tryId: String
  var status: String
  var channelId: String
  var threadId: String?
  var messageId: String?
  var say: String?
}

/** What GET /api/taught/may answers: could this person show this agent a task now? */
struct TaughtMay: Decodable, Equatable, Sendable {
  var ok: Bool
  var why: String?
  var screen: Bool?
}
