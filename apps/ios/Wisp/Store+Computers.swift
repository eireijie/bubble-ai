import Foundation
import UIKit

/** Adding, renaming, starting, removing and teaching computers, and moving files to and from them. */
extension Store {
  private func put(_ c: Computer) {
    if let i = computers.firstIndex(where: { $0.id == c.id }) { computers[i] = c } else { computers.append(c) }
  }

  // MARK: add, rename, start, stop, remove

  func computerSettings() async throws -> ComputerSettings {
    try await fetch { try await $0.get("/api/settings/computers") }
  }

  func addComputer(_ request: NewComputer) async throws -> Computer {
    let c: Computer = try await fetch { try await $0.post("/api/computers", request) }
    put(c)
    return c
  }

  func renameComputer(_ c: Computer, to name: String) async throws {
    let updated: Computer = try await fetch { try await $0.patch("/api/computers/\(c.id)", ["name": name]) }
    put(updated)
  }

  /** Start or stop a VM or cloud computer. */
  func setComputerRunning(_ c: Computer, _ running: Bool) async throws {
    let updated: Computer = try await fetch { try await $0.post("/api/computers/\(c.id)/\(running ? "start" : "stop")", Empty()) }
    put(updated)
  }

  func removeComputer(_ c: Computer) async throws {
    try await fetch { try await $0.delete("/api/computers/\(c.id)") }
    computers.removeAll { $0.id == c.id }
  }

  /** Hand a computer back; an agent that asked for help hears the note. */
  func handBack(_ c: Computer, note: String?) async throws {
    let trimmed = note?.trimmingCharacters(in: .whitespacesAndNewlines)
    try await control(c, take: false, note: trimmed?.isEmpty == false ? trimmed : nil)
  }

  // MARK: who gives it back

  func makeControls() -> ControlKeeper {
    ControlKeeper(
      request: { [weak self] screen, take, how in
        guard let self, let c = computers.first(where: { $0.id == screen.computerId }) else { return }
        try await control(c, ControlAsk(screen, take: take, how: how))
      },
      mine: { [weak self] screen in
        guard let self, let c = computers.first(where: { $0.id == screen.computerId }) else { return false }
        return c.hasControl(me?.id, agentId: screen.agentId)
      })
  }

  /** The app was put away, or is back. Away for a few seconds, a computer you took control of goes back: iOS lets the app run on for that. */
  func seen(_ on: Bool) {
    controls.seen(on)
    guard !on, computers.contains(where: { $0.controller != nil && $0.controller?.id == me?.id }) else { return }
    let app = UIApplication.shared
    var task = UIBackgroundTaskIdentifier.invalid
    let end = { if task != .invalid { app.endBackgroundTask(task); task = .invalid } }
    task = app.beginBackgroundTask(withName: "Hand back") { end() }
    Task {
      try? await Task.sleep(for: .seconds(ControlKeeper.unseen + 0.3))
      for t in controls.returning { await t.value }
      end()
    }
  }

  func computerLog(_ c: Computer) async throws -> [ComputerLogEntry] {
    try await fetch { try await $0.get("/api/computers/\(c.id)/log") }
  }

  // MARK: files on this phone, to share or preview

  /** A new file under a fresh folder in the temp directory, so the name stays as it was. */
  func scratchFile(named name: String, data: Data) throws -> URL {
    let safe = name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
    let dir = FileManager.default.temporaryDirectory.appending(path: "computer-files/\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let url = dir.appending(path: safe.isEmpty ? "file" : safe)
    try data.write(to: url, options: .atomic)
    return url
  }

  /** The screen right now as a picture file named like "Research desk 2026-10-25 14.05.jpg", for the share sheet. */
  func screenshotFile(_ c: Computer, agent: String? = nil) async throws -> URL {
    let f = try await screen(c, maxAge: 1000, agent: agent)
    return try scratchFile(named: "\(c.name) \(Self.stamp(Date())).jpg", data: f.image)
  }

  static func stamp(_ date: Date) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd HH.mm"
    return f.string(from: date)
  }

  // MARK: files on the computer

  func listFiles(_ c: Computer, path: String) async throws -> RemoteFolder {
    try await fetch { try await $0.get("/api/computers/\(c.id)/files", ["path": path]) }
  }

  /** A file from the computer, saved on this phone under its own name. */
  func downloadRemoteFile(_ c: Computer, path: String) async throws -> URL {
    let data = try await fetch { try await $0.withTimeout(180).raw("GET", "/api/computers/\(c.id)/files/download", query: ["path": path], body: Optional<Empty>.none) }
    let name = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? "file"
    return try scratchFile(named: name, data: data)
  }

