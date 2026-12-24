import SwiftUI
import UIKit

/**
 * One device, opened from its group on the Computers tab (apps/web/src/views/DevicePage.tsx): whether
 * agents can use it, whether it's shared, whether it runs agents' own computers, and using it from this
 * iPhone with the remote desktop app its owner likes. Everything else is behind "…" (DeviceMore).
 */
struct DeviceDetail: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var nodeId: String
  private var fallback: AgentNode?
  @State private var action = FormAction()
  @State private var page: DevicePageRoute?
  @State private var removed = false
  @State private var extras: DeviceExtras?

  init(nodeId: String) { self.nodeId = nodeId }
  init(node: AgentNode) { self.nodeId = node.id; self.fallback = node }

  private var current: AgentNode? { store.nodes.first { $0.id == nodeId } ?? fallback }
  private func mine(_ n: AgentNode) -> Bool { n.mine == true }
  private func editable(_ n: AgentNode) -> Bool { store.canManage && mine(n) }

  var body: some View {
    KitPage(current?.name ?? "Computers") {
      if current != nil { CircleButton(symbol: "ellipsis", label: "More", id: "device-menu") { page = .more } }
      else { Color.clear.frame(width: 44, height: 44) }
    } content: {
      if let n = current {
        notices(n)
        if mine(n) { switches(n) } else { facts(n) }
        InlineError(error: action.error)
        if mine(n) { RemoteApps(node: n, saved: extras?.saved ?? n.remoteDesktop.map { [$0] } ?? []) { await load() } }
      } else {
        Text("That computer is gone.").font(.system(size: 15)).foregroundStyle(Palette.muted).frame(maxWidth: .infinity)
      }
    }
    .bubbleRefresh {
      do { try await store.refreshNodes() } catch { action.error = error.localizedDescription }
      await store.refreshComputers()
      await load()
    }
    .accessibilityIdentifier("screen-device")
    .navigationDestination(item: $page) { route in
      switch route {
      case .more: DeviceMore(nodeId: nodeId, saved: extras?.saved, onRemoved: { removed = true; page = nil }, reload: { await load() })
      case .setUp: DeviceSetUp(nodeId: nodeId)
      }
    }
    .onChange(of: page) { _, now in if now == nil && removed { dismiss() } }
    .task { await store.refreshComputers() }
    .task(id: nodeId) { await load() }
    .task {
      // follow an update or a device coming back
      while !Task.isCancelled {
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
        try? await store.refreshNodes()
      }
    }
  }

  private func load() async { if let next = try? await store.deviceExtras(nodeId) { extras = next } }

  /** One line each, only when something needs saying. */
  @ViewBuilder private func notices(_ n: AgentNode) -> some View {
    let canRetry = mine(n) || store.isOwner
    if !n.online {
      DeviceNotice(text: DeviceDetail.offline(n.lastSeen), action: canRetry ? "Retry" : nil, busy: action.busy) {
        action.run { try? await store.refreshDevice(n.id); try await store.refreshNodes() }
      }
    }
    if let update = n.update, update.state != "idle" {
      let failed = update.state == "failed"
      DeviceNotice(text: update.message.flatMap { $0.isEmpty ? nil : $0 } ?? (failed ? "The update failed" : "Updating…"), bad: failed,
                   action: failed && store.isOwner && n.online ? "Retry" : nil, busy: action.busy) {
        action.run { try await store.updateDeviceWisp(n.id) }
      }
    }
  }

  /** "Offline since 3:12 PM", or the day when it wasn't today. */
  static func offline(_ lastSeen: String?, now: Date = Date()) -> String {
    guard let lastSeen, let at = Wire.date(lastSeen) else { return "Never connected" }
    return "Offline since \(Calendar.current.isDate(at, inSameDayAs: now) ? at.formatted(date: .omitted, time: .shortened) : at.formatted(.dateTime.month(.abbreviated).day()))"
  }

  /** why it can't run agents' own computers, or nil when it can */
  static func hostProblem(_ n: AgentNode, kind: String?) -> String? {
    if kind == "thin" { return "It's set up as a light computer" }
    guard let vm = n.capabilities?.vm else { return "Not checked yet" }
    return vm.ok ? nil : DeviceText.setupNeed(n.capabilities?.platform, vm.detail)
  }

  private func switches(_ n: AgentNode) -> some View {
    let word = DeviceText.word(n.capabilities?.platform)
    let paused = n.paused == true
    let problem = Self.hostProblem(n, kind: extras?.kind)
    let turn = paused ? "on" : "off"
    let elsewhere = n.capabilities?.platform == "linux" ? "Turn it \(turn) on it: bubble-ai node \(paused ? "resume" : "pause")" : "Turn it \(turn) in Bubble AI's menu on that \(word)"
    return KitCard {
      // only the Bubble AI app on that very computer can pause it: here it shows how things stand
      KitSwitch("sparkles", "Agents can use this \(word)", sub: elsewhere, isOn: .constant(!paused))
        .disabled(true).accessibilityIdentifier("device-agents")
      KitSwitch("person.2", "Share it with the workspace", isOn: Binding(get: { n.shared == true }, set: { on in
        action.run { try await store.updateNode(n.id, ["shared": AnyEncodable(on)]) }
      }))
      .disabled(!editable(n) || action.busy).accessibilityIdentifier("device-shared")
      if let problem {
        KitRow("shippingbox", "Run agents' own computers on it", sub: problem) {
          if extras?.kind != "thin" {
            KitPill(title: "Set up") { page = .setUp }.accessibilityIdentifier("device-vm-setup")
          }
        }
      } else {
        KitSwitch("shippingbox", "Run agents' own computers on it", isOn: Binding(get: { n.role != "headless" && n.role != "screen" }, set: { on in
          action.run { try await store.updateNode(n.id, ["role": .nullable(on ? "vms" : "headless")]) }
        }))
        .disabled(!editable(n) || action.busy).accessibilityIdentifier("device-role-vms")
      }
    }
  }

  /** someone else's computer: how things stand, nothing to change */
  private func facts(_ n: AgentNode) -> some View {
    KitCard {
      KitRow("person.2", "Shared with", value: n.shared == true ? "The workspace" : "Just \(n.ownerName ?? "its owner")", end: .none)
      KitRow("sparkles", "Agents can use it", value: n.paused == true ? "No" : "Yes", end: .none)
      KitRow("shippingbox", "Agents' own computers", value: Self.hostProblem(n, kind: extras?.kind) == nil && n.role != "headless" && n.role != "screen" ? "Yes" : "No", end: .none)
    }
  }
}

