import Foundation

// A recorded step in plain words, and days as a person says them: apps/web/src/taught/stepWords.ts and
// dateWords.ts. No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** A recorded step in plain words, short enough for one line: "Click Export CSV". The Mac app's bar says the same. */
enum TaughtWords {
  private static let keys: [String: (mac: String, other: String)] = [
    "cmd": ("⌘", "Win"), "ctrl": ("⌃", "Ctrl"), "alt": ("⌥", "Alt"), "shift": ("⇧", "Shift"), "enter": ("Return", "Enter"), "tab": ("Tab", "Tab"), "escape": ("Esc", "Esc"), "space": ("Space", "Space"),
    "backspace": ("⌫", "Backspace"), "delete": ("⌦", "Delete"), "up": ("↑", "Up"), "down": ("↓", "Down"), "left": ("←", "Left"), "right": ("→", "Right"), "home": ("Home", "Home"), "end": ("End", "End"),
    "pageup": ("Page Up", "Page Up"), "pagedown": ("Page Down", "Page Down"),
  ]

  /** "cmd+shift+s" as its person reads it: ⇧⌘S on a Mac, Ctrl+Shift+S elsewhere. */
  static func keys(_ combination: String, mac: Bool) -> String {
    var parts = combination.lowercased().split(separator: "+").map(String.init)
    let key = parts.popLast() ?? ""
    func word(_ k: String) -> String { keys[k].map { mac ? $0.mac : $0.other } ?? k.prefix(1).uppercased() + k.dropFirst() }
    return (["ctrl", "alt", "shift", "cmd"].filter { parts.contains($0) }.map(word) + [key.isEmpty ? "+" : word(key)]).joined(separator: mac ? "" : "+")
  }

  private static func cut(_ s: String, _ max: Int) -> String {
    if s.unicodeScalars.count <= max { return s }
    var out = String(String.UnicodeScalarView(s.unicodeScalars.prefix(max - 1)))
    while out.last?.isWhitespace == true { out.removeLast() }
    return out + "…"
  }
  private static func line(_ s: String?, _ max: Int) -> String { cut((s ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " "), max) }
  private static func an(_ word: String) -> String { "\("aeiou".contains(word.lowercased().prefix(1)) ? "an" : "a") \(word)" }

  /** What it was done to: its name, else what kind of thing it is. */
  private static func thing(_ t: TaughtTarget?) -> String {
    let name = line(t?.name, 60)
    if !name.isEmpty { return name }
    let role = line(t?.role, 40).lowercased()
    return role.isEmpty ? "" : an(role)
  }

  private static let scheme = Pattern(#"^https?://(www\.)?"#, .caseInsensitive)
  private static let web = Pattern("^https?:", .caseInsensitive)
  /** "till.maplestreet.example/reports", without what a page's address starts with. */
  private static func site(_ url: String) -> String {
    var bare = scheme.replace(in: url, with: "")
    if bare.hasSuffix("/") { bare.removeLast() }
    return line(bare, 60)
  }

  private static func or(_ a: String, _ b: @autoclosure () -> String) -> String { a.isEmpty ? b() : a }

  static func step(_ s: TaughtStep, mac: Bool = true) -> String {
    let on = thing(s.on)
    let text = line(s.text, 80)
    if s.secret == true { return on.isEmpty ? "Something private, not recorded" : "Fill in \(on), not recorded" }
    switch s.kind {
    case .click: return on.isEmpty ? "Click here" : "Click \(on)"
    case .doubleClick: return on.isEmpty ? "Double-click here" : "Double-click \(on)"
    case .rightClick: return on.isEmpty ? "Right-click here" : "Right-click \(on)"
    case .drag:
      let to = thing(s.to)
      return "Drag \(or(on, "something"))\(to.isEmpty ? "" : " to \(to)")"
    case .scroll: return "Scroll \(s.direction?.rawValue ?? "down")"
    case .fill: return text.isEmpty ? "Clear \(or(on, "the box"))" : on.isEmpty ? "Type “\(text)”" : "Type “\(text)” in \(on)"
    case .key: return "Press \(keys(s.keys ?? "", mac: mac))"
    case .open: return "Open \(web.isIn(text) ? site(s.text ?? "") : or(text, or(on, or(line(s.on?.app, 60), "it"))))"
    case .switch: return "Go to \(or(line(s.on?.app, 60), or(on, "another app")))"
    case .file: return "Use the file \(or(text, on))".trimmed
    case .say: return text.isEmpty ? "You said something" : "“\(text)”"
    case .note: return "Note: \(text)"
    }
  }

  /** Where it was done, when the words don't say so yet: "Monthly sales", else the app. */
  static func place(_ s: TaughtStep) -> String {
    if [.open, .switch, .say, .note].contains(s.kind) { return "" }
    return or(line(s.on?.window, 60), line(s.on?.app, 60))
  }
}

/** The days some words mean. */
struct TaughtDayRange: Equatable, Sendable {
  enum Unit: Sendable { case day, week, month, year }
  var from: Date
  var to: Date
  var unit: Unit
}

/**
 * Days as a person says them. "last month", "yesterday", "the 1st" and "next Monday" are kept as the
 * words they typed (the agent reads them as they are, each time it runs); this only says what they
 * mean today, so the field can answer back. Words it can't read are still theirs to use.
 */
enum TaughtDates {
  /** 24-hour or 12-hour times: the person's own setting (`prefs.clock`). */
  enum Clock: String, Sendable { case auto, h12 = "12h", h24 = "24h" }

