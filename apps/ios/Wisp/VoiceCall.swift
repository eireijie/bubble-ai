import Foundation
import Observation

/** What a call looks like at one moment (CallState in the web's voice/call.ts). */
struct CallState: Equatable {
  var ready = false
  var muted = false
  var speaking = false
  var talking = false
  var waiting = false
  var needsMic = false
  var startedAt: Date?
  var micLevel = 0.0
  var speechLevel = 0.0
  var userCaption = ""
  var agentCaption = ""
  var error = ""
  var longWork = false
  /** a short line for the tool the agent is using ("Reading main.ts"), empty when it is just thinking */
  var activity = ""
  /** what the agent has been getting done during this call, oldest first */
  var steps: [CallStep] = []

  /** What the call is doing right now, for the screen to show. */
  var phase: CallPhase {
    if !error.isEmpty || needsMic { return .error }
    if !ready { return muted ? .muted : .connecting }
    if muted { return .muted }
    if speaking { return .speaking }
    if talking { return .hearing }
    if waiting { return activity.isEmpty ? .thinking : .working }
    return .listening
  }
}

enum CallPhase: String, Equatable { case connecting, muted, listening, hearing, thinking, working, speaking, error }

/** One agent run event for the call (the hub's run_event, trimmed to what a call needs). */
struct CallRunEvent {
  var runId: String?
  var agentId: String
  var channelId: String
  var threadId: String?
  var type: String
  var text: String?
  var tool: String?
  var file: String?
  /** what a search was for */
  var detail: String? = nil
}

/** One thing the agent did or is doing during a call. */
struct CallStep: Identifiable, Equatable {
  enum State { case running, done, failed }
  let id: Int
  var tool: String
  /** "Searching the web" */
  var label: String
  var detail: String?
  var state = State.running

  var title: String { state == .done ? CallActivity.past(label) : label }
  var trailing: String? { detail ?? (state == .running ? "Now" : nil) }
}

enum CallActivity {
  /** the same line once it's over: "Searching the web" -> "Searched the web" */
  static func past(_ line: String) -> String {
    let words = ["Using": "Used", "Updating": "Updated", "Searching": "Searched", "Editing": "Edited", "Reading": "Read", "Looking": "Looked", "Running": "Ran", "Browsing": "Browsed", "Sending": "Sent", "Checking": "Checked", "Asking": "Asked"]
    let first = line.prefix { $0 != " " }
    guard let done = words[String(first)] else { return line }
    return done + line.dropFirst(first.count)
  }

  /** "Reading main.ts", "Searching the web": a short line for the tool the agent just started. */
  static func line(tool name: String, file: String?) -> String {
    let t = ToolLine.key(name)
    let base = file.flatMap { $0.split(whereSeparator: { $0 == "/" }).last.map(String.init) }
    if t.hasPrefix("computer_") || t == "computer" { return "Using its computer" }
    if t.hasPrefix("memory_") || t.hasPrefix("vault_") { return t.contains("remember") || t.contains("write") || t.contains("append") ? "Updating memory" : "Searching memory" }
    if ["edit", "multiedit", "write", "apply_patch", "str_replace", "notebookedit"].contains(t) { return base.map { "Editing \($0)" } ?? "Editing files" }
    if ["read", "view", "cat", "read_file", "open_file"].contains(t) { return base.map { "Reading \($0)" } ?? "Reading files" }
    if ["glob", "grep", "ls", "find", "list_dir"].contains(t) { return "Looking through files" }
    if ["bash", "shell", "exec", "exec_command", "run_command", "terminal"].contains(t) { return "Running a command" }
    if t.hasPrefix("storage_") { return "Looking through storage" }
    if t.contains("search") { return "Searching the web" }
    if t.contains("fetch") || t.contains("browse") || t.contains("navigate") { return "Browsing" }
    if t.hasPrefix("task_") { return "Updating tasks" }
    if t == "file_upload" { return "Sending a file" }
    if t.hasPrefix("file_") { return "Looking at a file" }
    if t.hasPrefix("chat_") { return "Checking the chat" }
    if t == "approval_request" { return "Asking for your OK" }
    return "Working"
  }
}

