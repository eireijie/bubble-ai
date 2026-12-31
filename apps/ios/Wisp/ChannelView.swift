import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct ThreadRef: Hashable {
  var channelId: String
  var rootId: String
  /** the thread it was opened from, when it's a sub-thread opened from its parent (so "back up" just goes back) */
  var from: String? = nil
  /** a session picked from its chat's own menu, so going to the chat again just goes back */
  var fromChat = false
}

struct ChannelView: View {
  @Environment(Store.self) private var store
  var channel: Channel
  /** text to start the message with (a request to try a skill) */
  var draft = ""
  @State private var error: String?
  @State private var loadingEarlier = false
  @State private var showDetails = false
  @State private var showTeam = false
  @State private var noEarlier = false
  @State private var flashed: String?
  @State private var attachTrigger = 0
  @State private var tool: ChatTool?
  @State private var searching = false
  /** the message bar has focus: the extras over it step aside, so nothing covers the slash menu or the last message */
  @State private var typing = false
  @State private var jumpTo: String?
  /** where a row of the message box's + menu leads */
  @State private var plus: PlusRows.Destination?
  /** what the agent in a DM runs on: the line over the message box and the ring in the header */
  @State private var run = RunInfo()
  @State private var showRun = false
  /** the first batch of messages has settled: from here a new message animates in */
  @State private var settled = false
  /** scrolled up away from the newest message: the ↓ shows (round 11). Only the button reads it (JumpButton) */
  @State private var scrolled = ScrolledAway()
  /** which of the messages are built into the list */
  @State private var window = MessageWindow()
  @State private var place = PlaceKeeper()
  /** how many times ↓ was tapped: each tap rebuilds the list, which opens at its end (see `jumpToNewest`) */
  @State private var jumps = 0
  /** the newest message the list last went to the end for */
  @State private var followed: String?
  /** keeps the end in view while a reply streams in, throttled (ChatScroll.StreamFollow) */
  @State private var follower = StreamFollower()
  /** the agent's panel (board 10): how far it has slid in, while dragging and once open */
  @State private var drag: CGFloat = 0
  @State private var panelOpen = false
  @State private var sessionsOpen = false
  /** where the sessions menu sends you */
  @State private var goTo: SessionPlace?
  @Environment(\.dismiss) private var dismiss
  @ReduceMotion private var reduceMotion

  private var current: Channel { store.channels.first { $0.id == channel.id } ?? channel }

  private var list: [Message] { store.messages[channel.id] ?? [] }
  private var lastIsMine: Bool { list.last?.author == Actor(kind: .user, id: store.me?.id ?? "") }

  var body: some View {
    // the messages over the message bar, in a plain stack: a bottom safe-area inset made SwiftUI measure every
    // row of the list again whenever the bar, the keyboard or the chat changed, and long chats hung the app
    VStack(spacing: 0) {
      messages
      bottomBar
    }
    .toolbar(.hidden, for: .tabBar)
    .toolbar(.hidden, for: .navigationBar)
    // one background (round 9): the chat's own, else the default, behind everything on screen
    .background { ChatWallView(background: store.background(of: current)) }
    .overWall(store.background(of: current))
    .safeAreaInset(edge: .top, spacing: 0) {
      VStack(spacing: 0) {
        chrome
        // it can't work: say why and what to do before anyone writes
        if current.archivedAt == nil, let agent = store.dmAgent(current) { ChatTroubleCard(agent: agent) }
      }
      .background(alignment: .top) { HeaderBackdrop() }
    }
    .navigationDestination(isPresented: $showDetails) {
      if let agent = store.dmAgent(current) { AgentPage(agent: agent) } else { TeamInfoPage(channel: current) }
    }
    .navigationDestination(isPresented: $showTeam) { ChannelTeamScreen(channel: current) }
    .sheet(item: $tool) { ChatToolSheet(tool: $0, channelId: channel.id) }
    .sheet(isPresented: $searching) { ChatSearchSheet(messages: list) { jumpTo = $0 } }
    .plusDestinations($plus, box: PickStore.key(channel: channel.id))
    .sheet(isPresented: $showRun) {
      if let agent = store.dmAgent(current) { RunSheet(agentId: agent.id, channelId: channel.id, info: run) }
    }
    .task(id: runKey) {
      guard let agent = store.dmAgent(current) else { return }
      await run.load(store, agent: agent, channel: channel.id, thread: nil)
    }
    .onChange(of: store.channels) { old, new in
      if old.contains(where: { $0.id == channel.id }) && !new.contains(where: { $0.id == channel.id }) { dismiss() }
      if old.first(where: { $0.id == channel.id })?.joined == true && new.first(where: { $0.id == channel.id })?.joined == false { dismiss() }
    }
    .overlay(alignment: .top) {
      if let error {
        Text(error).font(.footnote).padding(10).background(.thinMaterial, in: Capsule()).padding(.top, 6)
      }
    }
    .onChange(of: channel.id) { window.release(); place.reset() }
    .task(id: channel.id) {
      settled = false
      store.openChannel = channel.id
      store.wallChannel = channel.id
      do { try await store.loadMessages(channel.id) } catch { self.error = error.localizedDescription }
      store.markRead(channel.id)
      // from here a new message is live; the history the fetch brought in (cached or not) never pops
      try? await Task.sleep(for: .milliseconds(300))
      if !Task.isCancelled { settled = true }
    }
    .onDisappear {
      if store.openChannel == channel.id { store.openChannel = nil }
    }
    .background { if store.dmAgent(current) != nil { SessionRead(channelId: channel.id, thread: nil) } }
    .navigationDestination(item: $goTo) { SessionDestination(place: $0) }
    .kitDrop(isOpen: $sessionsOpen, insets: SessionMenu.insets, width: 300, label: "Sessions") {
      if let agent = store.dmAgent(current) {
        SessionMenuItems(agentId: agent.id, channelId: channel.id, thread: nil) { choose($0, agent) }
      }
    }
    .messageActionsHost()
    .modifier(AgentPanelHost(agent: store.dmAgent(current), drag: $drag, open: $panelOpen) {
      if let agent = store.dmAgent(current) {
        AgentPanel(agent: agent, channelId: channel.id, context: run.context?.fraction, close: { closePanel() }, search: { closePanel(); searching = true },
                   access: { closePanel(); tool = .access(agent) }, contextTool: { closePanel(); tool = .context(agent) }, profile: { closePanel(); showDetails = true })
      }
    })
    // last, so the menu's lifted copy of a message gets it too
    .environment(\.mineLook, MineLook.of(store.dmAgent(current)))
  }

  private func choose(_ choice: SessionMenuItems.Choice, _ agent: Agent) {
    sessionsOpen = false
    switch choice {
    case .session(let s):
      if s.channelId == channel.id && s.threadId == nil { return jumpToNewest() }
      if s.channelId == channel.id, let root = s.threadId { goTo = .thread(ThreadRef(channelId: channel.id, rootId: root, fromChat: true)) }
      else { goTo = .of(s) }
    case .new: goTo = .new(agent.id)
    case .all: goTo = .all(agent.id)
    }
  }

