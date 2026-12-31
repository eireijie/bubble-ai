import SwiftUI

/** What a computer's page starts with, when it was opened for that. */
/** `signIn`: the server just gave you control to sign an agent's app in, on the computer's own screen. */
enum ComputerStart: Hashable { case take, point, teach, signIn }

/**
 * An agent's computer on the phone: its screen live, what's going on in two lines under it, Point, and Take
 * control or Hand back. Everything else is in "…". The rules are the web's (apps/web/src/computer): this view
 * gives back only what it took, says plainly why a screen can't show, and stays on the computer it was opened for.
 */
struct ComputerDetail: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var computerId: String
  /** whose view it is: on the shared computer, that agent's own screen */
  var agentId: String? = nil
  var start: ComputerStart? = nil
  /** the message box this was opened from: what's pointed at goes there; nil: to the agent's own chat */
  var box: String? = nil
  /** Record again: the one step of a task that's shown once more */
  var again: TaughtAgain? = nil

  /** settled when it opens, so it never changes under someone: the agent asked for, the one that needs a hand, or the only one on it */
  @State private var viewing: Viewing?
  private struct Viewing: Equatable { var agentId: String? }
  @State private var picture = LivePicture()
  /** its tab is shown and the app is in front: the screen streams only then, and keeps the last frame meanwhile */
  @Environment(\.paneActive) private var paneActive
  @State private var control: ControlKeeper.View?
  @State private var zoom = ScreenZoom()
  @State private var lastTap: CGPoint?
  /** the last thing done on it, which the next one waits for */
  @State private var doing: Task<Void, Never>?
  @State private var busy = false
  @State private var error: String?
  @State private var note: String?
  /** control went without you pressing Hand back; for a few seconds */
  @State private var went = false
  /** you pressed Hand back: control going isn't news */
  @State private var gaveBack = false
  @State private var cutOff = false
  /** it has been here while you watched, so going on to another computer is news */
  @State private var wasHere = false
  @State private var elsewhere: Elsewhere?
  private struct Elsewhere: Hashable { var computerId: String; var agentId: String }
  @State private var keyboard = false
  @State private var typing = ""
  @State private var sendingTyping = false
  @FocusState private var typingFocused: Bool
  @State private var codeTry = 0
  @State private var started = false
  /** things on it being picked for a message */
  @State private var pointing: Pointing?
  @State private var chat: Channel?
  /** picked, and the chat they're for couldn't be opened: kept until it can */
  @State private var unsent: [DraftPick] = []
  /** a task being shown on it */
  @State private var teach: TeachRun?
  /** leaving would lose what was shown: asked first */
  @State private var leaving = false
  /** where a finished recording is read and changed */
  @State private var learned: TaughtPage.What?
  @State private var sheet: Sheet?
  private enum Sheet: Identifiable, Hashable {
    case info, files, clipboard, code, handBack, share(URL)
    var id: Self { self }
  }
  @State private var renaming = false
  @State private var newName = ""
  @State private var removing = false

  private var computer: Computer? { store.computers.first { $0.id == computerId } }
  private var agent: Agent? { viewing?.agentId.flatMap { store.agent($0) } }

  var body: some View {
    if store.canViewComputers, let c = computer {
      page(c)
    } else if store.canViewComputers {
      ContentUnavailableView("Computer not found", systemImage: "desktopcomputer.trianglebadge.exclamationmark")
    }
  }

  private func page(_ c: Computer) -> some View {
    let look = look(c)
    return VStack(spacing: 0) {
      header(c, look)
      CallBarSlot()
      if let teach, let agent {
        TaughtRecordingBar(recorder: teach.recorder, agent: agent, busy: teach.finishing, problem: teach.problem, done: { finishTeaching(c, teach) }, throwAway: { stopTeaching() })
          .padding(.horizontal, 12).padding(.bottom, 8)
      }
      screen(c, look)
      if let line = error ?? note {
        Text(line).font(.system(size: 13.5)).foregroundStyle(error == nil ? Palette.muted : Palette.red).multilineTextAlignment(.center)
          .frame(maxWidth: .infinity).padding(.horizontal, 16).padding(.top, 8).accessibilityIdentifier("computer-note")
      }
      if look.mine, pointing == nil { controls(c) }
      bar(c, look)
    }
    .background(Color.black.ignoresSafeArea())
    .environment(\.colorScheme, .dark)
    .toolbar(.hidden, for: .navigationBar)
    .toolbar(.hidden, for: .tabBar)
    .navigationBarBackButtonHidden(true)
    .tint(Palette.text)
    .onAppear { arrive(c) }
    .onDisappear {
      control?.leave(); control = nil
      BackSwipe.paused = false
      // it left another way than Back (a notification, another page): what was shown waits here, paused, for this page to open again
      if let run = teach, !run.finishing {
        teach = nil
        if run.recorder.state().steps > 0 { run.recorder.pause(); store.taught.left[leftKey(c)] = run } else { run.recorder.stop() }
      }
      pointing?.stop(); pointing = nil
    }
    // the shared computer says only once it's up that each agent has a screen of its own: from then on it's that one
    .onChange(of: look.screenOf) { _, screen in
      guard let was = control else { return }
      was.leave()
      control = store.controls.join(ScreenId(computerId: c.id, agentId: screen))
      pointing?.stop(); pointing = nil
    }
    // a swipe right is a finger on the picture then, or would lose what's being shown without asking
    .onChange(of: teach != nil || pointing != nil || zoom.scale > 1, initial: true) { _, ours in BackSwipe.paused = ours }
    .task(id: Watching(status: c.status, code: c.code, settled: viewing != nil, screen: look.screenOf, shows: look.shown.shows, tries: codeTry, session: store.session, active: paneActive)) {
      guard paneActive, look.shown.shows, viewing != nil else { return }
      // the same screen as before the app was left: its last frame stays until a new one comes
      let same = Watching(status: c.status, code: c.code, settled: true, screen: look.screenOf, shows: true, tries: codeTry, session: store.session)
      await picture.run(store, c, agent: look.screenOf, resuming: same)
    }
    .task { if store.nodes.isEmpty { try? await store.refreshNodes() } }
    .task(id: store.connected) {
      guard !store.connected else { return cutOff = false }
      // a quick blip, or the first load, says nothing
      try? await Task.sleep(for: .seconds(1.5))
      if !Task.isCancelled { cutOff = true }
    }
    .onChange(of: look.mine) { had, has in
      if has { gaveBack = false; went = false; return }
      keyboard = false
      // what's done from here on isn't theirs
      teach?.recorder.pause()
      guard had, !gaveBack else { return went = false }
      went = true
      Task { try? await Task.sleep(for: .seconds(8)); went = false }
    }
    .onChange(of: look.moved?.id, initial: true) { _, there in if there == nil { wasHere = true } }
    .onChange(of: picture.needsCode) { _, now in if now { sheet = .code } }
    .onChange(of: picture.state) { _, now in if now == .live { begin(c) } }
    .onChange(of: picture.size, initial: true) { _, size in
      if size.width > 0 { store.taught.sizes.now[leftKey(c)] = ScreenSize(width: Double(size.width), height: Double(size.height)) }
    }
    .navigationDestination(item: $learned) { TaughtPage($0) }
    .navigationDestination(item: $chat) { ChannelView(channel: $0) }
    .alert("Throw away what you showed?", isPresented: $leaving) {
      Button("Keep going", role: .cancel) {}
      Button("Throw away", role: .destructive) { stopTeaching(); dismiss() }
    } message: {
      Text(TaughtRecordingBar.throwAwayQuestion(teach?.recorder.state().steps ?? 0) ?? "")
    }
    .alert("Couldn't open the chat", isPresented: Binding(get: { !unsent.isEmpty }, set: { _ in })) {
      Button("Try again") { let picks = unsent; unsent = []; if let agent { picked(picks, agent) } }
      Button("Throw away what you picked", role: .destructive) { unsent = [] }
    }
    .navigationDestination(item: $elsewhere) { ComputerDetail(computerId: $0.computerId, agentId: $0.agentId) }
    .sheet(item: $sheet) { which in
      switch which {
      case .info: ComputerDetailsView(computerId: c.id)
      case .files: ComputerFilesView(computerId: c.id)
      case .clipboard: ComputerClipboardView(computerId: c.id, agentId: look.screenOf)
      case .share(let url): ShareSheet(items: [url]).ignoresSafeArea()
      case .handBack: HandBackSheet(agentName: agent?.name ?? "the agent") { handBack(c, note: $0) }
      case .code:
        ScreenCodeSheet(computer: c, deviceName: store.nodes.first { $0.id == c.nodeId }?.name ?? c.name, error: picture.codeError) { code in
          store.screenCodes[c.id] = code
          codeTry += 1
        }
      }
    }
    .alert("Rename", isPresented: $renaming) {
      TextField("Name", text: $newName)
      Button("Cancel", role: .cancel) {}
      Button("Save") { rename(c) }
    }
    .confirmationDialog("Remove \(c.name)?", isPresented: $removing, titleVisibility: .visible) {
      Button("Remove", role: .destructive) { trying { try await store.removeComputer(c); dismiss() } }
    } message: {
      Text(ComputerRights.removeWarning(c))
    }
  }

  /** what the picture is of: anything else here, and it starts over */
  private struct Watching: Hashable { var status: String; var code: String?; var settled: Bool; var screen: String?; var shows: Bool; var tries: Int; var session: Int; var active = true }

  // MARK: what it says

  struct Look {
    var shown: ScreenShown
    /** where each agent has a screen of its own, whose this is */
    var screenOf: String?
    /** your taps and keys go to the screen shown */
    var mine: Bool
    var by: String?
    /** you may take it now */
    var can: Bool
    /** you may do things here at all */
    var may: Bool
    var ask: String?
    var moved: Computer?
    var words: ComputerWatch.Words
    /** files and clipboard text go to it and come from it */
    var files: Bool
  }

  private func look(_ c: Computer) -> Look {
    let me = store.me?.id
    let screenOf = c.screenOf(viewing?.agentId)
    let shown = c.shown(agent: agent.map { ($0.id, $0.name) })
    let mine = c.hasControl(me, agentId: screenOf)
    let by = c.controller.flatMap { who in who.id == me ? nil : store.members.first { $0.id == who.id }.map { $0.preferredName ?? $0.name } ?? "Someone" }
    let may = store.role != "guest" && !cutOff
    let ask = c.help.flatMap { h in viewing?.agentId == nil || h.agentId == viewing?.agentId ? h.request : nil }
    let moved = wasHere ? ComputerWatch.movedTo(shown: c, agent: agent.map { ($0.id, $0.computerId) }, computers: store.computers) : nil
    let step = agent.flatMap { a in store.work.going(a.id).first { store.work.usedComputer.contains($0.runId) }?.step }
    let whose = c.whose(agent: agent?.name)
    let onCall = agent != nil && store.call?.agent.id == agent?.id
    let words = ComputerWatch.words(.init(whose: onCall ? "On a call · \(whose)" : whose, agent: agent?.name, screen: shown, dropped: picture.state == .dropped, mine: mine, by: by,
                                          signing: c.screens != nil && c.controller?.signin == true, cutOff: cutOff, went: went, ask: ask, doing: ComputerWatch.doing(c, agentId: agent?.id, step: step), moved: moved?.name))
    return Look(shown: shown, screenOf: screenOf, mine: mine, by: by, can: may && shown.shows && by == nil, may: may, ask: ask, moved: moved, words: words, files: may && shown.shows && c.hasFiles && c.canTransfer)
  }

  // MARK: pieces

  private func header(_ c: Computer, _ look: Look) -> some View {
    HStack(spacing: 10) {
      CircleButton(symbol: "chevron.left", label: "Back", size: 40, id: "computer-back") { if (teach?.recorder.state().steps ?? 0) > 0 { leaving = true } else { stopTeaching(); dismiss() } }
      Spacer(minLength: 8)
      HStack(spacing: 8) {
        if let agent { AgentAvatar(agent: agent, size: 24, showStatus: false) }
        Text(agent.map { "\($0.name)'s computer" } ?? c.name).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
      }
      .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
      Spacer(minLength: 8)
      moreMenu(c, look)
    }
    .padding(.horizontal, 12).padding(.vertical, 6)
  }

  /** The picture, as big as there's room for, or why there is none and what would help. */
  private func screen(_ c: Computer, _ look: Look) -> some View {
    GeometryReader { geo in
      let box = zoom.box(picture.size, in: geo.size)
      ZStack {
        if look.shown.shows, let image = picture.image {
          Image(uiImage: image).resizable().interpolation(.high)
            .frame(width: box.width, height: box.height).position(x: box.midX, y: box.midY)
            .accessibilityLabel("\(c.whose(agent: agent?.name)), live")
          // yours: a thin line round it, so it's clear that taps go to it
          if look.mine { Rectangle().strokeBorder(Palette.text, lineWidth: 2).frame(width: box.width + 4, height: box.height + 4).position(x: box.midX, y: box.midY).allowsHitTesting(false) }
          if let p = lastTap { Circle().stroke(Color.white, lineWidth: 2).frame(width: 26, height: 26).position(p).allowsHitTesting(false) }
          if let pointing {
            let screen = ScreenSize(width: picture.size.width, height: picture.size.height)
            let spot = { Pointing.Spot.on($0, picture: box, screen: screen) }
            ScreenTouch(tap: { pointing.down(spot($0)); pointing.release(spot($0)) }, drag: { d in
              switch d {
              case .began(let p): pointing.down(spot(p))
              case .moved(_, let p): pointing.move(spot(p))
              case .ended(_, let p): pointing.release(spot(p))
              case .cancelled: pointing.abort()
              }
            }, zoom: { by, scaled, at in zoom = zoom.moved(by: by, scaled: scaled, around: at, screen: picture.size, in: geo.size) })
            PointingMarks(pointing: pointing, picture: box, screen: screen)
          } else {
          ScreenTouch(tap: { tap(c, look, "click", $0, geo.size) }, doubleTap: look.mine ? { tap(c, look, "double_click", $0, geo.size) } : nil, hold: look.mine ? { tap(c, look, "right_click", $0, geo.size) } : nil,
                      zoom: { by, scaled, at in zoom = zoom.moved(by: by, scaled: scaled, around: at, screen: picture.size, in: geo.size) })
          }
        } else {
          off(c, look).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }
      .frame(width: geo.size.width, height: geo.size.height)
      .clipped()
      .overlay(alignment: .top) { if let pointing { PointingPill(pointing: pointing).padding(.top, 10) } }
      // turned, or the keyboard came up: the picture stays where it was, as far as there is room
      .onChange(of: geo.size) { _, size in zoom = zoom.moved(around: CGPoint(x: size.width / 2, y: size.height / 2), screen: picture.size, in: size) }
    }
  }

  @ViewBuilder private func off(_ c: Computer, _ look: Look) -> some View {
    VStack(spacing: 12) {
      switch look.shown {
      case .off(let text, let waiting, let start):
        if waiting { ProgressView().tint(Palette.muted) } else { Image(systemName: "display").font(.system(size: 22)).foregroundStyle(Palette.faint).accessibilityHidden(true) }
        Text(text).font(.system(size: 15)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
        if let start, look.may {
          KitPill(title: start.rawValue) { trying(busy: true) { try await store.setComputerRunning(c, true) } }.disabled(busy).accessibilityIdentifier("computer-wake")
        }
      case .shows where picture.needsCode:
        Image(systemName: "lock").font(.system(size: 22)).foregroundStyle(Palette.faint).accessibilityHidden(true)
        Text("Enter \(c.name)'s \(c.codeLabel) to open it.").font(.system(size: 15)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
        KitPill(title: "Enter \(c.codeLabel)") { sheet = .code }.accessibilityIdentifier("computer-enter-code")
      case .shows:
        ProgressView().tint(Palette.muted)
        Text(picture.why ?? "Connecting…").font(.system(size: 15)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
      }
    }
    .padding(24)
    .accessibilityElement(children: .contain).accessibilityIdentifier("computer-off")
  }

  /** What's going on and whose computer it is; Point; and Take control or Hand back. */
  private func bar(_ c: Computer, _ look: Look) -> some View {
    ComputerBar(words: look.words, mine: look.mine) {
      if let moved = look.moved, !look.mine, teach == nil, let agent {
        KitPill(title: "Show it", height: 40) { elsewhere = Elsewhere(computerId: moved.id, agentId: agent.id) }.accessibilityIdentifier("computer-show-it")
      }
      if look.may, look.shown.shows, agent != nil, teach == nil {
        Button { if pointing == nil { point(c) } else { pointing?.cancel() } } label: {
          ComputerPointLabel(on: pointing != nil)
        }
        .buttonStyle(.press).disabled(picture.state != .live).opacity(picture.state == .live ? 1 : 0.45)
        .accessibilityLabel("Point at something").accessibilityAddTraits(pointing == nil ? [] : .isSelected).accessibilityIdentifier("computer-point")
      }
      if look.mine {
        KitPill(title: "Hand back", main: true, height: 40) { if look.ask != nil { sheet = .handBack } else { handBack(c, note: nil) } }.disabled(busy).accessibilityIdentifier("computer-control")
      } else if look.can || (look.by != nil && look.shown.shows) {
        KitPill(title: "Take control", main: look.words.needs, height: 40) { take() }.disabled(busy || !look.can).accessibilityIdentifier("computer-control")
      }
    }
  }

  /** While you're in control: a keyboard, the keys a phone's keyboard lacks, and scrolling. */
  private func controls(_ c: Computer) -> some View {
    VStack(spacing: 8) {
      if keyboard {
        HStack(spacing: 6) {
          TextField("Type on \(c.name)", text: $typing)
            .textInputAutocapitalization(.never).autocorrectionDisabled()
            .focused($typingFocused).submitLabel(.send).disabled(sendingTyping)
            .onSubmit { sendTyping(c, enter: true) }
            .padding(.leading, 16).padding(.vertical, 11)
          Button { sendTyping(c, enter: false) } label: {
            Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold)).foregroundStyle(Color.black).frame(width: 32, height: 32).background(Circle().fill(Color.white)).frame(width: 44, height: 44)
          }
          .buttonStyle(.plain).disabled(typing.isEmpty || sendingTyping).opacity(typing.isEmpty ? 0.3 : 1).accessibilityLabel("Type it")
        }
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Palette.control))
      }
      HStack(spacing: 8) {
        toolButton(keyboard ? "keyboard.chevron.compact.down" : "keyboard", "Keyboard") { keyboard.toggle(); typingFocused = keyboard }
        Menu {
          Button("Return", systemImage: "return") { key(c, "Enter") }
          Button("Tab", systemImage: "arrow.right.to.line") { key(c, "Tab") }
          Button("Escape", systemImage: "escape") { key(c, "Escape") }
          Button("Delete", systemImage: "delete.left") { key(c, "Backspace") }
        } label: { toolLabel("command") }
          .accessibilityLabel("Keys").accessibilityIdentifier("computer-keys")
        toolButton("chevron.up", "Scroll up") { scroll(c, "up") }
        toolButton("chevron.down", "Scroll down") { scroll(c, "down") }
      }
    }
    .padding(.horizontal, 12).padding(.top, 8)
  }

  private func toolLabel(_ symbol: String) -> some View {
    Image(systemName: symbol).font(.system(size: 17, weight: .medium)).foregroundStyle(Palette.text).frame(maxWidth: .infinity, minHeight: 44)
      .background(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).fill(Palette.control)).contentShape(Rectangle())
  }
  private func toolButton(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) { toolLabel(symbol) }.buttonStyle(.press).accessibilityLabel(label)
  }

  // MARK: the menu

  private func moreMenu(_ c: Computer, _ look: Look) -> some View {
    Menu {
      if look.files {
        Button("Files", systemImage: "folder") { sheet = .files }
        Button("Clipboard", systemImage: "doc.on.clipboard") { sheet = .clipboard }
      }
      if look.mine, look.files {
        Button("Paste from iPhone", systemImage: "iphone.and.arrow.forward") { pasteFromPhone(c) }
      }
      if store.features.teach, look.can, teach == nil, agent != nil {
        Button("Teach a task", systemImage: "video") { startTeaching(c, again: nil) }.accessibilityIdentifier("computer-teach")
      }
      if look.may, look.shown.shows {
        Button("Screenshot", systemImage: "camera") { trying { sheet = .share(try await store.screenshotFile(c, agent: look.screenOf)) } }
      }
      if look.may, let agent {
        Divider()
        ForEach(pausable(agent)) { s in
          Button(s.paused ? "Resume \(agent.name)" : "Pause \(agent.name)", systemImage: s.paused ? "play" : "pause") { pause(s) }
        }
        if let call = store.call {
          if call.agent.id == agent.id {
            Button(call.state.muted ? "Unmute" : "Mute", systemImage: call.state.muted ? "mic" : "mic.slash") { Task { await call.session?.mute(!call.state.muted) } }
            Button("End call", systemImage: "phone.down") { store.endCall() }
          }
        } else {
          Button("Call \(agent.name)", systemImage: "phone") { self.call(agent) }
        }
      }
      Divider()
      Button("Details", systemImage: "info.circle") { sheet = .info }
      if look.may {
        Button("Rename", systemImage: "pencil") { newName = c.name; renaming = true }
        if c.isOnline, c.kind != "device", c.status == "ready" { Button("Turn it off", systemImage: "power") { trying { try await store.setComputerRunning(c, false) } } }
        if ComputerRights.canRemove(c, userId: store.me?.id, role: store.role, nodes: store.nodes) {
          Divider()
          Button("Remove", systemImage: "trash", role: .destructive) { removing = true }
        }
      }
    } label: {
      CircleLabel(symbol: "ellipsis", size: 40, interactive: false)
    }
    .accessibilityLabel("More")
    .accessibilityIdentifier("computer-more")
  }

  /** The agent's work that uses this computer, to pause or carry on; one row, as it's nearly always one thing. */
  private func pausable(_ agent: Agent) -> [AgentSession] {
    let all = store.work.of(agent.id)
    let going = all.filter { $0.going && !$0.paused }
    let here = going.filter { store.work.usedComputer.contains($0.runId) }
    return Array(((here.isEmpty ? going : here) + all.filter(\.paused)).prefix(1))
  }

  // MARK: doing

  private func arrive(_ c: Computer) {
    // an app is signed in on the shared computer's own screen, not on the one its agent has there
    if viewing == nil, start == .signIn, c.isShared || c.screens != nil { viewing = Viewing(agentId: nil) }
    if viewing == nil { viewing = Viewing(agentId: agentId ?? c.help?.agentId ?? (c.agentIds.count == 1 ? c.agentIds[0] : nil)) }
    control = store.controls.join(ScreenId(computerId: c.id, agentId: c.screenOf(viewing?.agentId)))
    if teach == nil { teach = store.taught.left.removeValue(forKey: leftKey(c)) }
    BackSwipe.paused = teach != nil || zoom.scale > 1
  }

  private func leftKey(_ c: Computer) -> String { "\(c.id)/\(viewing?.agentId ?? "")" }

  /** What it was opened for, once the picture is there. */
  private func begin(_ c: Computer) {
    guard !started else { return }
    started = true
    if start == .take, !look(c).mine { take() }
    if start == .teach, teach == nil { startTeaching(c, again: again) }
    if start == .point { point(c) }
  }

  // MARK: pointing

  /** Things on the screen, picked for a message to its agent. It needs no control, and changes nothing there. */
  private func point(_ c: Computer) {
    guard let agent, teach == nil, picture.state == .live else { return }
    error = nil
    keyboard = false
    let picture = picture, screenOf = c.screenOf(agent.id), store = store
    let size = { picture.frame.map { ScreenSize(width: Double($0.width), height: Double($0.height)) } }
    pointing = Pointing(computer: .init(id: c.id, name: c.name, agentId: screenOf), screen: size, inspect: { q in
      try await store.inspect(c, x: q.x, y: q.y, rect: q.rect, space: q.space, agent: screenOf)
    }, snapshot: {
      guard let image = picture.image, let screen = size() else { return nil }
      return PickPictures.snapshot(image, screen: screen)
    }, photograph: { screen in
      guard let data = try? await store.photograph(c, agent: screenOf), let image = UIImage(data: data) else { return nil }
      return PickPictures.snapshot(image, screen: screen)
    }, done: { picks in picked(picks, agent) }, cancel: { pointing = nil })
  }

  private func picked(_ picks: [DraftPick], _ agent: Agent) {
    pointing = nil
    if let box {
      store.picks.arrive(picks, for: box)
      return dismiss()
    }
    Task {
      do {
        let dm = try await store.dm(with: agent)
        store.picks.arrive(picks, for: PickStore.key(channel: dm.id))
        chat = dm
      } catch is Store.Stale {} catch { unsent = picks }
    }
  }

  // MARK: teaching

  /** Asked first whether the server would take it, so nobody shows a whole task that's then refused. */
  private func startTeaching(_ c: Computer, again: TaughtAgain?) {
    guard let agent, teach == nil else { return }
    pointing?.stop(); pointing = nil
    trying(busy: true) {
      guard await store.teachingOn() else { error = "Saving skills is off. Turn it on in Settings, Skills."; return }
      if let no = await store.teachNotNow(agent, again: again != nil) { error = no.why; return }
      let mine = computer.map { look($0).mine } ?? false
      if !mine { try await control?.take() }
      guard control != nil else { return }
      let store = store, sizes = store.taught.sizes, key = leftKey(c)
      teach = TeachRun(store.teachSources(c, agentId: agent.id, picture: { nil }, size: { sizes.now[key] }),
                       photograph: { [weak store] in try await store?.photograph(c, agent: agent.id) }, again: again, took: !mine)
    }
  }

  /** Thrown away, or there was nothing: the computer goes back. */
  private func stopTeaching() {
    guard let run = teach else { return }
    run.recorder.stop()
    over(run)
  }

  /** The showing is over. Control goes back when it was taken for that; what they had already stays theirs. */
  private func over(_ run: TeachRun) {
    teach = nil
    keyboard = false
    guard run.took, let control else { return }
    gaveBack = true
    trying(busy: true) { try await control.giveBack() }
  }

  private func finishTeaching(_ c: Computer, _ run: TeachRun) {
    guard let agent else { return }
    Task {
      guard let made = await run.finish(computerId: c.id, after: doing), teach === run else { return }
      run.recorder.stop()
      over(run)
      store.taughtSending.arrivedSeen()
      Task { await store.taughtSending.send(agentId: agent.id, recording: made.recording, pictures: made.pictures, again: run.again) }
      learned = .sending
    }
  }

  private func trying(busy waits: Bool = false, _ what: @escaping () async throws -> Void) {
    if waits { busy = true }
    error = nil
    Task {
      do { try await what() } catch is Store.Stale {} catch { self.error = error.localizedDescription }
      if waits { busy = false }
    }
  }

  private func take() { trying(busy: true) { try await control?.take() } }

  private func handBack(_ c: Computer, note: String?) {
    gaveBack = true
    keyboard = false
    trying(busy: true) {
      do {
        if let words = note?.trimmingCharacters(in: .whitespacesAndNewlines), !words.isEmpty { try await store.handBack(c, note: words) } else { try await control?.handBack() }
      } catch { gaveBack = false; throw error }
    }
  }

  private func rename(_ c: Computer) {
    let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty, name != c.name else { return }
    trying { try await store.renameComputer(c, to: name) }
  }

  private func pause(_ s: AgentSession) {
    Task {
      if s.paused { await store.resume(s) } else { await store.pause(s) }
      if let said = store.work.notes[s.id] { flash(said) }
    }
  }

  /** The call starts shrunk to its bar: you came to watch. */
  private func call(_ agent: Agent) {
    trying {
      let chat = try await store.dm(with: agent)
      store.startCall(agent: agent, channel: chat)
      store.call?.expanded = false
    }
  }

  private func flash(_ text: String) {
    note = text
    Task {
      try? await Task.sleep(for: .seconds(2.6))
      if note == text { note = nil }
    }
  }

  // MARK: hands

  private func tap(_ c: Computer, _ look: Look, _ kind: String, _ p: CGPoint, _ view: CGSize) {
    guard look.mine, let at = zoom.point(p, screen: picture.size, in: view) else { return }
    lastTap = p
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    act(c, ["action": AnyEncodable(kind), "x": AnyEncodable(Double(at.x)), "y": AnyEncodable(Double(at.y)), "space": space],
        as: ScreenInput(kind: kind == "double_click" ? .doubleClick : kind == "right_click" ? .rightClick : .click, x: Double(at.x), y: Double(at.y)))
    Task {
      try? await Task.sleep(for: .milliseconds(600))
      if lastTap == p { lastTap = nil }
    }
  }

  private var space: AnyEncodable { AnyEncodable(["width": Int(picture.size.width), "height": Int(picture.size.height)]) }

  /**
   * What's done waits its turn: a tap right behind a line that's still going would otherwise overtake it. While a
   * task is shown, `input` is noted, and what's there asked about, before it happens.
   */
  private func act(_ c: Computer, _ action: [String: AnyEncodable], as input: ScreenInput) {
    let screen = c.screenOf(viewing?.agentId)
    inTurn { run in
      let noted = await run?.before(input)
      do { try await store.act(c, action, agent: screen) } catch { run?.didntHappen(noted); throw error }
    }
  }

  private func inTurn(_ what: @escaping (TeachRun?) async throws -> Void) {
    // after Done nothing more is shown
    guard teach?.finishing != true else { return }
    let before = doing, run = teach
    error = nil
    control?.used()
    doing = Task {
      await before?.value
      do { try await what(run) } catch is Store.Stale {} catch { self.error = error.localizedDescription }
    }
  }

  private func key(_ c: Computer, _ k: String) { act(c, ["action": AnyEncodable("key"), "keys": AnyEncodable(k)], as: ScreenInput(kind: .key, keys: k)) }

  private func scroll(_ c: Computer, _ way: String) {
    guard picture.image != nil else { return }
    let x = Double(picture.size.width / 2), y = Double(picture.size.height / 2)
    act(c, ["action": AnyEncodable("scroll"), "x": AnyEncodable(x), "y": AnyEncodable(y), "direction": AnyEncodable(way), "amount": AnyEncodable(3), "space": space],
        as: ScreenInput(kind: .scroll, x: x, y: y, direction: TaughtStep.Direction(rawValue: way)))
  }

  private func sendTyping(_ c: Computer, enter: Bool) {
    guard !sendingTyping else { return }
    let text = typing, screen = c.screenOf(viewing?.agentId)
    sendingTyping = true
    inTurn { run in
      defer { sendingTyping = false }
      if !text.isEmpty {
        let noted = await run?.beforeTyping(text)
        do { try await store.act(c, ["action": AnyEncodable("type"), "text": AnyEncodable(text)], agent: screen) } catch { run?.didntHappen(noted); throw error }
      }
      typing = ""
      if enter {
        let noted = await run?.before(ScreenInput(kind: .key, keys: "Enter"))
        do { try await store.act(c, ["action": AnyEncodable("key"), "keys": AnyEncodable("Enter")], agent: screen) } catch { run?.didntHappen(noted); throw error }
      }
    }
  }

  /** What you copied on this iPhone goes onto the computer's clipboard, then pastes where its cursor is. */
  private func pasteFromPhone(_ c: Computer) {
    guard let text = UIPasteboard.general.string, !text.isEmpty else { return flash("Nothing copied on this iPhone") }
    let screen = c.screenOf(viewing?.agentId)
    inTurn { run in
      try await store.setClipboard(c, text, agent: screen)
      let keys = await store.pasteKeys(c)
      let noted = await run?.before(ScreenInput(kind: .key, keys: keys))
      do { try await store.act(c, ["action": AnyEncodable("key"), "keys": AnyEncodable(keys)], agent: screen) } catch { run?.didntHappen(noted); throw error }
      flash("Pasted from iPhone")
    }
  }
}

