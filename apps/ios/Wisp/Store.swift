import Foundation
import Observation
import UIKit
import UserNotifications

/** Everything the app knows about the workspace, kept current by the hub's live events (/ws). */
@MainActor @Observable
final class Store {
  enum Phase: Equatable { case signedOut, loading, ready, failed(String) }

  var phase: Phase = .signedOut
  var api: API?
  var me: User?
  /** only the hub owner can make new workspaces (true on older hubs, which don't say) */
  var hubOwner = true
  var role: String = "member" {
    didSet {
      if !canViewComputers {
        computers = []; screenCodes = [:]
        if case .computer = route { route = nil }
      }
    }
  }
  var canViewComputers: Bool { role != "guest" }
  var workspace: Workspace?
  var channels: [Channel] = []
  var sections: [ChannelSection] = []
  var nodes: [AgentNode] = []
  var teams: [WorkspaceTeam] = []
  var tasks: [WorkTask] = []
  var taskLead: String?
  var taskLeadOverride: String?
  var notes: [MemoryNote] = []
  var profiles: [String: MemoryProfile] = [:]
  var routines: [Routine] = []
  var backgrounds: [String: AgentBackground] = [:]
  var skills: [HelperSkill] = []
  var connectors: [AppConnector] = []
  var sessions: [AccountSession] = []
  var invites: [WorkspaceInvite] = []
  var prefs: Me.Prefs?
  var memoryStorage: MemoryStorage?
  var agentPolicy: AgentPolicy?
  var routinesVersion = 0
  /** bumped when agents' widgets change, for Settings › Widgets */
  var widgetsVersion = 0
  var backgroundVersion = 0
  var allowance: Allowance?
  /** what setup has so far (GET /api/onboarding), for the Inbox's readiness card */
  var onboarding: OnboardingState?
  /** whether this Bubble AI can send a problem to its developer (GET /api/reports); nil until asked */
  var canReport: Bool?
  var changes: [Change]?
  /** computers waiting for an owner to let them join (see Store+Settings) */
  var joinRequests: [JoinRequest] = []
  /** the hub was updated since this app connected to it (see Store+Updates) */
  var hubUpdated = false
  @ObservationIgnored var hubCommit: String?
  /** the optional features this organization has on (all on when the hub doesn't say) */
  var features: Features = .everything {
    // not while setFeatures is still saving: the hub would answer "Apple isn't added" until the change lands
    didSet { if features.apple != oldValue.apple && !savingFeatures { Task { await refreshApple() } } }
  }
  /** setFeatures has shown a change but the hub hasn't saved it yet */
  var savingFeatures = false
  /** Apple's settings, Macs and iPhones (GET /api/apple), added or not */
  var apple: AppleInfo?
  /** bumps when the hub says Apple changed, so icons a Mac just sent are fetched again */
  var appleIconsVersion = 0
  /** every organization you belong to, for the switcher at the top of Chats */
  var orgs: [OrgSummary] = []
  var agentDefaults: AgentDefaults?
  var syncError: String?
  var sessionMessage: String?
  var channelVersion = 0
  /** bumped per channel when one of its requests moves through the team's steps */
  var flowVersions: [String: Int] = [:]
  var memoryVersion = 0
  /** bumps when a file or folder in the Vault changed, here or anywhere else */
  var driveVersion = 0
  /** bumps when a model connection is added, renamed, removed, renewed or reports plan usage */
  var modelsVersion = 0
  var agents: [Agent] = [] {
    didSet { recordCompletions(previous: oldValue) }
  }
  private var completedUntil: [String: Date] = [:]
  var members: [Member] = []
  var computers: [Computer] = [] { didSet { controls.refresh() } }
  /** who gives an agent's computer back, and when (ControlKeeper.swift) */
  @ObservationIgnored lazy var controls = makeControls()
  var approvals: [Approval] = []
  /** what agents are working on: each session, live (AgentSessions.swift) */
  let work = SessionList()
  /** taught tasks: lists, open plans and what's on its way (Store+Taught.swift) */
  let taught = TaughtShelf()
  /** top-level messages per channel, oldest first */
  var messages: [String: [Message]] = [:]
  /** replies per thread root (a reply can be the root of a sub-thread) */
  var threads: [String: [Message]] = [:]
  /** thread roots as loaded with their thread: a sub-thread's root is a reply in another thread */
  var roots: [String: Message] = [:]
  var replyCounts: [String: Int] = [:]
  var noEarlierThreads: Set<String> = []
  private var seenReplies: Set<String> = []
  private var removedReplies: Set<String> = []
  /** discussions shown in the chat, with who has answered this round */
  var discussions: [String: Discussion] = [:]
  /** what each busy agent is doing right now ("Reading the vault…"), from run events */
  var activity: [String: String] = [:]
  /** the channel each working agent is replying in */
  var activityChannel: [String: String] = [:]
  /** the thread it's working in (none at the top of the channel) */
  var activityThread: [String: String] = [:]
  /** the threads above that one, outermost first, so a thread shows who's working in its sub-threads */
  var activityPath: [String: [String]] = [:]
  /** the steps of each working agent's current run, oldest first */
  var activitySteps: [String: [String]] = [:]
  /** the run each working agent is on, so it can be stopped */
  var activityRun: [String: String] = [:]
  var activitySince: [String: Date] = [:]
  /**
   * Each run and where it works (SessionRuns.swift): an agent can have several at once. A chat reads this,
   * which changes only when a run starts, moves or ends.
   */
  var runPlaces: [RunPlace] = []
  /** what each of those runs is doing; nothing draws from it directly */
  @ObservationIgnored var runNow: [String: RunNow] = [:]
  /** installs under way: they go on whatever page the person is on, and asked for again it's the same one */
  @ObservationIgnored var installs: [HarnessInstallKey: Task<String, Error>] = [:]
  /** replies being written right now, by run, until the posted message replaces them */
  var liveRuns: [String: LiveRun] = [:] {
    didSet {
      let slots = LiveSlot.of(liveRuns)
      if slots != liveSlots { liveSlots = slots }
      let looks = LiveRun.looks(liveRuns)
      if looks != liveLooks { liveLooks = looks }
    }
  }
  /**
   * Which runs are writing where, without their words: changes only when a run starts or ends. A chat's
   * list reads this, not liveRuns, so a streamed word redraws the reply being written and not every message.
   */
  private(set) var liveSlots: [LiveSlot] = []
  /** what each agent's bubble shows while its run writes; like liveSlots, no words, so they don't redraw every picture of it */
  private(set) var liveLooks: [LiveLook: BubbleState] = [:]
  /** the message each composer is replying to, by conversation (ComposerDrafts.key) */
  var replying: [String: ReplyTarget] = [:]
  /** what's pointed at and waiting in a message box (PickStore.swift): in memory only */
  let picks = PickStore()
  var connected = false
  /** the channel on screen, so new messages there don't count as unread */
  var openChannel: String?
  /** the last chat opened: its background stays behind the chat list too (round 9, one background) */
  var wallChannel: String?
  /** threads on screen (root → channel), refreshed when the connection comes back */
  var openThreads: [String: String] = [:]
  /** where a tapped notification wants to go; the screen that shows it clears it */
  var route: Route?
  /** whether this hub has an APNs key (push is optional for self-hosters) */
  var pushAvailable = false
  /** why notifications aren't reaching this person's iPhones, in the server's words; older servers don't say */
  var pushProblem: String?
  /** the short "Get a note when…" explanation that comes before the system's notification prompt */
  var showNotificationPrimer = false
  var notificationStatus: UNAuthorizationStatus = .notDetermined
  var pushRegistrationError: String?
  @ObservationIgnored var pushToken: String?
  @ObservationIgnored var pushUploadTask: Task<Void, Never>?

