import ImageIO
import SwiftUI

// One computer, live: its screen, taking control and handing back, keys, clipboard, files, details
// and the activity log, teaching a task (comp-Detail.dc.html, comp-Control.dc.html and friends).
// The Computers tab itself is in ComputersHome.swift.

/** The latest screen, refreshed every few seconds while it's visible. */
struct ScreenThumb: View {
  @Environment(Store.self) private var store
  /** its tab is shown and the app is in front: it only refreshes then, and keeps the last picture meanwhile */
  @Environment(\.paneActive) private var paneActive
  var computer: Computer
  var radius: CGFloat = 18
  @State private var image: UIImage?

  /** a new computer, state, code or sign-in starts over from no picture */
  private var source: String { "\(computer.id):\(computer.status):\(computer.code ?? ""):\(store.session)" }

  var body: some View {
    let live = image != nil && computer.status == "ready" && computer.code == nil
    ZStack {
      RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Color(hex: 0x0D0D0F))
      if let image, live {
        Image(uiImage: image).resizable().scaledToFit()
      } else {
        Image(systemName: computer.code != nil ? "lock" : computer.status == "ready" ? "display" : "moon.zzz")
          .font(.system(size: radius > 14 ? 26 : 16))
          .foregroundStyle(Color.white.opacity(0.35))
      }
    }
    .aspectRatio(16 / 10, contentMode: .fit)
    .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Palette.hairline))
    .opacity(computer.isOnline ? 1 : 0.6)
    .onChange(of: source) { image = nil }
    .task(id: "\(source):\(paneActive)") {
      // a screen with a code opens only with it, from its own page
      guard paneActive, store.canViewComputers, computer.status == "ready", computer.code == nil else { return }
      while !Task.isCancelled {
        do {
          let f = try await store.screen(computer, maxAge: 5000)
          try Task.checkCancellation()
          // a small picture: decoded off the main thread, no bigger than it's ever drawn
          let picture = await ScreenStreaming.image(f.image, maxPixels: ScreenStreaming.thumbPixels)
          try Task.checkCancellation()
          image = picture
        } catch {
          if Task.isCancelled { return }
          image = nil
        }
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
      }
    }
  }
}

struct ComputerDetail: View {
  @Environment(Store.self) private var store
  var computerId: String
  @State private var frame: Frame?
  @State private var image: UIImage?
  @State private var error: String?
  @State private var busy = false
  @State private var typing = ""
  @State private var sendingTyping = false
  @State private var imageCode: String?
  @State private var lastTap: CGPoint?
  /** its tab is shown and the app is in front: the screen streams only then, and keeps the last frame meanwhile */
  @Environment(\.paneActive) private var paneActive

  private var computer: Computer? { store.computers.first { $0.id == computerId } }
  private var inControl: Bool { computer?.controller?.id == store.me?.id && computer?.controller != nil }

  @State private var keyboard = false
  @State private var note: String?
  @FocusState private var typingFocused: Bool
  /** a screen with a code: asking for it, what the device said about the last one, and a retry */
  @State private var needCode = false
  @State private var showCodeSheet = false
  @State private var codeError: String?
  @State private var codeTry = 0
  /** the menu's sheets and questions */
  @Environment(\.dismiss) private var dismiss
  @State private var showDetails = false
  @State private var showInfo = false
  @State private var showFiles = false
  @State private var showClipboard = false
  @State private var renaming = false
  @State private var newName = ""
  @State private var removing = false
  @State private var sharing: SharedFile?
  @State private var handingBack = false
  @State private var helpLater = false
  /** teaching a task: choosing who learns it, recording, naming it, and where to look afterwards */
  @State private var pickingTeacher = false
  @State private var teach: TeachSession?
  @State private var savingLesson = false
  /** after teaching: the chat with the agent, where it saves the skill */
  @State private var lessonChat: Channel?
  /** the tool bar folds down to one small button so nothing sits on the screen */
  @State private var toolsOpen = true
  @ReduceMotion private var reduceMotion

