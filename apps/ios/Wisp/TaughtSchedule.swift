import Foundation

// When a task runs, and what a person looks over before it runs on its own: apps/web/src/taught/
// scheduleChoice.ts, ScheduleDialog.tsx's decisions and core's scheduleReview (taught-view.ts).
// No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/**
 * The choices the page offers: every day, every weekday, each week on a day, each month on a date, at a
 * time. A schedule those can't say (one an agent typed) is `other`: shown in words and kept as it is
 * until they pick something else.
 */
struct TaughtWhen: Equatable, Sendable {
  enum Every: Sendable { case day, weekday, week, month, other }
  var every: Every
  var hour = 8
  var minute = 0
  /** each week: 0 is Sunday */
  var day = 1
  /** each month */
  var date = 1
  /** `other`: the schedule as it was */
  var cron = ""
}

/** What someone reads before a task runs on its own. */
struct TaughtReview: Equatable, Sendable {
  /** the apps, sites and connected services it opens, and the sign-ins it uses */
  var opens: [String]
  /** what it sends, buys, deletes or changes for good */
  var changes: [String]
  /** "Every Monday at 9am (London time)" */
  var when: String
  /** when it stops to ask */
  var asks: [String]
  /** ways round the screen it takes when a connected app has them, each with its step's number */
  var faster: [String]
  /** what it hands over at the end, or "" */
  var atEnd: String
}

enum TaughtSchedule {
  static let weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

  static func ordinal(_ n: Int) -> String { "\(n)\(n % 10 == 1 && n != 11 ? "st" : n % 10 == 2 && n != 12 ? "nd" : n % 10 == 3 && n != 13 ? "rd" : "th")" }