private enum DevicePageRoute: Hashable { case more, setUp }

/** A line about the device with one thing to do about it. */
private struct DeviceNotice: View {
  var text: String
  var bad = false
  var action: String?
  var busy: Bool
  var run: () -> Void
  var body: some View {
    KitCard {
      HStack(spacing: 12) {
        Text(text).font(.system(size: 15)).foregroundStyle(bad ? Palette.red : Palette.muted)
          .frame(maxWidth: .infinity, alignment: .leading)
        if let action { KitPill(title: action, action: run).disabled(busy) }
      }
      .padding(.horizontal, 16).padding(.vertical, 8).frame(minHeight: 52)
    }
  }
}

/** Using it from this iPhone: each app's row, with Connect or Set up. Each keeps its own sign-in. */
private struct RemoteApps: View {
  @Environment(Store.self) private var store
  var node: AgentNode
  var saved: [OwnRemoteDesktop]
  var apps: [RemoteApp] = RemoteApp.main
  var caption = true
  var changed: () async -> Void

  private var device: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone" }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if caption { KitCaption("Use this \(DeviceText.word(node.capabilities?.platform)) from this \(device)") }
      KitCard(inset: 16) {
        ForEach(apps) { app in
          RemoteAppRow(node: node, state: RemoteAppState(app, caps: node.capabilities, saved: saved), saved: saved, changed: changed)
        }
        // one of the other apps is in use or on the computer: a way to it from here, as on the desktop
        let others = apps == RemoteApp.main ? RemoteApp.others.map { RemoteAppState($0, caps: node.capabilities, saved: saved) }.filter { $0.value != nil || $0.installed } : []
        if !others.isEmpty {
          NavigationLink { OtherRemoteApps(nodeId: node.id, reload: changed) } label: {
            KitRow("Something else", sub: others.map(\.label).joined(separator: ", "), minHeight: 60) { EmptyView() } trailing: { KitValue() }
          }
          .buttonStyle(.plain)
        }
      }
      Text("Each opens in its own app, with its own sign-in.")
        .font(.system(size: 14)).foregroundStyle(Palette.muted)
        .padding(.horizontal, 16).padding(.top, 10)
    }
  }
}

private struct RemoteAppRow: View {
  @Environment(Store.self) private var store
  var node: AgentNode
  var state: RemoteAppState
  var saved: [OwnRemoteDesktop]
  var changed: () async -> Void
  @State private var open = false
  @State private var copied = false

  var body: some View {
    VStack(spacing: 0) {
      KitRow(state.label, sub: state.installed ? "Installed" : nil, subColor: Kit.on, minHeight: 60) { EmptyView() } trailing: {
        switch state.button {
        case .connect(let url):
          KitPill(title: "Connect", main: true) { RemoteAppRow.connect(url, app: state.app) }
            .accessibilityLabel("Connect with \(state.label)")
        case .copy(let value):
          KitPill(title: copied ? "Copied" : "Copy ID", main: true) {
            UIPasteboard.general.string = value
            copied = true
            Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
          }
          .accessibilityLabel("Copy the \(state.label) ID")
        case .ask:
          KitPill(title: "Connect", main: true) { open.toggle() }.accessibilityLabel("Connect with \(state.label)")
        case .setUp:
          // no maker's page to get it from: there's only its address to add
          let word = state.app.download == nil ? "Add" : "Set up"
          KitPill(title: word) { open.toggle() }.accessibilityLabel("\(word) \(state.label)")
        }
      }
      .accessibilityIdentifier("remote-\(state.app.rawValue)")
      if open && state.value == nil {
        RemoteAsk(node: node, app: state.app, installed: state.installed, current: nil, saved: saved) { open = false; await changed() }
      }
    }
  }

