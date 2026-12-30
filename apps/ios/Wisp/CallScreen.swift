import AVFoundation
import SwiftUI

// A voice call with an agent. The full screen and the bar it shrinks into (at the top of whatever
// you're looking at) are two views of one CallController, which the Store holds, so shrinking or
// moving around the app never interrupts it.

/** What a person sets for their own calls (the settings panel). Kept on this phone. */
@MainActor
enum CallPrefs {
  static let speedKey = "wisp.call.speed", languageKey = "wisp.call.language", activityKey = "wisp.call.activity"
  static let speeds: [Double] = [0.8, 1, 1.25, 1.5]
  /** language tags for listening; "" follows the phone */
  static let languages: [(tag: String, name: String)] = [("", "Auto"), ("en-US", "English (US)"), ("en-GB", "English (UK)"), ("es-ES", "Spanish"), ("fr-FR", "French"), ("de-DE", "German"), ("it-IT", "Italian"), ("pt-BR", "Portuguese"), ("ja-JP", "Japanese"), ("ko-KR", "Korean"), ("zh-CN", "Chinese"), ("hi-IN", "Hindi")]
  static var speed: Double { let v = WispPreferences.standard.double(forKey: speedKey); return speeds.contains(v) ? v : 1 }
  static var language: String { WispPreferences.standard.string(forKey: languageKey) ?? "" }
  static var showActivity: Bool { WispPreferences.standard.object(forKey: activityKey) as? Bool ?? true }
  /** the language calls are in: the one picked, else the phone's */
  static var callLanguage: String { language.isEmpty ? Locale.preferredLanguages.first ?? "en" : language }
  /** heard in the language it's answered in. Not `Locale.current`: that's the app's, English on a French phone too */
  static var listenLocale: Locale { Locale(identifier: callLanguage) }
  static func speedLabel(_ v: Double) -> String { v == v.rounded() ? "\(Int(v))x" : "\(v)x" }
}

/** What the call looks like right now, worked out from its state (the web's callFacts). */
struct CallFacts: Equatable {
  var offline: Bool
  var phase: CallPhase
  var paused: Bool
  var failed: Bool
  var micTrouble: Bool
  var label: String
  var activity: String

  init(state: CallState, offline: Bool, connected: Bool, showActivity: Bool) {
    self.offline = offline
    phase = state.phase
    paused = !offline && connected && !state.ready && state.startedAt != nil && state.error.isEmpty && !state.needsMic && !state.muted
    failed = !offline && (!connected || (!state.error.isEmpty && !state.needsMic && !state.ready))
    micTrouble = !offline && connected && state.needsMic
    if offline { label = "Asleep" }
    else if !connected { label = "Reconnecting…" }
    else if micTrouble { label = "Can't hear you yet" }
    else if failed { label = "Couldn't connect just yet" }
    else if !state.error.isEmpty { label = "Something went wrong" }
    else { label = CallFacts.phaseLabel(state.phase, paused: paused) }
    activity = showActivity && state.phase == .working ? state.activity : ""
  }

  static func phaseLabel(_ phase: CallPhase, paused: Bool) -> String {
    if paused { return "Paused" }
    switch phase {
    case .connecting: return "Calling…"
    case .muted: return "Muted"
    case .listening, .hearing: return "Listening"
    case .thinking: return "Thinking"
    case .working: return "Working"
    case .speaking: return "Speaking"
    case .error: return "Can't connect"
    }
  }

  static func clock(_ seconds: Int) -> String { "\(seconds / 60):\(String(format: "%02d", seconds % 60))" }
  /** for VoiceOver, which reads "4:12" as a time of day */
  static func spokenDuration(_ seconds: Int) -> String {
    Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide))
  }
}

/** One call: the session, the engines it uses and whether it shows full screen or as a bar. */
@MainActor @Observable
final class CallController {
  let agent: Agent
  let channel: Channel
  private(set) var session: VoiceCallSession?
  private(set) var engine = ""
  private(set) var speakEngine = "device"
  private(set) var loadError = ""
  private(set) var voiceError = ""
  var expanded = true
  var settingsOpen = false
  var voice: AgentVoice
  @ObservationIgnored private var deviceSpeaker: DeviceSpeaker?
  @ObservationIgnored private var cloudSpeaker: CloudSpeaker?
  @ObservationIgnored private var bubbleSpeaker: BubbleSpeaker?
  /** the question on its screen */
  var ask = CallAsk()
  /** bumped by every begin and by hanging up, so a start that finishes late can tell it was replaced */
  @ObservationIgnored private var generation = 0

  init(agent: Agent, channel: Channel) {
    self.agent = agent; self.channel = channel
    voice = agent.settings?.voice ?? AgentVoice()
  }

  var state: CallState { session?.state ?? CallState(error: loadError) }

