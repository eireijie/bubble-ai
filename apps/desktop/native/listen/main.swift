// bubble-listen: the Mac app's ears for voice calls. 16 kHz mono signed 16-bit PCM comes in on stdin,
// one JSON event per line goes out on stdout (ready, partial, final, error, needs-language). Speech is
// recognised on this Mac only: SpeechAnalyzer on macOS 26 and later, else SFSpeechRecognizer with
// requiresOnDeviceRecognition. It never falls back to Apple's servers and never downloads anything.
//
//   bubble-listen [--language en-US] [--engine auto|analyzer|recognizer] [--silence-ms 550] [--no-prompt]
//
// A turn ends (one `final`) after a short silence; closing stdin ends the last turn and exits.

import AVFAudio
import CoreMedia
import Foundation
import Speech

let sampleRate = 16000.0
let frameSamples = 320 // 20 ms
let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: false)!

// MARK: events

let outputLock = NSLock()
func emit(_ event: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: event, options: [.sortedKeys, .withoutEscapingSlashes]) else { return }
  outputLock.lock()
  defer { outputLock.unlock() }
  var line = data
  line.append(0x0A)
  line.withUnsafeBytes { bytes in
    var sent = 0
    while sent < bytes.count {
      let n = write(1, bytes.baseAddress! + sent, bytes.count - sent)
      if n <= 0 { exit(0) } // nobody is listening any more
      sent += n
    }
  }
}

func quit(_ event: [String: Any]?, _ code: Int32 = 0) -> Never {
  if let event { emit(event) }
  exit(code)
}

func fail(_ code: String, _ message: String) -> Never { quit(["type": "error", "code": code, "message": message], 1) }
func needsLanguage(_ language: String) -> Never { quit(["type": "needs-language", "language": language]) }

// MARK: options

/// "en-US" for a locale, on every macOS this runs on (identifier(.bcp47) is macOS 13)
func tag(_ locale: Locale) -> String { locale.identifier.replacingOccurrences(of: "_", with: "-").components(separatedBy: "@")[0] }
func languageOf(_ tag: String) -> String { tag.components(separatedBy: "-")[0].lowercased() }

struct Options {
  var language = tag(Locale.current)
  var engine = "auto"
  var silenceMs = 550.0
  var prompt = true
}

func parseOptions() -> Options {
  var o = Options()
  var args = Array(CommandLine.arguments.dropFirst())
  while !args.isEmpty {
    let a = args.removeFirst()
    if a == "--no-prompt" { o.prompt = false; continue }
    guard !args.isEmpty else { fail("usage", "Missing a value for \(a).") }
    let v = args.removeFirst()
    switch a {
    case "--language": if !v.isEmpty { o.language = v }
    case "--engine": o.engine = v
    case "--silence-ms": o.silenceMs = min(5000, max(200, Double(v) ?? o.silenceMs))
    default: fail("usage", "Unknown option \(a).")
    }
  }
  return o
}

// MARK: when a turn starts and ends

/// Energy-based endpointing on the audio clock, with a noise floor that follows the room.
struct Endpointer {
  let silenceMs: Double
  private(set) var talking = false
  private var floor = 0.002
  private var above = 0
  private var quietMs = 0.0

  init(silenceMs: Double) { self.silenceMs = silenceMs }

  enum Change { case none, started, ended }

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

// MARK: engines

protocol Engine: AnyObject, Sendable {
  /** audio, in order */
  func feed(_ samples: [Int16]) async
  /** stdin closed: finish the last turn and stop */
  func finish() async
}

func buffer(_ samples: [Int16]) -> AVAudioPCMBuffer {
  let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(samples.count))!
  b.frameLength = AVAudioFrameCount(samples.count)
  samples.withUnsafeBufferPointer { b.int16ChannelData![0].update(from: $0.baseAddress!, count: samples.count) }
  return b
}

/// The engines sometimes write bare punctuation for noise, or lead a sentence with it: that isn't speech.
let stray = CharacterSet(charactersIn: ".,;:!?…。、，-– \n\t")
func joined(_ parts: [String]) -> String {
  let text = parts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: " ")
  return String(String.UnicodeScalarView(text.unicodeScalars.drop(while: stray.contains)))
}

