// "Hey Bubble"'s turns: one short recognition each, on this Mac only, with the speech engine a call would use.
// The words come back to be matched (words.swift) and go nowhere else.

import AVFAudio
import CoreMedia
import Foundation
import Speech

/// The words of a turn as they stand, and, once, as they ended.
typealias Answer = @Sendable (_ text: String, _ final: Bool) -> Void
typealias BeginTurn = (_ answer: @escaping Answer) -> any WakeTurn

protocol WakeTurn: AnyObject {
  /** 16 kHz, in order */
  func send(_ samples: [Int16])
  /** no more sound: the final words come */
  func settle()
  /** the words no longer matter */
  func cancel()
}

#if compiler(>=6.2) && !NO_ANALYZER
/// One of SpeechAnalyzer's two transcribers, and how to hear what it writes.
@available(macOS 26.0, *)
struct Transcriber: Sendable {
  typealias Reader = @Sendable (_ each: (_ words: String, _ final: Bool) -> Void) async throws -> Void
  let make: @Sendable () -> (any SpeechModule, Reader)

  /// The one for short dictation, which takes the phrase as a hint: it writes "Hey Bubble" where the other one
  /// often writes "A bubble". Its speech files are a download of their own, which not every Mac has.
  static func dictation(_ locale: Locale) -> Transcriber {
    Transcriber {
      let module = DictationTranscriber(locale: locale, contentHints: [.shortForm], transcriptionOptions: [], reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [])
      return (module, { each in for try await r in module.results { each(String(r.text.characters), r.isFinal) } })
    }
  }

  /// A call's own, where the dictation files aren't.
  static func calls(_ locale: Locale) -> Transcriber {
    Transcriber {
      let module = AnalyzerTurn.module(locale)
      return (module, { each in for try await r in module.results { each(String(r.text.characters), r.isFinal) } })
    }
  }
}

@available(macOS 26.0, *)
final class AnalyzerWakeTurn: WakeTurn, @unchecked Sendable {
  /// Lets the speech model go when it hasn't been needed for a while: this waits all day, mostly in silence.
  static let options = SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .lingering)

  private let analyzer: SpeechAnalyzer
  private let input: AsyncStream<AnalyzerInput>.Continuation
  private let lock = NSLock()
  private var cancelled = false

  init(_ transcriber: Transcriber, answer: @escaping Answer) {
    let (module, read) = transcriber.make()
    let analyzer = SpeechAnalyzer(modules: [module], options: Self.options)
    self.analyzer = analyzer
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
    input = continuation
    Task { [weak self] in
      var finals: [String] = []
      var volatile = ""
      do {
        let context = AnalysisContext()
        context.contextualStrings[.general] = [phrase]
        // only a hint: without it the words are still looked for
        try? await analyzer.setContext(context)
        try await analyzer.start(inputSequence: stream)
        try await read { words, final in
          if final {
            finals.append(words)
            volatile = ""
          } else {
            volatile = words
          }
          answer(joined(finals + [volatile]), false)
        }
      } catch {
        if self?.over == false { fail("recognition", "Speech recognition stopped.") }
      }
      answer(joined(finals + [volatile]), true)
    }
  }

  private var over: Bool { lock.withLock { cancelled } }

  func send(_ samples: [Int16]) { input.yield(AnalyzerInput(buffer: buffer(samples))) }

  func settle() {
    input.finish()
    Task { [analyzer] in try? await analyzer.finalizeAndFinishThroughEndOfInput() }
  }

  func cancel() {
    lock.withLock { cancelled = true }
    input.finish()
    Task { [analyzer] in await analyzer.cancelAndFinishNow() }
  }
}

/// The first of these that can run here: the dictation transcriber, then a call's. Nil when neither has an
/// English on this Mac.
@available(macOS 26.0, *)
func analyzerWake(_ o: Options, wanted: String) async -> (BeginTurn, String, String)? {
  var choices: [(name: String, installed: [Locale], transcriber: (Locale) -> Transcriber)] = []
  if o.engine == "auto" { choices.append(("dictation", await DictationTranscriber.installedLocales, Transcriber.dictation)) }
  if SpeechTranscriber.isAvailable { choices.append(("analyzer", await SpeechTranscriber.installedLocales, Transcriber.calls)) }
  for choice in choices {
    guard let tag = english(of: choice.installed.map { $0.identifier(.bcp47) }, wanted: wanted),
      let locale = choice.installed.first(where: { $0.identifier(.bcp47) == tag })
    else { continue }
    let transcriber = choice.transcriber(locale)
    // ready means it can run: the model is loaded once before saying so
    do {
      try await SpeechAnalyzer(modules: [transcriber.make().0], options: AnalyzerWakeTurn.options).prepareToAnalyze(in: format)
    } catch {
      fail("start", "Couldn't start listening: \(error.localizedDescription)")
    }
    return ({ AnalyzerWakeTurn(transcriber, answer: $0) }, choice.name, tag)
  }
  return nil
}
#endif

/// macOS 15 and earlier.
final class RecognizerWakeTurn: WakeTurn {
  private let request = SFSpeechAudioBufferRecognitionRequest()
  private var task: SFSpeechRecognitionTask?

  init(recognizer: SFSpeechRecognizer, answer: @escaping Answer) {
    request.requiresOnDeviceRecognition = true // audio never leaves this Mac
    request.shouldReportPartialResults = true
    request.contextualStrings = [phrase]
    var last = ""
    var done = false
    task = recognizer.recognitionTask(with: request) { result, error in
      if done { return }
      if let result { last = result.bestTranscription.formattedString }
      done = result?.isFinal == true || error != nil
      answer(joined([last]), done)
    }
  }

  func send(_ samples: [Int16]) { request.append(buffer(samples)) }
  func settle() { request.endAudio() }
  func cancel() { task?.cancel() }
}

/// The engine and the English to listen for it with, or the line saying why there's none, and the end.
func makeWakeEngine(_ o: Options, on queue: DispatchQueue) async -> (BeginTurn, String, String) {
  let wanted = languageOf(o.language) == "en" ? withRegion(o.language) : "en-US"
  #if compiler(>=6.2) && !NO_ANALYZER
  if o.engine != "recognizer", #available(macOS 26.0, *) {
    if let found = await analyzerWake(o, wanted: wanted) { return found }
    needsLanguage(wanted)
  }
  #endif
  if o.engine == "analyzer" { fail("unsupported", "This Mac doesn't have the newer speech engine.") }
  await allowSpeech(prompt: o.prompt)
  let here = Dictionary(SFSpeechRecognizer.supportedLocales().filter { languageOf(tag($0)) == "en" }.map { (tag($0), $0) }, uniquingKeysWith: { a, _ in a })
  var rest = Array(here.keys)
  while let pick = english(of: rest, wanted: wanted) {
    rest.removeAll { $0 == pick }
    guard let recognizer = SFSpeechRecognizer(locale: here[pick]!), recognizer.supportsOnDeviceRecognition else { continue }
    if !recognizer.isAvailable { fail("unavailable", "Speech recognition isn't available on this Mac right now.") }
    let callbacks = OperationQueue()
    callbacks.underlyingQueue = queue
    recognizer.queue = callbacks
    return ({ RecognizerWakeTurn(recognizer: recognizer, answer: $0) }, "recognizer", pick)
  }
  needsLanguage(wanted)
}
