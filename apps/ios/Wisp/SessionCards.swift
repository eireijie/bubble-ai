import SwiftUI

/**
 * What's going on in one chat or thread, at the end of its messages: an agent's computer, its helpers
 * or its steps, with Pause and Stop. Its own view, so a step redraws these and not the messages.
 */
struct SessionCards: View {
  @Environment(Store.self) private var store
  var channelId: String
  var thread: String?
  /** a session of one agent: its card is there as long as it goes on */
  var isSession = false
  /** a chat with one agent, its main one */
  var isAgentChat = false
  /** something appeared below the messages */
  var grew: () -> Void = {}

  var body: some View {
    let here = store.work.all.filter { $0.channelId == channelId && $0.threadId == thread && !$0.background && $0.going }
    ForEach(here.sorted { $0.startedAt < $1.startedAt }) { s in
      if s.working, store.work.usedComputer.contains(s.runId), let computerId = store.agent(s.agentId)?.computerId {
        ChatComputerCard(computerId: computerId, agentId: s.agentId)
          .onAppear(perform: grew)
      }
      SessionCard(session: s, isSession: isSession, isAgentChat: isAgentChat, grew: grew)
    }
  }
}

/** One session going on: helpers or steps, and Pause and Stop. */
struct SessionCard: View {
  @Environment(Store.self) private var store
  var session: AgentSession
  var isSession: Bool
  var isAgentChat: Bool
  var grew: () -> Void
  @State private var long = false

  /** How long a plain reply takes before the chat offers to stop it: quick ones never flash a card. */
  static let patience: TimeInterval = 8

  static func shows(_ s: AgentSession, steps: [String], isSession: Bool, isAgentChat: Bool, long: Bool) -> Bool {
    if isSession || !s.subAgents.isEmpty || s.paused { return true }
    guard isAgentChat, s.working else { return false }
    return long || steps.contains { !["Thinking", "Writing a reply", "Starting"].contains($0) }
  }

  var body: some View {
    let s = session
    let steps = store.work.steps[s.runId] ?? []
    Group {
      if Self.shows(s, steps: steps, isSession: isSession, isAgentChat: isAgentChat, long: long) {
        VStack(alignment: .leading, spacing: 0) {
          if !s.subAgents.isEmpty { HelperRows(helpers: s.subAgents) }
          else if s.working { StepRows(steps: steps.isEmpty ? [s.step ?? "Thinking"] : steps) }
          if !s.working { Text(s.line).font(.system(size: 15)).foregroundStyle(s.lineColor).frame(minHeight: 34).frame(maxWidth: .infinity, alignment: .leading) }
          SessionActions(session: s)
        }
        .sessionCardFace(top: s.subAgents.isEmpty ? 12 : 8)
        .onAppear(perform: grew)
      } else {
        Color.clear.frame(height: 0)
      }
    }
    // steps so far come from the hub once; live events add the rest
    .task(id: s.runId) {
      if isSession || isAgentChat { await store.loadSteps(s) }
      guard isAgentChat, let start = Wire.date(s.startedAt) else { return }
      long = false
      let wait = Self.patience - Date().timeIntervalSince(start)
      if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
      if !Task.isCancelled { long = true }
    }
  }
}

/** The helper card of finished work, under the message it ended on. */
struct EndedHelpers: View {
  @Environment(Store.self) private var store
  var id: String

  var body: some View {
    if let s = store.work.all.first(where: { $0.id == id }), !s.subAgents.isEmpty, !s.going {
      HelperRows(helpers: s.subAgents).sessionCardFace(top: 8, bottom: 8)
    }
  }
}

extension View {
  func sessionCardFace(top: CGFloat, bottom: CGFloat = 16) -> some View {
    padding(.horizontal, 16).padding(.top, top).padding(.bottom, bottom)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Palette.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
      .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 4)
      .accessibilityElement(children: .contain)
  }
}

/** Each helper: who, what it's doing or found, and how it went, in words. */
struct HelperRows: View {
  var helpers: [AgentHelper]
  var size: CGFloat = 30