  /** The app on this phone when it's here, else its App Store page. */
  static func connect(_ url: URL, app: RemoteApp) {
    UIApplication.shared.open(url, options: [:]) { opened in
      if !opened, let store = app.appStore { UIApplication.shared.open(store) }
    }
  }
}

/** The box under a row for its ID, address or link. Never a password. */
private struct RemoteAsk: View {
  @Environment(Store.self) private var store
  var node: AgentNode
  var app: RemoteApp
  var installed: Bool
  var current: OwnRemoteDesktop?
  var saved: [OwnRemoteDesktop]
  var done: () async -> Void
  @State private var value = ""
  @State private var name = ""
  @State private var copied: String?
  @State private var action = FormAction()

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if current == nil && !installed {
        if app == .rustdesk {
          Text("On \(node.name), run this. It asks first, then shows its ID here.").font(.system(size: 14)).foregroundStyle(Palette.muted)
          CopyLine(text: "bubble-ai node rustdesk")
        } else if let link = app.download {
          KitPill(title: copied == link.absoluteString ? "Copied" : "Copy the link for \(node.name)", symbol: "link", grow: true) { copy(link.absoluteString) }
        }
      }
      if app == .other { field("Its name", $name) }
      field(placeholder, $value)
        .keyboardType(app.field == .link ? .URL : .asciiCapable)
        .accessibilityIdentifier("remote-value")
      HStack(spacing: 8) {
        KitPill(title: current == nil && installed ? "Connect" : "Save", main: true, action: save).disabled(action.busy || value.trimmed.isEmpty)
        if current == nil, let store = app.appStore { KitPill(title: "Get the app") { UIApplication.shared.open(store) } }
        if current == nil && app == .chrome { KitPill(title: "Open it") { UIApplication.shared.open(app.download!) } }
      }
      InlineError(error: action.error)
    }
    .padding(.horizontal, 16).padding(.bottom, 14)
    .onAppear { value = current?.value ?? ""; name = current?.name ?? "" }
  }

  private var placeholder: String {
    switch app.field {
    case .id: "Its ID, like 123 456 789"
    case .address: "Name or address, like shop-pc.local"
    case .link: app == .chrome ? "remotedesktop.google.com link" : "https://…"
    }
  }

  private func field(_ prompt: String, _ text: Binding<String>) -> some View {
    TextField(prompt, text: text)
      .font(.system(size: 16))
      .textInputAutocapitalization(.never).autocorrectionDisabled()
      .onChange(of: text.wrappedValue) { action.error = nil }
      .padding(.horizontal, 14).frame(height: 44)
      .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Kit.well))
  }

  private func copy(_ text: String) {
    UIPasteboard.general.string = text
    copied = text
    Task { try? await Task.sleep(for: .seconds(1.5)); copied = nil }
  }

  private func save() {
    let remote = OwnRemoteDesktop(app: app, typed: value, name: name)
    if let problem = remote.problem { action.error = problem; return }
    // Connect opens it now; saving goes on beside it
    if current == nil && installed, let link = remote.link { RemoteAppRow.connect(link, app: app) }
    action.run {
      try await store.setRemoteDesktops(node.id, saved.filter { $0.app != app } + [remote])
      await done()
    }
  }
}

/** The one or two real steps before a computer can run agents' own computers. */
private struct DeviceSetUp: View {
  @Environment(Store.self) private var store
  var nodeId: String
  @State private var action = FormAction()

  var body: some View {
    let n = store.nodes.first { $0.id == nodeId }
    KitPage("Set up \(n?.name ?? "it")", spacing: 16) {
      if let n {
        let vm = n.capabilities?.vm
        let detail = vm?.detail ?? ""
        let platform = n.capabilities?.platform
        if vm?.ok == true {
          line("It's ready. Go back and switch it on.")
        } else {
          if n.capabilities == nil {
            line("Connect \(n.name) first.")
          } else if detail.range(of: "not running", options: .caseInsensitive) != nil {
            line("Open \(detail.range(of: "podman", options: .caseInsensitive) != nil ? "Podman" : "Docker") on \(n.name), then check again.")
          } else {
            if platform != "win32" {
              line("In a terminal on \(n.name), run:")
              CopyLine(text: "bubble-ai setup")
              line("Or install Docker yourself:")
            } else {
              line("Install Docker Desktop on it:")
            }
            Link(destination: URL(string: platform == "linux" ? "https://docs.docker.com/engine/install/" : "https://www.docker.com/products/docker-desktop/")!) {
              KitPillLabel(title: "Get Docker")
            }
          }
          KitPill(title: action.busy ? "Checking…" : "Check again", main: true) { action.run { try await store.refreshDevice(n.id) } }
            .disabled(action.busy || !n.online)
          InlineError(error: action.error)
        }
      }
    }
  }

