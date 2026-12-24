import Foundation

/** The hub's Community routes. Who may do what is the hub's to say: guests none, members look and use, owners change. */
extension Store {
  private struct Install: Encodable {
    var package: ModPackage
    var grants: [ModCapability]
    var agentIds: [String]
  }
  private struct RunBody: Encodable {
    var event: String
    var fields: [String: String]
  }
  private struct Done: Decodable {}

  private static func path(_ id: String, _ tail: String = "") -> String { "/api/mods/\(id)\(tail)" }

  func communityMods() async throws -> [InstalledMod] {
    try await fetch { try await $0.get("/api/mods") }
  }

  /** Adds it, or saves what it may do and who may use it. */
  @discardableResult
  func installMod(_ package: ModPackage, grants: [ModCapability], agentIds: [String]) async throws -> InstalledMod {
    try await fetch { try await $0.post("/api/mods", Install(package: package, grants: grants, agentIds: agentIds)) }
  }

  /** Runs one step of a tool on the hub, in its sandbox. */
  func runMod(_ id: String, event: String, fields: [String: String]) async throws -> ModOutput {
    try await fetch { try await $0.post(Self.path(id, "/run"), RunBody(event: event, fields: fields)) }
  }

  func publishMod(_ id: String) async throws {
    let _: Done = try await fetch { try await $0.post(Self.path(id, "/publish"), Empty()) }
  }

  func removeMod(_ id: String) async throws {
    _ = try await fetch { try await $0.delete(Self.path(id)) }
  }
}