  func begin(store: Store) async {
    stopSession()
    generation += 1
    let mine = generation
    loadError = ""; engine = ""
    BubbleVoice.onCall = true
    guard store.agent(agent.id)?.status != .offline else { return }
    do {
      let api = try store.connection()
      let channelId = channel.id, agentId = agent.id
      let prefs: VoicePreferences = try await api.get("/api/voice/settings")
      // called from its page: answers only reach a chat that has been loaded
      if store.messages[channelId] == nil { try await store.loadMessages(channelId) }
      guard mine == generation, !Task.isCancelled else { return }
      let hub = VoiceHub(api: { try store.connection() })
      speakEngine = prefs.engine
      let speaker = CallEngines.speaker(engine: speakEngine, voice: voice, seed: agent.handle, hub: hub)
      bubbleSpeaker = speaker as? BubbleSpeaker; cloudSpeaker = speaker as? CloudSpeaker
      deviceSpeaker = (bubbleSpeaker?.other ?? speaker) as? DeviceSpeaker
      let call = VoiceCallSession(
        agentId: agentId, channelId: channelId, cloudListening: prefs.listen == "openai",
        listener: { CallEngines.listener(engine: prefs.listen, callbacks: $0, hub: hub) },
        speaker: speaker,
        send: { text in try await store.sendVoiceMessage(text, in: channelId) },
        messages: { store.messages[channelId] ?? [] },
        refresh: { try? await store.loadMessages(channelId) }, questions: questions(store))
      if Task.isCancelled { call.stop(); return }
      adopt(call, store: store)
      engine = CallEngines.engineLabel(prefs)
      if store.connected { await call.start() } else { call.disconnect() }
    } catch { loadError = error.localizedDescription }
  }

  /** the session this call speaks through; it hears the agent's run as it happens. `speaks`: what makes its voice, when it isn't known yet */
  func adopt(_ made: VoiceCallSession, speaks: String? = nil, store: Store) {
    session = made
    if let speaks { speakEngine = speaks }
    store.onCallRunEvent = { [weak made] in made?.event($0) }
  }

  func retry(store: Store) {
    if let session { Task { await session.resume() } } else { Task { await begin(store: store) } }
  }

  private func stopSession() {
    session?.stop(); session = nil
  }

  /** hang up: stop everything and let the chat drop the call */
  func end(store: Store) {
    generation += 1
    stopSession()
    store.onCallRunEvent = nil
    BubbleVoice.onCall = false
    CallAudio.deactivate()
    UIApplication.shared.isIdleTimerDisabled = false
  }

  func hangUp(store: Store) {
    if store.call === self { store.endCall() } else { end(store: store) }
  }

  // MARK: settings

  /** this agent's voices for the engine the call speaks with, Automatic first */
  func voiceChoices() -> [VoiceChoice] {
    let all = DeviceVoices.installed()
    let language = CallPrefs.callLanguage
    return AgentVoices.choices(engine: speakEngine, agent: agent, selected: voice[speakEngine] ?? "", recommended: AgentVoices.recommend(all, language: language), all: all,
                               language: { Locale.current.localizedString(forIdentifier: $0) ?? $0 })
  }

  var voiceName: String {
    let id = voice[speakEngine] ?? ""
    return id.isEmpty ? "Automatic" : voiceChoices().first { $0.id == id }?.label ?? "Saved voice"
  }

  /** the few voices offered on the call itself, the one it speaks with among them */
  func offeredVoices() -> (now: String, list: [VoiceChoice]) {
    let saved = voice[speakEngine] ?? ""
    let few = 4
    if speakEngine == "device" {
      let (now, list) = AgentVoices.offered(DeviceVoices.installed(), language: CallPrefs.callLanguage, seed: agent.handle, saved: saved, count: few)
      return (now, list.map { VoiceChoice(id: $0.id, label: $0.name.replacingOccurrences(of: "\\s*\\(.*$", with: "", options: .regularExpression)) })
    }
    let all = switch speakEngine {
    case "bubble": AgentVoices.bubble.map { VoiceChoice(id: $0.id, label: $0.name) }
    case "openai": AgentVoices.openai.map { VoiceChoice(id: $0, label: $0.prefix(1).uppercased() + $0.dropFirst()) }
    default: AgentVoices.elevenlabs.map { VoiceChoice(id: $0.id, label: $0.name) }
    }
    let now = speakEngine == "bubble" ? AgentVoices.bubbleVoice(voice, handle: agent.handle) : saved.isEmpty ? all[AgentVoices.index(agent.handle, count: all.count)].id : saved
    let first = Array(all.prefix(few))
    return (now, first.contains { $0.id == now } ? first : [all.first { $0.id == now } ?? VoiceChoice(id: now, label: "Saved voice")] + first.prefix(few - 1))
  }