struct ListenCallbacks {
  var partial: @MainActor (String) -> Void
  var final: @MainActor (String) -> Void
  var level: @MainActor (Double) -> Void
  var activity: @MainActor (Bool) -> Void
  var error: @MainActor (String) -> Void
  /** when what the next `final` says was begun, from listening that gets the words much later */
  var began: @MainActor (Date) -> Void = { _ in }
}

@MainActor protocol CallListener: AnyObject {
  func start() async throws
  func stop()
}

@MainActor protocol CallSpeaker: AnyObject {
  func speak(_ text: String, level: @escaping @MainActor (Double) -> Void) async throws
  func cancel()
  /** start fetching audio for something about to be said, so it plays without a wait */
  func prepare(_ text: String)
  /** its sound is taken out of the microphone by the call's voice processing */
  var echoCancelled: Bool { get }
}
extension CallSpeaker {
  func prepare(_ text: String) {}
  var echoCancelled: Bool { false }
}
/** It plays through the app's own voice-processed session. The device voice is spoken by the system's
 * synthesiser, which isn't relied on to be cancelled. */
extension CloudSpeaker { var echoCancelled: Bool { true } }

private let fillerLine = "On it…"
/** Said in a voice just picked, when it wasn't talking. */
let newVoiceLine = "Hi, this is how I sound now."

struct CallTiming {
  var filler: Duration = .milliseconds(2500)
  var longWork: Duration = .seconds(20)
  var micHint: Duration = .seconds(4)
  /** words that begin this soon after it stops talking can still be its own voice */
  var echoTail: TimeInterval = 0.4
  /** a sound that begins this long after its last word isn't an echo of it, and nor is one still going on this much later */
  var begins: TimeInterval = 0.08
  var goesOn: TimeInterval = 0.5
  /** what someone says over its last words begins at most this long before it stops */
  var lastWords: TimeInterval = 2
  /** the microphone's level (0 to 1) from which someone is making a sound, and the gap that makes the next one a new sound */
  var loud = 0.126
  var gap: TimeInterval = 0.15
  /** words come at most this long after the sound of them */
  var written: TimeInterval = 0.6
  /** how long the rest of a thought is waited for after a pause in the middle of it, and once it has begun again */
  var rest: Duration = .milliseconds(1400)
  var restBegun: Duration = .seconds(6)
  /** while they are talking, however long before it becomes words */
  var restTalking: Duration = .seconds(30)
  /** a "yes" to the question on screen waits this long for more: "yes… but only to Sam" isn't one */
  var answer: Duration = .seconds(1)
  /** what time it is; tests move it on by themselves */
  var now: @MainActor () -> Date = { Date() }
}

/** The question the agent asked, on the call's screen (CallAsk.swift). */
struct CallQuestions {
  /** the one that a plain yes or no, begun then, answers */
  var asked: @MainActor (Date) -> String?
  /** is it waiting for one? */
  var waiting: @MainActor () -> Bool
  /** something else was said */
  var passed: @MainActor () -> Void
  /** a yes or no was heard over its own voice, so it can't be told from an echo ("Can I go ahead?" "Go ahead") */
  var missed: @MainActor () -> Void
  /** the question, yes or no, and the words */
  var answer: @MainActor (String, Bool, String) async -> Void
}

/**
 * Owns one call: listen, send what was said as a voice message, wait for the agent's reply
 * (it arrives in the channel's messages), speak it, listen again. A port of the web's VoiceCall;
 * it has no audio or UI in it, so late callbacks and interruptions are testable.
 */
@MainActor @Observable
final class VoiceCallSession {
  private(set) var state = CallState()
  @ObservationIgnored private var listener: CallListener!
  @ObservationIgnored private let speaker: CallSpeaker
  @ObservationIgnored private let agentId: String
  @ObservationIgnored private let channelId: String
  @ObservationIgnored private let cloudListening: Bool
  @ObservationIgnored private let sendText: (String) async throws -> Void
  @ObservationIgnored private let messages: () -> [Message]
  @ObservationIgnored private let refresh: (() async -> Void)?
  @ObservationIgnored private let timing: CallTiming
  @ObservationIgnored private let questions: CallQuestions?