  private func line(_ text: String) -> some View { Text(text).font(.system(size: 15)).foregroundStyle(Palette.muted) }
}

/** Everything else a device has: who uses it, its screen, other remote apps, its AI apps, then updating and removing it. */
private struct DeviceMore: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var nodeId: String
  /** every remote app saved for it; nil on a hub that didn't say */
  var saved: [OwnRemoteDesktop]?
  var onRemoved: () -> Void
  var reload: () async -> Void
  @State private var removing = false
  @State private var action = FormAction()
  @State private var watching: WatchRoute?
  @State private var addingAgent = false
  /** what this device's AI tools reported (its "Found on it") */
  @State private var shelf: DeviceShelf?

  private var current: AgentNode? { store.nodes.first { $0.id == nodeId } }
  private func mine(_ n: AgentNode) -> Bool { n.mine == true }

  var body: some View {
    VStack(spacing: 0) {
      TopBar {
        CircleButton(symbol: "chevron.left", label: "Back", id: "device-back") { dismiss() }
      } center: {
        Text("More").font(.system(size: 18, weight: .semibold)).foregroundStyle(Palette.text).accessibilityAddTraits(.isHeader)
      } trailing: {
        Color.clear.frame(width: 44, height: 44)
      }
      if let n = current { content(n) } else { Spacer() }
    }
    .background(Palette.sheet.ignoresSafeArea())
    .toolbar(.hidden, for: .navigationBar)
    .toolbar(.hidden, for: .tabBar)
    .navigationBarBackButtonHidden(true)
    .tint(Palette.text)
    .navigationDestination(item: $watching) { ComputerDetail(computerId: $0.id) }
    .sheet(isPresented: $addingAgent) { AddAgent(nodeId: nodeId) { _ in } }
    .task(id: nodeId) {
      guard store.canManage else { return }
      try? await store.refreshConnectors()
      try? await store.refreshSkills()
      shelf = (try? await store.deviceShelves())?.first { $0.nodeId == nodeId }
      if store.features.apple && store.apple == nil { await store.refreshApple() }
    }
    .confirmationDialog("Remove \(current?.name ?? "this device")? Its token stops working.", isPresented: $removing, titleVisibility: .visible) {
      Button("Remove device", role: .destructive) { if let n = current { action.run { try await store.deleteNode(n.id); onRemoved() } } }
    }
  }

  private func update(_ n: AgentNode) { action.run { try await store.updateDeviceWisp(n.id) } }

  private func content(_ n: AgentNode) -> some View {
    List {
      header(n)
      if !n.online && (mine(n) || store.isOwner) { bringBack(n) }
      if n.update != nil, n.update?.state != "idle" { updating(n) }
      AgentsHere(node: n) { addingAgent = true }
      if store.canManage { FoundAndApple(node: n, shelf: shelf) }
      if mine(n) && store.canViewComputers { YourScreen(node: n) { watching = WatchRoute(id: $0) } }
      if mine(n) { remote(n) }
      HarnessesSection(node: n)
      manage(n)
      InlineError(error: action.error).listRowBackground(Color.clear)
    }
    .listStyle(.insetGrouped)
    // the app's own cards, not the stock list: its type, row height, spacing and accent
    .font(.system(size: 15))
    .tint(Palette.accent)
    .listSectionSpacing(14)
    .environment(\.defaultMinListRowHeight, 52)
    .groundBackground(Palette.sheet)
    .accessibilityIdentifier("device-list")
    .bubbleRefresh { do { try await store.refreshNodes() } catch { action.error = error.localizedDescription }; await store.refreshComputers() }
  }

  /** The apps with no row of their own, and what's saved, to read, copy, change or take off. */
  private func remote(_ n: AgentNode) -> some View {
    let list = saved ?? n.remoteDesktop.map { [$0] } ?? []
    let count = (RemoteApp.main + RemoteApp.others).filter { RemoteAppState($0, caps: n.capabilities, saved: list).value != nil }.count
    return Section {
      NavigationLink { OtherRemoteApps(nodeId: nodeId, reload: reload) } label: {
        Text("Another remote app").font(.system(size: 15)).foregroundStyle(Palette.text)
      }
      .accessibilityIdentifier("device-remote-other")
      if count > 0 {
        NavigationLink { SavedRemoteIDs(nodeId: nodeId, reload: reload) } label: {
          Text("Saved remote IDs").font(.system(size: 15)).foregroundStyle(Palette.text)
        }
        .accessibilityIdentifier("device-remote-saved")
      }
    }
    .listRowBackground(Palette.card)
  }

  // MARK: sections

  private func header(_ n: AgentNode) -> some View {
    Section {
      HStack(spacing: 12) {
        GroupIcon(symbol: "desktopcomputer", dim: !n.online)
        VStack(alignment: .leading, spacing: 2) {
          Text(n.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
          Text(subtitle(n)).font(.system(size: 13)).foregroundStyle(Palette.faint)
        }
        Spacer(minLength: 6)
        NodePill(node: n)
      }
      if n.paused == true { Text("Paused. Resume it on \(n.name).").font(.footnote).foregroundStyle(Palette.muted) }
    }.listRowBackground(Palette.card)
  }

  private func subtitle(_ n: AgentNode) -> String {
    var parts: [String] = []
    if let owner = n.ownerName { parts.append(n.mine == true ? owner : "\(owner)'s") }
    if let caps = n.capabilities { parts.append(caps.osName) }
    return parts.isEmpty ? (n.online ? "Online" : "Offline") : parts.joined(separator: " · ")
  }

  /** Offline: when it was last seen, and how to bring it back. */
  private func bringBack(_ n: AgentNode) -> some View {
    Section {
      Text(n.lastSeen == nil ? "It hasn't connected yet. Agents on it will wait." : lastSeen(n) + " Agents on it are paused until it is back.").font(.system(size: 15)).foregroundStyle(Palette.muted)
      step(1, n.lastSeen == nil ? "Open Bubble AI on that computer and pick Join my Bubble AI" : "Turn it on and wake it up")
      step(2, "Make sure it is on the same Wi-Fi, or Away from home is on")
      if n.lastSeen != nil { step(3, "Open Bubble AI on it if it is not running") }
      Button { action.run { try await store.refreshNodes() } } label: { Label("Check again", systemImage: "arrow.clockwise").frame(maxWidth: .infinity) }
        .secondaryButton().controlSize(.large).disabled(action.busy).accessibilityIdentifier("device-check-again")
    } header: { ListCaption("To bring it back") }.listRowBackground(Palette.card)
  }

  private func lastSeen(_ n: AgentNode) -> String {
    guard let d = n.lastSeen.flatMap({ Wire.date($0) }) else { return "" }
    return "Last seen \(d.formatted(date: .abbreviated, time: .shortened))."
  }

  private func step(_ n: Int, _ text: String) -> some View {
    HStack(spacing: 12) {
      Text("\(n)").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.muted).frame(width: 26, height: 26)
        .background(Circle().fill(Palette.control)).overlay(Circle().strokeBorder(Palette.hairline))
      Text(text).font(.system(size: 15)).foregroundStyle(Palette.text)
    }
  }

  /** An update in progress, or the one that failed. */
  private func updating(_ n: AgentNode) -> some View {
    Section {
      HStack(spacing: 12) {
        if n.isUpdating { ProgressView() } else { Image(systemName: "exclamationmark.triangle").foregroundStyle(Palette.red) }
        VStack(alignment: .leading, spacing: 2) {
          Text(n.isUpdating ? "Updating Bubble AI on \(n.name)" : "Update failed").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.text)
          Text(n.update?.message.flatMap { $0.isEmpty ? nil : $0 } ?? "Getting the latest Bubble AI and restarting it. Agents on this device pause for a moment, then pick up where they left off.")
            .font(.system(size: 13)).foregroundStyle(Palette.muted)
        }
      }
    }.listRowBackground(Palette.card).accessibilityIdentifier("device-updating")
  }

  /** Update Bubble AI, and Remove device. */
  @ViewBuilder private func manage(_ n: AgentNode) -> some View {
    let canUpdate = store.isOwner && n.online && n.offersUpdate
    let canRemove = store.canManage && (mine(n) || store.isOwner)
    if canUpdate || canRemove || mine(n) {
      Section {
        if canUpdate {
          Button { update(n) } label: {
            RowLabel(title: n.isUpdating ? "Updating…" : "Update Bubble AI", chevron: false) {
              Image(systemName: "arrow.down.circle").foregroundStyle(Palette.text)
            }.padding(.horizontal, -18)
          }.buttonStyle(.plain).disabled(n.isUpdating || action.busy).accessibilityIdentifier("device-update")
        }
        if canRemove {
          Button { removing = true } label: {
            RowLabel(title: "Remove device", subtitle: "Its token stops working.", chevron: false, tint: Palette.red) {
              Image(systemName: "trash").foregroundStyle(Palette.red)
            }.padding(.horizontal, -18)
          }.buttonStyle(.plain).disabled(action.busy).accessibilityIdentifier("device-remove")
        }
      }.listRowBackground(Palette.card)
    }
  }
}

