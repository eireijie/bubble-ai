import Foundation

// The words on an agent's profile rows, and the little rules behind its pages. No views, so the
// text can be unit tested.

enum AgentLine {
  /** "xhigh" is shown as Extra; the rest are their own word, capitalized. */
  static func effort(_ value: String) -> String {
    switch value.lowercased() {
    case "xhigh", "extra", "x-high", "extra-high": "Extra"
    case "": "Default"
    default: value.prefix(1).uppercased() + value.dropFirst()
    }
  }

  /** What it does and its app, and its state ("Researcher · Codex", "asleep"). An empty part is left out. */
  static func profile(_ agent: Agent) -> (lead: String, state: String) {
    let role = AgentShortList.does(agent)
    let harness = agent.harness.trimmed.isEmpty ? nil : HarnessChoice.label(agent.harness)
    return ([role, harness].compactMap { $0 }.joined(separator: " · "), state(agent))
  }

  /** Under the name: its app, and only when it can't answer, why. */
  static func app(_ agent: Agent) -> String {
    let harness = agent.harness.trimmed.isEmpty ? nil : HarnessChoice.label(agent.harness)
    let state = state(agent)
    let why = state == "needs sign-in" ? "Needs sign-in" : state == "asleep" ? "Asleep" : nil
    return [harness, why].compactMap { $0 }.joined(separator: " · ")
  }

  /** Where it works: its window, its computer or the shared one, and whether there's something to open now. */
  static func window(agent: Agent, computer: Computer?, sharedId: String?) -> (label: String, value: String, symbol: String) {
    guard let c = computer else {
      return agent.settings?.waitsForShared == true ? ("Shared computer", "Not yet", "desktopcomputer") : ("Computer", "None", "desktopcomputer")
    }
    let shared = c.id == sharedId
    let label = shared ? "Shared computer" : c.kind == "window" ? "\(agent.name)'s window" : c.kind == "device" ? c.name : "\(agent.name)'s computer"
    let value = c.online == false || c.status == "offline" ? "Offline" : c.paused == true ? "Off for agents" : c.status == "starting" ? "Starting"
      : c.status == "stopped" ? "Off" : c.status == "error" ? "Didn't start" : "Open"
    return (label, value, c.kind == "window" ? "macwindow" : "desktopcomputer")
  }

  /** The Runs on row: the device (or the shared computer) its AI is on. */
  static func runsOn(_ agent: Agent, sharedId: String?, computers: [Computer], nodes: [AgentNode]) -> String {
    RunsOn.title(RunsOn.current(agent, sharedComputerId: sharedId, computers: computers), nodes: nodes) ?? "Nothing yet"
  }

  /** The Computer row on Setup: the shared computer, its own, or the device it answers from. */
  static func worksOn(_ agent: Agent, computer: Computer?, sharedId: String?, device: AgentNode?) -> String {
    if let c = computer { return c.id == sharedId ? "Shared computer" : c.kind == "window" ? "Its own window" : c.kind == "vm" ? "Its own computer" : c.name }
    return agent.settings?.waitsForShared == true ? "Shared computer" : device?.name ?? "None yet"
  }

  /** The Routines row on Setup: its one routine's time, how many when there are more, or that it checks in (routinesWord). */
  static func byItself(_ routines: [Routine], checks: Bool) -> String {
    let on = routines.filter { $0.enabled != false }
    if on.count > 1 { return "\(on.count) on" }
    if let one = on.first { return one.schedule.map { describeCron($0) } ?? "When asked" }
    return checks ? "Checks in by itself" : routines.isEmpty ? "None" : "Paused"
  }

  /** "2 apps": the ones it keeps an eye on now. */
  static func watching(_ info: WatchingInfo?) -> String {
    let n = Set((info?.watching ?? []).filter { !$0.paused }.map(\.app)).count
    return n == 0 ? "" : "\(n) \(n == 1 ? "app" : "apps")"
  }

  /** Why the app's own settings aren't here: they open on the computer it runs on. */
  static func ownSettings(_ harness: String) -> String {
    Readiness.runsOutside(harness) ? "Set up where it already runs" : "Its own settings open on your computer"
  }

  /** Its own notes: its folder, without who it is (SOUL.md, About.md). */
  static func ownNote(_ agentId: String, _ path: String) -> Bool {
    path.hasPrefix("agents/\(agentId)/") && !path.hasSuffix("/SOUL.md") && !path.hasSuffix("/About.md")
  }

  /** The Computer row: what state the agent's computer is in, or that it has none. */
  static func computer(agent: Agent, computer: Computer?, device: AgentNode? = nil) -> String {
    if agent.status == .busy { return "Working" }
    if let computer {
      switch computer.status {
      case "ready": return "Ready"
      case "starting": return "Starting"
      case "stopped": return "Stopped"
      case "offline": return "Offline"
      case "error": return "Needs a look"
      default: return computer.statusText.isEmpty ? "Ready" : computer.statusText.prefix(1).uppercased() + computer.statusText.dropFirst()
      }
    }
    if agent.computerId != nil { return "Ready" }
    if agent.settings?.headless == true { return "Headless" }
    // its state, not the device's name: Runs on names the device (board 16c)
    guard let device else { return "None yet" }
    return device.online == true ? "Idle" : "Offline"
  }

  /** The state, in a word: working, needs sign-in, asleep (its device is off) or idle. */
  static func state(_ agent: Agent) -> String {
    if agent.status == .busy { return "working" }
    if agent.needsSignIn { return "needs sign-in" }
    if agent.status == .offline { return "asleep" }
    return "idle"
  }

