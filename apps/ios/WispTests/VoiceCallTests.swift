import XCTest
@testable import Wisp

@MainActor
private final class FakeListener: CallListener {
  var starts = 0, stops = 0
  var failure: Error?
  /** hold the mic start open until `release`, like waiting on a permission */
  var hold = false
  var release: CheckedContinuation<Void, Never>?
  func start() async throws {
    starts += 1
    if hold { await withCheckedContinuation { release = $0 } }
    if let failure { throw failure }
  }
  func stop() { stops += 1 }
}

@MainActor
private final class FakeSpeaker: CallSpeaker {
  var said: [String] = []
  var cancels = 0
  var echoCancelled = false
  var finish: CheckedContinuation<Void, Never>?
  /** hold the speech open until `end()`, like real playback */
  var hold = true
  func speak(_ text: String, level: @escaping @MainActor (Double) -> Void) async throws {
    said.append(text)
    if hold { await withCheckedContinuation { finish = $0 } }
  }
  var prepared: [String] = []
  func prepare(_ text: String) { prepared.append(text) }
  func cancel() { cancels += 1; end() }
  func end() { let f = finish; finish = nil; f?.resume() }
}

@MainActor
final class VoiceCallTests: XCTestCase {
  private var listener = FakeListener()
  private var speaker = FakeSpeaker()
  private var callbacks: ListenCallbacks!
  private var sent: [String] = []
  private var sendError: Error?
  private var list: [Message] = []
  private var session: VoiceCallSession!

  private func msg(_ id: String, kind: String = "agent", author: String = "a1", body: String = "hi", parts: String = "[]", at: Int = 0) -> Message {
    let json = #"{"id":"\#(id)","channelId":"c1","threadId":null,"author":{"kind":"\#(kind)","id":"\#(author)"},"body":"\#(body)","parts":\#(parts),"createdAt":"2026-10-24T10:00:\#(String(format: "%02d", at))Z"}"#
    return try! Wire.decoder.decode(Message.self, from: Data(json.utf8))
  }

  private func makeSession(cloud: Bool = false, filler: Duration = .seconds(30)) async -> VoiceCallSession {
    let s = VoiceCallSession(agentId: "a1", channelId: "c1", cloudListening: cloud,
      listener: { [self] cb in callbacks = cb; return listener }, speaker: speaker,
      send: { [self] text in if let sendError { throw sendError }; sent.append(text) },
      messages: { [self] in list }, timing: CallTiming(filler: filler, longWork: .seconds(60), micHint: .seconds(60)))
    session = s
    await s.start()
    return s
  }

  private func settle() async { for _ in 0..<5 { await Task.yield() } }

  func testStartMakesTheCallReadyAndStartsTheClock() async {
    let s = await makeSession()
    XCTAssertTrue(s.state.ready)
    XCTAssertNotNil(s.state.startedAt)
    XCTAssertEqual(listener.starts, 1)
  }

  func testListenerCallbacksAfterTheCallIsGoneAreIgnored() async {
    _ = await makeSession()
    session = nil
    await settle()
    callbacks.level(0.5)
    callbacks.partial("hello")
    callbacks.final("hello")
    callbacks.activity(true)
    callbacks.error("late")
  }

  func testMuteWhileTheMicIsStartingTurnsItBackOff() async {
    listener.hold = true
    let s = VoiceCallSession(agentId: "a1", channelId: "c1", cloudListening: false,
      listener: { [self] cb in callbacks = cb; return listener }, speaker: speaker,
      send: { _ in }, messages: { [self] in list }, timing: CallTiming(filler: .seconds(30), longWork: .seconds(60), micHint: .seconds(60)))
    session = s
    let starting = Task { await s.start() }
    await settle()
    await s.mute(true)
    let stopsAfterMute = listener.stops
    listener.release?.resume()
    await starting.value
    XCTAssertEqual(listener.stops, stopsAfterMute + 1, "the late mic is switched off again")
    XCTAssertFalse(s.state.ready)
  }

