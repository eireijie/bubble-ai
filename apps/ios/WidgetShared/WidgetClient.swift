import Foundation

/** The few requests a widget makes, with its own token. */
struct WidgetClient: Sendable {
  enum Failure: Error, Equatable {
    /** the token no longer works: the person signed out, or a newer token replaced it */
    case signedOut
    /** the hub said no; its sentence says what to do */
    case refused(String)
    case offline
    /** this choice is one the app has to take */
    case openInApp
  }

  var credential: WidgetCredential
  /** injected in tests */
  var send: @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse) = { request in
    let (data, response) = try await URLSession.shared.data(for: request)
    return (data, response as! HTTPURLResponse)
  }

  func request(_ method: String, _ path: String, body: (any Encodable)? = nil, etag: String? = nil) throws -> URLRequest {
    var r = URLRequest(url: credential.hub.appending(path: path), timeoutInterval: 15)
    r.httpMethod = method
    r.cachePolicy = .reloadIgnoringLocalCacheData
    r.setValue("Bearer \(credential.token)", forHTTPHeaderField: "Authorization")
    if let etag { r.setValue(etag, forHTTPHeaderField: "If-None-Match") }
    if let body {
      r.setValue("application/json", forHTTPHeaderField: "Content-Type")
      r.httpBody = try JSONEncoder().encode(body)
    }
    return r
  }

  @discardableResult
  private func perform(_ r: URLRequest) async throws -> (Data, HTTPURLResponse) {
    let data: Data, response: HTTPURLResponse
    do { (data, response) = try await send(r) } catch { throw Failure.offline }
    switch response.statusCode {
    case 200..<300, 304: return (data, response)
    case 401: throw Failure.signedOut
    case 500...: throw Failure.offline
    default: throw Failure.refused((try? JSONDecoder().decode([String: String].self, from: data))?["error"] ?? "Open Bubble AI to see what happened.")
    }
  }

  /** Ask for the snapshot and keep it. True when it changed; the check's time is saved either way. */
  func refresh(into store: WidgetStore, now: Date = .now) async throws -> Bool {
    let had = store.load()
    let (data, response) = try await perform(try request("GET", "/api/widgets/snapshot", etag: had?.etag))
    if response.statusCode == 304, var cache = had {
      cache.fetchedAt = now
      try store.save(cache)
      return false
    }
    guard let snapshot = try? JSONDecoder().decode(WidgetSnapshot.self, from: data) else { throw Failure.refused("Update Bubble AI to see this.") }
    try store.save(WidgetCache(etag: response.value(forHTTPHeaderField: "ETag"), fetchedAt: now, body: data))
    await keepPhotos(snapshot, in: store)
    return had?.body != data
  }

  /** Fetch the photos not on disk yet. One that fails is tried again when the snapshot next changes. */
  private func keepPhotos(_ snapshot: WidgetSnapshot, in store: WidgetStore) async {
    for agent in snapshot.agents {
      guard let file = agent.look.photo.flatMap(store.photoFile), !FileManager.default.fileExists(atPath: file.path),
        let r = try? request("GET", "/api/widgets/agents/\(agent.id)/photo"), let (data, _) = try? await perform(r), data.count <= 5_000_000
      else { continue }
      try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
  }

  /** The request a tap on a choice makes. Only choices not marked `openInApp` make one. */
  func answerRequest(_ need: WidgetNeed, choice: String) throws -> URLRequest {
    guard let picked = need.choices.first(where: { $0.id == choice }), !picked.openInApp else { throw Failure.openInApp }
    switch need.kind {
    case .approval where picked.id == "deny":
      return try request("POST", "/api/approvals/\(need.id)/decide", body: ["approve": false])
    case .question:
      return try request("POST", "/api/channels/\(need.channelId)/messages", body: ["body": picked.label, "replyToId": need.id])
    default:
      throw Failure.openInApp
    }
  }

  func answer(_ need: WidgetNeed, choice: String) async throws {
    try await perform(try answerRequest(need, choice: choice))
  }

  func setPlaced(_ kinds: [String]) async throws {
    try await perform(try request("PUT", "/api/widgets/placed", body: ["kinds": kinds]))
  }

  /** `kind` is "start" (the push-to-start token) or "update" (one activity's). */
  func sendActivityToken(kind: String, token: String, sessionId: String?, bundleId: String?, environment: String) async throws {
    var body = ["kind": kind, "token": token, "environment": environment]
    body["sessionId"] = sessionId
    body["bundleId"] = bundleId
    try await perform(try request("POST", "/api/widgets/activity-token", body: body))
  }
}
