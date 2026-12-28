import SwiftUI

/**
 * One AI your agents run on, as Usage shows it (GET /api/usage/plans, PlanUse in
 * packages/core/src/models.ts): a subscription, a key, or a model on your own computer.
 */
struct PlanUse: Decodable, Equatable, Identifiable {
  struct AgentTokens: Decodable, Equatable { var agentId: String; var tokens: Int }
  var id: String
  /** "plan", "key" or "local" */
  var kind: String
  /** whose AI it is; nil for an app's own sign-in where that isn't known */
  var provider: String?
  /** the app, for an app's own sign-in; nil for a connection */
  var harness: String?
  var name: String
  var detail: String?
  var windows: [PlanUsage.Window]
  /** its app says how much is left after each message */
  var reports: Bool
  var capturedAt: String?
  var tokens: Int
  var agents: [AgentTokens]
}

/** The words on a plan card and on Explore's Usage row, kept apart from the views so they're tested. */
enum PlanWords {
  /** under this share left, the bar and number turn amber */
  static let low = 30

  static func left(_ w: PlanUsage.Window) -> Int { max(0, min(100, Int(((1 - w.usedFraction) * 100).rounded()))) }

  /** As the desktop names them (windowName in apps/web/src/models.ts), whatever their case. */
  static func window(_ name: String) -> String {
    func has(_ pattern: String) -> Bool { name.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
    if has("^weekly .+$") { return "This week, \(name.dropFirst("weekly ".count))" }
    if has("^extra usage$") { return "Extra usage" }
    // "7-day", "30-day": not today's
    if has("^(?!1-)\\d+-day$") { return "\(name) window" }
    if has("week") { return "This week" }
    if has("day|daily") { return "Today" }
    if has("month") { return "This month" }
    return has("window") ? name : "\(name) window"
  }

  /** "Resets at 1:40 AM" today, "Resets Mon 9:00 AM" within the week, "Resets Nov 3" later; nil with no time. */
  static func reset(_ iso: String?, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current) -> String? {
    guard let iso, let at = Wire.date(iso) else { return nil }
    var style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
    if calendar.isDate(at, inSameDayAs: now) { return "Resets at \(at.formatted(style.hour().minute()))" }
    if at.timeIntervalSince(now) < 6 * 86_400 {
      let day = at.formatted(style.weekday(.abbreviated))
      return "Resets \(day) \(at.formatted(style.hour().minute()))"
    }
    style = style.month(.abbreviated).day()
    return "Resets \(at.formatted(style))"
  }

  /** What a card says when there's no window to draw. */
  static func noWindows(_ p: PlanUse) -> String {
    switch p.kind {
    case "local": "Free, no limit"
    case "key": "Paid by use"
    default: p.reports ? "Shows after its next message" : "\(p.name) doesn't say how much is left"
    }
  }

  /** "Claude 26% left": the subscription window closest to running out; nil when none says. */
  static func tightest(_ plans: [PlanUse]) -> String? {
    var best: (name: String, left: Int)?
    for p in plans where p.kind == "plan" {
      for w in p.windows where best == nil || left(w) < best!.left { best = (p.name, left(w)) }
    }
    return best.map { "\($0.name) \($0.left)% left" }
  }
}

extension Store {
  /** What's left on each AI your agents run on. A hub from before this has none (404): no cards, no error. */
  func fetchPlans(range: String) async throws -> [PlanUse] {
    struct R: Decodable { var plans: [PlanUse] }
    do {
      let r: R = try await fetch { try await $0.get("/api/usage/plans", ["range": range]) }
      return r.plans
    } catch let e as API.Failure where e.status == 404 {
      return []
    }
  }
}

/** One AI: its logo and name, what's left of each window, and who used it. */
struct PlanCard: View {
  @Environment(Store.self) private var store
  var plan: PlanUse
  var now: Date

  private static let amberBar = Color(light: 0xC47300, dark: 0xFFB84D)
  private static let amberText = Color(light: 0x8F5200, dark: 0xFFC46B)

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 12) {
        PlanLogo(plan: plan)
        Text(plan.name).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1).layoutPriority(1)
        if let detail = plan.detail { Text(detail).font(.system(size: 14)).foregroundStyle(Palette.faint).lineLimit(1) }
        Spacer(minLength: 0)
      }
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isHeader)
      if plan.windows.isEmpty {
        Text(PlanWords.noWindows(plan)).font(.system(size: 15)).foregroundStyle(Palette.muted)
      } else {
        ForEach(Array(plan.windows.enumerated()), id: \.offset) { _, w in window(w) }
      }
      // an agent this phone doesn't know (deleted, or not shared with you) is left out
      let used = plan.agents.compactMap { use in store.agent(use.agentId).map { (agent: $0, tokens: use.tokens) } }
      if !used.isEmpty {
        FlowLayout(spacing: 18, lineSpacing: 8) {
          ForEach(used, id: \.agent.id) { use in
            HStack(spacing: 7) {
              // a still face: at this size the working look is three specks
              AgentFace(agent: use.agent, size: 20)
              Text(use.agent.name).foregroundStyle(Palette.muted)
              Text(UsageFormat.compact(use.tokens)).foregroundStyle(Palette.text).monospacedDigit()
            }
            .font(.system(size: 14))
            .accessibilityElement(children: .combine)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 16).padding(.vertical, 14)
    .background(Kit.card, in: RoundedRectangle(cornerRadius: Kit.radius, style: .continuous))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("usage-plan")
  }

  private func window(_ w: PlanUsage.Window) -> some View {
    let left = PlanWords.left(w)
    let low = left < PlanWords.low
    return VStack(alignment: .leading, spacing: 7) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(PlanWords.window(w.window)).foregroundStyle(Palette.text)
        Spacer(minLength: 0)
        Text("\(left)% left").fontWeight(.semibold).foregroundStyle(low ? Self.amberText : Palette.text).monospacedDigit()
      }
      .font(.system(size: 15))
      GeometryReader { g in
        ZStack(alignment: .leading) {
          Capsule().fill(Palette.hairline)
          Capsule().fill(low ? Self.amberBar : Palette.accent).frame(width: g.size.width * Double(left) / 100)
        }
      }
      .frame(height: 6)
      .accessibilityHidden(true)
      if let reset = PlanWords.reset(w.resetsAt, now: now) {
        Text(reset).font(.system(size: 13)).foregroundStyle(Palette.faint)
      }
    }
    .accessibilityElement(children: .combine)
  }
}

/** The provider's mark, bare, as the cards draw it; a plain line icon for a model on your own computer. */
private struct PlanLogo: View {
  var plan: PlanUse

  private var asset: String? {
    guard plan.kind != "local" else { return nil }
    // ChatGPT's own mark, not Codex's (BrandLogo draws the harness for both)
    if plan.provider == "openai" { return "logo-openai" }
    if plan.provider == "openrouter" { return "logo-openrouter" }
    return (plan.provider ?? plan.harness).flatMap(BrandLogo.asset)
  }

  var body: some View {
    Group {
      if let asset {
        Image(asset).resizable().scaledToFit().foregroundStyle(Palette.text)
      } else {
        Image(systemName: plan.kind == "local" ? "desktopcomputer" : "cpu").font(.system(size: 17)).foregroundStyle(Kit.icon)
      }
    }
    .frame(width: 20, height: 20)
    .accessibilityHidden(true)
  }
}