  private var socket: URLSessionWebSocketTask?
  private var socketGeneration = 0
  private var retry = 0
  /**
   * Bumped on every sign-in, sign-out and organization switch, so loads and socket callbacks that
   * started under an old session drop what they got instead of mixing it into the new one.
   */
  private(set) var session = 0
  /** whether this session's socket has been ready before: a later "ready" is a reconnect */
  private var connectedOnce = false

  @ObservationIgnored private let persistToken: (String?) throws -> Void

  init(loadSession: Bool = true, persistToken: @escaping (String?) throws -> Void = { try Session.saveToken($0) }) {
    self.persistToken = persistToken
    #if DEBUG
    if loadSession, let address = envVar("HUB"),
       let hub = URL(string: address), let token = envVar("TOKEN"), !token.isEmpty {
      api = API(base: hub, token: token)
      phase = .loading
      Task { await load() }
      return
    }
    #endif
    if loadSession, let hub = Session.hub, let token = Session.token {
      api = API(base: hub, token: token)
      phase = .loading
      Task { await load() }
    }
  }

  // MARK: signing in and out

  /** A pairing link that opened the app (from the Camera app); the pairing screen picks it up. */
  var pendingPair: PairLink?

  /** Signed in by pairing with Bubble AI on a computer (Settings → Computers → Phone). */
  func adopt(hub: URL, token: String, session: URLSession = .shared) async throws {
    do { try persistToken(token) } catch {
      _ = try? await API(base: hub, token: token, session: session).post("/api/auth/logout", Empty())
      if api != nil { signOut() }
      throw error
    }
    sessionMessage = nil
    disconnect()
    clearData()
    Session.hub = hub
    api = API(base: hub, token: token)
    phase = .loading
    // not tied to the pairing screen's task, which ends as soon as that screen goes away
    Task { await load() }
  }

  func signOut() {
    let old = api
    Task { try? await old?.post("/api/auth/logout", Empty()) }
    try? persistToken(nil)
    disconnect()
    api = nil
    clearData()
    phase = .signedOut
    // the hub forgets this phone's push token along with the sign-in
    updateBadge()
  }

  /** Moves this phone to another organization with a session token scoped to it, then reloads everything. */
  func switchSession(token: String) throws {
    guard let base = api?.base else { return }
    // The hub has revoked the old token; a persistence failure must also leave memory signed out.
    do { try persistToken(token) } catch { signOut(); throw error }
    sessionMessage = nil
    Session.hub = base
    api = API(base: base, token: token)
    disconnect()
    clearData()
    phase = .loading
    Task { await load() }
  }

  /** Closes the live connection and starts a new session: anything still in flight from the old one is dropped. */
  private func disconnect() {
    // the tour's own window sits over everything and takes touches: it can't outlive the session it ran in
    TourRun.shared.stop()
    pushUploadTask?.cancel()
    pushUploadTask = nil
    session += 1
    socketGeneration += 1
    socket?.cancel(with: .goingAway, reason: nil)
    socket = nil
    connected = false
    retry = 0
  }

  /** The current connection, checked again after `work` so a result from before a sign-out or switch is dropped. */
  @discardableResult
  func fetch<T>(_ work: (API) async throws -> T) async throws -> T {
    let api = try connection()
    let gen = session
    do {
      let value = try await work(api)
      guard gen == session else { throw Stale() }
      return value
    } catch {
      guard gen == session else { throw Stale() }
      throw error
    }
  }

  /** The same local cleanup as sign-out, while keeping the saved hub address. */
  func authenticationExpired(generation: Int) {
    guard generation == session else { return }
    signOut()
    sessionMessage = "You were signed out. Scan the code again to come back."
  }

  func recordSyncError(_ error: Error) {
    guard !(error is Stale), !(error is API.AuthenticationExpired), api != nil else { return }
    syncError = error.localizedDescription
  }

  /** What a request from an earlier session ends with: nothing to show, since that session is gone. */
  struct Stale: LocalizedError { var errorDescription: String? { "You signed out." } }

  private func clearData() {
    endCall()
    WidgetSync.shared.signedOut()
    connectedOnce = false
    hubUpdated = false; hubCommit = nil
    me = nil
    workspace = nil
    features = .everything; orgs = []; agentDefaults = nil
    activitySteps = [:]; activityRun = [:]; activitySince = [:]; clearRuns()
    sections = []; nodes = []; teams = []; syncError = nil
    onboarding = nil; allowance = nil; canReport = nil
    tasks = []; notes = []; profiles = [:]; routines = []; backgrounds = [:]
    skills = []; connectors = []; sessions = []; invites = []; prefs = nil
    taskLead = nil; taskLeadOverride = nil; memoryStorage = nil; agentPolicy = nil; apple = nil
    channels = []; agents = []; members = []; computers = []; screenCodes = [:]; approvals = []; work.clear(); Self.forgetFiles()
    messages = [:]; threads = [:]; roots = [:]; replyCounts = [:]; activity = [:]; activityChannel = [:]
    activityThread = [:]; activityPath = [:]; discussions = [:]
    openChannel = nil; openThreads = [:]
    noEarlierThreads = []; seenReplies = []; removedReplies = []
    allowance = nil; changes = nil; joinRequests = []; pushAvailable = false; pushProblem = nil; pushRegistrationError = nil
    route = nil
    picks.clear()
    taught.clear()
  }