  func testListenerFailureAsksForTheMicrophone() async {
    listener.failure = CallAudioError.microphoneDenied
    let s = await makeSession()
    XCTAssertFalse(s.state.ready)
    XCTAssertTrue(s.state.needsMic)
    XCTAssertFalse(s.state.error.isEmpty)
  }

  func testWhatIsSaidIsSentAndTheReplyIsSpoken() async {
    let s = await makeSession()
    callbacks.final("  what's the weather  ")
    await settle()
    XCTAssertEqual(sent, ["what's the weather"])
    XCTAssertTrue(s.state.waiting)
    XCTAssertEqual(s.state.userCaption, "what's the weather")
    list = [msg("m1", kind: "user", author: "u1", body: "what's the weather", at: 1), msg("m2", body: "It's sunny. Bring a hat.\\n\\nMore detail follows in a long paragraph.", at: 2)]
    s.sync()
    await settle()
    XCTAssertFalse(s.state.waiting)
    XCTAssertEqual(speaker.said, ["It's sunny. Bring a hat."])
    XCTAssertTrue(s.state.speaking)
    speaker.end(); await settle()
    XCTAssertFalse(s.state.speaking)
  }

  func testFirstSentenceIsSpokenWhileWorkingAndOnlyTheRestAfter() async {
    let s = await makeSession()
    callbacks.final("what is in main"); await settle()
    XCTAssertEqual(s.state.phase, .thinking)
    s.event(CallRunEvent(runId: "r1", agentId: "a1", channelId: "c1", threadId: nil, type: "tool_call", text: nil, tool: "Read", file: "/a/b/main.ts"))
    XCTAssertEqual(s.state.phase, .working)
    XCTAssertEqual(s.state.activity, "Reading main.ts")
    s.event(CallRunEvent(runId: "r1", agentId: "a1", channelId: "c1", threadId: nil, type: "text", text: "It exports one function. And", tool: nil, file: nil))
    await settle()
    XCTAssertEqual(speaker.said, ["It exports one function."])
    XCTAssertEqual(s.state.phase, .speaking)
    speaker.end(); await settle()
    list = [msg("m2", body: "It exports one function. And it is small.\\n\\nMore.", at: 2)]
    s.sync(); await settle()
    XCTAssertEqual(speaker.said, ["It exports one function.", "And it is small."])
  }

  func testTheFinishedReplyWaitsForTheFirstSentenceStillPlaying() async {
    let s = await makeSession()
    callbacks.final("what is in main"); await settle()
    s.event(CallRunEvent(runId: "r1", agentId: "a1", channelId: "c1", threadId: nil, type: "text", text: "It exports one function. And", tool: nil, file: nil))
    await settle()
    let cancels = speaker.cancels
    list = [msg("m2", body: "It exports one function. And it is small.\\n\\nMore.", at: 2)]
    s.sync(); await settle()
    XCTAssertEqual(speaker.said, ["It exports one function."])
    XCTAssertEqual(speaker.cancels, cancels)
    speaker.end(); await settle()
    XCTAssertEqual(speaker.said, ["It exports one function.", "And it is small."])
  }

  private func run(_ type: String, tool: String? = nil, file: String? = nil, detail: String? = nil, channel: String = "c1", thread: String? = nil) -> CallRunEvent {
    CallRunEvent(runId: "r1", agentId: "a1", channelId: channel, threadId: thread, type: type, text: nil, tool: tool, file: file, detail: detail)
  }

