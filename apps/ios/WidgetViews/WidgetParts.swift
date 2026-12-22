import SwiftUI
import WidgetKit

/** Text grows with the person's setting up to a point; past it a widget can't hold its words. */
extension View {
  func widgetTextLimit() -> some View { dynamicTypeSize(...DynamicTypeSize.xLarge) }
}

/** The one thing a widget with nothing to show says. */
struct WidgetMessage: View {
  var text: String
  var symbol: String = "bubble.left"

  var body: some View {
    VStack(spacing: 8) {
      Image(systemName: symbol).font(.title3).foregroundStyle(Palette.faint).widgetAccentable().accessibilityHidden(true)
      Text(text).font(.footnote).foregroundStyle(Palette.muted).multilineTextAlignment(.center).minimumScaleFactor(0.8)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .accessibilityElement(children: .combine)
    .widgetTextLimit()
  }
}

/** Signed out, or signed in with nothing fetched yet: the same two words for every Home Screen widget. */
struct WidgetGate<Content: View>: View {
  var data: WidgetData
  @ViewBuilder var content: (WidgetSnapshot) -> Content

  var body: some View {
    if data.signedOut {
      WidgetMessage(text: "Open Bubble AI to sign in", symbol: "person.crop.circle")
    } else if let snapshot = data.snapshot, data.moment.state != .noData {
      content(snapshot)
    } else {
      WidgetMessage(text: "Open Bubble AI to get started", symbol: "arrow.down.circle")
    }
  }
}

/** Said on a widget the app hasn't been able to refresh for a while, so old words never pass as new. */
struct StaleNote: View {
  var asOf: Date?
  var body: some View {
    if let asOf {
      Text("As of \(asOf, format: .dateTime.hour().minute())").font(.caption2).foregroundStyle(Palette.faint).lineLimit(1).minimumScaleFactor(0.8)
    } else {
      Text("May be out of date").font(.caption2).foregroundStyle(Palette.faint).lineLimit(1)
    }
  }
}