  @ObservationIgnored private var stopped = false
  @ObservationIgnored private var pending = 0
  @ObservationIgnored private var capture = 0
  @ObservationIgnored private var speech = 0
  @ObservationIgnored private var spoken = ""
  @ObservationIgnored private var streamed = ""
  @ObservationIgnored private var streamRun = ""
  /** the first sentence of the reply, spoken while the agent is still working */
  @ObservationIgnored private var early = ""
  /** the first sentence being spoken while the agent works; the finished reply waits for it to end */
  @ObservationIgnored private var earlyTask: Task<Void, Never>?
  @ObservationIgnored private var spokenAt = Date.distantPast
  /** its voice was changed while it was talking: what is being said starts over in the new one */
  @ObservationIgnored private var again = false
  /** What is being heard, until its final. */
  private struct Utterance {
    let began: Date
    /** it began over the agent's own speech, or just after it */
    let close: Bool
    /** and may be its voice: the sound didn't begin after it had stopped */
    let over: Bool
    var words = false
    /** when its first words came (from OpenAI's listening, which has none until the end: when its sound began) */
    var from: Date
    /** there was a sound when those first words came: without one they're a trace of the agent's voice, too soft to be anyone */
    var sounded = true
    /** and someone was heard talking before they came, which takes longer than a click */
    var talked = false
    /** the person cut the agent off with words of their own, so what follows is theirs too */
    var cut = false
    /** when its sound ended, from OpenAI's listening */
    var until: Date?
  }
  /** OpenAI's listening: sounds that ended and whose words are still to come. Someone may be talking again by then. */
  @ObservationIgnored private var unwritten: [Utterance] = []
  @ObservationIgnored private var utterance: Utterance?
  /** from the microphone's level, moment by moment: when the latest sound began, and when it was last there */
  @ObservationIgnored private var loudFrom = Date.distantPast
  @ObservationIgnored private var loudAt = Date.distantPast
  @ObservationIgnored private var filler: Task<Void, Never>?
  /** it was told no: "On it…" isn't what that wants to hear */
  @ObservationIgnored private var refused = false
  /** "On it…" is playing; the reply's first sentence waits for it instead of being dropped */
  @ObservationIgnored private var fillerSpeaking = false
  @ObservationIgnored private var long: Task<Void, Never>?
  @ObservationIgnored private var micHint: Task<Void, Never>?
  /** the start of a thought that stopped at a pause, waiting for the rest */
  @ObservationIgnored private var held = ""
  @ObservationIgnored private var holding: Task<Void, Never>?
  /** what is held is a yes or no to this question */
  @ObservationIgnored private var answering: (id: String, yes: Bool)?
  /** when what comes as the next final was begun, where the listener says so */
  @ObservationIgnored private var saidFrom: Date?
  /** someone is talking right now; words can come much later (OpenAI's come once they have stopped) */
  @ObservationIgnored private var sounding = false
  @ObservationIgnored private var seen = Set<String>()
  @ObservationIgnored private var lastSeen: String?
  @ObservationIgnored private var lastSeenAt = ""

