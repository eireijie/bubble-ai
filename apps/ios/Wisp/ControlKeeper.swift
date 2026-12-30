import Foundation

// Control of an agent's computer, for every view of the app that shows one: when a view that closes gives
// it back (the web's computer/control.ts). The server says who has it. A view gives back only what it took,
// and never while another view here still shows you in control of that screen: that one gives it back later.
// What you took on another device isn't touched. No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** One screen: the computer's, or on the shared computer the one of that agent. */
struct ScreenId: Hashable, Sendable {
  var computerId: String
  var agentId: String? = nil
}

/** What the server is told about control (POST /api/computers/:id/control). */
struct ControlAsk: Encodable, Equatable {
  var take: Bool
  /** where each agent has a screen of its own, whose is taken. Not when it goes back: an agent that has left that computer would have it refused. */
  var agent: String? = nil
  /** what an agent that asked for a hand hears instead of "Done, the computer is yours again.": only pressing Hand back says it's done */
  var note: String? = nil
  /** you're still using it: that keeps what you have, and never takes back what you handed back or what ran out */
  var still: Bool? = nil
  /** its view closed: the server keeps it for you while you have it open on another device */
  var left: Bool? = nil

  init(take: Bool, agent: String? = nil, note: String? = nil) { self.take = take; self.agent = take ? agent : nil; self.note = note }

  init(_ screen: ScreenId, take: Bool, how: ControlKeeper.How) {
    self.init(take: take, agent: screen.agentId, note: take || how == .pressed ? nil : "The computer is yours again.")
    if take, how == .using { still = true }
    if !take, how == .closed { left = true }
  }
}

@MainActor
final class ControlKeeper {
  /**
   * `closed`: it goes back because its view closed, or the app was left. `over`: what it was taken for is done, and its
   * view stays open. Neither is pressing Hand back. `using`: nothing is taken, you're still at it.
   */
  enum How: Sendable { case pressed, using, over, closed }

  /**
   * Whether control reaches a screen (the server's `holds`): `agentId`'s own, or with none the computer's. `screen`: the
   * one that was taken; none is the whole computer, every agent's screen with it, unless that was only to sign an app in.
   */
  nonisolated static func holds(ownScreens: Bool, screen: String?, signin: Bool, agentId: String?) -> Bool {
    if !ownScreens { return true }
    if let screen { return screen == agentId }
    return agentId == nil || !signin
  }

  /** How long a closed view waits before it gives control back: a view built in its place keeps it. */
  static let grace = 0.6
  /** The app out of sight this long lets go. */
  static let unseen = 5.0
  /** How often the server hears that you're still using it: typing on the screen itself doesn't say so. */
  static let usedEvery = 15.0

  private let request: (ScreenId, _ take: Bool, How) async throws -> Void
  private let mine: (ScreenId) -> Bool
  private let now: () -> Double
  /** Run something a little later; answers how to call it off. */
  private let later: (_ seconds: Double, _ what: @escaping @MainActor () -> Void) -> () -> Void
  private var views: [View] = []
  private var stopAway: (() -> Void)?
  /** what's on its way back because its view closed or the app was left: the app waits for it before it sleeps */
  private(set) var returning: [Task<Void, Never>] = []
  /** control no view gives back yet, by computer: the next view that shows it does. `had`: the server has said it's yours */
  private var owed: [String: (screen: ScreenId, had: Bool)] = [:]

  init(request: @escaping (ScreenId, Bool, How) async throws -> Void, mine: @escaping (ScreenId) -> Bool,
       now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
       later: @escaping (Double, @escaping @MainActor () -> Void) -> () -> Void = ControlKeeper.timer) {
    self.request = request; self.mine = mine; self.now = now; self.later = later
  }

  nonisolated static func timer(_ seconds: Double, _ what: @escaping @MainActor () -> Void) -> () -> Void {
    let t = Task { @MainActor in
      try? await Task.sleep(for: .seconds(seconds))
      if !Task.isCancelled { what() }
    }
    return { t.cancel() }
  }

  /** One view of one screen, from when it shows until it closes. */
  @MainActor
  final class View {
    let screen: ScreenId
    /** this view took control, so it's the one that gives it back */
    fileprivate(set) var took = false
    fileprivate var had = false
    fileprivate var left = false
    fileprivate var usedAt = -Double.infinity
    fileprivate var stopWaiting: (() -> Void)?
    /** the last word that you're using it, and whether it's on its way back: that word mustn't take it again */
    private var saying: Task<Void, Never>?
    private var giving = false
    private unowned let keeper: ControlKeeper

