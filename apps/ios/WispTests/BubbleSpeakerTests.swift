import XCTest
@testable import Wisp

/** Makes the pieces it's given, or waits, or fails. */
@MainActor
private final class FakeMaker: VoiceMaker {
  var asked: [(text: String, voice: String)] = []
  var readied = 0
  var pieces = 2
  var failure: Error?
  /** no more comes after the pieces, and no end either */
  var stalls = false
  func ready(speed: Double) async throws { readied += 1 }
  func say(_ text: String, voice: String, speed: Double) -> AsyncThrowingStream<VoiceSound, Error> {
    asked.append((text, voice))
    return AsyncThrowingStream { out in
      for _ in 0..<pieces { out.yield(VoiceSound(samples: [0.5], rate: 24_000)) }
      if stalls { return }
      out.finish(throwing: failure)
    }
  }
}

@MainActor
private final class FakeOut: SoundOut {
  var added = 0, stops = 0
  var left: TimeInterval = 0
  var level = 0.5
  func add(_ sound: VoiceSound) throws { added += 1 }
  func stop() { stops += 1; left = 0 }
}

@MainActor
private final class OtherVoice: CallSpeaker {
  var said: [String] = []
  func speak(_ text: String, level: @escaping @MainActor (Double) -> Void) async throws { said.append(text) }
  func cancel() {}
}

@MainActor
final class BubbleSpeakerTests: XCTestCase {
  private let maker = FakeMaker(), out = FakeOut(), other = OtherVoice()
  private var language = "en-US"
  private func speaker(patience: TimeInterval = 0.3) -> BubbleSpeaker {
    BubbleSpeaker(voice: "hugh", maker: maker, other: other, out: out, patience: patience, language: { [self] in language })
  }

  func testItSpeaksInItsVoiceAndIsDoneOnceItWasHeard() async throws {
    let speaker = speaker()
    speaker.prepare("On it…")
    out.left = 0.2
    var levels: [Double] = []
    let began = Date()
    let speaking = Task { try await speaker.speak("Hello there.") { levels.append($0) } }
    try await Task.sleep(for: .milliseconds(120))
    XCTAssertEqual(out.added, 2)
    out.left = 0
    try await speaking.value
    XCTAssertGreaterThan(Date().timeIntervalSince(began), 0.1)
    XCTAssertEqual(maker.asked.map(\.voice), ["hugh"])
    XCTAssertEqual(maker.readied, 1)
    XCTAssertTrue(speaker.echoCancelled)
    XCTAssertTrue(levels.contains(0.5))
    XCTAssertEqual(levels.last, 0)
    XCTAssertEqual(other.said, [])
  }

  func testAnotherLanguageIsLeftToTheOtherVoice() async throws {
    let speaker = speaker()
    try await speaker.speak("今日は晴れです") { _ in }
    language = "de-DE"
    try await speaker.speak("Guten Morgen") { _ in }
    XCTAssertEqual(other.said, ["今日は晴れです", "Guten Morgen"])
    XCTAssertEqual(maker.asked.count, 0)
    XCTAssertFalse(speaker.echoCancelled, "the phone's own voice may be heard back")
  }

  func testTheOtherVoiceSaysItWhenNothingComes() async throws {
    maker.pieces = 0; maker.stalls = true
    let speaker = speaker()
    try await speaker.speak("Hello there.") { _ in }
    XCTAssertEqual(other.said, ["Hello there."], "it waited long enough")
    maker.stalls = false; maker.failure = VoiceMakerError.unavailable
    try await speaker.speak("Again.") { _ in }
    XCTAssertEqual(other.said, ["Hello there.", "Again."])
  }

  func testCutOffInTheMiddleItIsNotSaidTwice() async throws {
    maker.stalls = true
    let speaker = speaker()
    try await speaker.speak("Hello there.") { _ in }
    XCTAssertEqual(out.added, 2)
    XCTAssertEqual(other.said, [])
  }