/// How long a pause after the last new word ends a turn even if the room never goes quiet.
let textIdleSeconds = 2.0
/// Someone talking this long without a pause gets their words sent in pieces.
let maxTurnSeconds = 60.0

#if compiler(>=6.2) && !NO_ANALYZER
/// One turn's recognition. A session per turn, because one that is told to settle part way through
/// carries on as if mid-sentence and writes words for the pause.
@available(macOS 26.0, *)
final class AnalyzerTurn: @unchecked Sendable {
  private let analyzer: SpeechAnalyzer
  private let input: AsyncStream<AnalyzerInput>.Continuation
  private var reading: Task<String, Never>!
  private let lock = NSLock()
  private var latest = ""
  private var changed = 0 // samples heard when the words last changed
  private var heard = 0
  private var closing = false

  /// The words so far, and how many seconds of this turn's audio have passed since they changed.
  var progress: (text: String, idle: Double, length: Double) {
    lock.withLock { (latest, Double(heard - changed) / sampleRate, Double(heard) / sampleRate) }
  }

  static func module(_ locale: Locale) -> SpeechTranscriber {
    SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
  }
  static let options = SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .processLifetime)

  init(locale: Locale) {
    let transcriber = Self.module(locale)
    let analyzer = SpeechAnalyzer(modules: [transcriber], options: Self.options)
    self.analyzer = analyzer
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
    input = continuation
    reading = Task { [weak self] in
      var finals: [String] = []
      var volatile = ""
      do {
        try await analyzer.start(inputSequence: stream) // what was fed meanwhile is waiting in the stream
        for try await r in transcriber.results {
          if r.isFinal {
            finals.append(String(r.text.characters))
            volatile = ""
          } else {
            volatile = String(r.text.characters)
          }
          self?.show(joined(finals + [volatile]))
        }
      } catch {
        fail("recognition", "Speech recognition stopped: \(error.localizedDescription)")
      }
      return joined(finals + [volatile])
    }
  }

  private func show(_ text: String) {
    let fresh = lock.withLock {
      if text == latest || text.isEmpty { return false }
      latest = text
      changed = heard
      return !closing
    }
    if fresh { emit(["type": "partial", "text": text]) }
  }

  func send(_ samples: [Int16]) {
    lock.withLock { heard += samples.count }
    input.yield(AnalyzerInput(buffer: buffer(samples)))
  }

  /// Everything said in this turn, settled.
  func close() async -> String {
    lock.withLock { closing = true }
    input.finish()
    try? await analyzer.finalizeAndFinishThroughEndOfInput()
    return await reading.value
  }
}

@available(macOS 26.0, *)
actor AnalyzerEngine: Engine {
  private let locale: Locale
  private var endpointer: Endpointer
  private var turn: AnalyzerTurn?
  private var carry: [Int16] = []
  private var preroll: [Int16] = []
  private var settling: Task<Void, Never>?
  private var fedAt = Date()
  private var watch: Task<Void, Never>?

  init(locale: Locale, silenceMs: Double) async throws {
    self.locale = locale
    endpointer = Endpointer(silenceMs: silenceMs)
    // load the model before saying "ready", so the first words don't wait for it
    let warm = SpeechAnalyzer(modules: [AnalyzerTurn.module(locale)], options: AnalyzerTurn.options)
    try await warm.prepareToAnalyze(in: format)
    watch = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 250_000_000)
        await self?.stalled()
      }
    }
  }

  /// The audio is the clock for ending a turn, so words would wait for ever if it stopped arriving.
  private func stalled() {
    if turn != nil && Date().timeIntervalSince(fedAt) > 1 { commit() }
  }

  func feed(_ samples: [Int16]) async {
    fedAt = Date()
    carry += samples
    var offset = 0
    while carry.count - offset >= frameSamples {
      let frame = Array(carry[offset..<offset + frameSamples])
      offset += frameSamples
      let change = endpointer.feed(frame[...])
      // Silence isn't transcribed: an idle call costs next to nothing and no words are made up out
      // of noise. A second of it is kept and given first when someone speaks, so no opening
      // syllable is lost.
      if turn == nil && endpointer.talking {
        turn = AnalyzerTurn(locale: locale)
        if !preroll.isEmpty { turn?.send(preroll); preroll = [] }
      }
      guard let turn else {
        preroll += frame
        if preroll.count > Int(sampleRate) { preroll.removeFirst(preroll.count - Int(sampleRate)) }
        continue
      }
      turn.send(frame)
      let (text, idle, length) = turn.progress
      if change == .ended { commit() }
      // the room never goes quiet (a fan, a television): no new words for a while ends the turn too
      else if !text.isEmpty && idle > textIdleSeconds { commit() }
      else if length > maxTurnSeconds { commit() }
    }
    carry.removeFirst(offset)
  }

  /// End the turn here. Listening goes on while its last words are settled; finals keep their order.
  private func commit() {
    guard let done = turn else { return }
    turn = nil
    let before = settling
    settling = Task {
      let text = await done.close()
      await before?.value
      if !text.isEmpty { emit(["type": "final", "text": text]) }
    }
  }

  func finish() async {
    watch?.cancel()
    if !carry.isEmpty { turn?.send(carry); carry = [] }
    commit()
    await settling?.value
  }
}
#endif

