// `bubble-listen --wake`: waits for "Hey Bubble" and says only that it was said. It opens the microphone itself
// (microphone.swift), so the sound reaches no page and not even the Mac app, and nothing it hears is written
// anywhere: stdout has ready, listening, woke and why it can't, never a word. `--pcm` takes the sound from stdin
// instead, through the same gate, recogniser and match, so it can be proved without a microphone.

import Accelerate
import AVFAudio
import AVFoundation
import Foundation

/// The last second of sound, in memory only: written round and round, and wiped when listening stops.
struct Ring {
  private var samples: [Float]
  private var next = 0
  private var filled = 0

  init(capacity: Int) { samples = [Float](repeating: 0, count: max(1, capacity)) }

  mutating func add(_ from: UnsafePointer<Float>, stride: Int, count: Int) {
    for i in 0..<count {
      samples[next] = from[i * stride]
      next = (next + 1) % samples.count
    }
    filled = min(samples.count, filled + count)
  }

  func last(_ count: Int) -> [Float] {
    let n = max(0, min(count, filled))
    return (0..<n).map { samples[(next - n + $0 + samples.count) % samples.count] }
  }

  mutating func clear() { self = Ring(capacity: samples.count) }
}

/// The gate, the recogniser and the match, fed blocks of sound from wherever. Everything here is on `queue`.
final class Waker: @unchecked Sendable {
  private let queue: DispatchQueue
  private let begin: BeginTurn
  private let woke: () -> Void
  private var gate = WakeGate()
  private var ring = Ring(capacity: 1)
  private var from = format
  private var converter: AVAudioConverter?
  /// the turn being given sound, and every turn whose final words haven't come
  private var fed: Int?
  private var turns: [Int: any WakeTurn] = [:]
  private var count = 0
  /// how much sound the recogniser was given (s)
  private(set) var recognised = 0.0

  init(on queue: DispatchQueue, begin: @escaping BeginTurn, woke: @escaping () -> Void) {
    self.queue = queue
    self.begin = begin
    self.woke = woke
  }

  /// Whether the final words of a turn are still to come.
  var waiting: Bool { !turns.isEmpty }

  /// One block of sound as it came: mono float, or one channel of several (`stride`). In silence only its
  /// loudness is worked out and it is kept: no conversion, no recogniser.
  func hear(_ samples: UnsafePointer<Float>, stride: Int = 1, count: Int, rate: Double) {
    guard count > 0, rate > 0 else { return }
    if rate != from.sampleRate || converter == nil { use(rate) }
    var rms: Float = 0
    vDSP_rmsqv(samples, stride, &rms, vDSP_Length(count))
    ring.add(samples, stride: stride, count: count)
    let block = { (0..<count).map { samples[$0 * stride] } }
    switch gate.feed(rms: Double(rms), seconds: Double(count) / rate) {
    case .nothing: break
    case .open(let keep): start(with: ring.last(Int(keep * rate)))
    case .add: send(block())
    case .settle:
      send(block())
      settle()
    }
  }

  /// No more sound is coming for the turn under way: its final words are asked for.
  func settle() {
    if let id = fed { turns[id]?.settle() }
    fed = nil
  }

  /// The sound stopped, or isn't to be listened to: whatever was under way or kept is dropped.
  func reset() {
    for turn in turns.values { turn.cancel() }
    turns = [:]
    fed = nil
    gate.reset()
    ring.clear()
    converter?.reset()
  }

  private func use(_ rate: Double) {
    reset()
    from = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false)!
    converter = AVAudioConverter(from: from, to: format)
    ring = Ring(capacity: Int(rate * WakeGate.kept))
  }

  private func start(with samples: [Float]) {
    count += 1
    let id = count
    converter?.reset()
    turns[id] = begin { [weak self] text, final in
      self?.queue.async { self?.answer(id, text, final) }
    }
    fed = id
    send(samples)
  }

  private func send(_ samples: [Float]) {
    guard let id = fed, let turn = turns[id] else { return }
    let converted = convert(samples)
    if converted.isEmpty { return }
    recognised += Double(converted.count) / sampleRate
    turn.send(converted)
  }

  /// To what the recogniser takes: 16 kHz, 16-bit.
  private func convert(_ samples: [Float]) -> [Int16] {
    guard let converter, !samples.isEmpty,
      let input = AVAudioPCMBuffer(pcmFormat: from, frameCapacity: AVAudioFrameCount(samples.count)),
      let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(samples.count) * sampleRate / from.sampleRate) + 64)
    else { return [] }
    input.frameLength = AVAudioFrameCount(samples.count)
    samples.withUnsafeBufferPointer { input.floatChannelData![0].update(from: $0.baseAddress!, count: samples.count) }
    var given = false
    var error: NSError?
    converter.convert(to: output, error: &error) { _, status in
      status.pointee = given ? .noDataNow : .haveData
      defer { given = true }
      return given ? nil : input
    }
    return Array(UnsafeBufferPointer(start: output.int16ChannelData![0], count: Int(output.frameLength)))
  }

  private func answer(_ id: Int, _ text: String, _ final: Bool) {
    guard let turn = turns[id] else { return }
    let heard = wakes(text)
    if heard == .yes { return woke() }
    if heard == .notYet && !final { return }
    // not the words: this stretch of speech is let be until it pauses
    if !final { turn.cancel() }
    turns[id] = nil
    if fed == id {
      fed = nil
      gate.refuse()
    }
  }
}