  init(agentId: String, channelId: String, cloudListening: Bool,
       listener: (ListenCallbacks) -> CallListener, speaker: CallSpeaker,
       send: @escaping (String) async throws -> Void, messages: @escaping () -> [Message],
       refresh: (() async -> Void)? = nil, questions: CallQuestions? = nil, timing: CallTiming = CallTiming()) {
    self.agentId = agentId; self.channelId = channelId; self.cloudListening = cloudListening
    self.speaker = speaker; self.sendText = send; self.messages = messages; self.refresh = refresh; self.timing = timing; self.questions = questions
    markSeen(conversation().last)
    self.listener = listener(ListenCallbacks(
      partial: { [weak self] text in
        guard let self else { return }
        if stopped || state.muted || !state.ready { return }
        var mine = text
        if !text.isEmpty {
          let heard = written()
          mine = personal(text, heard)
          if mine.isEmpty { return }
          if !cloudListening, state.speaking, speaker.echoCancelled, heard.sounded, heard.talked, mine == text { utterance?.cut = true }
          // with OpenAI's listening the sound did that already, if it was the person; these aren't words yet
          if !cloudListening { interrupt() }
          if !held.isEmpty { hold(timing.restBegun) }
        }
        let caption = held.isEmpty ? mine : "\(held) \(mine)".trimmingCharacters(in: .whitespaces)
        update { $0.userCaption = caption; $0.talking = !mine.isEmpty }
      },
      final: { [weak self] text in
        guard let self else { return }
        if stopped || state.muted || !state.ready { return }
        let heard = written(), began = saidFrom ?? heard.began
        if unwritten.isEmpty { utterance = nil } else { unwritten.removeFirst() }
        saidFrom = nil
        var mine = personal(text, heard, final: true)
        // A yes or no to the question on screen can allow something, and its own "go ahead" may be written down
        // late, as someone makes another sound. So there the words themselves have to show that they're the person's.
        let unsure = (heard.close || !heard.talked) && questions?.waiting() == true && VoiceText.spokenAnswer(mine) != nil
          && VoiceText.spokenAnswer(mine) != VoiceText.spokenAnswer(personal(text, heard, final: true, timed: false))
        if unsure { mine = "" }
        if unsure || mine.isEmpty && VoiceText.spokenAnswer(text) != nil { questions?.missed() }
        if !mine.isEmpty { words(mine, began: began) }
        else if heard.close || unsure { update { $0.talking = false } }
      },
      level: { [weak self] level in
        guard let self else { return }
        let now = timing.now()
        if level >= timing.loud { if now.timeIntervalSince(loudAt) > timing.gap { loudFrom = now }; loudAt = now }
        update { $0.micLevel = level }
      },
      activity: { [weak self] talking in
        guard let self else { return }
        if !talking { sounding = false }
        if stopped || state.muted || !state.ready { return }
        if !talking {
          if cloudListening, var heard = utterance { heard.until = loudAt; unwritten.append(heard); utterance = nil }
          update { $0.talking = false }
          if !held.isEmpty { hold(timing.restBegun) }
          return
        }
        // sound that never became words says nothing about what comes next
        if utterance?.words != true { utterance = nil }
        let heard = hearing()
        if !heard.words { utterance?.talked = true }
        // over its own speech, sound alone is the person only where echo cancellation takes the agent's voice out.
        // And just after it a cough would do, where words are still to come: that mustn't keep it from going on
        if (cloudListening ? heard.over : heard.close) && !(cloudListening && self.speaker.echoCancelled && state.speaking) { return }
        sounding = true
        if !held.isEmpty { hold(timing.restTalking) }
        update { $0.talking = true }
        if cloudListening { interrupt() }
      },
      error: { [weak self] message in
        guard let self else { return }
        micHint?.cancel()
        sendHeld()
        update { $0.error = message; $0.needsMic = true; $0.ready = false; $0.talking = false }
      },
      began: { [weak self] date in self?.saidFrom = date }))
  }

  private func update(_ change: (inout CallState) -> Void) {
    if stopped { return }
    var next = state
    change(&next)
    if !next.waiting { next.activity = "" }
    if next != state { state = next }
  }

  /** What was heard up to a pause: sent, unless the thought clearly isn't finished. Then the rest is waited for and goes with it. */
  private func words(_ text: String, began: Date) {
    // "stop" is about what it's doing, not the end of the sentence before it
    if VoiceText.isStopCommand(text) { letGo(); Task { await turn(text) }; return }
    // "yes" once more, as nothing seemed to happen
    if let answering, VoiceText.spokenAnswer(text) == answering.yes { hold(timing.answer); return }
    let whole = "\(held) \(text)".trimmingCharacters(in: .whitespacesAndNewlines)
    letGo()
    if let yes = VoiceText.spokenAnswer(whole), let id = questions?.asked(began) {
      held = whole; answering = (id, yes)
      update { $0.userCaption = whole; $0.talking = false }
      hold(timing.answer)
      return
    }
    if !VoiceText.unfinished(whole) { Task { await turn(whole) }; return }
    held = whole
    update { $0.userCaption = whole; $0.talking = false }
    hold(timing.rest)
  }
  private func hold(_ time: Duration) {
    holding?.cancel()
    let wait = sounding ? timing.restTalking : time
    holding = Task { [weak self] in
      try? await Task.sleep(for: wait)
      guard !Task.isCancelled, let self else { return }
      // there is more after the "yes", which hasn't become words yet: it's only an answer once that is known
      if answering != nil, sounding || !unwritten.isEmpty || cloudListening && utterance != nil || utterance?.words == true { hold(timing.rest); return }
      let text = held, answer = answering
      // not `letGo`: cancelling this task would cancel sending it too
      held = ""; holding = nil; answering = nil
      guard !text.isEmpty && !stopped && state.ready else { return }
      if let answer { await questions?.answer(answer.id, answer.yes, text) } else { await turn(text) }
    }
  }
  private func letGo() { holding?.cancel(); holding = nil; held = ""; answering = nil }
  /** The microphone is gone, so there's no rest to wait for: what was said goes as it is. Not a "yes" there may have been more to: the question stays. */
  private func sendHeld() {
    let text = answering == nil ? held : ""
    letGo()
    if !text.isEmpty { Task { await turn(text) } }
  }