/**
 * "Found on it" (what this device's AI tools have that Bubble AI doesn't yet; opens Your computers in
 * the Marketplace, showing only this device) and, on a Mac once Apple is added, which Mac answers for
 * Apple, with Use this Mac for owners. Hidden when there's nothing to say.
 */
private struct FoundAndApple: View {
  @Environment(Store.self) private var store
  var node: AgentNode
  var shelf: DeviceShelf?
  @State private var action = FormAction()

  private var found: [PendingShelfItem] { shelf.map { ShelfLogic.pending([$0], skills: store.skills, connectors: store.connectors) } ?? [] }
  private var apple: AppleInfo? { store.features.apple ? store.apple.flatMap { $0.macs.contains { $0.nodeId == node.id } ? $0 : nil } : nil }

  var body: some View {
    let found = found
    if !found.isEmpty || apple != nil {
      Section {
        if !found.isEmpty {
          NavigationLink { MarketplaceView(start: .devices, onlyDevice: node.id) } label: {
            HStack(spacing: 10) {
              Text("Found on it").font(.system(size: 15)).foregroundStyle(Palette.text)
              Spacer(minLength: 8)
              Text(found.map { $0.item.isSkill ? MarketText.skillTitle($0.item.name) : $0.item.name }.joined(separator: ", "))
                .font(.system(size: 15)).foregroundStyle(Palette.faint).lineLimit(1)
            }
          }.accessibilityIdentifier("device-found")
        }
        if let apple {
          let answers = apple.mac?.nodeId == node.id
          HStack(spacing: 10) {
            NavigationLink { AppleView() } label: {
              HStack(spacing: 10) {
                Text("Apple").font(.system(size: 15)).foregroundStyle(Palette.text)
                Spacer(minLength: 8)
                Text(answers ? "Through this Mac" : "Through \(apple.mac?.name ?? "no Mac yet")").font(.system(size: 15)).foregroundStyle(Palette.faint).lineLimit(1)
              }
            }
            if store.isOwner && !answers {
              Button("Use this Mac") { action.run { try await store.saveApple(AppleSettingsPatch(macNodeId: node.id)) } }
                .font(.system(size: 13, weight: .medium)).buttonStyle(.bordered).controlSize(.small).disabled(action.busy)
                .accessibilityIdentifier("device-apple-use")
            }
          }
          .accessibilityIdentifier("device-apple")
        }
        if let error = action.error { Text(error).font(.footnote).foregroundStyle(Palette.red) }
      }.listRowBackground(Palette.card)
    }
  }
}

