// A call's ears: the two speech engines, turn by turn, and which of them this Mac can use.

import AVFAudio
import CoreMedia
import Foundation
import Speech

let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: false)!

// MARK: engines

protocol Engine: AnyObject, Sendable {
  /** audio, in order */
  func feed(_ samples: [Int16]) async
  /** stdin closed: finish the last turn and stop */
  func finish() async
  /** what was told so far has been dealt with */
  func forget() async
}
extension Engine { func forget() async {} }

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
/// More than this isn't heard as one: it would take too long to settle.
let maxWholeSeconds = 25.0
/// The careful hearing may take this much longer than the quick one; then the quick one is what there is.
let wholeLateMs: UInt64 = 350
/// The same for the second ear: 25 seconds of speech take it nearly half a second.
let earLateMs: UInt64 = 600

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
  private var left = false
  /// said and settled before this one began, and how many words of it to have again before any are shown
  private let before: String
  private let known: Int

  /// The words so far, and how many seconds of this turn's audio have passed since they changed.
  var progress: (text: String, idle: Double, length: Double) {
    lock.withLock { (latest, Double(heard - changed) / sampleRate, Double(heard) / sampleRate) }
  }

  /// quick: words while they're spoken. Careful: only the settled ones, a third fewer of them wrong.
  static func module(_ locale: Locale, careful: Bool = false) -> SpeechTranscriber {
    SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: careful ? [] : [.volatileResults, .fastResults], attributeOptions: [])
  }
  static let options = SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .processLifetime)

  init(locale: Locale, before: String = "", known: Int = 0, careful: Bool = false) {
    self.before = before
    self.known = known
    closing = careful // its words are never shown on the way
    let transcriber = Self.module(locale, careful: careful)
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
          self?.show(joined([before] + finals + [volatile]))
        }
      } catch {
        // stopped on purpose, or only the second hearing: the quick one goes on
        if careful || self?.lock.withLock({ self?.left }) ?? true { return "" }
        fail("recognition", "Speech recognition stopped: \(error.localizedDescription)")
      }
      return joined([before] + finals + [volatile])
    }
  }

  private func show(_ text: String) {
    let fresh = lock.withLock {
      if text == latest || text.isEmpty { return false }
      latest = text
      changed = heard
      return !closing && text.split(separator: " ").count >= known
    }
    if fresh { emit(["type": "partial", "text": text]) }
  }

  func send(_ samples: [Int16]) {
    lock.withLock { heard += samples.count }
    input.yield(AnalyzerInput(buffer: buffer(samples)))
  }

  /// Its words aren't wanted any more.
  func leave() {
    lock.withLock { closing = true; left = true }
    input.finish()
    Task { await analyzer.cancelAndFinishNow() }
  }

  /// Everything said in this turn, settled.
  func close() async -> String {
    lock.withLock { closing = true }
    input.finish()
    try? await analyzer.finalizeAndFinishThroughEndOfInput()
    return await reading.value
  }
}

/// What was said: this turn as heard quickly, and everything not sent yet as heard with care ("" when it wasn't).
struct Said: Sendable { var text = "", whole = "" }
/// Both on their way; the quick one can be had on its own, sooner. `parts`: how many turns before it are in the whole,
/// counted then: what's sent while it settles is in there all the same.
struct Settling { let parts: Int, quick: Task<String, Never>, said: Task<Said, Never> }

/// The careful words, unless they take too long.
func inTime(_ work: Task<String, Never>?, _ late: UInt64 = wholeLateMs) async -> String {
  guard let work else { return "" }
  return await withCheckedContinuation { answer in
    let lock = NSLock()
    var open = true
    let give = { (text: String) in
      if lock.withLock({ let first = open; open = false; return first }) { answer.resume(returning: text) }
    }
    Task { give(await work.value) }
    Task { try? await Task.sleep(nanoseconds: late * 1_000_000); give("") }
  }
}