  var body: some View {
    if store.canViewComputers, let c = computer {
      VStack(spacing: 0) {
        header(c)
        GeometryReader { box in
        ScrollView {
          VStack(alignment: .leading, spacing: 12) {
            if let help = c.help, !helpLater, !inControl { helpCard(c, help) }
            if let teach { TeachBar(session: teach, cancel: { stopTeaching(c) }, done: { savingLesson = true }) }

            // the tools sit in a row above the screen, never on top of it
            if inControl, c.isOnline {
              HStack(spacing: 0) { Spacer(minLength: 0); toolBar(c) }.transition(.opacity)
            }

            screen(c)
              .overlay(alignment: .bottom) {
                if let note {
                  Text(note).font(.footnote.weight(.medium)).padding(.horizontal, 14).padding(.vertical, 8).glassCapsule().padding(10).transition(.opacity)
                }
              }
              .animation(Motion.pick(Motion.soft, reduceMotion), value: inControl)

            if inControl { controls(c) }
            if inControl || c.controller != nil {
              Text(hint(c)).font(.footnote).foregroundStyle(Palette.faint).frame(maxWidth: .infinity).multilineTextAlignment(.center)
            }
            if let error { Text(error).font(.footnote).foregroundStyle(Palette.red) }
            if c.kind == "device" { OwnScreenNote() }
          }
          .padding(.horizontal, 12).padding(.top, 4).padding(.bottom, 16)
          // round 11 (board 13): the screen sits in the middle of a black page
          .frame(minHeight: box.size.height, alignment: .center)
        }
        .scrollBounceBehavior(.basedOnSize)
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) { bottomRow(c) }
      .background(Color.black.ignoresSafeArea())
      .environment(\.colorScheme, .dark)
      .toolbar(.hidden, for: .navigationBar)
      .toolbar(.hidden, for: .tabBar)
      .tint(Palette.text)
      .onChange(of: streamSource(c)) { image = nil; frame = nil; lastTap = nil }
      .task(id: "\(streamSource(c)) \(paneActive)") {
        guard paneActive else { return }
        await stream(c)
      }
      .task { if store.nodes.isEmpty { try? await store.refreshNodes() } }
      .onDisappear { if let c = computer, teach != nil { stopTeaching(c) } }
      .onChange(of: needCode) { _, now in showCodeSheet = now }
      .sheet(isPresented: $showDetails) { ComputerDetailsView(computerId: c.id) }
      .sheet(isPresented: $showFiles) { ComputerFilesView(computerId: c.id) }
      .sheet(isPresented: $showClipboard) { ComputerClipboardView(computerId: c.id) }
      .sheet(item: $sharing) { ShareSheet(items: [$0.url]).ignoresSafeArea() }
      .sheet(isPresented: $pickingTeacher) { TeachAgentPicker(computer: c) { startTeaching(c, with: $0) } }
      .sheet(isPresented: $showCodeSheet) {
        ScreenCodeSheet(computer: c, deviceName: store.nodes.first { $0.id == c.nodeId }?.name ?? c.name, error: codeError) { code in
          store.screenCodes[c.id] = code
          codeError = nil
          codeTry += 1
        }
      }
      .sheet(isPresented: $handingBack) {
        HandBackSheet(agentName: store.agent(c.help?.agentId ?? c.agentIds.first ?? "")?.name ?? "the agent") { handBack(c, note: $0) }
      }
      .sheet(isPresented: $savingLesson) {
        if let teach { TeachSaveSheet(session: teach, computer: c) { lessonSaved(c, teach.agent, chat: $0) } }
      }
      .sheet(item: $lessonChat) { ch in NavigationStack { ChannelView(channel: ch).toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { lessonChat = nil } } } } }
      .alert("Rename", isPresented: $renaming) {
        TextField("Name", text: $newName)
        Button("Cancel", role: .cancel) {}
        Button("Save") { rename(c) }
      }
      .confirmationDialog("Remove \(c.name)?", isPresented: $removing, titleVisibility: .visible) {
        Button(c.kind == "device" ? "Stop sharing this screen" : "Remove", role: .destructive) { remove(c) }
      } message: {
        Text(ComputerRights.removeWarning(c))
      }
    } else if store.canViewComputers {
      ContentUnavailableView("Computer not found", systemImage: "desktopcomputer.trianglebadge.exclamationmark")
    }
  }

  // MARK: pieces

  /** "Ghosty needs you on this computer": take over, or not now. */
  private func helpCard(_ c: Computer, _ help: Computer.Help) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .top, spacing: 12) {
        AgentAvatar(agent: store.agent(help.agentId), size: 36, showStatus: false)
        VStack(alignment: .leading, spacing: 3) {
          Text("\(store.agent(help.agentId)?.name ?? "An agent") needs you on this computer").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
          Text(help.request).font(.system(size: 13)).foregroundStyle(Palette.muted)
        }
      }
      HStack(spacing: 10) {
        Button { takeControl(c) } label: { Text("Take over").frame(maxWidth: .infinity) }.primaryButton().controlSize(.large).disabled(busy || c.status != "ready" || c.controller != nil)
        Button { helpLater = true } label: { Text("Not now").frame(maxWidth: .infinity) }.secondaryButton().controlSize(.large)
      }
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).fill(Palette.card))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.statusNeeds.opacity(0.6)))
    .accessibilityIdentifier("computer-help")
  }

  /** The small header: back, the agent's ghost, the name, the info button and the menu. */
  private func header(_ c: Computer) -> some View {
    let agent = c.agentIds.count == 1 ? store.agent(c.agentIds[0]) : nil
    return HStack(spacing: 10) {
      CircleButton(symbol: "chevron.left", label: "Back", size: 40, id: "computer-back") { dismiss() }
      Spacer(minLength: 8)
      HStack(spacing: 8) {
        if let agent { AgentAvatar(agent: agent, size: 24, showStatus: false) }
        Text(agent.map { "\($0.name)'s computer" } ?? c.name).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
      }
      .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
      Spacer(minLength: 8)
      Button { showInfo.toggle() } label: {
        Image(systemName: "questionmark").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
          .frame(width: 40, height: 40).glassCircle().contentShape(Circle())
      }
      .buttonStyle(.press)
      .accessibilityLabel("Details")
      .accessibilityIdentifier("computer-details")
      .popover(isPresented: $showInfo, attachmentAnchor: .point(.bottom), arrowEdge: .top) {
        ComputerInfoBubble(computerId: c.id, openDevice: { id in
          showInfo = false
          store.route = .device(id: id)
        }, openAll: {
          showInfo = false
          Task { try? await Task.sleep(for: .milliseconds(300)); showDetails = true }
        })
        .presentationCompactAdaptation(.popover)
      }
      moreMenu(c)
    }
    .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 6)
  }

  private func statusText(_ c: Computer, _ s: ComputerState) -> String {
    let who = c.agentIds.first.flatMap { store.agent($0)?.name } ?? "The agent"
    if inControl { return "You're in control. \(who) is paused." }
    if s.working, let a = c.activity { return "\(store.agent(a.agentId)?.name ?? who) is working · \(a.text)" }
    // while it opens, the screen itself says so
    if c.status == "starting" && c.statusText.isEmpty { return "" }
    if c.status != "ready" { return c.statusText.isEmpty ? "It starts when an agent next uses it." : c.statusText }
    return store.doing(c)
  }

  /** The bottom row: the status pill, and Take control or Hand back. */
  private func bottomRow(_ c: Computer) -> some View {
    let s = store.state(of: c)
    return HStack(spacing: 10) {
      HStack(spacing: 8) {
        if s.working { WorkingDots(color: Palette.statusWorking) }
        Text(statusText(c, s)).font(.system(size: 14)).foregroundStyle(Palette.muted).lineLimit(2)
      }
      .accessibilityElement(children: .combine)
      .accessibilityIdentifier("computer-status")
      Spacer(minLength: 8)
      if c.status == "ready", teach == nil { controlButton(c) }
    }
    .padding(.horizontal, 16).padding(.vertical, 10)
    .background(Color.black.ignoresSafeArea(edges: .bottom))
  }

  private func toolIcon(_ symbol: String, _ color: Color) -> some View {
    Image(systemName: symbol).font(.system(size: 16, weight: .medium)).foregroundStyle(color)
      .frame(width: 38, height: 38).contentShape(Circle())
  }

  /** While you are in control: the tools as colored icons in a glass bar at the screen's top right. */
  @ViewBuilder private func toolBar(_ c: Computer) -> some View {
    if !toolsOpen {
      Button { withAnimation(Motion.pick(Motion.soft, reduceMotion)) { toolsOpen = true } } label: { toolIcon("ellipsis", Palette.text) }
        .buttonStyle(.press).glassCapsule().padding(2)
        .transition(.opacity)
        .accessibilityLabel("Show tools").accessibilityIdentifier("computer-tools-show")
    } else {
    HStack(spacing: 2) {
      Button { withAnimation(Motion.pick(Motion.soft, reduceMotion)) { toolsOpen = false } } label: { toolIcon("chevron.right", Palette.muted) }
        .buttonStyle(.press).accessibilityLabel("Hide tools").accessibilityIdentifier("computer-tools-hide")
      if store.features.teach, c.canTransfer, c.status == "ready", teach == nil {
        Button { pickingTeacher = true } label: { toolIcon("record.circle", Palette.toolTeach) }
          .buttonStyle(.press).accessibilityLabel("Teach a task").accessibilityIdentifier("computer-teach")
      }
      if c.canTransfer {
        Menu {
          Button("Paste from iPhone", systemImage: "doc.on.clipboard") { pasteFromPhone(c) }
          Button("Copy to iPhone", systemImage: "iphone.and.arrow.forward") { copyToPhone(c) }
          Button("Send text or open a link…", systemImage: "link") { showClipboard = true }
        } label: { toolIcon("doc.on.clipboard", Palette.toolClipboard) }
          .accessibilityLabel("Clipboard").accessibilityIdentifier("chip-clipboard")
        Button { showFiles = true } label: { toolIcon("folder", Palette.tabChats) }
          .buttonStyle(.press).accessibilityLabel("Files").accessibilityIdentifier("chip-files")
      }
      Menu {
        Button("Return", systemImage: "return") { key(c, "Enter") }
        Button("Tab", systemImage: "arrow.right.to.line") { key(c, "Tab") }
        Button("Escape", systemImage: "escape") { key(c, "Escape") }
        Button("Delete", systemImage: "delete.left") { key(c, "Backspace") }
      } label: { toolIcon("keyboard", Palette.toolKeys) }
        .accessibilityLabel("Keys").accessibilityIdentifier("chip-keys")
      if c.canTransfer, c.status == "ready" {
        Button { screenshot(c) } label: { toolIcon("camera", Palette.toolScreenshot) }
          .buttonStyle(.press).accessibilityLabel("Screenshot").accessibilityIdentifier("chip-screenshot")
      }
    }
    .padding(3)
    .glassCapsule()
    .padding(2)
    .transition(.opacity)
    }
  }

  private func hint(_ c: Computer) -> String {
    if c.status != "ready" { return c.statusText.isEmpty ? "It starts when an agent next uses it." : c.statusText }
    if inControl { return "Tap the screen to click. Agents wait until you give it back." }
    if c.controller != nil { return "Someone else is using it right now." }
    return c.help != nil ? "Take control, do it on the screen, then hand it back." : "Watching live. Take control to use it yourself."
  }

  /** While you're in control: a keyboard, scrolling, and the rest tucked in a menu. */
  @ViewBuilder private func controls(_ c: Computer) -> some View {
    VStack(spacing: 10) {
      if keyboard {
        HStack(spacing: 6) {
          TextField("Type on \(c.name)", text: $typing)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($typingFocused)
            .submitLabel(.send)
            .disabled(sendingTyping)
            .onSubmit { sendTyping(c, enter: true) }
            .padding(.leading, 16)
            .padding(.vertical, 12)
          Button { sendTyping(c, enter: false) } label: {
            Image(systemName: "arrow.up").font(.body.weight(.bold)).foregroundStyle(Color(.systemBackground)).frame(width: 34, height: 34).background(Circle().fill(Color.primary))
          }
          .buttonStyle(.plain)
          .disabled(typing.isEmpty || sendingTyping)
          .opacity(typing.isEmpty ? 0.25 : 1)
          .padding(5)
        }
        .glass(22, interactive: true)
      }
      HStack(spacing: 10) {
        toolButton(keyboard ? "keyboard.chevron.compact.down" : "keyboard", "Keyboard") {
          keyboard.toggle()
          typingFocused = keyboard
        }
        toolButton("chevron.up", "Scroll up") { scroll(c, "up") }
        toolButton("chevron.down", "Scroll down") { scroll(c, "down") }
      }
      .foregroundStyle(Palette.text)
    }
  }

  private func toolButton(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol).font(.title3.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .glass(18, interactive: true)
    .accessibilityLabel(label)
  }

  // MARK: the menu

  private func canRemove(_ c: Computer) -> Bool {
    ComputerRights.canRemove(c, userId: store.me?.id, role: store.role, nodes: store.nodes)
  }

  @ViewBuilder private func moreMenu(_ c: Computer) -> some View {
    Menu {
      Button("Rename", systemImage: "pencil") { newName = c.name; renaming = true }
      if !inControl, c.canTransfer {
        Button("Clipboard", systemImage: "doc.on.clipboard") { showClipboard = true }
        Button("Files", systemImage: "folder") { showFiles = true }
      }
      if !inControl, store.features.teach, c.canTransfer, c.status == "ready", teach == nil, c.controller == nil {
        Button("Teach a task", systemImage: "record.circle") { pickingTeacher = true }
      }
      if c.canTransfer, c.status == "ready" {
        Button("Save a screenshot", systemImage: "camera") { screenshot(c) }
      }
      if c.kind != "device" {
        let stopped = c.status == "stopped"
        Button(stopped ? "Start this computer" : "Stop this computer", systemImage: stopped ? "play" : "power") { setRunning(c, stopped) }
      }
      if canRemove(c) {
        Divider()
        Button(c.kind == "device" ? "Stop sharing this screen" : "Remove", systemImage: "trash", role: .destructive) { removing = true }
      }
    } label: {
      CircleLabel(symbol: "ellipsis")
    }
    .accessibilityLabel("More")
    .accessibilityIdentifier("computer-more")
  }

  private func screenshot(_ c: Computer) {
    Task {
      do { sharing = SharedFile(url: try await store.screenshotFile(c)) } catch is Store.Stale {} catch { self.error = error.localizedDescription }
    }
  }

  private func rename(_ c: Computer) {
    let name = newName.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty, name != c.name else { return }
    Task {
      do { try await store.renameComputer(c, to: name); error = nil } catch is Store.Stale {} catch { self.error = error.localizedDescription }
    }
  }

  private func setRunning(_ c: Computer, _ running: Bool) {
    Task {
      do { try await store.setComputerRunning(c, running); error = nil } catch is Store.Stale {} catch { self.error = error.localizedDescription }
    }
  }

  private func remove(_ c: Computer) {
    Task {
      do {
        try await store.removeComputer(c)
        dismiss()
      } catch is Store.Stale {} catch { self.error = error.localizedDescription }
    }
  }

  private func handBack(_ c: Computer, note: String?) {
    busy = true
    keyboard = false
    Task {
      do { try await store.handBack(c, note: note); error = nil } catch is Store.Stale {} catch { self.error = error.localizedDescription }
      busy = false
    }
  }

  // MARK: teaching

  /** Teaching needs control, so take it first if you don't have it. */
  private func startTeaching(_ c: Computer, with agent: Agent) {
    busy = true
    Task {
      do {
        if !inControl { try await store.control(c, take: true) }
        teach = TeachSession(agent: agent)
        error = nil
      } catch is Store.Stale {} catch { self.error = error.localizedDescription }
      busy = false
    }
  }

  /** Cancel: forget what was recorded and give the computer back. */
  private func stopTeaching(_ c: Computer) {
    teach = nil
    savingLesson = false
    keyboard = false
    Task { try? await store.handBack(c, note: nil) }
  }

  private func lessonSaved(_ c: Computer, _ agent: Agent, chat: Channel?) {
    teach = nil
    keyboard = false
    Task {
      try? await store.handBack(c, note: nil)
      if let chat { lessonChat = chat } else { flash("Sent. \(agent.name) will save it as a skill") }
    }
  }

  private func flash(_ text: String) {
    withAnimation { note = text }
    Task {
      try? await Task.sleep(for: .seconds(2))
      withAnimation { if note == text { note = nil } }
    }
  }

  /** What you copied on this iPhone goes onto the computer's clipboard, then pastes where its cursor is. */
  private func pasteFromPhone(_ c: Computer) {
    guard let text = UIPasteboard.general.string, !text.isEmpty else { return flash("Nothing copied on this iPhone") }
    Task {
      do {
        try await store.setClipboard(c, text)
        let paste = await store.pasteKeys(c)
        teach?.record(store, c, kind: "key", keys: paste)
        try await store.act(c, ["action": AnyEncodable("key"), "keys": AnyEncodable(paste)])
        flash("Pasted from iPhone")
      } catch { self.error = error.localizedDescription }
    }
  }

  private func copyToPhone(_ c: Computer) {
    Task {
      do {
        let text = try await store.clipboard(c)
        if text.isEmpty { return flash("Nothing copied on \(c.name)") }
        UIPasteboard.general.string = text
        flash("Copied to iPhone")
      } catch { self.error = error.localizedDescription }
    }
  }

  @ViewBuilder private func screen(_ c: Computer) -> some View {
    ZStack {
      Color.black
      if let image, c.status == "ready", !needCode, imageCode == c.code {
        GeometryReader { geo in
          let fit = fitted(in: geo.size)
          Image(uiImage: image)
            .resizable()
            .frame(width: fit.width, height: fit.height)
            .position(x: geo.size.width / 2, y: geo.size.height / 2)
            .overlay {
              if let p = lastTap {
                Circle().stroke(Color.white, lineWidth: 2).frame(width: 26, height: 26).position(p).allowsHitTesting(false)
              }
            }
            .contentShape(Rectangle())
            .onTapGesture(coordinateSpace: .local) { pt in tap(c, at: pt, in: geo.size) }
        }
      } else if needCode && c.status == "ready" {
        VStack(spacing: 10) {
          Image(systemName: "lock").font(.title2).foregroundStyle(.white.opacity(0.7))
          Text("Enter \(c.name)'s \(c.codeLabel) to open it.").font(.callout).foregroundStyle(.white).multilineTextAlignment(.center)
          Button("Enter \(c.codeLabel)") { showCodeSheet = true }.buttonStyle(.bordered).tint(.white).accessibilityIdentifier("computer-enter-code")
        }.padding(20)
      } else if c.status == "ready" || c.status == "starting" {
        VStack(spacing: 12) {
          ProgressView().tint(.white)
          Text(c.status == "starting" ? "Starting the computer…" : "Connecting…").font(.system(size: 15)).foregroundStyle(.white.opacity(0.85))
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("computer-opening")
      } else {
        Text("This computer isn't running").foregroundStyle(.white.opacity(0.7)).font(.callout)
      }
    }
    .aspectRatio(frame.map { CGFloat(max($0.width, 1)) / CGFloat(max($0.height, 1)) } ?? 16 / 10, contentMode: .fit)
    // edge to edge; a thin line while you're in control so it's clear your taps go to it
    .overlay { if inControl { Rectangle().strokeBorder(Palette.red.opacity(0.7), lineWidth: 2) } }
    .padding(.horizontal, -12)
  }

  /** Take control (white pill), or hand back to the agent. */
  @ViewBuilder private func controlButton(_ c: Computer) -> some View {
    let who = c.agentIds.first.flatMap { store.agent($0)?.name }
    Button {
      if inControl {
        if !c.agentIds.isEmpty { handingBack = true } else { handBack(c, note: nil) }
        return
      }
      takeControl(c)
    } label: {
      Group {
        if inControl {
          Text("Give back\(who.map { " to \($0)" } ?? "")").foregroundStyle(.white)
            .padding(.horizontal, 18).frame(height: 44).background(Capsule().fill(Palette.red))
        } else {
          Text("Take control").foregroundStyle(Palette.text)
            .padding(.horizontal, 18).frame(height: 44).glassPill(interactive: true)
        }
      }
      .font(.system(size: 15, weight: .semibold)).lineLimit(1)
    }
    .buttonStyle(.press)
    .accessibilityLabel(inControl ? "Give back\(who.map { " to \($0)" } ?? "")" : "Take control")
    .disabled(busy || (c.controller != nil && !inControl))
    .accessibilityIdentifier("computer-control")
  }

  private func takeControl(_ c: Computer) {
    busy = true
    Task {
      do { try await store.control(c, take: true); error = nil } catch is Store.Stale {} catch { self.error = error.localizedDescription }
      busy = false
    }
  }

  private func fitted(in size: CGSize) -> CGSize {
    guard let f = frame, f.width > 0, f.height > 0 else { return size }
    let s = min(size.width / CGFloat(f.width), size.height / CGFloat(f.height))
    return CGSize(width: CGFloat(f.width) * s, height: CGFloat(f.height) * s)
  }

  /** A new state, code, code attempt or sign-in starts the screen over; hiding the tab only pauses it. */
  private func streamSource(_ c: Computer) -> String { "\(c.status) \(c.code ?? "") \(codeTry) \(store.session)" }

  /** A fetched screenshot, decoded off the main thread, becomes the picture. */
  private func show(_ f: Frame) async throws {
    let img = await ScreenStreaming.image(f.image)
    try Task.checkCancellation()
    guard let img else { return }
    frame = f.width > 0 ? f : Frame(image: f.image, width: Int(img.size.width), height: Int(img.size.height))
    image = img
    error = nil
  }

  /** About two frames a second while it's on screen; faster feels no better on a phone. */
  private func stream(_ c: Computer) async {
    imageCode = c.code
    guard c.status == "ready" else { return }
    if c.code != nil { return await streamWithCode(c) }
    needCode = false
    var failures = 0
    while !Task.isCancelled {
      do {
        let f = try await store.screen(c, maxAge: 1000)
        try Task.checkCancellation()
        try await show(f)
        failures = 0
      } catch {
        if Task.isCancelled { return }
        image = nil; frame = nil
        self.error = error.localizedDescription
        failures += 1
        try? await Task.sleep(for: ScreenStreaming.retryDelay(failures: failures, base: .seconds(2)))
      }
      try? await Task.sleep(for: .milliseconds(450))
    }
  }

  /**
   * A screen with a code: open it with the code (asked once while the app is open), and keep the
   * live view's socket open, which keeps it open. Its frames come over the socket; with Remote
   * Desktop the socket only holds the screen open and the picture comes from screenshots.
   */
  private func streamWithCode(_ c: Computer) async {
    guard let code = store.screenCodes[c.id] else {
      image = nil
      needCode = true
      return
    }
    needCode = false
    /** sockets in a row that ended without a good frame: each waits longer before the next (ScreenStreaming.retryDelay) */
    var failures = 0
    while !Task.isCancelled {
      let view: Store.LiveView, ws: URLSessionWebSocketTask
      do {
        (view, ws) = try await store.openView(c, code: code)
      } catch let f as API.Failure where f.status == 403 {
        guard !Task.isCancelled else { return }
        // a wrong code, or too many: ask again with what the device said
        store.screenCodes[c.id] = nil
        image = nil
        codeError = f.message
        needCode = true
        return
      } catch {
        if Task.isCancelled { return }
        image = nil; frame = nil
        self.error = error.localizedDescription
        failures += 1
        try? await Task.sleep(for: ScreenStreaming.retryDelay(failures: failures, base: .seconds(2)))
        continue
      }
      let good: Bool = await withTaskCancellationHandler {
        guard !Task.isCancelled else { return false }
        ws.resume()
        error = nil
        if view.transport == "frames" { return await receiveFrames(ws) }
        var gotFrame = false
        let drain = Task { while (try? await ws.receive()) != nil {} }
        while !Task.isCancelled, ws.state == .running {
          do {
            let f = try await store.screen(c, maxAge: 1000)
            try Task.checkCancellation()
            try await show(f)
            gotFrame = true
          } catch {
            if Task.isCancelled { break }
            image = nil; frame = nil
            self.error = error.localizedDescription
            try? await Task.sleep(for: .seconds(2))
          }
          try? await Task.sleep(for: .milliseconds(450))
        }
        drain.cancel()
        return gotFrame
      } onCancel: {
        ws.cancel(with: .goingAway, reason: nil)
      }
      ws.cancel(with: .goingAway, reason: nil)
      if Task.isCancelled { return }
      image = nil; frame = nil
      failures = good ? 0 : failures + 1
      try? await Task.sleep(for: ScreenStreaming.retryDelay(failures: failures))
    }
  }

  /**
   * The "frames" transport: the device pushes full screens over the socket. Each is decoded off the main
   * thread; while one decodes, newer ones wait in a single slot and only the newest is decoded next, so a
   * slow phone skips frames instead of falling behind. Small messages (the device's errors) are read
   * straight away and never skipped. Says whether at least one good frame came through.
   */
  private func receiveFrames(_ ws: URLSessionWebSocketTask) async -> Bool {
    let gate = FrameGateBox()
    defer { gate.worker?.cancel() }
    receiving: while !Task.isCancelled {
      guard let m = try? await ws.receive(), !Task.isCancelled else { break }
      guard case .string(let text) = m else { continue }
      if text.utf8.count <= ScreenStreaming.inlineLimit {
        switch await ScreenStreaming.message(text) {
        case .error(let message):
          self.error = message; image = nil; frame = nil
          break receiving
        case .frame(let f, let img):
          guard !Task.isCancelled else { break receiving }
          frame = f; image = img; gate.good = true
        case .other: continue
        }
        continue
      }
      guard gate.slot.offer(text) else { continue }
      gate.worker = Task {
        var next: String? = text
        while let current = next, !Task.isCancelled {
          if case .frame(let f, let img) = await ScreenStreaming.message(current), !Task.isCancelled {
            frame = f; image = img; gate.good = true
          }
          next = gate.slot.finished()
        }
      }
    }
    return gate.good
  }

  private func tap(_ c: Computer, at pt: CGPoint, in size: CGSize) {
    guard inControl, let f = frame else { return }
    let fit = fitted(in: size)
    let ox = (size.width - fit.width) / 2, oy = (size.height - fit.height) / 2
    let x = (pt.x - ox) / fit.width * CGFloat(f.width), y = (pt.y - oy) / fit.height * CGFloat(f.height)
    guard x >= 0, y >= 0, x <= CGFloat(f.width), y <= CGFloat(f.height) else { return }
    lastTap = pt
    teach?.record(store, c, kind: "click", frame: f, x: Int(x.rounded()), y: Int(y.rounded()))
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    perform(c, ["action": AnyEncodable("click"), "x": AnyEncodable(Double(x)), "y": AnyEncodable(Double(y)), "space": AnyEncodable(["width": f.width, "height": f.height])])
    Task {
      try? await Task.sleep(for: .milliseconds(600))
      lastTap = nil
    }
  }

  private func sendTyping(_ c: Computer, enter: Bool) {
    guard !sendingTyping else { return }
    let text = typing
    sendingTyping = true
    Task {
      defer { sendingTyping = false }
      do {
        if !text.isEmpty {
          teach?.record(store, c, kind: "type", text: text)
          try await store.act(c, ["action": AnyEncodable("type"), "text": AnyEncodable(text)])
        }
        typing = ""
        if enter {
          teach?.record(store, c, kind: "key", frame: frame, keys: "Enter")
          try await store.act(c, ["action": AnyEncodable("key"), "keys": AnyEncodable("Enter")])
        }
        error = nil
      } catch { self.error = error.localizedDescription }
    }
  }

  private func key(_ c: Computer, _ k: String) {
    teach?.record(store, c, kind: "key", frame: frame, keys: k)
    perform(c, ["action": AnyEncodable("key"), "keys": AnyEncodable(k)])
  }

  private func scroll(_ c: Computer, _ dir: String) {
    guard let f = frame else { return }
    teach?.record(store, c, kind: "scroll", x: f.width / 2, y: f.height / 2, direction: dir)
    perform(c, ["action": AnyEncodable("scroll"), "x": AnyEncodable(f.width / 2), "y": AnyEncodable(f.height / 2), "direction": AnyEncodable(dir), "amount": AnyEncodable(3)])
  }

  private func perform(_ c: Computer, _ action: [String: AnyEncodable]) {
    Task {
      do { try await store.act(c, action) } catch { self.error = error.localizedDescription }
    }
  }
}

