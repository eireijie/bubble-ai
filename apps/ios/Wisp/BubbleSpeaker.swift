import AVFoundation
import Foundation

/** Where the sound of a voice made on the phone goes. */
@MainActor protocol SoundOut: AnyObject {
  func add(_ sound: VoiceSound) throws
  /** how long until all that was added has been heard */
  var left: TimeInterval { get }
  /** how loud it is right now, 0 to 1 */
  var level: Double { get }
  func stop()
}

/** Speaks with Bubble's own voice. Another voice says what it can't: another language, or while it isn't there yet. */
@MainActor
final class BubbleSpeaker: CallSpeaker {
  /** a reply waits this long for the first sound, or the next one, then the other voice says it */
  static let patience: TimeInterval = 5

  var voice: String
  let other: CallSpeaker
  /** its own sound plays through the app, so the call takes it out of the microphone; the other voice's may not be */
  private(set) var echoCancelled = true
  private let maker: VoiceMaker
  private let out: SoundOut
  private let patience: TimeInterval
  private let language: () -> String
  private var token = 0
  private var making: Task<Void, Error>?

  init(voice: String, maker: VoiceMaker, other: CallSpeaker, out: SoundOut? = nil, patience: TimeInterval = BubbleSpeaker.patience,
       language: @escaping () -> String = { CallPrefs.language.isEmpty ? Locale.preferredLanguages.first ?? "" : CallPrefs.language }) {
    self.voice = voice; self.maker = maker; self.other = other; self.out = out ?? SoundPlayer(); self.patience = patience; self.language = language
  }

  /** It speaks English. */
  static func speaks(_ text: String, language: String) -> Bool {
    if !language.isEmpty, Locale(identifier: language).language.languageCode?.identifier != "en" { return false }
    let letters = text.unicodeScalars.filter(\.properties.isAlphabetic)
    return letters.isEmpty || Double(letters.filter { $0.value < 0x250 }.count) / Double(letters.count) > 0.8
  }

  func prepare(_ text: String) {
    guard Self.speaks(text, language: language()) else { return other.prepare(text) }
    Task { try? await maker.ready(speed: CallPrefs.speed) }
  }

  func speak(_ text: String, level: @escaping @MainActor (Double) -> Void) async throws {
    cancel()
    let mine = token
    guard Self.speaks(text, language: language()) else { return try await leave(text, level) }
    echoCancelled = true
    var heard = false, last = Date(), whole = false
    let sound = maker.say(text, voice: voice, speed: CallPrefs.speed)
    let making = Task { @MainActor [out] in
      for try await piece in sound {
        guard mine == token else { return }
        try out.add(piece)
        heard = true; last = Date()
      }
      whole = !Task.isCancelled
    }
    self.making = making
    let watch = Task { @MainActor [out, patience] in
      while !Task.isCancelled {
        level(out.level)
        if out.left <= 0, Date().timeIntervalSince(last) > patience { making.cancel() }
        try? await Task.sleep(for: .milliseconds(50))
      }
    }
    defer { watch.cancel(); if mine == token { level(0) } }
    _ = try? await making.value
    guard mine == token else { return }
    // nothing came of it; cut off in the middle, what's left is in the chat
    if !heard && !whole { watch.cancel(); return try await leave(text, level) }
    // in a task of its own: the one that is speaking can be cancelled without wanting silence, and then waits for nothing
    await Task { while mine == token, out.left > 0 { try? await Task.sleep(for: .milliseconds(30)) } }.value
  }

  private func leave(_ text: String, _ level: @escaping @MainActor (Double) -> Void) async throws {
    echoCancelled = other.echoCancelled
    try await other.speak(text, level: level)
  }

  func cancel() {
    token += 1
    making?.cancel(); making = nil
    out.stop()
    other.cancel()
  }
}

/** In place of another voice where only Bubble's own will do: hearing a sample of it. */
@MainActor
final class NoOtherVoice: CallSpeaker {
  func speak(_ text: String, level: @escaping @MainActor (Double) -> Void) async throws { throw VoiceMakerError.notYet }
  func cancel() {}
}

/** Plays pieces of sound one after the other as they come, through the call's own audio. */
@MainActor
final class SoundPlayer: SoundOut {
  /** a little ahead of now, so a busy moment isn't heard as a gap */
  private static let lead: TimeInterval = 0.08
  private struct Piece { var sound: VoiceSound; var from: Date; var to: Date; var level: Double }

  private var engine: AVAudioEngine?
  private let node = AVAudioPlayerNode()
  private var rate = 0.0
  private var pieces: [Piece] = []
  private var ends = Date.distantPast
  private var changed: NSObjectProtocol?

  var left: TimeInterval { max(0, ends.timeIntervalSinceNow) }
  var level: Double {
    let now = Date()
    return pieces.first { $0.from <= now && now < $0.to }?.level ?? 0
  }

  func add(_ sound: VoiceSound) throws {
    guard !sound.samples.isEmpty else { return }
    try begin(sound.rate)
    let now = Date()
    pieces.removeAll { $0.to < now }
    let from = max(ends, now.addingTimeInterval(Self.lead))
    ends = from.addingTimeInterval(Double(sound.samples.count) / sound.rate)
    let power = (sound.samples.reduce(0) { $0 + $1 * $1 } / Float(sound.samples.count)).squareRoot()
    let piece = Piece(sound: sound, from: from, to: ends, level: min(1, Double(power) * 5))
    pieces.append(piece)
    play(piece.sound)
  }

  private func begin(_ rate: Double) throws {
    if let engine, self.rate == rate {
      if !engine.isRunning { try engine.start() }
      if !node.isPlaying { node.play() }
      return
    }
    // a new one, so it goes to whatever is connected now
    letGo()
    let made = AVAudioEngine()
    made.attach(node)
    made.connect(node, to: made.mainMixerNode, format: AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1))
    #if DEBUG
    if envVar("CALL_SILENT") == "1" { made.mainMixerNode.outputVolume = 0 }
    #endif
    made.prepare()
    do { try made.start() } catch { made.detach(node); throw error }
    engine = made
    self.rate = rate
    // headphones in or out: it stops by itself, and what hasn't been heard is played on the new ones
    changed = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: made, queue: .main) { [weak self] _ in
      Task { @MainActor in self?.playOn() }
    }
    node.play()
  }

  private func play(_ sound: VoiceSound) {
    guard let format = AVAudioFormat(standardFormatWithSampleRate: sound.rate, channels: 1),
          let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(sound.samples.count)) else { return }
    buffer.frameLength = buffer.frameCapacity
    sound.samples.withUnsafeBufferPointer { buffer.floatChannelData![0].update(from: $0.baseAddress!, count: $0.count) }
    node.scheduleBuffer(buffer)
  }

  private func playOn() {
    let now = Date(), rest = pieces.filter { $0.to > now }
    guard !rest.isEmpty, let engine else { return }
    node.stop()
    if !engine.isRunning { try? engine.start() }
    guard engine.isRunning else { return }
    node.play()
    for piece in rest { play(piece.sound) }
  }

  func stop() {
    pieces = []; ends = .distantPast
    // only once it has an engine: stopping one that has none ends the app
    if engine != nil { node.stop() }
  }

  private func letGo() {
    if let changed { NotificationCenter.default.removeObserver(changed) }
    changed = nil
    engine?.stop()
    engine?.detach(node)
    engine = nil
  }
  isolated deinit { letGo() }
}
