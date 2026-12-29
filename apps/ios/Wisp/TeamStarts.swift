import SwiftUI

// A team's other ways to start, beside "A message comes in": on a schedule, when something changes
// in an app, or when another app sends something to its web link (TeamStartsState in packages/core).

/** How a team's starts stand right now, as `GET /api/channels/:id/starts` reports it. */
struct TeamStartsState: Decodable, Equatable {
  struct Hook: Decodable, Equatable { var path: String }
  struct Watch: Decodable, Equatable {
    var error: String?
    var lastLookedAt: String?
  }

  /** web links: the path each one answers on ("/hook/<token>"); the app puts its own address in front */
  var hooks: [String: Hook] = [:]
  /** app starts: why the hub can't watch the app, or nil while it's watching */
  var watches: [String: Watch] = [:]
  /** where apps on the internet reach the web links while the outside door is open, else nil (this network only) */
  var publicBase: String?
  /** the person may open the outside door */
  var canOpenDoor = false

  private enum K: String, CodingKey { case hooks, watches, publicBase, canOpenDoor }

  init(hooks: [String: Hook] = [:], watches: [String: Watch] = [:], publicBase: String? = nil, canOpenDoor: Bool = false) {
    self.hooks = hooks; self.watches = watches; self.publicBase = publicBase; self.canOpenDoor = canOpenDoor
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: K.self)
    hooks = (try? c.decodeIfPresent([String: Hook].self, forKey: .hooks)) ?? [:]
    watches = (try? c.decodeIfPresent([String: Watch].self, forKey: .watches)) ?? [:]
    publicBase = try? c.decodeIfPresent(String.self, forKey: .publicBase)
    canOpenDoor = (try? c.decodeIfPresent(Bool.self, forKey: .canOpenDoor)) ?? false
  }

  /** A web link's whole address: the outside door's when it's open, else the address this phone reaches the hub at. */
  func link(_ stepId: String, hub: String?) -> String? {
    guard let path = hooks[stepId]?.path else { return nil }
    let base = (publicBase ?? hub ?? "")
    return (base.hasSuffix("/") ? String(base.dropLast()) : base) + path
  }
}

extension Store {
  /** nil on a hub that doesn't have team starts yet */
  func teamStarts(channelId: String) async throws -> TeamStartsState? {
    do { return try await fetch { try await $0.get("/api/channels/\(channelId)/starts") } }
    catch let failure as API.Failure where failure.status == 404 { return nil }
  }
  /** Try it: a test run through a saved web link or app start */
  func tryStart(channelId: String, stepId: String) async throws {
    _ = try await fetch { try await $0.raw("POST", "/api/channels/\(channelId)/starts/\(stepId)/try", body: Empty()) }
  }
  /** New link: a saved web link gets a new secret now, and the old one stops working */
  func newStartLink(channelId: String, stepId: String) async throws {
    _ = try await fetch { try await $0.raw("POST", "/api/channels/\(channelId)/starts/\(stepId)/new-link", body: Empty()) }
  }
}

// MARK: the chips

/** One way the team starts, in the stack above the first step. */
struct StartChip: View {
  var symbol: String
  var text: String
  var trouble = false
  var action: (() -> Void)? = nil

  var body: some View {
    if let action {
      Button(action: action) { face.contentShape(Rectangle()) }.buttonStyle(.plain)
    } else {
      face
    }
  }

  private var face: some View {
    HStack(spacing: 7) {
      Image(systemName: symbol).font(.system(size: 14))
      Text(text).font(.system(size: 15)).lineLimit(1)
    }
    .foregroundStyle(Palette.muted)
    .padding(.horizontal, 16).frame(height: 44)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(trouble ? Palette.red.opacity(0.6) : Palette.cardBorder))
    .accessibilityElement(children: .combine)
  }
}

// MARK: shared pieces of the start sheets

/** A start sheet's top: a back button when there is one, the title, and Close. */
private struct StartHeader: View {
  var title: String
  var back: (() -> Void)? = nil
  var close: () -> Void
  var body: some View {
    HStack(spacing: 8) {
      if let back { CircleButton(symbol: "chevron.left", label: "Back", size: 32, action: back) }
      Text(title).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
      Spacer()
      CircleButton(symbol: "xmark", label: "Close", size: 32, action: close)
    }
    .padding(.horizontal, 16).padding(.top, 18).padding(.bottom, 12)
  }
}

/** Rows in one card with hairlines between them. */
private struct StartRows<Content: View>: View {
  @ViewBuilder var content: Content
  var body: some View {
    VStack(spacing: 0) {
      Group(subviews: content) { subviews in
        ForEach(subviews.indices, id: \.self) { i in
          if i > 0 { Rectangle().fill(Palette.separator).frame(height: 1).padding(.leading, 16) }
          subviews[i]
        }
      }
    }
    .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
  }
}