    fileprivate init(_ screen: ScreenId, _ keeper: ControlKeeper) { self.screen = screen; self.keeper = keeper; had = keeper.mine(screen) }

    func take() async throws {
      let before = keeper.lettingGo
      try await keeper.request(screen, true, .pressed)
      took = true
      had = keeper.mine(screen)
      usedAt = keeper.now()
      // it closed, or the app was left for good, while the answer was on its way
      if left || keeper.lettingGo != before { keeper.settle(self) }
    }

    /** They pressed Hand back. */
    func handBack() async throws { try await give(.pressed) }

    /** What it was taken for is over (a task was shown), and nobody pressed Hand back. */
    func giveBack() async throws { try await give(.over) }

    private func give(_ how: How) async throws {
      giving = true
      defer { giving = false }
      await saying?.value
      try await keeper.request(screen, false, how)
      took = false
      had = keeper.mine(screen)
    }

    /** You're doing something on it: the server hears now and then. */
    func used() {
      guard !giving, keeper.mine(screen), keeper.now() - usedAt >= ControlKeeper.usedEvery else { return }
      usedAt = keeper.now()
      let (k, s) = (keeper, screen)
      saying = Task { try? await k.request(s, true, .using) }
    }

    func leave() {
      guard !left else { return }
      left = true
      keeper.views.removeAll { $0 === self }
      guard took, keeper.mine(screen) else { return }
      // the app is out of sight: nothing is built in its place, and the app may sleep before the wait is over
      if keeper.away { return keeper.settle(self) }
      stopWaiting = keeper.later(ControlKeeper.grace) { self.keeper.settle(self) }
    }
  }

  func join(_ screen: ScreenId) -> View {
    let v = View(screen, self)
    views.append(v)
    adopt(v)
    return v
  }

  /** The server gave you control to sign an agent's app in: the page you do that on gives it back. */
  func signingIn(_ screen: ScreenId) { owed[screen.computerId] = (screen, mine(screen)) }

  private func adopt(_ v: View) {
    guard owed[v.screen.computerId] != nil, mine(v.screen) else { return }
    owed[v.screen.computerId] = nil
    v.took = true
  }

  /** Who has control changed: a view that lost it no longer gives it back. */
  func refresh() {
    for (id, o) in owed {
      let has = mine(o.screen)
      owed[id] = o.had && !has ? nil : (o.screen, has)
    }
    for v in views {
      let has = mine(v.screen)
      if v.had, !has { v.took = false }
      v.had = has
      adopt(v)
    }
  }

  private var away = false
  /** counts the times the app was left for good, for a take that was still on its way then */
  private var lettingGo = 0

  /** The app was put away, or is back. Away for a while, what its views took goes back. */
  func seen(_ on: Bool) {
    away = !on
    stopAway?()
    stopAway = nil
    if !on { stopAway = later(Self.unseen) { self.letGo() } }
  }

  private func letGo() {
    stopAway = nil
    lettingGo += 1
    for v in views where v.took { settle(v) }
  }

  /** Its view is gone: another one that shows you in control has it to give back, or it goes back now. */
  private func settle(_ v: View) {
    v.stopWaiting?()
    v.stopWaiting = nil
    v.took = false
    guard mine(v.screen) else { return }
    if !away, let heir = heir(of: v) { heir.took = true; return }
    let (ask, screen) = (request, v.screen)
    let t = Task {
      try? await ask(screen, false, .closed)
      // still yours: the server keeps it while you have it open on another device, or couldn't be reached. The view that
      // shows it, this one or the next, tries again when it closes
      guard self.mine(screen) else { return }
      if !v.left { v.took = true } else if let heir = self.heir(of: v) { heir.took = true } else { self.owed[screen.computerId] = (screen, true) }
    }
    returning.append(t)
    Task { await t.value; self.returning.removeAll { $0 == t } }
  }

  /** Another view of that computer that shows you in control: the whole of one is had on every screen of it. */
  private func heir(of v: View) -> View? { views.first { $0 !== v && $0.screen.computerId == v.screen.computerId && mine($0.screen) } }
}
