import SwiftUI

/** The Passwords part of the Vault tab: names and sites only. The hub never sends a saved secret. */
struct VaultPasswordsPane: View {
  @Environment(Store.self) private var store
  @Environment(\.scenePhase) private var scenePhase
  @State private var model = VaultPasswordsModel()
  @State private var query = ""
  @State private var adding = false
  @State private var form: VaultFormKind?
  @State private var openRef: String?
  @State private var manager = false

  private var owner: Bool { store.isOwner }
  private var guest: Bool { store.role == "guest" }
  private var agents: [(id: String, name: String)] { store.agents.map { ($0.id, $0.name) } }

  var body: some View {
    VStack(spacing: 0) {
      if !guest {
        HStack(spacing: 8) {
          KitSearch(prompt: "Search passwords", text: $query)
          if owner { CircleButton(symbol: "plus", label: "Add a password", id: "vault-add") { adding = true } }
        }
        .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 14)
      }
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          list
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.bottom, 24)
      }
      .scrollDismissesKeyboard(.interactively)
      .bubbleRefresh { await model.load(store) }
    }
    .background(Palette.ground.ignoresSafeArea())
    .kitDrop(isOpen: $adding, insets: EdgeInsets(top: 52, leading: 16, bottom: 16, trailing: 16), width: 260, label: "Add") {
      KitMenuRow("key", "Sign-in") { adding = false; form = .login }
      KitMenuRow("curlybraces", "Key") { adding = false; form = .key }
      KitMenuRow("doc", "Note") { adding = false; form = .note }
      KitMenuLine()
      KitMenuRow("link", "1Password", chevron: true) { adding = false; manager = true }
    }
    .navigationDestination(item: $openRef) { VaultPasswordPage(model: model, ref: $0) }
    .navigationDestination(isPresented: $manager) { LoginsView() }
    .sheet(item: $form) { kind in
      VaultFormSheet(model: model, kind: kind) { made in
        query = ""
        openRef = made
      }
    }
    // a card answered in a chat gives an agent an item (or not); the hub sends nothing else for the Vault
    .task(id: store.approvals) { await model.load(store) }
    .onChange(of: scenePhase) { _, phase in if phase == .active { Task { await model.load(store) } } }
    .onChange(of: manager) { _, open in if !open { Task { await model.load(store) } } }
  }

  @ViewBuilder private var list: some View {
    if guest {
      VaultNote("Only members can see passwords")
    } else {
      if let error = model.error { VaultError(error) { Task { await model.load(store) } } }
      if let entries = model.entries {
        let shown = entries.filter { VaultLogic.matches($0, query) }
        if entries.isEmpty {
          VaultNote("Nothing saved yet")
          if owner { KitPill(title: "Add a sign-in", main: true, grow: true) { form = .login } }
          else { VaultNote("Only an owner can add one") }
        } else if shown.isEmpty {
          VaultNote("Nothing matches")
        } else {
          KitCard {
            ForEach(shown) { e in
              Button { openRef = e.ref } label: {
                KitRow(VaultLogic.symbol(e.type), e.name, sub: VaultLogic.sub(e, agents, owner: owner), bold: true, minHeight: 62) { KitValue() }
              }
              .buttonStyle(.plain)
              .accessibilityElement(children: .combine)
              .accessibilityAddTraits(.isButton)
            }
          }
        }
      } else if model.error == nil {
        VaultNote("Loading…")
      }
      if let source = model.source {
        Button { manager = true } label: {
          Text(model.sourceProblem == nil ? "\(source.label) connected" : "\(source.label) isn't answering")
            .font(.system(size: 14)).foregroundStyle(model.sourceProblem == nil ? Palette.muted : Palette.red)
            .padding(.horizontal, 4).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens \(source.label)")
      }
    }
  }
}

/** What the list and each item's page read: kept while the pane is up, never anything secret. */
@MainActor @Observable
final class VaultPasswordsModel {
  var entries: [VaultEntry]?
  var source: LoginSource?
  var sourceProblem: String?
  var error: String?
  private var asked = 0

  func load(_ store: Store) async {
    guard store.role != "guest" else { return }
    asked += 1
    let mine = asked
    do {
      let data = try await store.vaultItems()
      // the password manager's side fails soft: what's saved here still shows
      let manager = try? await store.logins()
      guard mine == asked else { return }
      entries = VaultLogic.entries(data)
      source = manager?.source
      sourceProblem = manager?.problem
      error = nil
    } catch {
      guard mine == asked, let said = DriveLogic.problem(error, "load") else { return }
      self.error = said
    }
  }
}