  private static let onWeekdays = Pattern(#"^([0-9]{1,2}) ([0-9]{1,2}) \* \* 1-5$"#)
  private static let simple = Pattern(#"^([0-9]+) ([0-9]+) (\*|[0-9]+) \* (\*|[0-9])$"#)

  static func read(_ cron: String) -> TaughtWhen {
    let text = cron.trimmed
    let other = TaughtWhen(every: .other, cron: cron)
    var out = TaughtWhen(every: .day)
    if let g = onWeekdays.groups(text) {
      out.every = .weekday; out.minute = Int(g[1]!)!; out.hour = Int(g[2]!)!
    } else {
      guard let g = simple.groups(text), let minute = Int(g[1]!), let hour = Int(g[2]!), g[3] == "*" || g[4] == "*" else { return other }
      out.minute = minute; out.hour = hour
      if g[3] != "*" {
        guard let date = Int(g[3]!) else { return other }
        out.every = .month; out.date = date
      } else if g[4] != "*" {
        out.every = .week; out.day = Int(g[4]!)! % 7
      }
    }
    // out of range is nothing the choices can say
    return out.hour <= 23 && out.minute <= 59 && (out.every != .month || (1...31).contains(out.date)) ? out : other
  }

  static func write(_ c: TaughtWhen) -> String {
    switch c.every {
    case .other: c.cron
    case .weekday: "\(c.minute) \(c.hour) * * 1-5"
    case .day: "\(c.minute) \(c.hour) * * *"
    case .week: "\(c.minute) \(c.hour) * * \(c.day)"
    case .month: "\(c.minute) \(c.hour) \(c.date) * *"
    }
  }

  /**
   * The dates offered for each month: every month has them. A schedule on a later one (an agent typed it)
   * keeps its own, and says what that means.
   */
  static func dates(_ c: TaughtWhen) -> [Int] { Array(1...28) + (c.every == .month && c.date > 28 ? [c.date] : []) }
  /** Months without that date are skipped, which nobody expects of "the 31st". */
  static func skipsMonths(_ c: TaughtWhen) -> Bool { c.every == .month && c.date > 28 }

  static func label(_ c: TaughtWhen) -> String {
    switch c.every {
    case .day: "Every day"
    case .weekday: "Every weekday"
    case .week: "Every \(weekdays[c.day])"
    case .month: "\(ordinal(c.date)) of each month"
    case .other: describeCron(c.cron)
    }
  }

  /** The choice with a new how-often (`day` of the week or `date` of the month), keeping the time. */
  static func with(_ c: TaughtWhen, every: TaughtWhen.Every, day: Int = 1, date: Int = 1) -> TaughtWhen {
    var out = TaughtWhen(every: every == .other ? .day : every)
    if c.every != .other { out.hour = c.hour; out.minute = c.minute }
    if every == .week { out.day = day }
    if every == .month { out.date = date }
    return out
  }

  /** "8:00 AM", in the clock they picked. */
  static func time(_ hour: Int, _ minute: Int, clock: TaughtDates.Clock = .auto) -> String {
    let m = String(format: "%02d", minute)
    return clock == .h24 ? "\(String(format: "%02d", hour)):\(m)" : "\(hour % 12 == 0 ? 12 : hour % 12):\(m) \(hour < 12 ? "AM" : "PM")"
  }

  /** The times offered, in minutes after midnight: every half hour, and the one it has. */
  static func times(_ c: TaughtWhen) -> [Int] {
    Set((0..<48).map { $0 * 30 } + [c.every == .other ? 0 : c.hour * 60 + c.minute]).sorted()
  }

  /** "1st of each month, 8:00 AM". */
  static func words(_ cron: String, clock: TaughtDates.Clock = .auto) -> String {
    let c = read(cron)
    return c.every == .other ? describeCron(cron) : "\(label(c)), \(time(c.hour, c.minute, clock: clock))"
  }

  private static let month = Pattern("month")
  private static let week = Pattern("week")
  /** Where a new schedule starts, from what changes each time: a month's report runs on the 1st. */
  static func first(_ plan: TaskPlan) -> TaughtWhen {
    let all = ([plan.name] + plan.inputs.flatMap { [$0.label, $0.usual ?? ""] }).joined(separator: " ").lowercased()
    if month.isIn(all) { return TaughtWhen(every: .month) }
    if week.isIn(all) { return TaughtWhen(every: .week) }
    return TaughtWhen(every: .day)
  }

  static var myTimezone: String { TimeZone.current.identifier }
  /** "London time", for a schedule set in another time zone than this one. */
  static func zoneWords(_ zone: String) -> String {
    zone == "UTC" ? "UTC" : "\((zone.split(separator: "/").last.map(String.init) ?? zone).replacingOccurrences(of: "_", with: " ")) time"
  }

  // MARK: looking it over

  private static let breaks = Pattern(#"[\p{Cc}\u2028\u2029\u061c\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]+"#)
  private static let runs = Pattern(" {2,}")
  private static let blank = Pattern(#"\{\{\s*([^{}]*?)\s*\}\}"#)

  /** On one line, whatever was in it: words that came off a screen can't start a line of their own. */
  static func oneLine(_ s: String) -> String { runs.replace(in: breaks.replace(in: s, with: " "), with: " ").trimmed }

  /** A step's words with what changes each time filled in by its usual value, or named: "(Month)". */
  private static func filled(_ text: String, _ plan: TaskPlan) -> String {
    var out = oneLine(text)
    for m in blank.found(in: out).reversed() {
      guard let input = plan.inputs.first(where: { $0.key == m.group }) else { continue }
      out.replaceSubrange(m.range, with: input.usual?.trimmed.isEmpty == false ? oneLine(input.usual!) : "(\(oneLine(input.label)))")
    }
    return out
  }

  private static func site(_ url: String) -> String {
    guard let c = URLComponents(string: url), let host = c.host?.lowercased() else { return "" }
    let full = c.port.map { "\(host):\($0)" } ?? host
    return full.hasPrefix("www.") ? String(full.dropFirst(4)) : full
  }

  /** Each once, whatever its capitals: where it first came, as it was last written. */
  private static func once(_ list: [String]) -> [String] {
    var order: [String] = [], words: [String: String] = [:]
    for x in list where !x.isEmpty {
      let key = x.lowercased()
      if words[key] == nil { order.append(key) }
      words[key] = x
    }
    return order.compactMap { words[$0] }
  }

  static func review(_ plan: TaskPlan, cron: String, timezone: String) -> TaughtReview {
    var opens = plan.needs.map(oneLine)
    for s in plan.steps { opens += [oneLine(s.on?.app ?? ""), s.on?.url.map(site) ?? ""] }
    opens += plan.logins.map { "The \(oneLine($0)) sign-in" }
    let finals = plan.steps.filter { $0.final == true }.map { filled($0.say, plan) }
    let stops = plan.steps.filter { $0.final != true && $0.otherwise == "ask" }
    let whenStuck = stops.isEmpty ? [] : stops.count == plan.steps.count - finals.count ? ["When a step doesn't work"] : stops.map { "If this doesn't work: \(filled($0.say, plan))" }
    return TaughtReview(
      opens: once(opens),
      changes: finals,
      when: "\(describeCron(cron)) (\(zoneWords(timezone)))",
      asks: finals.map { "Before: \($0)" } + whenStuck,
      faster: plan.steps.enumerated().compactMap { n, s in s.instead?.trimmed.isEmpty == false ? "Step \(n + 1): \(filled(s.instead!, plan))" : nil },
      atEnd: filled(plan.result, plan).trimmed)
  }

  /** "Safari and Numbers", "A, B and C". */
  static func andList(_ list: [String]) -> String { list.count < 2 ? (list.first ?? "") : "\(list.dropLast().joined(separator: ", ")) and \(list.last!)" }

  /** What changes each time and has no usual value: it's asked for when turning it on. */
  static func missing(_ plan: TaskPlan) -> [PlanInput] { plan.inputs.filter { $0.usual?.trimmed.isEmpty != false } }

  /** Would pressing the button change anything: it's off, older, or set differently. */
  static func differs(_ task: TaughtTask, _ draft: TaskPlan?, _ plan: TaskPlan, cron: String, timezone: String, values: [String: String]) -> Bool {
    guard let now = task.schedule, now.enabled else { return true }
    return TaughtStatus.olderRuns(task, draft) || cron != now.schedule || timezone != now.timezone
      || missing(plan).contains { (values[$0.key] ?? "").trimmed != (now.inputs?[$0.key] ?? "") }
  }

  /** Can it be turned on now? */
  static func ready(_ task: TaughtTask, _ plan: TaskPlan, values: [String: String]) -> Bool {
    TaughtStatus.scheduleBlock(task, plan) == nil && missing(plan).allSatisfy { values[$0.key]?.trimmed.isEmpty == false }
  }

  /** What's sent with it: only what had to be given. */
  static func given(_ plan: TaskPlan, values: [String: String]) -> [String: String] {
    Dictionary(missing(plan).map { ($0.key, (values[$0.key] ?? "").trimmed) }, uniquingKeysWith: { a, _ in a })
  }
}