  /** What is being heard: did it begin over the agent's own speech (or just after it)? */
  private func hearing() -> Utterance {
    if let utterance { return utterance }
    let now = timing.now(), close = state.speaking || now.timeIntervalSince(spokenAt) < timing.echoTail
    // an echo can't begin once it has stopped: a sound that does is the person, however soon
    let theirs = !state.speaking && loudFrom.timeIntervalSince(spokenAt) > timing.begins
    let heard = Utterance(began: now, close: close, over: close && !theirs, from: now)
    utterance = heard
    return heard
  }
  /** What the words that just came belong to. */
  private func written() -> Utterance {
    if let first = unwritten.first { return first }
    var heard = hearing()
    if !heard.words {
      heard.words = true
      if !cloudListening { heard.from = timing.now(); heard.sounded = heard.from.timeIntervalSince(loudAt) < timing.written }
      utterance = heard
    }
    return heard
  }

  /** The person's words in what was heard: all of it, unless it began over the agent's own speech, or just after. `timed`: go by when it was heard, too, and not only by the words. */
  private func personal(_ text: String, _ heard: Utterance, final: Bool = false, timed: Bool = true) -> String {
    if !heard.close && (timed || heard.talked) { return text }
    let byTime = timed && heard.sounded
    if byTime && heard.cut { return text }
    // its last words can still be written down late, in front of the person's
    if byTime && !heard.over { return answer(text) }
    let mine = VoiceText.withoutEcho(heard: text, spoken: spoken)
    // "stop" is the person, even when the agent's sentence had the word in it, unless it began with it
    if let stop = [text, mine].first(where: VoiceText.isStopCommand) {
      let start = VoiceText.plainWords(stop).joined(separator: " ")
      let began = spoken.split(whereSeparator: { ".!?…".contains($0) }).contains { VoiceText.plainWords(String($0)).joined(separator: " ").hasPrefix(start) }
      return began ? "" : stop
    }
    let covered = speaker.echoCancelled
    if covered && mine == text { return mine }
    // They began over its last words and went on after them. Its voice is already taken out of the sound, so
    // these are theirs, even where they use its words: "the short version", "yes, book it for Friday at ten"
    if byTime, covered, !state.speaking, (heard.until ?? loudAt).timeIntervalSince(spokenAt) > timing.goesOn,
       spokenAt.timeIntervalSince(heard.from) < timing.lastWords { return answer(text) }
    // a stray word or two is its own voice misheard; several in a row are the person. Words still being
    // worked out ("partial") change as they settle, so those need one more
    let clear = VoiceText.withoutEcho(heard: text, spoken: spoken, inARow: covered || final ? 3 : 4)
    // short ones count once it has finished and they answered straight away
    if !clear.isEmpty { return clear }
    return final && !state.speaking ? VoiceText.quickAnswer(heard: text, spoken: spoken) : ""
  }
  /** What they said, once the time shows that it's them. With a question on screen, a plain yes or no after its last words (some misheard) is for that. */
  private func answer(_ text: String) -> String {
    let quick = questions?.waiting() == true ? VoiceText.quickAnswer(heard: text, spoken: spoken) : ""
    return VoiceText.spokenAnswer(quick) != nil ? quick : VoiceText.answerAfter(heard: text, spoken: spoken)
  }