/// macOS 15 and earlier: one recognition request per turn, on this Mac only.
final class RecognizerEngine: Engine, @unchecked Sendable {
  private let recognizer: SFSpeechRecognizer
  private let queue = DispatchQueue(label: "bubble.listen.recognizer")
  private var endpointer: Endpointer
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var tasks: [Int: SFSpeechRecognitionTask] = [:]
  private var turn = 0
  private var carry: [Int16] = []
  private var preroll: [Int16] = []
  private var turnSamples = 0
  private var heard = ""

  init(recognizer: SFSpeechRecognizer, silenceMs: Double) {
    self.recognizer = recognizer
    endpointer = Endpointer(silenceMs: silenceMs)
    let callbacks = OperationQueue()
    callbacks.underlyingQueue = queue
    recognizer.queue = callbacks
  }

  private func begin() {
    let r = SFSpeechAudioBufferRecognitionRequest()
    r.requiresOnDeviceRecognition = true // audio never leaves this Mac
    r.shouldReportPartialResults = true
    if #available(macOS 13.0, *) { r.addsPunctuation = true }
    turn += 1
    let id = turn
    var last = ""
    var done = false
    request = r
    turnSamples = preroll.count
    if !preroll.isEmpty { r.append(buffer(preroll)); preroll = [] }
    tasks[id] = recognizer.recognitionTask(with: r) { [weak self] result, error in
      guard let self, !done else { return }
      if let result {
        last = result.bestTranscription.formattedString
        if !result.isFinal && id == self.turn && !last.isEmpty && last != self.heard {
          self.heard = last
          emit(["type": "partial", "text": last])
        }
      }
      if result?.isFinal == true || error != nil {
        done = true
        self.tasks[id] = nil
        let text = joined([last])
        if !text.isEmpty { emit(["type": "final", "text": text]) }
      }
    }
  }

  private func end() {
    request?.endAudio()
    request = nil
    heard = ""
  }

  func feed(_ samples: [Int16]) async {
    queue.sync {
      carry += samples
      var offset = 0
      while carry.count - offset >= frameSamples {
        let frame = Array(carry[offset..<offset + frameSamples])
        offset += frameSamples
        let change = endpointer.feed(frame[...])
        if change == .started && request == nil { begin() }
        if let request {
          request.append(buffer(frame))
          turnSamples += frame.count
          if change == .ended || Double(turnSamples) / sampleRate > maxTurnSeconds { end() }
        } else {
          preroll += frame
          if preroll.count > Int(sampleRate / 2) { preroll.removeFirst(preroll.count - Int(sampleRate / 2)) }
        }
      }
      carry.removeFirst(offset)
    }
  }

  func finish() async {
    queue.sync { end() }
    for _ in 0..<300 {
      if queue.sync(execute: { tasks.isEmpty }) { return }
      try? await Task.sleep(nanoseconds: 10_000_000)
    }
  }
}

// MARK: choosing an engine

