import Foundation

/** The widgets' own fetch, and the moments a timeline draws. */
enum WidgetTimelines {
  /**
   * Ask the hub (with the widget's own token), then plan from what's cached. A hub that can't be
   * reached leaves the last snapshot in place, which the plan marks stale in time.
   */
  static func plan(store: WidgetStore = WidgetStore(), keychain: WidgetKeychain = WidgetKeychain(), now: Date = .now,
    client: @Sendable (WidgetCredential) -> WidgetClient = { WidgetClient(credential: $0) }) async -> WidgetPlan {
    var offline = false
    if let credential = keychain.load() {
      do {
        _ = try await client(credential).refresh(into: store, now: now)
      } catch WidgetClient.Failure.signedOut {
        // this token is dead (signed out, or replaced): the app makes another when it's next opened
        if keychain.load() == credential { keychain.clear(); store.clear() }
      } catch { offline = true }
    }
    return WidgetPlanner.plan(signedIn: keychain.load() != nil, cache: store.load(), offline: offline, now: now)
  }

  /**
   * The plan's moments, plus one a minute while an agent is on something, so "4 min" stays true
   * between reloads. Each extra moment keeps the planner's state at that time.
   */
  static func moments(_ plan: WidgetPlan, ticking: Bool, now: Date = .now) -> [WidgetMoment] {
    guard ticking, let end = plan.reloadAt, plan.moments.first.map({ $0.state == .current || $0.state == .stale }) == true else { return plan.moments }
    var all = plan.moments
    for minute in 1...60 {
      let date = now.addingTimeInterval(Double(minute) * 60)
      guard date < end, var moment = plan.moments.last(where: { $0.date <= date }) else { break }
      moment.date = date
      if !all.contains(where: { $0.date == date }) { all.append(moment) }
    }
    return all.sorted { $0.date < $1.date }
  }
}
