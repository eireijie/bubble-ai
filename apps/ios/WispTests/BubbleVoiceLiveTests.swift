import SwiftUI
import XCTest
@testable import Wisp

/**
 * Bubble's own voice for real, on a hub that has it: how soon it speaks and how fast. Silent: nothing is played.
 * Runs only when told where the hub is (TEST_RUNNER_VOICE_HUB, TEST_RUNNER_VOICE_TOKEN; TEST_RUNNER_VOICE_OUT for
 * a folder the sound is written to).
 */
@MainActor
final class BubbleVoiceLiveTests: XCTestCase {
  func testItSpeaks() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let hub = env["VOICE_HUB"].flatMap(URL.init), let token = env["VOICE_TOKEN"] else { throw XCTSkip("no hub to speak with") }
    let voice = try BubbleVoice.at { API(base: hub, token: token) }
    defer { voice.letGo() }
    for round in ["first time", "files kept"] {
      let began = Date()
      try await voice.ready(speed: 1)
      print("@@ \(round): ready after \(String(format: "%.2f", Date().timeIntervalSince(began)))s")
      for (name, text) in [("hadley", "Sure. The bakery can take it at eight."), ("hugh", "I've moved the delivery to tomorrow morning, and I let Sam know. The new slot is between eight and nine, so someone should be at the door.")] {
        let asked = Date()
        var first = 0.0, samples: [Float] = [], rate = 0.0
        for try await piece in voice.say(text, voice: name, speed: 1) {
          if samples.isEmpty { first = Date().timeIntervalSince(asked) }
          samples += piece.samples; rate = piece.rate
        }
        let took = Date().timeIntervalSince(asked), long = Double(samples.count) / rate
        print("@@ \(round), \(name): first sound \(String(format: "%.2f", first))s, \(String(format: "%.1f", long))s of speech made in \(String(format: "%.1f", took))s")
        XCTAssertGreaterThan(long, 1.5)
        XCTAssertGreaterThan(samples.map(abs).max() ?? 0, 0.05, "there's something to hear")
        if let out = env["VOICE_OUT"] { try WavRecorder.wav(samples.withUnsafeBufferPointer { b in b.reduce(into: Data()) { $0.append(contentsOf: withUnsafeBytes(of: Int16($1 * 32767).littleEndian, Array.init)) } }, rate: Int(rate)).write(to: URL(fileURLWithPath: out).appending(path: "\(name).wav")) }
      }
      voice.letGo()
    }
  }

  private final class NoMicrophone: CallListener {
    func start() async throws {}
    func stop() {}
  }
  private func wait(_ seconds: Double, _ what: String, for done: () -> Bool) async throws {
    let end = Date().addingTimeInterval(seconds)
    while !done() {
      if Date() > end { throw XCTSkip.gaveUp(what) }
      try await Task.sleep(for: .milliseconds(20))
    }
  }

  /** The app calls an agent on that hub: it's asked something, and answers in Bubble's voice; then it asks something and hears "yes". Say BUBBLE_CALL_SILENT=1 to keep it quiet. */
  func testACall() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let hub = env["VOICE_HUB"].flatMap(URL.init), let token = env["VOICE_TOKEN"], env["VOICE_CALL"] == "1" else { throw XCTSkip("no agent to call") }
    setenv("BUBBLE_HUB", hub.absoluteString, 1); setenv("BUBBLE_TOKEN", token, 1)
    let store = Store(persistToken: { _ in })
    try await wait(15, "connected") { store.connected && !store.agents.isEmpty }
    let agent = try XCTUnwrap(store.agents.first { $0.handle == "harry" })
    let channel = try XCTUnwrap(store.channels.first { store.dmAgent($0)?.id == agent.id })
    var microphone: ListenCallbacks!
    CallEngines.pretend = { microphone = $0; return NoMicrophone() }
    defer { CallEngines.pretend = nil; store.endCall(); CallWindow.hide() }
    // what keeps the call going in the app; it brings up the call's screen too
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first), window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(rootView: Color.clear.callLifecycle().environment(store))
    window.isHidden = false
    defer { window.isHidden = true }
    store.startCall(agent: agent, channel: channel)
    let call = try XCTUnwrap(store.call)
    try await wait(10, "ready") { call.state.ready }
    XCTAssertEqual(call.speakEngine, "bubble")
    // its first words don't wait for the voice to load
    try await Task.sleep(for: .seconds(4))

    var asked = Date()
    microphone.final("What's for dinner tonight? It's in menu.txt.")
    try await wait(40, "an answer heard") { call.state.speaking && call.state.speechLevel > 0.02 }
    print("@@ call: heard \(String(format: "%.1f", Date().timeIntervalSince(asked)))s after the question")
    try await wait(40, "the answer") { call.state.agentCaption.lowercased().contains("risotto") }
    try await wait(40, "the end of it") { !call.state.speaking && !call.state.waiting }
    print("@@ call: \(call.state.agentCaption)")

    microphone.final("Now use your request_approval tool with the summary Send the email to Sam, and tell me what I answered.")
    try await wait(60, "a question") { call.question(store) != nil }
    print("@@ asks: \(call.question(store)!.summary)")
    try await wait(10, "it's on screen") { call.ask.isSpoken(call.state) }
    try await Task.sleep(for: .seconds(1.5))
    asked = Date()
    microphone.final("Yes.")
    try await wait(5, "the yes sent") { store.pendingApprovals.isEmpty }
    print("@@ yes sent \(String(format: "%.1f", Date().timeIntervalSince(asked)))s after it was said")
    XCTAssertEqual(store.approvals.last?.status, "approved")
    try await wait(60, "what comes of it") { call.state.speaking && call.state.speechLevel > 0.02 }
    try await wait(40, "the end of that") { !call.state.speaking && !call.state.waiting }
    print("@@ then: \(call.state.agentCaption) \(call.state.error)")
  }
}

private extension XCTSkip {
  struct GaveUp: LocalizedError { var what: String; var errorDescription: String? { "waited too long for: \(what)" } }
  static func gaveUp(_ what: String) -> GaveUp { GaveUp(what: what) }
}
