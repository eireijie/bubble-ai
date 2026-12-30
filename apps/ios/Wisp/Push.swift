import SwiftUI
import UIKit
import UserNotifications
import OSLog

/** Where a tapped notification takes you. */
enum Route: Equatable {
  case chat(channelId: String, threadId: String?)
  case approval(id: String)
  /** the Inbox tab, with nothing opened */
  case inbox
  case computer(id: String)
  /** the Computers tab, on a device's page (or just the tab) */
  case device(id: String?)

  /** From the `wisp` part of a push the hub sent (see apps/hub/src/apns.ts). */
  init?(_ info: [AnyHashable: Any]) {
    guard let w = Self.payload(info), let kind = w["kind"] as? String else { return nil }
    let channel = w["channelId"] as? String
    let thread = w["threadId"] as? String
    switch kind {
    case "message", "task": guard let channel, !channel.isEmpty else { return nil }; self = .chat(channelId: channel, threadId: thread)
    case "approval":
      if let id = w["approvalId"] as? String { self = .approval(id: id) } else if let channel { self = .chat(channelId: channel, threadId: thread) } else { return nil }
    case "computer": guard let id = w["computerId"] as? String else { return nil }; self = .computer(id: id)
    default: return nil
    }
  }

  nonisolated static func payload(_ info: [AnyHashable: Any]) -> [String: Any]? {
    (info["wisp"] ?? info["warren"]) as? [String: Any]
  }
}

/**
 * The app delegate, here for push notifications: it hands the APNs device token to the hub and
 * turns a tapped notification into a Route. It owns the Store so both can reach it.
 */
@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  let store = Store()

  func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    // set before launch finishes, so a tap that opened the app is delivered
    UNUserNotificationCenter.current().delegate = self
    #if DEBUG
    HangMeter.shared.start()
    #endif
    // an agent checking back: answer it from the notification
    let reply = UNTextInputNotificationAction(identifier: CheckbackPush.reply, title: "Reply", options: [], textInputButtonTitle: "Send", textInputPlaceholder: "Reply")
    UNUserNotificationCenter.current().setNotificationCategories([UNNotificationCategory(identifier: CheckbackPush.category, actions: [reply], intentIdentifiers: [])])
    // Apple's places: iOS may have relaunched the app just to say you crossed one
    AppleLocation.shared.launch(store: store)
    WidgetSync.shared.watchActivities()
    return true
  }

  /** A silent push: the hub asking where this phone is for an agent (Apple) or saying widgets changed, or the push relay's code. */
  func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any], fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void) {
    guard let w = Route.payload(userInfo) else { return completionHandler(.noData) }
    let kind = w["kind"] as? String
    if kind == "push_code", let waiting = w["waiting"] as? String, let code = w["code"] as? String {
      Task { @MainActor in completionHandler(await store.pushCodeReceived(PushCode(waiting: waiting, code: code)) ? .newData : .noData) }
      return
    }
    let request = w["requestId"] as? String
    // custom widgets changed, or a push the hub marked for a phone with widgets
    let widgets = kind == "widgets" || w["widgets"] as? Bool == true
    guard widgets || kind == "apple_location" else { return completionHandler(.noData) }
    // not the `async` form: that calls the handler from any thread (see didReceive below)
    Task { @MainActor in
      if widgets { completionHandler(await WidgetSync.shared.refresh() ? .newData : .noData) }
      else { completionHandler(await AppleLocation.shared.report(requestId: request) ? .newData : .failed) }
    }
  }

  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
    store.pushTokenReceived(deviceToken.map { String(format: "%02x", $0) }.joined())
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    store.pushRegistrationFailed(error)
  }

  /** In the app: show it, unless it's about the chat already on screen. */
  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    let payload = Route.payload(notification.request.content.userInfo)
    let kind = payload?["kind"] as? String
    let preference = PushPreference.key(category: payload?["category"] as? String, kind: kind, hasThread: payload?["threadId"] is String)
    let route = Route(notification.request.content.userInfo)
    return await MainActor.run {
      if kind == "test" { return [.banner, .list, .sound] }
      let defaults = WispPreferences.standard
      let on: (String, Bool) -> Bool = { key, fallback in
        defaults.object(forKey: "wisp.notify." + key) as? Bool ?? fallback
      }
      guard on("enabled", true) else { return [] }
      if case .chat(let channel, _) = route, channel == store.openChannel { return [] }
      guard on(preference, true) else { return [] }
      // "Only when I'm away": this runs only while the app is open, so there is nothing to show
      if on("onlyAway", false) { return [] }
      return on("sound", false) ? [.banner, .list, .sound] : [.banner, .list]
    }
  }

  /**
   * A tapped notification, or a reply typed into one. The completion-handler form, not `async`: Swift calls the
   * handler of an async one from whatever thread it ends on, and UIKit ends the app if that isn't the main thread
   * (a reply sent while the app is in the background).
   */
  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
    let info = response.notification.request.content.userInfo
    let reply = response.actionIdentifier == CheckbackPush.reply ? (response as? UNTextInputNotificationResponse)?.userText : nil
    let channel = CheckbackPush.channel(info), route = Route(info)
    nonisolated(unsafe) let done = completionHandler
    Task { @MainActor in
      // typed into a check-back's Reply: send it to that chat without opening anything
      if let reply, let channel { await store.replyFromNotification(reply, channelId: channel) }
      else if let route { store.route = route }
      done()
    }
  }
}