  // MARK: loading

  func load() async {
    guard api != nil else { return }
    let gen = session
    do {
      let api = try connection()
      let me: Me = try await api.get("/api/me")
      guard gen == session else { return }
      self.me = me.user
      self.role = me.role ?? "member"
      self.hubOwner = me.hubOwner ?? true
      self.prefs = me.prefs
      self.workspace = me.workspace
      self.features = me.features ?? .everything
      async let ch: [Channel] = api.get("/api/channels")
      async let ag: [Agent] = api.get("/api/agents")
      let (loadedChannels, loadedAgents) = try await (ch, ag)
      guard gen == session else { return }
      channels = loadedChannels
      agents = loadedAgents
      try await refreshManagement()
      guard gen == session else { return }
      phase = .ready
      connect()
      Task { await WidgetSync.shared.signedIn(api: api) }
      Task { await fillTimeZone() }
      await refreshComputers()
      guard gen == session else { return }
      await refreshApprovals()
      guard gen == session else { return }
      await refreshWork()
      guard gen == session else { return }
      await refreshOrgs()
      guard gen == session else { return }
      await setUpPush()
    } catch {
      guard gen == session else { return }
      if phase != .ready { phase = .failed(error.localizedDescription) }
      else { recordSyncError(error) }
    }
  }

  func refreshChannels() async {
    do {
      channels = try await fetch { try await $0.get("/api/channels") }
    } catch is Stale {
    } catch {
      if !Task.isCancelled { recordSyncError(error) }
    }
  }

  func refreshComputers() async {
    guard canViewComputers else { computers = []; return }
    if let list: [Computer] = try? await fetch({ try await $0.get("/api/computers") }), canViewComputers { computers = list }
  }

  func refreshApprovals() async {
    if let list: [Approval] = try? await fetch({ try await $0.get("/api/approvals") }) { approvals = list }
  }

  func loadMessages(_ channelId: String, thread: String? = nil) async throws {
    var q = ["limit": "80"]
    if let thread { q["thread"] = thread }
    let page: MessagePage = try await fetch { try await $0.get("/api/channels/\(channelId)/messages", q) }
    let sorted = page.messages.sorted { $0.createdAt < $1.createdAt }
    if let thread {
      threads[thread] = sorted.filter { $0.id != thread }
      if let root = sorted.first(where: { $0.id == thread }) { roots[thread] = root }
      if sorted.count < 80 { noEarlierThreads.insert(thread) } else { noEarlierThreads.remove(thread) }
      seenReplies.formUnion(sorted.filter { $0.threadId != nil }.map(\.id))
      replyCounts[thread] = max(replyCounts[thread] ?? 0, threads[thread]?.count ?? 0)
    } else {
      messages[channelId] = sorted
    }
    replyCounts.merge(page.replyCounts) { $1 }
  }

  /** A failed request throws; only a successful empty page means history is exhausted. */
  func loadEarlier(_ channelId: String, thread: String? = nil) async throws -> Bool {
    let list = thread.map { threads[$0] ?? [] } ?? (messages[channelId] ?? [])
    guard let first = list.first else {
      if let thread { noEarlierThreads.insert(thread) }
      return false
    }
    var query = ["limit": "60", "before": first.createdAt]
    if let thread { query["thread"] = thread }
    let page: MessagePage = try await fetch { try await $0.get("/api/channels/\(channelId)/messages", query) }
    let current = thread.map { threads[$0] ?? [] } ?? (messages[channelId] ?? [])
    let older = page.messages.filter { m in m.id != thread && !current.contains { $0.id == m.id } }.sorted { $0.createdAt < $1.createdAt }
    if let thread {
      threads[thread] = older + current
      if let root = page.messages.first(where: { $0.id == thread }) { roots[thread] = root }
      seenReplies.formUnion(page.messages.filter { $0.threadId != nil }.map(\.id))
      replyCounts[thread] = max(replyCounts[thread] ?? 0, threads[thread]?.count ?? 0)
      if older.isEmpty { noEarlierThreads.insert(thread) }
    } else {
      messages[channelId] = older + current
    }
    replyCounts.merge(page.replyCounts) { $1 }
    return !older.isEmpty
  }

  /** Fetch a specific approval, including one that has already been decided. */
  func loadApproval(_ id: String) async throws -> Bool {
    do {
      let approval: Approval = try await fetch { try await $0.get("/api/approvals/\(id)") }
      upsert(approval)
      return true
    } catch let error as API.Failure where error.status == 404 {
      return false
    }
  }

  /** Its device is disconnected: the only state a wisp is drawn gray for (paused or idle ones just look sleepy). */
  func isOffline(_ agent: Agent?) -> Bool {
    guard let agent else { return false }
    return agent.status == .offline || computers.first { $0.id == agent.computerId }?.status == "offline"
  }

  /** Offline wins, then approval requests and failures, then current work. */
  func mood(for agent: Agent?) -> GhostMood {
    guard let agent else { return .awake }
    let computer = computers.first { $0.id == agent.computerId }
    if agent.status == .offline || computer?.paused == true || computer?.status == "offline" { return .asleep }
    if approvals.contains(where: { $0.agentId == agent.id && $0.status == "pending" }) { return .waiting }
    if computer?.status == "error" { return .error }
    if agent.status == .busy { return .working }
    if let until = completedUntil[agent.id], until > Date() { return .done }
    return .awake
  }

  private func recordCompletions(previous: [Agent]) {
    // the first one wins: Dictionary(uniqueKeysWithValues:) traps on an id the hub sent twice
    let statuses = Dictionary(previous.map { ($0.id, $0.status) }, uniquingKeysWith: { first, _ in first })
    completedUntil = completedUntil.filter { id, _ in agents.contains { $0.id == id && $0.status == .online } }
    for agent in agents where agent.status == .online && statuses[agent.id] == .busy {
      let until = Date().addingTimeInterval(4)
      completedUntil[agent.id] = until
      Task { [weak self] in
        try? await Task.sleep(for: .seconds(4))
        guard let self, completedUntil[agent.id] == until else { return }
        completedUntil[agent.id] = nil
      }
    }
  }

