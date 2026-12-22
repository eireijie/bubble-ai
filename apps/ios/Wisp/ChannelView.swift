import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct ThreadRef: Hashable {
  var channelId: String
  var rootId: String
  /** the thread it was opened from, when it's a sub-thread opened from its parent (so "back up" just goes back) */
  var from: String? = nil
}

struct ChannelView: View {
  @Environment(Store.self) private var store
  var channel: Channel
  /** text to start the message with (a request to try a skill) */
  var draft = ""
  @State private var error: String?
  @State private var loadingEarlier = false
  @State private var call: CallController?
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
  @State private var screen: String?
  /** what the agent in a DM runs on: the line over the message box and the ring in the header */
  @State private var run = RunInfo()
  @State private var showRun = false
  /** the first batch of messages has settled: from here a new message animates in */
  @State private var settled = false
  /** scrolled up away from the newest message: the ↓ shows (round 11) */
  @State private var away = false
  @State private var jumpDown = 0
  /** where the chat is scrolled: following the end goes to its real edge, not to a row's guessed place */
  @State private var position = ScrollPosition(idType: String.self)
  /** you just sent something: the chat follows it (and the note the hub may post right after it) to the end */
  @State private var justSent = false
  /** the chat holds its end: rows measured late can't push it away, until you scroll up yourself */
  @State private var stuckToEnd = true
  /** stops the hold above from chasing a height that flips back and forth (ChatScroll.EndHold) */
  @State private var endHold = ChatScroll.EndHoldBox()
  /** the scroll geometry as last seen, kept out of the view's state so scrolling doesn't redraw the chat */
  @State private var lastFrame = ChatScroll.LastFrame()
  /** "Show earlier messages" is loading: the message you were reading, to keep in its place on screen */
  @State private var keepPlace: ChatScroll.Keep?
  /** where the first message sits on screen, to keep it there when earlier ones load above it */
  @State private var rows = ChatScroll.FirstRow()
  /** keeps the end in view while a reply streams in, throttled (ChatScroll.StreamFollow) */
  @State private var follower = StreamFollower()
  /** the agent's panel (board 10): how far it has slid in, while dragging and once open */
  @State private var drag: CGFloat = 0
  @State private var panelOpen = false
  @Environment(\.dismiss) private var dismiss
  @ReduceMotion private var reduceMotion

  private var current: Channel { store.channels.first { $0.id == channel.id } ?? channel }

  private var list: [Message] { store.messages[channel.id] ?? [] }
  /** the newest message is yours: sending always brings you to the end */
  private var lastIsMine: Bool { list.last?.author == Actor(kind: .user, id: store.me?.id ?? "") }
  /** agents working in some thread here, to show on that thread's row */
  private var inThreads: [Agent] { store.working(in: channel.id).filter { store.activityThread[$0.id] != nil } }

