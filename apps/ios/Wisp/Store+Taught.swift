import Foundation

// Teach a task: what the app holds of it and how it talks to the server (apps/hub/src/api-taught.ts).
// The rules are in TeachRecorder.swift and the Taught*.swift files.

/** A live event: a task was made, written up, tried or changed. */
struct TaughtEvent: Decodable { var taskId: String }

/** What a card in a chat knows of its task, shared so many cards of one task read it once. */
struct TaughtCardState: Equatable {
  var task: TaughtTask?
  /** not theirs to see, or it's gone: the card is only its name */
  var hidden = false
  var failed = false
}

/** The taught tasks the app holds: each agent's list, the plans being read or changed, and a recording on its way. */
@MainActor @Observable
final class TaughtShelf {
  /** by agent, once asked for (without their recorded steps) */
  var lists: [String: [TaughtTask]] = [:]
  /** agents whose list couldn't be read the last time */
  var failed: Set<String> = []
  /** by task, once a card showed it */
  var cards: [String: TaughtCardState] = [:]
  /** cards being read now; true: it changed again meanwhile */
  @ObservationIgnored var reading: [String: Bool] = [:]
  /** one per task for as long as the app is open, so coming back to a page finds its changes where they were */
  @ObservationIgnored var keepers: [String: TaughtKeeper] = [:]
  @ObservationIgnored var sending: TaughtSending?
  /** recordings left unfinished when their page went away, by computer and agent: paused, and taken up again when it opens. In memory only. */
  @ObservationIgnored var left: [String: TeachRun] = [:]
  /** how big those screens are now, whichever page shows them */
  @MainActor final class Sizes { var now: [String: ScreenSize] = [:] }
  @ObservationIgnored let sizes = Sizes()

  func clear() {
    for run in left.values { run.recorder.stop() }
    left = [:]; sizes.now = [:]
    for keeper in keepers.values { keeper.stop() }
    sending?.forget()
    keepers = [:]; sending = nil; lists = [:]; failed = []; cards = [:]; reading = [:]
  }
}

extension API.Failure: TaughtHubError {
  var hubStatus: Int { status }
}

/** Why a task can't be shown to an agent now, and what might help. */
struct TaughtNotNow: Equatable {
  enum Offer: Equatable { case setUp }
  var why: String
  var offer: Offer? = nil
}

extension Store {
  /** One request, for this sign-in only: what was begun before signing out goes nowhere after it. */
  private var taughtCall: TaughtCall {
    let gen = session
    return { [weak self] method, path, body in
      guard let self, gen == session else { throw Stale() }
      return try await fetch { try await $0.raw(method, path, body: body.map(AnyEncodable.init)) }
    }
  }

  /** The task's page as it's held: call `start` when it shows and `leave` when it goes. */
  func taughtKeeper(_ taskId: String) -> TaughtKeeper {
    if let keeper = taught.keepers[taskId] { return keeper }
    let keeper = TaughtKeeper(taskId: taskId, call: taughtCall)
    taught.keepers[taskId] = keeper
    return keeper
  }

  /** After it's deleted. */
  func forgetTaughtKeeper(_ taskId: String) { taught.keepers[taskId] = nil }

  /** A recording on its way to the server (`sending.now`, `sending.arrived`). */
  var taughtSending: TaughtSending {
    if let sending = taught.sending { return sending }
    let gen = session
    let sending = TaughtSending(call: taughtCall, upload: { [weak self] picture, name in
      guard let self, gen == session else { throw Stale() }
      return try await uploadStepPicture(picture, name: name)
    })
    taught.sending = sending
    return sending
  }

  /**
   * A step's picture, uploaded as only its person's (`x-private`), which `uploadFile` doesn't do: it may show
   * anything on the screen.
   */
  func uploadStepPicture(_ picture: Data, name: String) async throws -> String {
    let api = try connection()
    let gen = session
    var request = URLRequest(url: api.base.appending(path: "/api/files"), timeoutInterval: 120)
    request.httpMethod = "POST"
    if let token = api.token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    request.setValue(name.addingPercentEncoding(withAllowedCharacters: .alphanumerics), forHTTPHeaderField: "x-filename")
    request.setValue("image/jpeg", forHTTPHeaderField: "x-mime-type")
    request.setValue("1", forHTTPHeaderField: "x-private")
    request.httpBody = picture
    let (body, response) = try await api.session.data(for: request)
    guard gen == session else { throw Stale() }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if status == 401 {
      authenticationExpired(generation: gen)
      throw API.AuthenticationExpired()
    }
    guard (200..<300).contains(status) else {
      let error = (try? JSONDecoder().decode([String: String].self, from: body))?["error"]
      throw API.Failure(status: status, message: error ?? "Couldn't upload this file. Try again.")
    }
    return try Wire.decoder.decode(UploadedFile.self, from: body).id
  }

  // MARK: reading