  /** The hub merges settings, so only send the appearance being edited. */
  func saveLook(_ look: GhostLook, for agent: Agent) async throws {
    struct Settings: Encodable { var appearance: GhostLook }
    struct Body: Encodable { var settings: Settings }
    let updated: Agent = try await fetch { try await $0.send("PATCH", "/api/agents/\(agent.id)", body: Body(settings: Settings(appearance: look.resolved))) }
    if let i = agents.firstIndex(where: { $0.id == updated.id }) { agents[i] = updated }
    else { agents.append(updated) }
  }

  // MARK: actions

  /** `picks`: what was pointed at, whose pictures go up first (Store+Picks.swift). */
  func send(_ text: String, in channelId: String, thread: String? = nil, files: [String] = [], replyTo: String? = nil, picks: [DraftPick] = []) async throws {
    struct Body: Encodable { var body: String; var threadId: String?; var fileIds: [String]; var replyToId: String?; var picks: [ScreenPick]? }
    // its bubble turns to you and gets to work as you send (BubbleMotion.swift)
    func working() {
      if let ch = channels.first(where: { $0.id == channelId }), let agent = dmAgent(ch), agent.status != .offline, thread == nil {
        BubbleDirector.shared.sent(agent: agent.id, channel: channelId, store: self)
      }
    }
    if picks.isEmpty { working() }
    let pointed = try await uploadPicks(picks, channelId: channelId)
    let m: Message
    do {
      m = try await fetch { try await $0.post("/api/channels/\(channelId)/messages", Body(body: text, threadId: thread, fileIds: files, replyToId: replyTo, picks: pointed.isEmpty ? nil : pointed)) }
    } catch {
      takeBack(pointed)
      throw error
    }
    // with pictures to send, only once it's taken: a refused one doesn't set the agent to work
    if !picks.isEmpty { working() }
    insert(m)
    // a new agent's first chat asks about pings itself, after its first answer (FirstChatExtras)
    let firstChat = channels.first { $0.id == channelId }.flatMap(dmAgent).map { FirstChat.isFirstChat($0, channelId: channelId) } ?? false
    if !firstChat { askForNotificationsIfDue() }
  }

  func markRead(_ channelId: String) {
    guard channels.contains(where: { $0.id == channelId }) else { return }
    Task {
      do { try await readChannel(channelId) }
      catch { recordSyncError(error) }
    }
  }

  /** The DM with an agent, made on first use. */
  func dm(with agent: Agent) async throws -> Channel {
    let ch: Channel = try await fetch { try await $0.post("/api/dm/\(agent.id)", Empty()) }
    if !channels.contains(where: { $0.id == ch.id }) { await refreshChannels() }
    return channels.first { $0.id == ch.id } ?? ch
  }

  func decide(_ approval: Approval, approve: Bool, note: String = "", always: Bool? = nil) async throws {
    struct Body: Encodable { var approve: Bool; var note: String; var always: Bool? }
    let a: Approval = try await fetch { try await $0.post("/api/approvals/\(approval.id)/decide", Body(approve: approve, note: note, always: always)) }
    upsert(a)
  }

  /**
   * Codes typed for screens since the app opened, so watching one again doesn't ask again. Only in
   * memory, never saved: the device checks them and Bubble AI keeps none.
   */
  @ObservationIgnored var screenCodes: [String: String] = [:]

  struct LiveView: Decodable { var transport: String; var url: String }

  /**
   * Open a live view: the hub's one-time link, with the screen's code when it has one. The socket
   * keeps what the code opened open until it closes.
   */
  func openView(_ computer: Computer, code: String?, agent: String? = nil) async throws -> (LiveView, URLSessionWebSocketTask) {
    struct Body: Encodable { var code: String?; var agent: String? }
    // one connection for both steps: signing out while this waits mustn't leave the second one without it
    let api = try connection()
    let view: LiveView = try await fetch { try await $0.post("/api/computers/\(computer.id)/view", Body(code: code, agent: agent)) }
    var comps = URLComponents(url: api.base, resolvingAgainstBaseURL: false)!
    comps.scheme = comps.scheme == "https" ? "wss" : "ws"
    guard let base = comps.url, let url = URL(string: view.url, relativeTo: base), ["ws", "wss"].contains(url.absoluteURL.scheme?.lowercased()) else { throw API.Failure(status: 0, message: "The hub sent a live view this app doesn't understand.") }
    let ws = URLSession.shared.webSocketTask(with: url.absoluteURL)
    ws.maximumMessageSize = 16 << 20 // a frame is a whole screenshot
    return (view, ws)
  }

  /** Take control of a computer, or hand it back. `agent`: where each agent has a screen of its own, whose. */
  func control(_ computer: Computer, take: Bool, agent: String? = nil, note: String? = nil) async throws {
    try await control(computer, ControlAsk(take: take, agent: agent, note: note))
  }

  func control(_ computer: Computer, _ ask: ControlAsk) async throws {
    let c: Computer = try await fetch { try await $0.post("/api/computers/\(computer.id)/control", ask) }
    upsert(c)
  }

  /** Click, type or press keys on a computer someone has taken control of; `agent`: on that agent's own screen. */
  func act(_ computer: Computer, _ action: [String: AnyEncodable], agent: String? = nil) async throws {
    struct Body: Encodable { var action: [String: AnyEncodable]; var agent: String? }
    try await fetch { try await $0.post("/api/computers/\(computer.id)/act", Body(action: action, agent: agent)) }
  }

  /** The keys that paste on a computer: ⌘V on a Mac's own screen, Ctrl+V everywhere else. */
  func pasteKeys(_ computer: Computer) async -> String {
    guard computer.kind == "device", let nodeId = computer.nodeId else { return "ctrl+v" }
    struct Node: Decodable {
      struct Caps: Decodable { var platform: String }
      var id: String
      var capabilities: Caps?
    }
    let nodes: [Node] = (try? await fetch { try await $0.get("/api/nodes") }) ?? []
    return nodes.first { $0.id == nodeId }?.capabilities?.platform == "darwin" ? "cmd+v" : "ctrl+v"
  }

  /** The text on a computer's clipboard. `agent`: where each agent has a screen of its own, that one's, which has a clipboard of its own too. */
  func clipboard(_ computer: Computer, agent: String? = nil) async throws -> String {
    struct Clip: Decodable { var text: String }
    if let agent {
      struct Body: Encodable { var action = ["action": "clipboard_get"]; var agent: String }
      let c: Clip = try await fetch { try await $0.post("/api/computers/\(computer.id)/act", Body(agent: agent)) }
      return c.text
    }
    let c: Clip = try await fetch { try await $0.get("/api/computers/\(computer.id)/clipboard") }
    return c.text
  }

