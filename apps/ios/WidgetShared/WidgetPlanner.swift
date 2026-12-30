import Foundation

/** What a widget should be showing at one moment. */
struct WidgetMoment: Equatable, Sendable {
  enum State: Equatable, Sendable {
    case signedOut
    /** signed in, nothing fetched yet */
    case noData
    case current
    /** the hub hasn't answered for a while: what's shown may be out of date */
    case stale
  }
  var date: Date
  var state: State
  /** custom widgets past their own `staleAfter` */
  var staleWidgets: Set<String> = []
  /** countdowns that have reached their time */
  var finishedCountdowns: Set<String> = []
}

struct WidgetPlan: Equatable, Sendable {
  var moments: [WidgetMoment]
  /** when to ask the hub again; nil waits for the app to say (signed out) */
  var reloadAt: Date?
}

/**
 * The timeline a widget provider hands WidgetKit, as pure functions of what's cached. iOS gives a
 * widget a few dozen reloads a day, so it asks more often only while something is going on; the app
 * and pushes reload it sooner.
 */
enum WidgetPlanner {
  static let staleAfter: TimeInterval = 30 * 60
  static let busyEvery: TimeInterval = 15 * 60
  static let quietEvery: TimeInterval = 30 * 60
  static let offlineEvery: TimeInterval = 15 * 60
  /** how far ahead to plan changes that need no new data */
  static let horizon: TimeInterval = 24 * 3600

  static func plan(signedIn: Bool, cache: WidgetCache?, offline: Bool = false, now: Date = .now) -> WidgetPlan {
    guard signedIn else { return WidgetPlan(moments: [WidgetMoment(date: now, state: .signedOut)], reloadAt: nil) }
    guard let cache, let snapshot = cache.snapshot else {
      return WidgetPlan(moments: [WidgetMoment(date: now, state: .noData)], reloadAt: now + offlineEvery)
    }
    let goesStale = cache.fetchedAt + staleAfter
    let end = now + horizon
    var changes: Set<Date> = [now, goesStale]
    for w in snapshot.widgets { changes.formUnion([w.staleDate, w.untilDate].compactMap { $0 }) }
    let moments = changes.filter { $0 >= now && $0 <= end }.sorted().map { date in
      WidgetMoment(
        date: date,
        state: date >= goesStale ? .stale : .current,
        staleWidgets: Set(snapshot.widgets.filter { $0.staleDate.map { $0 <= date } ?? false }.map(\.id)),
        finishedCountdowns: Set(snapshot.widgets.filter { $0.untilDate.map { $0 <= date } ?? false }.map(\.id)))
    }
    let busy = snapshot.counts.working > 0 || snapshot.counts.needsYou > 0
    return WidgetPlan(moments: moments, reloadAt: now + (offline ? offlineEvery : busy ? busyEvery : quietEvery))
  }
}
