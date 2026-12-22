import SwiftUI
import WidgetKit

/** The words and marks of one long job, shared by the Lock Screen card and the Dynamic Island. */
struct JobFace {
  var attributes: AgentJobAttributes
  var state: AgentJobAttributes.ContentState
  /** the hub stopped sending updates: say so rather than looking live */
  var stale = false

  var ended: Bool { ["done", "failed", "stopped"].contains(state.state) }
  /** a running clock takes all the width it's given: only as much as the digits need */
  var clockWidth: CGFloat { (state.ended ?? Date()).timeIntervalSince(state.started) >= 3600 ? 68 : 48 }
  var tint: Color {
    switch state.state {
    case "waiting": WidgetColors.needs
    case "done": Palette.statusOnline
    case "failed": Palette.red
    case "stopped": Palette.faint
    default: WidgetColors.working
    }
  }
  var line: String {
    if state.state == "waiting" && !state.line.localizedCaseInsensitiveContains("need") { return "Needs you: \(state.line)" }
    return state.line
  }
  var symbol: String? {
    switch state.state {
    case "done": "checkmark"
    case "failed": "exclamationmark.triangle"
    case "stopped": "stop.fill"
    case "waiting": "hand.raised.fill"
    default: nil
    }
  }
  var link: URL { WidgetLink.chat(channelId: attributes.channelId, threadId: attributes.threadId).url }
  var bubbleSeed: String { attributes.agentName.lowercased() }
  var photo: URL? { attributes.look.photo.flatMap(WidgetStore().photoFile) }
}

/** How long it has taken: counting while it runs, fixed once it's over. */
struct JobClock: View {
  var face: JobFace

  var body: some View {
    Group {
      if let ended = face.state.ended, face.ended {
        Text(Self.clock(Int(ended.timeIntervalSince(face.state.started))))
      } else {
        Text(timerInterval: face.state.started...face.state.started.addingTimeInterval(24 * 3600), countsDown: false)
      }
    }
    .monospacedDigit().multilineTextAlignment(.trailing).lineLimit(1)
  }

  static func clock(_ seconds: Int) -> String {
    let s = max(0, seconds)
    return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
  }
}

/** How far the helpers it started are; a job without them has no honest measure, so no bar. */
struct JobBar: View {
  var face: JobFace

  var body: some View {
    if let progress = face.state.progress {
      GeometryReader { g in
        ZStack(alignment: .leading) {
          Capsule().fill(Color.gray.opacity(0.35))
          Capsule().fill(face.tint).frame(width: max(6, g.size.width * min(1, max(0, progress)))).widgetAccentable()
        }
      }
      .frame(height: 6)
      .accessibilityElement()
      .accessibilityLabel("Progress")
      .accessibilityValue("\(face.state.done ?? 0) of \(face.state.total ?? 0)")
    }
  }
}

/** The Live Activity on the Lock Screen. */
struct JobCardView: View {
  var face: JobFace

  var body: some View {
    VStack(spacing: 12) {
      HStack(spacing: 12) {
        StillBubble(look: face.attributes.look, seed: face.bubbleSeed, size: 44, photo: face.photo)
        VStack(alignment: .leading, spacing: 2) {
          Text(face.attributes.agentName).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text).lineLimit(1)
          Text(face.line).font(.subheadline).foregroundStyle(face.state.state == "working" ? Palette.muted : face.tint).lineLimit(2)
            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true).privacySensitive()
          if face.stale { Text("May be out of date").font(.caption2).foregroundStyle(Palette.faint) }
        }
        Spacer(minLength: 4)
        VStack(alignment: .trailing, spacing: 2) {
          JobClock(face: face).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text).frame(width: face.clockWidth, alignment: .trailing)
          if let symbol = face.symbol { Image(systemName: symbol).font(.caption).foregroundStyle(face.tint).accessibilityHidden(true) }
        }
      }
      JobBar(face: face)
    }
    .padding(16)
    .widgetTextLimit()
    .accessibilityElement(children: .combine)
  }
}