  /** change the agent's voice: heard at once, and saved on the agent */
  func chooseVoice(_ id: String, store: Store) {
    var next = voice
    guard id != voice[speakEngine] ?? "" else { return }
    // the hub keeps the Bubble voice it has unless it's told otherwise
    next[speakEngine] = id.isEmpty && speakEngine != "bubble" ? nil : id
    let before = voice, agent = agent
    speak(in: next)
    voiceError = ""
    Task {
      do { try await store.saveVoice(next, for: agent) }
      catch {
        guard voice == next else { return }
        speak(in: before)
        voiceError = "Couldn't save the voice. Try again."
      }
    }
  }

  /** talk in this voice from now on */
  func speak(in next: AgentVoice) {
    guard next != voice else { return }
    let heard = next[speakEngine] != voice[speakEngine]
    voice = next
    deviceSpeaker?.preferred = voice.device
    bubbleSpeaker?.voice = AgentVoices.bubbleVoice(voice, handle: agent.handle)
    if let cloudSpeaker {
      let provider = speakEngine
      cloudSpeaker.voice = voice[provider] ?? (provider == "openai" ? VoiceText.openaiVoices[VoiceText.voiceIndex(agent.handle, VoiceText.openaiVoices.count)] : VoiceText.elevenVoices[VoiceText.voiceIndex(agent.handle, VoiceText.elevenVoices.count)])
    }
    if heard { session?.voiceChanged() }
  }
}

/**
 * Keeps the call going wherever you are in the app: new messages, the connection, the app going away,
 * phone calls, and putting the full screen up or down.
 */
struct CallLifecycle: ViewModifier {
  @Environment(Store.self) private var store
  @Environment(\.scenePhase) private var scenePhase
  private var call: CallController? { store.call }

  func body(content: Content) -> some View {
    content
      .onChange(of: call.map { $0.expanded }, initial: true) { _, expanded in
        if expanded == true, let call { CallWindow.show(call, store: store) }
      }
      // a tapped notification or widget goes somewhere: get out of its way
      .onChange(of: store.route) { _, route in if route != nil { call?.expanded = false } }
      // the agent was removed while you were talking
      .onChange(of: store.agents.map(\.id)) { _, ids in
        if let call, !ids.isEmpty, !ids.contains(call.agent.id) { store.endCall() }
      }
      .onChange(of: call.flatMap { store.messages[$0.channel.id] }) { call?.session?.sync() }
      .onChange(of: store.connected) { _, connected in
        guard let session = call?.session else { return }
        if !connected { session.disconnect() } else { Task { await session.resume() } }
      }
      .onChange(of: scenePhase) { _, phase in
        // the system stops the microphone while Bubble AI is in the background; pick the call back up on return
        guard phase == .active, let session = call?.session, !session.state.ready, session.state.startedAt != nil, session.state.error.isEmpty, store.connected else { return }
        Task { await session.resume() }
      }
      .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification).receive(on: DispatchQueue.main)) { note in
        guard let session = call?.session, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, let kind = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        if kind == .began { session.pauseForInterruption() }
        else if store.connected {
          let options = AVAudioSession.InterruptionOptions(rawValue: (note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt) ?? 0)
          if options.contains(.shouldResume) { Task { await session.resume() } }
        }
      }
      .onChange(of: call == nil) { _, none in UIApplication.shared.isIdleTimerDisabled = !none }
  }
}

extension View {
  func callLifecycle() -> some View { modifier(CallLifecycle()) }
}

// MARK: the full screen

/**
 * On a call (board VoicePhone): the agent's bubble with two rings that swell with whoever is talking,
 * your words small and its words large, what it's getting done, and Mute, Type and End.
 */
struct CallScreen: View {
  /** what's written on the red End button */
  static let endInk = Color(light: 0xFFFFFF, dark: 0x230805)
  @Environment(Store.self) private var store
  var call: CallController
  @AppStorage(CallPrefs.speedKey, store: WispPreferences.standard) private var speed = 1.0
  @AppStorage(CallPrefs.languageKey, store: WispPreferences.standard) private var language = ""
  @AppStorage(CallPrefs.activityKey, store: WispPreferences.standard) private var showActivity = true
  @ReduceMotion private var reduceMotion
  @State private var typing: Bool
  @State private var picking: Bool
  @State private var allVoices = false
  /** as they were when the row opened, so a voice doesn't move when it's pressed */
  @State private var offered: [VoiceChoice] = []
  @State private var draft = ""
  /** when it was begun: a "yes" typed before a question came up isn't for that one */
  @State private var draftBegan = Date()
  @State private var drag: CGFloat = 0
  @FocusState private var focused: Bool

  init(call: CallController, typing: Bool = false, picking: Bool = false) {
    self.call = call
    _typing = State(initialValue: typing)
    _picking = State(initialValue: picking)
  }

  private var live: Agent { store.agent(call.agent.id) ?? call.agent }
  private var state: CallState { call.state }
  private var facts: CallFacts { CallFacts(state: state, offline: live.status == .offline, connected: store.connected, showActivity: showActivity) }
  private var question: Approval? { call.question(store) }
  private var steps: [CallStep] { showActivity ? Array(state.steps.suffix(3)) : [] }

