import AVFoundation
import Speech

/**
 * Talk instead of type: the composer's mic. It turns what you say into text as you say it (the same
 * on-device speech recognition a voice call uses) and hands the words to the message field.
 */
@MainActor @Observable
final class Dictation {
  private(set) var active = false
  var error: String?
  /** a new one each time: an engine that has seen one microphone keeps its format, and a tap in the old format aborts the app once AirPods connect */
  @ObservationIgnored private var engine = AVAudioEngine()
  @ObservationIgnored private var request: SFSpeechAudioBufferRecognitionRequest?
  @ObservationIgnored private var task: SFSpeechRecognitionTask?
  /** a start is waiting on permissions or the microphone; another tap must not begin a second one */
  @ObservationIgnored private var starting = false
  /** bumped by every start and stop, so results from a finished session can't touch the next one */
  @ObservationIgnored private var generation = 0

  func toggle(_ onText: @escaping (String) -> Void) {
    if active { stop(); return }
    guard !starting else { return }
    starting = true
    Task { await start(onText); starting = false }
  }

  private func start(_ onText: @escaping (String) -> Void) async {
    error = nil
    guard await CallAudio.requestMicrophone(), await CallAudio.requestSpeech() else {
      error = "Allow the microphone and speech recognition for Bubble AI in Settings to dictate."
      return
    }
    guard let recognizer = SFSpeechRecognizer(), recognizer.isAvailable else {
      error = "Dictation isn't available right now."
      return
    }
    let session = AVAudioSession.sharedInstance()
    // touching inputNode with no audio input aborts the app; say so instead
    guard Self.hasInput(session) else {
      error = "No microphone is available right now."
      return
    }
    generation += 1
    let mine = generation
    do {
      try session.setCategory(.record, mode: .measurement, options: .duckOthers)
      try session.setActive(true, options: .notifyOthersOnDeactivation)
      let request = SFSpeechAudioBufferRecognitionRequest()
      request.shouldReportPartialResults = true
      self.request = request
      engine = AVAudioEngine()
      let input = engine.inputNode
      let format = input.outputFormat(forBus: 0)
      // a microphone that isn't ready reports 0 Hz, and a tap on that aborts the app
      guard format.sampleRate > 0, format.channelCount > 0 else { throw CallAudioError.noMicrophone }
      Self.tap(input, format, into: request)
      engine.prepare()
      try engine.start()
      task = recognizer.recognitionTask(with: request) { [weak self] result, failure in
        let text = result?.bestTranscription.formattedString
        let done = failure != nil || result?.isFinal == true
        Task { @MainActor in
          guard let self, self.generation == mine else { return }
          if let text { onText(text) }
          if done { self.stop() }
        }
      }
      active = true
    } catch {
      stop()
      self.error = "Couldn't start the microphone."
    }
  }

  /**
   * Sends what the microphone hears to the recognizer. Not on the main actor, on purpose: the audio thread calls
   * the closure, and one written in a main-actor method belongs to the main actor, so Swift 6 ends the app at the
   * first sound.
   */
  nonisolated static func tap(_ node: AVAudioNode, _ format: AVAudioFormat, into request: SFSpeechAudioBufferRecognitionRequest) {
    node.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
  }

  /** the same check a voice call makes before it touches the microphone */
  static func hasInput(_ session: AVAudioSession) -> Bool {
    session.isInputAvailable && (!session.currentRoute.inputs.isEmpty || !(session.availableInputs ?? []).isEmpty)
  }

  func stop() {
    generation += 1
    guard active || request != nil else { return }
    if engine.isRunning { engine.stop() }
    if Self.hasInput(AVAudioSession.sharedInstance()) { engine.inputNode.removeTap(onBus: 0) }
    request?.endAudio()
    task?.cancel()
    request = nil
    task = nil
    active = false
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