  /** The Skills row. */
  static func count(_ n: Int) -> String { n == 0 ? "None" : "\(n)" }

  /** Who can really ask it: what the hub enforces. On a private device it runs directly on, only that device's owner until they open it up. */
  static func askMode(_ agent: Agent, device: AgentNode?) -> String {
    let inComputer = Readiness.runsInVm(agent.harness) && agent.settings?.runIn == "computer" && agent.computerId != nil
    if let device, !inComputer, agent.settings?.anyoneCanAsk != true, device.shared != true { return "me" }
    return agent.settings?.respondTo ?? "anyone"
  }

  /** Who can message it, in the row's words. */
  static func respond(_ agent: Agent, device: AgentNode? = nil) -> String {
    switch askMode(agent, device: device) {
    case "me": "Only me"
    case "people": "Picked"
    default: "Anyone"
    }
  }

  /** Read / Edit / Full access, the three chips on Permissions. */
  static func accessChip(_ level: AgentAccess) -> String {
    switch level {
    case .readOnly: "Read"
    case .edit: "Edit"
    case .full: "Full access"
    }
  }

  /** Where an agent works, from the choice on the Computer page. */
  enum Place: Hashable { case screen, own, other, none }

  static func place(agent: Agent, computer: Computer?) -> Place {
    guard let computer else { return .none }
    if computer.kind == "device" { return .screen }
    return (computer.agents ?? []).filter { $0 != agent.id }.isEmpty ? .own : .other
  }
}

/** How a run is told on Activity: "Working", "Done", "Failed". */
enum RunLine {
  static func status(_ run: AgentRun) -> String {
    switch run.status {
    case "running": "Working"
    case "queued": "Waiting"
    case "done", "completed", "succeeded", "ok": "Done"
    case "failed", "error": "Failed"
    case "cancelled", "canceled": "Stopped"
    default: run.status.prefix(1).uppercased() + run.status.dropFirst()
    }
  }

  static func isGood(_ run: AgentRun) -> Bool { status(run) == "Done" }
  static func isBad(_ run: AgentRun) -> Bool { status(run) == "Failed" }

  /** "2m", "38s", "1h 4m" from a run's start and end; nil when it has no end (or no start). */
  static func duration(from start: String?, to end: String?, now: Date = .now) -> String? {
    guard let start = start.flatMap(Wire.date) else { return nil }
    let finish = end.flatMap(Wire.date) ?? now
    let seconds = max(0, Int(finish.timeIntervalSince(start)))
    if seconds < 60 { return "\(seconds)s" }
    if seconds < 3600 { return "\(seconds / 60)m" }
    return "\(seconds / 3600)h \(seconds % 3600 / 60)m"
  }

  /** What a run is called in a list: what it was asked, shortened. */
  static func title(_ run: AgentRun) -> String {
    let text = (run.trigger ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return run.kind == "background" ? "Background check" : "Run" }
    let line = text.split(whereSeparator: \.isNewline).first.map(String.init) ?? text
    return line.count > 70 ? String(line.prefix(67)) + "…" : line
  }

  /**
   * Where a run happened, in words: the chat's title when it's known, "Your chat" for a direct chat
   * (whose raw name is "dm:usr_…:agt_…"), else the team's name. Never an id.
   */
  static func place(channelName: String?, title: String?) -> String? {
    if let title, !title.isEmpty, !title.hasPrefix("dm:") { return title }
    guard let name = channelName, !name.isEmpty else { return nil }
    return name.hasPrefix("dm:") ? "Your chat" : name
  }

  /**
   * Why a run failed, in one plain line (core runFailureReason / runFailureLine): a missing program,
   * a sign-in, a paused device, a usage limit; else the hub's hint or its own words.
   */
  static func reason(_ run: AgentRun, harness: String, device: String?) -> String? {
    guard isBad(run) else { return nil }
    if let hint = run.hint, !hint.isEmpty { return hint }
    let error = run.error ?? ""
    let label = HarnessChoice.label(harness)
    let on = device.map { " on \($0)" } ?? ""
    func has(_ pattern: String) -> Bool { error.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
    if has(#"\bspawn\s+\S+\s+ENOENT\b|command not found|not found in PATH|isn't installed"#) { return "\(label) isn't installed\(on)." }
    if has(#"isn't signed in|not logged in|please log ?in|unauthori[sz]ed|\b401\b|invalid api key|authentication"#) { return "\(label) isn't signed in\(on)." }
    if has(#"\bis paused\b|was paused|was stopped before|isn't connected to a device|device is offline"#) { return device.map { "\($0) can't run it right now." } ?? "No device can run it right now." }
    if has(#"usage limit|rate limit|limit (reached|exceeded)|quota|too many requests|\b429\b|out of credits|credit balance"#) { return "\(label) reached its usage limit." }
    let plain = error.trimmingCharacters(in: .whitespacesAndNewlines)
    return plain.isEmpty ? "It couldn't finish." : (plain.count > 160 ? String(plain.prefix(157)) + "…" : plain)
  }
}

/** Picked people on "Who can message", and what saves. */
enum AskWho {
  /** the settings to send for a choice; the people only matter for "people" */
  static func settings(_ mode: String, people: Set<String>) -> Fields {
    mode == "people" ? ["respondTo": AnyEncodable(mode), "respondPeople": AnyEncodable(Array(people).sorted())] : ["respondTo": AnyEncodable(mode)]
  }

  static func caption(_ mode: String, people: Int) -> String {
    switch mode {
    case "me": "Just you can message it."
    case "people": people == 0 ? "Pick at least one person." : "\(people) \(people == 1 ? "person" : "people") can message it."
    default: "Everyone here can message it."
    }
  }
}
