import SwiftUI

/**
 * The tasks an agent was taught, above its routines (web TaughtList.tsx): each opens its page, one that
 * hasn't been sent yet shows so it isn't lost, and the last row shows the agent another. Nothing at all
 * when teaching isn't added and there are none; guests never see them.
 */
struct TaughtList: View {
  @Environment(Store.self) private var store
  var agent: Agent
  /** its routines come right under it */
  var routines = true
  @State private var showing: String?
  @State private var teaching: TaughtShow?

  private var guest: Bool { store.role == "guest" }
  private var sending: TaughtSending.Sending? { store.taughtSending.now.flatMap { $0.agentId == agent.id ? $0 : nil } }

  var body: some View {
    let tasks = store.taught.lists[agent.id]
    let failed = store.taught.failed.contains(agent.id)
    VStack(alignment: .leading, spacing: 14) {
      if TaughtViewRules.listShows(guest: guest, teach: store.features.teach, tasks: tasks?.count ?? 0, unsent: sending != nil) {
        TaughtListContent(tasks: tasks, unsent: sending, failed: failed, teach: store.features.teach, clock: store.taughtClock,
                          open: { showing = $0 }, teachOne: { teaching = TaughtShow() })
        if routines { CardCaption("Routines") }
      }
    }
    .task(id: "\(agent.id):\(store.session)") {
      guard !guest else { return }
      // one that couldn't be read is asked for again, for as long as the page is open
      while !Task.isCancelled {
        await store.loadTaughtTasks(agent.id)
        guard store.taught.failed.contains(agent.id) else { return }
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
      }
    }
    .navigationDestination(item: $showing) { TaughtPage($0.isEmpty ? .sending : .task($0)) }
    .taughtTeaching($teaching, agent: agent)
  }
}

/** The list's rows. `open` is told the task's id, or "" for the one still being sent. */
struct TaughtListContent: View {
  var tasks: [TaughtTask]?
  var unsent: TaughtSending.Sending?
  var failed: Bool
  var teach: Bool
  var clock: TaughtDates.Clock
  var now = Date()
  var open: (String) -> Void
  var teachOne: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      CardCaption("Taught tasks")
      if failed { Text("Couldn’t load taught tasks. Retrying…").font(.system(size: 13)).foregroundStyle(Palette.red).padding(.horizontal, 18) }
      if tasks == nil && !failed { Text("Loading…").font(.system(size: 13)).foregroundStyle(Palette.faint).padding(.horizontal, 18) }
      if unsent != nil || tasks?.isEmpty == false || teach {
        CardGroup {
          if let unsent {
            Button { open("") } label: { row("New task", TaughtLine(text: unsent.error ?? "Sending", tone: unsent.error == nil ? nil : .bad)) }.buttonStyle(.pressRow)
          }
          ForEach(tasks ?? []) { task in
            Button { open(task.id) } label: { row(TaughtViewRules.name(task), TaughtStatus.standing(task, now: now, clock: clock)) }.buttonStyle(.pressRow)
          }
          if teach {
            Button(action: teachOne) {
              HStack(spacing: 12) {
                Image(systemName: "video").font(.system(size: 16)).foregroundStyle(Palette.muted).accessibilityHidden(true)
                Text("Teach a task").font(.system(size: 15)).foregroundStyle(Palette.text)
                Spacer(minLength: 8)
              }
              .padding(.horizontal, 18).frame(minHeight: 54).contentShape(Rectangle())
            }
            .buttonStyle(.pressRow).accessibilityIdentifier("teach-a-task")
          }
        }
      }
    }
  }

  private func row(_ title: String, _ line: TaughtLine) -> some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(title).font(.system(size: 15)).foregroundStyle(Palette.text).lineLimit(1)
        Text(line.text).font(.system(size: 13)).foregroundStyle(taughtTint(line.tone)).lineLimit(1)
      }
      Spacer(minLength: 8)
      Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint).accessibilityHidden(true)
    }
    .padding(.horizontal, 18).padding(.vertical, 10).frame(minHeight: 62).contentShape(Rectangle())
  }
}