/**
 * Bubble AI's push relay (docs/push-relay.md): how a hub without an Apple key of its own notifies this phone.
 * The phone signs up there itself, proves it's this phone with a code Apple brings it, and gives the
 * hub only a handle: no use to any other server, and the phone can take it back.
 */
struct PushRelay: Decodable, Equatable {
  var url: String
  /** who the hub is at the relay */
  var server: String

  /** The relay this app signs up with. Built in, so a hub can't have the phone's Apple token sent somewhere else. */
  static let home = "https://bubble-ai.pages.dev"

  enum Answer: Equatable { case handle(String), waiting(String) }

  /** Say the hub may notify this phone. With the handle from last time, that's all; without, a code follows as a silent push. */
  func register(token: String, handle: String?, bundleId: String?, environment: String, session: URLSession) async throws -> Answer {
    struct Body: Encodable { var server: String?; var token: String; var handle: String?; var bundleId: String?; var environment: String }
    struct Reply: Decodable { var handle: String?; var waiting: String? }
    let reply = try JSONDecoder().decode(Reply.self, from: try await Self.post(url, "register", Body(server: handle == nil ? nil : server, token: token, handle: handle, bundleId: bundleId, environment: environment), session))
    if let handle = reply.handle { return .handle(handle) }
    if let waiting = reply.waiting { return .waiting(waiting) }
    throw API.Failure(status: 0, message: "The push relay didn't take this phone")
  }

  func confirm(_ code: PushCode, token: String, session: URLSession) async throws -> String {
    struct Reply: Decodable { var handle: String }
    return try JSONDecoder().decode(Reply.self, from: try await Self.post(url, "confirm", ["waiting": code.waiting, "code": code.code, "token": token, "server": server], session)).handle
  }

  static func post<B: Encodable>(_ url: String, _ action: String, _ body: B, _ session: URLSession) async throws -> Data {
    guard let address = URL(string: "\(url)/push/\(action)"), address.scheme == "https" else { throw API.Failure(status: 0, message: "The push relay's address isn't secure") }
    var request = URLRequest(url: address, timeoutInterval: 20)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(body)
    let (data, response) = try await session.data(for: request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    guard status == 200 else { throw API.Failure(status: status, message: "The push relay didn't take this phone") }
    return data
  }
}

/** A code the relay sent this phone through Apple. Any that got here proves it's this phone, for an hour. */
struct PushCode: Equatable {
  var waiting: String
  var code: String
  var at = Date()
  var fresh: Bool { at.timeIntervalSinceNow > -50 * 60 }
}

/** This phone's place at the relay, kept between launches: the hub it's for, and the handle that hub uses. */
struct PushSignUp: Codable, Equatable {
  var url: String
  var server: String
  var token: String
  var handle: String

  @MainActor static var saved: PushSignUp? {
    get { read("wisp.push.relay") }
    set { write(newValue, "wisp.push.relay") }
  }
  /** the ones the relay still has to be told to forget: signing out may have happened offline */
  @MainActor static var leaving: [PushSignUp] {
    get { read("wisp.push.relay.leaving") ?? [] }
    set { write(newValue.isEmpty ? nil : Array(newValue.suffix(20)), "wisp.push.relay.leaving") }
  }

  /** Have the relay forget it, whatever the hub does. Kept until the relay has heard. */
  @MainActor func leave(session: URLSession) {
    Self.leaving.append(self)
    Task { await Self.tellRelay(session: session) }
  }

  @MainActor static func tellRelay(session: URLSession) async {
    for gone in leaving {
      guard (try? await PushRelay.post(gone.url, "forget", ["handle": gone.handle, "token": gone.token], session)) != nil else { continue }
      leaving.removeAll { $0 == gone }
    }
  }

