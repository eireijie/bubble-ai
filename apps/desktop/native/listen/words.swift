// Were the words said? One pure function, tried by check/main.swift.

import Foundation

enum Heard: Equatable {
  /// it begins with "Hey Bubble"
  case yes
  /// too little yet to tell
  case notYet
  /// it can't become "Hey Bubble" any more
  case no
}

/// The phrase recognisers are told to expect, where they can be told.
let phrase = "Hey Bubble"

private let fillers: Set<String> = ["um", "uh", "oh", "ok", "okay"]
private let greetings: Set<String> = ["hey", "hay", "hi"]
/// "Bubble" and the few other ways a recogniser writes it. Never a name a person might be called ("Bob", "Bubba").
private let names: Set<String> = ["bubble", "bubbles", "bubbel"]

/// Does this turn begin with "Hey Bubble"? Case and punctuation don't count, and one small filler may come first.
/// A recogniser's first guesses are often wrong and its last word may still be growing ("A b", "Hey bub"), so a
/// word is only held against the turn once two more have followed it.
func wakes(_ text: String) -> Heard {
  var words = text.lowercased().split { !$0.isLetter && !$0.isNumber && $0 != "'" }.map(String.init)
  if let first = words.first, fillers.contains(first) { words.removeFirst() }
  // "heybubble", as one word
  if let first = words.first, first.hasPrefix("hey"), names.contains(String(first.dropFirst(3))) { return .yes }
  guard let greeting = words.first else { return .notYet }
  if !greetings.contains(greeting) { return words.count < 3 ? .notYet : .no }
  words.removeFirst()
  // "hey there", "hi there"
  if words.first == "there" { words.removeFirst() }
  guard let name = words.first else { return .notYet }
  if names.contains(name) { return .yes }
  return words.count < 3 ? .notYet : .no
}

/// Which English to listen for it in, of those whose speech files are on this Mac: the one wanted (the Mac's own
/// when it speaks English), else the usual one, else whichever there is. None: nil, and nothing is downloaded.
func english(of here: [String], wanted: String) -> String? {
  let mine = here.filter { $0.lowercased() == "en" || $0.lowercased().hasPrefix("en-") }.sorted()
  return [wanted, "en-US"].compactMap { want in mine.first { $0.lowercased() == want.lowercased() } }.first ?? mine.first
}