  var body: some View {
    let facts = facts
    NavigationStack {
      GeometryReader { g in
        VStack(spacing: 0) {
          header(facts)
          // a lot to show: its bubble gives way first; large text or a small phone: the middle scrolls, the buttons stay put
          ViewThatFits(in: .vertical) {
            middle(facts, height: g.size.height).frame(maxHeight: .infinity)
            middle(facts, height: g.size.height, small: true).frame(maxHeight: .infinity)
            ScrollView { middle(facts, height: g.size.height).padding(.vertical, 12).frame(maxWidth: .infinity) }
              .defaultScrollAnchor(.bottom)
          }
          if let question { CallQuestionCard(call: call, question: question, covered: call.settingsOpen || allVoices) }
          if typing { typeRow(facts) } else {
            if picking { voiceRow }
            controls(facts)
          }
        }
        // on the content itself: a drag on the navigation stack around it never arrives
        .contentShape(Rectangle())
        .gesture(swipeDown)
      }
      .background(Palette.ground.ignoresSafeArea())
      .toolbar(.hidden, for: .navigationBar)
    }
    .offset(y: drag)
    .background {
      // Escape on a keyboard shrinks it, like the chevron
      Button("Shrink call", action: shrink).keyboardShortcut(.cancelAction).opacity(0).accessibilityHidden(true)
    }
    .accessibilityAction(.escape, shrink)
    .sheet(isPresented: Binding(get: { call.settingsOpen }, set: { call.settingsOpen = $0 })) { settingsSheet }
    .sheet(isPresented: $allVoices) { AgentVoiceSheet(agent: live) }
    // picked in the full list
    .onChange(of: live.settings?.voice) { _, saved in if let saved { call.speak(in: saved) } }
    .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
  }

  /** pulled down far enough, it shrinks to the bar; otherwise it springs back */
  private var swipeDown: some Gesture {
    DragGesture(minimumDistance: 24, coordinateSpace: .global)
      .onChanged { if !reduceMotion && $0.translation.height > 0 && $0.translation.height > abs($0.translation.width) { drag = $0.translation.height } }
      .onEnded {
        if $0.translation.height > 120 && $0.translation.height > abs($0.translation.width) { shrink() }
        else { withAnimation(Motion.pick(Motion.soft, reduceMotion)) { drag = 0 } }
      }
  }

  private func shrink() {
    focused = false
    call.expanded = false
  }

  // MARK: parts

