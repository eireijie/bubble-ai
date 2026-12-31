import SwiftUI
import AVFoundation

/** Plays a sample of a voice: Bubble's own, this phone's, or the person's OpenAI / ElevenLabs account. */
@MainActor @Observable
final class VoicePreview: NSObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
  private(set) var playing: String?
  var error: String?
  private let synthesizer = AVSpeechSynthesizer()
  private var player: AVAudioPlayer?
  private var bubble: BubbleSpeaker?
  private var generation = 0

  override init() {
    super.init()
    synthesizer.delegate = self
  }

  func stop() {
    generation += 1
    synthesizer.stopSpeaking(at: .immediate)
    player?.stop()
    player = nil
    bubble?.cancel()
    playing = nil
  }

  /** Plays `text` in voice `id` of `engine`; "" means the agent's automatic voice. Pressing it again stops it. */
  func toggle(id: String, engine: String, agent: Agent, store: Store) async {
    if playing == id { stop(); return }
    stop()
    // a sample would take the speaker and microphone from a call
    if store.call != nil { error = "You're on a call. Listen to voices after it ends."; return }
    let mine = generation
    playing = id
    error = nil
    let text = "Hi, I'm \(agent.name). It's lovely to hear from you!"
    do {
      if engine == "bubble" {
        // the first time, it's still on its way from the computer
        let speaker = try bubble ?? BubbleSpeaker(voice: "", maker: BubbleVoice.at { try store.connection() }, other: NoOtherVoice(), patience: 30, language: { "en" })
        bubble = speaker
        speaker.voice = AgentVoices.bubbleVoice(AgentVoice(bubble: id), handle: agent.handle)
        try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try await speaker.speak(text) { _ in }
        if mine == generation { playing = nil }
      } else if engine == "device" {
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = try DeviceVoices.pick(preferred: id, seed: agent.handle, language: DeviceVoices.sampleLanguage(asked: id))
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate * 1.03
        try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        synthesizer.speak(utterance)
      } else {
        let voice = id.isEmpty
          ? (engine == "openai" ? AgentVoices.openai[AgentVoices.index(agent.handle, count: AgentVoices.openai.count)]
             : AgentVoices.elevenlabs[AgentVoices.index(agent.handle, count: AgentVoices.elevenlabs.count)].id)
          : id
        let data = try await store.speechAudio(provider: engine, voice: voice, text: text)
        guard mine == generation else { return }
        try AVAudioSession.sharedInstance().setCategory(.playback)
        let made = try AVAudioPlayer(data: data)
        made.delegate = self
        player = made
        made.play()
      }
    } catch {
      if mine == generation { self.error = error.localizedDescription; playing = nil }
    }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    Task { @MainActor in self.playing = nil }
  }
  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor in self.playing = nil }
  }
}

