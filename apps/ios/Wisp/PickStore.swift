import Foundation
import Observation

/**
 * What's pointed at and waiting in a message box, per box: a chat or a thread as drafts are kept, so a new chat with
 * an agent has its own. In memory only, never on disk. The computer's page hands picks in with `arrive`.
 */
@MainActor @Observable
final class PickStore {
  private(set) var boxes: [String: [DraftPick]] = [:]
  /** boxes something was left out of, for want of room */
  private(set) var left: Set<String> = []

  /** boxes whose message is on its way, however often that chat is open: none is sent twice */
  private(set) var going: Set<String> = []
  /** why the last one didn't go */
  private(set) var problems: [String: String] = [:]
  /** the words that went, for a box of the same chat opened meanwhile: they were its draft too */
  struct Went: Equatable { var n: Int; var words: String }
  private(set) var went: [String: Went] = [:]

  /** false: that box's message is on its way already */
  func begin(_ key: String) -> Bool {
    problems[key] = nil
    return going.insert(key).inserted
  }
  func end(_ key: String, words: String) {
    going.remove(key)
    went[key] = Went(n: (went[key]?.n ?? 0) + 1, words: words)
  }
  func failed(_ key: String, _ why: String) {
    going.remove(key)
    problems[key] = why
  }
  /** What's left of a box's text once `sent` has gone. */
  static func rest(_ text: String, after sent: String) -> String {
    sent.isEmpty || !text.hasPrefix(sent) ? text : String(text.dropFirst(sent.count).drop(while: \.isWhitespace))
  }

  /** A message box's key: the one its draft has. A computer's page sends to the agent's own chat: `key(channel: dm.id)`. */
  static func key(channel: String, thread: String? = nil) -> String { ComposerDrafts.key(channel: channel, thread: thread) }

  func picks(for key: String?) -> [DraftPick] { key.flatMap { boxes[$0] } ?? [] }

  /** Newly pointed at, after what's already in the box, numbered in order. Past nine they're left out, and the box says so. */
  func arrive(_ picks: [DraftPick], for key: String) {
    let next = PickText.addPicks(boxes[key] ?? [], picks)
    boxes[key] = next.picks
    if !next.dropped.isEmpty { left.insert(key) }
  }

  private func put(_ picks: [DraftPick], in key: String) {
    boxes[key] = picks.isEmpty ? nil : picks
    if picks.count < PickText.maxInBox { left.remove(key) }
  }

  /** Takes one off. The words come back with its name where they said its number, and the others' numbers moved up. */
  func remove(_ id: String, from key: String, text: String) -> String {
    let next = PickText.removePick(text: text, picks: picks(for: key), id: id)
    put(next.picks, in: key)
    return next.text
  }

  /** Moves one to another place; the words follow the numbers. */
  func move(_ id: String, to place: Int, in key: String, text: String) -> String {
    let next = PickText.movePick(text: text, picks: picks(for: key), id: id, to: place)
    put(next.picks, in: key)
    return next.text
  }

  func rename(_ id: String, in key: String, to name: String) {
    put(PickText.renamePick(picks(for: key), id: id, name: name), in: key)
  }

  /** These went with a message. Any that came meanwhile stay, numbered from one, and the words follow. */
  func sent(_ ids: Set<String>, from key: String, text: String) -> String {
    var rest = picks(for: key).filter { !ids.contains($0.id) }
    let now = Dictionary(rest.enumerated().map { ($1.n, $0 + 1) }, uniquingKeysWith: { a, _ in a })
    let words = PickText.rewriteNumerals(text, Set(now.keys)) { String(now[$0] ?? $0) }
    for i in rest.indices { rest[i].pick.n = i + 1 }
    put(rest, in: key)
    return words
  }

  /** Signed out, or another organization: nothing of the last one stays. */
  func clear() {
    going = []; problems = [:]; went = [:]
    boxes = [:]
    left = []
  }
}
