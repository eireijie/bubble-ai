import Foundation

// The Vault's files and passwords on the server (api-drive.ts, api-vault-items.ts). No call here
// ever receives a saved secret: the hub sends none.

/** A file or folder (packages/core/src/drive.ts). */
struct DriveEntry: Decodable, Hashable, Identifiable {
  /** stable across renames and moves; top folders have none */
  var itemId: String?
  var path: String
  var name: String
  var kind: String // file | folder
  var size: Int?
  var version: Int?
  var updatedAt: String?
  var updatedBy: Actor?
  var access: String // read | edit
  var items: Int?
  var folders: Int?

  enum CodingKeys: String, CodingKey { case itemId = "id", path, name, kind, size, version, updatedAt, updatedBy, access, items, folders }

  /** by its id where it has one, so a rename keeps its place on screen */
  var id: String { itemId ?? path }
  var isFolder: Bool { kind == "folder" }
  var canEdit: Bool { access == "edit" }
  /** what to ask the hub by: the id survives a rename, the path is all a top folder has */
  var ref: String { itemId ?? path }
}

struct DriveTrashEntry: Decodable, Identifiable, Hashable {
  var id: String
  var path: String
  var name: String
  var kind: String
  var trashedAt: String
  var trashedBy: Actor
}

struct DrivePlace: Decodable, Identifiable, Hashable {
  var kind: String // drive | storage | computer
  var id: String
  var name: String
  var online: Bool?
}

struct DriveAccessList: Decodable {
  struct One: Decodable, Identifiable { var id: String; var level: String }
  var root: String
  var people: [One]
  var agents: [One]
}

struct DriveVersion: Decodable, Identifiable {
  var version: Int
  var size: Int
  var at: String
  var by: Actor
  var id: Int { version }
}

struct VaultGrant: Decodable, Hashable {
  var agentId: String
  /** set: a one-time yes that runs out */
  var until: String?
}

/** A Vault item as people see it: names and sites, never a value. */
struct VaultItem: Decodable, Hashable {
  var id: String
  var type: String // login | credential | note
  var name: String
  var site: String?
  var username: String?
  var hasTotp: Bool
  var keys: [String]
  var hosts: [String]
  var grants: [VaultGrant]
  var blocked: [String]?
}

/** A login the connected password manager has. */
struct VaultLogin: Decodable, Hashable {
  var ref: String
  var name: String
  var site: String
  var username: String
  var grants: [VaultGrant]
  var blocked: [String]?
}

struct VaultData: Decodable {
  var items: [VaultItem]
  var logins: [VaultLogin]
}

struct VaultAuditLine: Decodable, Identifiable {
  var id: String
  var action: String
  var agentId: String?
  var detail: String
  var at: String
}

extension Store {
  /**
   * A drive request with its query encoded strictly (a "+" in a name must not arrive as a space),
   * and room for a long transfer. `body` is a file being sent.
   */
  func driveData(_ method: String, _ path: String, query: [(String, String)] = [], body: Data? = nil, fileName: String? = nil) async throws -> Data {
    let api = try connection()
    let gen = session
    var comps = URLComponents(url: api.base.appending(path: path), resolvingAgainstBaseURL: false)!
    if !query.isEmpty { comps.percentEncodedQuery = DriveLogic.query(query) }
    var request = URLRequest(url: comps.url!, timeoutInterval: 120)
    request.httpMethod = method
    if let token = api.token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    if let body {
      request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
      request.setValue(fileName?.addingPercentEncoding(withAllowedCharacters: .alphanumerics), forHTTPHeaderField: "x-filename")
      request.httpBody = body
    }
    let (data, response) = try await api.session.data(for: request)
    guard gen == session else { throw Stale() }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if status == 401 {
      authenticationExpired(generation: gen)
      throw API.AuthenticationExpired()
    }
    guard (200..<300).contains(status) else {
      let said = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
      throw API.Failure(status: status, message: API.needsNewer(status: status, body: data) ?? said ?? "Bubble AI said \(status)")
    }
    return data
  }

  private func driveGet<T: Decodable>(_ path: String, _ query: [(String, String)] = []) async throws -> T {
    try Wire.decoder.decode(T.self, from: await driveData("GET", path, query: query))
  }

  private func drivePost<T: Decodable, B: Encodable & Sendable>(_ path: String, _ body: B) async throws -> T {
    let data: Data = try await fetch { try await $0.raw("POST", path, body: body) }
    return try Wire.decoder.decode(T.self, from: data)
  }

  func driveList(_ folder: String) async throws -> [DriveEntry] {
    struct Out: Decodable { var entries: [DriveEntry] }
    let out: Out = try await driveGet("/api/drive", [("path", folder)])
    return out.entries
  }

  func driveInfo(_ ref: String) async throws -> DriveEntry { try await driveGet("/api/drive/info", [("path", ref)]) }

  func driveSearch(_ words: String) async throws -> [DriveEntry] {
    struct Out: Decodable { var entries: [DriveEntry] }
    let out: Out = try await driveGet("/api/drive/search", [("q", words)])
    return out.entries
  }

  func drivePlaces() async throws -> [DrivePlace] {
    struct Out: Decodable { var places: [DrivePlace] }
    let out: Out = try await driveGet("/api/drive/places")
    return out.places
  }

  func driveAccess(_ ref: String) async throws -> DriveAccessList { try await driveGet("/api/drive/access", [("path", ref)]) }

  /** A file's bytes; an earlier version when asked. */
  func driveFile(_ ref: String, version: Int? = nil) async throws -> Data {
    try await driveData("GET", "/api/drive/file", query: [("path", ref)] + (version.map { [("version", String($0))] } ?? []))
  }