  func setClipboard(_ computer: Computer, _ text: String, agent: String? = nil) async throws {
    if let agent { return try await act(computer, ["action": AnyEncodable("clipboard_set"), "text": AnyEncodable(text)], agent: agent) }
    struct Body: Encodable { var text: String }
    let _: Data = try await fetch { try await $0.request("PUT", "/api/computers/\(computer.id)/clipboard", body: Body(text: text)) }.0
  }

  func screen(_ computer: Computer, maxAge: Int = 1500, agent: String? = nil) async throws -> Frame {
    var query = ["maxAge": String(maxAge)]
    if let agent { query["agent"] = agent }
    let (data, resp) = try await fetch { [query] in try await $0.request("GET", "/api/computers/\(computer.id)/screen", query: query, body: Optional<Empty>.none) }
    let w = Int(resp.value(forHTTPHeaderField: "x-frame-width") ?? "") ?? 0
    let h = Int(resp.value(forHTTPHeaderField: "x-frame-height") ?? "") ?? 0
    return Frame(image: data, width: w, height: h)
  }

  // MARK: lookups

  func agent(_ id: String) -> Agent? { agents.first { $0.id == id } }
  func name(of actor: Actor) -> String {
    switch actor.kind {
    case .agent: agent(actor.id)?.name ?? "Agent"
    case .user: actor.id == me?.id ? (me?.preferredName ?? me?.name ?? "You") : members.first { $0.id == actor.id }.map { $0.preferredName ?? $0.name } ?? "Someone"
    }
  }

  /** The agent a DM is with (DM channels are named after their members' ids). */
  func dmAgent(_ ch: Channel) -> Agent? {
    guard ch.isDM else { return nil }
    return agents.first { ch.name.contains($0.id) } ?? agents.first { ch.name.localizedCaseInsensitiveContains($0.handle) }
  }

  func title(of ch: Channel) -> String { ch.isDM ? dmAgent(ch)?.name ?? "Direct message" : ch.label }

  var pendingApprovals: [Approval] { approvals.filter { $0.status == "pending" } }
  var unreadTotal: Int { channels.reduce(0) { $0 + $1.badge } }
  /** agents waiting on you: asking for an OK, or for help on their computer */
  var needsYouCount: Int { (role == "guest" ? 0 : pendingApprovals.count) + (canViewComputers ? computers.filter { $0.help != nil }.count : 0) }

  // MARK: live events

  private func connect() {
    guard let api, let token = api.token else { return }
    socketGeneration += 1
    let gen = socketGeneration
    socket?.cancel(with: .goingAway, reason: nil)
    var comps = URLComponents(url: api.base.appending(path: "/ws"), resolvingAgainstBaseURL: false)!
    comps.scheme = api.base.scheme == "https" ? "wss" : "ws"
    let task = URLSession.shared.webSocketTask(with: comps.url!)
    socket = task
    task.resume()
    let hello = String(data: try! JSONSerialization.data(withJSONObject: ["token": token]), encoding: .utf8)!
    task.send(.string(hello)) { _ in }
    receive(task, gen)
  }

  private func receive(_ task: URLSessionWebSocketTask, _ gen: Int) {
    task.receive { [weak self] result in
      Task { @MainActor in
        guard let self, gen == self.socketGeneration else { return }
        switch result {
        case .success(let msg):
          if case .string(let s) = msg { self.handle(Data(s.utf8)) }
          self.receive(task, gen)
        case .failure(let error):
          self.connected = false
          if Self.isSocketAuthenticationFailure(code: task.closeCode.rawValue,
            reason: task.closeReason.map { String(decoding: $0, as: UTF8.self) },
            status: (task.response as? HTTPURLResponse)?.statusCode) || (error as? URLError)?.code == .userAuthenticationRequired {
            self.authenticationExpired(generation: self.session)
          } else {
            self.reconnectLater()
          }
        }
      }
    }
  }

  static func isSocketAuthenticationFailure(code: Int, reason: String?, status: Int?) -> Bool {
    if status == 401 { return true }
    // The hub also uses 4401 for a hello timeout, which can be a temporary connection problem.
    if code == 4401 { return reason != "auth timeout" }
    return code == 1008 && (reason?.lowercased().contains("unauthorized") == true)
  }

  private func reconnectLater() {
    guard api != nil else { return }
    retry += 1
    let delay = min(30.0, pow(1.8, Double(retry)))
    let gen = socketGeneration
    Task {
      try? await Task.sleep(for: .seconds(delay))
      // a sign-out, a switch or a newer connection since then makes this one moot
      if api != nil && !connected && gen == socketGeneration { connect() }
    }
  }

  /** The conversation on screen and its open threads, again: events missed while offline aren't replayed. */
  func refreshOpen() async {
    let gen = session
    if let open = openChannel { try? await loadMessages(open) }
    guard gen == session else { return }
    for (root, channelId) in openThreads {
      guard gen == session else { return }
      try? await loadMessages(channelId, thread: root)
    }
    for d in discussions.values where d.live {
      guard gen == session else { return }
      await loadDiscussion(d.id)
    }
  }

  /** What coming back to the foreground does with the live connection. */
  enum ResumeStep: Equatable {
    /** open a new socket; its "ready" reloads everything missed */
    case reconnect
    /** the socket looks alive: ask it with a ping before trusting it */
    case ping
    /** it answered: keep it, and with it the chat on screen and any reply streaming in */
    case keep
  }

  enum PingResult: Equatable { case pong, failed, timedOut }

  /**
   * Whether the socket survived the trip to the background. A short one (Notification Center,
   * Face ID, a permission prompt) usually leaves it working; only a dead one is replaced, since a
   * new one reloads every list and the open chat. `ping` is nil before the ping is sent.
   */
  static func resumeStep(connected: Bool, socketRunning: Bool, ping: PingResult?) -> ResumeStep {
    guard connected && socketRunning else { return .reconnect }
    guard let ping else { return .ping }
    return ping == .pong ? .keep : .reconnect
  }

  /** how long a ping on resume may take before the socket counts as dead */
  static let resumePingTimeout: Duration = .seconds(4)