/** One item: what it is (secrets as dots), and who can use it. */
struct VaultPasswordPage: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  var model: VaultPasswordsModel
  var ref: String
  @State private var more = false
  @State private var choosing: Agent?
  @State private var form: VaultFormKind?
  @State private var uses = false
  @State private var deleting = false
  @State private var removingCode = false
  @State private var copied = false
  @State private var error: String?
  @State private var busy: String?

  private var entry: VaultEntry? { model.entries?.first { $0.ref == ref } }
  private var owner: Bool { store.isOwner }
  private var agents: [(id: String, name: String)] { store.agents.map { ($0.id, $0.name) } }

  var body: some View {
    KitPage("", spacing: 24) {
      if let entry {
        if entry.managed {
          Text("From 1Password").font(.system(size: 14)).foregroundStyle(Palette.muted)
        } else if owner {
          Button { form = .edit(entry) } label: { KitPillLabel(title: "Edit", symbol: "pencil") }.buttonStyle(.press).accessibilityIdentifier("vault-edit")
        }
        if owner { CircleButton(symbol: "ellipsis", label: "More", id: "vault-more") { more = true } }
      }
    } content: {
      if let entry { page(entry) }
      else { VaultNote("That item is gone.") }
    }
    .kitDrop(isOpen: $more, insets: EdgeInsets(top: 60, leading: 16, bottom: 16, trailing: 16), width: 280, label: "More") {
      KitMenuRow("clock.arrow.circlepath", "Who used it") { more = false; uses = true }
      if let entry, !entry.managed {
        if entry.type == "login", entry.hasTotp {
          KitMenuRow("iphone", "Replace login code") { more = false; form = .code(entry) }
          KitMenuRow("lock.slash", "Remove login code") { more = false; removingCode = true }
        }
        KitMenuLine()
        KitMenuRow("trash", "Delete", destructive: true) { more = false; deleting = true }
      }
    }
    .kitDrop(isOpen: Binding(get: { choosing != nil }, set: { if !$0 { choosing = nil } }), alignment: .center, width: 280, label: choosing.map { "Can \($0.name) use it" } ?? "Access") {
      if let entry, let agent = choosing {
        ForEach(VaultAccess.allCases, id: \.self) { next in
          let on = VaultLogic.access(entry, agent.id) == next
          Button { choosing = nil; set(entry, agent.id, next) } label: {
            KitRow(next.symbol, next.title, minHeight: 48) { if on { Image(systemName: "checkmark").foregroundStyle(Palette.text) } }
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        }
      }
    }
    .sheet(item: $form) { VaultFormSheet(model: model, kind: $0) { _ in } }
    .sheet(isPresented: $uses) { if let entry { VaultUsesSheet(entry: entry) } }
    .alert("Delete \(entry?.name ?? "it")?", isPresented: $deleting) {
      Button("Keep it", role: .cancel) {}
      Button("Delete", role: .destructive) { remove() }
    } message: { Text(entry.map { VaultLogic.deleteWarning($0, agents) } ?? "") }
    .alert("Remove the login code?", isPresented: $removingCode) {
      Button("Keep it", role: .cancel) {}
      Button("Remove", role: .destructive) { removeCode() }
    } message: { Text("Agents will have to ask you for the code.") }
    .task(id: store.approvals) { await model.load(store) }
  }

  @ViewBuilder private func page(_ e: VaultEntry) -> some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(e.name).font(.system(size: 26, weight: .bold)).foregroundStyle(Palette.text).padding(.horizontal, 4).accessibilityAddTraits(.isHeader)
      if let error { VaultError(error) }
      KitCard(inset: 16) {
        switch e.type {
        case "login":
          VaultValueRow("Site", e.site ?? "") {
            if let url = e.site.flatMap({ URL(string: "https://\($0)") }) {
              VaultIconButton("arrow.up.right.square", "Open the site") { openURL(url) }
            }
          }
          VaultValueRow("Username", e.username ?? "None") {
            if let name = e.username {
              VaultIconButton(copied ? "checkmark" : "doc.on.doc", copied ? "Copied" : "Copy the username") { copy(name) }
            }
          }
          VaultValueRow("Password", VaultDots.text, spoken: "Saved, hidden")
          // 1Password doesn't say in advance whether a login has a code
          if !e.managed {
            VaultValueRow("Login code", e.hasTotp ? "Filled in for you" : owner ? "The 6 digits it asks for after your password" : "None") {
              if !e.hasTotp, owner {
                KitPill(title: "Add") { form = .code(e) }.padding(.trailing, 6).accessibilityLabel("Add the login code")
              }
            }
          }
        case "credential":
          VaultValueRow("Used with", e.hosts.isEmpty ? "Commands only" : e.hosts.joined(separator: ", "))
          ForEach(e.keys, id: \.self) { VaultValueRow($0, VaultDots.text, spoken: "Saved, hidden") }
        default:
          VaultValueRow("Note", VaultDots.text, spoken: "Saved, hidden")
        }
      }
    }
    VStack(spacing: 0) {
      KitCaption(e.type == "note" ? "Who can read it" : "Who can use it")
      if store.agents.isEmpty {
        VaultNote("No agents yet")
      } else {
        KitCard(inset: 58) {
          ForEach(store.agents) { agent in
            let access = VaultLogic.access(e, agent.id)
            if owner {
              Button { choosing = agent } label: { agentRow(agent, KitValue(access.title, end: .menu)) }
                .buttonStyle(.plain).disabled(busy == agent.id)
                .accessibilityElement(children: .combine).accessibilityAddTraits(.isButton)
            } else {
              agentRow(agent, KitValue(access.title, end: .none)).accessibilityElement(children: .combine)
            }
          }
        }
        if !owner { VaultNote("Only an owner can change this").padding(.top, 8) }
      }
    }
  }

  private func agentRow(_ agent: Agent, _ value: KitValue) -> some View {
    KitRow(agent.name, leading: { AgentFace(agent: agent, size: 28).accessibilityHidden(true) }, trailing: { value })
  }

  private func copy(_ text: String) {
    UIPasteboard.general.string = text
    copied = true
    Task { try? await Task.sleep(for: .seconds(1.5)); copied = false }
  }

  private func set(_ e: VaultEntry, _ agentId: String, _ next: VaultAccess) {
    guard let request = VaultLogic.request(e, agentId, next) else { return }
    change(agentId, "change") { try await store.vaultAccess(request) }
  }

  private func remove() {
    guard let entry else { return }
    change("delete", "delete") {
      try await store.vaultDelete(entry.itemId)
      dismiss()
    }
  }

  private func removeCode() {
    guard let entry else { return }
    change("totp", "change") { try await store.vaultChange(entry.itemId, ["totp": .null]) }
  }

  /** One change from a button: quiet while it runs, a plain line if it fails. */
  private func change(_ key: String, _ verb: String, _ work: @escaping () async throws -> Void) {
    guard busy == nil else { return }
    busy = key
    error = nil
    Task {
      do { try await work() } catch { self.error = DriveLogic.problem(error, verb) }
      await model.load(store)
      busy = nil
    }
  }
}

/** Who used it, newest first (the owner's to read). */
private struct VaultUsesSheet: View {
  @Environment(Store.self) private var store
  var entry: VaultEntry
  @State private var lines: [VaultAuditLine]?
  @State private var error: String?

  var body: some View {
    KitPage("Who used it", close: true) {
      if let error { VaultError(error) }
      if let lines {
        let used = lines.filter { $0.action == "use" }
        if used.isEmpty {
          VaultNote("Not used yet")
        } else {
          KitCard(inset: 58) {
            ForEach(used) { line in
              let agent = line.agentId.flatMap { store.agent($0) }
              KitRow(VaultLogic.use(line, entry, agent: agent?.name), sub: Wire.date(line.at).map { $0.formatted(date: .abbreviated, time: .shortened) }) {
                if let agent { AgentFace(agent: agent, size: 28).accessibilityHidden(true) }
                else { Color.clear.frame(width: 28, height: 28) }
              } trailing: { EmptyView() }
                .accessibilityElement(children: .combine)
            }
          }
        }
      } else if error == nil {
        VaultNote("Loading…")
      }
    }
    .task {
      do { lines = try await store.vaultHistory(entry.ref) } catch { self.error = DriveLogic.problem(error, "load") }
    }
  }
}
