import SwiftUI

/** Words and colors for one line of a computer's activity. */
enum ComputerLogLine {
  /** by what the line says, the same on every screen: took control amber, handed it back green, opened the live view sky, the rest gray */
  static func dot(_ e: ComputerLogEntry) -> Color {
    let t = e.text.lowercased()
    if t.contains("took control") { return Palette.statusNeeds }
    if t.contains("handed it back") { return Palette.statusOnline }
    if t.contains("opened the live view") { return Palette.tabComputers }
    return Palette.statusOffline
  }

  @MainActor static func sentence(_ e: ComputerLogEntry, store: Store) -> String {
    if e.actor.id == "system" { return e.text }
    let name = e.actor.kind == .agent ? (store.agent(e.actor.id)?.name ?? "An agent")
      : e.actor.id == store.me?.id ? "You" : (store.members.first { $0.id == e.actor.id }.map { $0.preferredName ?? $0.name } ?? "Someone")
    return "\(name) \(ComputerDetailsView.lowered(e.text))"
  }
}