/** One plain row: an optional icon, its words, a chevron or a check. */
private struct StartRow: View {
  var title: String
  var symbol: String? = nil
  var value: String? = nil
  var chevron = false
  var checked = false
  var tint: Color = Palette.text
  var id: String? = nil
  var action: () -> Void
  var body: some View {
    Button(action: action) {
      HStack(spacing: 14) {
        if let symbol { Image(systemName: symbol).font(.system(size: 17)).foregroundStyle(Palette.muted).frame(width: 22) }
        Text(title).font(.system(size: 17)).foregroundStyle(tint).lineLimit(1)
        Spacer(minLength: 8)
        if let value { Text(value).font(.system(size: 15)).foregroundStyle(Palette.muted).lineLimit(1) }
        if checked { Image(systemName: "checkmark").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.accent) }
        if chevron { Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint) }
      }
      .padding(.horizontal, 16).frame(minHeight: 50).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier(id ?? "")
  }
}

// MARK: + Start

/** "Starts when": a schedule, something changing in an app (which app, then which change), or a web link. */
struct AddStartSheet: View {
  var onPick: (ChannelTeam.Step) -> Void
  @Environment(\.dismiss) private var dismiss
  private enum Page: Hashable { case root, apps, changes(String) }
  @State private var page = Page.root

  var body: some View {
    VStack(spacing: 0) {
      switch page {
      case .root:
        StartHeader(title: "Starts when") { dismiss() }
        list {
          StartRows {
            StartRow(title: "On a schedule", symbol: "clock", id: "start-schedule") { onPick(.newSchedule(id: "start")) }
            StartRow(title: "Something changes in an app", symbol: "bolt", chevron: true, id: "start-app") { page = .apps }
            StartRow(title: "Web link", symbol: "link", id: "start-link") { onPick(.newHook(id: "start")) }
          }
        }
      case .apps:
        StartHeader(title: "Which app?", back: { page = .root }) { dismiss() }
        list {
          StartRows {
            ForEach(ChannelTeam.Step.watchServices, id: \.self) { service in
              StartRow(title: ChannelTeam.Step.watchAppName(service), chevron: true, id: "start-app-\(service)") { page = .changes(service) }
            }
          }
        }
      case .changes(let service):
        StartHeader(title: ChannelTeam.Step.watchAppName(service), back: { page = .apps }) { dismiss() }
        list {
          StartRows {
            ForEach(ChannelTeam.Step.watchChoices[service] ?? [], id: \.self) { choice in
              StartRow(title: choice.label, id: "start-change") { onPick(.newWatch(id: "start", service: service, kinds: choice.kinds)) }
            }
          }
        }
      }
    }
    .background(Palette.sheet.ignoresSafeArea())
  }

  private func list<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
    ScrollView { content().padding(.horizontal, 16).padding(.bottom, 30) }.scrollBounceBehavior(.basedOnSize)
  }
}

// MARK: a start's own sheet

/** Tapping an app start or a web link chip. */
struct StartSheet: View {
  @Environment(Store.self) private var store
  @Binding var team: ChannelTeam
  var stepId: String
  var channelId: String?
  @Binding var state: TeamStartsState?
  var reload: () async -> Void
  var close: () -> Void
  @State private var note: String?
  @State private var busy = false
  @State private var copied = false

  private var step: ChannelTeam.Step? { team.step(stepId) }
  /** the hub has this start as it is here, so Try it can run it */
  private var saved: Bool {
    store.channels.first { $0.id == channelId }?.settings?.team?.steps?.contains { $0.id == stepId && $0.kind == step?.kind } == true
  }

  var body: some View {
    VStack(spacing: 0) {
      if let step {
        StartHeader(title: step.kind == .hook ? "Web link" : step.watchService.map { ChannelTeam.Step.watchAppName($0) } ?? "Something changes in an app", close: close)
        ScrollView {
          VStack(alignment: .leading, spacing: 14) {
            if step.kind == .hook { linkPart(step) } else { appPart(step) }
            StartRows {
              if step.kind == .hook && saved && step.hookToken != "" {
                StartRow(title: "New link", id: "start-new-link") { newLink() }.disabled(busy)
              }
              if channelId != nil {
                StartRow(title: "Try it", id: "start-try") { tryIt() }.disabled(!saved || busy).opacity(saved ? 1 : 0.5)
              }
              StartRow(title: "Remove this start", tint: Palette.red, id: "start-remove") {
                team = team.removingStep(stepId)
                close()
              }
            }
            if let text = note ?? (channelId != nil && !saved ? "Save the team to try it." : nil) {
              Text(text).font(.system(size: 13)).foregroundStyle(Palette.faint).padding(.horizontal, 4)
            }
          }
          .padding(.horizontal, 16).padding(.bottom, 30)
        }
        .scrollBounceBehavior(.basedOnSize)
      } else {
        Spacer()
      }
    }
    .background(Palette.sheet.ignoresSafeArea())
    .task { await reload() }
  }