  private func header(_ facts: CallFacts) -> some View {
    HStack(spacing: 8) {
      CircleButton(symbol: "chevron.down", label: "Keep talking, go back", id: "call-shrink", action: shrink)
      VStack(spacing: 1) {
        Text(live.name).font(.system(.title3, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
          .accessibilityAddTraits(.isHeader)
        subtitle(facts).font(.system(.subheadline).monospacedDigit()).lineLimit(1).minimumScaleFactor(0.8)
      }
      .frame(maxWidth: .infinity)
      CircleButton(symbol: "gearshape", label: "Call settings", id: "call-settings") { call.settingsOpen = true }
    }
    .padding(.horizontal, 16).padding(.top, 8)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  @ViewBuilder private func subtitle(_ facts: CallFacts) -> some View {
    if facts.offline { Text("Asleep").foregroundStyle(Palette.muted) }
    else if facts.micTrouble || facts.failed { Text(facts.label).foregroundStyle(facts.micTrouble ? Palette.statusNeedsText : Palette.red) }
    else if let started = state.startedAt {
      TimelineView(.periodic(from: .now, by: 1)) { context in
        let seconds = max(0, Int(context.date.timeIntervalSince(started)))
        let extra = facts.paused || state.muted || !state.error.isEmpty ? " · \(facts.label)" : ""
        Text(CallFacts.clock(seconds) + extra).accessibilityLabel("Call duration \(CallFacts.spokenDuration(seconds))\(extra)")
      }
      .foregroundStyle(Palette.muted)
    } else { Text(facts.label).foregroundStyle(Palette.muted) }
  }

  private func middle(_ facts: CallFacts, height: CGFloat, small: Bool = false) -> some View {
    let problem = facts.micTrouble || facts.failed
    var size = min(164, max(88, height * 0.2))
    // the voices and a question take two lines, which a small phone hasn't got to spare
    if small || typing || problem || ((picking || question != nil) && height < 700) { size = min(size, 96) }
    return VStack(spacing: typing ? 12 : 20) {
      CallBubble(agent: live, state: state, facts: facts, size: size)
      if facts.offline {
        Text("\(live.name) is asleep. Wake their computer to talk.").font(.system(.subheadline)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
      } else if facts.micTrouble {
        micCard
      } else if facts.failed {
        failedCard
      } else {
        captions(facts)
        if facts.paused {
          VStack(spacing: 12) {
            pill("Resume", primary: true, id: "call-resume") { call.retry(store: store) }.frame(maxWidth: 220)
            Text("The call is on hold. \(live.name) keeps working and its full reply will be waiting in chat.").font(.system(.footnote)).foregroundStyle(Palette.faint).multilineTextAlignment(.center)
          }
        }
        if !steps.isEmpty { CallStepsCard(name: live.name, steps: steps) }
        if !state.error.isEmpty { Text(state.error).font(.system(.footnote)).foregroundStyle(Palette.red).multilineTextAlignment(.center) }
        if state.longWork { Text("Feel free to hang up. Watch for the done glow or a notification.").font(.system(.footnote)).foregroundStyle(Palette.faint).multilineTextAlignment(.center) }
      }
    }
    .padding(.horizontal, 22)
  }

  /** your words small, its words large */
  private func captions(_ facts: CallFacts) -> some View {
    VStack(spacing: 10) {
      if !state.userCaption.isEmpty {
        Text("“\(state.userCaption)”").font(.system(.subheadline)).foregroundStyle(Palette.faint).lineLimit(3).truncationMode(.head)
      }
      if !state.agentCaption.isEmpty {
        Text(state.agentCaption).font(.system(captionStyle(state.agentCaption), weight: .semibold)).foregroundStyle(Palette.text)
      } else if facts.phase == .thinking || facts.phase == .working {
        Text("Thinking…").font(.system(.title3)).foregroundStyle(Palette.muted)
      } else if state.userCaption.isEmpty && !facts.paused {
        Text(facts.label).font(.system(.title3)).foregroundStyle(Palette.muted)
      }
    }
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.updatesFrequently)
  }

  private func captionStyle(_ text: String) -> Font.TextStyle { text.count > 220 ? .body : text.count > 90 ? .title3 : .title2 }

  private var micCard: some View {
    card {
      HStack(spacing: 12) {
        Image(systemName: "mic.slash").font(.system(size: 18)).foregroundStyle(Palette.statusNeedsText).accessibilityHidden(true)
        Text("A little help with the microphone?").font(.system(.headline)).foregroundStyle(Palette.text)
      }
      Text("Bubble AI needs your microphone to hear you. Turn it on in Settings, then come back. \(live.name) will still answer in chat.").font(.system(.subheadline)).foregroundStyle(Palette.muted)
      if let url = URL(string: UIApplication.openSettingsURLString) {
        pill("Open Settings", primary: true, id: "call-open-settings") { UIApplication.shared.open(url) }
      }
      pill("Keep chatting by text", id: "call-keep-text", action: shrink)
    }
  }

  private var failedCard: some View {
    card {
      if !state.error.isEmpty { Text(state.error).font(.system(.footnote)).foregroundStyle(Palette.red) }
      Text("Check that your Bubble AI is reachable and that the voice you picked has its key. The conversation is still here in chat.").font(.system(.subheadline)).foregroundStyle(Palette.muted)
      if store.connected { pill("Try again", primary: true, id: "call-retry") { call.retry(store: store) } }
      NavigationLink { VoiceSettingsView() } label: {
        HStack(spacing: 8) { Text("Voice settings"); Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint) }
          .font(.system(.subheadline, weight: .semibold)).foregroundStyle(Palette.text).frame(maxWidth: .infinity).frame(minHeight: 48).glassPill()
      }.buttonStyle(.plain).accessibilityIdentifier("call-voice-settings")
    }
  }

  private func card<C: View>(@ViewBuilder _ content: () -> C) -> some View {
    VStack(alignment: .leading, spacing: 12, content: content)
      .padding(18).frame(maxWidth: .infinity, alignment: .leading)
      .background(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).fill(Palette.card))
      .fixedSize(horizontal: false, vertical: true)
  }

  private func pill(_ title: String, primary: Bool = false, id: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).font(.system(.subheadline, weight: .semibold))
        .foregroundStyle(primary ? Palette.ground : Palette.text)
        .frame(maxWidth: .infinity).frame(minHeight: 48)
        .background { if primary { Capsule().fill(Palette.text) } else { Capsule().fill(Palette.control) } }
    }.buttonStyle(.plain).accessibilityIdentifier(id)
  }

  private func controls(_ facts: CallFacts) -> some View {
    HStack(alignment: .top, spacing: mayPick ? 12 : 18) {
      control(state.muted ? "mic.slash.fill" : "mic", state.muted ? "Unmute" : "Mute", id: "call-mute",
              name: state.muted ? "Unmute microphone" : "Mute microphone",
              fill: state.muted ? Palette.text : Palette.field, ink: state.muted ? Palette.ground : Palette.text,
              disabled: facts.offline || call.session == nil || (!state.ready && !state.muted)) { Task { await call.session?.mute(!state.muted) } }
      control("keyboard", "Type", id: "call-type", name: "Type a message into the call",
              fill: Palette.field, ink: Palette.text, disabled: facts.offline || !state.ready) {
        typing = true
        focused = true
      }
      if mayPick {
        control("waveform", "Voice", id: "call-voices", name: "Change \(live.name)'s voice",
                fill: picking ? Palette.text : Palette.field, ink: picking ? Palette.ground : Palette.text,
                disabled: facts.offline || call.session == nil) { picking.toggle() }
          .accessibilityAddTraits(picking ? .isSelected : [])
      }
      control("phone.down.fill", "End", id: "call-end", name: "End call", fill: Palette.red, ink: CallScreen.endInk) { call.hangUp(store: store) }
    }
    .padding(.top, 12).padding(.bottom, 12)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }

  /** the same people who can change the agent anywhere else */
  private var mayPick: Bool { AgentHold.canEdit(store, live) }

  /** voices to pick from in the middle of the call: one tap and it talks in it, and keeps it */
  private var voiceRow: some View {
    let (now, list) = call.offeredVoices()
    return VStack(spacing: 8) {
      FlowLayout(spacing: 8, centered: true) {
        ForEach(offered.isEmpty ? list : offered) { v in
          let on = v.id == now
          Button { call.chooseVoice(v.id, store: store) } label: { voicePill(v.label, ink: on ? Palette.ground : Palette.text, fill: on ? Palette.text : Palette.field) }
            .buttonStyle(.press).accessibilityAddTraits(on ? .isSelected : []).accessibilityIdentifier("call-voice-\(v.label.lowercased())")
        }
        Button { allVoices = true } label: { voicePill("More", ink: Palette.muted, fill: .clear) }
          .buttonStyle(.press).accessibilityLabel("More voices").accessibilityIdentifier("call-voice-more")
      }
      .frame(maxWidth: 340)
      if !call.voiceError.isEmpty { Text(call.voiceError).font(.system(.footnote)).foregroundStyle(Palette.red) }
    }
    .padding(.top, 12)
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .accessibilityElement(children: .contain).accessibilityLabel("\(live.name)'s voice")
    .onAppear { offered = list }
    // other voices speak the other language
    .onChange(of: language) { offered = list }
    .onDisappear { offered = [] }
  }

  private func voicePill(_ title: String, ink: Color, fill: Color) -> some View {
    Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(ink).lineLimit(1)
      .padding(.horizontal, 18).frame(height: 44).background(Capsule().fill(fill)).contentShape(Capsule())
  }

  private func control(_ symbol: String, _ title: String, id: String, name: String, fill: Color, ink: Color, disabled: Bool = false, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      VStack(spacing: 8) {
        Image(systemName: symbol).font(.system(size: 22)).foregroundStyle(ink)
          .frame(width: 60, height: 60).background(Circle().fill(fill))
        Text(title).font(.system(.caption, weight: .medium)).foregroundStyle(Palette.muted).lineLimit(1).fixedSize()
      }
      .frame(minWidth: 76)
      .contentShape(Rectangle())
    }
    .buttonStyle(.press).disabled(disabled).opacity(disabled ? 0.4 : 1)
    .accessibilityLabel(name).accessibilityIdentifier(id)
  }

  /** typing into the call: the keyboard comes up over it, and what's sent is answered aloud */
  private func typeRow(_ facts: CallFacts) -> some View {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    let can = state.ready && !facts.offline && !text.isEmpty
    return HStack(spacing: 8) {
      CircleButton(symbol: "keyboard.chevron.compact.down", label: "Close the keyboard", id: "call-type-close") {
        focused = false
        typing = false
      }
      TextField("Message \(live.name)", text: $draft)
        .focused($focused)
        .submitLabel(.send)
        .onSubmit(send)
        .font(.body).foregroundStyle(Palette.text)
        .padding(.horizontal, 16).frame(minHeight: 44)
        .background(Capsule().fill(Palette.control))
        .accessibilityIdentifier("call-type-field")
      Button(action: send) {
        Image(systemName: "arrow.up").font(.system(size: 18, weight: .semibold)).foregroundStyle(Palette.ground)
          .frame(width: 44, height: 44).background(Circle().fill(Palette.text))
      }
      .buttonStyle(.press).disabled(!can).opacity(can ? 1 : 0.4)
      .accessibilityLabel("Send").accessibilityIdentifier("call-type-send")
    }
    .padding(.horizontal, 12).padding(.vertical, 8)
    .onAppear { focused = true }
    .onChange(of: draft) { was, _ in if was.isEmpty { draftBegan = Date() } }
  }

  private func send() {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, state.ready, let session = call.session else { return }
    draft = ""
    focused = true
    Task { [draftBegan] in await session.typed(text, began: draftBegan) }
  }

  private var settingsSheet: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 10) {
        HStack {
          Text("Call settings").font(.system(.headline)).foregroundStyle(Palette.text).accessibilityAddTraits(.isHeader)
          Spacer()
          CircleButton(symbol: "xmark", label: "Close", size: 36, id: "call-settings-close") { call.settingsOpen = false }
        }
        CardGroup {
          Menu {
            Picker("Voice", selection: Binding(get: { call.voice[call.speakEngine] ?? "" }, set: { call.chooseVoice($0, store: store) })) {
              ForEach(call.voiceChoices()) { Text($0.label).tag($0.id) }
            }
          } label: { RowLabel(title: "Voice", value: call.voiceName, chevron: false) }
            .accessibilityIdentifier("call-voice")
          Menu {
            Picker("Speed", selection: $speed) { ForEach(CallPrefs.speeds, id: \.self) { Text(CallPrefs.speedLabel($0)).tag($0) } }
          } label: { RowLabel(title: "Speed", value: CallPrefs.speedLabel(speed), chevron: false) }
            .accessibilityIdentifier("call-speed")
          Menu {
            Picker("Language", selection: $language) { ForEach(CallPrefs.languages, id: \.tag) { Text($0.name).tag($0.tag) } }
          } label: { RowLabel(title: "Language", value: CallPrefs.languages.first { $0.tag == language }?.name ?? "Auto", chevron: false) }
            .accessibilityIdentifier("call-language")
          Button { showActivity.toggle() } label: { RowLabel(title: "Show what it's doing", value: showActivity ? "On" : "Off", chevron: false) }
            .buttonStyle(.plain).accessibilityIdentifier("call-activity")
        }
        if !call.engine.isEmpty { CardCaption("\(call.engine). Full replies stay in chat. Language is used when listening on this phone.") }
      }
      .padding(18)
    }
    .presentationDetents([.medium, .large])
    .presentationBackground(Palette.sheet)
  }
}

