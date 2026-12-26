import Foundation

/**
 * What the hub sends widgets (GET /api/widgets/snapshot). The TypeScript side is
 * packages/core/src/widgets.ts; WispTests decode JSON the hub's own tests wrote.
 *
 * Everything in WidgetShared builds without the app: a widget extension compiles this same folder.
 * Decoding forgives what a newer hub adds, so an older widget still draws.
 */
struct WidgetSnapshot: Codable, Hashable, Sendable {
  var v: Int
  var agents: [WidgetAgent]
  var counts: WidgetCounts
  var needsYou: [WidgetNeed]
  var widgets: [CustomWidget]

  init(v: Int = 1, agents: [WidgetAgent] = [], counts: WidgetCounts = .init(), needsYou: [WidgetNeed] = [], widgets: [CustomWidget] = []) {
    self.v = v; self.agents = agents; self.counts = counts; self.needsYou = needsYou; self.widgets = widgets
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    v = try c.decode(Int.self, forKey: .v)
    agents = try c.decode([WidgetAgent].self, forKey: .agents)
    counts = try c.decode(WidgetCounts.self, forKey: .counts)
    needsYou = (try c.decode([Skippable<WidgetNeed>].self, forKey: .needsYou)).compactMap(\.value)
    // a kind this version can't draw is left out, not a reason to show nothing
    widgets = (try c.decode([Skippable<CustomWidget>].self, forKey: .widgets)).compactMap(\.value)
  }

  /** The agent a one-agent widget shows: the chosen one, else whoever most needs looking at. */
  func agent(_ id: String?) -> WidgetAgent? { agents.first { $0.id == id } ?? agents.first }
  func widget(_ id: String?) -> CustomWidget? { widgets.first { $0.id == id } ?? widgets.first }
}

private struct Skippable<T: Codable & Hashable & Sendable>: Codable, Hashable, Sendable {
  var value: T?
  init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

struct WidgetCounts: Codable, Hashable, Sendable {
  var working = 0
  var waiting = 0
  var idle = 0
  var needsYou = 0
}

/** The parts of an agent's look a widget draws its bubble from. */
struct WidgetLook: Codable, Hashable, Sendable {
  var color: String
  var color2: String? = nil
  var bubble: String? = nil
  var eyes: String? = nil
  var parts: Bool? = nil
  /** a hub file; fetch it from /api/widgets/agents/<id>/photo */
  var photo: String? = nil
}

struct WidgetAgent: Codable, Hashable, Sendable, Identifiable {
  enum State: String, Codable, Sendable {
    case working, waiting, idle
    init(from decoder: Decoder) throws { self = State(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .idle }
  }
  var id: String
  var name: String
  var look: WidgetLook
  var state: State
  var line: String? = nil
  /** since when it's been doing that (ISO 8601) */
  var since: String? = nil
  var channelId: String? = nil

  var sinceDate: Date? { since.flatMap(WidgetDates.parse) }
}

struct WidgetChoice: Codable, Hashable, Sendable, Identifiable {
  var id: String
  var label: String
  /** true: tapping it opens the app instead of answering */
  var openInApp: Bool
}

/** Something waiting on the person. */
struct WidgetNeed: Codable, Hashable, Sendable, Identifiable {
  enum Kind: String, Codable, Sendable { case approval, question, help }
  var id: String
  var kind: Kind
  var agentId: String
  var text: String
  var choices: [WidgetChoice]
  var openInApp: Bool
  var channelId: String
  var threadId: String? = nil
  var createdAt: String
}

/** A widget an agent made for its person. */
struct CustomWidget: Codable, Hashable, Sendable, Identifiable {
  struct Row: Codable, Hashable, Sendable {
    var label: String
    var value: String? = nil
    var done: Bool? = nil
  }

  enum Content: Hashable, Sendable {
    case number(value: String, caption: String?, progress: Double?)
    case progress(current: Double, total: Double, unit: String?, caption: String?)
    case list([Row])
    case note(String)
    case countdown(until: String, caption: String?)
  }

  var id: String
  var agentId: String
  var key: String
  var title: String
  var channelId: String?
  var updatedAt: String
  var staleAfter: String?
  var content: Content

  var staleDate: Date? { staleAfter.flatMap(WidgetDates.parse) }
  var untilDate: Date? { if case .countdown(let until, _) = content { WidgetDates.parse(until) } else { nil } }

  private enum Keys: String, CodingKey {
    case id, agentId, key, title, channelId, updatedAt, staleAfter, kind, value, caption, progress, current, total, unit, items, text, until
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    id = try c.decode(String.self, forKey: .id)
    agentId = try c.decode(String.self, forKey: .agentId)
    key = try c.decode(String.self, forKey: .key)
    title = try c.decode(String.self, forKey: .title)
    channelId = try c.decodeIfPresent(String.self, forKey: .channelId)
    updatedAt = try c.decode(String.self, forKey: .updatedAt)
    staleAfter = try c.decodeIfPresent(String.self, forKey: .staleAfter)
    let caption = try c.decodeIfPresent(String.self, forKey: .caption)
    switch try c.decode(String.self, forKey: .kind) {
    case "number": content = .number(value: try c.decode(String.self, forKey: .value), caption: caption, progress: try c.decodeIfPresent(Double.self, forKey: .progress))
    case "progress": content = .progress(current: try c.decode(Double.self, forKey: .current), total: try c.decode(Double.self, forKey: .total), unit: try c.decodeIfPresent(String.self, forKey: .unit), caption: caption)
    case "list": content = .list(try c.decode([Row].self, forKey: .items))
    case "note": content = .note(try c.decode(String.self, forKey: .text))
    case "countdown": content = .countdown(until: try c.decode(String.self, forKey: .until), caption: caption)
    case let other: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown widget kind \(other)")
    }
  }

  func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: Keys.self)
    try c.encode(id, forKey: .id)
    try c.encode(agentId, forKey: .agentId)
    try c.encode(key, forKey: .key)
    try c.encode(title, forKey: .title)
    try c.encodeIfPresent(channelId, forKey: .channelId)
    try c.encode(updatedAt, forKey: .updatedAt)
    try c.encodeIfPresent(staleAfter, forKey: .staleAfter)
    switch content {
    case .number(let value, let caption, let progress):
      try c.encode("number", forKey: .kind); try c.encode(value, forKey: .value)
      try c.encodeIfPresent(caption, forKey: .caption); try c.encodeIfPresent(progress, forKey: .progress)
    case .progress(let current, let total, let unit, let caption):
      try c.encode("progress", forKey: .kind); try c.encode(current, forKey: .current); try c.encode(total, forKey: .total)
      try c.encodeIfPresent(unit, forKey: .unit); try c.encodeIfPresent(caption, forKey: .caption)
    case .list(let rows): try c.encode("list", forKey: .kind); try c.encode(rows, forKey: .items)
    case .note(let text): try c.encode("note", forKey: .kind); try c.encode(text, forKey: .text)
    case .countdown(let until, let caption):
      try c.encode("countdown", forKey: .kind); try c.encode(until, forKey: .until); try c.encodeIfPresent(caption, forKey: .caption)
    }
  }
}

enum WidgetDates {
  static func parse(_ s: String) -> Date? {
    (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s)) ?? (try? Date.ISO8601FormatStyle().parse(s))
  }
}