@available(macOS 26.0, *)
actor AnalyzerEngine: Engine {
  private let locale: Locale
  private var endpointer: Endpointer
  private var turn: AnalyzerTurn?
  /// the turn's sound so far: words settled at a pause are heard again as a whole when it goes on, since
  /// what comes after a pause changes what came before it
  private var said: [Int16] = []
  /// words of a long turn whose sound isn't kept any more
  private var before = ""
  private var saidBefore = 0
  /// at a pause: what was said up to there, being settled
  private var pause: Settling?
  /// this turn and the ones before it that weren't sent yet, heard as one and with care
  private var whole: AnalyzerTurn?
  /// all of this turn's sound, for hearing the whole again
  private var full: [Int16] = []
  /// length: how many letters were heard in it; until that's settled, what someone could say in the time
  private struct Part { let id: Int; let samples: [Int16]; var told = false; var length: Int }
  /// earlier turns that weren't sent yet
  private var unsent: [Part] = []
  private var partIds = 0
  /// too much to hear as one: not again until it's sent
  private var tooLong = false
  /// whoever listens says what was sent (--control), so what wasn't can be heard as one. Nobody else gets it, or
  /// their sound would be kept for ever
  private let asOne: Bool
  private let ear: Ear?
  private var pauses = 0
  private var carry: [Int16] = []
  private var preroll: [Int16] = []
  private var settling: Task<Void, Never>?
  private var fedAt = Date()
  private var watch: Task<Void, Never>?
  /// More of a turn than this isn't heard again after a pause.
  private static let again = Int(sampleRate * 12)

  init(locale: Locale, silenceMs: Double, pauseMs: Double, asOne: Bool = false, ear: Ear? = nil) async throws {
    self.locale = locale
    self.asOne = asOne
    self.ear = ear
    endpointer = Endpointer(silenceMs: silenceMs, pauseMs: pauseMs)
    // load the model before saying "ready", so the first words don't wait for it
    let warm = SpeechAnalyzer(modules: [AnalyzerTurn.module(locale)], options: AnalyzerTurn.options)
    try await warm.prepareToAnalyze(in: format)
    if asOne {
      let careful = SpeechAnalyzer(modules: [AnalyzerTurn.module(locale, careful: true)], options: AnalyzerTurn.options)
      try? await careful.prepareToAnalyze(in: format)
    }
    watch = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 250_000_000)
        await self?.stalled()
      }
    }
  }

  /// The audio is the clock for ending a turn, so words would wait for ever if it stopped arriving.
  private func stalled() {
    if (turn != nil || pause != nil) && Date().timeIntervalSince(fedAt) > 1 { commit() }
  }

  func feed(_ samples: [Int16]) async {
    fedAt = Date()
    carry += samples
    var offset = 0
    while carry.count - offset >= frameSamples {
      let frame = Array(carry[offset..<offset + frameSamples])
      offset += frameSamples
      let change = endpointer.feed(frame[...])
      if pause != nil {
        said += frame
        full += frame
        if change == .resumed { await goOn() } else if change == .ended { commit() }
        continue
      }
      // Silence isn't transcribed: an idle call costs next to nothing and no words are made up out
      // of noise. A second of it is kept and given first when someone speaks, so no opening
      // syllable is lost.
      if turn == nil && endpointer.talking {
        turn = AnalyzerTurn(locale: locale)
        said = preroll
        full = preroll
        if !preroll.isEmpty { turn?.send(preroll); preroll = [] }
        hearWhole()
      }
      guard let turn else {
        preroll += frame
        if preroll.count > Int(sampleRate) { preroll.removeFirst(preroll.count - Int(sampleRate)) }
        continue
      }
      turn.send(frame)
      said += frame
      full += frame
      if !tooLong && Double(full.count + unsent.reduce(0) { $0 + $1.samples.count }) / sampleRate > maxWholeSeconds { tooLong = true; whole?.leave(); whole = nil }
      whole?.send(frame)
      let (text, idle, _) = turn.progress
      if change == .ended { commit() }
      else if change == .paused { settle() }
      // the room never goes quiet (a fan, a television): no new words for a while ends the turn too
      else if !text.isEmpty && idle > textIdleSeconds { commit() }
      else if Double(said.count + saidBefore) / sampleRate > maxTurnSeconds { commit() }
    }
    carry.removeFirst(offset)
  }

  /// Begin hearing everything not sent yet, from its start. (The second ear hears it in one go, at the pause.)
  private func hearWhole() {
    whole?.leave()
    whole = nil
    if !asOne || tooLong { return }
    let all = unsent.flatMap { $0.samples } + full
    if Double(all.count) / sampleRate > maxWholeSeconds { tooLong = true; return }
    if ear?.ready == true { return }
    whole = AnalyzerTurn(locale: locale, careful: true)
    if !all.isEmpty { whole?.send(all) }
  }

  /// Settle a turn, both ways of hearing it at once.
  private func settled(_ done: AnalyzerTurn) -> Settling {
    let all = whole
    whole = nil
    let quick = Task { await done.close() }
    if let ear, ear.ready, !tooLong {
      all?.leave()
      let sound = unsent.flatMap { $0.samples } + full
      let known = unsent.reduce(0) { $0 + $1.length }
      let heard = Task { await ear.hear(sound) }
      return Settling(parts: unsent.count, quick: quick, said: Task {
        let text = await quick.value
        if text.isEmpty { return Said() } // a noise
        let whole = await inTime(heard, earLateMs)
        ear.came(!whole.isEmpty)
        // far more than the engine heard in it: made up
        return Said(text: text, whole: whole.count > (known + text.count) * 2 + 40 ? "" : whole)
      })
    }
    let careful = all.map { all in Task { await all.close() } }
    return Settling(parts: unsent.count, quick: quick, said: Task {
      let text = await quick.value
      return Said(text: text, whole: text.isEmpty ? "" : await inTime(careful))
    })
  }

  private func event(_ type: String, _ said: Said, _ parts: Int) {
    var e: [String: Any] = ["type": type, "text": said.text]
    if !said.whole.isEmpty { e["whole"] = said.whole; e["parts"] = parts }
    emit(e)
  }

  /// What was told so far was sent, or was nothing: the next whole begins after it.
  func forget() {
    let before = unsent.count
    unsent.removeAll { $0.told }
    tooLong = unsent.contains { $0.samples.isEmpty }
    // someone already talks on: from here, without what was sent
    if unsent.count != before && turn != nil { hearWhole() }
  }

  /// A short pause: settle what was said, and say so if it's still quiet by then.
  private func settle() {
    guard let done = turn else { return }
    turn = nil
    pauses += 1
    let mine = pauses
    let words = settled(done)
    pause = words
    Task {
      let said = await words.said.value
      if pause != nil && pauses == mine && !said.text.isEmpty { event("pause", said, words.parts) }
    }
  }

  /// They went on: the same turn, heard from its start again (or from here, when it's a long one).
  private func goOn() async {
    guard let settled = pause else { return }
    pauses += 1 // what was being settled isn't told any more
    emit(["type": "resume"])
    let text = await settled.quick.value
    pause = nil
    if said.count > Self.again {
      before = text
      let kept = Int(sampleRate * 0.3)
      saidBefore += said.count - kept
      said = Array(said.suffix(kept))
      turn = AnalyzerTurn(locale: locale, before: before)
    } else {
      turn = AnalyzerTurn(locale: locale, before: before, known: text.split(separator: " ").count)
    }
    turn?.send(said)
    hearWhole()
  }

  /// End the turn here. Listening goes on while its last words are settled; finals keep their order.
  private func commit() {
    let words: Settling
    if let settled = pause { words = settled } else if let done = turn { words = settled(done) } else { return }
    partIds += 1
    let id = partIds
    // (its sound isn't needed when there's too much to hear as one: whoever never says "sent" would have it all kept)
    if asOne { unsent.append(Part(id: id, samples: tooLong ? [] : full, length: full.count / 800)) }
    turn = nil
    pause = nil
    said = []
    full = []
    before = ""
    saidBefore = 0
    let earlier = settling
    settling = Task {
      let said = await words.said.value
      await earlier?.value
      if said.text.isEmpty { unsent.removeAll { $0.id == id }; return } // a noise: nobody was told of it
      if let at = unsent.firstIndex(where: { $0.id == id }) { unsent[at].told = true; unsent[at].length = said.text.count }
      event("final", said, words.parts)
    }
  }

  func finish() async {
    watch?.cancel()
    if !carry.isEmpty { turn?.send(carry); whole?.send(carry); carry = [] }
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
  private var splitter = TurnSplitter(longest: maxTurnSeconds)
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
    splitter.close()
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
        let step = splitter.step(change, talking: endpointer.talking, frame: frame.count, kept: preroll.count)
        if step.begin { begin() }
        if step.append {
          request?.append(buffer(frame))
        } else {
          preroll += frame
          if preroll.count > Int(sampleRate / 2) { preroll.removeFirst(preroll.count - Int(sampleRate / 2)) }
        }
        if step.end { end() }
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

/// macOS's Speech Recognition permission, which the older engine needs: asked for when allowed to, else an end.
func allowSpeech(prompt: Bool) async {
  var status = SFSpeechRecognizer.authorizationStatus()
  if status == .notDetermined && prompt {
    status = await withCheckedContinuation { c in SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) } }
  }
  if status != .authorized {
    fail("permission", "Speech recognition isn't allowed for Bubble AI. Allow it in System Settings, Privacy & Security, Speech Recognition.")
  }
}