  func start() async {
    if stopped { return }
    if capture > 0 { listener.stop() }
    capture += 1
    let mine = capture
    utterance = nil; unwritten = []
    micHint?.cancel()
    update { $0.error = ""; $0.muted = false; $0.ready = false; $0.needsMic = false; $0.talking = false; $0.micLevel = 0 }
    micHint = Task { [weak self, timing] in
      try? await Task.sleep(for: timing.micHint)
      guard !Task.isCancelled, let self, mine == self.capture else { return }
      self.update { $0.needsMic = true }
    }
    do {
      if pending > 0 { await refresh?() }
      if mine != capture || stopped { return }
      try await listener.start()
      // muted, hung up or restarted while the mic was still starting: turn it back off
      if mine != capture || stopped { listener.stop(); return }
      if state.error.isEmpty {
        update { $0.ready = true; $0.needsMic = false; if $0.startedAt == nil { $0.startedAt = Date() } }
        speaker.prepare(fillerLine)
        sync(catchUp: true)
      }
    } catch {
      if mine == capture { update { $0.error = error.localizedDescription; $0.needsMic = true; $0.ready = false } }
    }
    if mine == capture { micHint?.cancel() }
  }

  func mute(_ muted: Bool) async {
    update { $0.muted = muted; $0.talking = false; if muted { $0.userCaption = "" } }
    if muted { letGo(); capture += 1; micHint?.cancel(); listener.stop() } else { await start() }
  }

  /** Stop speaking, because the person started talking (or a new turn began). */
  func interrupt() {
    speech += 1
    speaker.cancel()
    if state.speaking { spokenAt = timing.now() }
    update { $0.speaking = false; $0.speechLevel = 0 }
  }

  /** Its voice was changed: heard at once. */
  func voiceChanged() {
    if !state.speaking { Task { await say(newVoiceLine) }; return }
    again = true
    speaker.cancel()
  }

  private func say(_ text: String) async {
    if stopped || text.isEmpty || !state.ready { return }
    interrupt()
    // a sound before this that never became words says nothing about what is heard from here on
    if !cloudListening, utterance?.words == false { utterance = nil }
    let mine = speech
    update { $0.speaking = true; $0.agentCaption = text }
    repeat {
      again = false
      // everything said lately, so the call knows its own voice when the microphone picks it up
      spoken = String("\(spoken) \(text)".suffix(1500))
      do {
        try await speaker.speak(text) { [weak self] level in
          guard let self, mine == self.speech else { return }
          self.update { $0.speechLevel = level }
        }
      } catch {
        if mine == speech { update { $0.error = error.localizedDescription } }
      }
    } while again && mine == speech && !stopped
    if mine == speech {
      spokenAt = timing.now()
      // "talking" from hearing itself mustn't hold back what is said next
      let own = utterance?.over != false
      update { $0.speaking = false; $0.speechLevel = 0; if own { $0.talking = false } }
    }
  }

  private func startTimers() {
    filler?.cancel(); long?.cancel()
    filler = Task { [weak self, timing] in
      try? await Task.sleep(for: timing.filler)
      guard !Task.isCancelled, let self, self.pending > 0, !self.refused, self.early.isEmpty, !self.state.talking, !self.state.speaking, self.questions?.waiting() != true else { return }
      self.fillerSpeaking = true
      await self.say(fillerLine)
      self.fillerSpeaking = false
    }
    long = Task { [weak self, timing] in
      try? await Task.sleep(for: timing.longWork)
      // waiting for the person isn't work
      guard !Task.isCancelled, let self, self.pending > 0, self.questions?.waiting() != true else { return }
      self.update { $0.longWork = true }
      let text = "This needs a little longer. I'll ping you when it's ready. You can hang up; I'll keep working."
      if !self.state.talking { await self.say(text) } else { self.update { $0.agentCaption = text } }
    }
  }
  private func clearTimers() { filler?.cancel(); long?.cancel() }

  /** Written instead of said, from `began` on: a yes or no to the question on screen answers it, the rest is a turn. */
  func typed(_ text: String, began: Date = Date()) async {
    if held.isEmpty, let yes = VoiceText.spokenAnswer(text), let id = questions?.asked(began) { await questions?.answer(id, yes, text) }
    else { await turn(text) }
  }

