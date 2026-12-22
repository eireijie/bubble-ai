import SwiftUI

/** What GET /api/widgets says a person has: the widgets agents made them, and who's switched off. */
struct PersonWidgets: Decodable, Equatable {
  var widgets: [CustomWidget] = []
  var off: [String] = []
  var placed: [String] = []

  /** whether their phone has the widget that shows what agents make */
  var showsMade: Bool { placed.contains("custom") }

  /** agents there's something to say about: they made a widget, or they're switched off */
  func agentIds() -> [String] {
    var seen: [String] = []
    for id in widgets.map(\.agentId) + off where !seen.contains(id) { seen.append(id) }
    return seen
  }

  /** what a widget holds, in a few words */
  static func summary(_ widget: CustomWidget) -> String {
    switch widget.content {
    case .number(let value, _, _): value
    case .progress(let current, let total, let unit, _): [CustomWidgetView.plain(current), "of", CustomWidgetView.plain(total), unit].compactMap { $0 }.joined(separator: " ")
    case .list(let rows): rows.count == 1 ? "1 item" : "\(rows.count) items"
    case .note(let text): text.replacingOccurrences(of: "\n", with: " ")
    case .countdown(let until, _): WidgetDates.parse(until).map { "Until " + $0.formatted(.dateTime.month(.abbreviated).day()) } ?? "Countdown"
    }
  }
}

/** Settings › You › Widgets: what agents have put on your Home Screen, and switching an agent's off. */
struct WidgetsSettingsView: View {
  @Environment(Store.self) private var store
  @State private var loaded: PersonWidgets?
  @State private var loadError: String?
  @State private var removing: CustomWidget?
  @State private var action = FormAction()

  init(preview: PersonWidgets? = nil) { _loaded = State(initialValue: preview) }

  private func name(_ agentId: String) -> String { store.agent(agentId)?.name ?? "An agent" }

  var body: some View {
    SettingsPage("Widgets", id: "widgets") {
      if let loaded {
        content(loaded)
      } else if let loadError {
        StatusLine(error: loadError)
        Button("Try again") { Task { await load() } }.buttonStyle(.pill(.secondary, small: true)).accessibilityIdentifier("widgets-retry")
      } else {
        ProgressView().frame(maxWidth: .infinity, minHeight: 120).accessibilityLabel("Loading widgets")
      }
    }
    .task(id: store.widgetsVersion) { await load() }
    .confirmCard(Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
      title: "Remove this widget?", message: removing.map { "\($0.title), made by \(name($0.agentId))." } ?? "", confirm: "Remove") {
      guard let widget = removing else { return }
      action.run {
        try await store.connection().delete("/api/widgets/\(widget.id)")
        loaded?.widgets.removeAll { $0.id == widget.id }
      }
    }
  }

  @ViewBuilder private func content(_ data: PersonWidgets) -> some View {
    if data.widgets.isEmpty {
      CardGroup {
        VStack(alignment: .leading, spacing: 3) {
          Text("No widgets from agents yet").font(.system(size: 15)).foregroundStyle(Palette.text)
          Text("Ask an agent to make you one.").font(.system(size: 13)).foregroundStyle(Palette.faint)
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
      }
      CardHint("For the others, hold your Home Screen, tap Edit, then Add Widget.")
    } else {
      CardLabel("Made by your agents")
      CardGroup {
        ForEach(data.widgets) { widget in row(widget, hidden: data.off.contains(widget.agentId)) }
      }
      if !data.showsMade { CardHint("To see these, add “Made by an agent” to your Home Screen.") }
    }
    if !data.agentIds().isEmpty {
      CardLabel("Who can make widgets")
      CardGroup {
        ForEach(data.agentIds(), id: \.self) { id in
          ToggleRow(title: name(id), isOn: Binding(get: { !data.off.contains(id) }, set: { allow(id, $0) }), id: "widgets-allow-\(id)")
            .disabled(action.busy)
        }
      }
    }
    StatusLine(error: action.error ?? loadError)
  }

  private func row(_ widget: CustomWidget, hidden: Bool) -> some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 2) {
        Text(widget.title).font(.system(size: 15)).foregroundStyle(Palette.text).lineLimit(1)
        Text([name(widget.agentId), hidden ? "Hidden" : PersonWidgets.summary(widget)].joined(separator: " · "))
          .font(.system(size: 13)).foregroundStyle(Palette.faint).lineLimit(1)
      }
      .accessibilityElement(children: .combine)
      Spacer(minLength: 4)
      Button { removing = widget } label: {
        Image(systemName: "trash").font(.system(size: 16)).foregroundStyle(Palette.muted).frame(width: 44, height: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain).disabled(action.busy)
      .accessibilityLabel("Remove \(widget.title)").accessibilityIdentifier("widget-remove")
    }
    .padding(.leading, 14).padding(.trailing, 4).frame(minHeight: 56)
  }

  private func load() async {
    do {
      loaded = try await store.connection().get("/api/widgets")
      loadError = nil
    } catch is CancellationError {
    } catch {
      loadError = error.localizedDescription
    }
  }

  private struct Setting: Encodable { var agentId: String; var enabled: Bool }
  private struct Off: Decodable { var off: [String] }

  private func allow(_ agentId: String, _ enabled: Bool) {
    action.run {
      let reply: Off = try await store.connection().patch("/api/widgets/settings", Setting(agentId: agentId, enabled: enabled))
      loaded?.off = reply.off
    }
  }
}
