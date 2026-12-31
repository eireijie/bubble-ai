import AVFoundation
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
  var failure: Error?
  func speak(_ text: String, level: @escaping @MainActor (Double) -> Void) async throws {
    if let failure { throw failure }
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

  /** the question on screen: a yes or no begun after `askedFrom` is for it */
  private var question: String?
  private var askedFrom = Date.distantPast
  private var passed = 0, missed = 0
  private var answers: [String] = []
  private var arrives = true
  /** the call's clock while `sound` moves it on, else the real one */
  private var clock: Date?
  private var questions: CallQuestions {
    CallQuestions(
      asked: { [self] began in began >= askedFrom ? question : nil }, waiting: { [self] in question != nil }, passed: { [self] in passed += 1; question = nil }, missed: { [self] in missed += 1 },
      answer: { [self] id, yes, said in await session.answered(said, yes: yes) { answers.append("\(id) \(yes ? "yes" : "no")"); if arrives { question = nil }; return arrives } })
  }

  private func makeSession(cloud: Bool = false, filler: Duration = .seconds(30), restBegun: Duration = .seconds(6)) async -> VoiceCallSession {
    let s = VoiceCallSession(agentId: "a1", channelId: "c1", cloudListening: cloud,
      listener: { [self] cb in callbacks = cb; return listener }, speaker: speaker,
      send: { [self] text in if let sendError { throw sendError }; sent.append(text) },
      messages: { [self] in list }, questions: questions, timing: CallTiming(filler: filler, longWork: .seconds(60), micHint: .seconds(60), restBegun: restBegun, answer: .milliseconds(120), now: { [self] in clock ?? Date() }))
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
    let greeting = "Hey Mia! Good to hear from you. What's on your mind?"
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
    let greeting = "Hey Mia! Good to hear from you. What's on your mind?", ask = "I wrote the email to Sam. Should I send it?"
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

  func testAnAnswerThatCannotBeReadOutStaysOnScreenAndTheCallGoesOn() async {
    speaker.failure = CallAudioError.noVoice("fr-FR")
    clock = Date()
    let s = await makeSession()
    callbacks.final("Bonjour, comment ça va ?"); await settle()
    list = [msg("m2", body: "Bonjour ! Tout va bien.", at: 2)]
    s.sync(); await settle()
    XCTAssertEqual(s.state.agentCaption, "Bonjour ! Tout va bien.")
    XCTAssertEqual(s.state.error, "No French voice on this device.")
    XCTAssertFalse(s.state.speaking)
    clock! += 1
    callbacks.final("Et demain ?"); await settle()
    XCTAssertEqual(sent, ["Bonjour, comment ça va ?", "Et demain ?"])
    XCTAssertEqual(s.state.error, "")
  }

  // MARK: hearing itself

  private let greeting = "Hey Mia, good to hear from you. What's on your mind?"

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

  // MARK: answers in its own words

  /** when the sound going on began and was last there, and is someone "talking": as the app's detector tells it */
  private var soundSince: Date?
  private var soundLast = Date.distantPast
  private var soundOn = false
  /** the microphone for a while: someone makes a sound, or nobody (0) */
  private func sound(_ ms: Int, _ level: Double = 0.5) async {
    for _ in 0..<(ms / 50) {
      let now = clock!
      callbacks.level(level)
      if level > 0 {
        soundLast = now
        if soundSince == nil { soundSince = now }
        if !soundOn, now.timeIntervalSince(soundSince!) > 0.09 { soundOn = true; callbacks.activity(true) }
      } else { soundSince = nil }
      if soundOn, now.timeIntervalSince(soundLast) > 0.55 { soundOn = false; callbacks.activity(false) }
      await settle()
      clock! += 0.05
    }
  }
  private func quiet(_ ms: Int) async { await sound(ms, 0) }
  /** a call that says `body`, on a clock of its own */
  private func asking(_ body: String, cloud: Bool = false, cancelled: Bool = true) async -> VoiceCallSession {
    session?.stop()
    list = []; clock = Date(); soundSince = nil; soundLast = .distantPast; soundOn = false
    return await speaking(body, cloud: cloud, cancelled: cancelled)
  }
  private func stopsSpeaking() async { speaker.end(); await settle() }
  /** it goes on with another line; nothing was heard in between */
  private func says(_ body: String) async {
    await session.turn("and"); sent = []
    list = [msg("m3", body: body, at: 5)]
    session.sync(); await settle()
  }

  private let which = "Do you want the short version or the long version?"
  private let answersInItsWords = [
    ("You mean podcasts about computer science and AI, rather than finance?", "Yeah, podcasts about computer science and AI."),
    ("You mean podcasts about computer science and AI, rather than finance?", "Computer science and AI."),
    ("Yeah, I'm listening. What did you want me to focus on?", "I want you to focus on computer science."),
    ("Do you want the short version or the long version?", "The short version."),
    ("Do you want the short version or the long version?", "Long version please."),
    ("Should I book it for Friday at ten?", "Yeah book it for Friday at ten."),
    ("Do you want the short version or the long version?", "The long version, but make it funny."),
    ("Should I send it to Sam?", "Send it to Sam tomorrow"),
    ("What should it be about? Computer science and AI?", "Computer science and AI."),
  ]

  func testAnAnswerInItsOwnWordsBegunOverTheEndOfTheQuestion() async {
    for (body, said) in answersInItsWords {
      let s = await asking(body)
      await quiet(1000)
      await sound(300)
      await stopsSpeaking()
      await sound(200)
      callbacks.partial(String(said.prefix(5)))
      await sound(700)
      callbacks.partial(said)
      XCTAssertEqual(s.state.userCaption, said)
      await quiet(650)
      callbacks.final(said); await settle()
      XCTAssertEqual(sent, [said])
    }
  }

  func testAnAnswerInItsOwnWordsBegunRightAfterItStopped() async {
    // (the phone's own voice, turned down: the microphone doesn't make a sound of it)
    for cancelled in [true, false] {
      for (body, said) in answersInItsWords {
        let s = await asking(body, cancelled: cancelled)
        await quiet(1000)
        await stopsSpeaking()
        await quiet(200)
        await sound(900)
        callbacks.partial(said)
        XCTAssertEqual(s.state.userCaption, said)
        await quiet(650)
        callbacks.final(said); await settle()
        XCTAssertEqual(sent, [said], cancelled ? "its own voice" : "the phone's voice")
      }
    }
    // heard loud and written down, the phone's voice is in front of the answer, and left out
    _ = await asking(which, cancelled: false)
    await sound(1000)
    callbacks.partial("do you want the short")
    await sound(1000)
    callbacks.partial("do you want the short version or the long version")
    await stopsSpeaking()
    await quiet(200)
    await sound(900)
    callbacks.partial("do you want the short version or the long version the short version")
    await quiet(650)
    callbacks.final("Do you want the short version or the long version the short version"); await settle()
    XCTAssertEqual(sent, ["the short version"])
  }

  func testOnlyItsWholeLastSentenceIsCutFromAnAnswer() {
    let ask = "I wrote the email to Sam. Should I send it to him now?"
    let cases = [
      ("The long version please", which, "The long version please"),
      ("The long version, yeah.", which, "The long version, yeah."),
      ("Send it to him now and tell Priya", ask, "Send it to him now and tell Priya"),
      ("Should I send it to him now? Send it to Priya.", ask, "Send it to Priya."),
      ("The long version.", "Which one? The long version?", "The long version."),
    ]
    for (heard, spoken, left) in cases { XCTAssertEqual(VoiceText.answerAfter(heard: heard, spoken: spoken), left, heard) }
  }

  func testWhatIsSaidWhileCuttingInIsKeptWhole() async {
    for (first, said) in [("Wait I actually want", "Wait I actually want the short version"), ("No", "No the short version")] {
      let s = await asking(which + " I can also send it to Sam.")
      await quiet(1000)
      await sound(600)
      callbacks.partial(first)
      XCTAssertFalse(s.state.speaking)
      await sound(400)
      callbacks.partial(said)
      await quiet(650)
      callbacks.final(said); await settle()
      XCTAssertEqual(sent, [said])
    }
  }

  /** Its voice is taken out of the sound, but a trace too soft to be anyone can still be written down. */
  func testATraceOfItsVoiceIsNotThePersons() async {
    let cases = [
      // body, what is written while it's quiet, then with the person, and what is left
      (which, "the long version", "the long version the short version", "the short version"),
      ("I moved the meeting to Friday at ten.", "Friday at 10", "Friday at 10 thanks and tell Priya too", "thanks and tell Priya too"),
      ("I wrote the email to Sam. Should I send it to him now?", "should I send it to them now", "should I send it to them now no wait until Monday", "no wait until Monday"),
    ]
    for (body, trace, heard, left) in cases {
      _ = await asking(body)
      await quiet(2000)
      callbacks.partial(trace)
      await quiet(200)
      await stopsSpeaking()
      await quiet(200)
      await sound(900)
      callbacks.partial(heard)
      await quiet(650)
      callbacks.final(heard); await settle()
      XCTAssertEqual(sent, [left])
      // nobody, but for a cough or a click
      for noise in [200, 50] {
        _ = await asking(body)
        await quiet(2000)
        callbacks.partial(trace)
        await quiet(200)
        await stopsSpeaking()
        await quiet(450)
        await sound(noise)
        await quiet(650)
        callbacks.final(trace); await settle()
        XCTAssertEqual(sent, [])
      }
    }
  }

  func testItsOwnVoiceAloneIsStillLeftOut() async {
    for cancelled in [true, false] {
      // the room's echo, then quiet
      let s = await asking(which, cancelled: cancelled)
      await sound(1000)
      await stopsSpeaking()
      await sound(200)
      callbacks.partial("the short version or the long version")
      await quiet(650)
      callbacks.final("The short version or the long version."); await settle()
      XCTAssertEqual(sent, [])
      XCTAssertFalse(s.state.talking)
      // a television goes on after it, but its words were written down as it spoke
      _ = await asking("You have three things today. " + which, cancelled: cancelled)
      await sound(1000)
      callbacks.partial("You have three things")
      await sound(3000)
      await stopsSpeaking()
      await sound(1200)
      callbacks.partial("You have three things today do you want the short version or the long version")
      callbacks.final("You have three things today do you want the short version or the long version"); await settle()
      XCTAssertEqual(sent, [])
    }
  }

  func testANoiseRightAfterALineNeitherKeepsItFromGoingOnNorLetsItsVoiceThrough() async {
    let s = await asking("Let me check your calendar.")
    await stopsSpeaking()
    await quiet(150)
    await sound(200)
    XCTAssertFalse(s.state.talking)
    await says("I also told Priya about the new room.")
    await quiet(1000)
    callbacks.partial("I also told Priya about")
    XCTAssertTrue(s.state.speaking)
    callbacks.final("I also told Priya about"); await settle()
    XCTAssertEqual(sent, [])
    // nor one later on
    _ = await asking("Let me check your calendar.")
    await stopsSpeaking()
    await quiet(500)
    await sound(200)
    await quiet(700)
    await says("I also told Priya about the new room.")
    await quiet(1000)
    callbacks.partial("I also told Priya about")
    callbacks.final("I also told Priya about"); await settle()
    XCTAssertEqual(sent, [])
  }

  func testItsVoiceMisheardWithAClickIsNotSomeoneCuttingIn() async {
    _ = await asking("Hey Mia, good to hear from you. What's on your mind?")
    await quiet(500)
    await sound(50)
    await quiet(150)
    callbacks.partial("Hey God")
    await quiet(300)
    callbacks.partial("Hey God good to hear from you what's on your mine")
    await quiet(450)
    callbacks.final("Hey God good to hear from you what's on your mine"); await settle()
    XCTAssertEqual(sent, [])
  }

  func testASoundStillGoingWhenItGoesOnDoesNotLetItsVoiceThrough() async {
    let s = await asking("Let me check your calendar.", cancelled: false)
    await stopsSpeaking()
    await quiet(150)
    await sound(400)
    await says("I also told Priya about the new room.")
    await sound(1000)
    callbacks.partial("I also told Priya about")
    XCTAssertTrue(s.state.speaking)
    callbacks.final("I also told Priya about"); await settle()
    XCTAssertEqual(sent, [])
  }

  func testWithOpenAIListeningTwoNoisesDoNotCutOffTheReply() async {
    let s = await asking("Let me check your calendar.", cloud: true, cancelled: false)
    await stopsSpeaking()
    await quiet(600)
    await sound(200); await quiet(650)
    callbacks.partial("Transcribing…")
    await sound(200); await quiet(650)
    await says("You are free on Friday.")
    XCTAssertTrue(s.state.speaking)
    callbacks.partial(""); callbacks.final("")
    callbacks.partial("Transcribing…"); await settle()
    XCTAssertTrue(s.state.speaking)
    callbacks.partial(""); callbacks.final(""); await settle()
    XCTAssertTrue(s.state.speaking)
    XCTAssertEqual(sent, [])
  }

  func testWithOpenAIListeningEverySoundIsJudgedByItself() async {
    // what was heard of it ends with it; its words come when someone has begun to answer
    _ = await asking(which, cloud: true, cancelled: false)
    await sound(400)
    await stopsSpeaking()
    speaker.echoCancelled = true
    await quiet(650)
    callbacks.partial("Transcribing…"); callbacks.partial("")
    await sound(300)
    callbacks.final("Short version or the long version."); await settle()
    XCTAssertEqual(sent, [])
    await sound(600); await quiet(650)
    callbacks.partial("Transcribing…"); callbacks.partial("")
    callbacks.final("The short version."); await settle()
    XCTAssertEqual(sent, ["The short version."])

    // an answer begun over its last words is one
    _ = await asking(which, cloud: true)
    await quiet(400)
    await sound(300)
    await stopsSpeaking()
    await sound(800); await quiet(650)
    callbacks.partial("Transcribing…"); callbacks.partial("")
    callbacks.final("The short version."); await settle()
    XCTAssertEqual(sent, ["The short version."])

    // two sentences of the phone's own voice with a pause between them, written down when it's done
    _ = await asking("Sam wrote back. She wants to move lunch.", cloud: true, cancelled: false)
    await sound(1000); await quiet(650)
    callbacks.partial("Transcribing…")
    await sound(1000)
    callbacks.partial(""); callbacks.final("Sam wrote back."); await settle()
    await stopsSpeaking()
    await quiet(650)
    callbacks.partial("Transcribing…"); callbacks.partial("")
    callbacks.final("She wants to move lunch."); await settle()
    XCTAssertEqual(sent, [])
  }

  func testAVoiceTypeThisAppDoesNotKnowIsThePhonesOwn() {
    XCTAssertEqual(["device", "openai", "elevenlabs", "bubble", "robot", ""].map(AgentVoices.known), ["device", "openai", "elevenlabs", "bubble", "device", "device"])
    XCTAssertEqual(CallEngines.engineLabel(VoicePreferences(listen: "device", speak: "robot", openaiKey: "", elevenlabsKey: "")), "On this device")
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

  /** How long someone is heard in it, in seconds. */
  private func heard(_ wav: Data?) -> Double {
    let samples = (wav ?? Data()).dropFirst(44).withUnsafeBytes { bytes in (0..<(bytes.count / 2)).map { bytes.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self) } }
    return Double(stride(from: 0, to: samples.count, by: 160).filter { at in samples[at..<min(at + 160, samples.count)].contains { abs(Int($0)) > 600 } }.count) / 100
  }

  /** With OpenAI's listening the main thread sends what was said, and it can be busy drawing just as they stop. */
  func testASentenceIsSentWholeWhenTheMainThreadIsBusyAsItEnds() throws {
    let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1))
    let recorder = WavRecorder()
    let detector = VoiceActivityDetector(level: { _ in }, activity: { recorder.setCapturing($0) })
    var now = 1.0
    // what the microphone gives: 21 ms at a time
    func microphone(_ seconds: Double, loud: Bool) throws {
      for _ in 0..<Int(seconds * 48_000 / 1024) {
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024))
        buffer.frameLength = 1024
        for i in 0..<1024 { buffer.floatChannelData![0][i] = loud ? 0.2 * sinf(Float(i) * 0.05) : 0 }
        recorder.append(buffer); detector.process(buffer, now: now)
        now += 1024.0 / 48_000
      }
    }
    for late in [0, 0.05, 0.3] {
      try microphone(1, loud: false)
      try microphone(2, loud: true)
      try microphone(0.6 + late, loud: false)
      XCTAssertEqual(heard(recorder.take()), 2, accuracy: 0.1, "with \(late) s more of quiet")
    }
    // even when they have already begun again
    try microphone(2, loud: true)
    try microphone(0.7, loud: false)
    try microphone(1, loud: true)
    XCTAssertEqual(heard(recorder.take()), 2, accuracy: 0.1)
    try microphone(0.7, loud: false)
    XCTAssertEqual(heard(recorder.take()), 1, accuracy: 0.1)
    // and nothing is left over from a call that ended
    try microphone(2, loud: true)
    try microphone(0.7, loud: false)
    recorder.clear()
    XCTAssertNil(recorder.take())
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

  func testAMutedCallStaysMutedWhenItIsPickedBackUp() async {
    let s = await makeSession()
    await s.mute(true)
    for cut in [s.disconnect, s.pauseForInterruption] {
      cut()
      XCTAssertFalse(s.state.ready)
      await s.resume()
      XCTAssertTrue(s.state.muted)
      XCTAssertTrue(s.state.ready)
      XCTAssertEqual(s.state.error, "")
      XCTAssertEqual(listener.starts, 1, "the microphone stays off")
    }
    await s.mute(false)
    XCTAssertEqual(listener.starts, 2)
  }

  // MARK: a pause in the middle of a thought

  func testAPauseInTheMiddleOfAThoughtIsToldFromTheEndOfOne() {
    for t in ["I'm all right. The only...", "I was thinking, maybe,", "Can you send it to the", "So I looked at it and"] { XCTAssertTrue(VoiceText.unfinished(t), t) }
    for t in ["Hello?", "What's up", "Five years ago.", "Check my calendar.", "Yes", "I am", "What is that for", "Send it to Sam"] { XCTAssertFalse(VoiceText.unfinished(t), t) }
  }

  private func pausing(cloud: Bool = false) async -> VoiceCallSession {
    let s = VoiceCallSession(agentId: "a1", channelId: "c1", cloudListening: cloud, listener: { [self] cb in callbacks = cb; return listener }, speaker: speaker,
      // a request made in a cancelled task never leaves the phone
      send: { [self] text in try Task.checkCancellation(); sent.append(text) }, messages: { [self] in list },
      timing: CallTiming(filler: .seconds(30), longWork: .seconds(60), micHint: .seconds(60), rest: .milliseconds(150), restBegun: .seconds(3), restTalking: .seconds(20)))
    session = s
    await s.start()
    return s
  }

  func testTheRestOfAThoughtIsWaitedForAndSentWithIt() async throws {
    let s = await pausing()
    callbacks.final("I'm all right. The only...")
    await settle()
    XCTAssertEqual(sent, [])
    callbacks.partial("problem is")
    XCTAssertEqual(s.state.userCaption, "I'm all right. The only... problem is")
    try await Task.sleep(for: .milliseconds(400))
    XCTAssertEqual(sent, [], "it has begun again, so it's waited for longer")
    callbacks.final("problem is the heating.")
    await settle()
    XCTAssertEqual(sent, ["I'm all right. The only... problem is the heating."])
  }

  func testWhatThereIsIsSentWhenNothingMoreComesAndNothingAfterMuting() async throws {
    let s = await pausing()
    callbacks.final("Send it to the")
    try await Task.sleep(for: .milliseconds(400))
    XCTAssertEqual(sent, ["Send it to the"])
    callbacks.final("And then the")
    await s.mute(true)
    try await Task.sleep(for: .milliseconds(400))
    XCTAssertEqual(sent.count, 1)
  }

  func testWithOpenAIListeningTheRestIsWaitedForWhileTheyTalk() async throws {
    let s = await pausing(cloud: true)
    callbacks.activity(true); callbacks.activity(false)
    callbacks.final("Send it to the")
    callbacks.activity(true)
    // no words until they stop: longer than any pause is waited for
    try await Task.sleep(for: .milliseconds(1000))
    XCTAssertEqual(sent, [])
    callbacks.activity(false)
    callbacks.partial("Transcribing…"); callbacks.partial(""); callbacks.final("people on the list.")
    await settle()
    XCTAssertEqual(sent, ["Send it to the people on the list."])
    s.stop()
  }

  func testWhatWasSaidIsNotLostWithTheMicrophone() async {
    let s = await pausing()
    callbacks.final("Send it to the")
    s.pauseForInterruption()
    await settle()
    XCTAssertEqual(sent, ["Send it to the"], "a phone call came in")
    await s.resume()
    callbacks.final("And ask them if")
    callbacks.error("Couldn't hear that.")
    await settle()
    XCTAssertEqual(sent.last, "And ask them if")
    XCTAssertEqual(s.state.error, "Couldn't hear that.", "why it can't hear stays on screen")
  }

  // MARK: a question on the call

  func testAYesToTheQuestionOnScreenAnswersItOnceNothingMoreComes() async throws {
    let s = await makeSession()
    question = "q1"
    callbacks.final("Yes, please.")
    await settle()
    XCTAssertEqual(answers, [], "there may be more to come")
    XCTAssertEqual(s.state.userCaption, "Yes, please.")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, ["q1 yes"])
    XCTAssertEqual(sent, [], "it's an answer, not a message")
    XCTAssertTrue(s.state.waiting)
    list = [msg("m1", body: "Sent.", at: 3)]
    s.sync(); await settle()
    XCTAssertEqual(speaker.said, ["Sent."], "what comes of it is read out")
  }

  func testAYesWithMoreAfterItIsAMessageAndTheQuestionStays() async throws {
    _ = await makeSession()
    question = "q1"
    callbacks.final("Yes")
    callbacks.partial("but only")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, [], "they went on talking")
    callbacks.final("but only to Sam")
    await settle()
    XCTAssertEqual(sent, ["Yes but only to Sam"])
    XCTAssertEqual(passed, 1)
    callbacks.final("yes")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, [], "only its buttons answer it now")
  }

  func testAYesBegunBeforeTheQuestionWasReadIsNotForIt() async throws {
    _ = await makeSession()
    callbacks.partial("yes")
    question = "q1"; askedFrom = Date()
    callbacks.final("yes")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, [])
    XCTAssertEqual(sent, ["yes"])
  }

  func testAYesIsNotGivenWhenTheMicrophoneIsLostOrMuted() async throws {
    let s = await makeSession()
    question = "q1"
    callbacks.final("go ahead")
    s.pauseForInterruption()
    try await Task.sleep(for: .milliseconds(300))
    await s.start()
    callbacks.final("yes")
    await s.mute(true)
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, [])
    XCTAssertEqual(sent, [])
  }

  func testNoIsAnAnswerTooAndTypingItWorks() async throws {
    let s = await makeSession()
    question = "q1"
    callbacks.final("Not now.")
    try await Task.sleep(for: .milliseconds(300))
    question = "q2"
    await s.typed("go for it")
    question = "q3"
    await s.typed("which Sam?")
    XCTAssertEqual(answers, ["q1 no", "q2 yes"])
    XCTAssertEqual(sent, ["which Sam?"])
  }

  func testAnAnswerThatDoesNotArriveLeavesTheCallAsItWas() async throws {
    let s = await makeSession()
    question = "q1"; arrives = false
    callbacks.final("yes")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, ["q1 yes"])
    XCTAssertEqual(question, "q1")
    XCTAssertFalse(s.state.waiting)
  }

  func testAYesWaitsForWhatIsStillBeingTranscribed() async throws {
    _ = await makeSession(cloud: true, restBegun: .milliseconds(50))
    question = "q1"
    callbacks.final("Yes")
    callbacks.activity(true)
    callbacks.activity(false)
    callbacks.partial("Transcribing…")
    try await Task.sleep(for: .milliseconds(200))
    XCTAssertEqual(answers, [], "there's more, and nobody knows yet what it is")
    callbacks.partial("")
    callbacks.final("but only to Sam")
    await settle()
    XCTAssertEqual(sent, ["Yes but only to Sam"])
    XCTAssertEqual(answers, [])
  }

  func testAYesSaidTwiceIsStillAYes() async throws {
    _ = await makeSession()
    question = "q1"
    callbacks.final("Yes")
    callbacks.final("yes")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, ["q1 yes"])
    question = "q2"
    callbacks.final("no")
    callbacks.final("yes")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, ["q1 yes"], "which of the two is for the agent to ask")
    XCTAssertEqual(sent, ["no yes"])
  }

  func testAYesTheListenerSaysWasBegunEarlierIsNotForAQuestionThatCameLater() async throws {
    _ = await makeSession(cloud: true)
    let before = Date()
    question = "q1"; askedFrom = before.addingTimeInterval(5)
    callbacks.began(before)
    callbacks.final("yes")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, [])
    await session.typed("yes", began: before)
    XCTAssertEqual(answers, [], "typed before it came up")
  }

  func testAYesThatMayBeItsOwnEchoIsAskedForAgain() async throws {
    let s = await makeSession()
    await s.turn("Write to Sam"); await settle()
    question = "q1"
    list = [msg("m1", body: "Can I go ahead? Send the email to Sam", at: 2)]
    s.sync(); await settle()
    callbacks.partial("go ahead")
    speaker.end(); await settle()
    callbacks.final("go ahead")
    try await Task.sleep(for: .milliseconds(300))
    XCTAssertEqual(answers, [], "it never answers its own question")
    XCTAssertEqual(missed, 1)
  }

  func testAYesInItsOwnWordsIsOnlyTakenOnceItCannotBeItsVoice() async throws {
    let ready = "The email to Sam is ready. Can I go ahead?"
    // someone makes a sound as it stops, or after it, or nobody does, and its own "go ahead" is written down only then
    for (over, after) in [(300, 0), (0, 200), (0, 0)] {
      let s = await asking(ready)
      question = "q1"; answers = []; missed = 0
      await quiet(1000)
      if over > 0 { await sound(over) }
      await stopsSpeaking()
      if after > 0 { await quiet(after) }
      if over + after > 0 { await sound(900) } else { await quiet(500) }
      callbacks.partial("go ahead")
      await quiet(650)
      callbacks.final("go ahead")
      try await Task.sleep(for: .milliseconds(200))
      XCTAssertEqual(answers, [], "\(over) \(after)")
      XCTAssertEqual(sent, [], "nor is it a message")
      XCTAssertEqual(missed, 1)
      XCTAssertFalse(s.state.talking)
      // said again, as the screen asks
      await sound(500)
      callbacks.partial("go ahead")
      await quiet(650)
      callbacks.final("go ahead")
      try await Task.sleep(for: .milliseconds(200))
      XCTAssertEqual(answers, ["q1 yes"])
    }
    // a "yes" it didn't say is the person's at once, also after a trace of its voice
    let send = "The email to Sam is ready. Should I send it?"
    for (body, trace, heard) in [(ready, "", "Yes."), (ready, "", "Can I go head? Yes."), (send, "email to Sam is ready", "email to Sam is ready yes go ahead")] {
      _ = await asking(body)
      question = "q2"; answers = []; missed = 0
      await quiet(1000)
      if !trace.isEmpty { callbacks.partial(trace) }
      await stopsSpeaking()
      await quiet(200)
      await sound(500)
      callbacks.partial(heard)
      await quiet(650)
      callbacks.final(heard)
      try await Task.sleep(for: .milliseconds(200))
      XCTAssertEqual(answers, ["q2 yes"], heard)
    }
    // and with nothing on screen to allow, it's what they said
    question = nil
    _ = await asking(ready)
    await stopsSpeaking()
    await quiet(200)
    await sound(500)
    callbacks.partial("go ahead")
    await quiet(650)
    callbacks.final("go ahead"); await settle()
    XCTAssertEqual(sent, ["go ahead"])
  }

  func testAClickDoesNotMakeItsOwnGoAheadAYes() async throws {
    // for a moment there's a sound: a click after it stopped, or its own last word; nobody talks
    for (before, click, after) in [(200, 50, 200), (0, 0, 450)] {
      _ = await asking("The email to Sam is ready. Can I go ahead?")
      question = "q1"; answers = []; missed = 0
      await quiet(1000)
      if click == 0 { await sound(50) }
      await stopsSpeaking()
      if click > 0 { await quiet(before); await sound(click) }
      await quiet(after)
      callbacks.partial("go ahead")
      // nor does someone who talks only after it was written
      await sound(300)
      await quiet(650)
      callbacks.final("go ahead")
      try await Task.sleep(for: .milliseconds(200))
      XCTAssertEqual(answers, [])
      XCTAssertEqual(missed, 1)
      // the person's own, written down late
      await sound(300)
      await quiet(650)
      callbacks.partial("go ahead")
      callbacks.final("go ahead")
      try await Task.sleep(for: .milliseconds(200))
      XCTAssertEqual(answers, ["q1 yes"])
    }
  }

  func testAYesOverItsLastWordWaitsForTheRestWithOpenAIListening() async throws {
    for cancelled in [true, false] {
      _ = await asking("The email to Sam is ready. Should I send it?", cloud: true, cancelled: cancelled)
      question = "q1"; answers = []; passed = 0
      await quiet(1000)
      await sound(150)
      await stopsSpeaking()
      await sound(300); await quiet(650)
      callbacks.partial("Transcribing…")
      await quiet(150)
      await sound(500)
      callbacks.partial(""); callbacks.final("Yes.")
      try await Task.sleep(for: .milliseconds(250))
      XCTAssertEqual(answers, [], "they are still talking")
      await sound(1000); await quiet(650)
      callbacks.partial("Transcribing…")
      try await Task.sleep(for: .milliseconds(250))
      XCTAssertEqual(answers, [], "and that isn't written down yet")
      callbacks.partial(""); callbacks.final("But only to Sam, not to Priya.")
      try await Task.sleep(for: .milliseconds(250))
      XCTAssertEqual(answers, [])
      XCTAssertEqual(sent, ["Yes. But only to Sam, not to Priya."])
    }
  }

  func testANoIsNotToldItIsOnIt() async throws {
    let s = await makeSession(filler: .milliseconds(50))
    question = "q1"
    callbacks.final("no")
    try await Task.sleep(for: .milliseconds(400))
    XCTAssertEqual(answers, ["q1 no"])
    XCTAssertEqual(speaker.said, [])
    question = "q2"
    callbacks.final("yes")
    try await Task.sleep(for: .milliseconds(400))
    XCTAssertEqual(speaker.said, ["On it…"])
    _ = s
  }

  func testItDoesNotSayItIsWorkingWhileItWaitsForYou() async throws {
    let s = await makeSession(filler: .milliseconds(50))
    await s.turn("Write to Sam")
    question = "q1"
    try await Task.sleep(for: .milliseconds(200))
    XCTAssertEqual(speaker.said, [])
  }

  func testWhichQuestionAYesIsFor() throws {
    func approval(_ more: String = "") throws -> Approval {
      try Wire.decoder.decode(Approval.self, from: Data(#"{"id":"q1","agentId":"a1","channelId":"c1","threadId":null,"summary":"Send the email to Sam?","details":"","status":"pending","decidedBy":null,"note":"","createdAt":"2026-12-29T10:00:10.000Z","decidedAt":null\#(more)}"#.utf8))
    }
    let start = try XCTUnwrap(Wire.date("2026-12-29T10:00:00.000Z")), seen = start.addingTimeInterval(11)
    var state = CallState(); state.ready = true; state.startedAt = start
    var ask = CallAsk()
    XCTAssertNil(ask.meant(from: seen, state))
    ask.show(try approval(), now: seen)
    XCTAssertNil(ask.meant(from: seen.addingTimeInterval(0.5), state), "nobody has read it yet")
    XCTAssertEqual(ask.meant(from: seen.addingTimeInterval(1.5), state), "q1")
    var busy = ask; busy.answering = "q0"
    XCTAssertFalse(busy.isSpoken(state), "one at a time")
    var muted = state; muted.muted = true
    XCTAssertFalse(ask.isSpoken(muted))
    var later = state; later.startedAt = start.addingTimeInterval(600)
    XCTAssertFalse(ask.isSpoken(later), "asked before this call")
    let second = UUID()
    ask.show(try approval(), card: second, now: seen.addingTimeInterval(60))
    XCTAssertEqual(ask.meant(from: seen.addingTimeInterval(1.5), state), "q1", "the same question, drawn again")
    ask.hide(card: UUID())
    XCTAssertTrue(ask.isSpoken(state), "the first card leaving doesn't take the second one's question away")
    ask.passed()
    XCTAssertFalse(ask.isSpoken(state))
    ask.hide(card: second)
    XCTAssertNil(ask.shown)
    for kind in [#""device":{"node":"n"}"#, #""mods":{}"#, #""move":{}"#, #""mod":{}"#, #""taught":{"taskId":"t"}"#, #""report":{"title":"It broke"}"#, #""flow":{"flowId":"f","stepId":"s"}"#] {
      let bigger = try approval("," + kind)
      XCTAssertFalse(bigger.plain, kind)
      var other = CallAsk(); other.show(bigger, now: seen)
      XCTAssertFalse(other.isSpoken(state), kind)
    }
    XCTAssertTrue(try approval(#","login":null,"device":null,"taught":null"#).plain)
  }

  func testStopAndTypingDoNotWaitForTheRest() async throws {
    let s = await pausing()
    callbacks.final("Send it to the")
    callbacks.final("Stop.")
    await settle()
    XCTAssertEqual(sent, ["Stop."])
    callbacks.final("Send it to the")
    await s.turn("team")
    try await Task.sleep(for: .milliseconds(400))
    XCTAssertEqual(sent, ["Stop.", "Send it to the team"], "one message, and nothing after it")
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
    // one language for hearing and answering: the phone's, or the one picked
    XCTAssertEqual(CallPrefs.callLanguage, Locale.preferredLanguages.first)
    XCTAssertEqual(CallPrefs.listenLocale.identifier, Locale(identifier: CallPrefs.callLanguage).identifier)
    defaults.set("fr-FR", forKey: CallPrefs.languageKey)
    XCTAssertEqual(CallPrefs.callLanguage, "fr-FR")
    XCTAssertEqual(CallPrefs.listenLocale.language.languageCode?.identifier, "fr")
    XCTAssertTrue(CallPrefs.showActivity)
    defaults.set(7.0, forKey: CallPrefs.speedKey)
    XCTAssertEqual(CallPrefs.speed, 1, "a speed the panel doesn't offer is ignored")
    defaults.set(1.5, forKey: CallPrefs.speedKey)
    XCTAssertEqual(CallPrefs.speed, 1.5)
    XCTAssertEqual(CallPrefs.speedLabel(1.25), "1.25x")
    XCTAssertEqual(CallPrefs.speedLabel(1), "1x")
  }
}