  func testWhatItDoesDuringTheCallIsListed() async {
    let s = await makeSession()
    callbacks.final("order flour"); await settle()
    s.event(run("tool_call", tool: "WebSearch", detail: "flour prices"))
    XCTAssertEqual(s.state.steps.map(\.title), ["Searching the web"])
    XCTAssertEqual(s.state.steps.first?.trailing, "flour prices")
    s.event(run("tool_result", tool: "WebSearch"))
    XCTAssertEqual(s.state.steps.map(\.title), ["Searched the web"])
    s.event(run("tool_call", tool: "Read", file: "/a/prices.csv"))
    XCTAssertEqual(s.state.steps.last?.title, "Reading prices.csv")
    XCTAssertEqual(s.state.steps.last?.trailing, "Now")
    s.event(run("tool_call", tool: "Skill"))
    XCTAssertEqual(s.state.steps.count, 2, "a line that only says Working isn't listed")
    list = [msg("m2", body: "Done.", at: 2)]
    s.sync(); await settle()
    XCTAssertEqual(s.state.steps.map(\.state), [.done, .done], "the reply ends what was running")
    XCTAssertEqual(s.state.steps.map(\.title), ["Searched the web", "Read prices.csv"])
    XCTAssertNil(s.state.steps.last?.trailing)
    // it can carry on after it has answered
    s.event(run("tool_call", tool: "Bash"))
    XCTAssertEqual(s.state.steps.last?.title, "Running a command")
    XCTAssertEqual(s.state.activity, "", "but nothing is being waited on")
  }

  func testTheStepListIgnoresOtherChatsAndThreadsAndStaysShort() async {
    let s = await makeSession()
    s.event(run("tool_call", tool: "Bash", channel: "other"))
    s.event(run("tool_call", tool: "Bash", thread: "t1"))
    XCTAssertTrue(s.state.steps.isEmpty)
    s.event(run("tool_call", tool: "Bash"))
    s.event(run("tool_result", tool: "Bash"))
    s.event(run("tool_call", tool: "Bash"))
    XCTAssertEqual(s.state.steps.count, 1, "the same thing again is one row")
    XCTAssertEqual(s.state.steps[0].state, .running)
    s.event(run("error"))
    XCTAssertEqual(s.state.steps[0].state, .failed)
    for i in 0..<30 { s.event(run("tool_call", tool: "Read", file: "f\(i)")) }
    XCTAssertEqual(s.state.steps.count, 20)
    XCTAssertEqual(Set(s.state.steps.map(\.id)).count, 20)
  }

  func testPastTense() {
    XCTAssertEqual(CallActivity.past("Using its computer"), "Used its computer")
    XCTAssertEqual(CallActivity.past("Looking through files"), "Looked through files")
    XCTAssertEqual(CallActivity.past("Asking for your OK"), "Asked for your OK")
    XCTAssertEqual(CallActivity.past("Something else"), "Something else")
  }

  func testTheRingsFollowWhoeverIsTalking() {
    var state = CallState(ready: true, micLevel: 0.4, speechLevel: 0.8)
    XCTAssertEqual(CallBubble.level(state), 0.4)
    state.speaking = true
    XCTAssertEqual(CallBubble.level(state), 0.8)
    state.speaking = false; state.muted = true
    XCTAssertEqual(CallBubble.level(state), 0)
    state.muted = false; state.micLevel = 7
    XCTAssertEqual(CallBubble.level(state), 1)
  }

  func testTheBarSaysWhatsDifferentAndOtherwiseShowsSound() {
    let ready = CallState(ready: true, startedAt: Date())
    XCTAssertNil(CallBar.status(CallFacts(state: ready, offline: false, connected: true, showActivity: true), muted: false, error: false))
    XCTAssertEqual(CallBar.status(CallFacts(state: ready, offline: false, connected: true, showActivity: true), muted: true, error: false), "Muted")
    XCTAssertEqual(CallBar.status(CallFacts(state: ready, offline: true, connected: true, showActivity: true), muted: false, error: false), "Asleep")
    XCTAssertEqual(CallBar.status(CallFacts(state: ready, offline: false, connected: false, showActivity: true), muted: false, error: false), "Reconnecting…")
    XCTAssertEqual(CallBar.status(CallFacts(state: CallState(), offline: false, connected: true, showActivity: true), muted: false, error: false), "Calling…")
  }