  /** You answered what it asked, out loud or with a button: it goes on from there, and its reply is part of the call. `send` says whether the answer arrived. */
  func answered(_ said: String, yes: Bool, send: () async -> Bool) async {
    letGo()
    guard !stopped, state.ready else { _ = await send(); return }
    interrupt()
    let before = pending
    // what it said before it asked isn't said again with the rest of the same reply
    if before == 0 { pending = 1; streamed = ""; streamRun = ""; early = ""; earlyTask = nil }
    let was = state.agentCaption
    update { $0.userCaption = said; $0.agentCaption = ""; $0.activity = ""; $0.talking = false; $0.waiting = true; $0.longWork = false; $0.error = "" }
    refused = !yes
    startTimers()
    if await send() || stopped { return }
    // it's still asking
    if before == 0 { pending = max(0, pending - 1) }
    if pending == 0 { clearTimers() }
    update { $0.waiting = pending > 0; if $0.agentCaption.isEmpty { $0.agentCaption = was } }
  }

  func turn(_ raw: String) async {
    let more = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if more.isEmpty || stopped { return }
    // typed while the rest of a sentence was waited for: it goes along, not after
    let text = held.isEmpty ? more : "\(held) \(more)"
    letGo()
    if VoiceText.spokenAnswer(text) == nil { questions?.passed() }
    interrupt()
    pending += 1
    refused = false
    streamed = ""; streamRun = ""; early = ""; earlyTask = nil
    update { $0.userCaption = text; $0.agentCaption = ""; $0.activity = ""; $0.talking = false; $0.waiting = true; $0.longWork = false; if $0.ready { $0.error = "" } }
    startTimers()
    do { try await sendText(text) }
    catch {
      pending = max(0, pending - 1)
      if pending == 0 { clearTimers() }
      update { $0.error = "Couldn't send your voice message: \(error.localizedDescription)"; $0.waiting = pending > 0 }
    }
  }

  private func conversation() -> [Message] { messages().filter { $0.channelId == channelId && $0.threadId == nil } }
  private func markSeen(_ m: Message?) { if let m { lastSeen = m.id; lastSeenAt = m.createdAt } }
  private func isAgentReply(_ m: Message) -> Bool { m.author.kind == .agent && m.author.id == agentId }
  private func failure(_ m: Message) -> String? {
    for case .status(let text) in m.parts where text.hasPrefix("Run failed:") { return text }
    return nil
  }

  /**
   * Look at the channel's messages for what arrived since the last look: the agent's reply (speak it),
   * a hub notice such as "Not waking…", or a failed run. Call whenever the messages change.
   */
  func sync(catchUp: Bool = false) {
    if stopped || !state.ready { return }
    let all = conversation()
    let index = all.firstIndex { $0.id == lastSeen }
    let fresh = index.map { Array(all[($0 + 1)...]) } ?? all.filter { $0.createdAt >= lastSeenAt }
    let had = pending
    var replies: [Message] = []
    for m in fresh {
      if m.author.id == "system" {
        for case .status(let text) in m.parts {
          update { $0.error = text }
          filler?.cancel()
          if text.hasPrefix("Not waking") { pending = max(0, pending - 1); long?.cancel() }
        }
      } else if isAgentReply(m) && !seen.contains(m.id) {
        seen.insert(m.id)
        replies.append(m)
      }
    }
    pending = max(0, pending - replies.count)
    // an agent message after the person's last one means nothing is left to wait for
    let lastAgent = all.lastIndex { isAgentReply($0) }
    let lastPerson = all.lastIndex { $0.author.kind == .user && $0.author.id != "system" }
    if catchUp, let a = lastAgent, a > (lastPerson ?? -1) { pending = 0 }
    markSeen(all.last)
    if let last = replies.last { update { Self.settle(&$0, as: failure(last) == nil ? .done : .failed) } }
    update { $0.waiting = pending > 0; if !replies.isEmpty || pending == 0 { $0.longWork = false } }
    if pending > 0 { if filler == nil || filler?.isCancelled == true { startTimers() } } else { clearTimers() }
    guard had > 0, pending == 0, let newest = replies.last else { return }
    if let failed = failure(newest) { interrupt(); update { $0.error = failed }; return }
    let text = VoiceText.spokenReply(newest.body)
    let line = text.isEmpty ? "I've put the details in our chat." : text
    if state.talking { update { $0.agentCaption = line } } else { sayReply(line) }
  }