/**
 * Screens arrive as big images: these turn them into pictures away from the main thread, and say how long
 * to wait before opening a screen again after it failed.
 */
enum ScreenStreaming {
  /** socket messages up to this size are read straight away (errors, notes); bigger ones are frames */
  static let inlineLimit = 16 * 1024
  /** the most pixels across a thumbnail needs: 320 points (the widest ScreenThumb) on a 3x screen */
  static let thumbPixels = 960
  static let maxRetryDelay: Duration = .seconds(30)

  enum Message: Sendable {
    case frame(Frame, UIImage)
    case error(String?)
    case other
  }

  /**
   * How long to wait before trying again after `failures` failures in a row: `base` for the first (and when
   * nothing failed), then doubling up to `cap`. A good frame sets the count back to zero.
   */
  static func retryDelay(failures: Int, base: Duration = .seconds(1), cap: Duration = maxRetryDelay) -> Duration {
    guard failures > 1 else { return min(base, cap) }
    var delay = base
    for _ in 1..<min(failures, 32) {
      delay *= 2
      if delay >= cap { return cap }
    }
    return delay
  }

  /** Image bytes as a picture ready to draw, decoded on a background thread; `maxPixels` shrinks it for small views. */
  static func image(_ data: Data, maxPixels: Int? = nil) async -> UIImage? {
    await Task.detached(priority: .userInitiated) { ScreenStreaming.decode(data, maxPixels: maxPixels) }.value
  }

