// The parts of bubble-listen that need no Speech framework, so they can be compiled and tested alone.
// Compiled together with main.swift (see scripts/build-listen.mjs).

let sampleRate = 16000.0
let frameSamples = 320 // 20 ms

/// What the endpointer saw in one frame.
enum EndpointChange { case none, started, ended }


/// Energy-based endpointing on the audio clock, with a noise floor that follows the room.
struct Endpointer {
  let silenceMs: Double
  private(set) var talking = false
  private var floor = 0.002
  private var above = 0
  private var quietMs = 0.0

  init(silenceMs: Double) { self.silenceMs = silenceMs }

  typealias Change = EndpointChange

  mutating func feed(_ frame: ArraySlice<Int16>) -> Change {
    var sum = 0.0
    for s in frame { let v = Double(s) / 32768.0; sum += v * v }
    let rms = (sum / Double(max(1, frame.count))).squareRoot()
    if rms < floor { floor = max(0.0005, rms) } else if !talking { floor += (rms - floor) * 0.01 }
    let threshold = min(0.04, max(0.008, floor * 3))
    let ms = Double(frame.count) / sampleRate * 1000
    if rms > threshold {
      above += 1
      quietMs = 0
      if !talking && above >= 3 { talking = true; return .started }
    } else {
      above = 0
      quietMs += ms
      if talking && quietMs >= silenceMs { talking = false; return .ended }
    }
    return .none
  }
}

/// What to do with one frame of a recognizer turn.
struct TurnStep: Equatable {
  /// open a new recognition request first (the frames held back in `preroll` go into it)
  var begin = false
  /// this frame goes into the open request; otherwise it is kept as preroll
  var append = false
  /// close the request after this frame
  var end = false
}

/// Decides when the older recognizer's requests open and close. A request is open for as long as
/// someone is talking, so speech that runs past `maxTurnSeconds` is closed there and carried on in
/// the next request from the very next frame, never dropped.
struct TurnSplitter {
  let maxTurnSeconds: Double
  let sampleRate: Double
  private(set) var open = false
  private var samples = 0

  init(maxTurnSeconds: Double, sampleRate: Double) {
    self.maxTurnSeconds = maxTurnSeconds
    self.sampleRate = sampleRate
  }

  /// `talking` is the endpointer's state after this frame; `prerolled` is how many held-back samples a new request starts with.
  mutating func step(change: EndpointChange, talking: Bool, frameSamples: Int, prerolled: Int) -> TurnStep {
    var s = TurnStep()
    if !open && talking {
      open = true
      samples = prerolled
      s.begin = true
    }
    guard open else { return s }
    s.append = true
    samples += frameSamples
    if change == .ended || Double(samples) / sampleRate > maxTurnSeconds {
      open = false
      s.end = true
    }
    return s
  }

  /// the request was closed from outside (stdin closed)
  mutating func close() { open = false }
}