  /** An agent's taught tasks, into `taught.lists`. */
  func loadTaughtTasks(_ agentId: String) async {
    do {
      let list: [TaughtTask] = try await fetch { try await $0.get("/api/taught", ["agent": agentId]) }
      taught.lists[agentId] = list
      taught.failed.remove(agentId)
    } catch is Stale {
    } catch {
      if !Task.isCancelled { taught.failed.insert(agentId) }
    }
  }

  /** One task, recorded steps and all. */
  func taughtTask(_ id: String) async throws -> TaughtTask {
    try await fetch { try await $0.get("/api/taught/\(id)") }
  }

  /** The task a card in a chat shows. Asked once however many cards show it, and again when it changed meanwhile. */
  func loadTaughtCard(_ id: String) async {
    if taught.reading[id] != nil { taught.reading[id] = true; return }
    taught.reading[id] = false
    do {
      let task = try await taughtTask(id)
      taught.cards[id] = TaughtCardState(task: task)
    } catch is Stale {
      return
    } catch let error as API.Failure where error.status == 404 || error.status == 403 {
      taught.cards[id] = TaughtCardState(hidden: true)
    } catch {
      if !Task.isCancelled { var card = taught.cards[id] ?? TaughtCardState(); card.failed = true; taught.cards[id] = card }
    }
    if taught.reading.removeValue(forKey: id) == true { await loadTaughtCard(id) }
  }

  /** Whether learning skills is on (Settings → Skills): teaching ends in a skill. No answer counts as on. */
  func teachingOn() async -> Bool {
    try? await refreshAgentPolicy()
    return agentPolicy?.learnSkills != false
  }

  // MARK: before showing one

  /**
   * Would the server take a task shown to this agent on its computer? Asked before anything is recorded, so
   * nobody shows a whole task that's then refused. No answer counts as a yes: it's asked again when the task arrives.
   */
  func mayTeach(_ agentId: String, again: Bool = false) async -> TaughtMay {
    var query = ["agent": agentId, "on": "computer"]
    if again { query["again"] = "1" }
    let may: TaughtMay? = try? await fetch { try await $0.get("/api/taught/may", query) }
    return may ?? TaughtMay(ok: true)
  }

  /** nil: go and record on the agent's computer. Else why not, never on a device's own screen, which is somebody's. */
  func teachNotNow(_ agent: Agent, again: Bool = false) async -> TaughtNotNow? {
    guard let computer = computers.first(where: { $0.id == agent.computerId }), computer.kind != "device" else {
      return TaughtNotNow(why: "\(agent.name) has no computer yet.", offer: .setUp)
    }
    guard computer.isOnline, computer.paused != true, !["error", "stopped", "starting"].contains(computer.status) else {
      return TaughtNotNow(why: "\(agent.name)'s computer isn't on.")
    }
    let may = await mayTeach(agent.id, again: again)
    if may.ok { return nil }
    let why = may.why ?? ""
    return TaughtNotNow(why: why.hasSuffix(".") || why.hasSuffix("!") || why.hasSuffix("?") ? why : "\(why).")
  }

  /**
   * What the recorder asks of that computer. `picture` and `size` are the screen as it shows now; the
   * points of what's done are in that size's pixels.
   */
  func teachSources(_ computer: Computer, agentId: String, picture: @escaping @MainActor () -> Data?, size: @escaping @MainActor () -> ScreenSize?) -> TeachSources {
    let id = computer.id
    let screen = { [weak self] in (self?.computers.first { $0.id == id } ?? computer).screenOf(agentId) }
    var sources = TeachSources(focused: { [weak self] in
      guard let self else { throw Stale() }
      return try await focusedBox(computer, agent: screen()).map { TeachBox(secret: $0.secret, role: $0.role, name: $0.name, url: $0.url, title: $0.title) }
    }, picture: picture, size: size)
    // only a VM's browser can say what's at a point
    if computer.kind == "vm" {
      sources.inspect = { [weak self] x, y in
        guard let self, let space = size() else { return nil }
        return try await inspect(computer, x: x, y: y, space: space, agent: screen()).element
      }
    }
    return sources
  }

  // MARK: live

  /** The server says a task changed (nil: a routine did, and a schedule is one): open pages and lists read again. */
  func taughtChanged(_ taskId: String?) {
    for keeper in taught.keepers.values { keeper.heard(taskId) }
    for agentId in taught.lists.keys { Task { await loadTaughtTasks(agentId) } }
    for id in taught.cards.keys where taskId == nil || id == taskId { Task { await loadTaughtCard(id) } }
  }

  /** The connection is back: what couldn't be sent goes now, and what changed meanwhile is read. */
  func taughtReconnected() {
    for keeper in taught.keepers.values { keeper.reconnected() }
    for agentId in taught.lists.keys { Task { await loadTaughtTasks(agentId) } }
    for id in taught.cards.keys { Task { await loadTaughtCard(id) } }
  }
}