/** The agent's bubble, with two soft rings that swell with whoever is talking. */
struct CallBubble: View {
  var agent: Agent
  var state: CallState
  var facts: CallFacts
  var size: CGFloat
  @ReduceMotion private var reduceMotion

  /** the real sound level: the agent's while it speaks, yours while it listens */
  static func level(_ state: CallState) -> Double {
    let level = state.speaking ? state.speechLevel : state.muted || !state.ready ? 0 : state.micLevel
    return min(1, max(0, level))
  }

  private var mood: GhostMood {
    if facts.offline { return .asleep }
    switch facts.phase {
    case .hearing: return .listening
    case .thinking: return .thinking
    case .working: return .working
    default: return .awake
    }
  }

  var body: some View {
    let level = reduceMotion ? 0 : Self.level(state)
    let outer = size * 1.56
    ZStack {
      if !facts.offline {
        Circle().fill(Palette.statusWorkingText.opacity(0.07)).frame(width: outer, height: outer).scaleEffect(1 + level * 0.14)
        Circle().fill(Palette.statusWorkingText.opacity(0.12)).frame(width: outer * 0.72, height: outer * 0.72).scaleEffect(1 + level * 0.18)
      }
      GhostView(look: agent.settings?.appearance, seed: agent.handle, asleep: facts.offline, size: size, mood: mood, interactive: size > 60)
        .scaleEffect(1 + (state.speaking ? level * 0.04 : 0))
        .opacity(facts.paused || facts.failed || facts.micTrouble ? 0.55 : 1)
    }
    .animation(.easeOut(duration: 0.12), value: level)
    .frame(width: outer, height: outer)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(agent.name), \(facts.activity.isEmpty ? facts.label.lowercased() : facts.activity.lowercased())")
  }
}