  /** The messages, newest at the bottom. */
  private var messages: some View {
    /** this list's number: ↓ makes a new one, and the old one can still report where it was scrolled as it goes */
    let mine = jumps
    return ScrollViewReader { proxy in
    // who's working in a thread here, to show on that thread's row; changes only when a run starts, moves or ends
    let threadRuns = store.threadRuns(in: channel.id)
    let ended = HelperEnd.spots(store.work.ended.filter { $0.channelId == channel.id && $0.threadId == nil }, in: list)
    ScrollView {
      // a plain stack over a window of the newest messages, never a lazy one (see MessageWindow)
      VStack(alignment: .leading, spacing: 0) {
        if window.start(list) == 0 && list.count >= 80 && !noEarlier {
          Button(loadingEarlier ? "Loading…" : "Show earlier messages") {
            loadingEarlier = true
            // what's on screen stays built (and in place) while older ones arrive above it
            window.pin(list)
            Task {
              do {
                noEarlier = !(try await store.loadEarlier(channel.id))
                if window.start(list) > 0 { place.earlier($window, list) }
                error = nil
              } catch { self.error = error.localizedDescription }
              loadingEarlier = false
            }
          }
          .disabled(loadingEarlier)
          .font(.footnote)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 10)
        }
        if store.messages[channel.id] == nil {
          ProgressView().frame(maxWidth: .infinity).padding(.top, 60)
        } else if list.isEmpty && store.streamingIds(in: channel.id, thread: nil).isEmpty {
          EmptyChannel(channel: current, onAddAgent: { showTeam = true }, onAddFiles: { attachTrigger += 1 }, onInvite: { showDetails = true })
        }
        ForEach(Array(list.enumerated())[window.range(list)], id: \.element.id) { i, m in
          let prev = i > 0 ? list[i - 1] : nil
          let next = i + 1 < list.count ? list[i + 1] : nil
          let chat = ChatFormat.startsChat(prev, m)
          let stamp = chat || ChatFormat.needsStamp(prev, m)
          if chat { ChatDivider(date: m.date, onContinue: continueAction(m.conversationId)) }
          else if stamp { TimeDivider(date: m.date) }
          MessageRow(message: m, compact: !stamp && ChatFormat.groups(prev, m), last: next == nil || ChatFormat.breaks(m, next!) || !ChatFormat.groups(m, next!), replies: store.replyCounts[m.id] ?? 0,
            thread: ThreadRef(channelId: channel.id, rootId: m.id), working: store.agents(of: threadRuns.filter { $0.under(m.id) }))
            .arrival(mine: m.author == Actor(kind: .user, id: store.me?.id ?? ""))
          ForEach(ended[m.id] ?? [], id: \.self) { EndedHelpers(id: $0) }
        }
        // the live part of the chat (working avatars, replies being written) reads the streamed words in its
        // own child views; this body only sees which runs exist, so a streamed word doesn't rebuild the list above
        if window.reachesEnd {
          WorkingRows(channel: current)
          ForEach(store.streamingIds(in: channel.id, thread: nil), id: \.self) { LiveReplyRow(runId: $0).workingArrival() }
          SessionCards(channelId: channel.id, thread: nil, isAgentChat: store.dmAgent(current) != nil) {
            if !scrolled.away { Bottom.follow(proxy) }
          }
        }
        Color.clear.frame(height: 1).id(Bottom.id)
      }
      // 8 of its own + the 8 the bottom safe-area inset used to add as its default spacing (Bottom.barGap)
      .padding(.bottom, 8 + Bottom.barGap)
      .messageArrivals(list.last?.id, settled: settled)
      .messageArrivals(store.streamingIds(in: channel.id, thread: nil), settled: settled)
      .background { PlaceKeeperView(keeper: place) }
    }
    .readsMessages($window, list: list, place: place, when: settled)
    // only band changes reach the action, and `away` is set without an animation. This body must not read it: when
    // it did, each flip rebuilt the whole list in the middle of a scroll
    .onScrollGeometryChange(for: ChatScroll.Band.self) { ChatScroll.band(ChatScroll.distance($0)) } action: { _, band in
      guard mine == jumps else { return }
      scrolled.band = band
      let now = ChatScroll.away(band, was: scrolled.away) || !window.reachesEnd
      if now != scrolled.away { scrolled.away = now }
      follower.state.away = now
      // reading back: a new message mustn't drop the oldest built one from above you
      if now { window.pin(list) }
    }
    // scrolled back down until the newest messages are built again: near the end is the end once more
    .onChange(of: window.reachesEnd) { _, reaches in
      guard reaches, scrolled.band == .near, scrolled.away else { return }
      scrolled.away = false
      follower.state.away = false
    }
    .followsStreaming(follower)
    .keepsItsEnd(proxy)
    .background { StreamWatch(channelId: channel.id, thread: nil, proxy: proxy, follower: follower) }
    .onChange(of: list.last?.id) { was, _ in
      // reading older ones: a new message doesn't pull you down (the ↓ is there for that). Your own does
      guard (was == nil && !settled) || ChatScroll.follows(away: scrolled.away, mine: lastIsMine) else { return }
      // the end isn't built (reading far back): a new list, which starts there
      if !window.reachesEnd { return jumpToNewest() }
      follower.reset()
      follower.state.away = false
      if scrolled.away { scrolled.away = false }
      Bottom.follow(proxy)
    }
    // once more after layout, for a row whose height arrives late (a picture, a card that loads)
    .task(id: list.last?.id) {
      // this also runs on coming back from a file, a note or a thread. Reading back, the chat stays where it was
      // read, unless the newest message is new and yours
      let first = followed == nil
      if !first && !ChatScroll.follows(away: scrolled.away, mine: followed != list.last?.id && lastIsMine) { return }
      followed = list.last?.id
      try? await Task.sleep(for: .milliseconds(300))
      // scrolled away in the meantime: leave it there
      guard !Task.isCancelled, window.reachesEnd, first || !scrolled.away else { return }
      Bottom.follow(proxy)
      try? await Task.sleep(for: .milliseconds(700))
      if !Task.isCancelled && !scrolled.away { place.settle($window, list) }
    }
    .environment(\.scrollToMessage) { show($0, proxy) }
    .onChange(of: jumpTo) { _, id in
      guard let id else { return }
      jumpTo = nil
      show(id, proxy)
    }
    .environment(\.flashedMessage, flashed)
    }
    // a new list after each ↓: it opens at its end the way the chat itself does
    .id(jumps)
    .scrollDismissesKeyboard(.interactively)
    // ↓ jumps to the newest message (board 10); it floats over the list, so showing it never resizes the list
    .overlay(alignment: .bottom) {
      JumpButton(scrolled: scrolled, hidden: typing || current.archivedAt != nil) { jumpToNewest() }
    }
  }

  /** Scrolls to a message (a search result, a quote) and flashes it, building back to it first if need be. */
  private func show(_ id: String, _ proxy: ScrollViewProxy) {
    place.show(id, in: list, window: $window, proxy: proxy)
    flashed = id
    Task { try? await Task.sleep(for: .milliseconds(1400)); if flashed == id { flashed = nil } }
  }

  /**
   * To the newest message. A new list starts at the end, holds only the newest messages again, and stops
   * whatever the old one was doing (a fling still coasting).
   */
  private func jumpToNewest() {
    window.release()
    place.reset()
    follower.reset()
    follower.state.away = false
    scrolled.away = false
    jumps += 1
  }

  /** Under the messages: the message bar and what sits over it, or the archived note. */
  @ViewBuilder private var bottomBar: some View {
    if current.archivedAt != nil {
      ArchivedBar(channel: current)
    } else {
      VStack(spacing: 6) {
        // a new agent's first chat: one-tap answers, pings after its first answer, and what it set up
        if !typing {
          SetupTourChat(channel: current)
          FirstChatExtras(channel: current)
        }
        // a chat with one agent has its card among the messages instead; guests and older servers keep the pill
        if store.dmAgent(current) == nil || store.role == "guest" || !store.work.loaded { ActivityPill(channel: current) }
        // one pill, as on the desktop (round 10); the model is changed from the agent's profile or /model
        composer
      }
      .animation(.snappy, value: store.agents.filter { $0.status == .busy }.map(\.id))
    }
  }

  private func closePanel() {
    withAnimation(.snappy(duration: 0.25)) { panelOpen = false; drag = 0 }
  }

  /** "Continue this chat" on a chat's divider: a reply to the chat's last loaded message. */
  private func continueAction(_ chat: String?) -> (() -> Void)? {
    guard let chat, let last = ChatFormat.lastOfChat(chat, in: list), store.canReply(last) else { return nil }
    return { store.startReply(last, thread: nil) }
  }

  /** reloads what the agent runs on when a reply lands or its settings change */
  private var runKey: String {
    guard let a = store.dmAgent(current) else { return "" }
    return "\(a.id)/\(list.count)/\(a.harness)/\(a.model ?? "")/\(a.settings?.effort ?? "")/\(a.settings?.connectionId ?? "")/\(store.modelsVersion)"
  }

  private var composer: some View {
    Composer(placeholder: placeholder, channelId: channel.id, refresh: list.count, draft: draft, attachTrigger: attachTrigger, plus: { plus = $0 }, send: { text, files, replyTo, picks in
            try await store.send(text, in: channel.id, files: files, replyTo: replyTo, picks: picks)
          }, onModelCommand: store.dmAgent(current).map { _ in { showRun = true } },
          onCall: canCall && store.call == nil ? { startCall() } : nil, callName: store.dmAgent(current)?.name,
          onFocus: { on in withAnimation(Motion.pick(Motion.soft, reduceMotion)) { typing = on } }, models: true)
    // another chat in this view gets a box of its own: this one's words belong to this one's draft
    .id(channel.id)
    .tourTarget("composer")
    // Show me around starts from the chat that's open
    .onAppear { TourRun.shared.openChannel = channel.id }
    .onDisappear { if TourRun.shared.openChannel == channel.id { TourRun.shared.openChannel = nil } }
  }

  private func startCall() {
    guard let agent = store.dmAgent(current) else { return }
    store.startCall(agent: agent, channel: current)
  }

  private var placeholder: String {
    if let agent = store.dmAgent(current) { return "Message \(agent.name)" }
    return "Message \(current.label)"
  }

  /** a voice call is on offer in a chat with one agent when voice is on */
  private var canCall: Bool { current.archivedAt == nil && store.dmAgent(current) != nil }

  /** teams show their first two agents on the name pill */
  private var teamAgents: [Agent] {
    current.iconAgents(store.agents)
  }

  /** the top of a chat, with no bar: back on the left, the bubble centred with its name in a pill under it */
  @ViewBuilder private var chrome: some View {
    if let agent = store.dmAgent(current) {
      // the sessions button on the right; the rest is in its panel (swipe left) and its profile
      AgentChatHeader(agent: agent, channel: current, sessionsOpen: $sessionsOpen) { showDetails = true }
    } else {
      TeamChatHeader(channel: current, open: { showDetails = true }, howItWorks: { showTeam = true }, search: { searching = true })
    }
  }
}

/** A team's header: its bubbles, its name and who's working, and its menu. */
struct TeamChatHeader: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var channel: Channel
  var open: () -> Void
  var howItWorks: () -> Void
  var search: () -> Void

  var body: some View {
    let current = store.channels.first { $0.id == channel.id } ?? channel
    let ids = Set(store.runPlaces.filter { $0.channelId == channel.id && $0.threadId == nil }.map(\.agentId))
    let working = store.agents.filter { ids.contains($0.id) && $0.status == .busy }.map(\.name)
    let line = current.archivedAt != nil ? "Archived" : TeamLine.of(working)
    ChatHeader(title: store.title(of: current), line: line, tone: current.archivedAt == nil ? .working : .plain,
               label: "\(current.label)\(line.map { ", \($0)" } ?? ""), team info", tour: "team-pill", back: { dismiss() }, open: open) {
      TeamGhosts(agents: current.iconAgents(store.agents), seed: current.name, size: 56, iconFileId: current.settings?.iconFileId)
    } trailing: {
      Menu {
        Group {
          Menu("Notify me", systemImage: "bell") {
            Picker("Notify me", selection: Binding(get: { current.notify ?? "default" }, set: { v in Task { try? await store.setChannelPrefs(channel.id, ["notify": AnyEncodable(v)]) } })) {
              Text("Every message").tag("all")
              Text("Just what's for me").tag("default")
              Text("Mute").tag("mute")
            }
          }
          Button("How the team works", systemImage: "point.3.connected.trianglepath.dotted", action: howItWorks)
          Button("Search in chat", systemImage: "magnifyingglass", action: search)
          Button((current.starred ?? false) ? "Unpin from the top" : "Pin to the top", systemImage: "pin") {
            Task { try? await store.setChannelPrefs(channel.id, ["starred": AnyEncodable(!(current.starred ?? false))]) }
          }
        }
      } label: { CircleLabel(symbol: "ellipsis") }
        .accessibilityLabel("More").accessibilityIdentifier("chat-more")
        .tourTarget("chat-more")
    }
  }
}

/** Where the sessions menu drops: under the button, in from the right edge. */
enum SessionMenu {
  static let insets = EdgeInsets(top: 58, leading: 16, bottom: 16, trailing: 16)
}