/** A section's small grey caption, as the app's cards have, not the list's capitals. */
private struct ListCaption: View {
  var text: String
  init(_ text: String) { self.text = text }
  var body: some View { Text(text).font(.system(size: 13)).foregroundStyle(Palette.faint).textCase(nil) }
}

private struct AgentLabel: View {
  var agent: Agent
  var body: some View {
    HStack(spacing: 10) {
      AgentFace(agent: agent, size: 30).frame(width: 34)
      VStack(alignment: .leading, spacing: 1) {
        Text(agent.name).font(.system(size: 15)).foregroundStyle(Palette.text)
        if agent.status == .busy { Text("Working").font(.system(size: 12)).foregroundStyle(Palette.statusWorkingText) }
      }
    }
  }
}

/** The agents whose harness runs on this device, and what each one works on. */
private struct AgentsHere: View {
  @Environment(Store.self) private var store
  var node: AgentNode
  var onAdd: () -> Void
  @State private var action = FormAction()
  @State private var headless: Agent?
  private var agents: [Agent] { store.agents.filter { $0.nodeId == node.id } }

  var body: some View {
    Section {
      if agents.isEmpty { Text("No agents here yet.").foregroundStyle(Palette.muted) }
      ForEach(agents) { agent in
        if node.mine == true && store.canManage {
          Picker(selection: Binding(get: { worksOn(agent).tag }, set: { pick(WorksOn(tag: $0), agent) })) {
            ForEach(options(for: agent), id: \.0) { tag, label in Text(label).tag(tag) }
          } label: { AgentLabel(agent: agent) }
            .pickerStyle(.menu)
            .disabled(action.busy)
            .accessibilityIdentifier("works-on-\(agent.id)")
        } else {
          LabeledContent { Text(worksOnLabel(agent)).foregroundStyle(Palette.faint) } label: { AgentLabel(agent: agent) }
        }
      }
      if store.canManage && (node.mine == true || node.shared == true) {
        Button(action: onAdd) {
          // the plus sits where the bubbles do, so the rows line up
          HStack(spacing: 10) {
            Image(systemName: "plus").font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.muted).frame(width: 34)
            Text("Add an agent here").foregroundStyle(Palette.text)
          }
        }.accessibilityIdentifier("device-add-agent")
      }
      InlineError(error: action.error)
    } header: { ListCaption("Agents on this computer") }
    .listRowBackground(Palette.card)
    .confirmationDialog("Run \(headless?.name ?? "it") without a screen? It won't be able to use apps or websites.", isPresented: Binding(get: { headless != nil }, set: { if !$0 { headless = nil } }), titleVisibility: .visible, presenting: headless) { agent in
      Button("No screen") { set(.none, agent) }
    }
  }

  private func worksOn(_ agent: Agent) -> WorksOn {
    guard let c = store.computers.first(where: { $0.id == agent.computerId }) else { return .none }
    return c.kind == "device" ? .screen : .computer(c.id)
  }

  /** "This screen", the VMs here, a computer it already has somewhere else, a new VM, or none. */
  private func options(for agent: Agent) -> [(String, String)] {
    let caps = node.capabilities
    let current = worksOn(agent)
    var list: [(String, String)] = []
    if caps?.screen?.ok == true || current == .screen { list.append(("screen", "This screen")) }
    for vm in store.computers where vm.kind == "vm" && vm.nodeId == node.id { list.append((vm.id, vm.name)) }
    if case .computer(let id) = current, !list.contains(where: { $0.0 == id }), let c = store.computers.first(where: { $0.id == id }) { list.append((c.id, c.name)) }
    if caps?.vm?.ok == true { list.append(("new-vm", "New VM")) }
    list.append(("none", "No screen"))
    return list
  }

  private func worksOnLabel(_ agent: Agent) -> String {
    if let c = store.computers.first(where: { $0.id == agent.computerId }) { return c.kind == "device" ? "This screen" : c.name }
    return agent.computerId == nil ? "No screen" : "Its owner's screen"
  }

  private func pick(_ choice: WorksOn, _ agent: Agent) {
    guard choice != worksOn(agent) else { return }
    if choice == .none { headless = agent } else { set(choice, agent) }
  }

  private func set(_ choice: WorksOn, _ agent: Agent) {
    action.run { try await store.setWorksOn(choice, agent: agent, node: node) }
  }
}