/** What it's getting done during this call: the last few steps, from the run as it happens. */
struct CallStepsCard: View {
  var name: String
  var steps: [CallStep]
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    VStack(spacing: 0) {
      ForEach(Array(steps.enumerated()), id: \.element.id) { i, step in
        if i > 0 { Rectangle().fill(Palette.separator).frame(height: 1) }
        HStack(spacing: 12) {
          icon(step.state).frame(width: 18).accessibilityHidden(true)
          // with very large text the detail goes under the line, so neither is squeezed
          let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 8))
          layout {
            Text(step.title).font(.system(.subheadline, weight: .medium)).foregroundStyle(Palette.text).lineLimit(3)
            if !type.isAccessibilitySize { Spacer(minLength: 0) }
            if let trailing = step.trailing {
              Text(trailing).font(.system(.footnote)).foregroundStyle(Palette.faint).lineLimit(1)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16).padding(.vertical, 6).frame(minHeight: 46)
        .accessibilityElement(children: .combine)
      }
    }
    .background(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).fill(Palette.card))
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("What \(name) is doing")
  }

  @ViewBuilder private func icon(_ state: CallStep.State) -> some View {
    switch state {
    case .done: Image(systemName: "checkmark").font(.system(size: 14, weight: .semibold)).foregroundStyle(Palette.statusOnline)
    case .failed: Image(systemName: "xmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.red)
    case .running:
      Circle().trim(from: 0, to: 0.72).stroke(Palette.statusWorkingText, style: StrokeStyle(lineWidth: 1.8, lineCap: .round)).frame(width: 14, height: 14)
    }
  }
}