/** Where the message bar would be, in an archived team. */
struct ArchivedBar: View {
  @Environment(Store.self) private var store
  var channel: Channel
  @State private var action = FormAction()

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: "archivebox").font(.system(size: 18)).foregroundStyle(Palette.muted)
      VStack(alignment: .leading, spacing: 1) {
        Text("This team is archived").font(.system(size: 15, weight: .semibold))
        Text("Nobody can post. Notes stay.").font(.system(size: 13)).foregroundStyle(Palette.muted)
      }
      Spacer(minLength: 8)
      if store.canManage {
        Button("Unarchive") { action.run { try await store.archiveChannel(channel.id, archived: false) } }
          .font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.ground)
          .padding(.horizontal, 16).frame(height: 40).background(Capsule().fill(Palette.text))
          .disabled(action.busy)
      }
    }
    .padding(16)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
    .padding(.horizontal, 18)
    .padding(.bottom, 8)
  }
}

/**
 * A thread, or a session with one agent (a thread in its chat). Picking another session from the menu
 * changes what's here in place, so Back still returns to where you came from.
 */
struct ThreadView: View {
  private var start: SessionPlace
  @State private var shown: SessionPlace?
  private var fromChat: Bool

  init(ref: ThreadRef) {
    start = .thread(ref)
    fromChat = ref.fromChat
  }

  /** An empty one with this agent, which starts when you say what to do. */
  init(newSessionWith agentId: String) {
    start = .new(agentId)
    fromChat = false
  }

  var body: some View {
    switch shown ?? start {
    case .new(let agentId):
      NewSessionScreen(agentId: agentId) { shown = $0 }.id(agentId)
    case .thread(let ref):
      ThreadScreen(ref: ref, fromChat: fromChat) { shown = $0 }.id(ref.rootId)
    case let other:
      SessionDestination(place: other)
    }
  }
}

/**
 * One thread on screen. Any reply in it can start a thread of its own (a sub-thread), which shows its reply
 * count and who's working in it; a sub-thread links back up to the thread it came from. A step
 * Bubble AI handed out opens as its own thread, headed "Handed to Pappy".
 */
struct ThreadScreen: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var ref: ThreadRef
  var fromChat = false
  /** another session, shown where this one is */
  var show: (SessionPlace) -> Void = { _ in }
  @State private var sessionsOpen = false
  @State private var goTo: SessionPlace?
  /** where a row of the message box's + menu leads */
  @State private var plus: PlusRows.Destination?
  @State private var showProfile = false
  @State private var loading = false
  @State private var loadingEarlier = false
  @State private var earlierFailed = false
  @State private var error: String?
  @State private var flashed: String?
  /** the first batch of replies has settled: from here a new one animates in */
  @State private var settled = false
  /** in a DM's thread, what the agent runs on: the same quiet line over the message box */
  @State private var run = RunInfo()
  @State private var showRun = false
  /** keeps the end in view while a reply streams in, throttled (ChatScroll.StreamFollow) */
  @State private var follower = StreamFollower()
  /** which of the replies are built into the list */
  @State private var window = MessageWindow()
  @State private var place = PlaceKeeper()
  /** a new reply while the end isn't built makes a new list, which starts there (as `jumps` in the chat) */
  @State private var jumps = 0

  private var root: Message? { store.message(ref.rootId, in: ref.channelId) }
  private var replies: [Message] { store.threads[ref.rootId] ?? [] }
  /** the same count the chat shows, so an unloaded thread never says a false "0" */
  private var threadCountLine: String {
    let n = max(store.threads[ref.rootId]?.count ?? 0, store.replyCounts[ref.rootId] ?? 0)
    return n == 1 ? "1 reply" : "\(n) replies"
  }
  /** the thread this one branched off from */
  private var parent: String? { root?.threadId.flatMap { $0 == ref.rootId ? nil : $0 } }
  /** runs further down, in sub-threads of this one */
  private var below: [RunPlace] { store.threadRuns(in: ref.channelId).filter { $0.under(ref.rootId) && $0.threadId != ref.rootId } }
  /** the agent this is a session with: a thread in your chat with it, not a step handed to it */
  private var sessionAgent: Agent? { handoffTask == nil ? dmAgent : nil }
  private var session: AgentSession? { store.work.one(ref.channelId, thread: ref.rootId, agent: sessionAgent?.id) }
  private var channel: Channel? { store.channels.first { $0.id == ref.channelId } }
  private var handoffTask: String? {
    guard let root, root.author.id == "system" else { return nil }
    return root.parts.lazy.compactMap { if case .task(let id) = $0 { id } else { nil } }.first
  }

  var body: some View {
    // the replies over the message bar, in a plain stack (not a bottom safe-area inset): see ChannelView
    VStack(spacing: 0) {
      messages
      bottomBar
    }
    .toolbar(.hidden, for: .tabBar)
    .toolbar(.hidden, for: .navigationBar)
    .background { ChatWallView(background: store.background(of: channel)) }
    .overWall(store.background(of: channel))
    .safeAreaInset(edge: .top, spacing: 0) {
      VStack(spacing: 0) {
        chrome
        if let agent = sessionAgent, channel?.archivedAt == nil { ChatTroubleCard(agent: agent) }
      }
      .background(alignment: .top) { HeaderBackdrop() }
    }
    .background { if sessionAgent != nil { SessionRead(channelId: ref.channelId, thread: ref.rootId) } }
    .navigationDestination(item: $goTo) { SessionDestination(place: $0) }
    .navigationDestination(isPresented: $showProfile) { if let agent = sessionAgent { AgentPage(agent: agent) } }
    .plusDestinations($plus, box: PickStore.key(channel: ref.channelId, thread: ref.rootId))
    .kitDrop(isOpen: $sessionsOpen, insets: SessionMenu.insets, width: 300, label: "Sessions") {
      if let agent = sessionAgent {
        SessionMenuItems(agentId: agent.id, channelId: ref.channelId, thread: ref.rootId) { choose($0, agent) }
      }
    }
    .onChange(of: ref) { window.release(); place.reset() }
    .task(id: ref) {
      settled = false
      await load()
      try? await Task.sleep(for: .milliseconds(300))
      if !Task.isCancelled { settled = true }
    }
    .sheet(isPresented: $showRun) {
      if let agent = dmAgent { RunSheet(agentId: agent.id, channelId: ref.channelId, info: run) }
    }
    .task(id: runKey) {
      guard let agent = dmAgent else { return }
      await run.load(store, agent: agent, channel: ref.channelId, thread: ref.rootId)
    }
    .onAppear { store.openThreads[ref.rootId] = ref.channelId }
    .onDisappear { store.openThreads[ref.rootId] = nil }
    .messageActionsHost()
    .environment(\.mineLook, MineLook.of(dmAgent))
  }

  private func choose(_ choice: SessionMenuItems.Choice, _ agent: Agent) {
    sessionsOpen = false
    switch choice {
    case .session(let s):
      if s.channelId == ref.channelId, let root = s.threadId {
        if root != ref.rootId { show(.thread(ThreadRef(channelId: s.channelId, rootId: root, fromChat: fromChat))) }
      } else if s.channelId == ref.channelId && fromChat {
        dismiss()
      } else {
        goTo = .of(s)
      }
    case .new: show(.new(agent.id))
    case .all: goTo = .all(agent.id)
    }
  }

  /** The thread's root and its replies, newest at the bottom. */
  private var messages: some View {
    let mine = jumps
    return ScrollViewReader { proxy in
    let ended = HelperEnd.spots(store.work.ended.filter { $0.channelId == ref.channelId && $0.threadId == ref.rootId }, in: (root.map { [$0] } ?? []) + replies)
    let below = below
    ScrollView {
      // a plain stack over a window of the newest replies, never a lazy one (see MessageWindow)
      VStack(alignment: .leading, spacing: 0) {
        if let parent { upLink(parent) } else { FlowStrip(channelId: ref.channelId, threadId: ref.rootId) }
        if loading {
          ProgressView().frame(maxWidth: .infinity).padding(.vertical, 10)
        }
        if let error {
          HStack {
            Text(error).foregroundStyle(.secondary)
            Button("Try again") { Task { if earlierFailed { await loadEarlier() } else { await load() } } }.disabled(loading || loadingEarlier)
          }.font(.footnote).padding(.horizontal, 16).padding(.vertical, 10)
        }
        if window.start(replies) == 0 && store.threads[ref.rootId] != nil && !store.noEarlierThreads.contains(ref.rootId) {
          Button(loadingEarlier ? "Loading…" : "Show earlier messages") {
            Task { await loadEarlier() }
          }
          .disabled(loadingEarlier || loading)
          .font(.footnote)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 10)
        }
        if let root {
          // a session reads as a chat from its first message on
          if sessionAgent != nil && root.deletedAt == nil {
            MessageRow(message: root, compact: false, replies: 0, thread: nil, composerThread: ref.rootId)
            ForEach(ended[root.id] ?? [], id: \.self) { EndedHelpers(id: $0) }
          } else {
            if let task = handoffTask { HandoffBrief(message: root, taskId: task) } else { ThreadRoot(message: root) }
            HStack {
              Text(threadCountLine).font(.system(size: 13)).foregroundStyle(Palette.muted)
              VStack { Rectangle().fill(Palette.separator).frame(height: 1) }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 8)
          }
        }
        ForEach(Array(replies.enumerated())[window.range(replies)], id: \.element.id) { i, m in
          let prev = i > 0 ? replies[i - 1] : nil
          let next = i + 1 < replies.count ? replies[i + 1] : nil
          let stamp = i > 0 && ChatFormat.needsStamp(prev, m)
          if stamp { TimeDivider(date: m.date) }
          MessageRow(message: m, compact: !stamp && ChatFormat.groups(prev, m), last: next == nil || ChatFormat.breaks(m, next!) || !ChatFormat.groups(m, next!), replies: store.replyCounts[m.id] ?? 0,
            thread: ThreadRef(channelId: ref.channelId, rootId: m.id, from: ref.rootId),
            working: store.agents(of: below.filter { $0.under(m.id) }),
            composerThread: ref.rootId)
            .arrival(mine: m.author == Actor(kind: .user, id: store.me?.id ?? ""))
          ForEach(ended[m.id] ?? [], id: \.self) { EndedHelpers(id: $0) }
        }
        if window.reachesEnd {
          ForEach(store.streamingIds(in: ref.channelId, thread: ref.rootId), id: \.self) { LiveReplyRow(runId: $0).workingArrival() }
          SessionCards(channelId: ref.channelId, thread: ref.rootId, isSession: sessionAgent != nil) {
            if !follower.state.away { Bottom.follow(proxy) }
          }
        }
        Color.clear.frame(height: 1).id(Bottom.id)
      }
      .padding(.bottom, Bottom.barGap)
      .messageArrivals(replies.last?.id, settled: settled)
      .messageArrivals(store.streamingIds(in: ref.channelId, thread: ref.rootId), settled: settled)
      .background { PlaceKeeperView(keeper: place) }
    }
    .readsMessages($window, list: replies, place: place, when: settled)
    .onScrollGeometryChange(for: ChatScroll.Band.self) { ChatScroll.band(ChatScroll.distance($0)) } action: { _, band in
      guard mine == jumps else { return }
      follower.state.away = ChatScroll.away(band, was: follower.state.away) || !window.reachesEnd
      if follower.state.away { window.pin(replies) }
    }
    .onChange(of: window.reachesEnd) { _, reaches in if reaches && place.atEnd { follower.state.away = false } }
    .followsStreaming(follower)
    .keepsItsEnd(proxy)
    .background { StreamWatch(channelId: ref.channelId, thread: ref.rootId, proxy: proxy, follower: follower) }
    .onChange(of: replies.last?.id) { was, _ in
      // as in the chat: reading older replies, only your own brings you down
      let own = replies.last?.author == Actor(kind: .user, id: store.me?.id ?? "")
      guard (was == nil && !settled) || ChatScroll.follows(away: follower.state.away, mine: own) else { return }
      follower.reset()
      if !window.reachesEnd {
        window.release()
        place.reset()
        follower.state.away = false
        jumps += 1
        return
      }
      follower.state.away = false
      Bottom.follow(proxy)
    }
    // The list is placed at its end before the bars around it have their size, so it stands past it, with an empty
    // strip under the last reply. (Replies that are still to load bring it to its end themselves, above.)
    .task {
      try? await Task.sleep(for: .milliseconds(50))
      if !Task.isCancelled && window.reachesEnd && !follower.state.away { Bottom.jump(proxy) }
    }
    .task(id: replies.last?.id) {
      try? await Task.sleep(for: .seconds(1))
      if !Task.isCancelled && !follower.state.away { place.settle($window, replies) }
    }
    .environment(\.scrollToMessage) { id in
      place.show(id, in: replies, window: $window, proxy: proxy)
      flashed = id
      Task { try? await Task.sleep(for: .milliseconds(1400)); if flashed == id { flashed = nil } }
    }
    .environment(\.flashedMessage, flashed)
    }
    .id(jumps)
    .scrollDismissesKeyboard(.interactively)
  }

  /** Under the replies: the message bar, or the archived note. */
  @ViewBuilder private var bottomBar: some View {
    if let channel, channel.archivedAt != nil {
      ArchivedBar(channel: channel)
    } else {
      VStack(spacing: 6) {
        if let ch = channel, sessionAgent == nil || store.role == "guest" || !store.work.loaded { ActivityPill(channel: ch, thread: ref.rootId) }
        VStack(alignment: .leading, spacing: 0) {
          Composer(placeholder: handoffAgent.map { "Reply to \($0.name)" } ?? sessionAgent.map { "Message \($0.name)" } ?? "Reply…", channelId: ref.channelId, thread: ref.rootId, refresh: replies.count,
                   agentId: sessionAgent?.id ?? handoffAgent?.id, plus: { plus = $0 }, send: { text, files, replyTo, picks in
            try await store.send(text, in: ref.channelId, thread: ref.rootId, files: files, replyTo: replyTo, picks: picks)
          }, models: sessionAgent != nil)
          .id(ref)
        }
      }
    }
  }

  private var dmAgent: Agent? { channel.flatMap { store.dmAgent($0) } }

  /** reloads what the agent runs on when a reply lands or its settings change */
  private var runKey: String {
    guard let a = dmAgent else { return "" }
    return "\(a.id)/\(ref.rootId)/\(replies.count)/\(a.harness)/\(a.model ?? "")/\(a.settings?.effort ?? "")/\(a.settings?.connectionId ?? "")/\(store.modelsVersion)"
  }

  private var handoffAgent: Agent? {
    handoffTask.flatMap { id in store.tasks.first { $0.id == id } }.flatMap { store.agent($0.toAgentId ?? "") }
  }

  @ViewBuilder private var chrome: some View {
    if let agent = sessionAgent, let channel {
      let name = session?.name ?? ThreadTitle.of(root)
      AgentChatHeader(agent: agent, channel: channel, session: name, thread: ref.rootId, sessionTone: session?.going == false ? .plain : .working, plays: false,
                      sessionsOpen: $sessionsOpen) { showProfile = true }
    } else {
    TopBar {
      CircleButton(symbol: "chevron.left", label: "Back") { dismiss() }
    } center: {
      if let task = handoffTask, let t = store.tasks.first(where: { $0.id == task }) {
        let agent = store.agent(t.toAgentId ?? "")
        HStack(spacing: 10) {
          if let agent { AgentAvatar(agent: agent, size: 30, showStatus: false) }
          VStack(alignment: .leading, spacing: 0) {
            Text("Handed to \(agent?.name ?? "an agent")").font(.system(size: 15, weight: .semibold)).lineLimit(1)
            Text(store.taskState(t)).font(.system(size: 12)).foregroundStyle(store.taskState(t) == "Working" ? Palette.statusWorkingText : Palette.muted)
          }
        }
        .padding(.leading, 14).padding(.trailing, 20).frame(height: 44).glassPill()
      } else {
        VStack(spacing: 0) {
          Text(parent == nil ? "Thread" : "Sub-thread").font(.system(size: 15, weight: .semibold))
          if let channel { Text(store.title(of: channel)).font(.system(size: 12)).foregroundStyle(Palette.muted).lineLimit(1) }
        }
        .padding(.horizontal, 24).frame(height: 44).glassPill()
      }
    } trailing: {
      if handoffTask != nil, let agent = handoffAgent, agent.status == .busy, store.role != "guest" {
        CircleButton(symbol: "stop.fill", label: "Stop \(agent.name)") { Task { try? await store.stopAgent(agent.id, in: ref.channelId, thread: ref.rootId) } }
      }
    }
    }
  }

  private func loadEarlier() async {
    loadingEarlier = true
    error = nil
    window.pin(replies)
    do {
      _ = try await store.loadEarlier(ref.channelId, thread: ref.rootId)
      if window.start(replies) > 0 { place.earlier($window, replies) }
      earlierFailed = false
    } catch {
      earlierFailed = true
      self.error = "Couldn't load earlier messages."
    }
    loadingEarlier = false
  }

  private func load() async {
    loading = true
    earlierFailed = false
    error = nil
    do { try await store.loadMessages(ref.channelId, thread: ref.rootId) }
    catch { self.error = "Couldn't load this thread." }
    loading = false
  }

  /** Back to the thread this one came from: just back, when that's where it was opened from. */
  @ViewBuilder private func upLink(_ parent: String) -> some View {
    let label = HStack(spacing: 6) {
      Image(systemName: "arrow.turn.left.up")
      Text("Sub-thread of “\(ThreadTitle.of(store.message(parent, in: ref.channelId)))”").lineLimit(1)
      Spacer(minLength: 0)
    }
    .font(.caption.weight(.semibold))
    .foregroundStyle(Palette.muted)
    .padding(.horizontal, 18)
    .padding(.top, 6)
    if ref.from == parent {
      Button { dismiss() } label: { label }.buttonStyle(.plain).accessibilityHint("Back to the thread it came from")
    } else {
      NavigationLink(value: ThreadRef(channelId: ref.channelId, rootId: parent)) { label }.buttonStyle(.plain).accessibilityHint("Opens the thread it came from")
    }
  }
}

