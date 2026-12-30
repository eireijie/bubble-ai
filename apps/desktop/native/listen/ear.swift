// A call's second ear: a better model than macOS's, on this Mac too, that hears a sentence once more at a pause.

import Foundation

/// The second ear: hears what was said once more, all at once, when they pause. Wrong words went from 4.6%
/// to 1.7% with it (docs/voice.md).
final class Ear: @unchecked Sendable {
  static let languages: Set<String> = ["en", "fr", "de", "it", "es", "pt", "el", "nl", "pl", "zh", "ja", "ko", "vi", "ar"]
  private let work = DispatchQueue(label: "bubble.listen.ear", qos: .userInitiated)
  private let lock = NSLock()
  private var open = false
  private var missed = 0
  private var ear = bubble_ear()

  var ready: Bool { lock.withLock { open } }

  /// Three times in a row nothing, or too late: this Mac can't, so the engine's careful setting does it again.
  func came(_ heard: Bool) {
    let gaveUp = lock.withLock {
      missed = heard ? 0 : missed + 1
      if missed < 3 || !open { return false }
      open = false
      return true
    }
    if gaveUp { note("second ear: given up on") }
  }

  /// Only a helper built to have one does (build-listen.mjs), so the app people get can't be made to load a library.
  /// Opens in its own time (a tenth of a second, or several the first time ever); nobody waits for it.
  init?(lib: String, model: String, language: String) {
    #if arch(arm64) && SECOND_EAR
    let language = languageOf(language)
    if lib.isEmpty || model.isEmpty || !Self.languages.contains(language) { return nil }
    work.async { [self] in
      if let why = ear_open(&ear, lib, model, strdup(language)) { return note("second ear: \(String(cString: why))") }
      _ = run([Int16](repeating: 0, count: Int(sampleRate))) // the first run is the slow one
      lock.withLock { open = true }
      note("second ear: ready")
    }
    #else
    return nil
    #endif
  }

  private func note(_ line: String) { FileHandle.standardError.write(Data((line + "\n").utf8)) }

  private func run(_ samples: [Int16]) -> String? {
    // it makes sentences up when the sound is completely blank, as it is while the page's gate is shut;
    // with a trace of noise there, far too quiet to hear, it doesn't
    var noise = SystemRandomNumberGenerator()
    let sound = samples.map { $0 == 0 ? Float.random(in: -0.0005...0.0005, using: &noise) : Float($0) / 32768 }
    return ear_hear(&ear, sound, Int32(sound.count)).map { String(cString: $0) }
  }

  func hear(_ samples: [Int16]) async -> String {
    await withCheckedContinuation { answer in work.async { [self] in answer.resume(returning: joined([run(samples) ?? ""])) } }
  }
}