  /** Called when the app comes back to the foreground: sockets often don't survive the background. */
  func resume() {
    guard phase == .ready else { return }
    // a new socket's "ready" does the catch-up, so it isn't done twice
    checkSocket()
    Task { await setUpPush() }
    if let api { Task { await WidgetSync.shared.signedIn(api: api) } }
    // Apple settings may have changed while away; a fresh copy also sends the "app opened" location
    if features.apple { Task { await refreshApple() } }
  }

  /** Keeps a socket that still answers a ping; reconnects one that is gone, failed or doesn't answer in time. */
  private func checkSocket() {
    guard let task = socket,
          Self.resumeStep(connected: connected, socketRunning: task.state == .running, ping: nil) == .ping else {
      connect()
      return
    }
    let gen = socketGeneration
    Task {
      let result = await Self.ping(task, timeout: Self.resumePingTimeout)
      // a sign-out, a switch or a newer connection (a failed receive retrying) since then decides instead
      guard gen == socketGeneration, api != nil, phase == .ready else { return }
      if Self.resumeStep(connected: connected, socketRunning: task.state == .running, ping: result) == .reconnect { connect() }
    }
  }

  /** A WebSocket ping that gives up after `timeout`: a socket left over from the background may never answer. */
  private static func ping(_ task: URLSessionWebSocketTask, timeout: Duration) async -> PingResult {
    await withCheckedContinuation { (c: CheckedContinuation<PingResult, Never>) in
      let once = PingOnce(c)
      task.sendPing { error in once.finish(error == nil ? .pong : .failed) }
      Task.detached {
        try? await Task.sleep(for: timeout)
        once.finish(.timedOut)
      }
    }
  }

  /** Events missed while offline aren't replayed. Reload every collection those events maintain. */
  func refreshAfterReconnect() async {
    let gen = session
    // only what isn't empty already: writing [:] over [:] still redraws everything that reads it (see Store.note)
    if !activity.isEmpty { activity = [:] }
    if !activityChannel.isEmpty { activityChannel = [:] }
    if !activityThread.isEmpty { activityThread = [:] }
    if !activityPath.isEmpty { activityPath = [:] }
    if !activitySteps.isEmpty { activitySteps = [:] }
    if !activityRun.isEmpty { activityRun = [:] }
    if !activitySince.isEmpty { activitySince = [:] }
    clearRuns()
    func refresh(_ work: () async throws -> Void) async {
      guard gen == session else { return }
      do { try await work() }
      catch is Stale {}
      catch { if gen == session { recordSyncError(error) } }
    }
    await refresh {
      let me: Me = try await fetch { try await $0.get("/api/me") }
      self.me = me.user
      prefs = me.prefs
      role = me.role ?? "member"
      hubOwner = me.hubOwner ?? true
      features = me.features ?? .everything
      syncError = nil
    }
    await refresh { try await refreshAgents() }
    await refresh { try await refreshManagement() }
    await refresh { await refreshChannels() }
    await refresh { await refreshOpen() }
    await refresh { await refreshComputers() }
    await refresh { await refreshApprovals() }
    await refresh { await refreshWork() }
    await refresh { try await refreshTaskLead() }
    await refresh { try await refreshTasks() }
    await refresh { try await refreshRoutines() }
    await refresh { try await refreshNotes() }
    await refresh { try await refreshChanges() }
    await refresh { if allowance != nil { try await refreshAllowance() } }
    for id in Array(backgrounds.keys) { await refresh { try await refreshBackground(id) } }
    for user in Array(profiles.keys) { await refresh { try await refreshProfile(user) } }
    await refresh { await refreshOrgs() }
    guard gen == session else { return }
    channelVersion += 1
    memoryVersion += 1
    routinesVersion += 1
    widgetsVersion += 1
    backgroundVersion += 1
  }

