import SwiftUI
import WidgetKit

extension WidgetAgent {
  /** the one line under its name */
  var said: String {
    if let line, !line.isEmpty { return line }
    switch state {
    case .working: return "Working"
    case .waiting: return "Needs you"
    case .idle: return "Nothing to do"
    }
  }
  var tint: Color {
    switch state {
    case .working: WidgetColors.working
    case .waiting: WidgetColors.needs
    case .idle: Palette.faint
    }
  }
}

/** One agent (small): its bubble, how long it's been at it, and what it's doing. */
struct AgentWidgetView: View {
  var data: WidgetData
  var agentId: String? = nil

  var body: some View {
    WidgetGate(data: data) { snapshot in
      if let agent = data.chosenAgent(agentId) {
        content(agent)
      } else {
        WidgetMessage(text: snapshot.agents.isEmpty ? "No agents yet" : "That agent is gone")
      }
    }
  }

  private func content(_ agent: WidgetAgent) -> some View {
    let ago = agent.state == .idle ? nil : agent.sinceDate.map { WidgetData.ago($0, now: data.now) }
    return VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top) {
        StillBubble(look: agent.look, seed: agent.name.lowercased(), size: 46, photo: data.photo(agent.look))
        Spacer(minLength: 4)
        if let ago { Text(ago).font(.caption).foregroundStyle(agent.tint).widgetAccentable().lineLimit(1) }
      }
      Spacer(minLength: 4)
      Text(agent.name).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text).lineLimit(1)
      Text(agent.said).font(.footnote).foregroundStyle(Palette.muted).lineLimit(2).fixedSize(horizontal: false, vertical: true).privacySensitive()
      if data.stale { StaleNote(asOf: data.asOf) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .widgetTextLimit()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel([agent.name, agent.said, ago, data.stale ? "may be out of date" : nil].compactMap { $0 }.joined(separator: ", "))
  }
}

/** Every agent (large, or two of them at medium): waiting first, then working. */
struct AgentsWidgetView: View {
  var data: WidgetData
  var large = true

  var body: some View {
    WidgetGate(data: data) { snapshot in
      if snapshot.agents.isEmpty { WidgetMessage(text: "No agents yet") } else { list(snapshot) }
    }
  }

  private func summary(_ counts: WidgetCounts) -> String {
    counts.working > 0 ? WidgetData.working(counts.working) : counts.needsYou > 0 ? WidgetData.needYou(counts.needsYou) : "All quiet"
  }

  private func list(_ snapshot: WidgetSnapshot) -> some View {
    // medium holds two rows, large five
    let shown = Array(snapshot.agents.prefix(large ? 5 : 2))
    return VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .firstTextBaseline) {
        Text("Agents").font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text).accessibilityAddTraits(.isHeader)
        Spacer(minLength: 6)
        if data.stale { StaleNote(asOf: data.asOf) }
        else { Text(summary(snapshot.counts)).font(.caption).foregroundStyle(Palette.muted) }
      }
      .padding(.bottom, large ? 8 : 4)
      ForEach(shown) { agent in
        Link(destination: WidgetLink.agent(agent).url) { row(agent) }
          .frame(maxHeight: large && shown.count > 2 ? .infinity : nil)
        if !large || shown.count <= 2 { Spacer(minLength: large ? 14 : 2).frame(maxHeight: large ? 14 : .infinity) }
      }
      if large && shown.count <= 2 { Spacer(minLength: 0) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .widgetTextLimit()
  }

  private func row(_ agent: WidgetAgent) -> some View {
    // a waiting agent's question is on the Needs you widget; here it only says so
    let said = agent.state == .waiting ? "Needs you" : agent.said
    return HStack(spacing: 10) {
      StillBubble(look: agent.look, seed: agent.name.lowercased(), size: large ? 34 : 30, photo: data.photo(agent.look))
      VStack(alignment: .leading, spacing: 1) {
        Text(agent.name).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text).lineLimit(1)
        Text(said).font(.caption).foregroundStyle(agent.tint).lineLimit(1).widgetAccentable(agent.state != .idle).privacySensitive()
      }
      Spacer(minLength: 0)
    }
    .contentShape(Rectangle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("\(agent.name), \(said)")
  }
}