  /** they differ from each other, and each keeps its own: helpers are only ever added at the end */
  static let colors = ["#a59bff", "#6cc4ff", "#ff7d8f", "#ffc04d", "#74dba6", "#ff9d6b"]
  static func word(_ state: String) -> String {
    switch state {
    case "working": "Working"
    case "done": "Done"
    case "failed": "Failed"
    default: "Stopped"
    }
  }
  private static func color(_ state: String) -> Color {
    switch state {
    case "working": Palette.accent
    case "done": Palette.statusOnlineText
    case "failed": Palette.statusProblemText
    default: Palette.faint
    }
  }

  var body: some View {
    VStack(spacing: 0) {
      ForEach(Array(helpers.enumerated()), id: \.element.id) { i, h in
        HStack(spacing: 12) {
          GhostView(look: look(i), seed: h.id, size: size, animate: false).accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 0) {
            Text(h.name).font(.system(size: 16)).foregroundStyle(Palette.text).lineLimit(1)
            Text(h.step ?? h.task).font(.system(size: 13.5)).foregroundStyle(Palette.muted).lineLimit(2)
          }
          Spacer(minLength: 4)
          Text(Self.word(h.state)).font(.system(size: 14)).foregroundStyle(Self.color(h.state)).fixedSize()
        }
        .frame(minHeight: 52)
        .accessibilityElement(children: .combine)
      }
    }
  }

  private func look(_ i: Int) -> GhostLook {
    var look = GhostLook.defaultAppearance("helper")
    look.color = Self.colors[i % Self.colors.count]
    // the more vivid of the two is what tints a bubble, so only the helper's own colour may be there
    look.color2 = nil
    return look
  }
}

/** What it has done and is doing: a check on the finished ones, a dot on the one it's on. */
struct StepRows: View {
  var steps: [String]
  @State private var all = false
  static let shown = 4

  /** "Writing a reply" and "Thinking" are only ever what it's doing now, never a finished step. */
  static func kept(_ steps: [String]) -> [String] {
    let left = steps.enumerated().filter { $0.offset == steps.count - 1 || !["Writing a reply", "Thinking"].contains($0.element) }.map(\.element)
    // the same step before and after one that was left out is one step
    return left.enumerated().filter { $0.offset == 0 || left[$0.offset - 1] != $0.element }.map(\.element)
  }

  var body: some View {
    let steps = Self.kept(steps)
    let hidden = all ? 0 : max(0, steps.count - Self.shown)
    VStack(alignment: .leading, spacing: 0) {
      if hidden > 0 {
        Button { all = true } label: {
          Text(hidden == 1 ? "1 earlier step" : "\(hidden) earlier steps").font(.system(size: 14)).foregroundStyle(Palette.muted)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain)
      }
      ForEach(Array(steps.enumerated()).dropFirst(hidden), id: \.offset) { i, step in
        let now = i == steps.count - 1
        HStack(spacing: 12) {
          Group {
            if now { Circle().fill(Palette.accent).frame(width: 9, height: 9) }
            else { Image(systemName: "checkmark").font(.system(size: 14, weight: .medium)).foregroundStyle(Kit.on) }
          }
          .frame(width: 18)
          .accessibilityHidden(true)
          Text(step).font(.system(size: 15)).foregroundStyle(now ? Palette.text : Palette.muted)
          Spacer(minLength: 0)
        }
        .frame(minHeight: 34)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(now ? "Now: \(step)" : "Done: \(step)")
      }
    }
  }
}

/** Pause or Resume, and Stop, with the line for one that didn't work. */
struct SessionActions: View {
  @Environment(Store.self) private var store
  var session: AgentSession

  var body: some View {
    let s = session
    let busy = store.work.busy.contains(s.id)
    VStack(alignment: .leading, spacing: 6) {
      if s.finishedAt == nil || s.paused {
        HStack(spacing: 10) {
          if s.paused { KitPill(title: "Resume", symbol: "play", main: true, grow: true) { Task { await store.resume(s) } } }
          else if s.working { KitPill(title: "Pause", symbol: "pause", grow: true) { Task { await store.pause(s) } } }
          KitPill(title: "Stop", symbol: "square", grow: true) { Task { await store.stop(s) } }
        }
        .disabled(busy)
        .padding(.top, 10)
      }
      if let note = store.work.notes[s.id] {
        Text(note).font(.system(size: 13)).foregroundStyle(Palette.statusProblemText).fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}