/** The device's own screen: on or off, its code, who can use it, and a way to watch it. Its owner's alone. */
private struct YourScreen: View {
  @Environment(Store.self) private var store
  var node: AgentNode
  var onWatch: (String) -> Void
  @State private var action = FormAction()
  private var caps: DeviceCapabilities.Screen? { node.capabilities?.screen }
  private var screen: Computer? { store.computers.first { $0.kind == "device" && $0.nodeId == node.id } }
  private var users: [Agent] { screen.map { s in store.agents.filter { $0.computerId == s.id } } ?? [] }

  var body: some View {
    Section("Your screen") {
      HStack(spacing: 12) {
        Image(systemName: caps?.code != nil ? "lock" : "display").foregroundStyle(Palette.muted).frame(width: 28)
        VStack(alignment: .leading, spacing: 2) {
          Text(status).foregroundStyle(Palette.text)
          if let detail { Text(detail).font(.footnote).foregroundStyle(Palette.muted) }
          if caps?.off == true && node.online { Text("Screen sharing is off on \(node.name). Turn it on there.").font(.footnote).foregroundStyle(Palette.muted).textSelection(.enabled) }
        }
      }
      if let code = caps?.code {
        VStack(alignment: .leading, spacing: 2) {
          Text("Screen code").foregroundStyle(Palette.text)
          Text("Asks for its \(code == "pin" ? "PIN" : "password"), checked on \(node.name).").font(.footnote).foregroundStyle(Palette.muted)
        }
      }
      if caps?.ok == true && node.online {
        Button("Watch", systemImage: "eye") {
          action.run { onWatch(try await store.deviceScreen(node.id).id) }
        }.disabled(action.busy).accessibilityIdentifier("device-watch")
      }
      InlineError(error: action.error)
    }.listRowBackground(Palette.card)
  }

  private var status: String {
    guard node.online else { return "Unknown until it connects" }
    guard let caps else { return "Not checked yet" }
    if caps.ok { return caps.code.map { "On · opens with your \($0 == "pin" ? "PIN" : "password")" } ?? "On" }
    return caps.off == true ? "Off" : "Can't be used"
  }

  private var detail: String? {
    guard node.online, let caps else { return nil }
    guard caps.ok else { return caps.off == true ? nil : caps.detail }
    let working = users.filter { $0.status == .busy }
    if !working.isEmpty { return "\(working.map(\.name).joined(separator: ", ")) \(working.count == 1 ? "is" : "are") using it now." }
    if !users.isEmpty { return "\(users.map(\.name).joined(separator: ", ")) can use it." }
    return "Only you can see it."
  }
}

/** The harnesses on the device, with Install for the ones it lacks. */
private struct HarnessesSection: View {
  @Environment(Store.self) private var store
  var node: AgentNode
  @State private var installing: String?
  @State private var output: String?
  @State private var action = FormAction()
  private let installable = HarnessChoice.oneTapInstall

  var body: some View {
    let have = node.harnesses ?? []
    Section {
      ForEach(have, id: \.id) { h in
        HStack(spacing: 10) {
          BrandLogo(id: h.id, size: 20)
          Text(HarnessChoice.label(h.id)).foregroundStyle(Palette.text)
          Spacer()
          Text(h.version.map { "Installed · \($0)" } ?? "Installed").font(.system(size: 13)).foregroundStyle(Palette.faint)
        }
      }
      if have.isEmpty { Text("Nothing found yet. Refresh once the device is online.").foregroundStyle(Palette.muted) }
      if store.canManage && node.mine == true {
        ForEach(installable.filter { id in !have.contains { $0.id == id } }, id: \.self) { id in
          HStack(spacing: 10) {
            BrandLogo(id: id, size: 20)
            Text(HarnessChoice.label(id)).foregroundStyle(Palette.muted)
            Spacer()
            Text("Not installed").font(.system(size: 13)).foregroundStyle(Palette.faint)
            Button("Install") { installing = id }.buttonStyle(.bordered).buttonBorderShape(.capsule).controlSize(.small)
              .disabled(!node.online || action.busy).accessibilityIdentifier("install-\(id)")
              .confirmationDialog("Install \(HarnessChoice.label(id)) on \(node.name)?", isPresented: Binding(get: { installing == id }, set: { if !$0 { installing = nil } }), titleVisibility: .visible) {
                Button("Install \(HarnessChoice.label(id))") { output = nil; action.run { output = try await store.installHarness(id, node: node.id) } }
              }
          }
        }
      }
      if store.canManage && node.usable { Button("Refresh", systemImage: "arrow.clockwise") { action.run { try await store.refreshDevice(node.id) } }.disabled(!node.online || action.busy).foregroundStyle(Palette.text) }
      if let output { Text(output).font(.caption).foregroundStyle(Palette.muted).textSelection(.enabled) }
      if action.busy { ProgressView("Working on the device…") }
      InlineError(error: action.error)
    } header: { ListCaption("Agent harnesses") }
    .listRowBackground(Palette.card)
  }
}