/** The first message of a thread, on a card at the top of it. */
struct ThreadRoot: View {
  @Environment(Store.self) private var store
  var message: Message

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        if message.author.kind == .agent { AgentAvatar(agent: store.agent(message.author.id), size: 26, showStatus: false) }
        else { PersonAvatar(name: store.name(of: message.author), size: 26, photo: store.photo(ofUser: message.author.id)) }
        Text(message.author == Actor(kind: .user, id: store.me?.id ?? "") ? "You" : store.name(of: message.author)).font(.system(size: 15, weight: .semibold))
        Text(message.date, format: .dateTime.hour().minute()).font(.system(size: 13)).foregroundStyle(Palette.faint)
      }
      if message.deletedAt != nil {
        Text("This message was deleted.").italic().foregroundStyle(Palette.muted)
      } else {
        if !message.body.isEmpty { MarkdownText(MessageLink.body(message), edited: message.editedAt != nil).modifier(MessageLinks(channelId: message.channelId, author: message.author, files: message.files.map { .init(id: $0.id, name: $0.name) })) }
        ForEach(Array(message.parts.enumerated()), id: \.offset) { _, part in PartView(part: part, message: message) }
      }
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
    .padding(.horizontal, 16)
    .padding(.top, 4)
  }
}

/** The top of a hand-off thread: who handed what to whom, where it stands, and when it started. */
struct HandoffBrief: View {
  @Environment(Store.self) private var store
  var message: Message
  var taskId: String

  var body: some View {
    let task = store.tasks.first { $0.id == taskId }
    let from = task.flatMap { t in t.from.flatMap { $0.kind == .agent ? store.agent($0.id)?.name : nil } }
    let to = task.flatMap { store.agent($0.toAgentId ?? "") }?.name
    ChatCardShell(symbol: "arrow.left.arrow.right", label: "\(from ?? "Someone") handed this to \(to ?? "an agent")") {
      Text(task?.title ?? message.body).font(.system(size: 15, weight: .semibold))
      if let task, !task.brief.isEmpty { Text(task.brief).font(.system(size: 13)).foregroundStyle(Palette.muted).lineLimit(4) }
      HStack(spacing: 8) {
        if let task { Text(store.taskState(task)).font(.system(size: 12, weight: .semibold)).padding(.horizontal, 9).padding(.vertical, 3).background(Capsule().fill(Palette.control)) }
        Text("Started \(message.date.formatted(date: .omitted, time: .shortened))").font(.system(size: 13)).foregroundStyle(Palette.muted)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 16)
    .padding(.top, 4)
  }
}

/** How a chat's scroll position is read. Pure, so it can be tested. */
enum ChatScroll {
  /**
   * How far from the end a chat is, in three bands. A scroll-geometry watcher reports only band changes,
   * not every point of scrolling, and the gap between `near` and `far` keeps the ↓ button from flickering
   * when the content's height wobbles around one threshold.
   */
  enum Band: Equatable { case near, between, far }

  /** further than this from the end, the ↓ button shows */
  static let awayOn: CGFloat = 220
  /** closer than this, it goes again */
  static let awayOff: CGFloat = 100