/** The one bar under an agent's computer: two lines of words, and what can be done now. */
struct ComputerBar<Buttons: View>: View {
  var words: ComputerWatch.Words
  var mine = false
  @ViewBuilder var buttons: Buttons

  /** The buttons go under the words when there's no room beside them: neither is ever cut short for the other. */
  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) {
        said.frame(minWidth: 130, idealWidth: 130, maxWidth: .infinity, alignment: .leading)
        HStack(spacing: 8) { buttons }.fixedSize()
      }
      VStack(alignment: .trailing, spacing: 8) {
        said.frame(maxWidth: .infinity, alignment: .leading)
        HStack(spacing: 8) { buttons }
      }
    }
    .padding(.horizontal, 16).padding(.vertical, 10)
    .frame(minHeight: 60)
    .background(Color.black.ignoresSafeArea(edges: .bottom))
  }

  private var said: some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(words.title).font(.system(size: 15, weight: .semibold)).foregroundStyle(words.needs && !mine ? Palette.statusNeedsText : Palette.text).lineLimit(2)
      Text(words.sub).font(.system(size: 13)).foregroundStyle(Palette.muted).lineLimit(2)
    }
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .combine).accessibilityIdentifier("computer-status")
  }
}

/** The round Point button's face: white while pointing. */
struct ComputerPointLabel: View {
  var on = false
  var body: some View {
    Image(systemName: "hand.tap").font(.system(size: 17, weight: .medium)).foregroundStyle(on ? Color.black : Palette.text)
      .frame(width: 40, height: 40).background(Circle().fill(on ? Color.white : Kit.raised)).frame(width: 44, height: 44).contentShape(Circle())
  }
}
