import ActivityKit
import Foundation

/**
 * The Live Activity for an agent's long job. The type's name and both sets of property names are
 * what the hub pushes (`attributes-type`, `attributes`, `content-state`), so change them together
 * with packages/core/src/widgets.ts.
 */
struct AgentJobAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    /** working, waiting, done, failed or stopped */
    var state: String
    var line: String
    /** seconds since 1970 */
    var startedAt: Double
    var endedAt: Double? = nil
    /** sub-agents finished and started, when the job has any */
    var done: Int? = nil
    var total: Int? = nil

    var started: Date { Date(timeIntervalSince1970: startedAt) }
    var ended: Date? { endedAt.map { Date(timeIntervalSince1970: $0) } }
    var progress: Double? {
      guard let done, let total, total > 0 else { return nil }
      return Double(done) / Double(total)
    }
  }

  var sessionId: String
  var agentId: String
  var agentName: String
  var channelId: String
  var threadId: String? = nil
  var look: WidgetLook
}