  // MARK: web link

  @ViewBuilder private func linkPart(_ step: ChannelTeam.Step) -> some View {
    let link = step.hookToken == "" ? nil : state?.link(stepId, hub: store.hubOrigin)
    if let link {
      HStack(spacing: 8) {
        Text(link).font(.system(size: 14, design: .monospaced)).foregroundStyle(Palette.text).lineLimit(1).truncationMode(.middle)
          .textSelection(.enabled)
        Spacer(minLength: 0)
        Button {
          UIPasteboard.general.string = link
          copied = true
        } label: {
          Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc").font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.text)
            .padding(.horizontal, 14).frame(height: 38).background(Capsule().fill(Palette.badge))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("start-copy")
      }
      .padding(.leading, 14).padding(.trailing, 6).frame(height: 50)
      .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
    } else {
      // a saved link without a secret ended with whoever made it
      Text(step.hookToken == "" && saved ? "The new link appears once the team is saved." : saved && step.hookToken == nil ? "This link ended. The person who made it can't change this team any more." : "The link appears once the team is saved.")
        .font(.system(size: 15)).foregroundStyle(Palette.muted).padding(.horizontal, 4)
    }
    Text("What's sent to it becomes the first message.").font(.system(size: 15)).foregroundStyle(Palette.muted).padding(.horizontal, 4)
    if let state, state.publicBase == nil {
      VStack(alignment: .leading, spacing: 12) {
        Text("Only works on your home network. Apps on the internet can't reach it yet.")
          .font(.system(size: 15)).foregroundStyle(Palette.text).fixedSize(horizontal: false, vertical: true)
        if state.canOpenDoor {
          Button { openDoor() } label: {
            Text("Let outside apps reach it").frame(maxWidth: .infinity)
          }
          .primaryButton().disabled(busy)
          .accessibilityIdentifier("start-open-door")
        }
      }
      .padding(14)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Palette.statusNeeds.opacity(0.14), in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
    }
  }

  // MARK: app start

  @ViewBuilder private func appPart(_ step: ChannelTeam.Step) -> some View {
    let choices = step.watchService.flatMap { ChannelTeam.Step.watchChoices[$0] } ?? []
    StartRows {
      Menu {
        ForEach(ChannelTeam.Step.watchServices, id: \.self) { service in
          Button(ChannelTeam.Step.watchAppName(service)) {
            guard service != step.watchService else { return }
            team = team.updating(stepId) { $0.watchService = service; $0.watchKinds = ChannelTeam.Step.watchChoices[service]?.first?.kinds ?? [] }
          }
        }
      } label: { menuRow("App", step.watchService.map { ChannelTeam.Step.watchAppName($0) } ?? "Pick an app") }
      .accessibilityIdentifier("start-app-menu")
      Menu {
        ForEach(choices, id: \.self) { choice in
          Button(choice.label) { team = team.updating(stepId) { $0.watchKinds = choice.kinds } }
        }
      } label: { menuRow("Waits for", step.watchStartLabel) }
      .disabled(choices.isEmpty)
      .accessibilityIdentifier("start-change-menu")
    }
    if let problem = team.problem(of: step) ?? state?.watches[stepId]?.error {
      Text(problem).font(.system(size: 15)).foregroundStyle(Palette.red).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4)
    }
  }

  private func menuRow(_ title: String, _ value: String) -> some View {
    HStack(spacing: 14) {
      Text(title).font(.system(size: 17)).foregroundStyle(Palette.text)
      Spacer(minLength: 8)
      Text(value).font(.system(size: 15)).foregroundStyle(Palette.muted).lineLimit(1)
      Image(systemName: "chevron.up.chevron.down").font(.system(size: 12)).foregroundStyle(Palette.faint)
    }
    .padding(.horizontal, 16).frame(minHeight: 50).contentShape(Rectangle())
  }

  // MARK: actions

  private func tryIt() {
    guard let channelId else { return }
    run {
      try await store.tryStart(channelId: channelId, stepId: stepId)
      note = "Started. Follow it in the team's chat."
    }
  }

  private func newLink() {
    guard let channelId else { return }
    run {
      do {
        try await store.newStartLink(channelId: channelId, stepId: stepId)
        copied = false
        await reload()
        note = "The old link no longer works."
      } catch let failure as API.Failure where failure.status == 404 {
        // a hub without New link makes a new one when the team is saved
        team = team.updating(stepId) { $0.hookToken = "" }
      }
    }
  }

  private func openDoor() {
    run {
      _ = try await store.tailscale("connectors")
      await reload()
    }
  }

  private func run(_ work: @escaping () async throws -> Void) {
    busy = true
    note = nil
    Task {
      do { try await work() } catch { note = error.localizedDescription }
      busy = false
    }
  }
}