  /** A socket message read and decoded on a background thread. */
  static func message(_ text: String) async -> Message {
    await Task.detached(priority: .userInitiated) { ScreenStreaming.read(text) }.value
  }

  static func read(_ text: String) -> Message {
    struct Msg: Decodable { var type: String; var image: String?; var width: Int?; var height: Int?; var message: String? }
    guard let msg = try? JSONDecoder().decode(Msg.self, from: Data(text.utf8)) else { return .other }
    if msg.type == "error" { return .error(msg.message) }
    guard msg.type == "frame", let b64 = msg.image, let data = Data(base64Encoded: b64), let img = decode(data, maxPixels: nil) else { return .other }
    return .frame(Frame(image: data, width: msg.width ?? Int(img.size.width), height: msg.height ?? Int(img.size.height)), img)
  }

  static func decode(_ data: Data, maxPixels: Int?) -> UIImage? {
    guard let maxPixels else {
      let img = UIImage(data: data)
      return img?.preparingForDisplay() ?? img
    }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixels,
    ]
    guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    return UIImage(cgImage: cg)
  }
}

/**
 * One slot for work that arrives faster than it can be done: the first item starts at once; while it runs,
 * a newer item replaces any waiting one, and when the work finishes only the newest waiting item runs next.
 */