  private struct Envelope: Decodable { var type: String }
  private struct MessageEvent: Decodable { var message: Message }
  private struct MessageRemovedEvent: Decodable { var messageId: String; var channelId: String; var threadId: String? }
  private struct DiscussionEvent: Decodable { struct D: Decodable { var id: String }; var discussion: D }
  private struct StatusEvent: Decodable { var agentId: String; var status: Agent.Status }
  private struct ReadEvent: Decodable { var channelId: String; var lastReadAt: String }
  private struct RunEvent: Decodable {
    struct E: Decodable {
      var type: String; var text: String?; var name: String?; var message: String?
      /** the file a tool works on, when its input names one */
      var file: String?
      private enum Keys: String, CodingKey { case type, text, name, message, input }
      private struct Input: Decodable { var file_path: String?; var path: String?; var query: String? }
      /** what a search was for, when its input says */
      var query: String?
      init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        type = try c.decode(String.self, forKey: .type)
        text = try? c.decode(String.self, forKey: .text)
        name = try? c.decode(String.self, forKey: .name)
        message = try? c.decode(String.self, forKey: .message)
        let input = try? c.decode(Input.self, forKey: .input)
        file = input?.file_path ?? input?.path
        query = input?.query
      }
    }
    var runId: String?
    var agentId: String
    var channelId: String
    /** where it works: the thread (none at the top of the channel) and the threads above it, outermost first */
    var threadId: String?
    var threadPath: [String]?
    var event: E
  }
  private struct SessionEvent: Decodable { struct S: Decodable { var runId: String; var state: String }; var session: S? }
  private struct FeaturesEvent: Decodable { var features: Features }
  private struct ReactionsEvent: Decodable { var messageId: String; var channelId: String; var threadId: String?; var reactions: [Reaction] }
  private struct ComputerEvent: Decodable { var computer: Computer }
  private struct RemovedEvent: Decodable { var computerId: String }
  private struct ApprovalEvent: Decodable { var approval: Approval }

  /** Set by an open voice call so it sees the agent's run as it happens. */
  @ObservationIgnored var onCallRunEvent: ((CallRunEvent) -> Void)?

  // MARK: the call

  /** the voice call in progress: held here, so it goes with you anywhere in the app */
  private(set) var call: CallController?

  func startCall(agent: Agent, channel: Channel) {
    guard call == nil else { return }
    let started = CallController(agent: agent, channel: channel)
    call = started
    Task { await started.begin(store: self) }
  }

  #if DEBUG
  /** tests draw the bar around a call they made with a pretend microphone */
  func startCallForTests(_ made: CallController) { call = made }
  #endif

  func endCall() {
    guard let ended = call else { return }
    call = nil
    ended.end(store: self)
  }

  /**
   * Set what's known about an agent's work, only when it changed. A run event comes with every few words of a
   * reply, and writing the same value back still tells SwiftUI it changed: the open chat reads these, so each
   * chunk redrew its whole message list.
   */
  func note<V: Equatable>(_ values: ReferenceWritableKeyPath<Store, [String: V]>, _ agentId: String, _ value: V?) {
    if self[keyPath: values][agentId] != value { self[keyPath: values][agentId] = value }
  }

  func handle(_ data: Data) {
    guard let env = try? Wire.decoder.decode(Envelope.self, from: data) else { return }
    let d = Wire.decoder
    if env.type.hasPrefix("session_"), work.handle(env.type, data) {
      if env.type == "session_changed", let e = try? d.decode(SessionEvent.self, from: data), let s = e.session {
        // paused, stopped or done: that run shows nowhere any more, whatever else its agent is on
        // (waiting on you is not over: its run is still there)
        if ["paused", "done", "failed", "stopped"].contains(s.state) { endRun(s.runId) }
      }
      WidgetSync.shared.changed()
      return
    }
    // what widgets show: agents' states, what's waiting on you and custom widgets
    if ["message", "approval", "agent_status", "session_changed", "session_removed", "widgets_changed", "computer", "computer_removed", "agents_changed"].contains(env.type) { WidgetSync.shared.changed() }
    switch env.type {
    case "ready":
      connected = true
      retry = 0
      liveRuns = [:]
      clearRuns()
      // the first connect follows a full load; only a reconnect has events to catch up on
      if connectedOnce { Task { await refreshAfterReconnect(); await checkHubUpdated() }; taughtReconnected() }
      else {
        connectedOnce = true
        Task {
          await checkHubUpdated()
          do { try await refreshAgents(); try await refreshManagement() } catch { recordSyncError(error) }
          await refreshChannels()
          await refreshOpen()
          await refreshWork()
        }
      }
    case "message":
      guard let e = try? d.decode(MessageEvent.self, from: data) else { return }
      insert(e.message)
      // bubbles react: its reply landed (or it messaged you), or you sent from another device
      // a session's own words stay in the session: the chat's bubble doesn't act them out
      let onChat = showsOnChat(e.message.channelId, thread: e.message.threadId)
      if e.message.author.kind == .agent {
        if onChat { BubbleDirector.shared.landed(agent: e.message.author.id, channel: e.message.channelId, inFront: openChannel == e.message.channelId, store: self) }
      } else if onChat, e.message.author == Actor(kind: .user, id: me?.id ?? ""), let ch = channels.first(where: { $0.id == e.message.channelId }), let agent = dmAgent(ch), agent.status != .offline {
        BubbleDirector.shared.sent(agent: agent.id, channel: ch.id, store: self)
      }
      if e.message.author.kind == .agent {
        clearLive(agent: e.message.author.id, channel: e.message.channelId, thread: e.message.threadId)
        leftRun(agent: e.message.author.id, channel: e.message.channelId, thread: e.message.threadId)
      }
      let mine = e.message.author == Actor(kind: .user, id: me?.id ?? "") || e.message.author.id == "system"
      if !mine, let i = channels.firstIndex(where: { $0.id == e.message.channelId }) {
        if openChannel == e.message.channelId { markRead(e.message.channelId) } else if e.message.threadId == nil && !channels[i].isMuted { channels[i].unread = (channels[i].unread ?? 0) + 1 }
      } else if !channels.contains(where: { $0.id == e.message.channelId }) {
        Task { await refreshChannels() }
      }
    case "message_updated":
      guard let e = try? d.decode(MessageEvent.self, from: data) else { return }
      replace(e.message)
    case "message_removed":
      guard let e = try? d.decode(MessageRemovedEvent.self, from: data) else { return }
      remove(e.messageId, channel: e.channelId, thread: e.threadId)
    case "discussion":
      // the event has the discussion; who has answered comes with a fetch
      guard let e = try? d.decode(DiscussionEvent.self, from: data), discussions[e.discussion.id] != nil else { return }
      Task { await loadDiscussion(e.discussion.id) }
    case "read":
      // read on another screen (the web app, another phone): not unread here either
      guard let e = try? d.decode(ReadEvent.self, from: data), let i = channels.firstIndex(where: { $0.id == e.channelId }) else { return }
      if (channels[i].lastReadAt ?? "") < e.lastReadAt {
        channels[i].unread = 0
        channels[i].lastReadAt = e.lastReadAt
      }
    case "agent_status":
      guard let e = try? d.decode(StatusEvent.self, from: data) else { return }
      guard let i = agents.firstIndex(where: { $0.id == e.agentId }) else {
        Task { do { try await refreshAgents() } catch { recordSyncError(error) } }
        return
      }
      agents[i].status = e.status
      if e.status != .busy {
        clearLive(agent: e.agentId)
        endRuns(agent: e.agentId)
      } else if activitySince[e.agentId] == nil {
        activitySince[e.agentId] = Date()
      }
    case "run_event":
      guard let e = try? d.decode(RunEvent.self, from: data) else { return }
      onCallRunEvent?(CallRunEvent(runId: e.runId, agentId: e.agentId, channelId: e.channelId, threadId: e.threadId, type: e.event.type, text: e.event.text, tool: e.event.name, file: e.event.file, detail: e.event.query.map { String($0.prefix(60)) }))
      // an event without a run id is that place's one run
      let run = e.runId ?? "\(e.agentId)/\(e.channelId)/\(e.threadId ?? "")"
      // a new run here: its bubble gets to work if it isn't already
      if trackRun(RunPlace(runId: run, agentId: e.agentId, channelId: e.channelId, threadId: e.threadId, path: e.threadPath ?? [])),
         showsOnChat(e.channelId, thread: e.threadId) {
        BubbleDirector.shared.runSeen(agent: e.agentId, channel: e.channelId, store: self)
      }
      if let id = e.runId {
        applyLive(runId: id, agentId: e.agentId, channelId: e.channelId, threadId: e.threadId, type: e.event.type, text: e.event.text ?? e.event.message, tool: e.event.name, file: e.event.file)
      }
      switch e.event.type {
      case "status":
        noteRun(run, activity: e.event.text, step: e.event.text == "started" ? nil : e.event.text)
      case "tool_call":
        let line = CallActivity.line(tool: e.event.name ?? "", file: e.event.file)
        noteRun(run, activity: line, step: line)
      case "text": noteRun(run, activity: "Writing…", step: nil)
      default: break
      }
      projectRun(e.agentId)
    case "features":
      if let e = try? d.decode(FeaturesEvent.self, from: data) { features = e.features }
    case "reactions":
      guard let e = try? d.decode(ReactionsEvent.self, from: data) else { return }
      update(e.messageId, channel: e.channelId, thread: e.threadId) { $0.reactions = e.reactions }
    case "channels_changed":
      channelVersion += 1
      Task { await refreshChannels() }
      // a channel's team may have changed, and with it the automatic lead
      Task { try? await refreshTeams(); try? await refreshTaskLead() }
    case "sections_changed":
      Task { do { try await refreshSections() } catch { recordSyncError(error) } }
    case "agent_created", "agent_updated", "agent_removed", "agents_changed":
      Task { do { try await refreshAgents() } catch { recordSyncError(error) } }
      // someone gave an agent full access at a computer, or took it back: the computer says which agents have it
      if env.type == "agents_changed" { Task { try? await refreshNodes() } }
    case "lead_changed":
      Task { do { try await refreshTaskLead() } catch { recordSyncError(error) } }
    case "prefs_changed":
      // your own prefs changed on the hub (it pins your first agent for you, round 16)
      Task {
        if let me: Me = try? await fetch({ try await $0.get("/api/me") }) { prefs = me.prefs }
      }
    case "tasks_changed":
      Task { do { try await refreshTasks() } catch { recordSyncError(error) } }
    case "flows_changed":
      if let event = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let id = event["channelId"] as? String {
        flowVersions[id, default: 0] += 1
      }
    case "routines_changed":
      routinesVersion += 1
      taughtChanged(nil)
      Task { do { try await refreshRoutines() } catch { recordSyncError(error) } }
    case "background_changed":
      backgroundVersion += 1
      if let event = try? JSONSerialization.jsonObject(with: data) as? [String: String], let id = event["agentId"], backgrounds[id] != nil {
        Task { do { try await refreshBackground(id) } catch { recordSyncError(error) } }
      }
      if allowance != nil { Task { try? await refreshAllowance() } }
    case "join_request", "join_request_done":
      handleJoinEvent(env.type, data)
    case "apple_changed":
      AppleIconCache.shared.retryMisses()
      appleIconsVersion += 1
      Task { await refreshApple() }
    case "changes_changed":
      Task { try? await refreshChanges() }
    case "taught_changed":
      if let e = try? d.decode(TaughtEvent.self, from: data) { taughtChanged(e.taskId) }
    case "skills_changed":
      SlashMenuModel.forget()
      Task { try? await refreshSkills(); try? await refreshConnectors() }
    case "model_connections_changed":
      modelsVersion += 1
    case "widgets_changed":
      widgetsVersion += 1
    case "drive_changed":
      driveVersion += 1
    case "memory_changed":
      memoryVersion += 1
      Task { do { try await refreshNotes() } catch { recordSyncError(error) } }
    case "computer":
      guard canViewComputers else { return }
      if let e = try? d.decode(ComputerEvent.self, from: data) { upsert(e.computer) }
    case "computer_removed":
      if let e = try? d.decode(RemovedEvent.self, from: data) { computers.removeAll { $0.id == e.computerId } }
    case "approval":
      if let e = try? d.decode(ApprovalEvent.self, from: data) { upsert(e.approval) }
    default:
      break
    }
  }

  private func insert(_ m: Message) {
    // a session's first message is its own thread's root, not a reply to it and not part of the chat
    if m.threadId == m.id { roots[m.id] = m; return }
    if let root = m.threadId {
      let cached = threads[root]?.contains { $0.id == m.id } == true
      let unseen = seenReplies.insert(m.id).inserted && !cached && !removedReplies.contains(m.id)
      if threads[root] != nil && !cached && !removedReplies.contains(m.id) { threads[root]!.append(m) }
      if unseen { replyCounts[root, default: 0] += 1 }
    } else if messages[m.channelId] != nil, !(messages[m.channelId]!.contains { $0.id == m.id }) {
      messages[m.channelId]!.append(m)
    }
  }

  /** An edited message, or a deleted thread root kept (blank) for its replies, wherever it's loaded. */
  func replace(_ m: Message) {
    if let i = messages[m.channelId]?.firstIndex(where: { $0.id == m.id }) { messages[m.channelId]![i] = m }
    if let root = m.threadId, let i = threads[root]?.firstIndex(where: { $0.id == m.id }) { threads[root]![i] = m }
    if roots[m.id] != nil { roots[m.id] = m }
  }

  /** A deleted message, gone from its channel or thread. */
  func remove(_ id: String, channel: String, thread: String?) {
    messages[channel]?.removeAll { $0.id == id }
    if let root = thread, removedReplies.insert(id).inserted {
      threads[root]?.removeAll { $0.id == id }
      if let n = replyCounts[root] { replyCounts[root] = max(0, n - 1) }
    }
    roots[id] = nil
  }

  private func update(_ id: String, channel: String, thread: String?, _ change: (inout Message) -> Void) {
    if let root = thread, let i = threads[root]?.firstIndex(where: { $0.id == id }) { change(&threads[root]![i]) }
    if let i = messages[channel]?.firstIndex(where: { $0.id == id }) { change(&messages[channel]![i]) }
  }

  private func upsert(_ c: Computer) {
    if let i = computers.firstIndex(where: { $0.id == c.id }) { computers[i] = c } else { computers.append(c) }
  }

  private func upsert(_ a: Approval) {
    if let i = approvals.firstIndex(where: { $0.id == a.id }) { approvals[i] = a } else { approvals.insert(a, at: 0) }
  }
}

/** A JSON value for computer actions, whose fields differ by action. */
struct AnyEncodable: Encodable, Sendable {
  let value: any Encodable & Sendable
  init(_ v: any Encodable & Sendable) { value = v }
  func encode(to encoder: Encoder) throws { try value.encode(to: encoder) }
}

/** Finishes a resume ping once: with the pong, its error or the timeout, whichever comes first. */
private final class PingOnce: @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<Store.PingResult, Never>?
  init(_ c: CheckedContinuation<Store.PingResult, Never>) { continuation = c }
  func finish(_ r: Store.PingResult) {
    lock.lock(); let c = continuation; continuation = nil; lock.unlock()
    c?.resume(returning: r)
  }
}