  private static let months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
  private static let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
  /** "nov", "sept" and "november" are all November; nil when it's no month. */
  private static func monthOf(_ word: String) -> Int? { word.count < 3 ? nil : months.firstIndex { $0.hasPrefix(word) }.map { $0 + 1 } }
  private static func weekdayOf(_ word: String) -> Int? { word.count < 3 ? nil : weekdays.firstIndex { $0.hasPrefix(word) } }

  private static var calendar: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = .current
    return c
  }
  /** A month or day past the end rolls over: month 13 is January of the next year, day 0 the last of the month before. */
  private static func on(_ y: Int, _ m: Int, _ d: Int) -> Date { calendar.date(from: DateComponents(year: y, month: m, day: d))! }
  private static func parts(_ d: Date) -> (y: Int, m: Int, d: Int, weekday: Int) {
    let c = calendar.dateComponents([.year, .month, .day, .weekday], from: d)
    return (c.year!, c.month!, c.day!, c.weekday! - 1)
  }
  private static func day(_ d: Date) -> TaughtDayRange { TaughtDayRange(from: d, to: d, unit: .day) }
  private static func month(_ y: Int, _ m: Int) -> TaughtDayRange { TaughtDayRange(from: on(y, m, 1), to: on(y, m + 1, 0), unit: .month) }
  private static func shift(_ d: Date, _ days: Int) -> Date { let p = parts(d); return on(p.y, p.m, p.d + days) }
  /** A week runs Monday to Sunday. */
  private static func week(_ d: Date) -> TaughtDayRange {
    let from = shift(d, -((parts(d).weekday + 6) % 7))
    return TaughtDayRange(from: from, to: shift(from, 6), unit: .week)
  }
  /** The day of this month, or its last one when the month is shorter. */
  private static func dayOfMonth(_ y: Int, _ m: Int, _ d: Int) -> Date { on(y, m, min(d, parts(on(y, m + 1, 0)).d)) }
  /** That day, or nil when there's no such one ("Feb 30", a month that isn't). */
  private static func real(_ y: Int, _ m: Int?, _ d: Int) -> TaughtDayRange? {
    guard let m else { return nil }
    let at = on(y, m, d), p = parts(at)
    return p.m == m && p.d == d ? day(at) : nil
  }