// MARK: the bar

/** The call shrunk to a bar at the top: who, how long, sound, mute and end. Tapping it brings the call back. */
struct CallBar: View {
  static let waves: [CGFloat] = [7, 13, 18, 11, 20, 14, 8]
  @Environment(Store.self) private var store
  var call: CallController
  @AppStorage(CallPrefs.activityKey, store: WispPreferences.standard) private var showActivity = true
  @ReduceMotion private var reduceMotion

  private var live: Agent { store.agent(call.agent.id) ?? call.agent }
  private var state: CallState { call.state }
  private var facts: CallFacts { CallFacts(state: state, offline: live.status == .offline, connected: store.connected, showActivity: showActivity) }

  /** what's wrong or different, said in words; nil: the sound bars */
  static func status(_ facts: CallFacts, muted: Bool, error: Bool) -> String? {
    if facts.offline || facts.micTrouble || facts.failed || facts.paused || error || facts.phase == .connecting { return facts.label }
    return muted ? "Muted" : nil
  }

  var body: some View {
    let facts = facts
    let status = Self.status(facts, muted: state.muted, error: !state.error.isEmpty)
    HStack(spacing: 10) {
      Button { call.expanded = true } label: {
        HStack(spacing: 10) {
          GhostView(look: live.settings?.appearance, seed: live.handle, asleep: facts.offline, size: 40, animate: false)
          Text(live.name).font(.system(.subheadline, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1).layoutPriority(1)
          // something's different: say so in place of the clock and the sound
          if let status {
            Text(status).font(.system(.subheadline)).foregroundStyle(Palette.muted).lineLimit(1).minimumScaleFactor(0.8).layoutPriority(2)
          } else {
            if let started = state.startedAt {
              TimelineView(.periodic(from: .now, by: 1)) { context in
                Text(CallFacts.clock(max(0, Int(context.date.timeIntervalSince(started))))).monospacedDigit()
              }
              .font(.system(.subheadline)).foregroundStyle(Palette.muted).fixedSize()
            }
            waveform
          }
          Spacer(minLength: 0)
        }
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Back to the call with \(live.name), \((facts.activity.isEmpty ? status ?? facts.label : facts.activity).lowercased())")
      .accessibilityIdentifier("call-expand")
      Button { Task { await call.session?.mute(!state.muted) } } label: {
        Image(systemName: state.muted ? "mic.slash.fill" : "mic").font(.system(size: 18))
          .foregroundStyle(state.muted ? Palette.ground : Palette.text)
          .frame(width: 44, height: 44).background(Circle().fill(state.muted ? Palette.text : Palette.field))
      }
      .buttonStyle(.press)
      .disabled(facts.offline || call.session == nil || (!state.ready && !state.muted))
      .opacity(facts.offline || call.session == nil || (!state.ready && !state.muted) ? 0.4 : 1)
      .accessibilityLabel(state.muted ? "Unmute microphone" : "Mute microphone").accessibilityIdentifier("call-bar-mute")
      Button { call.hangUp(store: store) } label: {
        Image(systemName: "phone.down.fill").font(.system(size: 17)).foregroundStyle(CallScreen.endInk)
          .frame(width: 44, height: 44).background(Circle().fill(Palette.red))
      }
      .buttonStyle(.press)
      .accessibilityLabel("End call").accessibilityIdentifier("call-bar-end")
    }
    .padding(.leading, 8).padding(.trailing, 6).frame(height: 56)
    .background(Capsule().fill(Palette.card))
    .overlay(Capsule().strokeBorder(Palette.cardBorder))
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .padding(.horizontal, 12).padding(.vertical, 6)
    .accessibilityElement(children: .contain).accessibilityIdentifier("call-bar")
  }

  private var waveform: some View {
    let level = reduceMotion ? 1 : 0.3 + CallBubble.level(state) * 0.7
    return HStack(spacing: 3) {
      ForEach(Self.waves.indices, id: \.self) { i in
        Capsule().fill(Palette.statusWorkingText).frame(width: 3, height: max(4, Self.waves[i] * level))
      }
    }
    .frame(height: 24)
    .animation(.easeOut(duration: 0.12), value: level)
    .accessibilityHidden(true)
  }
}

/** Where the bar sits above a screen while a call is shrunk. Nothing at all otherwise. */
struct CallBarSlot: View {
  @Environment(Store.self) private var store
  @ReduceMotion private var reduceMotion

  var body: some View {
    VStack(spacing: 0) {
      if let call = store.call, !call.expanded {
        CallBar(call: call).transition(reduceMotion ? .opacity : .move(edge: .top).combined(with: .opacity))
      }
    }
    .animation(Motion.pick(Motion.pop, reduceMotion), value: store.call?.expanded)
  }
}