func makeRecognizer(_ o: Options) async -> RecognizerEngine {
  // which languages there are is free to ask; the permission question comes only if this one is possible
  let supported = SFSpeechRecognizer.supportedLocales().sorted { tag($0) < tag($1) }
  let match = supported.first { tag($0).lowercased() == o.language.lowercased() }
    ?? supported.first { languageOf(tag($0)) == languageOf(o.language) }
  guard let match, let recognizer = SFSpeechRecognizer(locale: match) else {
    fail("unsupported-language", "This Mac can't recognise speech in \(o.language).")
  }
  await allowSpeech(prompt: o.prompt)
  // not on this Mac yet: Apple would have to download it, or hear the audio on its servers
  if !recognizer.supportsOnDeviceRecognition { needsLanguage(tag(match)) }
  if !recognizer.isAvailable { fail("unavailable", "Speech recognition isn't available on this Mac right now.") }
  return RecognizerEngine(recognizer: recognizer, silenceMs: o.silenceMs)
}

func makeEngine(_ o: Options) async -> (Engine, String, String) {
  #if compiler(>=6.2) && !NO_ANALYZER
  if o.engine != "recognizer", #available(macOS 26.0, *), SpeechTranscriber.isAvailable,
    let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: withRegion(o.language)))
  {
    let tag = locale.identifier(.bcp47)
    let installed = await SpeechTranscriber.installedLocales.map { $0.identifier(.bcp47) }
    if !installed.contains(tag) { needsLanguage(tag) }
    let ear = o.control ? Ear(lib: o.earLib, model: o.earModel, language: tag) : nil
    do { return (try await AnalyzerEngine(locale: locale, silenceMs: o.silenceMs, pauseMs: o.pauseMs, asOne: o.control, ear: ear), "analyzer", tag) }
    catch { fail("start", "Couldn't start listening: \(error.localizedDescription)") }
  }
  #endif
  if o.engine == "analyzer" { fail("unsupported", "This Mac doesn't have the newer speech engine for \(o.language).") }
  return (await makeRecognizer(o), "recognizer", o.language)
}
