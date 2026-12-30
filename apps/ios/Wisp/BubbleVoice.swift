import CryptoKit
import Foundation
import UIKit
import WebKit

// Bubble's own voice on the phone. It's the one the web app speaks with (packages/core/src/bubble-voices.ts):
// no account, no key, and nothing said leaves the phone. iOS runs it inside WebKit only, so the hub's own page
// for it (phone-voice.html) is opened in a web view nobody sees; it makes the sound and BubbleSpeaker plays it.

/** Makes speech out of words, on this phone. */
@MainActor protocol VoiceMaker: AnyObject {
  /** get it ready to speak at this speed; it takes a moment */
  func ready(speed: Double) async throws
  /** the sound as it's made, a tenth of a second or so at a time; ends when it's all there or the task is cancelled */
  func say(_ text: String, voice: String, speed: Double) -> AsyncThrowingStream<VoiceSound, Error>
}
struct VoiceSound: Equatable { var samples: [Float]; var rate: Double }

@MainActor
final class BubbleVoice: NSObject, VoiceMaker {
  /** How long it takes at most to get up. The first time ever, its files come from the computer (65 MB). */
  static let loadTime: Duration = .seconds(20)
  /** It holds a couple of hundred megabytes, so it's let go this long after the last word. */
  static let idle: Duration = .seconds(5 * 60)
  /** Not while someone is on a call, however long the agent works in silence: its answer would come in another voice. */
  static var onCall = false

  private static var shared: (hub: URL, voice: BubbleVoice)?
  /** The one voice for this hub: calls and samples share it. */
  static func at(_ api: @escaping @MainActor () throws -> API) throws -> BubbleVoice {
    let hub = try api().base
    if let shared, shared.hub == hub { shared.voice.api = api; return shared.voice }
    shared?.voice.letGo()
    let made = BubbleVoice(hub: hub, api: api)
    shared = (hub, made)
    return made
  }

  private var api: @MainActor () throws -> API
  private let files: VoiceFiles
  private var web: WKWebView?
  private var opened: Task<Void, Error>?
  private var loads: (speed: Double, task: Task<Void, Error>)?
  private var saying: [Int: AsyncThrowingStream<VoiceSound, Error>.Continuation] = [:]
  private var last = 0
  private var idling: Task<Void, Never>?

  init(hub: URL, api: @escaping @MainActor () throws -> API) {
    self.api = api
    files = VoiceFiles(hub: hub)
  }

  func ready(speed: Double) async throws {
    used()
    if let loads, loads.speed == speed { return try await loads.task.value }
    let task = Task { [weak self] in
      try await self?.modelThere()
      try await self?.open()
      try await self?.run("await phoneVoice.load(speed)", ["speed": speed])
    }
    loads = (speed, task)
    do { try await task.value } catch {
      // the next reply tries again
      if loads?.task == task { loads = nil }
      throw error
    }
  }

  func say(_ text: String, voice: String, speed: Double) -> AsyncThrowingStream<VoiceSound, Error> {
    last += 1
    let id = last
    return AsyncThrowingStream { out in
      let task = Task {
        do {
          try await ready(speed: speed)
          try Task.checkCancellation()
          saying[id] = out
          try await run("await phoneVoice.say(id, text, voice, speed)", ["id": id, "text": text, "voice": voice, "speed": speed])
          out.finish()
        } catch { out.finish(throwing: error) }
        saying[id] = nil
        used()
      }
      out.onTermination = { end in
        guard case .cancelled = end else { return }
        Task { @MainActor [weak self] in
          task.cancel()
          self?.saying[id] = nil
          self?.web?.evaluateJavaScript("phoneVoice.stop(\(id))") { _, _ in }
        }
      }
    }
  }

  func letGo() {
    idling?.cancel(); idling = nil
    opened?.cancel(); opened = nil
    loads?.task.cancel(); loads = nil
    for out in saying.values { out.finish(throwing: VoiceMakerError.unavailable) }
    saying = [:]
    web?.removeFromSuperview()
    web = nil
  }

