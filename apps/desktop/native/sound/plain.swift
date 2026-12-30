// The parts of bubble-sound that need no app and no device, so check/main.swift can try them: what a request
// says, which windows count, the samples as the words' helper takes them, and when silence stops being sent.
import CoreGraphics
import Foundation

enum Ask: Equatable {
  /// take the sound of these apps and no others; none stops it
  case apps([Int32])
  /// which ordinary windows these apps have
  case windows(id: Int, pids: [Int32])
}

/// One line of stdin. Nil for anything else, and for a list with anything in it that isn't a process's number:
/// half a list would not be the apps that were meant.
func ask(_ line: String) -> Ask? {
  guard let data = line.data(using: .utf8), let d = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
    let given = d["pids"] as? [Any] else { return nil }
  let pids = given.compactMap { whole($0).flatMap { Int32(exactly: $0) } }.filter { $0 > 0 }
  guard pids.count == given.count else { return nil }
  switch d["op"] as? String {
  case "apps": return .apps(pids)
  case "windows": return whole(d["id"]).map { .windows(id: $0, pids: pids) }
  default: return nil
  }
}
private func whole(_ v: Any?) -> Int? {
  // true and false are numbers to Foundation, and neither a process nor a request is one
  guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
  return Int(exactly: n.doubleValue)
}

/// Of the window server's list, the ordinary windows of these processes, on the screen or not: on the
/// ordinary layer, with a title, at least 100 by 100. Only their numbers: never a title. One with no title
/// doesn't count: among all windows are many untitled ones nobody can ever see, and counting them would leave a
/// browser never heard. One that is showing is told by bubble-eyes anyway, title or not.
func ordinary(_ list: [[String: Any]], of pids: Set<Int32>) -> [(id: Int, pid: Int32)] {
  list.compactMap { w in
    guard let pid = (w[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value, pids.contains(pid),
      (w[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
      let title = w[kCGWindowName as String] as? String, !title.isEmpty,
      let bounds = w[kCGWindowBounds as String] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: bounds),
      frame.width >= 100, frame.height >= 100,
      let id = (w[kCGWindowNumber as String] as? NSNumber)?.intValue else { return nil }
    return (id, pid)
  }
}

/// Samples from -1 to 1 as 16-bit ones. What isn't a number is silence, and what's too loud is as loud as can be.
func pcm16(_ samples: UnsafeBufferPointer<Float>) -> [Int16] {
  samples.map { s in s.isNaN ? 0 : Int16((max(-1, min(1, s)) * 32767).rounded()) }
}

/// Silence isn't sent, except the second after a sound: the words' turn has to end, and nothing else is worth
/// the work of hearing it.
struct Hush {
  /// no louder than this anywhere in it is nothing at all (about -60 dB)
  static let quiet: Int16 = 32
  /// one second, at 16 000 samples a second
  static let tail = 16_000
  /// how much of the second after the last sound is still owed
  private var owed = 0

  /// The part of these samples to send.
  mutating func pass(_ samples: [Int16]) -> ArraySlice<Int16> {
    if samples.contains(where: { $0.magnitude > Hush.quiet.magnitude }) {
      owed = Hush.tail
      return samples[...]
    }
    let send = samples.prefix(owed)
    owed -= send.count
    return send
  }
}