struct LatestOnly<Item> {
  private(set) var busy = false
  private(set) var waiting: Item?

  /** true: start on `item` now. false: it waits (replacing an older waiting item) until the current work finishes. */
  mutating func offer(_ item: Item) -> Bool {
    if busy { waiting = item; return false }
    busy = true
    return true
  }

  /** The current work is done: the item to do next, or nil (and the slot is free). */
  mutating func finished() -> Item? {
    guard let next = waiting else { busy = false; return nil }
    waiting = nil
    return next
  }
}

/** The live view's frame slot and its decoding task, shared between the socket loop and the decoder. */
@MainActor private final class FrameGateBox {
  var slot = LatestOnly<String>()
  var worker: Task<Void, Never>?
  var good = false
}

/** The box for a screen's code: six digits, or a password. Typed codes stay in memory only. */
struct ScreenCodeField: View {
  var kind: String
  @Binding var code: String
  var onSubmit: () -> Void = {}

  static func ready(_ kind: String?, _ code: String) -> Bool { kind == nil || (kind == "pin" ? code.count == 6 : !code.isEmpty) }

  var body: some View {
    RevealField(placeholder: kind == "pin" ? "6-digit PIN" : "Password", text: $code, label: "The screen's \(kind == "pin" ? "PIN" : "password")")
      .keyboardType(kind == "pin" ? .numberPad : .default)
      .textContentType(.oneTimeCode) // keeps iOS from offering to save it as a password
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(.go)
      .onSubmit { if Self.ready(kind, code) { onSubmit() } }
      .onChange(of: code) { _, v in
        if kind == "pin" {
          let digits = String(v.filter(\.isNumber).prefix(6))
          if digits != v { code = digits }
        } else if v.count > 200 { code = String(v.prefix(200)) }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 11)
      .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(.secondarySystemBackground)))
  }
}

/** Your own screen: only agents that run on it can use it. */
private struct OwnScreenNote: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Label("Your own screen", systemImage: "lock").font(.subheadline.weight(.semibold))
      Text("Only you can see it. Only agents that run on it can use it, and only for things you ask them.")
        .font(.footnote)
        .foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .card(Corner.card, padding: 14)
  }
}
