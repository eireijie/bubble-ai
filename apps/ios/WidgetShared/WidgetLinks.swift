import Foundation

/** Where tapping a widget goes: `wisp://` links the app already owns (it registers the scheme). */
enum WidgetLink: Equatable, Sendable {
  case chat(channelId: String, threadId: String?)
  /** an agent whose chat the widget doesn't know */
  case agent(id: String)
  case approval(id: String)
  case computer(id: String)
  case inbox

  var url: URL {
    var c = URLComponents()
    c.scheme = "wisp"
    switch self {
    case .chat(let channel, let thread): c.host = "chat"; c.queryItems = [URLQueryItem(name: "c", value: channel)] + (thread.map { [URLQueryItem(name: "t", value: $0)] } ?? [])
    case .agent(let id): c.host = "agent"; c.queryItems = [URLQueryItem(name: "id", value: id)]
    case .approval(let id): c.host = "approval"; c.queryItems = [URLQueryItem(name: "id", value: id)]
    case .computer(let id): c.host = "computer"; c.queryItems = [URLQueryItem(name: "id", value: id)]
    case .inbox: c.host = "inbox"
    }
    return c.url!
  }

  init?(_ url: URL) {
    guard let c = URLComponents(url: url, resolvingAgainstBaseURL: false), ["wisp", "warren"].contains(c.scheme?.lowercased() ?? "") else { return nil }
    func item(_ name: String) -> String? { c.queryItems?.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 } }
    switch c.host?.lowercased() {
    case "chat": guard let channel = item("c") else { return nil }; self = .chat(channelId: channel, threadId: item("t"))
    case "agent": guard let id = item("id") else { return nil }; self = .agent(id: id)
    case "approval": guard let id = item("id") else { return nil }; self = .approval(id: id)
    case "computer": guard let id = item("id") else { return nil }; self = .computer(id: id)
    case "inbox": self = .inbox
    default: return nil
    }
  }

  static func agent(_ a: WidgetAgent) -> WidgetLink { a.channelId.map { .chat(channelId: $0, threadId: nil) } ?? .agent(id: a.id) }

  static func need(_ n: WidgetNeed) -> WidgetLink {
    switch n.kind {
    case .approval: .approval(id: n.id)
    case .help: .computer(id: n.id)
    case .question: .chat(channelId: n.channelId, threadId: n.threadId)
    }
  }

  static func widget(_ w: CustomWidget) -> WidgetLink { w.channelId.map { .chat(channelId: $0, threadId: nil) } ?? .agent(id: w.agentId) }
}
