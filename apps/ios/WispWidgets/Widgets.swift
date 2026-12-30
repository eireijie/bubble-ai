import SwiftUI
import WidgetKit

private extension View {
  /** The card behind a Home Screen widget; tinted and clear styles take it away themselves. */
  func homeCard() -> some View { containerBackground(for: .widget) { WidgetColors.background } }
}

struct AgentWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: WidgetKindID.agent, intent: PickAgentIntent.self, provider: AgentProvider()) { entry in
      AgentWidgetView(data: entry.data, agentId: entry.chosen)
        .homeCard()
        .widgetURL(entry.data.chosenAgent(entry.chosen).map { WidgetLink.agent($0).url })
    }
    .configurationDisplayName("One agent")
    .description("What one of your agents is doing.")
    .supportedFamilies([.systemSmall])
  }
}

struct MadeForYouWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: WidgetKindID.custom, intent: PickCustomWidgetIntent.self, provider: MadeForYouProvider()) { entry in
      CustomWidgetView(data: entry.data, widgetId: entry.chosen)
        .homeCard()
        .widgetURL(entry.data.chosenWidget(entry.chosen).map { WidgetLink.widget($0).url })
    }
    .configurationDisplayName("Made by an agent")
    .description("A number, list, note or countdown an agent keeps up to date.")
    .supportedFamilies([.systemSmall])
  }
}

struct NeedsYouWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: WidgetKindID.needsYou, provider: BubbleProvider()) { entry in
      NeedsYouWidgetView(data: entry.data)
        .homeCard()
        .widgetURL(entry.data.snapshot?.needsYou.first.map { WidgetLink.need($0).url } ?? WidgetLink.inbox.url)
    }
    .configurationDisplayName("Needs you")
    .description("What's waiting on you, with its answers.")
    .supportedFamilies([.systemMedium])
  }
}

private struct AgentsFamily: View {
  @Environment(\.widgetFamily) private var family
  var data: WidgetData
  var body: some View { AgentsWidgetView(data: data, large: family != .systemMedium) }
}

struct AgentsWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: WidgetKindID.agents, provider: BubbleProvider()) { entry in
      AgentsFamily(data: entry.data).homeCard()
    }
    .configurationDisplayName("Agents")
    .description("Your agents and what each is doing.")
    .supportedFamilies([.systemLarge, .systemMedium])
  }
}

private struct LockFamily: View {
  @Environment(\.widgetFamily) private var family
  var data: WidgetData
  var body: some View {
    if family == .accessoryCircular {
      LockCircleView(data: data).widgetURL(data.snapshot?.agents.first.map { WidgetLink.agent($0).url })
    } else {
      LockRectangleView(data: data).widgetURL((data.snapshot?.counts.needsYou ?? 0) > 0 ? WidgetLink.inbox.url : nil)
    }
  }
}

struct LockWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: WidgetKindID.lock, provider: BubbleProvider()) { entry in
      LockFamily(data: entry.data).containerBackground(for: .widget) { Color.clear }
    }
    .configurationDisplayName("Agents")
    .description("Who's working and who needs you.")
    .supportedFamilies([.accessoryCircular, .accessoryRectangular])
  }
}