/// macOS's microphone permission, asked for when allowed to, else an end.
func allowMicrophone(prompt: Bool) async {
  var status = AVCaptureDevice.authorizationStatus(for: .audio)
  if status == .notDetermined && prompt {
    _ = await AVCaptureDevice.requestAccess(for: .audio)
    status = AVCaptureDevice.authorizationStatus(for: .audio)
  }
  if status != .authorized {
    fail("microphone", "The microphone isn't allowed for Bubble AI. Allow it in System Settings, Privacy & Security, Microphone.")
  }
}

/// Opens and lets go of the microphone as others use the sound, and says so.
@available(macOS 14.0, *)
final class Listening: @unchecked Sendable {
  private let queue: DispatchQueue
  private let waker: Waker
  private var microphone: Microphone!
  private var others: OtherSound!
  /// why it isn't listening, or "" while it is; what was last said
  private var said: String?
  private var recorded = false
  private var opening: DispatchWorkItem?
  /// also wait while another app plays sound
  private let pauses: Bool
  private var quiet = Quiet()
  private var quietAgain: DispatchWorkItem?

  init(on queue: DispatchQueue, waker: Waker, own: [String], pauses: Bool) {
    self.queue = queue
    self.waker = waker
    self.pauses = pauses
    microphone = Microphone(on: queue, changed: { [weak self] in self?.look() }) { [weak self] samples, stride, count, rate in
      // what comes out of the speakers isn't listened to
      if let self, self.quiet.reason == nil { self.waker.hear(samples, stride: stride, count: count, rate: rate) }
    }
    others = OtherSound(on: queue, own: own) { [weak self] in self?.look() }
  }

  /// Called again each time macOS says a device or somebody's use of the sound changed.
  func look() {
    let (recording, playing) = others.look()
    wait(for: playing == .other && !pauses ? nil : playing)
    if recording {
      // someone else has the microphone (a call, a recording, dictation): let go of it
      recorded = true
      opening?.cancel()
      opening = nil
      close()
      return say("busy")
    }
    // music can play for hours: no open microphone all that time for sound nobody listens to
    if microphone.stale || (quiet.lasting && quiet.reason == .other) { close() }
    let why = quiet.lasting ? quiet.reason?.rawValue ?? "" : ""
    if microphone.isOpen { return say(why) }
    if quiet.reason != nil {
      // not opened only to ignore what it hears
      if quiet.lasting { say(why) }
      return
    }
    // a second or two after the last one stopped, not between two of its own goes. Never the same wait twice: the
    // released app and a beta, each listening, would go on taking it from each other
    if recorded {
      if opening == nil { opening = after(.random(in: 1...2)) { [weak self] in
        self?.opening = nil
        self?.recorded = false
        self?.look()
      } }
      return
    }
    say(microphone.open() ? "" : "no-microphone")
  }

  /// Lets go of the microphone and drops what was kept.
  func close() {
    microphone.close()
    waker.reset()
  }

  /// Keeps to what quiet.swift says about the sound that plays; what was heard just before it is dropped.
  private func wait(for playing: Playing?) {
    let before = quiet.reason
    let again = quiet.note(playing, at: Double(DispatchTime.now().uptimeNanoseconds) / 1e9)
    if before == nil && quiet.reason != nil { waker.reset() }
    quietAgain?.cancel()
    quietAgain = again.map { after($0) { [weak self] in self?.look() } }
  }

  private func say(_ why: String) {
    if why == said { return }
    said = why
    emit(why.isEmpty ? ["type": "listening", "on": true] : ["type": "listening", "on": false, "why": why])
  }

  private func after(_ seconds: Double, _ work: @escaping () -> Void) -> DispatchWorkItem {
    let item = DispatchWorkItem(block: work)
    queue.asyncAfter(deadline: .now() + seconds, execute: item)
    return item
  }
}

func runWake(_ o: Options) async -> Never {
  guard #available(macOS 14.0, *) else { fail("old", "Listening for Hey Bubble needs macOS 14 or newer.") }
  if !o.pcm { await allowMicrophone(prompt: o.prompt) }
  let queue = DispatchQueue(label: "bubble.listen.wake")
  let (begin, engine, language) = await makeWakeEngine(o, on: queue)
  emit(["type": "ready", "engine": engine, "language": language])
  let (stream, room) = audio()

  if !o.pcm {
    var listening: Listening?
    let waker = Waker(on: queue, begin: begin) {
      listening?.close() // the microphone first: whoever hears "woke" is about to use it
      quit(["type": "woke"])
    }
    queue.sync {
      listening = Listening(on: queue, waker: waker, own: o.own, pauses: o.pauseForSound)
      listening?.look()
    }
    // nothing comes in on stdin but its end, which is the app saying stop
    for await _ in stream { room.signal() }
    queue.sync { listening?.close() }
    exit(0)
  }

  var waker: Waker!
  /// how much was recognised, as a number: what a check needs to see that silence costs nothing
  let report = { () -> Void in fputs(String(format: "sound to the recogniser: %.2f s\n", waker.recognised), stderr) }
  waker = Waker(on: queue, begin: begin) {
    report()
    quit(["type": "woke"])
  }
  // the same blocks a microphone gives: a tenth of a second
  var pending: [Float] = []
  let block = Int(sampleRate / 10)
  for await samples in stream {
    queue.sync {
      pending += samples.map { Float($0) / 32768 }
      while pending.count >= block {
        pending.withUnsafeBufferPointer { waker.hear($0.baseAddress!, count: block, rate: sampleRate) }
        pending.removeFirst(block)
      }
    }
    room.signal()
  }
  queue.sync { waker.settle() }
  // their final words, or four seconds at the most
  var tries = 0
  while tries < 400 && queue.sync(execute: { waker.waiting }) {
    tries += 1
    try? await Task.sleep(nanoseconds: 10_000_000)
  }
  queue.sync { report() }
  exit(0)
}