  /** Send a file to a folder on the computer. Returns where it landed. */
  @discardableResult
  func uploadRemoteFile(_ c: Computer, folder: String, name: String, data: Data) async throws -> String {
    guard data.count <= ComputerFileLimits.maxBytes else {
      throw API.Failure(status: 0, message: "\(name) is bigger than \(ComputerFileLimits.maxBytes / 1024 / 1024) MB.")
    }
    let api = try connection()
    let gen = session
    var comps = URLComponents(url: api.base.appending(path: "/api/computers/\(c.id)/files"), resolvingAgainstBaseURL: false)!
    comps.queryItems = [URLQueryItem(name: "folder", value: folder)]
    var request = URLRequest(url: comps.url!, timeoutInterval: 180)
    request.httpMethod = "POST"
    if let token = api.token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    request.setValue(name.addingPercentEncoding(withAllowedCharacters: .alphanumerics), forHTTPHeaderField: "x-filename")
    request.httpBody = data
    let (body, response) = try await api.session.data(for: request)
    guard gen == session else { throw Stale() }
    if (response as? HTTPURLResponse)?.statusCode == 401 {
      authenticationExpired(generation: gen)
      throw API.AuthenticationExpired()
    }
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      let error = (try? JSONDecoder().decode([String: String].self, from: body))?["error"]
      throw API.Failure(status: (response as? HTTPURLResponse)?.statusCode ?? 0, message: error ?? "Couldn't send \(name). Try again.")
    }
    struct Landed: Decodable { var path: String }
    return (try? Wire.decoder.decode(Landed.self, from: body))?.path ?? folder
  }

  func makeRemoteFolder(_ c: Computer, in folder: String, name: String) async throws {
    struct Body: Encodable { var folder: String; var name: String }
    try await fetch { try await $0.post("/api/computers/\(c.id)/files/folder", Body(folder: folder, name: name)) }
  }

  // MARK: open a link there

  func openOnComputer(_ c: Computer, target: String, agent: String? = nil) async throws {
    try await act(c, ["action": AnyEncodable("open"), "target": AnyEncodable(target)], agent: agent)
  }

  // MARK: what's at a place on its screen

  /** What's at a point of its screen, in that screen's pixels. `up`: what holds it, that many times; `rect`: a place dragged over, whose middle the point is. */
  func inspect(_ c: Computer, x: Double, y: Double, up: Int = 0, rect: ScreenRect? = nil, space: ScreenSize, agent: String? = nil) async throws -> Inspection {
    struct Action: Encodable { var action = "inspect"; var x: Double; var y: Double; var space: Space; var up: Int?; var rect: ScreenRect?; var any = true }
    struct Space: Encodable { var width: Int; var height: Int }
    struct Body: Encodable { var action: Action; var agent: String? }
    let body = Body(action: Action(x: x, y: y, space: Space(width: Int(space.width), height: Int(space.height)), up: up > 0 ? up : nil, rect: rect), agent: agent)
    return try await fetch { try await $0.post("/api/computers/\(c.id)/act", body) }
  }

  /** The screen photographed now, never one from a moment ago, as a JPEG. `agent`: that agent's own screen. */
  func photograph(_ c: Computer, agent: String?) async throws -> Data? {
    struct Body: Encodable { var action = ["action": "screenshot"]; var agent: String? }
    struct Shot: Decodable { var image: String }
    let screen = (computers.first { $0.id == c.id } ?? c).screenOf(agent)
    let shot: Shot = try await fetch { try await $0.post("/api/computers/\(c.id)/act", Body(agent: screen)) }
    return Data(base64Encoded: shot.image)
  }

  /** The box typing goes to on a computer: whether it's a private one, never what's in it. */
  struct FocusedBox: Decodable, Sendable { var secret: Bool; var role: String; var name: String?; var url: String; var title: String? }

  /** Which box typing goes to now; nil: none, or an older computer that can't say. */
  func focusedBox(_ c: Computer, agent: String? = nil) async throws -> FocusedBox? {
    struct Body: Encodable { var action = ["action": "focused"]; var agent: String? }
    struct Answer: Decodable { var focused: FocusedBox? }
    let a: Answer = try await fetch { try await $0.post("/api/computers/\(c.id)/act", Body(agent: agent)) }
    return a.focused
  }
}