  func testAnotherTeamsStreamingDoesNotEnterTheCall() async {
    let s = await makeSession()
    callbacks.final("what is in main"); await settle()
    s.event(CallRunEvent(runId: "r9", agentId: "a1", channelId: "other", threadId: nil, type: "tool_call", text: nil, tool: "Read", file: "/a/x.ts"))
    s.event(CallRunEvent(runId: "r9", agentId: "a1", channelId: "other", threadId: nil, type: "text", text: "Elsewhere. More", tool: nil, file: nil))
    await settle()
    XCTAssertEqual(s.state.activity, "")
    XCTAssertTrue(speaker.said.isEmpty)
  }

  func testRepliesAreOnlySpokenOnce() async {
    let s = await makeSession()
    callbacks.final("hello"); await settle()
    list = [msg("m2", body: "Hi there.", at: 2)]
    s.sync(); await settle()
    s.sync(); await settle()
    XCTAssertEqual(speaker.said, ["Hi there."])
  }

  func testTalkingOverTheAgentStopsItSpeaking() async {
    let s = await makeSession()
    callbacks.final("hello"); await settle()
    list = [msg("m2", body: "Hi there. How are you?", at: 2)]
    s.sync(); await settle()
    XCTAssertTrue(s.state.speaking)
    callbacks.partial("wait"); await settle()
    XCTAssertFalse(s.state.speaking)
    XCTAssertGreaterThan(speaker.cancels, 0)
    XCTAssertTrue(s.state.talking)
  }

  func testTheAgentsOwnVoiceHeardBackIsIgnored() async {
    let s = await makeSession()
    callbacks.final("hello"); await settle()
    list = [msg("m2", body: "Hi there. How are you today?", at: 2)]
    s.sync(); await settle()
    callbacks.partial("how are you today"); callbacks.final("how are you today"); await settle()
    XCTAssertEqual(sent, ["hello"])
    XCTAssertTrue(s.state.speaking)
  }

  func testMutingStopsTheMicrophoneAndUnmutingStartsItAgain() async {
    let s = await makeSession()
    await s.mute(true)
    XCTAssertTrue(s.state.muted)
    XCTAssertEqual(listener.stops, 1)
    callbacks.final("ignored while muted"); await settle()
    XCTAssertTrue(sent.isEmpty)
    await s.mute(false)
    XCTAssertFalse(s.state.muted)
    XCTAssertTrue(s.state.ready)
    XCTAssertEqual(listener.starts, 2)
  }

  func testAFailedSendShowsTheErrorAndStopsWaiting() async {
    sendError = API.Failure(status: 500, message: "boom")
    let s = await makeSession()
    callbacks.final("hello"); await settle()
    XCTAssertFalse(s.state.waiting)
    XCTAssertTrue(s.state.error.contains("boom"))
  }

