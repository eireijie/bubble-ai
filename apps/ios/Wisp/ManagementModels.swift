import Foundation

struct ChannelSection: Codable, Identifiable, Hashable {
  var id: String
  var name: String
  var emoji: String
  var position: Int
  var title: String { emoji.isEmpty ? name : "\(emoji) \(name)" }
}

struct ChannelMember: Decodable, Identifiable {
  var kind: Actor.Kind
  var id: String
  var name: String
  var handle: String?
  var role: String?
  var actor: Actor { Actor(kind: kind, id: id) }
}

struct ChannelPin: Decodable, Identifiable {
  var message: Message
  var id: String { message.id }
}

struct AgentNode: Decodable, Identifiable, Hashable {
  struct Harness: Decodable, Hashable {
    var id: String
    var version: String?
    /** whether each of its accounts is signed in here (nil when it can't tell) */
    var accounts: [String: Bool?]?
    var agentAccounts: [String: String]?
  }
  /** what's signed in inside each of its VMs (computer id → harness → signed in) */
  var vmSignIns: [String: [String: Bool?]]?
  var id: String
  var name: String
  var ownerId: String?
  var ownerName: String?
  var mine: Bool?
  var shared: Bool?
  /** the Bubble server's own device: agents' AI and the shared computer run here */
  var home: Bool?
  var online: Bool
  var role: String?
  var paused: Bool?
  var lastSeen: String?
  var agents: [String]?
  var harnesses: [Harness]?
  var capabilities: DeviceCapabilities?
  /** the remote desktop app its owner uses to reach it; only they get it */
  var remoteDesktop: OwnRemoteDesktop?
  /** a Bubble AI update in progress on the device (idle, updating, restarting or failed) */
  struct Update: Decodable, Hashable { var state: String; var message: String? }
  var update: Update?
  var isUpdating: Bool { update?.state == "updating" || update?.state == "restarting" }
  /** the hub's answer to "would Update Bubble AI help": it's behind the hub and pulls from GitHub itself (older hubs don't say) */
  var updateAvailable: Bool?
  /** show Update Bubble AI: the hub says it helps, it's already running, or an older hub can't tell */
  var offersUpdate: Bool { isUpdating || (updateAvailable ?? true) }
  var usable: Bool { mine == true || shared == true }
}

struct AgentModels: Decodable {
  struct Catalog: Decodable {
    var models: [ModelOption]
    var efforts: [String]
    var defaultModel: String?
    var defaultEffort: String?
    /** its harness's own permission modes and the settings an agent can have its own value for */
    var modes: [HarnessModeOption]?
    var defaultMode: String?
    var options: [HarnessOptionItem]?

    /** The mode an agent runs in: its pick, else the one its access picks (the harness's default at "edit"). */
    func mode(for settings: Agent.Settings?) -> HarnessModeOption? {
      let modes = modes ?? []
      if let picked = settings?.mode { return modes.first { $0.id == picked } }
      let access = settings?.access ?? "edit"
      if let byDefault = modes.first(where: { $0.id == defaultMode }), byDefault.access == access { return byDefault }
      return modes.first { $0.access == access }
    }
  }
  var catalog: Catalog?
  /** the model connection it runs on, and that connection's models as its harness runs them */
  var connection: RunConnection?
  var models: [ConnectionModel]?

  func settings(model: String, effort: String, fast: Bool) -> Fields? {
    guard let catalog else { return nil }
    let selected = catalog.models.first { $0.id == (model.isEmpty ? catalog.defaultModel : model) }
    let efforts = selected?.efforts ?? catalog.efforts
    return ["effort": .nullable(efforts.contains(effort) ? effort : ""), "fast": AnyEncodable(fast && selected?.fast != nil)]
  }

  /** The update that sets a model with its effort and fast mode; without a catalog, resetting to the default model still clears the effort. */
  static func modelFields(_ models: AgentModels?, model: String, effort: String, fast: Bool) -> Fields {
    var fields: Fields = ["model": .nullable(model)]
    if let settings = models?.settings(model: model, effort: effort, fast: fast) { fields["settings"] = AnyEncodable(settings) }
    else if model.isEmpty && effort.isEmpty { fields["settings"] = AnyEncodable(["effort": AnyEncodable.nullable(""), "fast": AnyEncodable(fast)]) }
    return fields
  }
}

struct ModelOption: Decodable, Identifiable {
  struct Fast: Decodable { var description: String? }
  var id: String
  var label: String
  var description: String?
  var efforts: [String]?
  var defaultEffort: String?
  var fast: Fast?
}

struct AgentRun: Decodable, Identifiable {
  var id: String
  var status: String
  var trigger: String?
  var channelName: String?
  var error: String?
  var hint: String?
  var createdAt: String?
  var finishedAt: String?
  var kind: String?
  var channelId: String?
  var threadId: String?
}

struct HarnessState: Decodable {
  var possible: Bool
  var inComputer: Bool
  var signedIn: Bool?
  var computerId: String?
}


typealias Fields = [String: AnyEncodable]

extension AnyEncodable {
  static var null: AnyEncodable { AnyEncodable(Optional<String>.none) }
  static func nullable(_ value: String) -> AnyEncodable { value.isEmpty ? .null : AnyEncodable(value) }
}

enum ManagementText {
  static func channelName(_ text: String) -> String {
    String(text.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "[^a-z0-9_-]+", with: "-", options: .regularExpression)
      .trimmingCharacters(in: CharacterSet(charactersIn: "-")).prefix(80))
  }

  /** What a handle field keeps while typing: a trailing dash stays so `release-bot` can be typed. */
  static func typingHandle(_ text: String) -> String {
    String(text.lowercased().replacingOccurrences(of: "[^a-z0-9-]+", with: "-", options: .regularExpression)
      .replacingOccurrences(of: "^[^a-z]+", with: "", options: .regularExpression).prefix(32))
  }

  static func handle(_ text: String) -> String {
    String(text.lowercased().replacingOccurrences(of: "[^a-z0-9-]+", with: "-", options: .regularExpression)
      .replacingOccurrences(of: "^[^a-z]+", with: "", options: .regularExpression)
      .replacingOccurrences(of: "-+$", with: "", options: .regularExpression).prefix(32))
  }
}