  /** Speak a finished reply, skipping the part already said while it streamed. */
  private func sayReply(_ text: String) {
    let said = early; early = ""
    let rest = !said.isEmpty && text.hasPrefix(said) ? String(text.dropFirst(said.count)).trimmingCharacters(in: .whitespacesAndNewlines) : text
    let first = earlyTask; earlyTask = nil
    if !rest.isEmpty && first != nil { speaker.prepare(rest) }
    if !rest.isEmpty { Task { await first?.value; await self.say(rest) } }
  }

  /** The agent's run while it happens: what tool it is using, and its first sentence as soon as it is whole. */
  func event(_ e: CallRunEvent) {
    if stopped || e.agentId != agentId || e.channelId != channelId || e.threadId != nil { return }
    // the list keeps filling after a reply, or during a pause: the work goes on either way
    if state.startedAt != nil { track(e) }
    if !state.ready || pending == 0 { return }
    switch e.type {
    case "tool_call": update { $0.activity = CallActivity.line(tool: e.tool ?? "", file: e.file) }
    case "tool_result": update { $0.activity = "" }
    case "text":
      if streamRun != (e.runId ?? "") { streamed = ""; streamRun = e.runId ?? "" }
      streamed = String((streamed + (e.text ?? "")).prefix(40_000))
      let excerpt = VoiceText.spokenReply(streamed)
      if early.isEmpty, !state.talking, !state.speaking || fillerSpeaking, let first = VoiceText.firstSentence(excerpt) {
        early = first
        if fillerSpeaking, let playing = filler {
          speaker.prepare(first)
          let mine = speech
          earlyTask = Task { await playing.value; if mine == self.speech { await self.say(first) } }
        } else { earlyTask = Task { await self.say(first) } }
      } else if !state.speaking { update { $0.agentCaption = excerpt; $0.activity = "" } }
    default: break
    }
  }

  private static let stepsKept = 20
  @ObservationIgnored private var stepCount = 0

  private func track(_ e: CallRunEvent) {
    switch e.type {
    case "tool_call":
      let line = CallActivity.line(tool: e.tool ?? "", file: e.file)
      // "Working" says nothing a person can use
      guard line != "Working" else { return }
      let tool = ToolLine.key(e.tool ?? "")
      update {
        // the same thing again (file after file) stays one row
        if let last = $0.steps.last, last.label == line, last.detail == e.detail { $0.steps[$0.steps.count - 1].state = .running; return }
        stepCount += 1
        $0.steps.append(CallStep(id: stepCount, tool: tool, label: line, detail: e.detail))
        if $0.steps.count > Self.stepsKept { $0.steps.removeFirst() }
      }
    case "tool_result":
      let tool = ToolLine.key(e.tool ?? "")
      update { if let i = $0.steps.lastIndex(where: { $0.tool == tool && $0.state == .running }) { $0.steps[i].state = .done } }
    case "error":
      update { Self.settle(&$0, as: .failed) }
    default: break
    }
  }

  private static func settle(_ state: inout CallState, as end: CallStep.State) {
    for i in state.steps.indices where state.steps[i].state == .running { state.steps[i].state = end }
  }

  /** Pick the call back up after it was cut or paused. Muted, it goes on without the microphone: you stay muted. */
  func resume() async {
    if stopped || state.ready { return }
    guard state.muted else { await start(); return }
    capture += 1
    listener.stop()
    update { $0.error = ""; $0.needsMic = false; $0.ready = true }
    if pending > 0 { await refresh?() }
    sync(catchUp: true)
  }

  /** The connection to the hub dropped. The agent keeps working; reconnecting resumes the call. */
  func disconnect() {
    sendHeld()
    capture += 1
    clearTimers(); micHint?.cancel()
    listener.stop(); interrupt()
    update { $0.ready = false; $0.needsMic = false; $0.error = "Connection lost. Your agent can keep working. Reconnect to resume the call." }
  }

  /** The system took the audio (a phone call, Siri): pause without an error, and resume when it's given back. */
  func pauseForInterruption() {
    sendHeld()
    capture += 1
    micHint?.cancel()
    listener.stop(); interrupt()
    update { $0.ready = false; $0.talking = false; $0.micLevel = 0 }
  }

  func stop() {
    letGo()
    stopped = true
    capture += 1; speech += 1
    clearTimers(); micHint?.cancel()
    listener.stop(); speaker.cancel()
  }
}
