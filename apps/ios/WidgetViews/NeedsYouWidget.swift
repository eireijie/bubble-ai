import AppIntents
import SwiftUI
import WidgetKit

/**
 * What's waiting on the person (medium), with its answers. A choice the hub says may be answered here
 * answers in place; one that needs the app opens it (a yes to anything sensitive always does).
 */
struct NeedsYouWidgetView: View {
  var data: WidgetData
  @OneColour private var oneColour

  var body: some View {
    WidgetGate(data: data) { snapshot in
      if let need = snapshot.needsYou.first {
        content(need, more: snapshot.counts.needsYou - 1)
      } else {
        WidgetMessage(text: data.stale ? "Nothing was waiting when last checked" : "Nothing needs you", symbol: "checkmark.circle")
      }
    }
  }

  private func content(_ need: WidgetNeed, more: Int) -> some View {
    let agent = data.agent(need.agentId)
    let title = "\(agent?.name ?? "An agent") needs you"
    return VStack(alignment: .leading, spacing: 0) {
      Link(destination: WidgetLink.need(need).url) {
        VStack(alignment: .leading, spacing: 6) {
          HStack(spacing: 10) {
            if let agent { StillBubble(look: agent.look, seed: agent.name.lowercased(), size: 28, photo: data.photo(agent.look)) }
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.text).lineLimit(1)
            Spacer(minLength: 4)
            if data.stale { StaleNote(asOf: data.asOf) }
            else if more > 0 { Text("+\(more) more").font(.caption).foregroundStyle(Palette.muted) }
          }
          Text(need.text).font(.subheadline).foregroundStyle(Palette.text).lineLimit(2).multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true).privacySensitive()
        }
        .contentShape(Rectangle())
      }
      .accessibilityElement(children: .combine)
      Spacer(minLength: 6)
      HStack(spacing: 10) {
        if need.choices.isEmpty {
          Link(destination: WidgetLink.need(need).url) { pill("Open", primary: true) }
        } else {
          ForEach(Array(need.choices.prefix(2).enumerated()), id: \.element.id) { i, choice in
            if choice.openInApp {
              Link(destination: WidgetLink.need(need).url) { pill(choice.label, primary: i == 0) }
                .accessibilityLabel("\(choice.label), opens Bubble AI")
            } else {
              Button(intent: AnswerNeedIntent(needId: need.id, choiceId: choice.id)) { pill(choice.label, primary: i == 0) }
                .buttonStyle(.plain)
                .accessibilityLabel(choice.label)
            }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    .widgetTextLimit()
  }

  private func pill(_ title: String, primary: Bool) -> some View {
    Text(title).font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.75).padding(.horizontal, 10)
      // one colour can't hold dark words on a light fill: an outline says which is the main one
      .foregroundStyle(oneColour ? Color.white : primary ? WidgetColors.primaryInk : Palette.text)
      .frame(maxWidth: .infinity).frame(height: 40)
      .background {
        if oneColour {
          Capsule().fill(Color.white.opacity(primary ? 0.25 : 0.1))
          if primary { Capsule().strokeBorder(Color.white.opacity(0.9), lineWidth: 1.5) }
        } else {
          Capsule().fill(primary ? WidgetColors.primary : WidgetColors.track)
        }
      }
      .contentShape(Capsule())
  }
}
