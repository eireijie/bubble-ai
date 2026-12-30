import SwiftUI
import XCTest
@testable import Wisp

@MainActor
private final class QuietListener: CallListener {
  var failure: Error?
  func start() async throws { if let failure { throw failure } }
  func stop() {}
}

@MainActor
private final class HeldSpeaker: CallSpeaker {
  private var finish: CheckedContinuation<Void, Never>?
  func speak(_ text: String, level: @escaping @MainActor (Double) -> Void) async throws {
    level(0.8)
    await withCheckedContinuation { finish = $0 }
  }
  func prepare(_ text: String) {}
  func cancel() { let f = finish; finish = nil; f?.resume() }
}

/**
 * The call screen and the bar, drawn in a real window in each state they have, at an ordinary and a
 * small phone's size. Set TEST_RUNNER_SHOTS_DIR when running to keep the pictures.
 */
@MainActor
final class CallViewTests: XCTestCase {
  private var callbacks: ListenCallbacks!
  private var list: [Message] = []
  private let listener = QuietListener()

  private func reply(_ body: String) -> Message {
    let json = #"{"id":"m2","channelId":"c1","threadId":null,"author":{"kind":"agent","id":"a1"},"body":"\#(body)","parts":[],"createdAt":"2026-12-21T10:00:02Z"}"#
    return try! Wire.decoder.decode(Message.self, from: Data(json.utf8))
  }