  /**
   * Points from what's on screen to the end of the content (0 at the end). `containerHeight` is what SwiftUI
   * calls the container: without the top inset (the header the messages scroll under), while the offset starts
   * above it. Leaving that inset out put a chat at its end 146 points away from it.
   */
  static func distance(contentHeight: CGFloat, offsetY: CGFloat, containerHeight: CGFloat, topInset: CGFloat = 0) -> CGFloat {
    contentHeight - (offsetY + topInset + containerHeight)
  }

  static func distance(_ g: ScrollGeometry) -> CGFloat {
    distance(contentHeight: g.contentSize.height, offsetY: g.contentOffset.y, containerHeight: g.containerSize.height, topInset: g.contentInsets.top)
  }

  static func band(_ distance: CGFloat) -> Band {
    distance > awayOn ? .far : distance < awayOff ? .near : .between
  }

  /** Away from the end, with hysteresis: far turns it on, near turns it off, in between keeps what it was. */
  static func away(_ band: Band, was: Bool) -> Bool {
    switch band {
    case .far: true
    case .near: false
    case .between: was
    }
  }

  /** A new message scrolls the chat to it when you're at the end, or when you sent it. */
  static func follows(away: Bool, mine: Bool) -> Bool { mine || !away }

  /** What decides whether the end is still in view after the list changes size. */
  struct Viewport: Equatable {
    /** the height messages can be read in: down to the message bar */
    var height: CGFloat
    var atEnd: Bool

    init(height: CGFloat, atEnd: Bool) {
      self.height = height
      self.atEnd = atEnd
    }

    init(_ g: ScrollGeometry) {
      self.init(height: g.containerSize.height, atEnd: ChatScroll.distance(g) <= StreamFollow.atEnd)
    }

    /** The list got shorter while it was at its end, which pushed the newest messages out below. */
    func hidesEnd(was: Viewport) -> Bool { was.atEnd && height < was.height }
  }

  /** Whether a scroll is at the end, with where it was when that changed (which doesn't count as a change). */
  struct End: Equatable {
    var reached: Bool
    var offset: CGFloat
    var distance: CGFloat

    init(_ g: ScrollGeometry) {
      distance = ChatScroll.distance(g)
      offset = g.contentOffset.y
      reached = distance <= StreamFollow.atEnd
    }

    static func == (a: End, b: End) -> Bool { a.reached == b.reached }
  }

  /**
   * When a reply streaming in should pull the chat to its end.
   *
   * It used to be every streamed chunk, animated, whether or not you were at the end. Each animated
   * scroll made the list (lazy then) lay out and estimate rows again, the next chunk started another, and on a
   * long chat the main thread never caught up. Now:
   * - at most one follow per `interval`; a chunk inside it asks for one follow when the interval ends;
   * - none while you're away from the end, or after you've scrolled yourself until you're back at it;
   * - none when the content's height hasn't changed since the last follow (nothing new below);
   * - none once the height comes back to one it had at an earlier follow: the content is flipping between
   *   estimates (3594, 3649, 3594, ...), and chasing it is what hung the app. A new message, a send or the
   *   ↓ button starts following again (`reset`).
   */
  struct StreamFollow: Equatable {
    /** seconds between two follows */
    static let interval: Double = 0.18
    /** how many heights at past follows are remembered, to spot one coming back */
    static let remembered = 6
    /** this close to the end, a scroll of your own that stops there lets following start again */
    static let atEnd: CGFloat = 32

    enum Decision: Equatable {
      /** scroll to the end now, without an animation */
      case now
      /** ask again after this many seconds (one follow when the interval ends) */
      case after(Double)
      case skip
    }

    /** the chat is away from its end (the ↓ button shows) */
    var away = false {
      didSet { if away && held { leftTheEnd = true } }
    }
    /** the content's height as last laid out */
    var height: CGFloat = 0
    /** you scrolled yourself while it streamed: leave the scroll to you */
    private(set) var held = false
    /** while held, you went far enough up for the ↓ button to show */
    private(set) var leftTheEnd = false
    /** the height came back to an earlier one: stop until something real happens */
    private(set) var looping = false
    private(set) var lastFollow: Double = -.infinity
    private(set) var followed: [CGFloat] = []
    /** where the end began (as an offset) when your own scroll last got to it; nil: it hasn't */
    private(set) var reachedEnd: CGFloat?

    /** A streamed chunk arrived at `now` (seconds, any monotonic clock). */
    mutating func chunk(at now: Double) -> Decision {
      if away || held || looping { return .skip }
      let wait = Self.interval - (now - lastFollow)
      // within a millisecond is on time (clock arithmetic leaves a few 1e-16 s over)
      if wait > 0.001 { return .after(wait) }
      if let last = followed.last, height == last { return .skip }
      if followed.contains(height) { looping = true; return .skip }
      followed.append(height)
      if followed.count > Self.remembered { followed.removeFirst() }
      lastFollow = now
      return .now
    }

    /** You started dragging the chat, from `offset` and this far from the end. */
    mutating func userScrolled(offset: CGFloat = 0, distance: CGFloat = .infinity) {
      held = true
      if away { leftTheEnd = true }
      reachedEnd = nil
      scrolled(offset: offset, distance: distance)
    }

    /** Your scroll moved: remembers that it got to the end. */
    mutating func scrolled(offset: CGFloat, distance: CGFloat) {
      if held && distance <= Self.atEnd { reachedEnd = offset + distance - Self.atEnd }
    }

    /**
     * A scroll stopped at `offset`, this far from the end. Back at the end, following starts again. That is:
     * - at it now;
     * - or you got to it and didn't scroll back up. The end can have moved on by then: the reply kept growing while
     *   the scroll came to rest, 100 points a second;
     * - or you came back down until the ↓ button went away. With the button hidden and following still held, the
     *   growing reply pushed the end away until the button came back.
     * A small scroll up that never brought the button out still holds, so reading a line or two back isn't pulled
     * to the end.
     */
    mutating func scrollStopped(offset: CGFloat = 0, distance: CGFloat) {
      if distance <= Self.atEnd || reachedEnd.map({ offset >= $0 }) == true || (leftTheEnd && distance < ChatScroll.awayOff) {
        held = false
        leftTheEnd = false
      }
      reachedEnd = nil
    }

    /** Something real happened (a new message, a send, the ↓ button): follow again from here. */
    mutating func reset() {
      held = false
      leftTheEnd = false
      looping = false
      followed = []
      lastFollow = -.infinity
    }
  }
}

/**
 * Carries out ChatScroll.StreamFollow for one chat. A class kept in @State, so its bookkeeping changes
 * while a reply streams without making SwiftUI redraw the chat.
 */
@MainActor final class StreamFollower {
  var state = ChatScroll.StreamFollow()
  private var pending: Task<Void, Never>?
  /** the clock chunks are timed by (seconds, monotonic); tests pass their own */
  private let clock: () -> Double

  init(clock: @escaping () -> Double = { CACurrentMediaTime() }) {
    self.clock = clock
  }

  /** a follow is waiting for the interval to end */
  var hasPending: Bool { pending != nil }

  /** A chunk of a reply streamed in here. */
  func chunk(_ proxy: ScrollViewProxy) {
    chunk { Bottom.jump(proxy) }
  }

  /** A chunk streamed in; `follow` scrolls to the end, now or when the interval ends (unless cancelled first). */
  func chunk(follow: @escaping @MainActor () -> Void) {
    switch state.chunk(at: clock()) {
    case .now:
      follow()
    case .after(let wait):
      guard pending == nil else { return }
      pending = Task { [weak self] in
        try? await Task.sleep(for: .seconds(wait))
        guard let self, !Task.isCancelled else { return }
        self.pending = nil
        self.chunk(follow: follow)
      }
    case .skip:
      break
    }
  }

  /**
   * Drops a follow waiting for the interval to end, keeping what's been learned about this chat. For when the
   * chat goes off screen: navigation can keep it alive, and a late follow would scroll a chat no one sees.
   */
  func cancel() {
    pending?.cancel()
    pending = nil
  }

  func reset() {
    cancel()
    state.reset()
  }
}

/**
 * Watches the words streaming into one chat (or thread) and hands each change to the follower. Its own view,
 * so a streamed word re-runs this tiny body and not the chat's, which lists every message.
 */
struct StreamWatch: View {
  @Environment(Store.self) private var store
  var channelId: String
  var thread: String?
  var proxy: ScrollViewProxy
  var follower: StreamFollower

  var body: some View {
    Color.clear.frame(width: 0, height: 0)
      .onChange(of: store.liveLength(in: channelId, thread: thread)) { follower.chunk(proxy) }
      // another conversation in the same view: what the follower knew (and any waiting follow) was the old one's
      .onChange(of: "\(channelId)\u{1F}\(thread ?? "")") { follower.reset() }
      .onDisappear { follower.cancel() }
      .accessibilityHidden(true)
  }
}

extension View {
  /**
   * Keeps the newest messages in view when the list gets shorter: the keyboard coming up, or the message box
   * growing by a line. The scroll keeps its offset, so they'd go behind it. Reading further up, nothing moves.
   */
  func keepsItsEnd(_ proxy: ScrollViewProxy) -> some View {
    onScrollGeometryChange(for: ChatScroll.Viewport.self) { ChatScroll.Viewport($0) } action: { was, now in
      if now.hidesEnd(was: was) { Bottom.follow(proxy) }
    }
  }

  /** Tells the follower the content's height and when you scroll yourself; nothing here redraws the chat. */
  func followsStreaming(_ follower: StreamFollower) -> some View {
    self
      .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in follower.state.height = height }
      // only the moments the end is reached or left, not every point of a scroll
      .onScrollGeometryChange(for: ChatScroll.End.self) { ChatScroll.End($0) } action: { _, end in
        if end.reached { follower.state.scrolled(offset: end.offset, distance: end.distance) }
      }
      .onScrollPhaseChange { _, phase, context in
        let (offset, distance) = (context.geometry.contentOffset.y, ChatScroll.distance(context.geometry))
        if phase == .interacting { follower.state.userScrolled(offset: offset, distance: distance) }
        else if phase == .idle { follower.state.scrollStopped(offset: offset, distance: distance) }
      }
  }
}

/** The end of a conversation, where new messages scroll into view. */
enum Bottom {
  static let id = "bottom"

