import WidgetKit

/**
 * The widget kinds the extension will declare (`StaticConfiguration(kind:)` and friends), and what
 * the hub calls each (PUT /api/widgets/placed).
 */
enum WidgetKindID {
  static let agent = "ai.bubbleai.widget.agent"
  static let custom = "ai.bubbleai.widget.custom"
  static let needsYou = "ai.bubbleai.widget.needs-you"
  static let agents = "ai.bubbleai.widget.agents"
  /** one Lock Screen kind, circle and rectangle */
  static let lock = "ai.bubbleai.widget.lock"

  static func placed(kind: String, family: WidgetFamily) -> String? {
    switch kind {
    case agent: "agent"
    case custom: "custom"
    case needsYou: "needs_you"
    case agents: "agents"
    case lock: family == .accessoryCircular ? "lock_circle" : "lock_rectangle"
    default: nil
    }
  }
}