  @MainActor private static func read<T: Decodable>(_ key: String) -> T? {
    WispPreferences.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
  }
  @MainActor private static func write<T: Encodable>(_ value: T?, _ key: String) {
    WispPreferences.standard.set(value.flatMap { try? JSONEncoder().encode($0) }, forKey: key)
  }
}

extension Store {
  /** After sign-in: if you already allowed notifications, make sure the hub has this phone. */
  func setUpPush() async {
    let gen = session
    await loadPushStatus()
    guard gen == session else { return }
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    guard gen == session else { return }
    notificationStatus = settings.authorizationStatus
    await PushSignUp.tellRelay(session: api?.session ?? .shared)
    guard gen == session else { return }
    if settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional {
      retryPushRegistration()
    } else if settings.authorizationStatus == .denied {
      await stopPush()
    }
  }

  /** Whether the hub can notify this phone, and who it is at the relay when it goes through that. */
  func loadPushStatus() async {
    struct Status: Decodable { var available: Bool; var problem: String?; var relay: PushRelay? }
    let gen = session
    let status: Status? = try? await fetch { try await $0.get("/api/me/push", ["relay": "1"]) }
    guard gen == session else { return }
    // a hub on another relay needs an app built for that one
    let ours = status?.relay == nil || status?.relay?.url == pushRelayHome
    pushAvailable = (status?.available ?? false) && ours
    pushProblem = status?.problem
    pushRelay = ours ? status?.relay : nil
  }

  /** Notifications were turned off in iPhone settings: nothing should be sent through the relay for nobody to see. */
  func stopPush() async {
    guard PushSignUp.saved != nil else { return }
    leavePushRelay(session: api?.session ?? .shared)
    _ = try? await fetch { try await $0.delete("/api/me/push") }
  }

  /**
   * Ask once, at a moment it makes sense: right after you've asked an agent for something, so
   * you hear back when it answers. Never at launch. A short explanation comes first (Turn on / Not now);
   * the system prompt only follows "Turn on". Shown once.
   */
  func askForNotificationsIfDue() {
    guard pushAvailable, notificationStatus == .notDetermined, !WispPreferences.standard.bool(forKey: "wisp.askedPush") else { return }
    WispPreferences.standard.set(true, forKey: "wisp.askedPush")
    showNotificationPrimer = true
  }

