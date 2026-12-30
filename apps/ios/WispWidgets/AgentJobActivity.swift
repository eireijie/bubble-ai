import ActivityKit
import SwiftUI
import WidgetKit

/** An agent's long job: on the Lock Screen and in the Dynamic Island. The hub starts and updates it by push. */
struct AgentJobActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: AgentJobAttributes.self) { context in
      let face = JobFace(attributes: context.attributes, state: context.state, stale: context.isStale)
      JobCardView(face: face)
        .activityBackgroundTint(WidgetColors.background)
        .activitySystemActionForegroundColor(Palette.text)
        .widgetURL(face.link)
    } dynamicIsland: { context in
      let face = JobFace(attributes: context.attributes, state: context.state, stale: context.isStale)
      // the island is always black, so these draw as on a dark screen
      let bubble = { (size: CGFloat) in
        StillBubble(look: face.attributes.look, seed: face.bubbleSeed, size: size, photo: face.photo).environment(\.colorScheme, .dark)
      }
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          bubble(36).accessibilityElement().accessibilityLabel(face.attributes.agentName)
        }
        DynamicIslandExpandedRegion(.trailing) {
          JobClock(face: face).font(.subheadline.weight(.semibold)).frame(width: face.clockWidth, alignment: .trailing)
        }
        DynamicIslandExpandedRegion(.center) {
          Text(face.attributes.agentName).font(.subheadline.weight(.semibold)).lineLimit(1)
        }
        DynamicIslandExpandedRegion(.bottom) {
          VStack(spacing: 8) {
            Text(face.line).font(.subheadline).foregroundStyle(.secondary).lineLimit(2).privacySensitive()
            JobBar(face: face)
          }
          .widgetTextLimit()
        }
      } compactLeading: {
        bubble(22).accessibilityElement().accessibilityLabel("\(face.attributes.agentName), \(face.line)")
      } compactTrailing: {
        compact(face)
      } minimal: {
        bubble(22).accessibilityElement().accessibilityLabel("\(face.attributes.agentName), \(face.line)")
      }
      .widgetURL(face.link)
      .keylineTint(face.tint)
    }
  }

  @ViewBuilder private func compact(_ face: JobFace) -> some View {
    if let symbol = face.symbol {
      Image(systemName: symbol).foregroundStyle(face.tint).accessibilityLabel(face.state.state == "waiting" ? "Needs you" : face.line)
    } else {
      JobClock(face: face).font(.caption.weight(.semibold)).foregroundStyle(face.tint).frame(width: 44)
    }
  }
}