  /**
   * The space between the last message and the message bar that `.safeAreaInset(edge: .bottom)` added as
   * its default spacing (measured: 8 pt on iOS 26). The bar now sits under the list in a VStack, so the
   * list keeps that space as bottom padding instead, and nothing moves.
   */
  static let barGap: CGFloat = 8

  static func follow(_ proxy: ScrollViewProxy) {
    withAnimation(Motion.settle) { proxy.scrollTo(id, anchor: .bottom) }
  }

  /** To the end without an animation, for a reply streaming in. */
  static func jump(_ proxy: ScrollViewProxy, to id: String = id, anchor: UnitPoint = .bottom) {
    var t = Transaction()
    t.disablesAnimations = true
    withTransaction(t) { proxy.scrollTo(id, anchor: anchor) }
  }
}

/** What a brand-new chat says: who you're talking to, or how to get a team going. */
struct EmptyChannel: View {
  @Environment(Store.self) private var store
  var channel: Channel
  var onAddAgent: () -> Void = {}
  var onAddFiles: () -> Void = {}
  var onInvite: () -> Void = {}

  var body: some View {
    VStack(spacing: 10) {
      if let a = store.dmAgent(channel) {
        AgentAvatar(agent: a, size: 72, showStatus: false, interactive: true, hero: true)
        Text(a.name).font(.system(size: 20, weight: .semibold))
        Text("This is the start of your conversation with @\(a.handle). Ask it anything, or hand it a task.")
          .font(.system(size: 15)).foregroundStyle(Palette.muted)
        HStack(spacing: 6) {
          GlowDot(color: a.status == .offline ? Palette.statusOffline : Palette.statusOnline)
          Text(a.status == .offline ? "Offline" : "Ready\(store.nodes.first { $0.id == a.nodeId }.map { " on \($0.name)" } ?? "")")
        }
        .font(.system(size: 13)).foregroundStyle(Palette.muted)
      } else {
        let team = channel.team(agents: store.agents)
        TeamGhosts(agents: channel.iconAgents(store.agents), seed: channel.name, size: 64, iconFileId: channel.settings?.iconFileId)
        Text(channel.label).font(.system(size: 20, weight: .semibold))
        Text(intro(team)).font(.system(size: 15)).foregroundStyle(Palette.muted)
        if channel.archivedAt == nil {
          CardGroup {
            if store.canManage {
              introRow("person.badge.plus", "Add agent", "Pick who answers here", onAddAgent)
            }
            introRow("paperclip", "Add files", "Share notes and documents", onAddFiles)
            if store.features.invite && store.canManage { introRow("person.2", "Invite people", "Bring someone into the team", onInvite) }
          }
          .padding(.top, 10)
        }
      }
    }
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
    .padding(.top, 48)
    .padding(.bottom, 24)
    .padding(.horizontal, 24)
  }

  private func intro(_ team: ChannelTeam?) -> String {
    let head = channel.topic.isEmpty ? "This is the start of the team. " : "\(channel.topic.trimmingCharacters(in: CharacterSet(charactersIn: ".!? "))). "
    let none = (channel.memberCount ?? 0) > 1 ? "@mention an agent to ask them." : "Add the agents who will work here."
    guard let team else { return head + none }
    let leads = team.leads.compactMap { store.agent($0)?.name }
    if leads.isEmpty { return head + none }
    return head + "\(ChannelTeam.list(leads)) \(leads.count > 1 ? "read" : "reads") every new message here and hand\(leads.count > 1 ? "" : "s") out the work."
  }

  private func introRow(_ symbol: String, _ title: String, _ subtitle: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      RowLabel(title: title, subtitle: subtitle) {
        Image(systemName: symbol).font(.system(size: 16)).foregroundStyle(Palette.muted).frame(width: 36, height: 36).background(Circle().fill(Palette.control))
      }
    }.buttonStyle(.plain)
  }
}

struct Composer: View {
  @Environment(Store.self) private var store
  var placeholder: String
  /** where attachments are shared, so only people who can see the conversation can open them */
  var channelId: String?
  /** the thread it replies in, which keeps its own saved draft */
  var thread: String? = nil
  /** changes when the conversation moves on, so the context ring catches up */
  var refresh = 0
  /** what the message starts with, instead of the saved draft (a request to try a skill) */
  var draft = ""
  /** bump to open the file picker (the intro's "Add files") */
  var attachTrigger = 0
  /** the agent a session's thread or a new session is with, for the + menu; elsewhere the chat says */
  var agentId: String? = nil
  /** a row of the + menu that leaves the chat: the screen holding this box opens it */
  var plus: (PlusRows.Destination) -> Void
  /** words, file ids, the message replied to, and what was pointed at */
  var send: (String, [String], String?, [DraftPick]) async throws -> Void
  /** a plain "/model" opens the model sheet after it's sent */
  var onModelCommand: (() -> Void)? = nil
  /** a call is on: dictating would take the microphone and speaker away from it */
  private var callLive: Bool { store.call != nil }
  /** a 1:1 chat: with the field empty, the round button calls the agent instead of sending */
  var onCall: (() -> Void)? = nil
  var callName: String? = nil
  /** told when the field gains or loses focus (the chat tucks its extras away while you type) */
  var onFocus: (Bool) -> Void = { _ in }
  /** its agent's model sits in the box, to change here (an agent's own chat) */
  var models = false
  @State private var dictation = Dictation()
  @State private var dictationBase = ""
  @State private var text = ""
  /** the draft as last loaded or saved by this box */
  @State private var kept = ""
  /** the caret, in UTF-16 units, as the text box reports it */
  @State private var cursor = 0
  /** set to move the caret (after a mention or a / command is filled in) */
  @State private var placeCaret: CaretRequest?
  @State private var files: [UploadedFile] = []
  @State private var uploading: [Pending] = []
  @State private var lastUpload: Task<Void, Never>?
  @State private var sending = false
  @State private var error: String?
  @State private var pickingPhotos = false
  @State private var pickingFiles = false
  @State private var takingPhoto = false
  @State private var photos: [PhotosPickerItem] = []
  @State private var slash = SlashMenuModel()
  @State private var focused = false
  /** pictures of what was pointed at, open large */
  @State private var viewing: PickViewing?
  /** the pick being renamed, and its new name */
  @State private var renaming: DraftPick?
  @State private var newName = ""
  @Environment(\.scenePhase) private var scenePhase
  @ReduceMotion private var reduceMotion

  struct Pending: Identifiable, Equatable { var id = UUID(); var name: String }

