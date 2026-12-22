import SwiftUI
import WidgetKit

/** The Lock Screen circle: the bubble of whoever most needs looking at. */
struct LockCircleView: View {
  var data: WidgetData

  var body: some View {
    ZStack {
      AccessoryWidgetBackground()
      if data.signedOut {
        Image(systemName: "person.crop.circle").font(.title2)
      } else if let agent = data.snapshot?.agents.first {
        StillBubble(look: agent.look, seed: agent.name.lowercased(), size: 40, photo: data.photo(agent.look))
          .opacity(data.stale ? 0.5 : 1)
      } else {
        Image(systemName: "bubble.left").font(.title2)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(label)
  }

  private var label: String {
    if data.signedOut { return "Open Bubble AI to sign in" }
    guard let agent = data.snapshot?.agents.first else { return "Bubble AI, no agents yet" }
    let said = agent.state == .waiting ? "needs you" : agent.said
    return "\(agent.name), \(said)\(data.stale ? ", may be out of date" : "")"
  }
}

/** The Lock Screen rectangle: how many are working, and how many need you. */
struct LockRectangleView: View {
  var data: WidgetData

  var lines: (String, String) {
    if data.signedOut { return ("Bubble AI", "Open to sign in") }
    guard let snapshot = data.snapshot, data.moment.state != .noData else { return ("Bubble AI", "Open to get started") }
    let c = snapshot.counts
    let first = c.working > 0 ? WidgetData.working(c.working) : "All quiet"
    let second = data.stale ? "May be out of date" : c.needsYou > 0 ? WidgetData.needYou(c.needsYou) : "Nothing needs you"
    return (first, second)
  }

  var body: some View {
    let lines = lines
    VStack(alignment: .leading, spacing: 1) {
      Text(lines.0).font(.headline).widgetAccentable()
      Text(lines.1).font(.subheadline).foregroundStyle(.secondary)
    }
    .lineLimit(1).minimumScaleFactor(0.7)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .padding(.horizontal, 6)
    .widgetTextLimit()
    .accessibilityElement(children: .combine)
  }
}