  func testStoppingItEndsItAtOnce() async throws {
    maker.stalls = true
    let speaker = speaker(patience: 30)
    let speaking = Task { try await speaker.speak("A long answer.") { _ in } }
    try await Task.sleep(for: .milliseconds(80))
    let stops = out.stops
    speaker.cancel()
    try await speaking.value
    XCTAssertGreaterThan(out.stops, stops)
    XCTAssertEqual(other.said, [])
  }

  func testTheSoundIsReadAsItWasWritten() {
    XCTAssertEqual(BubbleVoice.samples(Data([0x00, 0x40, 0x00, 0xC0, 0x00, 0x00])), [0.5, -0.5, 0])
  }

  func testThePageOnlyGetsTheVoicesOwnFiles() {
    let files = VoiceFiles(hub: URL(string: "http://hub.test:4747")!, in: URL(fileURLWithPath: "/tmp/caches"))
    XCTAssertTrue(files.place("/phone-voice.html").served)
    XCTAssertNil(files.place("/phone-voice.html").kept, "asked for every time, so an update is noticed")
    XCTAssertTrue(files.place("/voice-model/phonon-31m-en-1/model.q8.gguf").kept?.path.hasSuffix("/voice-model/phonon-31m-en-1/model.q8.gguf") == true)
    for path in ["/", "/api/voice/settings", "/assets/../page.html", "/voice-model/../../x", "/files/a", "/assets/a/b"] { XCTAssertFalse(files.place(path).served, path) }
    let elsewhere = VoiceFiles(hub: URL(string: "http://other.test")!, in: URL(fileURLWithPath: "/tmp/caches"))
    XCTAssertNotEqual(files.place("/assets/a.js").kept, elsewhere.place("/assets/a.js").kept)
    XCTAssertEqual(VoiceFiles.kind("/assets/a.wasm"), "application/wasm")
  }

  func testBubblesVoiceIsSavedInWordsOlderAppsKnow() throws {
    var s = try Wire.decoder.decode(VoicePreferences.self, from: Data(#"{"listen":"device","speak":"device","own":true,"openaiKey":"","elevenlabsKey":""}"#.utf8))
    XCTAssertEqual(s.engine, "bubble")
    s.engine = "device"
    XCTAssertEqual([s.speak, "\(s.own!)"], ["device", "false"])
    s.engine = "bubble"
    XCTAssertEqual([s.speak, "\(s.own!)"], ["device", "true"])
    s.engine = "openai"
    XCTAssertEqual(s.engine, "openai")
    var old = VoicePreferences(listen: "device", speak: "device", openaiKey: "", elevenlabsKey: "")
    XCTAssertEqual(old.engine, "device")
    old.engine = "openai"
    let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(old)) as? [String: Any])
    XCTAssertEqual(Set(sent.keys), ["listen", "speak", "openaiKey", "elevenlabsKey"], "a hub from before it refuses words it doesn't know")
  }

  func testAnAgentKeepsItsOwnVoice() throws {
    let auto = AgentVoices.bubbleVoice(nil, handle: "harry")
    XCTAssertTrue(AgentVoices.bubble.prefix(4).contains { $0.id == auto })
    XCTAssertEqual(AgentVoices.bubbleVoice(AgentVoice(bubble: ""), handle: "harry"), auto)
    XCTAssertEqual(AgentVoices.bubbleVoice(AgentVoice(bubble: "easton"), handle: "harry"), "easton")
    XCTAssertEqual(AgentVoices.bubbleVoice(AgentVoice(bubble: "gone"), handle: "harry"), auto)
    XCTAssertEqual(AgentVoices.name(AgentVoice(bubble: "easton", openai: "nova"), engine: "bubble", handle: "harry", installed: []), "Easton")
    XCTAssertEqual(AgentVoices.name(AgentVoice(openai: "nova"), engine: "openai", handle: "harry", installed: []), "Nova")
    XCTAssertEqual(AgentVoices.name(nil, engine: "device", handle: "harry", installed: []), "Automatic")
  }
}