  /** what's pointed at and waiting in this box (PickStore) */
  private var picks: [DraftPick] { store.picks.picks(for: draftKey) }
  private var nothingTyped: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && files.isEmpty }
  /** nothing to send: a message may be only what was pointed at */
  private var empty: Bool { nothingTyped && picks.isEmpty }
  /** its message is on its way, sent from here or from this chat opened elsewhere */
  private var onItsWay: Bool { sending || draftKey.map { store.picks.going.contains($0) } ?? false }
  private var blocked: Bool { empty || onItsWay || !uploading.isEmpty }
  private var showsSend: Bool { !empty || onItsWay }
  private var replyTarget: ReplyTarget? { channelId.flatMap { store.replyTarget(channel: $0, thread: thread) } }

  /**
   * Saves the draft, if it changed in this box. The same chat can be open twice (from an agent's profile, or in another
   * tab), and a box no one typed in mustn't save its old or empty text over the other's.
   */
  private func keep(_ value: String) {
    guard let draftKey, value != kept else { return }
    kept = value
    ComposerDrafts.save(value, key: draftKey)
  }

  /** The caret in Characters. The box reports it a moment after the text changes, so it's clamped to the text. */
  private var caret: Int { Caret.characters(cursor, in: text) }

  /** Puts the caret after `characters` of the text, once the box has the new text. */
  private func moveCaret(to characters: Int) {
    let offset = Caret.utf16(characters, in: text)
    cursor = offset
    placeCaret = CaretRequest(offset: offset)
  }
  private var suggestions: [ComposerMentions.Suggestion] {
    focused ? ComposerMentions.suggestions(text, caret: caret, agents: store.agents, people: store.members.filter { $0.id != store.me?.id }) : []
  }

  private var channel: Channel? { channelId.flatMap { id in store.channels.first { $0.id == id } } }
  private var chatAgent: Agent? { channel.flatMap { store.dmAgent($0) } }

  /** who the + menu's rows are for */
  private var plusAgent: Agent? {
    let lead = channel.flatMap { $0.isDM || $0.archivedAt != nil ? nil : $0.settings?.team?.nodes.first(where: \.lead)?.agentId }
    return PlusRows.chatAgent(given: agentId, dm: channel?.isDM == true, dmAgent: chatAgent?.id, lead: lead, members: channel?.agentIds).flatMap { store.agent($0) }
  }
  private var plusRows: [PlusRows.Row] {
    let agent = plusAgent
    let computer = agent?.computerId.flatMap { id in store.computers.first { $0.id == id } }
    return PlusRows.rows(.init(camera: UIImagePickerController.isSourceTypeAvailable(.camera), team: channel.map { !$0.isDM } ?? false,
                               guest: store.role == "guest", agent: agent != nil, computer: computer?.kind))
  }

  private func choose(_ id: PlusRows.ID) {
    switch id {
    case .camera: takingPhoto = true
    case .photos: pickingPhotos = true
    case .attach: pickingFiles = true
    case .mention: text += (text.isEmpty || text.hasSuffix(" ") ? "@" : " @"); focused = true
    case .teach, .computer, .device:
      let agent = plusAgent
      if let to = PlusRows.destination(id, agentId: agent?.id, computerId: agent?.computerId) { plus(to) }
    }
  }

  private var plusMenu: some View {
    Menu {
      ForEach(plusRows) { row in
        if row.lineBefore { Divider() }
        Button { choose(row.id) } label: {
          Text(row.label)
          // a dimmed row says why, under its name
          if let why = row.why { Text(why) }
          Image(systemName: row.symbol)
        }
        .disabled(row.why != nil)
      }
    } label: {
      Image(systemName: "plus").font(.system(size: 17, weight: .regular)).foregroundStyle(Palette.text)
        .frame(width: 40, height: 40).background(Circle().fill(Palette.text.opacity(0.07))).contentShape(Rectangle().inset(by: -2))
    }
    // the same order from the top wherever the menu opens
    .menuOrder(.fixed)
  }

  /** What's pointed at, and what you might ask about it while nothing is typed. */
  @ViewBuilder private var pointed: some View {
    if let key = draftKey, !picks.isEmpty {
      PickChips(picks: picks, busy: onItsWay,
                preview: { i in viewing = PickViewing(items: picks.map { PickViewer.Item(pick: $0.pick, data: $0.image) }, start: i) },
                rename: { newName = $0.name; renaming = $0 },
                move: { text = store.picks.move($0, to: $1, in: key, text: text) },
                remove: { text = store.picks.remove($0, from: key, text: text) })
      if text.isEmpty {
        PickSuggestions(picks: picks, disabled: onItsWay) { idea in
          text = idea
          moveCaret(to: idea.count)
          focused = true
        }
      }
      if store.picks.left.contains(key) { Text(PickText.tooMany).font(.caption).foregroundStyle(Palette.red).padding(.horizontal, 6) }
    }
  }

  /** the round button wears the agent's own colour in its chat, the accent elsewhere: the same as your bubbles there */
  private var round: MineLook { MineLook.of(chatAgent) }
  private var draftKey: String? { channelId.map { ComposerDrafts.key(channel: $0, thread: thread) } }
  private var slashQuery: SlashQuery.Parsed? {
    focused && channel != nil ? SlashQuery.parse(String(text.prefix(caret))) : nil
  }
  private var slashHere: [Agent] {
    SlashMenu.agentsHere(isDm: chatAgent != nil, dmAgent: chatAgent, agents: store.agents, members: slash.members, handle: slashQuery?.handle)
  }

  var body: some View {
    VStack(spacing: 6) {
      if let q = slashQuery {
        let here = slashHere
        let groups = SlashMenu.groups(here: here, lists: slash.lists, only: slash.only, query: q.query)
        if !groups.isEmpty || here.contains(where: { slash.lists[$0.id] == nil }) {
          SlashMenuView(here: here, groups: groups, loading: here.contains { slash.lists[$0.id] == nil }, only: $slash.only) { command, agent in
            let done = SlashMenu.replacing(text, caret: caret, with: SlashMenu.text(for: command, agent: agent, isDm: chatAgent != nil))
            text = done.text
            moveCaret(to: done.caret)
            focused = true
          }
        }
      }
      if !suggestions.isEmpty { mentionPicker }
      if let error = error ?? dictation.error ?? draftKey.flatMap({ store.picks.problems[$0] }) { Text(error).font(.caption).foregroundStyle(Palette.red).padding(.horizontal, 6) }
      if let target = replyTarget { replyBar(target) }
      if !files.isEmpty || !uploading.isEmpty { attachments }
      pointed
      // one rounded pill holding + · the text · dictate · the round button (the web's composer-box)
      HStack(alignment: .bottom, spacing: 2) {
        plusMenu
          .accessibilityLabel("Attach").accessibilityIdentifier("composer-attach")
          .tourTarget("attach", enabled: channelId != nil && thread == nil)
        // not TextField(axis: .vertical): on iOS 26 that is TextKit 2, which hung the app sizing a long draft (PlainTextBox)
        PlainTextBox(placeholder: replyTarget.map { "Reply to \($0.name)" } ?? placeholder, text: $text, font: .systemFont(ofSize: 16),
                     lines: 1...8, focused: $focused, caret: $cursor, placeCaret: placeCaret, identifier: "composer-field")
          .padding(.vertical, 9)
          .padding(.horizontal, 6)
          .frame(minHeight: 40)
          .accessibilityIdentifier("composer-field")
        // your words need the room: it's back once nothing is typed again
        if models, nothingTyped, !dictation.active, replyTarget == nil, let agent = chatAgent, AgentHold.canEdit(store, agent), !Readiness.runsOutside(agent.harness) {
          AgentModelChip(agent: agent)
        }
        if (nothingTyped || dictation.active) && !callLive {
          Button {
            if !dictation.active { dictationBase = text }
            dictation.toggle { transcript in
              text = dictationBase.isEmpty ? transcript : dictationBase + (dictationBase.hasSuffix(" ") ? "" : " ") + transcript
            }
          } label: {
            Image(systemName: dictation.active ? "mic.fill" : "mic")
              .font(.system(size: 16, weight: .regular))
              .foregroundStyle(dictation.active ? Palette.mine : Palette.muted)
              .frame(width: 40, height: 40)
              .background(Circle().fill(Palette.text.opacity(0.05)))
              .contentShape(Rectangle().inset(by: -2))
          }
          .buttonStyle(.press)
          .accessibilityLabel(dictation.active ? "Stop dictating" : "Dictate")
        }
        let calls = empty && !sending && uploading.isEmpty && onCall != nil
        Button { if calls { onCall?() } else { submit() } } label: {
          Image(systemName: calls ? "waveform" : sending ? "ellipsis" : "arrow.up")
            .font(.system(size: 16, weight: .bold))
            .foregroundStyle(round.ink)
            .frame(width: 40, height: 40)
            .background(Circle().fill(round.fill))
            .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(.press)
        .disabled(blocked && !calls)
        .opacity(blocked && !calls ? 0.35 : 1)
        .accessibilityLabel(calls ? "Call \(callName ?? "agent")" : "Send").accessibilityIdentifier(calls ? "composer-call" : "composer-send")
        .tourTarget(calls ? "call" : "composer-send")
      }
      .padding(5)
      .frame(minHeight: 52)
      .background {
        // flat and dark, a hair lighter than the page, with a faint edge (the web's composer-box)
        RoundedRectangle(cornerRadius: 26, style: .continuous).fill(Palette.control)
          .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).strokeBorder(Palette.text.opacity(0.08)))
      }
    }
    .padding(.horizontal, 12)
    .padding(.bottom, 8)
    .padding(.top, 4)
    .task(id: slashQuery != nil) {
      guard slashQuery != nil, let channelId else { return }
      if chatAgent == nil { await slash.loadMembers(store, channelId: channelId) }
      await slash.load(store, agents: slashHere)
    }
    .task(id: slashHere.map(\.id)) { if slashQuery != nil { await slash.load(store, agents: slashHere) } }
    .onAppear {
      guard text.isEmpty else { return }
      if !draft.isEmpty { text = draft } else if let draftKey {
        text = ComposerDrafts.load(draftKey)
        kept = text
      }
    }
    // the draft is kept a moment after typing stops, not on every key: each save re-encodes every saved draft
    .task(id: text) {
      let value = text
      try? await Task.sleep(for: .milliseconds(400))
      if !Task.isCancelled { keep(value) }
    }
    .onDisappear { keep(text) }
    .onChange(of: scenePhase) { _, phase in if phase != .active { keep(text) } }
    .onChange(of: text) { _, new in
      // sent, or cleared: at once, so a draft that has gone out can't come back
      if new.isEmpty { keep(new) }
      if TourRun.shared.active && thread == nil && channelId == TourRun.shared.run?.homeChannel { TourRun.shared.composerText = new }
    }
    // Show me around's Try it types / or @ here
    .onChange(of: TourRun.shared.composerRequest) { _, r in
      guard let r, thread == nil, r.channelId == channelId else { return }
      text = r.text
      focused = r.focus
    }
    .onChange(of: attachTrigger) { pickingFiles = true }
    // this chat was opened again while its message was on its way: the words that went leave this box too
    .onChange(of: draftKey.flatMap { store.picks.went[$0] }) { _, now in
      guard let now, !sending else { return }
      let rest = PickStore.rest(text, after: now.words)
      guard rest != text else { return }
      text = rest
      keep(rest)
    }
    .onChange(of: callLive) { _, live in if live { dictation.stop() } }
    .onChange(of: focused) { _, on in onFocus(on) }
    .onChange(of: store.replying) { _, _ in if replyTarget != nil { focused = true } }
    .fullScreenCover(item: $viewing) { v in PickViewer(items: v.items, start: v.start) }
    .alert("Name of \(renaming?.n ?? 1)", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { pick in
      TextField("Name", text: $newName)
      Button("Save") { if let draftKey { store.picks.rename(pick.id, in: draftKey, to: newName) } }
      Button("Cancel", role: .cancel) {}
    }
    .fullScreenCover(isPresented: $takingPhoto) {
      CameraPicker { image in
        let stamp = Date().formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false)).replacingOccurrences(of: ":", with: "-")
        upload("Photo") {
          guard let jpeg = await Task.detached(priority: .userInitiated, operation: { image.jpegData(compressionQuality: 0.85) }).value else {
            throw API.Failure(status: 0, message: "Couldn't read that photo.")
          }
          return (jpeg, "Photo \(stamp).jpg", "image/jpeg")
        }
      }
      .ignoresSafeArea()
    }
    .photosPicker(isPresented: $pickingPhotos, selection: $photos, maxSelectionCount: 10, matching: .any(of: [.images, .videos]))
    .onChange(of: photos) { _, items in
      guard !items.isEmpty else { return }
      photos = []
      for item in items { upload("Photo") { try await photo(item) } }
    }
    .fileImporter(isPresented: $pickingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
      switch result {
      case .success(let urls):
        for url in urls {
          upload(url.lastPathComponent) {
            (try await Store.read(url), url.lastPathComponent, UTType(filenameExtension: url.pathExtension)?.preferredMIMEType)
          }
        }
      case .failure(let e): error = e.localizedDescription
      }
    }
  }

  /** "Mention an agent": who you can @mention here, with what each one does. */
  private var mentionPicker: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Mention an agent").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.muted).padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 4)
      ForEach(suggestions) { suggestion in
        Button {
          let completed = ComposerMentions.inserting(suggestion.handle, into: text, caret: caret)
          text = completed.text
          moveCaret(to: completed.caret)
          focused = true
        } label: {
          HStack(spacing: 12) {
            if suggestion.actor.kind == .agent {
              AgentAvatar(agent: store.agent(suggestion.actor.id), size: 32, showStatus: false)
            } else {
              PersonAvatar(name: suggestion.name, size: 32, photo: store.photo(ofUser: suggestion.actor.id))
            }
            VStack(alignment: .leading, spacing: 0) {
              Text(suggestion.name).font(.system(size: 15, weight: .medium))
              Text(subtitle(suggestion)).font(.system(size: 13)).foregroundStyle(Palette.muted).lineLimit(1)
            }
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 16)
          .padding(.vertical, 8)
          .contentShape(Rectangle())
        }.buttonStyle(.plain)
      }
      Color.clear.frame(height: 6)
    }
    .glass(Corner.card)
    .accessibilityIdentifier("mention-picker")
  }

  private func subtitle(_ s: ComposerMentions.Suggestion) -> String {
    guard s.actor.kind == .agent, let node = channel?.team(agents: store.agents)?.nodes.first(where: { $0.agentId == s.actor.id }) else { return "@\(s.handle)" }
    return (node.role ?? "@\(s.handle)") + (node.lead ? " · leads" : "")
  }

  private func replyBar(_ target: ReplyTarget) -> some View {
    HStack(spacing: 10) {
      Image(systemName: "arrowshape.turn.up.left").font(.system(size: 14)).foregroundStyle(Palette.muted)
      Rectangle().fill(Palette.text).frame(width: 2, height: 32)
      VStack(alignment: .leading, spacing: 0) {
        (Text("Replying to \(target.name)").font(.system(size: 13, weight: .semibold)) + Text(target.when.map { " · \($0)" } ?? "").font(.system(size: 13)).foregroundStyle(Palette.muted))
          .lineLimit(1)
        Text(target.snippet).font(.system(size: 13)).foregroundStyle(Palette.muted).lineLimit(1)
      }
      .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 4)
      Button { if let channelId { store.cancelReply(channel: channelId, thread: thread) } } label: {
        Image(systemName: "xmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.muted).frame(width: 40, height: 40).contentShape(Circle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Cancel reply")
    }
    .padding(.leading, 14).padding(.trailing, 4).padding(.vertical, 4)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.cardBorder))
  }

  /** What's attached so far, each with a way to take it off again. */
  private var attachments: some View {
    VStack(alignment: .trailing, spacing: 4) {
      Text("Draft saved").font(.system(size: 12)).foregroundStyle(Palette.faint)
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 8) {
          ForEach(files) { f in
            HStack(spacing: 8) {
              Image(systemName: UploadedFile.isImage(f.name) ? "photo" : "doc").foregroundStyle(Palette.muted)
              VStack(alignment: .leading, spacing: 0) {
                Text(f.name).font(.system(size: 13, weight: .medium)).lineLimit(1).frame(maxWidth: 140, alignment: .leading)
                if let size = f.size { Text(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file)).font(.system(size: 12)).foregroundStyle(Palette.muted) }
              }
              Button { files.removeAll { $0.id == f.id } } label: { Image(systemName: "xmark").font(.system(size: 12, weight: .semibold)).foregroundStyle(Palette.muted).frame(width: 32, height: 32).contentShape(Circle()) }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove \(f.name)")
            }
            .padding(.leading, 12).padding(.trailing, 4).padding(.vertical, 6)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.cardBorder))
          }
          ForEach(uploading) { p in
            HStack(spacing: 8) {
              ProgressView().controlSize(.small)
              VStack(alignment: .leading, spacing: 0) {
                Text(p.name).font(.system(size: 13, weight: .medium)).lineLimit(1).frame(maxWidth: 140, alignment: .leading)
                Text("Uploading").font(.system(size: 12)).foregroundStyle(Palette.muted)
              }
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Palette.cardBorder))
            .accessibilityLabel("Uploading \(p.name)")
          }
        }
      }
    }
  }

  private func upload(_ label: String, _ read: @escaping () async throws -> (Data, String, String?)) {
    let pending = Pending(name: label)
    uploading.append(pending)
    error = nil
    // one at a time: ten videos read at once don't fit in memory
    let before = lastUpload
    lastUpload = Task {
      await before?.value
      do {
        let (data, name, mime) = try await read()
        files.append(try await store.uploadFile(data, name: name, mime: mime, channelId: channelId))
      } catch { self.error = error.localizedDescription }
      uploading.removeAll { $0.id == pending.id }
    }
  }

  /** A photo or video from the library; photos go up as JPEG, so every app (and the web) can show them. */
  private func photo(_ item: PhotosPickerItem) async throws -> (Data, String, String?) {
    let type = item.supportedContentTypes.first
    let movie = type?.conforms(to: .movie) == true
    guard let data = movie ? try await PickedMovie.data(item) : try await item.loadTransferable(type: Data.self) else { throw API.Failure(status: 0, message: "Couldn't read that \(movie ? "video" : "photo").") }
    let stamp = Date().formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false)).replacingOccurrences(of: ":", with: "-")
    if type?.conforms(to: .image) == true, ![UTType.png, .gif, .jpeg].contains(where: { type?.conforms(to: $0) == true }),
       let jpeg = await Task.detached(priority: .userInitiated, operation: { UIImage(data: data)?.jpegData(compressionQuality: 0.85) }).value {
      return (jpeg, "Photo \(stamp).jpg", "image/jpeg")
    }
    let ext = type?.preferredFilenameExtension ?? "jpg"
    return (data, "\(type?.conforms(to: .movie) == true ? "Video" : "Photo") \(stamp).\(ext)", type?.preferredMIMEType)
  }

  static func restoringFailedText(_ failed: String, current: String) -> String {
    current.isEmpty ? failed : current
  }

  /**
   * With something pointed at, everything stays in the box until it has all gone: a picture or the message can still be
   * refused. Only what went then leaves it.
   */
  private func sendPointed(_ body: String, _ pointed: [DraftPick]) {
    let typed = text, attached = files, quoted = replyTarget, key = draftKey, store = store
    let opensModel = body.lowercased() == "/model" && onModelCommand != nil
    if let key, !store.picks.begin(key) { return }
    dictation.stop()
    sending = true
    error = nil
    Task {
      do {
        try await send(body, attached.map(\.id), quoted?.id, pointed)
        var rest = PickStore.rest(text, after: typed)
        if let key { rest = store.picks.sent(Set(pointed.map(\.id)), from: key, text: rest) }
        text = rest
        // saved outright, box on screen or not, so a draft that has gone out can't come back
        kept = rest
        if let key { ComposerDrafts.save(rest, key: key); store.picks.end(key, words: typed) }
        files.removeAll { f in attached.contains { $0.id == f.id } }
        if let channelId, let quoted, store.replyTarget(channel: channelId, thread: thread) == quoted { store.cancelReply(channel: channelId, thread: thread) }
        if opensModel { onModelCommand?() }
      } catch {
        if let key { store.picks.failed(key, error.localizedDescription) } else { self.error = error.localizedDescription }
      }
      sending = false
    }
  }

  private func submit() {
    let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !blocked else { return }
    if !picks.isEmpty { return sendPointed(body, picks) }
    let attached = files
    let quoted = replyTarget
    let opensModel = body.lowercased() == "/model" && onModelCommand != nil
    dictation.stop()
    sending = true
    error = nil
    text = ""
    files = []
    if let channelId { store.cancelReply(channel: channelId, thread: thread) }
    Task {
      do {
        try await send(body, attached.map(\.id), quoted?.id, [])
        if opensModel { onModelCommand?() }
      } catch {
        self.error = error.localizedDescription
        text = Self.restoringFailedText(body, current: text)
        files = attached + files
        if let channelId, let quoted, store.replyTarget(channel: channelId, thread: thread) == nil { store.replying[ComposerDrafts.key(channel: channelId, thread: thread)] = quoted }
      }
      sending = false
    }
  }
}

