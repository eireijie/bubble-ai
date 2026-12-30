// While something plays, "Hey Bubble" isn't listened for: always when it's Bubble AI itself, and for any other app
// when its person chose that. Only the clock is in here, so check/main.swift can try it on made-up times.

/// Whose sound there is to wait for.
enum Playing: String { case own = "speaking", other = "playing" }

struct Quiet {
  /// this long after the last sound (s): the room still rings with it
  static let tail = 1.0
  /// sound that goes on this long is worth a word (s); a chime isn't
  static let long = 2.0

  /// whose sound is waited for now, its tail included
  private(set) var reason: Playing?
  /// it has gone on long enough to say so
  private(set) var lasting = false
  private var since = 0.0
  private var ended: Double?

  /// What plays at `now`. Returns in how many seconds to ask again although nothing changed, or nil.
  mutating func note(_ playing: Playing?, at now: Double) -> Double? {
    if let playing {
      if reason == nil { since = now }
      reason = playing
      ended = nil
      if now - since >= Self.long { lasting = true }
      return lasting ? nil : since + Self.long - now
    }
    guard reason != nil else { return nil }
    let over = (ended ?? now) + Self.tail
    if ended != nil && now >= over {
      reason = nil
      lasting = false
      ended = nil
      return nil
    }
    if ended == nil { ended = now }
    return over - now
  }
}
