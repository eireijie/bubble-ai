import SwiftUI

/** One agent's sessions: what it's on now, and what it finished. */
struct AgentSessionsPage: View {
  @Environment(Store.self) private var store
  var agent: Agent
  @State private var goTo: SessionPlace?

  /** "Yesterday", "Mon", a time today, else the date. */
  static func when(_ iso: String, now: Date = Date(), calendar: Calendar = .current) -> String {
    guard let date = Wire.date(iso) else { return "" }
    let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
    var style = Date.FormatStyle.dateTime
    style.calendar = calendar
    style.timeZone = calendar.timeZone
    if days <= 0 { return date.formatted(style.hour().minute()) }
    if days == 1 { return "Yesterday" }
    if days < 7 { return date.formatted(style.weekday(.abbreviated)) }
    return date.formatted(style.month(.abbreviated).day())
  }

  /** What a finished one says under its name: where it was, or the last thing said there. */
  static func finishedLine(_ s: AgentSession) -> String {
    if s.state == "failed" { return s.note ?? "Didn't finish" }
    if s.state == "stopped" { return "Stopped" }
    return s.dm ? (s.last ?? s.asked) : "In \(s.channelName)"
  }

  var body: some View {
    let all = store.work.of(agent.id)
    let going = all.filter(\.going).sorted { $0.startedAt < $1.startedAt }
    let done = all.filter { !$0.going }.sorted { ($0.finishedAt ?? $0.lastActivityAt) > ($1.finishedAt ?? $1.lastActivityAt) }
    KitPage("\(agent.name)'s sessions") {
      CircleButton(symbol: "plus", label: "New session", id: "session-new") { goTo = .new(agent.id) }
    } content: {
      if !store.work.loaded && store.role != "guest" {
        if let error = store.work.error {
          Text("Couldn't load them. \(error)").font(.system(size: 14)).foregroundStyle(Palette.muted)
          KitPill(title: "Try again") { Task { await store.refreshSessions(of: agent.id) } }
        } else {
          ProgressView().frame(maxWidth: .infinity).padding(.top, 40)
        }
      } else if all.isEmpty {
        Text("No sessions yet.").font(.system(size: 14)).foregroundStyle(Palette.muted).padding(.horizontal, 16)
      }
      if !going.isEmpty {
        VStack(spacing: 0) {
          KitCaption("Working")
          KitCard(inset: 70) { ForEach(going) { s in row(s) } }
        }
      }
      if !done.isEmpty {
        VStack(spacing: 0) {
          KitCaption("Done")
          KitCard(inset: 16) { ForEach(done) { s in row(s) } }
        }
      }
    }
    .bubbleRefresh { await store.refreshSessions(of: agent.id) }
    .navigationDestination(item: $goTo) { SessionDestination(place: $0) }
    .task(id: agent.id) { await store.refreshSessions(of: agent.id) }
  }

  private func row(_ s: AgentSession) -> some View {
    Button {
      store.readSession(s)
      goTo = .of(s)
    } label: {
      HStack(spacing: 14) {
        if s.going { AgentFace(agent: store.agent(agent.id) ?? agent, size: 40) }
        VStack(alignment: .leading, spacing: 1) {
          HStack(spacing: 7) {
            if s.unread == true { Circle().fill(Palette.accent).frame(width: 8, height: 8).accessibilityHidden(true) }
            Text(s.name).font(.system(size: 16, weight: s.going || s.unread == true ? .semibold : .regular)).foregroundStyle(Palette.text).lineLimit(2)
          }
          let line = s.going ? s.line : Self.finishedLine(s)
          if !line.isEmpty {
            Text(line).font(.system(size: s.going ? 14 : 13.5)).foregroundStyle(s.going || s.state == "failed" ? s.lineColor : Palette.muted).lineLimit(1)
          }
        }
        .multilineTextAlignment(.leading)
        Spacer(minLength: 4)
        if s.working { SessionClock(session: s, size: 14) }
        else if !s.going { Text(Self.when(s.finishedAt ?? s.lastActivityAt)).font(.system(size: 14)).foregroundStyle(Palette.faint).fixedSize() }
        KitValue()
      }
      .padding(.horizontal, 16).padding(.vertical, 8)
      .frame(minHeight: s.going ? 76 : 62)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityValue(s.unread == true ? "Unread" : "")
  }
}

/** How long a working session has been at it, ticking on its own so nothing around it redraws. */
struct SessionClock: View {
  var session: AgentSession
  var size: CGFloat = 13

  var body: some View {
    TimelineView(.periodic(from: .now, by: 1)) { tl in
      Text(session.clock(tl.date)).font(.system(size: size)).monospacedDigit().foregroundStyle(Palette.faint).fixedSize()
    }
  }
}