  private nonisolated static var filesHere: URL { URL.temporaryDirectory.appending(path: "drive", directoryHint: .isDirectory) }

  /** Signed out: the files opened on this phone go too. */
  nonisolated static func forgetFiles() { try? FileManager.default.removeItem(at: filesHere) }

  /** The file on this phone, under its own name, for the viewer and the share sheet. */
  func driveLocalFile(_ entry: DriveEntry, version: Int? = nil) async throws -> URL {
    let key = "\(entry.itemId ?? "root")-\(version ?? entry.version ?? 0)"
    let dir = Self.filesHere.appending(path: key, directoryHint: .isDirectory)
    let url = dir.appending(path: DriveLogic.cleanName(entry.name))
    if FileManager.default.fileExists(atPath: url.path()) { return url }
    let data = try await driveFile(entry.ref, version: version)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    try data.write(to: url, options: [.atomic, .completeFileProtection])
    return url
  }

  @discardableResult
  func driveUpload(_ data: Data, name: String, folder: String, replace: Bool = false) async throws -> DriveEntry {
    let out = try await driveData("POST", "/api/drive/upload", query: [("path", folder)] + (replace ? [("replace", "1")] : []), body: data, fileName: name)
    return try Wire.decoder.decode(DriveEntry.self, from: out)
  }

  @discardableResult
  func driveMakeFolder(_ path: String) async throws -> DriveEntry {
    struct Body: Encodable { var path: String }
    return try await drivePost("/api/drive/folder", Body(path: path))
  }

  /** Rename or move: `to` is the whole new path. */
  @discardableResult
  func driveMove(_ ref: String, to: String) async throws -> DriveEntry {
    struct Body: Encodable { var path: String; var to: String }
    return try await drivePost("/api/drive/move", Body(path: ref, to: to))
  }

  func driveTrash(_ ref: String) async throws {
    struct Body: Encodable { var path: String }
    try await fetch { try await $0.post("/api/drive/trash", Body(path: ref)) }
  }

  func driveTrashList() async throws -> [DriveTrashEntry] {
    struct Out: Decodable { var entries: [DriveTrashEntry] }
    let out: Out = try await driveGet("/api/drive/trash")
    return out.entries
  }

  func driveRestore(_ id: String, to: String? = nil) async throws {
    struct Body: Encodable { var id: String; var to: String? }
    try await fetch { try await $0.post("/api/drive/restore", Body(id: id, to: to)) }
  }

  func driveEmptyTrash() async throws { try await fetch { try await $0.delete("/api/drive/trash") } }

  func driveVersions(_ ref: String) async throws -> [DriveVersion] {
    struct Out: Decodable { var versions: [DriveVersion] }
    let out: Out = try await driveGet("/api/drive/versions", [("path", ref)])
    return out.versions
  }

  @discardableResult
  func driveRestoreVersion(_ ref: String, version: Int) async throws -> DriveEntry {
    struct Body: Encodable { var path: String; var version: Int }
    return try await drivePost("/api/drive/versions/restore", Body(path: ref, version: version))
  }

  func driveReadDoc(_ ref: String) async throws -> (entry: DriveEntry, text: String) {
    struct Out: Decodable { var entry: DriveEntry; var text: String }
    let out: Out = try await driveGet("/api/drive/doc", [("path", ref)])
    return (out.entry, out.text)
  }

  /** Save a whole text file. `ifVersion` is the version it was read at (0: it must be new). */
  @discardableResult
  func driveSaveDoc(_ path: String, text: String, ifVersion: Int) async throws -> DriveEntry {
    struct Body: Encodable { var path: String; var text: String; var ifVersion: Int }
    let data: Data = try await fetch { try await $0.put("/api/drive/doc", Body(path: path, text: text, ifVersion: ifVersion)) }
    return try Wire.decoder.decode(DriveEntry.self, from: data)
  }

  /** A drive file into a chat, sent as a message of yours. */
  func driveSend(_ ref: String, to channelId: String) async throws {
    struct Body: Encodable { var path: String; var channelId: String }
    struct Out: Decodable { var id: String }
    let file: Out = try await drivePost("/api/drive/share", Body(path: ref, channelId: channelId))
    try await send("", in: channelId, files: [file.id])
  }

  func driveStorage(_ id: String, path: String) async throws -> [StorageEntry] {
    struct Out: Decodable { var entries: [StorageEntry] }
    let out: Out = try await driveGet("/api/storage/\(id)/browse", [("path", path)])
    return out.entries
  }

  // MARK: passwords

  func vaultItems() async throws -> VaultData { try await fetch { try await $0.get("/api/vault/items") } }

  func vaultAdd(_ body: Fields) async throws -> String {
    struct Out: Decodable { var id: String }
    let data: Data = try await fetch { try await $0.raw("POST", "/api/vault/items", body: body) }
    return try Wire.decoder.decode(Out.self, from: data).id
  }

  func vaultChange(_ id: String, _ body: Fields) async throws {
    try await fetch { try await $0.raw("PATCH", "/api/vault/items/\(id)", body: body) }
  }

  func vaultDelete(_ id: String) async throws { try await fetch { try await $0.delete("/api/vault/items/\(id)") } }

  /** Move one agent to Always, Ask me or No for an item. */
  func vaultAccess(_ request: VaultAccessRequest) async throws {
    try await fetch { api in
      if request.method == "PUT" { try await api.put(request.path, Empty()) } else { try await api.delete(request.path) }
    }
  }

  func vaultHistory(_ ref: String) async throws -> [VaultAuditLine] {
    try await fetch { try await $0.get("/api/vault/audit", ["item": ref, "limit": "100"]) }
  }
}