  func testAFailedRunIsShownNotSpoken() async {
    let s = await makeSession()
    callbacks.final("do it"); await settle()
    list = [msg("m2", body: "", parts: #"[{"type":"status","text":"Run failed: out of credit"}]"#, at: 2)]
    s.sync(); await settle()
    XCTAssertEqual(s.state.error, "Run failed: out of credit")
    XCTAssertTrue(speaker.said.isEmpty)
  }

  func testNotWakingNoticeEndsTheWait() async {
    let s = await makeSession()
    callbacks.final("hello"); await settle()
    list = [msg("m2", kind: "agent", author: "system", body: "", parts: #"[{"type":"status","text":"Not waking Atlas: asleep"}]"#, at: 2)]
    s.sync(); await settle()
    XCTAssertFalse(s.state.waiting)
    XCTAssertTrue(s.state.error.hasPrefix("Not waking"))
  }

  func testAReplyThatArrivedWhileAwayIsSpokenOnResume() async {
    let s = await makeSession()
    callbacks.final("hello"); await settle()
    s.disconnect()
    XCTAssertFalse(s.state.ready)
    XCTAssertFalse(s.state.error.isEmpty)
    list = [msg("m1", kind: "user", author: "u1", body: "hello", at: 1), msg("m2", body: "Sorry for the wait.", at: 2)]
    await s.start()
    await settle()
    XCTAssertEqual(speaker.said, ["Sorry for the wait."])
  }

  func testAnInterruptionPausesWithoutAnErrorAndResumes() async {
    let s = await makeSession()
    s.pauseForInterruption()
    XCTAssertFalse(s.state.ready)
    XCTAssertTrue(s.state.error.isEmpty)
    await s.start()
    XCTAssertTrue(s.state.ready)
  }

  func testStopSilencesEverything() async {
    let s = await makeSession()
    s.stop()
    XCTAssertGreaterThan(listener.stops, 0)
    callbacks.final("late"); await settle()
    XCTAssertTrue(sent.isEmpty)
  }

  func testOnItFillerSpeaksWhenTheAgentIsSlow() async {
    let s = await makeSession(filler: .milliseconds(30))
    callbacks.final("hello"); await settle()
    try? await Task.sleep(for: .milliseconds(150))
    XCTAssertEqual(speaker.said, ["On it…"])
    XCTAssertTrue(s.state.waiting)
  }

  func testFirstSentenceWaitsForOnItInsteadOfBeingDropped() async {
    let s = await makeSession(filler: .milliseconds(30))
    callbacks.final("what is in main"); await settle()
    try? await Task.sleep(for: .milliseconds(150))
    XCTAssertEqual(speaker.said, ["On it…"])
    s.event(CallRunEvent(runId: "r1", agentId: "a1", channelId: "c1", threadId: nil, type: "text", text: "It exports one function. And", tool: nil, file: nil))
    await settle()
    XCTAssertEqual(speaker.said, ["On it…"])
    XCTAssertTrue(speaker.prepared.contains("It exports one function."))
    speaker.end(); await settle()
    XCTAssertEqual(speaker.said, ["On it…", "It exports one function."])
  }

  func testTheRestOfTheReplyIsFetchedWhileTheFirstSentencePlays() async {
    let s = await makeSession()
    callbacks.final("what is in main"); await settle()
    s.event(CallRunEvent(runId: "r1", agentId: "a1", channelId: "c1", threadId: nil, type: "text", text: "It exports one function. And", tool: nil, file: nil))
    await settle()
    list = [msg("m2", body: "It exports one function. And it is small.\\n\\nMore.", at: 2)]
    s.sync(); await settle()
    XCTAssertTrue(speaker.prepared.contains("And it is small."))
  }

  // MARK: text

  func testSpeechChunks() {
    XCTAssertEqual(VoiceText.speechChunks("Sure. I moved the meeting to Friday at ten. Want me to tell Sam?"), ["Sure. I moved the meeting to Friday at ten.", "Want me to tell Sam?"])
    XCTAssertEqual(VoiceText.speechChunks("No punctuation here"), ["No punctuation here"])
    XCTAssertEqual(VoiceText.speechChunks("Version 2.5 shipped today, and it's faster."), ["Version 2.5 shipped today, and it's faster."])
  }

  func testSpokenReplyDropsCodeLinksAndMarkdown() {
    XCTAssertEqual(VoiceText.spokenReply("**Done.** See [the docs](https://x.y) now.\n\n```\ncode\n```\n\nMore."), "Done. See now.")
    XCTAssertEqual(VoiceText.spokenReply("# Title\n\nFirst. Second. Third."), "Title")
    XCTAssertEqual(VoiceText.spokenReply("```js\nlet a\n```"), "")
    XCTAssertEqual(VoiceText.spokenReply("- one two\n- three"), "one two three")
  }

  func testSpokenReplyIsShort() {
    let long = String(repeating: "word ", count: 200)
    let spoken = VoiceText.spokenReply(long)
    XCTAssertLessThanOrEqual(spoken.count, 481)
    XCTAssertTrue(spoken.hasSuffix("…"))
  }

  func testEchoDetection() {
    XCTAssertTrue(VoiceText.isSpeechEcho(heard: "How are you?", spoken: "Hi there. How are you today?"))
    XCTAssertFalse(VoiceText.isSpeechEcho(heard: "stop talking", spoken: "Hi there. How are you today?"))
    XCTAssertFalse(VoiceText.isSpeechEcho(heard: "", spoken: "Hi"))
  }

  func testOnlyThePersonsWordsAreLeft() {
    let greeting = "Hey Yug! Good to hear from you. What's on your mind?"
    let cases = [
      ("Hey, God. Good.", greeting, ""),
      ("good to hear from you actually tell me about friday", greeting, "actually tell me about friday"),
      ("monday or tuesday tuesday", "Is it Monday or Tuesday?", "tuesday"),
      ("I moved it to Friday at 10", "I moved it to Friday at ten.", ""),
      ("I moved meeting to Friday", "I moved the meeting to Friday.", ""),
      ("Yes, good idea.", "It would be a good time to call them.", "Yes, good idea."),
      ("Tell me about Friday.", greeting, "Tell me about Friday."),
    ]
    for (heard, spoken, left) in cases { XCTAssertEqual(VoiceText.withoutEcho(heard: heard, spoken: spoken), left, heard) }
  }

  func testAQuickAnswerIsKept() {
    let greeting = "Hey Yug! Good to hear from you. What's on your mind?", ask = "I wrote the email to Sam. Should I send it?"
    let cases = [
      ("should I send it yes", ask, "yes"), ("Yes.", ask, "Yes."), ("Yes, do it.", ask, "Yes, do it."),
      ("Thanks.", ask, "Thanks."), ("Dunn.", "Done.", ""),
      ("what's on your mind the budget", greeting, "the budget"), ("what's on your mine the budget", greeting, "the budget"),
      ("what's on your mine", greeting, ""), ("Hey god good to hear from you what's on your mine", greeting, ""),
      ("Hey, God. Good.", greeting, ""), ("should I go a head", "All set. Should I go ahead?", ""),
      ("No.", "It's done. If you need more, let me know.", ""),
    ]
    for (heard, spoken, left) in cases { XCTAssertEqual(VoiceText.quickAnswer(heard: heard, spoken: spoken), left, heard) }
  }

  // MARK: hearing itself

  private let greeting = "Hey Yug, good to hear from you. What's on your mind?"

  /** a call in the middle of saying `body` */
  private func speaking(_ body: String, cloud: Bool = false, cancelled: Bool = false) async -> VoiceCallSession {
    speaker.echoCancelled = cancelled
    let s = await makeSession(cloud: cloud)
    callbacks.final("hi"); await settle()
    list = [msg("m2", body: body, at: 2)]
    s.sync(); await settle()
    sent = []; speaker.cancels = 0
    return s
  }

  func testItsOwnGreetingHeardBackIsNeitherSentNorCutOff() async {
    let s = await speaking(greeting)
    callbacks.activity(true)
    XCTAssertFalse(s.state.talking)
    callbacks.partial("Hey God")
    callbacks.final("Hey, God. Good."); await settle()
    XCTAssertTrue(sent.isEmpty)
    XCTAssertEqual(speaker.cancels, 0)
    XCTAssertEqual(speaker.said, [greeting])
    XCTAssertTrue(s.state.speaking)
    XCTAssertEqual(s.state.userCaption, "hi")
  }

  func testThePersonCanInterruptTheDeviceVoice() async {
    let s = await speaking(greeting)
    callbacks.activity(true)
    callbacks.partial("good to hear from you actually tell me about Friday")
    XCTAssertFalse(s.state.speaking)
    callbacks.final("good to hear from you actually tell me about Friday"); await settle()
    XCTAssertEqual(sent, ["actually tell me about Friday"])
  }

  func testAnInterruptionLateInALongAnswer() async {
    // the phone reads the first two sentences out
    let s = await speaking("You have three things today. The first is a call with Sam at ten, then lunch with the design team, and a review of the beta feedback at four.")
    callbacks.partial("You have three things today. The first is a call with Samaten.")
    XCTAssertTrue(s.state.speaking)
    callbacks.partial("You have three things today. The first is a call with Samaten. Actually, tell me about")
    XCTAssertFalse(s.state.speaking)
    callbacks.final("You have 3 things today. The 1st is a call with Samaten. Actually, tell me about Friday instead. And a review of the beta feedback at four."); await settle()
    XCTAssertEqual(sent, ["Samaten. Actually, tell me about Friday instead."])
  }

  func testAFewOfItsWordsMisheardHereAndThere() async {
    let s = await speaking("I moved the meeting to Friday at ten and told Priya about the new room.")
    callbacks.partial("I moved the meeting too Friday at tan and told Maria about the noon room")
    callbacks.final("I moved the meeting too Friday at tan and told Maria about the noon room"); await settle()
    XCTAssertTrue(s.state.speaking)
    XCTAssertTrue(sent.isEmpty)
  }

  func testAVoicePickedWhileItTalksIsHeardAtOnce() async {
    let s = await speaking(greeting)
    s.voiceChanged(); await settle()
    XCTAssertEqual(speaker.said, [greeting, greeting])
    XCTAssertTrue(s.state.speaking)
    speaker.end(); await settle()
    XCTAssertFalse(s.state.speaking)
    s.voiceChanged(); await settle()
    XCTAssertEqual(speaker.said.last, newVoiceLine)
    XCTAssertTrue(sent.isEmpty)
  }

  func testStopOverTheDeviceVoice() async {
    let s = await speaking(greeting)
    callbacks.activity(true); callbacks.partial("Stop")
    XCTAssertFalse(s.state.speaking)
    callbacks.final("Stop."); await settle()
    XCTAssertEqual(sent, ["Stop."])
  }

  func testAOneWordAnswerJustAfterItStops() async {
    _ = await speaking("Monday or Tuesday?")
    speaker.end(); await settle()
    try? await Task.sleep(for: .milliseconds(450))
    callbacks.activity(true); callbacks.partial("Tuesday"); callbacks.final("Tuesday"); await settle()
    XCTAssertEqual(sent, ["Tuesday"])
  }

  func testAYesTheMomentItStops() async {
    _ = await speaking("I wrote the email to Sam. Should I send it?")
    callbacks.activity(true); callbacks.partial("Should I send it")
    speaker.end(); await settle()
    callbacks.final("Should I send it? Yes."); await settle()
    XCTAssertEqual(sent, ["Yes."])
  }

  func testItNeverAnswersItsOwnQuestion() async {
    _ = await speaking("All set. Should I go ahead?")
    callbacks.partial("Should I go")
    speaker.end(); await settle()
    callbacks.final("Go ahead."); callbacks.final("should I go a head"); await settle()
    XCTAssertTrue(sent.isEmpty)
  }

  func testCloudListeningDoesNotCutOffTheDeviceVoice() async {
    let s = await speaking(greeting, cloud: true)
    callbacks.activity(true); callbacks.activity(false); callbacks.partial("Transcribing…"); callbacks.partial("")
    callbacks.final("Hey God good to hear from you"); await settle()
    XCTAssertEqual(speaker.cancels, 0)
    XCTAssertTrue(sent.isEmpty)
    XCTAssertTrue(s.state.speaking)
  }

  func testAnEchoArrivingAfterTheSpeechEndedIsDropped() async {
    let s = await speaking(greeting)
    callbacks.activity(true); callbacks.partial("Hey God")
    speaker.end(); await settle()
    XCTAssertFalse(s.state.talking)
    try? await Task.sleep(for: .milliseconds(450))
    callbacks.final("Hey God good to hear from you"); await settle()
    XCTAssertTrue(sent.isEmpty)
  }

  func testVoiceIndexMatchesTheWeb() {
    // voiceIndex("atlas", 10) in the web's text.ts: hash = 31-multiply over UTF-16 units, unsigned 32-bit
    XCTAssertEqual(VoiceText.voiceIndex("atlas", 10), 3)
    XCTAssertEqual(VoiceText.voiceIndex("anything", 0), 0)
  }

  func testWavHeader() {
    let wav = WavRecorder.wav(Data(count: 100))
    XCTAssertEqual(wav.count, 144)
    XCTAssertEqual(String(decoding: wav.prefix(4), as: UTF8.self), "RIFF")
    XCTAssertEqual(String(decoding: wav[8..<12], as: UTF8.self), "WAVE")
  }

  // MARK: how the call looks

  private func facts(_ state: CallState, offline: Bool = false, connected: Bool = true, showActivity: Bool = true) -> CallFacts {
    CallFacts(state: state, offline: offline, connected: connected, showActivity: showActivity)
  }

  func testPhasesGetTheirOwnWords() {
    XCTAssertEqual(CallFacts.phaseLabel(.connecting, paused: false), "Calling…")
    XCTAssertEqual(CallFacts.phaseLabel(.hearing, paused: false), "Listening")
    XCTAssertEqual(CallFacts.phaseLabel(.working, paused: false), "Working")
    XCTAssertEqual(CallFacts.phaseLabel(.listening, paused: true), "Paused")
    XCTAssertEqual(CallFacts.clock(26), "0:26")
    XCTAssertEqual(CallFacts.clock(605), "10:05")
  }

  func testActivityLineShowsOnlyWhileWorkingAndWhenWanted() {
    var state = CallState(); state.ready = true; state.startedAt = Date(); state.waiting = true; state.activity = "Reading main.ts"
    XCTAssertEqual(facts(state).activity, "Reading main.ts")
    XCTAssertEqual(facts(state, showActivity: false).activity, "")
    state.activity = ""
    XCTAssertEqual(facts(state).phase, .thinking)
    XCTAssertEqual(facts(state).activity, "")
  }

  func testLostMicrophonePausedAndFailedCallsLookDifferent() {
    var live = CallState(); live.ready = true; live.startedAt = Date()
    var mic = live; mic.ready = false; mic.needsMic = true
    XCTAssertTrue(facts(mic).micTrouble)
    XCTAssertEqual(facts(mic).label, "Can't hear you yet")
    var paused = live; paused.ready = false
    XCTAssertTrue(facts(paused).paused)
    XCTAssertEqual(facts(paused).label, "Paused")
    var failed = CallState(); failed.error = "No key"
    XCTAssertTrue(facts(failed).failed)
    XCTAssertTrue(facts(live, connected: false).failed)
    XCTAssertEqual(facts(live, connected: false).label, "Reconnecting…")
    XCTAssertEqual(facts(CallState()).label, "Calling…")
    XCTAssertTrue(facts(live, offline: true).offline)
    XCTAssertFalse(facts(live, offline: true).failed)
  }

  func testCallPrefsFallBackToSensibleDefaults() {
    let defaults = WispPreferences.standard
    let keys = [CallPrefs.speedKey, CallPrefs.languageKey, CallPrefs.activityKey]
    // put the device's real call settings back afterwards
    let saved = keys.map { defaults.object(forKey: $0) }
    defer { for (key, value) in zip(keys, saved) { if let value { defaults.set(value, forKey: key) } else { defaults.removeObject(forKey: key) } } }
    for key in keys { defaults.removeObject(forKey: key) }
    XCTAssertEqual(CallPrefs.speed, 1)
    XCTAssertEqual(CallPrefs.language, "")
    XCTAssertTrue(CallPrefs.showActivity)
    defaults.set(7.0, forKey: CallPrefs.speedKey)
    XCTAssertEqual(CallPrefs.speed, 1, "a speed the panel doesn't offer is ignored")
    defaults.set(1.5, forKey: CallPrefs.speedKey)
    XCTAssertEqual(CallPrefs.speed, 1.5)
    XCTAssertEqual(CallPrefs.speedLabel(1.25), "1.25x")
    XCTAssertEqual(CallPrefs.speedLabel(1), "1x")
  }
}