func makeRecognizer(_ o: Options) async -> RecognizerEngine {
  // which languages there are is free to ask; the permission question comes only if this one is possible
  let supported = SFSpeechRecognizer.supportedLocales().sorted { tag($0) < tag($1) }
  let match = supported.first { tag($0).lowercased() == o.language.lowercased() }
    ?? supported.first { languageOf(tag($0)) == languageOf(o.language) }
  guard let match, let recognizer = SFSpeechRecognizer(locale: match) else {
    fail("unsupported-language", "This Mac can't recognise speech in \(o.language).")
  }
  var status = SFSpeechRecognizer.authorizationStatus()
  if status == .notDetermined && o.prompt {
    status = await withCheckedContinuation { c in SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) } }
  }
  if status != .authorized {
    fail("permission", "Speech recognition isn't allowed for Bubble AI. Allow it in System Settings, Privacy & Security, Speech Recognition.")
  }
  // not on this Mac yet: Apple would have to download it, or hear the audio on its servers
  if !recognizer.supportsOnDeviceRecognition { needsLanguage(tag(match)) }
  if !recognizer.isAvailable { fail("unavailable", "Speech recognition isn't available on this Mac right now.") }
  return RecognizerEngine(recognizer: recognizer, silenceMs: o.silenceMs)
}

/// "en" alone means the Mac's own English when that's what it speaks, else the usual one.
func withRegion(_ language: String) -> String {
  if language.contains("-") { return language }
  let mine = tag(Locale.current)
  if languageOf(mine) == language.lowercased() { return mine }
  let usual = ["en": "en-US", "es": "es-ES", "fr": "fr-FR", "de": "de-DE", "it": "it-IT", "pt": "pt-BR", "zh": "zh-CN"]
  return usual[language.lowercased()] ?? language
}

func makeEngine(_ o: Options) async -> (Engine, String, String) {
  #if compiler(>=6.2) && !NO_ANALYZER
  if o.engine != "recognizer", #available(macOS 26.0, *), SpeechTranscriber.isAvailable,
    let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: withRegion(o.language)))
  {
    let tag = locale.identifier(.bcp47)
    let installed = await SpeechTranscriber.installedLocales.map { $0.identifier(.bcp47) }
    if !installed.contains(tag) { needsLanguage(tag) }
    do { return (try await AnalyzerEngine(locale: locale, silenceMs: o.silenceMs), "analyzer", tag) }
    catch { fail("start", "Couldn't start listening: \(error.localizedDescription)") }
  }
  #endif
  if o.engine == "analyzer" { fail("unsupported", "This Mac doesn't have the newer speech engine for \(o.language).") }
  return (await makeRecognizer(o), "recognizer", o.language)
}

// MARK: stdin

/// Reads stdin on its own thread. It stops reading when ten seconds are waiting to be heard, so the
/// app sending the audio feels the back-pressure instead of this process growing.
func audio() -> (AsyncStream<[Int16]>, DispatchSemaphore) {
  let room = DispatchSemaphore(value: 100)
  let stream = AsyncStream<[Int16]> { out in
    Thread.detachNewThread {
      var bytes = [UInt8](repeating: 0, count: 3200)
      var odd: UInt8?
      while true {
        let n = read(0, &bytes, bytes.count)
        if n < 0 && errno == EINTR { continue }
        if n <= 0 { break }
        var data = Array(bytes[0..<n])
        if let o = odd { data.insert(o, at: 0); odd = nil }
        if data.count % 2 == 1 { odd = data.removeLast() }
        if data.isEmpty { continue }
        let samples = stride(from: 0, to: data.count, by: 2).map { Int16(bitPattern: UInt16(data[$0]) | UInt16(data[$0 + 1]) << 8) }
        room.wait()
        out.yield(samples)
      }
      // if settling the last words hangs, leave anyway: nothing is waiting for this process
      DispatchQueue.global().asyncAfter(deadline: .now() + 5) { exit(0) }
      out.finish()
    }
  }
  return (stream, room)
}

Task {
  let options = parseOptions()
  let (engine, name, language) = await makeEngine(options)
  emit(["type": "ready", "engine": name, "language": language])
  let (stream, room) = audio()
  for await samples in stream {
    await engine.feed(samples)
    room.signal()
  }
  await engine.finish()
  exit(0)
}
dispatchMain()