extension View {
  /** Where the + menu's rows lead from a chat: the agent's computer, or adding a device. */
  func plusDestinations(_ to: Binding<PlusRows.Destination?>, box: String?) -> some View { modifier(PlusDestinations(to: to, box: box)) }
}

private struct PlusDestinations: ViewModifier {
  @Binding var to: PlusRows.Destination?
  /** the message box it's from (PickStore): what's pointed at there comes back to it */
  var box: String?

  func body(content: Content) -> some View {
    content
      .navigationDestination(item: Binding(get: { to == .device ? nil : to }, set: { to = $0 })) { d in
        switch d {
        case .computer(let computerId, let agentId): ComputerDetail(computerId: computerId, agentId: agentId, box: box)
        case .teach(let computerId, let agentId): ComputerDetail(computerId: computerId, agentId: agentId, start: .teach, box: box)
        case .device: EmptyView()
        }
      }
      .sheet(isPresented: Binding(get: { to == .device }, set: { if !$0 { to = nil } })) { AddDeviceSheet() }
  }
}

enum ComposerMentions {
  struct Suggestion: Identifiable, Equatable {
    var actor: Actor
    var name: String
    var handle: String
    var id: String { "\(actor.kind.rawValue):\(actor.id)" }
  }

  private static func range(_ text: String, caret: Int) -> Range<String.Index>? {
    guard caret >= 0, let end = text.index(text.startIndex, offsetBy: caret, limitedBy: text.endIndex) else { return nil }
    // back over the letters of a handle to its @, at the start or after a space. Not a regular expression over
    // everything before the caret: this runs on every key, and a pasted draft can be a whole document
    var i = end
    while i > text.startIndex {
      i = text.index(before: i)
      let c = text[i]
      if c == "@" { return i == text.startIndex || text[text.index(before: i)].isWhitespace ? i..<end : nil }
      guard c.isASCII, c.isLetter || c.isNumber || c == "_" || c == "-" else { return nil }
    }
    return nil
  }

  static func query(_ text: String, caret: Int) -> String? {
    range(text, caret: caret).map { String(text[$0].dropFirst()) }
  }

  static func suggestions(_ text: String, caret: Int, agents: [Agent], people: [Member]) -> [Suggestion] {
    guard let word = query(text, caret: caret)?.lowercased() else { return [] }
    let candidates = agents.map { Suggestion(actor: Actor(kind: .agent, id: $0.id), name: $0.name, handle: $0.handle) } +
      people.compactMap { p in personHandle(p).map { Suggestion(actor: Actor(kind: .user, id: p.id), name: p.name, handle: $0) } }
    return Array(candidates.filter { $0.handle.lowercased().hasPrefix(word) || $0.name.lowercased().hasPrefix(word) }.prefix(6))
  }

  /** What the hub notifies a person for: their preferred name, else their first name (one word either way). */
  static func personHandle(_ p: Member) -> String? {
    let word = { (s: String?) in s?.split(whereSeparator: \.isWhitespace).first.map(String.init) }
    return word(p.preferredName) ?? word(p.name)
  }

  static func inserting(_ handle: String, into text: String, caret: Int) -> (text: String, caret: Int) {
    guard let range = range(text, caret: caret) else { return (text, caret) }
    let before = String(text[..<range.lowerBound]) + "@\(handle) "
    return (before + text[range.upperBound...], before.count)
  }
}