  var body: some View {
    // the messages over the message bar, in a plain stack: a bottom safe-area inset made SwiftUI measure every
    // row of the lazy list again whenever the bar, the keyboard or the chat changed, and long chats hung the app
    VStack(spacing: 0) {
      messages
      bottomBar
    }
    .toolbar(.hidden, for: .tabBar)
    .toolbar(.hidden, for: .navigationBar)
    // one background (round 9): the chat's own, else the default, behind everything on screen
    .background { ChatWallView(background: store.background(of: current)) }
    .environment(\.hasWall, true)
    .safeAreaInset(edge: .top, spacing: 0) {
      VStack(spacing: 6) {
        chrome
        // it can't answer until its harness is signed in where it runs: say so before anyone writes
        if current.archivedAt == nil, let agent = store.dmAgent(current), agent.signIn != nil { AgentSignInBar(agent: agent).padding(.bottom, 4) }
        // its harness isn't on the device it runs on: every reply would fail, so say it and offer Install
        if current.archivedAt == nil, let agent = store.dmAgent(current), let node = store.missingHarness(agent) { HarnessMissingBar(agent: agent, node: node).padding(.bottom, 4) }
        // a call shrunk from full screen sits under the top bar
        if let call, !call.expanded { CallBar(call: call).transition(reduceMotion ? .opacity : .scale(scale: 0.92, anchor: .top).combined(with: .move(edge: .top)).combined(with: .opacity)) }
      }.animation(Motion.pick(Motion.pop, reduceMotion), value: call?.expanded)
    }
    .callLifecycle(call)
    .navigationDestination(isPresented: $showDetails) {
      if let agent = store.dmAgent(current) { AgentPage(agent: agent) } else { TeamInfoPage(channel: current) }
    }
    .navigationDestination(isPresented: $showTeam) { ChannelTeamScreen(channel: current) }
    .fullScreenCover(isPresented: Binding(get: { call?.expanded == true }, set: { if !$0 { call?.expanded = false } })) {
      if let call { CallScreen(call: call) }
    }
    .sheet(item: $tool) { ChatToolSheet(tool: $0, channelId: channel.id) }
    .sheet(isPresented: $searching) { ChatSearchSheet(messages: list) { jumpTo = $0 } }
    .navigationDestination(item: $screen) { ComputerDetail(computerId: $0) }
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
    .task(id: channel.id) {
      settled = false
      stuckToEnd = true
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
    .messageActionsHost()
    .modifier(AgentPanelHost(agent: store.dmAgent(current), drag: $drag, open: $panelOpen) {
      if let agent = store.dmAgent(current) {
        AgentPanel(agent: agent, channelId: channel.id, context: run.context?.fraction, close: { closePanel() }, search: { closePanel(); searching = true },
                   access: { closePanel(); tool = .access(agent) }, contextTool: { closePanel(); tool = .context(agent) }, profile: { closePanel(); showDetails = true })
      }
    })
  }

  /** The messages, newest at the bottom. */
  private var messages: some View {
    ScrollViewReader { proxy in
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        if list.count >= 80 && !noEarlier {
          Button(loadingEarlier ? "Loading…" : "Show earlier messages") {
            loadingEarlier = true
            // the earlier batch goes in above: hold what you're reading in place while it (and this button) settle
            stuckToEnd = false
            keepPlace = ChatScroll.Keep(anchorId: rows.firstId, below: rows.firstTop.map { $0 - lastFrame.value.offset })
            Task {
              do {
                noEarlier = !(try await store.loadEarlier(channel.id))
                error = nil
              } catch { self.error = error.localizedDescription }
              loadingEarlier = false
              try? await Task.sleep(for: .milliseconds(1000))
              keepPlace = nil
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
        ForEach(Array(list.enumerated()), id: \.element.id) { i, m in
          let prev = i > 0 ? list[i - 1] : nil
          let next = i + 1 < list.count ? list[i + 1] : nil
          let chat = ChatFormat.startsChat(prev, m)
          let stamp = chat || ChatFormat.needsStamp(prev, m)
          if chat { ChatDivider(date: m.date, onContinue: continueAction(m.conversationId)) }
          else if stamp { TimeDivider(date: m.date) }
          MessageRow(message: m, compact: !stamp && ChatFormat.groups(prev, m), last: next == nil || ChatFormat.breaks(m, next!) || !ChatFormat.groups(m, next!), replies: store.replyCounts[m.id] ?? 0,
            thread: ThreadRef(channelId: channel.id, rootId: m.id), working: inThreads.filter { store.activityThread[$0.id] == m.id || (store.activityPath[$0.id] ?? []).contains(m.id) })
            .arrival(mine: m.author == Actor(kind: .user, id: store.me?.id ?? ""))
            .modifier(KeptRow(tracked: i == 0 || m.id == keepPlace?.anchorId) { y in
              keptRowMoved(m.id, top: y, first: i == 0, rows: rows, keep: keepPlace, frame: lastFrame.value, position: &position)
            })
        }
        // the live part of the chat (working avatars, replies being written) reads the streamed words in its
        // own child views; this body only sees which runs exist, so a streamed word doesn't rebuild the list above
        WorkingRows(channel: current)
        ForEach(store.streamingIds(in: channel.id, thread: nil), id: \.self) { LiveReplyRow(runId: $0).workingArrival() }
        Color.clear.frame(height: 1).id(Bottom.id)
      }
      .coordinateSpace(.named(ChatScroll.space))
      // 8 of its own + the 8 the bottom safe-area inset used to add as its default spacing (Bottom.barGap)
      .padding(.bottom, 8 + Bottom.barGap)
      .messageArrivals(list.last?.id, settled: settled)
      .messageArrivals(store.streamingIds(in: channel.id, thread: nil), settled: settled)
    }
    .defaultScrollAnchor(.bottom)
    .scrollPosition($position)
    .onScrollGeometryChange(for: ChatScroll.Frame.self) { ChatScroll.Frame($0) } action: { old, new in
      lastFrame.value = new
      settleKept(rows: rows, keep: keepPlace, frame: new, position: &position)
      // the keyboard (or a taller message bar) came up while you were at the end: keep the end above it
      if ChatScroll.keepsEnd(old: old, new: new) { followEnd() }
    }
    // only band changes reach the action, and `away` is set without an animation: an animated change here
    // went into the scroll view's own layout pass, which re-measured the lazy list on every flip
    .onScrollGeometryChange(for: ChatScroll.Band.self) { ChatScroll.band(ChatScroll.distance($0)) } action: { _, band in
      let now = ChatScroll.away(band, was: away)
      if now != away { away = now }
      follower.state.away = now
    }
    .followsStreaming(follower, height: { height in
      // a lazy stack measures tall rows (a long reply, a code block) only as they come into view, so the content
      // keeps growing after the jump to the end and the end slides away; until you scroll yourself, keep it in
      // view. Not while a reply streams in here: the follower does that, throttled (StreamWatch)
      if stuckToEnd, store.streamingIds(in: channel.id, thread: nil).isEmpty, endHold.value.follows(height) { Bottom.follow(&position) }
    }, dragged: {
      stuckToEnd = false; keepPlace = nil
    }, stopped: { geometry in
      // scrolled back down to the end yourself: it holds the end again
      let frame = ChatScroll.Frame(geometry)
      if frame.settled { stuckToEnd = frame.atEnd }
    })
    .background { StreamWatch(channelId: channel.id, thread: nil, position: $position, follower: follower) }
    .onChange(of: jumpDown) { followEnd() }
    // earlier messages came in above: go to the one you were reading, then KeptRow puts it where you saw it
    .onChange(of: list.first?.id) { if let id = keepPlace?.anchorId { keepPlace?.found = lastFrame.value.offset; proxy.scrollTo(id, anchor: .top) } }
    .onChange(of: list.last?.id) {
      // the first batch always lands at the end; after that, only follow when you're at the end or it's yours
      if !settled || ChatScroll.follows(away: away, mine: lastIsMine || justSent) { followEnd() }
    }
    // a lazy stack measures tall rows (a long reply) only as they're laid out, so the first scroll
    // to the end can land past it and show nothing; settle on the real end once layout is done
    .task(id: list.last?.id) {
      try? await Task.sleep(for: .milliseconds(300))
      if Task.isCancelled { return }
      if !settled || ChatScroll.follows(away: away, mine: lastIsMine || justSent) { followEnd() }
      justSent = false
    }
    .environment(\.scrollToMessage) { id in
      stuckToEnd = false
      proxy.scrollTo(id, anchor: .center)
      flashed = id
      Task { try? await Task.sleep(for: .milliseconds(1400)); if flashed == id { flashed = nil } }
    }
    .onChange(of: jumpTo) { _, id in
      guard let id else { return }
      stuckToEnd = false
      proxy.scrollTo(id, anchor: .center)
      flashed = id
      jumpTo = nil
      Task { try? await Task.sleep(for: .milliseconds(1400)); if flashed == id { flashed = nil } }
    }
    .environment(\.flashedMessage, flashed)
    }
    .scrollDismissesKeyboard(.interactively)
    // ↓ jumps to the newest message (board 10); it floats over the list, so showing it never resizes the list
    .overlay(alignment: .bottom) {
      ZStack {
        if away && !typing && current.archivedAt == nil {
          Button { jumpDown += 1 } label: {
            Image(systemName: "chevron.down").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
              // not interactive glass: inside a Button that glass takes the tap for itself and the jump never ran
              .frame(width: 38, height: 38).glassCircle(interactive: false).contentShape(Circle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Jump to the newest message")
          .accessibilityIdentifier("chat-jump")
          .padding(.bottom, 6)
          .transition(.opacity)
        }
      }
      // only the button fades; the animation is scoped to it, so it never reaches the list
      .animation(.easeOut(duration: 0.15), value: away)
    }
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
        ActivityPill(channel: current)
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

  /** To the end, and hold it there while late-measured rows settle. */
  private func followEnd() {
    stuckToEnd = true
    endHold.value.reset()
    follower.reset()
    Bottom.follow(&position)
  }

  private var composer: some View {
    Composer(placeholder: placeholder, channelId: channel.id, refresh: list.count, draft: draft, attachTrigger: attachTrigger, send: { text, files, replyTo in
            justSent = true
            do { try await store.send(text, in: channel.id, files: files, replyTo: replyTo) } catch { justSent = false; throw error }
          }, onModelCommand: store.dmAgent(current).map { _ in { showRun = true } }, callLive: call != nil,
          onCall: store.dmAgent(current) != nil && canCall && call == nil ? { startCall() } : nil, callName: store.dmAgent(current)?.name,
          onFocus: { on in withAnimation(Motion.pick(Motion.soft, reduceMotion)) { typing = on } })
    .tourTarget("composer")
    // Show me around starts from the chat that's open
    .onAppear { TourRun.shared.openChannel = channel.id }
    .onDisappear { if TourRun.shared.openChannel == channel.id { TourRun.shared.openChannel = nil } }
  }

  /** only really leaving the chat hangs up; opening a thread, the profile or the full-screen call doesn't */
  private var hangUpWhenLeaving: some View {
    LeavingWatcher { if let call { call.end(store: store); self.call = nil } }.frame(width: 0, height: 0)
  }

  private func startCall() {
    guard let agent = store.dmAgent(current), call == nil else { return }
    let started = CallController(agent: agent, channel: current)
    started.onHangUp = { call = nil }
    call = started
    Task { await started.begin(store: store) }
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

  /** the top of a chat, with no bar: back on the left, the bubble centred with its name in a small pill under it, call and ... on the right */
  private var chrome: some View {
    // the right side is the ... (44) and, in a DM, the context ring (30 + 6 between)
    // a chat with one agent (board 10): back, then its face over its name, nothing on the right; the rest is in its panel (swipe left)
    let dm = store.dmAgent(current) != nil
    return TopBar(inset: 58) {
      CircleButton(symbol: "chevron.left", label: "Back", id: "chat-back") { dismiss() }
    } center: {
      Button { showDetails = true } label: {
        VStack(spacing: 4) {
          if let agent = store.dmAgent(current) { AgentAvatar(agent: agent, size: 46, showStatus: false, chat: current.id) }
          else { TeamGhosts(agents: teamAgents, seed: current.name, size: 40, iconFileId: current.settings?.iconFileId) }
          HStack(spacing: 3) {
            Text(store.title(of: current)).font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
            Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold)).foregroundStyle(Palette.faint)
          }
          .padding(.horizontal, 10).frame(height: 24)
          .fixedSize(horizontal: false, vertical: true)
          .glassPill(interactive: false)
          if current.archivedAt != nil { Text("Archived").font(.system(size: 11)).foregroundStyle(Palette.muted) }
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(store.dmAgent(current) != nil ? "\(store.title(of: current)), open profile" : "\(current.label), team info")
      .accessibilityIdentifier("chat-title")
      .tourTarget(store.dmAgent(current) != nil ? "agent-pill" : "team-pill")
    } trailing: {
      if !dm {
      Menu {
        Group {
          Menu("Notify me", systemImage: "bell") {
            Picker("Notify me", selection: Binding(get: { current.notify ?? "default" }, set: { v in Task { try? await store.setChannelPrefs(channel.id, ["notify": AnyEncodable(v)]) } })) {
              Text("Every message").tag("all")
              Text("Just what's for me").tag("default")
              Text("Mute").tag("mute")
            }
          }
          Button("How the team works", systemImage: "point.3.connected.trianglepath.dotted") { showTeam = true }
          Button("Search in chat", systemImage: "magnifyingglass") { searching = true }
          Button((current.starred ?? false) ? "Unpin from the top" : "Pin to the top", systemImage: "pin") {
            Task { try? await store.setChannelPrefs(channel.id, ["starred": AnyEncodable(!(current.starred ?? false))]) }
          }
        }
      } label: { CircleLabel(symbol: "ellipsis") }
        .accessibilityLabel("More").accessibilityIdentifier("chat-more")
        .tourTarget("chat-more")
      }
    }
    .background(alignment: .top) { HeaderBackdrop() }
    .background { hangUpWhenLeaving }
  }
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
 * A thread. Any reply in it can start a thread of its own (a sub-thread), which shows its reply
 * count and who's working in it; a sub-thread links back up to the thread it came from. A step
 * Bubble AI handed out opens as its own thread, headed "Handed to Pappy".
 */
struct ThreadView: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var ref: ThreadRef
  @State private var loading = false
  @State private var loadingEarlier = false
  @State private var earlierFailed = false
  @State private var error: String?
  @State private var flashed: String?
  @State private var position = ScrollPosition(idType: String.self)
  @State private var lastFrame = ChatScroll.LastFrame()
  /** "Show earlier messages" is loading: the message you were reading, to keep in its place on screen */
  @State private var keepPlace: ChatScroll.Keep?
  @State private var rows = ChatScroll.FirstRow()
  /** the first batch of replies has settled: from here a new one animates in */
  @State private var settled = false
  /** in a DM's thread, what the agent runs on: the same quiet line over the message box */
  @State private var run = RunInfo()
  @State private var showRun = false
  /** keeps the end in view while a reply streams in, throttled (ChatScroll.StreamFollow) */
  @State private var follower = StreamFollower()

  private var root: Message? { store.message(ref.rootId, in: ref.channelId) }
  private var replies: [Message] { store.threads[ref.rootId] ?? [] }
  /** the same count the chat shows, so an unloaded thread never says a false "0" */
  private var threadCountLine: String {
    let n = max(store.threads[ref.rootId]?.count ?? 0, store.replyCounts[ref.rootId] ?? 0)
    return n == 1 ? "1 reply" : "\(n) replies"
  }
  /** the thread this one branched off from */
  private var parent: String? { root?.threadId }
  private var below: [Agent] { store.working(in: ref.channelId, thread: ref.rootId).filter { store.activityThread[$0.id] != ref.rootId } }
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
    .background { ChatWallView(background: store.background(of: store.channels.first { $0.id == ref.channelId })) }
    .environment(\.hasWall, true)
    .safeAreaInset(edge: .top, spacing: 0) { chrome.background(alignment: .top) { HeaderBackdrop() } }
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
  }

  /** The thread's root and its replies, newest at the bottom. */
  private var messages: some View {
    ScrollViewReader { proxy in
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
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
        if store.threads[ref.rootId] != nil && !store.noEarlierThreads.contains(ref.rootId) {
          Button(loadingEarlier ? "Loading…" : "Show earlier messages") {
            Task { await loadEarlier() }
          }
          .disabled(loadingEarlier || loading)
          .font(.footnote)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 10)
        }
        if let root {
          if let task = handoffTask { HandoffBrief(message: root, taskId: task) } else { ThreadRoot(message: root) }
          HStack {
            Text(threadCountLine).font(.system(size: 13)).foregroundStyle(Palette.muted)
            VStack { Rectangle().fill(Palette.separator).frame(height: 1) }
          }
          .padding(.horizontal, 18)
          .padding(.vertical, 8)
        }
        ForEach(Array(replies.enumerated()), id: \.element.id) { i, m in
          let prev = i > 0 ? replies[i - 1] : nil
          let next = i + 1 < replies.count ? replies[i + 1] : nil
          let stamp = i > 0 && ChatFormat.needsStamp(prev, m)
          if stamp { TimeDivider(date: m.date) }
          MessageRow(message: m, compact: !stamp && ChatFormat.groups(prev, m), last: next == nil || ChatFormat.breaks(m, next!) || !ChatFormat.groups(m, next!), replies: store.replyCounts[m.id] ?? 0,
            thread: ThreadRef(channelId: ref.channelId, rootId: m.id, from: ref.rootId),
            working: below.filter { store.activityThread[$0.id] == m.id || (store.activityPath[$0.id] ?? []).contains(m.id) },
            composerThread: ref.rootId)
            .arrival(mine: m.author == Actor(kind: .user, id: store.me?.id ?? ""))
            .modifier(KeptRow(tracked: i == 0 || m.id == keepPlace?.anchorId) { y in
              keptRowMoved(m.id, top: y, first: i == 0, rows: rows, keep: keepPlace, frame: lastFrame.value, position: &position)
            })
        }
        ForEach(store.streamingIds(in: ref.channelId, thread: ref.rootId), id: \.self) { LiveReplyRow(runId: $0).workingArrival() }
        Color.clear.frame(height: 1).id(Bottom.id)
      }
      .coordinateSpace(.named(ChatScroll.space))
      .padding(.bottom, Bottom.barGap)
      .messageArrivals(replies.last?.id, settled: settled)
      .messageArrivals(store.streamingIds(in: ref.channelId, thread: ref.rootId), settled: settled)
    }
    .defaultScrollAnchor(.bottom)
    .scrollPosition($position)
    // the keyboard (or a taller message bar) came up while you were at the end: keep the end above it
    .onScrollGeometryChange(for: ChatScroll.Frame.self) { ChatScroll.Frame($0) } action: { old, new in
      lastFrame.value = new
      settleKept(rows: rows, keep: keepPlace, frame: new, position: &position)
      if ChatScroll.keepsEnd(old: old, new: new) { Bottom.follow(&position) }
    }
    .onScrollGeometryChange(for: ChatScroll.Band.self) { ChatScroll.band(ChatScroll.distance($0)) } action: { _, band in
      follower.state.away = ChatScroll.away(band, was: follower.state.away)
    }
    .followsStreaming(follower, dragged: { keepPlace = nil })
    // only this thread's reply being written, in its own small view (StreamWatch), throttled
    .background { StreamWatch(channelId: ref.channelId, thread: ref.rootId, position: $position, follower: follower) }
    .onChange(of: replies.last?.id) { follower.reset(); Bottom.follow(&position) }
    // earlier replies came in above: go to the one you were reading, then KeptRow puts it where you saw it
    .onChange(of: replies.first?.id) { if let id = keepPlace?.anchorId { keepPlace?.found = lastFrame.value.offset; proxy.scrollTo(id, anchor: .top) } }
    .environment(\.scrollToMessage) { id in
      proxy.scrollTo(id, anchor: .center)
      flashed = id
      Task { try? await Task.sleep(for: .milliseconds(1400)); if flashed == id { flashed = nil } }
    }
    .environment(\.flashedMessage, flashed)
    }
    .scrollDismissesKeyboard(.interactively)
  }

  /** Under the replies: the message bar, or the archived note. */
  @ViewBuilder private var bottomBar: some View {
    if let channel, channel.archivedAt != nil {
      ArchivedBar(channel: channel)
    } else {
      VStack(spacing: 6) {
        if let ch = channel { ActivityPill(channel: ch, thread: ref.rootId) }
        VStack(alignment: .leading, spacing: 0) {
          Composer(placeholder: handoffAgent.map { "Reply to \($0.name)" } ?? "Reply…", channelId: ref.channelId, thread: ref.rootId, refresh: replies.count) { text, files, replyTo in
            try await store.send(text, in: ref.channelId, thread: ref.rootId, files: files, replyTo: replyTo)
          }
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

  private var chrome: some View {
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
        CircleButton(symbol: "stop.fill", label: "Stop \(agent.name)") { Task { try? await store.stopAgent(agent.id) } }
      }
    }
  }

  private func loadEarlier() async {
    loadingEarlier = true
    error = nil
    keepPlace = ChatScroll.Keep(anchorId: rows.firstId, below: rows.firstTop.map { $0 - lastFrame.value.offset })
    do {
      _ = try await store.loadEarlier(ref.channelId, thread: ref.rootId)
      earlierFailed = false
    } catch {
      earlierFailed = true
      self.error = "Couldn't load earlier messages."
    }
    loadingEarlier = false
    try? await Task.sleep(for: .milliseconds(1000))
    keepPlace = nil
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
        if !message.body.isEmpty { MarkdownText(message.body, edited: message.editedAt != nil) }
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

/** Reports where a message's top sits in the chat's content (not on screen, so scrolling alone doesn't report). */
struct KeptRow: ViewModifier {
  var tracked: Bool
  var moved: (CGFloat) -> Void
  func body(content: Content) -> some View {
    content.onGeometryChange(for: CGFloat?.self) { tracked ? $0.frame(in: .named(ChatScroll.space)).minY : nil } action: { y in
      if let y { moved(y) }
    }
  }
}

/** How a chat's scroll position is read. Pure, so it can be tested. */
extension ChatScroll {
  /**
   * How far from the end a chat is, in three bands. A scroll-geometry watcher reports only band changes,
   * not every point of scrolling, and the gap between `near` and `far` keeps the ↓ button from flickering
   * when the lazy list's measured height wobbles around one threshold.
   */
  enum Band: Equatable { case near, between, far }

  /** further than this from the end, the ↓ button shows */
  static let awayOn: CGFloat = 360
  /** closer than this, it goes again */
  static let awayOff: CGFloat = 240

  /** Points from what's on screen to the end of the content (0 at the end). */
  static func distance(contentHeight: CGFloat, offsetY: CGFloat, containerHeight: CGFloat, bottomInset: CGFloat = 0) -> CGFloat {
    contentHeight + bottomInset - (offsetY + containerHeight)
  }

  static func distance(_ g: ScrollGeometry) -> CGFloat {
    distance(contentHeight: g.contentSize.height, offsetY: g.contentOffset.y, containerHeight: g.containerSize.height, bottomInset: g.contentInsets.bottom)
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

  /**
   * When a reply streaming in should pull the chat to its end.
   *
   * It used to be every streamed chunk, animated, whether or not you were at the end. Each animated
   * scroll made the lazy list lay out and estimate rows again, the next chunk started another, and on a
   * long chat the main thread never caught up. Now:
   * - at most one follow per `interval`; a chunk inside it asks for one follow when the interval ends;
   * - none while you're away from the end, or after you've scrolled yourself until you're back at it;
   * - none when the content's height hasn't changed since the last follow (nothing new below);
   * - none once the height comes back to one it had at an earlier follow: the lazy list is flipping between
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
    var away = false
    /** the content's height as last laid out */
    var height: CGFloat = 0
    /** you scrolled yourself while it streamed: leave the scroll to you */
    private(set) var held = false
    /** the height came back to an earlier one: stop until something real happens */
    private(set) var looping = false
    private(set) var lastFollow: Double = -.infinity
    private(set) var followed: [CGFloat] = []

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

    /** You started dragging the chat. */
    mutating func userScrolled() { held = true }

    /** A scroll stopped this far from the end: back at the end, following starts again. */
    mutating func scrollStopped(distance: CGFloat) {
      if distance <= Self.atEnd { held = false }
    }

    /** Something real happened (a new message, a send, the ↓ button): follow again from here. */
    mutating func reset() {
      held = false
      looping = false
      followed = []
      lastFollow = -.infinity
    }
  }
}

/**
 * The first message moved in the content (or the one kept in place after "Show earlier messages" did): remember
 * where the first one is, and once earlier messages came in above and the chat went to the kept one, scroll so it
 * is back where it was on screen, and again as the earlier batch's guessed heights get measured.
 *
 * Not .scrollTargetLayout: with it the scroll position holds the message on top by id, and whenever the bar under
 * the chat changes height (a line more in the message bar, the keyboard) SwiftUI places that message again from a
 * layout it measures for a moment and keeps the offset when the lazy stack's own guesses come back, far past the
 * content: scrolled up, the chat showed nothing until you scrolled or sent (offset 931 -> 15779, content 6941).
 */
@MainActor func keptRowMoved(_ id: String, top: CGFloat, first: Bool, rows: ChatScroll.FirstRow, keep: ChatScroll.Keep?,
                             frame: ChatScroll.Frame, position: inout ScrollPosition) {
  if first { rows.firstId = id; rows.firstTop = top }
  guard let keep, keep.anchorId == id else { return }
  rows.keptTop = top
  settleKept(rows: rows, keep: keep, frame: frame, position: &position)
}

/** puts the kept message back where you saw it, once it's on screen (see ChatScroll.keptScroll) */
@MainActor func settleKept(rows: ChatScroll.FirstRow, keep: ChatScroll.Keep?, frame: ChatScroll.Frame, position: inout ScrollPosition) {
  guard let y = ChatScroll.keptScroll(keep: keep, top: rows.keptTop, frame: frame) else { return }
  // scrollTo(y:) counts from the content's top, the offset from the top of the screen under the top bar
  position.scrollTo(y: y + frame.topBar)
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
  /** where the chat is scrolled: a follow goes to the content's real end (Bottom.follow) */
  @Binding var position: ScrollPosition
  var follower: StreamFollower

  var body: some View {
    Color.clear.frame(width: 0, height: 0)
      .onChange(of: store.liveLength(in: channelId, thread: thread)) { follower.chunk { Bottom.follow(&position) } }
      // another conversation in the same view: what the follower knew (and any waiting follow) was the old one's
      .onChange(of: "\(channelId)\u{1F}\(thread ?? "")") { follower.reset() }
      .onDisappear { follower.cancel() }
      .accessibilityHidden(true)
  }
}

extension View {
  /** Tells the follower the content's height and when you scroll yourself; nothing here redraws the chat. */
  func followsStreaming(_ follower: StreamFollower, height changed: @escaping @MainActor (CGFloat) -> Void = { _ in },
                        dragged: @escaping @MainActor () -> Void = {}, stopped: @escaping @MainActor (ScrollGeometry) -> Void = { _ in }) -> some View {
    self
      .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
        follower.state.height = height
        changed(height)
      }
      .onScrollPhaseChange { _, phase, context in
        if phase == .interacting { follower.state.userScrolled(); dragged() }
        else if phase == .idle { follower.state.scrollStopped(distance: ChatScroll.distance(context.geometry)); stopped(context.geometry) }
      }
  }
}

/** The end of a conversation, where new messages scroll into view. */
enum Bottom {
  static let id = "bottom"
  /**
   * Straight to the end, without an animation. Scrolling to the end's row (an id) in a long lazy chat
   * aims at where the stack guesses that row is; the tall rows it measures on the way move the real end,
   * and it lands past the last message on an empty screen that stays empty until you touch it. The
   * content's own bottom edge has no guess in it. New messages still animate in themselves.
   */
  static func follow(_ position: inout ScrollPosition) {
    position.scrollTo(edge: .bottom)
  }

  /**
   * The space between the last message and the message bar that `.safeAreaInset(edge: .bottom)` added as
   * its default spacing (measured: 8 pt on iOS 26). The bar now sits under the list in a VStack, so the
   * list keeps that space as bottom padding instead, and nothing moves.
   */
  static let barGap: CGFloat = 8
}

/** When a chat follows new messages to its end, and when the ↓ shows. Pure, so it can be tested. */
enum ChatScroll {
  /** how far up from the end the ↓ appears */
  static let awayThreshold: CGFloat = 320

  /**
   * How far the end of the conversation is below what you can actually see above the message bar.
   * `visibleBottom` is the bottom of the scroll view's visible rect, which runs down behind the message bar
   * (and the keyboard); `bottomBar` is that bottom inset, taken off so the distance is true. At the end the
   * scroll view rests with the content's end right on top of the bar, so the distance is 0 whatever the bar's
   * height: the ↓ (which makes the bar taller) can't flip itself, and a short chat is never "away".
   */
  static func distanceFromEnd(content: CGFloat, visibleBottom: CGFloat, bottomBar: CGFloat) -> CGFloat {
    max(0, content - (visibleBottom - bottomBar))
  }

  /** The part of a scroll view's geometry the chat's end depends on. */
  struct Frame: Equatable {
    var content: CGFloat
    var visibleBottom: CGFloat
    var bottomBar: CGFloat
    /** the height you can see between the top and bottom bars */
    var container: CGFloat = 0
    var offset: CGFloat = 0
    /** the height of the bars over the chat's top */
    var topBar: CGFloat = 0
    init(content: CGFloat, visibleBottom: CGFloat, bottomBar: CGFloat, container: CGFloat = 0, offset: CGFloat = 0, topBar: CGFloat = 0) {
      self.content = content; self.visibleBottom = visibleBottom; self.bottomBar = bottomBar; self.container = container
      self.offset = offset; self.topBar = topBar
    }
    init(_ g: ScrollGeometry) {
      self.init(content: g.contentSize.height, visibleBottom: g.visibleRect.maxY, bottomBar: g.contentInsets.bottom,
                container: g.containerSize.height, offset: g.contentOffset.y, topBar: g.contentInsets.top)
    }
    /** how far the content's end is below the top of the message bar; below 0 it ends above the bar */
    var gap: CGFloat { content - (visibleBottom - bottomBar) }
    var distance: CGFloat { ChatScroll.distanceFromEnd(content: content, visibleBottom: visibleBottom, bottomBar: bottomBar) }
    /** the whole chat fits on screen */
    var fits: Bool { content <= container }
    /**
     * A long chat whose content ends well above the bar is a frame caught mid-layout (the lazy stack
     * re-estimating its unmeasured rows when the bar changes height reports a content thousands of points
     * short for a frame) or a bounce past the end. Nothing is decided from it.
     */
    var settled: Bool { fits || gap >= -ChatScroll.endSlack }
    var atEnd: Bool { fits || abs(gap) <= ChatScroll.endSlack }
    /** whether the ↓ shows; nil for a frame nothing should be decided from */
    var away: Bool? { settled ? ChatScroll.isAway(distance) : nil }
  }

  /** "Show earlier messages" was tapped: the message on top then, and how far below the visible top it sat. */
  struct Keep: Equatable {
    var anchorId: String?
    var below: CGFloat?
    /** the offset when the earlier batch came in and the chat set off to the kept message; nil before */
    var found: CGFloat?
  }

  /** The first message and its top in the content, as last laid out (a box, so tracking it doesn't redraw the chat). */
  final class FirstRow {
    var firstId: String?
    var firstTop: CGFloat?
    /** the kept message's top, as last laid out */
    var keptTop: CGFloat?
  }

  /** the chat's content, where a message's top is measured from */
  static let space = "chat-content"

  /**
   * The offset that shows a message whose top is at `rowTop` in the content `below` points under the visible top:
   * what keeps your place as earlier messages (and the lazy stack's guesses at their heights) move it down.
   */
  static func keptOffset(rowTop: CGFloat, below: CGFloat) -> CGFloat { rowTop - below }

  /**
   * Where to scroll so the kept message sits where you saw it, or nil to leave the chat be. Only once the earlier
   * batch is in and the chat went to that message (`found`), and only while it's on screen: off screen, a lazy
   * stack's top for it is a guess from rows it hasn't measured, and scrolling there lands somewhere else.
   */
  static func keptScroll(keep: Keep?, top: CGFloat?, frame: Frame) -> CGFloat? {
    // until the chat has moved off the offset it had when the batch came in, the tops reported are the old layout's
    guard let keep, let found = keep.found, frame.offset != found, let below = keep.below, let top else { return nil }
    guard top >= frame.offset, top < frame.visibleBottom else { return nil }
    let y = keptOffset(rowTop: top, below: below)
    return abs(y - frame.offset) > 0.5 ? y : nil
  }

  /** A box for the latest Frame: writing it on every scrolled point doesn't make SwiftUI redraw the chat. */
  final class LastFrame {
    var value = Frame(content: 0, visibleBottom: 0, bottomBar: 0)
  }

  /**
   * Whether a change in the content's height should pull a chat that holds its end back to the end.
   *
   * Going to the end makes the lazy stack lay out other rows, which can change the height it reports, which
   * asks for the end again. Usually that settles in a few steps. Sometimes it doesn't: the stack reports one
   * height at one offset and another at the next (3594, 3649, 3594, ...), each scroll causing the next change
   * inside the same frame, and the app hangs on opening the chat. A height that comes back is that loop:
   * stop following until something real happens (a message, a send, the down button), which resets this.
   */
  struct EndHold: Equatable {
    static let remembered = 6
    private(set) var recent: [CGFloat] = []
    private(set) var looping = false

    mutating func follows(_ height: CGFloat) -> Bool {
      if looping { return false }
      if recent.contains(height) { looping = true; return false }
      recent.append(height)
      if recent.count > Self.remembered { recent.removeFirst() }
      return true
    }

    mutating func reset() { recent = []; looping = false }
  }

  /** A box for the EndHold: changing it while the chat scrolls doesn't make SwiftUI redraw the chat. */
  final class EndHoldBox {
    var value = EndHold()
  }

  /** how close to the end still counts as at it (a scroll can settle a fraction of a point short) */
  static let endSlack: CGFloat = 2

  /**
   * The bar under the chat changed height (the keyboard opened or closed, the message bar grew):
   * if you were at the end before, the end should stay in view above it. Scrolled up, you stay put.
   * The bar sits under the list (not in a bottom inset), so its height shows as the list's own height.
   */
  static func keepsEnd(old: Frame, new: Frame) -> Bool {
    (old.bottomBar != new.bottomBar || old.container != new.container) && old.settled && old.atEnd
  }

  static func isAway(_ distance: CGFloat) -> Bool { distance > awayThreshold }

  /** A new message scrolls the chat to it when you're at the end, or when you sent it. */
  static func follows(away: Bool, mine: Bool) -> Bool { mine || !away }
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
  var send: (String, [String], String?) async throws -> Void
  /** a plain "/model" opens the model sheet after it's sent */
  var onModelCommand: (() -> Void)? = nil
  /** a call is on: dictating would take the microphone and speaker away from it */
  var callLive = false
  /** a 1:1 chat: with the field empty, the round button calls the agent instead of sending */
  var onCall: (() -> Void)? = nil
  var callName: String? = nil
  /** told when the field gains or loses focus (the chat tucks its extras away while you type) */
  var onFocus: (Bool) -> Void = { _ in }
  @State private var dictation = Dictation()
  @State private var dictationBase = ""
  @State private var text = ""
  @State private var selection: TextSelection?
  @State private var files: [UploadedFile] = []
  @State private var uploading: [Pending] = []
  @State private var sending = false
  @State private var error: String?
  @State private var pickingPhotos = false
  @State private var pickingFiles = false
  @State private var takingPhoto = false
  @State private var photos: [PhotosPickerItem] = []
  @State private var slash = SlashMenuModel()
  @FocusState private var focused: Bool
  @ReduceMotion private var reduceMotion

  struct Pending: Identifiable, Equatable { var id = UUID(); var name: String }

  private var empty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && files.isEmpty }
  private var blocked: Bool { empty || sending || !uploading.isEmpty }
  private var showsSend: Bool { !empty || sending }
  private var replyTarget: ReplyTarget? { channelId.flatMap { store.replyTarget(channel: $0, thread: thread) } }

  private var caret: Int {
    // The selection is only updated after the text changes, so for a moment its index can point past the end of a shorter text
    // (or into another string, after a send or a draft load); measuring from it would trap.
    if let selection, case .selection(let range) = selection.indices, range.lowerBound <= text.endIndex {
      return text.distance(from: text.startIndex, to: range.lowerBound)
    }
    return text.count
  }
  private var suggestions: [ComposerMentions.Suggestion] {
    focused ? ComposerMentions.suggestions(text, caret: caret, agents: store.agents, people: store.members.filter { $0.id != store.me?.id }) : []
  }

  private var channel: Channel? { channelId.flatMap { id in store.channels.first { $0.id == id } } }
  private var chatAgent: Agent? { channel.flatMap { store.dmAgent($0) } }

  /** the round button wears the agent's own colour in its chat, the accent elsewhere; the icon is white or near-black, whichever reads better */
  private var agentHex: String? {
    guard let agent = chatAgent else { return nil }
    return (agent.settings?.appearance ?? GhostLook.defaultAppearance(agent.handle)).resolved.color
  }
  private var roundFill: Color { agentHex.map { Color(hex: $0) } ?? Palette.mine }
  private var roundInk: Color {
    guard let hex = agentHex, let n = UInt32(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) else { return Palette.mineInk }
    let lum = (Double((n >> 16) & 255) * 0.299 + Double((n >> 8) & 255) * 0.587 + Double(n & 255) * 0.114) / 255
    return lum > 0.62 ? Color(white: 0.07) : .white
  }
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
            selection = TextSelection(insertionPoint: text.index(text.startIndex, offsetBy: done.caret))
            focused = true
          }
        }
      }
      if !suggestions.isEmpty { mentionPicker }
      if let error = error ?? dictation.error { Text(error).font(.caption).foregroundStyle(Palette.red).padding(.horizontal, 6) }
      if let target = replyTarget { replyBar(target) }
      if !files.isEmpty || !uploading.isEmpty { attachments }
      // one rounded pill holding + · the text · dictate · the round button (the web's composer-box)
      HStack(alignment: .bottom, spacing: 2) {
        Menu {
          if UIImagePickerController.isSourceTypeAvailable(.camera) { Button("Camera", systemImage: "camera") { takingPhoto = true } }
          Button("Photos", systemImage: "photo.on.rectangle") { pickingPhotos = true }
          Button("Files", systemImage: "folder") { pickingFiles = true }
          if chatAgent == nil { Button("Mention an agent", systemImage: "at") { text += (text.isEmpty || text.hasSuffix(" ") ? "@" : " @"); focused = true } }
        } label: {
          Image(systemName: "plus").font(.system(size: 17, weight: .regular)).foregroundStyle(Palette.text)
            .frame(width: 34, height: 34).background(Circle().fill(Palette.text.opacity(0.05))).contentShape(Rectangle().inset(by: -5))
        }
          .accessibilityLabel("Attach").accessibilityIdentifier("composer-attach")
          .tourTarget("attach", enabled: channelId != nil && thread == nil)
        TextField(replyTarget.map { "Reply to \($0.name)" } ?? placeholder, text: $text, selection: $selection, axis: .vertical)
          .font(.system(size: 15))
          .lineLimit(1...8)
          .focused($focused)
          .padding(.vertical, 7)
          .padding(.horizontal, 4)
          .frame(minHeight: 34)
          .accessibilityIdentifier("composer-field")
        if (empty || dictation.active) && !callLive {
          Button {
            if !dictation.active { dictationBase = text }
            dictation.toggle { transcript in
              text = dictationBase.isEmpty ? transcript : dictationBase + (dictationBase.hasSuffix(" ") ? "" : " ") + transcript
            }
          } label: {
            Image(systemName: dictation.active ? "mic.fill" : "mic")
              .font(.system(size: 16, weight: .regular))
              .foregroundStyle(dictation.active ? Palette.mine : Palette.muted)
              .frame(width: 34, height: 34)
              .background(Circle().fill(Palette.text.opacity(0.05)))
              .contentShape(Rectangle().inset(by: -5))
          }
          .buttonStyle(.press)
          .accessibilityLabel(dictation.active ? "Stop dictating" : "Dictate")
        }
        let calls = empty && !sending && uploading.isEmpty && onCall != nil
        Button { if calls { onCall?() } else { submit() } } label: {
          Image(systemName: calls ? "waveform" : sending ? "ellipsis" : "arrow.up")
            .font(.system(size: 14, weight: .bold))
            .foregroundStyle(roundInk)
            .frame(width: 34, height: 34)
            .background(Circle().fill(roundFill))
            .contentTransition(.symbolEffect(.replace))
        }
        .buttonStyle(.press)
        .disabled(blocked && !calls)
        .opacity(blocked && !calls ? 0.35 : 1)
        .accessibilityLabel(calls ? "Call \(callName ?? "agent")" : "Send").accessibilityIdentifier(calls ? "composer-call" : "composer-send")
        .tourTarget(calls ? "call" : "composer-send")
      }
      .padding(5)
      .frame(minHeight: 44)
      .background {
        // flat and dark, a hair lighter than the page, with a faint edge (the web's composer-box)
        RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Palette.control)
          .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Palette.text.opacity(0.08)))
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
      if !draft.isEmpty { text = draft } else if let draftKey { text = ComposerDrafts.load(draftKey) }
    }
    .onChange(of: text) { _, new in
      if let draftKey { ComposerDrafts.save(new, key: draftKey) }
      if TourRun.shared.active && thread == nil && channelId == TourRun.shared.run?.homeChannel { TourRun.shared.composerText = new }
    }
    // Show me around's Try it types / or @ here
    .onChange(of: TourRun.shared.composerRequest) { _, r in
      guard let r, thread == nil, r.channelId == channelId else { return }
      text = r.text
      focused = r.focus
    }
    .onChange(of: attachTrigger) { pickingFiles = true }
    .onChange(of: callLive) { _, live in if live { dictation.stop() } }
    .onChange(of: focused) { _, on in onFocus(on) }
    .onChange(of: store.replying) { _, _ in if replyTarget != nil { focused = true } }
    .fullScreenCover(isPresented: $takingPhoto) {
      CameraPicker { image in
        guard let jpeg = image.jpegData(compressionQuality: 0.85) else { return }
        let stamp = Date().formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false)).replacingOccurrences(of: ":", with: "-")
        upload("Photo") { (jpeg, "Photo \(stamp).jpg", "image/jpeg") }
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
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            return (try Data(contentsOf: url), url.lastPathComponent, UTType(filenameExtension: url.pathExtension)?.preferredMIMEType)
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
          selection = TextSelection(insertionPoint: text.index(text.startIndex, offsetBy: completed.caret))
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
    Task {
      do {
        let (data, name, mime) = try await read()
        files.append(try await store.uploadFile(data, name: name, mime: mime, channelId: channelId))
      } catch { self.error = error.localizedDescription }
      uploading.removeAll { $0.id == pending.id }
    }
  }

  /** A photo or video from the library; photos go up as JPEG, so every app (and the web) can show them. */
  private func photo(_ item: PhotosPickerItem) async throws -> (Data, String, String?) {
    guard let data = try await item.loadTransferable(type: Data.self) else { throw API.Failure(status: 0, message: "Couldn't read that photo.") }
    let type = item.supportedContentTypes.first
    let stamp = Date().formatted(.iso8601.year().month().day().time(includingFractionalSeconds: false)).replacingOccurrences(of: ":", with: "-")
    if type?.conforms(to: .image) == true, ![UTType.png, .gif, .jpeg].contains(where: { type?.conforms(to: $0) == true }),
       let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.85) {
      return (jpeg, "Photo \(stamp).jpg", "image/jpeg")
    }
    let ext = type?.preferredFilenameExtension ?? "jpg"
    return (data, "\(type?.conforms(to: .movie) == true ? "Video" : "Photo") \(stamp).\(ext)", type?.preferredMIMEType)
  }

  static func restoringFailedText(_ failed: String, current: String) -> String {
    current.isEmpty ? failed : current
  }

  private func submit() {
    let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !blocked else { return }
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
        try await send(body, attached.map(\.id), quoted?.id)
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

enum ComposerMentions {
  struct Suggestion: Identifiable, Equatable {
    var actor: Actor
    var name: String
    var handle: String
    var id: String { "\(actor.kind.rawValue):\(actor.id)" }
  }

  private static func range(_ text: String, caret: Int) -> Range<String.Index>? {
    guard (0...text.count).contains(caret) else { return nil }
    let end = text.index(text.startIndex, offsetBy: caret)
    let before = String(text[..<end])
    guard before.range(of: #"(?:^|\s)@([A-Za-z0-9_-]*)\z"#, options: .regularExpression) != nil,
          let at = text[..<end].lastIndex(of: "@") else { return nil }
    return at..<end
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

/** Tells when its screen is popped or dismissed, not when something is pushed or presented over it. */
private struct LeavingWatcher: UIViewControllerRepresentable {
  var onLeave: () -> Void
  func makeUIViewController(context: Context) -> Probe { Probe() }
  func updateUIViewController(_ probe: Probe, context: Context) { probe.onLeave = onLeave }

  final class Probe: UIViewController {
    var onLeave: () -> Void = {}
    override func viewDidDisappear(_ animated: Bool) {
      super.viewDidDisappear(animated)
      var node: UIViewController? = self
      while let current = node {
        if current.isMovingFromParent || current.isBeingDismissed { onLeave(); return }
        node = current.parent
      }
    }
  }
}
