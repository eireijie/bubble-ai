import Foundation

/**
 * The + beside the message box: which rows there are on a phone, and for each what it does here or in a few words
 * why it can't (the web's components/composer/plusMenu.ts). Rows only a computer can do (Point and Chat, sharing a
 * screen, live sessions) aren't here. No UIKit or SwiftUI: scripts/logic-tests.sh runs it on a Mac.
 */
enum PlusRows {
  enum ID: String { case camera, photos, attach, teach, computer, device, mention }

  struct Row: Equatable, Identifiable {
    var id: ID
    var label: String
    var symbol: String
    /** why it can't be done here, said under its name; nil: it can */
    var why: String? = nil
    var lineBefore = false
  }

  struct Context: Equatable {
    /** the phone can take a photo */
    var camera: Bool
    /** a team's chat, where an agent can be mentioned */
    var team: Bool
    var guest: Bool
    /** there's one agent these are for */
    var agent: Bool
    /** what kind that agent's computer is; nil: it has none */
    var computer: String?
  }

  /** Where the rows that leave the chat lead. */
  enum Destination: Hashable {
    case computer(computerId: String, agentId: String)
    case teach(computerId: String, agentId: String)
    case device
  }

  static let membersOnly = "Members only"
  static let oneAgent = "One agent at a time"
  static let noComputer = "No computer yet"

  /** Camera first (only a phone has it), then the web's rows in the web's order. */
  static func rows(_ c: Context) -> [Row] {
    var rows: [Row] = c.camera ? [Row(id: .camera, label: "Camera", symbol: "camera")] : []
    // anyone may attach and mention (guests can write); the rest asks an agent or a device for something
    rows += [Row(id: .photos, label: "Photos", symbol: "photo.on.rectangle"), Row(id: .attach, label: "Attach files", symbol: "paperclip")]
    // a task is shown on the agent's computer here, never on a device's own screen, which is somebody's
    let teach = c.guest ? membersOnly : !c.agent ? oneAgent : c.computer == nil || c.computer == "device" ? noComputer : nil
    let watch = c.guest ? membersOnly : !c.agent ? oneAgent : c.computer == nil ? noComputer : nil
    rows += [Row(id: .teach, label: "Teach a task", symbol: "video", why: teach),
             Row(id: .computer, label: "Open agent computer", symbol: "display", why: watch),
             Row(id: .device, label: "Connect a device", symbol: "laptopcomputer.and.iphone", why: c.guest ? membersOnly : nil)]
    if c.team { rows.append(Row(id: .mention, label: "Mention an agent", symbol: "at", lineBefore: true)) }
    return rows
  }

  /** Where a row leads; nil for one that stays in the chat. */
  static func destination(_ id: ID, agentId: String?, computerId: String?) -> Destination? {
    if id == .device { return .device }
    guard let agentId, let computerId else { return nil }
    return id == .computer ? .computer(computerId: computerId, agentId: agentId) : id == .teach ? .teach(computerId: computerId, agentId: agentId) : nil
  }

  /**
   * Who the rows are for: the agent the screen is about (a session's, a new one's), else your chat's agent, else a
   * team's lead, else the only agent there is.
   */
  static func chatAgent(given: String?, dm: Bool, dmAgent: String?, lead: String?, members: [String]?) -> String? {
    given ?? (dm ? dmAgent : lead ?? (members?.count == 1 ? members?.first : nil))
  }
}
