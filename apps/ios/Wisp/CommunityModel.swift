import Foundation
import Observation

/** The list every Community page reads, so a change on one shows on the others. */
@Observable @MainActor final class CommunityShelf {
  var mods: [InstalledMod]?
  var failed = false
  /** something that went wrong on the list page (a file, a removal) */
  var problem: String?

  func mod(_ id: String) -> InstalledMod? { mods?.first { $0.id == id } }

  func load(_ store: Store) async {
    failed = false
    do { mods = try await store.communityMods() }
    catch is CancellationError {}
    catch { failed = mods == nil }
  }

  func saved(_ m: InstalledMod) {
    if let i = mods?.firstIndex(where: { $0.id == m.id }) { mods?[i] = m }
  }

  func remove(_ id: String, _ store: Store) async {
    problem = nil
    do { try await store.removeMod(id); mods?.removeAll { $0.id == id }; await load(store) }
    catch { problem = error.localizedDescription }
  }
}

/** One open tool: what it shows now, what's typed in it, and the switches. */
@Observable @MainActor final class CommunityTool {
  private(set) var mod: InstalledMod
  var output: ModOutput?
  var values: [String: String] = [:]
  var busy = false
  var problem: String?
  var saveProblem: String?
  private(set) var grants: [ModCapability]
  private(set) var agentIds: [String]
  /** the saves in line, so two quick switches both hold */
  private var saving: Task<Void, Never>?
  private var unsaved = 0
  private let shelf: CommunityShelf

  init(_ mod: InstalledMod, shelf: CommunityShelf) {
    self.mod = mod; self.shelf = shelf; grants = mod.grants; agentIds = mod.agentIds
  }

  /** The list was read again (someone else changed something): follow it, unless a save of ours is still going. */
  func follow(_ next: InstalledMod) {
    mod = next
    if unsaved == 0 { grants = next.grants; agentIds = next.agentIds }
  }

  func run(_ event: String, _ store: Store) async {
    guard !busy else { return }
    busy = true; problem = nil
    defer { busy = false }
    do {
      let out = try await store.runMod(mod.id, event: event, fields: event == "open" ? [:] : values)
      output = out
      values = Dictionary(out.fields.map { ($0.id, $0.value) }) { _, last in last }
    } catch is CancellationError {
    } catch {
      // a failed action keeps the tool as it was, with what you typed
      problem = Community.ran(error.localizedDescription)
    }
  }

  private static func flip<T: Equatable>(_ list: [T], _ item: T, _ on: Bool) -> [T] {
    on ? list.filter { $0 != item } + [item] : list.filter { $0 != item }
  }

  func allow(_ capability: ModCapability, _ on: Bool, _ store: Store) {
    guard mod.package.capabilities.contains(capability) else { return }
    save(Self.flip(grants, capability, on), agentIds, store)
  }

  func allow(agent: String, _ on: Bool, _ store: Store) {
    save(grants, Self.flip(agentIds, agent, on), store)
  }

  private func save(_ nextGrants: [ModCapability], _ nextAgents: [String], _ store: Store) {
    let before = (grants, agentIds)
    grants = nextGrants; agentIds = nextAgents; saveProblem = nil
    unsaved += 1
    let previous = saving, package = mod.package
    saving = Task {
      await previous?.value
      defer { unsaved -= 1 }
      do {
        let saved = try await store.installMod(package, grants: nextGrants, agentIds: nextAgents)
        mod = saved
        shelf.saved(saved)
      } catch {
        // put the switch back, unless it was flipped again since
        if grants == nextGrants && agentIds == nextAgents { (grants, agentIds) = before }
        saveProblem = error.localizedDescription
      }
    }
  }

  /** waits for the switches to reach the hub */
  func settled() async { await saving?.value }

  func publish(_ store: Store) async {
    saveProblem = nil
    do {
      try await store.publishMod(mod.id)
      mod.published = true
      shelf.saved(mod)
    } catch { saveProblem = error.localizedDescription }
  }
}