  /** The system prompt (the first time), then registration. */
  @discardableResult
  func enableNotifications() async -> Bool {
    let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound])) ?? false
    notificationStatus = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    if granted { UIApplication.shared.registerForRemoteNotifications() }
    return granted
  }

  func pushRegistrationFailed(_ error: Error) {
    pushRegistrationError = "Couldn't register this phone"
    Logger(subsystem: "ai.bubbleai.ios", category: "push").error("[Bubble AI] couldn't register for push: \(error.localizedDescription)")
  }

  func retryPushRegistration() {
    UIApplication.shared.registerForRemoteNotifications()
    if let pushToken { pushTokenReceived(pushToken) }
  }

  func pushTokenReceived(_ hex: String, retryDelay: Duration = .seconds(2)) {
    pushToken = hex
    WispPreferences.standard.set(hex, forKey: AppleLocation.pushTokenKey)
    pushUploadTask?.cancel()
    guard api != nil else { return }
    let gen = session
    pushUploadTask = Task {
      for attempt in 0...1 {
        guard !Task.isCancelled, gen == session else { return }
        do {
          try await uploadPushToken(hex)
          guard !Task.isCancelled, gen == session else { return }
          pushRegistrationError = nil
          return
        } catch {
          guard !Task.isCancelled, gen == session else { return }
          pushRegistrationFailed(error)
          if attempt == 0 {
            do { try await Task.sleep(for: retryDelay) } catch { return }
          }
        }
      }
    }
  }

  static var pushEnvironment: String {
    #if DEBUG
      "sandbox" // development builds get tokens from APNs' sandbox
    #else
      "production"
    #endif
  }

  func uploadPushToken(_ hex: String) async throws {
    // a hub that can't notify phones has no use for the token
    guard pushAvailable else { return }
    let bundle = Bundle.main.bundleIdentifier
    guard let relay = pushRelay else {
      struct Body: Encodable { var token: String; var bundleId: String?; var environment: String }
      try await fetch { try await $0.post("/api/me/push", Body(token: hex, bundleId: bundle, environment: Self.pushEnvironment)) }
      return
    }
    let last = PushSignUp.saved.flatMap { $0.url == relay.url && $0.server == relay.server && $0.token == hex ? $0.handle : nil }
    if last == nil, let code = pushCode, code.fresh, try await usePushCode(code, relay: relay, token: hex) { return }
    // one is on its way: asking for more would only use up how often we may
    if last == nil, let pushAsked, pushAsked.timeIntervalSinceNow > -60 { return }
    let gen = session
    let answer = try await relay.register(token: hex, handle: last, bundleId: bundle, environment: Self.pushEnvironment, session: api?.session ?? .shared)
    guard gen == session else { return }
    switch answer {
    case .handle(let handle): try await givePushHandle(handle, relay: relay, token: hex)
    case .waiting:
      if last != nil { PushSignUp.saved = nil } // the relay didn't know that handle any more
      let asked = Date()
      pushAsked = asked
      // Apple can be quicker than the relay's answer
      if let code = pushCode, code.fresh, try await usePushCode(code, relay: relay, token: hex) { return }
      expectPushCode(asked)
    }
  }

  /** A code from the relay, brought by Apple as a silent push. Answering with one is what lets the hub notify this phone. */
  func pushCodeReceived(_ code: PushCode) async -> Bool {
    pushCode = code
    // only when this phone wants to sign up; otherwise it's kept in case it does
    guard pushAvailable, let relay = pushRelay, let pushToken, pushAsked != nil else { return false }
    do {
      guard try await usePushCode(code, relay: relay, token: pushToken) else { return false }
      pushRegistrationError = nil
      return true
    } catch {
      pushRegistrationFailed(error)
      return false
    }
  }

  /** False when the relay doesn't take this code, so another is needed. */
  private func usePushCode(_ code: PushCode, relay: PushRelay, token: String) async throws -> Bool {
    pushCode = nil
    let gen = session
    let http = api?.session ?? .shared
    let handle: String
    do { handle = try await relay.confirm(code, token: token, session: http) } catch let error as API.Failure where error.status == 404 {
      // the code is spent, or the relay no longer knows the hub, which then has a new name there
      if gen == session { await loadPushStatus() }
      return false
    }
    // signed out meanwhile: take it straight back
    guard gen == session else {
      PushSignUp(url: relay.url, server: relay.server, token: token, handle: handle).leave(session: http)
      return true
    }
    pushAsked = nil
    try await givePushHandle(handle, relay: relay, token: token)
    return true
  }

  private func givePushHandle(_ handle: String, relay: PushRelay, token: String) async throws {
    struct Handle: Encodable { var server: String; var handle: String }
    struct Body: Encodable { var relay: Handle; var bundleId: String?; var environment: String }
    // another hub's from before isn't wanted any more
    if let old = PushSignUp.saved, old.handle != handle { old.leave(session: api?.session ?? .shared) }
    PushSignUp.saved = PushSignUp(url: relay.url, server: relay.server, token: token, handle: handle)
    do {
      try await fetch { try await $0.post("/api/me/push", Body(relay: Handle(server: relay.server, handle: handle), bundleId: Bundle.main.bundleIdentifier, environment: Self.pushEnvironment)) }
    } catch let error as API.Failure where error.status == 409 {
      // the hub is someone else at the relay now, or has its own key: the next try goes by what it says today
      leavePushRelay(session: api?.session ?? .shared)
      await loadPushStatus()
      throw error
    }
  }

  /** Say so when the code never comes, so there's a Try again. One that comes later still counts. */
  private func expectPushCode(_ asked: Date) {
    Task {
      try? await Task.sleep(for: .seconds(60))
      if pushAsked == asked { pushRegistrationFailed(API.Failure(status: 0, message: "The push relay's code didn't arrive")) }
    }
  }

  /** Signed out: the relay forgets this phone, even when the hub can't be reached to say so. */
  func leavePushRelay(session: URLSession) {
    PushSignUp.saved?.leave(session: session)
    PushSignUp.saved = nil
  }

  /** The app icon's badge: unread messages, the same count the hub puts on pushes. */
  func updateBadge() {
    UNUserNotificationCenter.current().setBadgeCount(phase == .ready ? unreadTotal : 0)
  }
}

enum PushPreference {
  nonisolated static func key(category: String?, kind: String?, hasThread: Bool) -> String {
    if let category {
      switch category {
      case "approval": return "approvals"
      case "help": return "help"
      case "reply": return "replies"
      default: return "dms"
      }
    }
    switch kind {
    case "approval": return "approvals"
    case "computer": return "help"
    case "task": return "tasks"
    default: return hasThread ? "replies" : "dms"
    }
  }
}
