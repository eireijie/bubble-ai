import SwiftUI

/** Working now: every session going on, with Pause and Stop. A page of its own from Chats, and a tab of Activity. */
struct WorkingNowView: View {
  @Environment(Store.self) private var store
  /** the tab picked in Activity; nil on its own page */
  var tab: Binding<ActivityTab>? = nil
  @State private var goTo: SessionPlace?
  @State private var confirming = false
  @State private var stopped: String?

  /** Oldest first, so buttons don't move under a finger; ones waiting their turn come last. */
  static func going(_ all: [AgentSession]) -> [AgentSession] {
    all.filter(\.going).sorted { a, b in
      let (x, y) = (a.state == "queued", b.state == "queued")
      if x != y { return y }
      return a.startedAt != b.startedAt ? a.startedAt < b.startedAt : a.id < b.id
    }
  }

  static func finished(_ all: [AgentSession]) -> [AgentSession] {
    all.filter { !$0.going && $0.isToday }.sorted { ($0.finishedAt ?? $0.lastActivityAt) > ($1.finishedAt ?? $1.lastActivityAt) }
  }

  /** What it was asked, without the "@fern" a team chat needs: the card already says whose it is. */
  static func what(_ s: AgentSession) -> String {
    s.name.replacing(/^@[\w-]+\s+/, with: "")
  }

  var body: some View {
    let going = Self.going(store.work.all)
    Group {
      if let tab {
        VStack(spacing: 0) {
          ActivityHead(tab: tab, inset: 112) { stopAll(going) }
          ScrollView {
            VStack(alignment: .leading, spacing: 12) { sessions(going) }
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 60)
          }
          .bubbleRefreshSlot()
        }
        .background(Palette.ground.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .navigationBarBackButtonHidden(true)
      } else {
        KitPage("Working now", spacing: 12) { stopAll(going) } content: { sessions(going) }
      }
    }
    .bubbleRefresh { await store.refreshWork() }
    .navigationDestination(item: $goTo) { SessionDestination(place: $0) }
    .task { await store.refreshWork() }
    .confirmationDialog(going.count == 1 ? "Stop it?" : "Stop all \(going.count)?", isPresented: $confirming, titleVisibility: .visible) {
      Button("Stop all", role: .destructive) {
        Task {
          do { stopped = try await store.stopEverything() }
          catch { stopped = "Couldn't stop them. \(error.localizedDescription)" }
        }
      }
    } message: { Text("Everything running or waiting its turn stops.") }
  }

  @ViewBuilder private func stopAll(_ going: [AgentSession]) -> some View {
    if store.role == "owner" && !going.isEmpty {
      KitPill(title: "Stop all") { confirming = true }.accessibilityIdentifier("stop-all")
    } else {
      Color.clear.frame(width: 44, height: 44)
    }
  }

  @ViewBuilder private func sessions(_ going: [AgentSession]) -> some View {
    let finished = Self.finished(store.work.all)
    if !store.connected {
      Text("Not connected. This may be out of date.").font(.system(size: 13)).foregroundStyle(Palette.muted)
    }
    if let stopped { Text(stopped).font(.system(size: 13)).foregroundStyle(Palette.muted) }
    if !store.work.loaded {
      if let error = store.work.error {
        Text("Couldn't load what's working. \(error)").font(.system(size: 14)).foregroundStyle(Palette.muted)
        KitPill(title: "Try again") { Task { await store.refreshWork() } }
      } else {
        ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
      }
    } else if going.isEmpty {
      Text("Nobody's working right now.").font(.system(size: 14)).foregroundStyle(Palette.muted)
    }
    ForEach(going) { s in
      WorkingCard(session: s) { goTo = .of(s) }
    }
    if !finished.isEmpty {
      VStack(spacing: 0) {
        KitCaption("Finished today")
        KitCard(inset: 62) { ForEach(finished) { s in FinishedRow(session: s) { goTo = .of(s) } } }
      }
      .padding(.top, 12)
    }
  }
}

/** One session going on: who, what, its helpers, how long, and its buttons. */
struct WorkingCard: View {
  @Environment(Store.self) private var store
  var session: AgentSession
  var open: () -> Void