  private func used() {
    idling?.cancel()
    idling = Task { [weak self] in
      repeat { try? await Task.sleep(for: Self.idle) } while Self.onCall && !Task.isCancelled
      if !Task.isCancelled { self?.letGo() }
    }
  }

  // MARK: getting it up

  private struct Status: Decodable { var state: String; var error: String? }
  /** The computer gets the voice's files once, ever. */
  private func modelThere() async throws {
    while true {
      let s: Status = try await api().withTimeout(8).post("/api/voice/model", [String: String]())
      if s.state == "ready" { return }
      if s.state == "failed" { throw VoiceMakerError.failed(s.error ?? "Bubble's voice isn't available") }
      try await Task.sleep(for: .milliseconds(700))
    }
  }

  private func open() async throws {
    if let opened { return try await opened.value }
    let setup = WKWebViewConfiguration()
    // the page keeps nothing: VoiceFiles has its files
    setup.websiteDataStore = .nonPersistent()
    setup.setURLSchemeHandler(files, forURLScheme: VoiceFiles.scheme)
    setup.userContentController.add(Relay(self), name: "voice")
    let made = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: setup)
    made.navigationDelegate = self
    made.alpha = 0.01
    made.isUserInteractionEnabled = false
    made.accessibilityElementsHidden = true
    // a page outside any window is put to sleep; behind the app's own screens it isn't
    let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
    windows.first { $0.windowLevel == .normal }?.insertSubview(made, at: 0)
    web = made
    made.load(URLRequest(url: VoiceFiles.page))
    let task = Task { [weak self] in
      let end = ContinuousClock.now + Self.loadTime
      while ContinuousClock.now < end {
        guard let self, web === made else { throw VoiceMakerError.unavailable }
        if (try? await made.evaluateJavaScript("typeof phoneVoice")) as? String == "object" { return }
        try await Task.sleep(for: .milliseconds(50))
      }
      throw VoiceMakerError.unavailable
    }
    opened = task
    do { try await task.value } catch { if web === made { letGo() }; throw error }
  }

  private func run(_ code: String, _ with: [String: Any]) async throws {
    guard let web else { throw VoiceMakerError.unavailable }
    do { _ = try await web.callAsyncJavaScript(code, arguments: with, in: nil, contentWorld: .page) }
    catch { throw VoiceMakerError.failed((error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription) }
  }

  fileprivate func heard(_ news: Any) {
    guard let news = news as? [String: Any], let id = news["id"] as? Int, let out = saying[id],
          let data = (news["sound"] as? String).flatMap({ Data(base64Encoded: $0) }) else { return }
    out.yield(VoiceSound(samples: Self.samples(data), rate: news["rate"] as? Double ?? 24_000))
  }
  /** 16-bit samples, the lowest byte first, as numbers from -1 to 1. */
  static func samples(_ data: Data) -> [Float] {
    data.withUnsafeBytes { raw in (0..<raw.count / 2).map { Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self))) / 32768 } }
  }

  /** The page keeps what it talks to, so it talks to this and not to the voice itself. */
  private final class Relay: NSObject, WKScriptMessageHandler {
    private weak var voice: BubbleVoice?
    init(_ voice: BubbleVoice) { self.voice = voice }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) { voice?.heard(message.body) }
  }
}

extension BubbleVoice: WKNavigationDelegate {
  /** the system ended the page (out of memory, or long in the background): the next word gets a new one */
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { if webView === web { letGo() } }
  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
    action.request.url == VoiceFiles.page ? .allow : .cancel
  }
}

enum VoiceMakerError: LocalizedError, Equatable {
  case unavailable, notYet, failed(String)
  var errorDescription: String? {
    switch self {
    case .notYet: "Bubble's voice isn't ready yet. Try again in a minute."
    case .unavailable: "Bubble's voice isn't available on this phone right now."
    case .failed(let why): why
    }
  }
}