/** A device as it is now, for the two pages under "…", with every remote app saved for it. */
private struct SavedReader<Content: View>: View {
  @Environment(Store.self) private var store
  var nodeId: String
  var reload: () async -> Void
  @ViewBuilder var content: (AgentNode, [OwnRemoteDesktop], @escaping () async -> Void) -> Content
  @State private var saved: [OwnRemoteDesktop]?

  var body: some View {
    Group {
      if let n = store.nodes.first(where: { $0.id == nodeId }) {
        content(n, saved ?? n.remoteDesktop.map { [$0] } ?? []) { await load(); await reload() }
      }
    }
    .task { await load() }
  }

  private func load() async { if let next = try? await store.deviceExtras(nodeId) { saved = next.saved } }
}

private struct OtherRemoteApps: View {
  var nodeId: String
  var reload: () async -> Void
  var body: some View {
    KitPage("Other remote apps") {
      SavedReader(nodeId: nodeId, reload: reload) { n, saved, changed in
        RemoteApps(node: n, saved: saved, apps: RemoteApp.others, caption: false, changed: changed)
      }
    }
  }
}

private struct SavedRemoteIDs: View {
  var nodeId: String
  var reload: () async -> Void
  var body: some View {
    KitPage("Saved remote IDs") {
      SavedReader(nodeId: nodeId, reload: reload) { n, saved, changed in
        SavedList(node: n, saved: saved, changed: changed)
      }
    }
  }
}

private struct SavedList: View {
  @Environment(Store.self) private var store
  var node: AgentNode
  var saved: [OwnRemoteDesktop]
  var changed: () async -> Void
  @State private var editing: RemoteApp?
  @State private var removing: RemoteApp?
  @State private var copied: RemoteApp?
  @State private var action = FormAction()

  var body: some View {
    let list = (RemoteApp.main + RemoteApp.others).map { RemoteAppState($0, caps: node.capabilities, saved: saved) }.filter { $0.value != nil }
    VStack(alignment: .leading, spacing: 10) {
      if list.isEmpty { Text("Nothing saved.").font(.system(size: 15)).foregroundStyle(Palette.muted) }
      else {
        KitCard(inset: 16) {
          ForEach(list, id: \.app) { s in row(s) }
        }
      }
      InlineError(error: action.error)
    }
    .confirmationDialog("Remove \(removing?.label ?? "it")? The app itself isn't changed.", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { app in
      Button("Remove", role: .destructive) { action.run { try await store.setRemoteDesktops(node.id, saved.filter { $0.app != app }); await changed() } }
    }
  }

  private func row(_ s: RemoteAppState) -> some View {
    let value = s.value ?? ""
    return VStack(spacing: 0) {
      KitRow(s.label, sub: s.app.field == .id ? DeviceText.rustdeskID(value) : value, minHeight: 60) { EmptyView() } trailing: {
        KitPill(title: copied == s.app ? "Copied" : "Copy") {
          UIPasteboard.general.string = value
          copied = s.app
          Task { try? await Task.sleep(for: .seconds(1.5)); copied = nil }
        }
        if s.own != nil {
          Menu {
            Button("Change", systemImage: "pencil") { editing = s.app }
            Button("Remove", systemImage: "trash", role: .destructive) { removing = s.app }
          } label: {
            Image(systemName: "ellipsis").font(.system(size: 16)).foregroundStyle(Palette.text).frame(width: 44, height: 44).contentShape(Rectangle())
          }
          .accessibilityLabel("More for \(s.label)")
        }
      }
      if editing == s.app {
        RemoteAsk(node: node, app: s.app, installed: s.installed, current: s.own, saved: saved) { editing = nil; await changed() }
      }
    }
  }
}

private struct WatchRoute: Hashable, Identifiable { var id: String }

private struct CopyLine: View {
  var text: String
  @State private var copied = false
  var body: some View {
    HStack {
      Text(text).font(.callout.monospaced()).textSelection(.enabled)
      Spacer()
      Button(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc") {
        UIPasteboard.general.string = text
        copied = true
        Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
      }.labelStyle(.iconOnly).buttonStyle(.borderless).frame(minWidth: 44, minHeight: 44)
    }
  }
}