  private static let relative = Pattern("^(this|last|previous|next) (week|month|year)$")
  private static let ago = Pattern("^(?:([0-9]{1,3}) (day|week|month)s? ago|in ([0-9]{1,3}) (day|week|month)s?)$")
  private static let word = Pattern("^(?:(next|last|this) )?([a-z]+)$")
  private static let lastDay = Pattern("^(last day|end) of (the |this )?month$")
  private static let nth = Pattern("^([0-9]{1,2})(?:(st|nd|rd|th)(?: of (?:the |this )?month)?| of (?:the |this )?month)$")
  private static let iso = Pattern("^([0-9]{4})-([0-9]{2})-([0-9]{2})$")
  private static let monthYear = Pattern(#"^([a-z]+)\.? ([0-9]{4})$"#)
  private static let monthDay = Pattern(#"^([a-z]+)\.? ([0-9]{1,2})(?:st|nd|rd|th)?(?:,? ([0-9]{4}))?$"#)
  private static let dayMonth = Pattern(#"^([0-9]{1,2})(?:st|nd|rd|th)? ([a-z]+)\.?(?:,? ([0-9]{4}))?$"#)

  static func read(_ words: String, today: Date = Date()) -> TaughtDayRange? {
    var t = words.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
    if t.hasPrefix("the ") { t.removeFirst(4) }
    if t.hasSuffix(".") { t.removeLast() }
    let p = parts(today), y = p.y, m = p.m
    let now = on(y, m, p.d)
    switch t {
    case "today", "now": return day(now)
    case "yesterday": return day(shift(now, -1))
    case "tomorrow": return day(shift(now, 1))
    case "day before yesterday": return day(shift(now, -2))
    default: break
    }
    if let r = relative.groups(t) {
      let n = r[1] == "this" ? 0 : r[1] == "next" ? 1 : -1
      if r[2] == "week" { return week(shift(now, 7 * n)) }
      if r[2] == "month" { return month(y, m + n) }
      return TaughtDayRange(from: on(y + n, 1, 1), to: on(y + n, 12, 31), unit: .year)
    }
    if let r = ago.groups(t) {
      let n = r[1].flatMap { Int($0) }.map { -$0 } ?? Int(r[3]!)!
      let unit = r[2] ?? r[4]
      if unit == "month" {
        let first = parts(on(y, m + n, 1))
        return day(dayOfMonth(first.y, first.m, p.d))
      }
      return day(shift(now, n * (unit == "week" ? 7 : 1)))
    }
    if let r = word.groups(t) {
      let which = r[1], name = r[2]!
      if let w = weekdayOf(name) {
        let ahead = (w - p.weekday + 7) % 7
        return day(which == "last" ? shift(now, ahead != 0 ? ahead - 7 : -7) : shift(now, ahead != 0 ? ahead : which == "next" ? 7 : 0))
      }
      // "November" on its own is the last one there was (or this one)
      if let named = monthOf(name), which == nil { return month(named > m ? y - 1 : y, named) }
      return nil
    }
    if t == "first of month" || t == "first of the month" || t == "first day of the month" { return day(on(y, m, 1)) }
    if lastDay.isIn(t) { return day(on(y, m + 1, 0)) }
    if let r = nth.groups(t) {
      let d = Int(r[1]!)!
      return d >= 1 && d <= 31 ? day(dayOfMonth(y, m, d)) : nil
    }
    if let r = iso.groups(t) { return real(Int(r[1]!)!, Int(r[2]!)!, Int(r[3]!)!) }
    if let r = monthYear.groups(t), let named = monthOf(r[1]!) { return month(Int(r[2]!)!, named) }
    if let r = monthDay.groups(t) { return real(r[3].flatMap { Int($0) } ?? y, monthOf(r[1]!), Int(r[2]!)!) }
    if let r = dayMonth.groups(t) { return real(r[3].flatMap { Int($0) } ?? y, monthOf(r[2]!), Int(r[1]!)!) }
    return nil
  }

  private static func format(_ d: Date, _ format: String) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.calendar = calendar
    f.timeZone = calendar.timeZone
    f.dateFormat = format
    return f.string(from: d)
  }
  private static func short(_ d: Date, _ year: Int) -> String { format(d, parts(d).y == year ? "MMM d" : "MMM d, yyyy") }

  /** "Tue, Dec 1", "Dec 14 to 20", "November 2026", "2025". */
  static func say(_ r: TaughtDayRange, today: Date = Date()) -> String {
    let year = parts(today).y
    switch r.unit {
    case .month: return format(r.from, "MMMM yyyy")
    case .year: return "\(parts(r.from).y)"
    case .week:
      let from = parts(r.from), to = parts(r.to)
      return from.m == to.m && to.y == year ? "\(short(r.from, year)) to \(to.d)" : "\(short(r.from, year)) to \(short(r.to, year))"
    case .day: return "\(format(r.from, "EEE")), \(short(r.from, year))"
    }
  }

  /** A day picked in the calendar, written as words: "Dec 1, 2026". */
  static func words(_ d: Date) -> String { format(d, "MMM d, yyyy") }

  static func isoDay(_ d: Date) -> String { format(d, "yyyy-MM-dd") }
  static func fromISODay(_ value: String) -> Date? { iso.groups(value).flatMap { real(Int($0[1]!)!, Int($0[2]!)!, Int($0[3]!)!) }?.from }

  /** When something happened: "today 2:14 PM", "yesterday 9:00 AM", "Dec 3, 2:14 PM". */
  static func when(_ iso: String, now: Date = Date(), clock: Clock = .auto) -> String {
    let read = ISO8601DateFormatter()
    read.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    guard let at = read.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return "" }
    let time = format(at, clock == .h24 ? "HH:mm" : "h:mm a")
    let n = parts(now), a = parts(at)
    let days = Int((on(n.y, n.m, n.d).timeIntervalSince(on(a.y, a.m, a.d)) / 86_400).rounded())
    return days == 0 ? "today \(time)" : days == 1 ? "yesterday \(time)" : "\(short(at, n.y)), \(time)"
  }
}
