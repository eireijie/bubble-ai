import ActivityKit
import CryptoKit
import Foundation
import WidgetKit

/** At most one run per `every`; asks in between collapse into one run when the time is up. */
struct WidgetThrottle: Sendable {
  var every: TimeInterval
  private(set) var next: Date? = nil

  /** How long to wait before the run this ask starts, or nil when a run is already waiting. */
  mutating func ask(now: Date = .now) -> TimeInterval? {
    guard let next, next > now else { self.next = now + every; return 0 }
    // one is already waiting for its turn
    if next > now + every { return nil }
    self.next = next + every
    return next.timeIntervalSince(now)
  }
}

/**
 * The app's side of widgets: it gets the widget-only token, keeps the cached snapshot current, tells
 * WidgetKit when it changed, and hands Live Activity push tokens to the hub. All of it waits until
 * a widget extension is in the app.
 */
@MainActor
final class WidgetSync {
  static let shared = WidgetSync()

  /** Whether this build carries a widget extension. */
  static var hasExtension: Bool {
    guard let plugins = Bundle.main.builtInPlugInsURL, let found = try? FileManager.default.contentsOfDirectory(at: plugins, includingPropertiesForKeys: nil) else { return false }
    return found.contains { url in
      let info = Bundle(url: url)?.object(forInfoDictionaryKey: "NSExtension") as? [String: Any]
      return info?["NSExtensionPointIdentifier"] as? String == "com.apple.widgetkit-extension"
    }
  }

  var enabled: Bool
  var store: WidgetStore
  var keychain: WidgetKeychain
  var reload: () -> Void
  var placedKinds: () async -> [String]
  var client: (WidgetCredential) -> WidgetClient = { WidgetClient(credential: $0) }
  private var throttle = WidgetThrottle(every: 60)
  private var waiting: Task<Void, Never>?
  private var issuing = false
  /** bumped on sign-out: what an earlier sign-in was still fetching is dropped */
  private var generation = 0
  private var activityTokens: [String: (kind: String, token: String, sessionId: String?)] = [:]
  private var activityTasks: [Task<Void, Never>] = []

  init(enabled: Bool = WidgetSync.hasExtension, store: WidgetStore = WidgetStore(), keychain: WidgetKeychain = WidgetKeychain(),
    reload: @escaping () -> Void = { WidgetCenter.shared.reloadAllTimelines() },
    placedKinds: @escaping () async -> [String] = WidgetSync.currentKinds
  ) {
    self.enabled = enabled
    self.store = store
    self.keychain = keychain
    self.reload = reload
    self.placedKinds = placedKinds
  }

  static func currentKinds() async -> [String] {
    await withCheckedContinuation { done in
      WidgetCenter.shared.getCurrentConfigurations { result in
        done.resume(returning: ((try? result.get()) ?? []).compactMap { WidgetKindID.placed(kind: $0.kind, family: $0.family) })
      }
    }
  }

  /** Signed in and loaded, or back in the foreground: make sure the token is this sign-in's, then catch up. */
  func signedIn(api: API) async {
    guard enabled, !issuing, let session = api.token else { return }
    issuing = true
    defer { issuing = false }
    let gen = generation
    let signIn = SHA256.hash(data: Data("\(api.base.absoluteString)\n\(session)".utf8)).map { String(format: "%02x", $0) }.joined()
    if keychain.load()?.signIn != signIn {
      struct Issued: Decodable { var token: String }
      // a hub without widgets answers 404: nothing to set up
      guard let issued: Issued = try? await api.post("/api/widgets/token", Empty()), gen == generation else { return }
      store.clear()
      keychain.save(WidgetCredential(hub: api.base, token: issued.token, signIn: signIn))
    }
    guard let credential = keychain.load() else { return }
    let kinds = await placedKinds()
    guard gen == generation else { return }
    try? await client(credential).setPlaced(kinds)
    for t in activityTokens.values { await send(t) }
    await refresh()
  }

  /** Fetch the snapshot and reload the widgets if it changed. */
  @discardableResult
  func refresh() async -> Bool {
    guard enabled, let credential = keychain.load() else { return false }
    let gen = generation
    do {
      let changed = try await client(credential).refresh(into: store)
      guard gen == generation else { store.clear(); return false }
      if changed { reload() }
      return changed
    } catch WidgetClient.Failure.signedOut {
      // replaced or revoked: the next signedIn gets another
      if gen == generation { keychain.clear(); store.clear(); reload() }
    } catch {}
    return false
  }

  /** A live event that may change what widgets show. */
  func changed() {
    guard enabled, let wait = throttle.ask() else { return }
    waiting = Task {
      if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
      guard !Task.isCancelled else { return }
      await refresh()
    }
  }

  func signedOut() {
    guard enabled else { return }
    generation += 1
    waiting?.cancel()
    throttle = WidgetThrottle(every: throttle.every)
    keychain.clear()
    store.clear()
    reload()
    Task {
      for activity in Activity<AgentJobAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
    }
  }

  // MARK: Live Activities

  /** From launch: iOS may have started the app just to hand over a new activity's token. */
  func watchActivities() {
    guard enabled, activityTasks.isEmpty, Bundle.main.object(forInfoDictionaryKey: "NSSupportsLiveActivities") as? Bool == true else { return }
    activityTasks.append(Task {
      for await token in Activity<AgentJobAttributes>.pushToStartTokenUpdates { await keep("start", token, sessionId: nil) }
    })
    activityTasks.append(Task {
      for await activity in Activity<AgentJobAttributes>.activityUpdates { follow(activity) }
    })
    for activity in Activity<AgentJobAttributes>.activities { follow(activity) }
  }

  private func follow(_ activity: Activity<AgentJobAttributes>) {
    let sessionId = activity.attributes.sessionId
    let tokens = activity.pushTokenUpdates
    activityTasks.append(Task {
      for await token in tokens { await keep("update", token, sessionId: sessionId) }
    })
  }

  private func keep(_ kind: String, _ token: Data, sessionId: String?) async {
    let t = (kind: kind, token: token.map { String(format: "%02x", $0) }.joined(), sessionId: sessionId)
    activityTokens[sessionId ?? kind] = t
    await send(t)
  }

  private func send(_ t: (kind: String, token: String, sessionId: String?)) async {
    guard let credential = keychain.load() else { return }
    #if DEBUG
      let environment = "sandbox"
    #else
      let environment = "production"
    #endif
    try? await client(credential).sendActivityToken(kind: t.kind, token: t.token, sessionId: t.sessionId, bundleId: Bundle.main.bundleIdentifier, environment: environment)
  }
}

extension Store {
  /** A tapped widget. An agent whose chat the widget didn't know waits for the list to load. */
  func open(_ link: WidgetLink) {
    guard phase != .signedOut else { return }
    switch link {
    case .chat(let channel, let thread): route = .chat(channelId: channel, threadId: thread)
    case .approval(let id): route = .approval(id: id)
    case .computer(let id): route = .computer(id: id)
    case .inbox: route = .inbox
    case .agent(let id):
      let gen = session
      Task {
        var waited = 0
        while phase == .loading, waited < 50 { try? await Task.sleep(for: .milliseconds(200)); waited += 1 }
        guard gen == session, let agent = agents.first(where: { $0.id == id }), let chat = try? await dm(with: agent), gen == session else { return }
        route = .chat(channelId: chat.id, threadId: nil)
      }
    }
  }
}