  private func call(_ name: String = "Scout", status: String = "online") async throws -> (Store, CallController, VoiceCallSession) {
    let store = Store(loadSession: false, persistToken: { _ in })
    let agent = try Wire.decoder.decode(Agent.self, from: Data(#"{"id":"a1","name":"\#(name)","handle":"scout","harness":"claude-code","status":"\#(status)"}"#.utf8))
    let channel = try Wire.decoder.decode(Channel.self, from: Data(#"{"id":"c1","name":"scout","kind":"dm","topic":"","createdAt":"2026-12-21T10:00:00Z"}"#.utf8))
    store.agents = [agent]
    store.connected = true
    let session = VoiceCallSession(agentId: "a1", channelId: "c1", cloudListening: false,
      listener: { [self] cb in callbacks = cb; return listener }, speaker: HeldSpeaker(),
      send: { _ in }, messages: { [self] in list }, timing: CallTiming(filler: .seconds(60), longWork: .seconds(60), micHint: .seconds(60)))
    let controller = CallController(agent: agent, channel: channel)
    controller.adopt(session, store: store)
    await session.start()
    return (store, controller, session)
  }

  private func event(_ session: VoiceCallSession, _ type: String, _ tool: String, file: String? = nil, detail: String? = nil) {
    session.event(CallRunEvent(runId: "r1", agentId: "a1", channelId: "c1", threadId: nil, type: type, text: nil, tool: tool, file: file, detail: detail))
  }

  private func settle() async { try? await Task.sleep(for: .milliseconds(150)) }

  /** the board's moment: you asked, it answered, and it's still doing the last thing */
  private func busy(_ name: String = "Scout") async throws -> (Store, CallController, VoiceCallSession) {
    let made = try await call(name)
    let session = made.2
    callbacks.final("Can you move tomorrow's delivery to the morning?")
    await settle()
    event(session, "tool_call", "Read", file: "/orders/delivery.csv")
    event(session, "tool_result", "Read")
    event(session, "tool_call", "WebSearch", detail: "morning slots")
    event(session, "tool_result", "WebSearch")
    list = [reply("Sure. The bakery can take it at 8. I'm writing to them now.")]
    session.sync()
    await settle()
    event(session, "tool_call", "Bash")
    return made
  }

  private func shot(_ name: String, _ view: some View, store: Store, size: CGSize = CGSize(width: 402, height: 874), dark: Bool = true, type: DynamicTypeSize? = nil) async throws {
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let root = view.environment(store).appearance().background(Palette.ground)
    let host = UIHostingController(rootView: type.map { AnyView(root.dynamicTypeSize($0)) } ?? AnyView(root))
    let window = UIWindow(windowScene: scene)
    window.frame = CGRect(origin: .zero, size: size)
    window.windowLevel = .alert + 1
    window.overrideUserInterfaceStyle = dark ? .dark : .light
    window.rootViewController = host
    window.isHidden = false
    // a small phone has a short status bar and no home indicator
    if size.height < 700 {
      window.layoutIfNeeded()
      let safe = host.view.safeAreaInsets
      host.additionalSafeAreaInsets = UIEdgeInsets(top: 20 - safe.top, left: 0, bottom: -safe.bottom, right: 0)
    }
    await settle()
    let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
    window.isHidden = true
    window.rootViewController = nil
    let png = try XCTUnwrap(image.pngData())
    XCTAssertGreaterThan(png.count, 4000, name)
    let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let dir = ProcessInfo.processInfo.environment["SHOTS_DIR"] {
      try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
      try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }
  }

  private let small = CGSize(width: 375, height: 667)

  func testTheCallScreen() async throws {
    var (store, call, session) = try await busy()
    try await shot("call-dark", CallScreen(call: call), store: store)
    try await shot("call-light", CallScreen(call: call), store: store, dark: false)
    try await shot("call-small-phone", CallScreen(call: call), store: store, size: small)
    try await shot("call-large-text", CallScreen(call: call), store: store, type: .accessibility3)
    try await shot("call-small-large-text", CallScreen(call: call), store: store, size: small, type: .accessibility3)
    try await shot("call-typing", CallScreen(call: call, typing: true), store: store)
    try await shot("call-typing-small-phone", CallScreen(call: call, typing: true), store: store, size: CGSize(width: 375, height: 420))
    try await shot("call-voices", CallScreen(call: call, picking: true), store: store)
    try await shot("call-voices-light", CallScreen(call: call, picking: true), store: store, dark: false)
    try await shot("call-voices-small-phone", CallScreen(call: call, picking: true), store: store, size: small)
    try await shot("call-voices-large-text", CallScreen(call: call, picking: true), store: store, type: .accessibility3)
    await session.mute(true)
    try await shot("call-muted", CallScreen(call: call), store: store)
    session.stop()

    (store, call, session) = try await self.call()
    callbacks.level(0.7)
    callbacks.partial("What's left to pack today")
    try await shot("call-listening", CallScreen(call: call), store: store)
    session.stop()

    (store, call, session) = try await self.call("Scout", status: "offline")
    try await shot("call-asleep", CallScreen(call: call), store: store)
    session.stop()

    listener.failure = CallAudioError.microphoneDenied
    (store, call, session) = try await self.call()
    try await shot("call-no-microphone", CallScreen(call: call), store: store)
    try await shot("call-no-microphone-small", CallScreen(call: call), store: store, size: small, dark: false)
    session.stop()
    listener.failure = nil
  }

  func testAQuestionAndBubblesVoices() async throws {
    let (store, call, session) = try await busy()
    call.adopt(session, speaks: "bubble", store: store)
    let (now, offered) = call.offeredVoices()
    XCTAssertEqual(offered.map(\.label), ["Hadley", "Trevor", "Juniper", "Hugh"])
    XCTAssertTrue(offered.contains { $0.id == now })
    call.voice.bubble = "easton"
    XCTAssertEqual(call.offeredVoices().list.map(\.label), ["Easton", "Hadley", "Trevor", "Juniper"], "the one it speaks with is always there")
    try await shot("call-bubble-voices", CallScreen(call: call, picking: true), store: store)

    func approval(_ summary: String, _ more: String = "") throws -> Approval {
      try Wire.decoder.decode(Approval.self, from: Data(#"{"id":"q\#(summary.count)","agentId":"a1","channelId":"c1","threadId":null,"summary":"\#(summary)","details":"","status":"pending","decidedBy":null,"note":"","createdAt":"\#(Date().ISO8601Format())","decidedAt":null\#(more)}"#.utf8))
    }
    store.approvals = [try approval("Send the email to Sam?")]
    XCTAssertEqual(call.question(store)?.summary, "Send the email to Sam?")
    try await shot("call-question", CallScreen(call: call), store: store)
    // the picture's window is gone, so its card is too
    call.ask = CallAsk()
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first), window = UIWindow(windowScene: scene)
    window.rootViewController = UIHostingController(rootView: CallScreen(call: call).environment(store).appearance())
    window.isHidden = false
    await settle()
    XCTAssertTrue(call.ask.isSpoken(call.state), "a yes counts while it's on screen")
    call.settingsOpen = true
    await settle()
    XCTAssertFalse(call.ask.isSpoken(call.state), "not with something over it")
    call.settingsOpen = false
    window.isHidden = true; window.rootViewController = nil
    await settle()
    try await shot("call-question-light", CallScreen(call: call), store: store, dark: false)
    try await shot("call-question-small-phone", CallScreen(call: call), store: store, size: small)
    try await shot("call-question-voices-small-phone", CallScreen(call: call, picking: true), store: store, size: small)
    try await shot("call-question-large-text", CallScreen(call: call), store: store, type: .accessibility3)
    call.ask.problem = .init(id: "q0", text: "Not this one")
    call.ask.problem = .init(id: store.approvals[0].id, text: "Couldn't reach Bubble AI.")
    try await shot("call-question-error", CallScreen(call: call), store: store)
    call.ask = CallAsk()
    store.approvals = [try approval("Add 3 photos to Dropbox in the folder Shared with the whole family, and replace the ones from last year?", #","storage":{"connectionName":"Mine","service":"dropbox","action":"upload","path":"/a","size":3}"#)]
    try await shot("call-question-open", CallScreen(call: call), store: store)
    store.approvals = [try approval("Send the email to Sam?")]
    store.approvals[0].threadId = "m9"
    XCTAssertNil(call.question(store), "the call doesn't hear what comes of one in a thread")
    var mine = try approval("Send the email to Sam?"); mine.status = "approved"
    store.approvals = [mine]
    XCTAssertNil(call.question(store))
    session.stop()
  }

  func testTheBar() async throws {
    let (store, call, session) = try await busy()
    call.expanded = false
    let top = VStack(spacing: 0) { CallBarSlot(); Spacer() }
    store.startCallForTests(call)
    try await shot("bar-dark", top, store: store)
    try await shot("bar-light", top, store: store, dark: false)
    await session.mute(true)
    try await shot("bar-muted", top, store: store, size: small)
    await session.mute(false)
    try await shot("bar-large-text", top, store: store, size: small, type: .accessibility3)
    store.endCall()
    XCTAssertNil(store.call)
  }

  func testALongNameStillLeavesTheBarItsButtons() async throws {
    let (store, call, session) = try await busy("Bartholomew the Delivery Planner")
    store.startCallForTests(call)
    try await shot("call-long-name", CallScreen(call: call), store: store, size: small)
    call.expanded = false
    let top = VStack(spacing: 0) { CallBarSlot(); Spacer() }
    try await shot("bar-long-name", top, store: store, size: small)
    await session.mute(true)
    try await shot("bar-long-name-muted", top, store: store, size: small)
    store.endCall()
  }
}