  var body: some View {
    let s = session
    let busy = store.work.busy.contains(s.id)
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .top, spacing: 14) {
        AgentFace(agent: store.agent(s.agentId), size: 40)
        VStack(alignment: .leading, spacing: 1) {
          Text(s.agentName).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text)
          Text(s.working || s.state == "queued" ? WorkingNowView.what(s) : s.line)
            .font(.system(size: 15)).foregroundStyle(s.working || s.state == "queued" ? Palette.muted : s.lineColor).lineLimit(1)
          if s.state == "queued" { Text(s.line).font(.system(size: 13.5)).foregroundStyle(Palette.faint) }
        }
        Spacer(minLength: 0)
      }
      .accessibilityElement(children: .combine)
      if !s.subAgents.isEmpty {
        HStack(alignment: .top, spacing: 0) {
          Rectangle().fill(Kit.line).frame(width: 2).padding(.leading, 19).padding(.trailing, 33).padding(.vertical, 4)
          HelperRows(helpers: s.subAgents)
        }
        .fixedSize(horizontal: false, vertical: true)
      }
      HStack(spacing: 8) {
        if s.working { SessionClock(session: s) }
        Spacer(minLength: 0)
        if s.paused {
          KitPill(title: "Resume", symbol: "play", main: true) { Task { await store.resume(s) } }.disabled(busy)
        } else if s.state == "waiting" {
          KitPill(title: "Open", main: true, action: open).accessibilityLabel("Open what \(s.agentName) is waiting on")
        } else {
          CircleButton(symbol: "bubble.left", label: "Open \(s.agentName)'s chat", action: open)
          if s.working && !s.background {
            CircleButton(symbol: "pause", label: "Pause \(s.agentName)") { Task { await store.pause(s) } }.disabled(busy)
          }
        }
        if s.state != "waiting" {
          CircleButton(symbol: "square", label: "Stop \(s.agentName)") { Task { await store.stop(s) } }.disabled(busy)
        }
      }
      if let note = store.work.notes[s.id] {
        Text(note).font(.system(size: 13)).foregroundStyle(Palette.statusProblemText).fixedSize(horizontal: false, vertical: true)
      }
    }
    .padding(16)
    .background(Kit.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
  }
}

/** Something that ended today. Holding it offers a new start; a failed one can be tried again. */
struct FinishedRow: View {
  @Environment(Store.self) private var store
  var session: AgentSession
  var open: () -> Void

  var body: some View {
    let s = session
    let failed = s.state == "failed"
    let line = failed ? (s.note ?? "Something went wrong.") : s.state == "stopped" ? "Stopped · \(WorkingNowView.what(s))" : WorkingNowView.what(s)
    VStack(alignment: .leading, spacing: 0) {
      Button(action: open) {
        HStack(spacing: 14) {
          AgentFace(agent: store.agent(s.agentId), size: 32)
          VStack(alignment: .leading, spacing: 1) {
            Text(s.agentName).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text)
            Text(line).font(.system(size: 13.5)).foregroundStyle(failed ? Palette.statusProblemText : Palette.muted).lineLimit(failed ? 3 : 1)
          }
          .multilineTextAlignment(.leading)
          Spacer(minLength: 4)
          Text(AgentSessionsPage.when(s.finishedAt ?? s.lastActivityAt)).font(.system(size: 13)).foregroundStyle(Palette.faint).fixedSize()
          KitValue()
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .frame(minHeight: 62)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .contextMenu {
        if s.retryable { Button("Try again", systemImage: "arrow.counterclockwise") { Task { await store.retry(s) } } }
        if s.threadId == nil { Button("Start fresh", systemImage: "plus.bubble") { Task { await store.startFresh(s) } } }
      }
      if s.retryable {
        KitPill(title: "Try again", symbol: "arrow.counterclockwise") { Task { await store.retry(s) } }
          .disabled(store.work.busy.contains(s.id))
          .padding(.leading, 62).padding(.bottom, 10)
      }
      if let note = store.work.notes[s.id] {
        Text(note).font(.system(size: 13)).foregroundStyle(Palette.statusProblemText).padding(.leading, 62).padding(.trailing, 16).padding(.bottom, 10)
      }
    }
  }
}
