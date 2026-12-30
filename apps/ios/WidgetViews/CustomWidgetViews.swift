import SwiftUI
import WidgetKit

/** A widget an agent made (small): a number, a progress ring, a list, a note or a countdown. */
struct CustomWidgetView: View {
  var data: WidgetData
  var widgetId: String? = nil

  var body: some View {
    WidgetGate(data: data) { snapshot in
      if let widget = data.chosenWidget(widgetId) {
        content(widget)
      } else {
        WidgetMessage(text: snapshot.widgets.isEmpty ? "Ask an agent to make you a widget" : "That widget was removed", symbol: "square.dashed")
      }
    }
  }

  /** past its own "good until", or not refreshed for a while */
  private func old(_ widget: CustomWidget) -> Bool { data.stale || data.moment.staleWidgets.contains(widget.id) }
  private func checked(_ widget: CustomWidget) -> Date? { WidgetDates.parse(widget.updatedAt) }

  @ViewBuilder private func content(_ widget: CustomWidget) -> some View {
    let done = data.moment.finishedCountdowns.contains(widget.id)
    VStack(alignment: .leading, spacing: 6) {
      Group {
        switch widget.content {
        case .number(let value, let caption, let progress):
          if let progress { ring(progress, center: value, title: joined(widget.title, caption)) }
          else { number(widget.title, value: value, caption: caption) }
        case .progress(let current, let total, let unit, let caption):
          let of = [Self.plain(current), "of", Self.plain(total), unit].compactMap { $0 }.joined(separator: " ")
          ring(min(1, max(0, current / total)), center: "\(Int((min(1, max(0, current / total)) * 100).rounded()))%", title: joined(widget.title, caption), detail: of)
        case .list(let rows): list(widget.title, rows: rows)
        case .note(let text): note(widget.title, text: text)
        case .countdown(let until, let caption): countdown(widget.title, until: WidgetDates.parse(until), caption: caption, done: done)
        }
      }
      .opacity(old(widget) ? 0.6 : 1)
      .privacySensitive()
      if old(widget) { StaleNote(asOf: data.stale ? data.asOf : checked(widget)).frame(maxWidth: .infinity) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .widgetTextLimit()
    .accessibilityElement(children: .combine)
  }

  private func joined(_ title: String, _ caption: String?) -> String { [title, caption].compactMap { $0 }.joined(separator: ", ") }

  nonisolated static func plain(_ n: Double) -> String { n.formatted(.number.precision(.fractionLength(0...1))) }

  private func ring(_ progress: Double, center: String, title: String, detail: String? = nil) -> some View {
    VStack(spacing: 4) {
      ZStack {
        Circle().stroke(WidgetColors.track, lineWidth: 9)
        Circle().trim(from: 0, to: progress).stroke(WidgetColors.ring, style: StrokeStyle(lineWidth: 9, lineCap: .round))
          .rotationEffect(.degrees(-90)).widgetAccentable()
        Text(center).font(.title3.weight(.semibold)).monospacedDigit().foregroundStyle(Palette.text).lineLimit(1).minimumScaleFactor(0.5).padding(.horizontal, 12)
      }
      // shrinks when the words under it need the room
      .frame(minWidth: 56, maxWidth: 84, minHeight: 56, maxHeight: 84).aspectRatio(1, contentMode: .fit)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(detail ?? center)
      Spacer(minLength: 0)
      Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Palette.text).lineLimit(2).multilineTextAlignment(.center).minimumScaleFactor(0.85)
      if let detail { Text(detail).font(.caption2).foregroundStyle(Palette.muted).lineLimit(1).accessibilityHidden(true) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .padding(.top, 2)
  }

  private func heading(_ title: String) -> some View {
    Text(title).font(.footnote.weight(.semibold)).foregroundStyle(Palette.muted).lineLimit(1)
  }

  private func number(_ title: String, value: String, caption: String?) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      heading(title)
      Spacer(minLength: 0)
      Text(value).font(.system(.largeTitle, weight: .semibold)).monospacedDigit().foregroundStyle(Palette.text).lineLimit(1).minimumScaleFactor(0.4).widgetAccentable()
      if let caption { Text(caption).font(.footnote).foregroundStyle(Palette.muted).lineLimit(2) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }

  private func list(_ title: String, rows: [CustomWidget.Row]) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      heading(title)
      ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
        HStack(spacing: 5) {
          if let done = row.done {
            Image(systemName: done ? "checkmark.circle.fill" : "circle").font(.caption2)
              .foregroundStyle(done ? Palette.statusOnline : Palette.faint).widgetAccentable(done)
              .accessibilityLabel(done ? "done" : "to do")
          }
          Text(row.label).font(.caption).foregroundStyle(row.done == true ? Palette.muted : Palette.text).lineLimit(1)
          Spacer(minLength: 2)
          if let value = row.value { Text(value).font(.caption).foregroundStyle(Palette.muted).lineLimit(1).layoutPriority(1) }
        }
      }
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func note(_ title: String, text: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      heading(title)
      Text(text).font(.subheadline).foregroundStyle(Palette.text).lineLimit(6).minimumScaleFactor(0.8)
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func countdown(_ title: String, until: Date?, caption: String?, done: Bool) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      heading(title)
      Spacer(minLength: 0)
      Group {
        if done || until.map({ $0 <= data.now }) == true { Text("Now").widgetAccentable() }
        else if let until {
          // days stay right all day; under a day it counts down by itself
          if until.timeIntervalSince(data.now) >= 86_400 { Text(Self.days(until, from: data.now)) }
          else { Text(timerInterval: data.now...until, countsDown: true) }
        }
      }
      .font(.system(.title, weight: .semibold)).monospacedDigit().foregroundStyle(Palette.text).lineLimit(1).minimumScaleFactor(0.5)
      if let caption { Text(caption).font(.footnote).foregroundStyle(Palette.muted).lineLimit(2) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }

  static func days(_ until: Date, from now: Date, calendar: Calendar = .current) -> String {
    let n = max(1, calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: until)).day ?? 1)
    return n == 1 ? "1 day" : "\(n) days"
  }
}