/**
 * What the voice's page is made of, from the hub, under an address of the app's own: the page has no way out
 * and no sign-in. Files that never change (the hub names them by their version) are kept on the phone.
 */
final class VoiceFiles: NSObject, WKURLSchemeHandler, @unchecked Sendable {
  static let scheme = "bubble-voice"
  static let page = URL(string: "\(scheme)://hub/phone-voice.html")!
  private static let piece = 1 << 20

  let hub: URL
  private let kept: URL
  private var going: [ObjectIdentifier: Task<Void, Never>] = [:]
  /** on their way from the hub, so a big one isn't fetched twice at once */
  @MainActor private var coming: [String: Task<Data, Error>] = [:]

  init(hub: URL, in caches: URL = .cachesDirectory) {
    self.hub = hub
    let name = SHA256.hash(data: Data(hub.absoluteString.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
    kept = caches.appending(path: "BubbleVoice/\(name)")
  }

  /** Where a file is kept, or nil for one that isn't: the page itself is asked for every time. Only the voice's own files are served at all. */
  func place(_ path: String) -> (served: Bool, kept: URL?) {
    let parts = path.split(separator: "/").map(String.init)
    if path == Self.page.path { return (true, nil) }
    guard !parts.contains(".."), (parts.first == "assets" && parts.count == 2) || (parts.first == "voice-model" && parts.count == 3) else { return (false, nil) }
    return (true, kept.appending(path: parts.joined(separator: "/")))
  }

  static func kind(_ path: String) -> String {
    switch (path as NSString).pathExtension {
    case "html": "text/html"
    case "js", "mjs": "text/javascript"
    case "wasm": "application/wasm"
    case "json": "application/json"
    default: "application/octet-stream"
    }
  }

  func data(_ path: String) async throws -> Data {
    let (served, place) = place(path)
    guard served else { throw URLError(.fileDoesNotExist) }
    if let place, let data = try? Data(contentsOf: place, options: .mappedIfSafe) { return data }
    let (file, response) = try await URLSession.shared.download(from: hub.appending(path: path))
    guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.fileDoesNotExist) }
    guard let place else {
      let page = try Data(contentsOf: file)
      freshPage(page)
      return page
    }
    try FileManager.default.createDirectory(at: place.deletingLastPathComponent(), withIntermediateDirectories: true)
    // another one may have just put it there
    _ = try? FileManager.default.removeItem(at: place)
    try FileManager.default.moveItem(at: file, to: place)
    return try Data(contentsOf: place, options: .mappedIfSafe)
  }

  @MainActor private func shared(_ path: String) async throws -> Data {
    if let coming = coming[path] { return try await coming.value }
    let task = Task.detached { try await self.data(path) }
    coming[path] = task
    defer { coming[path] = nil }
    return try await task.value
  }

  /** After an update of the hub the page names other files: the old ones go. */
  private func freshPage(_ page: Data) {
    let was = kept.appending(path: "page.html")
    if (try? Data(contentsOf: was)) == page { return }
    try? FileManager.default.removeItem(at: kept.appending(path: "assets"))
    try? FileManager.default.createDirectory(at: kept, withIntermediateDirectories: true)
    try? page.write(to: was)
  }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    let url = task.request.url!, id = ObjectIdentifier(task)
    going[id] = Task { @MainActor in
      do {
        let data = try await self.shared(url.path)
        guard self.going[id] != nil else { return }
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": Self.kind(url.path), "Content-Length": "\(data.count)"])!)
        var at = 0
        while at < data.count {
          task.didReceive(data.subdata(in: at..<min(at + Self.piece, data.count)))
          at += Self.piece
          // the app goes on drawing, and the page may have stopped wanting it
          await Task.yield()
          guard self.going[id] != nil else { return }
        }
        task.didFinish()
      } catch { if self.going[id] != nil { task.didFailWithError(error) } }
      self.going[id] = nil
    }
  }
  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { going.removeValue(forKey: ObjectIdentifier(task))?.cancel() }
}
