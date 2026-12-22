import AppIntents
import WidgetKit

/**
 * What the widgets let a person pick, and the button that answers. The extension uses these in its
 * configurations. They stay out of Shortcuts and Siri, and the app itself registers none
 * (LM_SKIP_METADATA_EXTRACTION); the extension target must extract metadata for them to work.
 */
struct WidgetAgentEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Agent"
  static let defaultQuery = WidgetAgentQuery()
  var id: String
  var name: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct WidgetAgentQuery: EntityQuery {
  private var all: [WidgetAgentEntity] { (WidgetStore().load()?.snapshot?.agents ?? []).map { WidgetAgentEntity(id: $0.id, name: $0.name) } }
  func entities(for identifiers: [String]) async throws -> [WidgetAgentEntity] { all.filter { identifiers.contains($0.id) } }
  func suggestedEntities() async throws -> [WidgetAgentEntity] { all }
}

struct CustomWidgetEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Widget"
  static let defaultQuery = CustomWidgetQuery()
  var id: String
  var title: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

struct CustomWidgetQuery: EntityQuery {
  private var all: [CustomWidgetEntity] { (WidgetStore().load()?.snapshot?.widgets ?? []).map { CustomWidgetEntity(id: $0.id, title: $0.title) } }
  func entities(for identifiers: [String]) async throws -> [CustomWidgetEntity] { all.filter { identifiers.contains($0.id) } }
  func suggestedEntities() async throws -> [CustomWidgetEntity] { all }
}

struct PickAgentIntent: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Agent"
  static let isDiscoverable = false
  @Parameter(title: "Agent") var agent: WidgetAgentEntity?
}

struct PickCustomWidgetIntent: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Widget"
  static let isDiscoverable = false
  @Parameter(title: "Widget") var widget: CustomWidgetEntity?
}

/**
 * A button on the "needs you" widget. It only ever sends a choice the snapshot says may be answered
 * there; the hub checks again and refuses one that's stale or already answered.
 */
struct AnswerNeedIntent: AppIntent {
  static let title: LocalizedStringResource = "Answer"
  static let isDiscoverable = false
  /** never from a locked phone */
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Request") var needId: String
  @Parameter(title: "Choice") var choiceId: String

  init() {}
  init(needId: String, choiceId: String) {
    self.needId = needId
    self.choiceId = choiceId
  }

  func perform() async throws -> some IntentResult {
    let store = WidgetStore()
    guard let credential = WidgetKeychain().load(), let need = store.load()?.snapshot?.needsYou.first(where: { $0.id == needId }) else {
      WidgetCenter.shared.reloadAllTimelines()
      return .result()
    }
    let client = WidgetClient(credential: credential)
    // refused or offline: the reload below shows what is really waiting
    try? await client.answer(need, choice: choiceId)
    _ = try? await client.refresh(into: store)
    WidgetCenter.shared.reloadAllTimelines()
    return .result()
  }
}
