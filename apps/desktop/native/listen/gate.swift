// When a turn starts and ends, from loudness alone: a call's (Endpointer) and "Hey Bubble"'s (WakeGate).
// No microphone and no speech engine in here, so check/main.swift can try it on made-up numbers.

import Foundation

let sampleRate = 16000.0
let frameSamples = 320 // 20 ms

/// Energy-based endpointing on the audio clock, with a noise floor that follows the room.
struct Endpointer {
  let silenceMs: Double
  /// a pause this short is told; 0 never
  var pauseMs = 0.0
  private(set) var talking = false
  private var paused = false
  private var floor = 0.002
  private var above = 0
  private var quietMs = 0.0

  init(silenceMs: Double, pauseMs: Double = 0) {
    self.silenceMs = silenceMs
    self.pauseMs = pauseMs < silenceMs ? pauseMs : 0
  }

  enum Change { case none, started, paused, resumed, ended }

  mutating func feed(_ frame: ArraySlice<Int16>) -> Change {
    var sum = 0.0
    for s in frame { let v = Double(s) / 32768.0; sum += v * v }
    let rms = (sum / Double(max(1, frame.count))).squareRoot()
    if rms < floor { floor = max(0.0005, rms) } else if !talking { floor += (rms - floor) * 0.01 }
    let threshold = min(0.04, max(0.008, floor * 3))
    let ms = Double(frame.count) / sampleRate * 1000
    if rms > threshold {
      above += 1
      // a click in the silence isn't them going on
      if !paused || above >= 2 { quietMs = 0 }
      if !talking && above >= 3 { talking = true; return .started }
      if paused && above >= 2 { paused = false; return .resumed }
    } else {
      above = 0
      quietMs += ms
      if talking && quietMs >= silenceMs { talking = false; paused = false; return .ended }
      if talking && !paused && pauseMs > 0 && quietMs >= pauseMs { paused = true; return .paused }
    }
    return .none
  }
}

/// What to do with one frame of a call's turn in the older recogniser.
struct TurnStep: Equatable {
  /// open a new recognition request first (the sound kept from before it goes in)
  var begin = false
  /// this frame goes into the open request; otherwise it's kept for the next one
  var append = false
  /// close the request after this frame
  var end = false
}

/// When the older recogniser's requests open and close. One is open for as long as someone talks: speech that
/// goes on past `longest` is closed there and carried on in the next request from the very next frame.
struct TurnSplitter {
  /// a request this long is closed (s)
  let longest: Double
  private(set) var open = false
  private var samples = 0

  init(longest: Double) { self.longest = longest }

  /// `talking` is the endpointer's state after this frame, `kept` how many samples from before go into a new request.
  mutating func step(_ change: Endpointer.Change, talking: Bool, frame: Int, kept: Int) -> TurnStep {
    var s = TurnStep()
    if !open && talking {
      open = true
      samples = kept
      s.begin = true
    }
    guard open else { return s }
    s.append = true
    samples += frame
    if change == .ended || Double(samples) / sampleRate > longest {
      open = false
      s.end = true
    }
    return s
  }

  /// The request was closed from outside (the sound is over).
  mutating func close() { open = false }
}

/// Lets the recogniser hear only the start of each stretch of speech: in silence nothing runs at all, and
/// a room full of talk costs its first moments, then nothing until it has paused.
struct WakeGate {
  /// this long without a loud block is a pause (s)
  static let pause = 0.5
  /// a turn this long without the words is given up (s)
  static let longest = 2.5
  /// how much sound from before the turn opened is given to it at most (s), so the first syllable isn't lost
  static let kept = 1.0
  /// this much loud sound opens a turn (s)
  static let onset = 0.06

  enum Step: Equatable {
    case nothing
    /// start a turn with the last `keep` seconds, this block included
    case open(keep: Double)
    /// this block belongs to the turn
    case add
    /// the turn has had all it gets: ask for its final words
    case settle
  }
  private enum State { case waiting, open, shut }

  private var state = State.waiting
  private var floor = 0.002
  private var loud = 0.0, quiet = 0.0, before = 0.0, length = 0.0

  /// One block of sound: how loud it is (root mean square, 0 to 1) and how long (s).
  mutating func feed(rms: Double, seconds: Double) -> Step {
    // the floor falls at once and rises slowly, talk or not: a fan that starts is soon part of the room,
    // and the dips between words keep it low while someone speaks
    if rms < floor { floor = max(0.0005, rms) } else { floor += (rms - floor) * min(1, seconds / 10) }
    if rms > max(0.008, min(floor * 3, max(0.04, floor * 1.5))) {
      // how quiet it was before this stretch began: sound kept from before a pause is someone's last sentence
      if loud == 0 { before = quiet }
      loud += seconds
      quiet = 0
    } else {
      loud = 0
      quiet += seconds
    }
    switch state {
    case .waiting:
      // 0.001: ten tenths don't quite add up to one
      guard loud >= Self.onset - 0.001 else { return .nothing }
      state = .open
      length = 0
      return .open(keep: min(Self.kept, before + loud))
    case .open:
      length += seconds
      if quiet >= Self.pause - 0.001 { state = .waiting; return .settle }
      if length >= Self.longest - 0.001 { state = .shut; return .settle }
      return .add
    case .shut:
      if quiet >= Self.pause - 0.001 { state = .waiting }
      return .nothing
    }
  }

  /// The turn's words can't become "Hey Bubble" any more: nothing opens again before a pause.
  mutating func refuse() {
    if state == .open { state = .shut }
  }

  /// Whatever was under way is over (the sound stopped, or isn't to be listened to): wait for speech afresh.
  mutating func reset() {
    state = .waiting
    loud = 0
    quiet = 0
  }
}
