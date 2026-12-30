import Foundation

// What a view of an agent's computer says: whether its screen can show and why not, whose it is, what's
// going on, who has control, and where its agent went (the web's computer/state.ts and views/computerState.ts).

/** Whether the screen can show now. When not: why, and what one press would do about it. */
enum ScreenShown: Equatable {
  enum Start: String { case turnOn = "Turn it on", again = "Try again" }
  case shows
  case off(String, waiting: Bool = false, start: Start? = nil)

  var shows: Bool { self == .shows }
}

extension Computer {
  /** The organization's shared computer. */
  var isShared: Bool { config?.shared == true }

  /** Whose screen a view for `agentId` shows: that agent's own where each has one; nil: the computer's. */
  func screenOf(_ agentId: String?) -> String? { screens == nil ? nil : agentId }

  /** Whether your taps and keys reach the screen shown: you have control, of that one or of the whole computer. The server refuses the rest. */
  func hasControl(_ userId: String?, agentId: String?) -> Bool {
    guard let userId, let controller, controller.id == userId else { return false }
    return ControlKeeper.holds(ownScreens: screens != nil, screen: controller.screen, signin: controller.signin == true, agentId: agentId)
  }

  /** What went wrong starting it, in a few words (core computerProblem). */
  static func problem(_ raw: String?) -> String {
    let t = raw ?? ""
    func has(_ r: String) -> Bool { t.range(of: r, options: [.regularExpression, .caseInsensitive]) != nil }
    if has("EAI_AGAIN|ENOTFOUND|ETIMEDOUT|ECONN(RESET|REFUSED|ABORTED)|EPIPE|ENETUNREACH|EHOSTUNREACH|ENETDOWN|temporary failure in name resolution|could not resolve host|no such host|i/o timeout|tls handshake timeout|context deadline exceeded|connection (reset|refused|timed out)|network is unreachable|socket hang up|unexpected EOF|\\b(429|502|503|504)\\b|too many requests|service unavailable|bad gateway|gateway time-?out|fetch failed|network ?error|the device disconnected") { return "Couldn't reach the internet while setting it up." }
    if has("no space left|disk (is )?full|ENOSPC") { return "Its device is out of disk space." }
    if has("out of memory|OOM|cannot allocate memory|exit code:? 137") { return "Its device ran out of memory." }
    if has("can't run VMs|not running|cannot connect to the docker daemon|is the docker daemon running|container system start|podman machine start") { return "The VM engine on its device isn't running." }
    if has("offline|isn't connected|disconnected") { return "Its device is offline." }
    if has("didn't come up|desktop didn't") { return "It started, but its screen didn't come up." }
    if has("orgo api key") { return "Add an Orgo API key in Settings first." }
    return "It couldn't start."
  }

  /** `agent`: whose view it is; on the shared computer, the one whose own screen that is. */
  func shown(agent: (id: String, name: String)?) -> ScreenShown {
    if !isOnline || status == "offline" { return arriving == true ? .off("Connecting…", waiting: true) : .off("\(name) is offline") }
    // a person's own screen isn't shown to anyone, themselves included
    if kind == "device" { return .off(ComputerWatch.ownScreen(name)) }
    if paused == true { return .off("\(name) is off for agents") }
    if status == "starting" { return .off(statusText.isEmpty || statusText.lowercased().hasPrefix("starting") ? "Starting…" : statusText, waiting: true) }
    if status == "error" { return .off(Self.problem(statusText), start: .again) }
    if status == "stopped" { return .off("\(name) is off", start: .turnOn) }
    if let screens, let agent, !screens.contains(agent.id) { return .off("\(agent.name) isn't using its screen now") }
    return .shows
  }

  /** Whose computer it is, in a few words: "Scout's window", "Scout's screen", "Shared computer", or its name. */
  func whose(agent: String?) -> String {
    if kind == "window", let agent { return "\(agent)'s window" }
    if screens != nil, let agent { return "\(agent)'s screen" }
    return isShared ? "Shared computer" : name
  }

  /** Someone moves files and clipboard text only with a whole computer: an agent's own window has none. */
  var hasFiles: Bool { kind == "vm" || kind == "orgo" }
}

enum ComputerWatch {
  /** A person's own screen: agents can't use it from somewhere else, and there is no switch for it (the web's screenOffText). */
  static func ownScreen(_ name: String) -> String { "\(name)'s own screen stays private. Agents use its files, or a computer of their own." }

  /** What control of a computer means for the agents on it, in a line under its details. `agent`: a name for an id. */
  static func explains(_ c: Computer, me: String?, agent: (String) -> String?) -> String {
    if c.kind == "device" { return ownScreen(c.name) }
    guard let who = c.controller else { return "Agents use it on their own. Take control to use it yourself; they pause until you hand it back." }
    let mine = who.id == me, whose = c.screens == nil ? nil : who.screen.map { agent($0) ?? "An agent" }
    if let whose { return mine ? "You have control of \(whose)'s screen: it waits until you hand it back, and the others go on." : "Someone has control of \(whose)'s screen. The other agents go on." }
    if c.screens != nil, who.signin == true { return "\(mine ? "You're" : "Someone is") signing an agent's app in on its own screen. Agents with a screen of theirs go on." }
    return mine ? "You're in control: taps and typing go to this computer, and agents wait until you hand it back." : "Someone has control; agents are waiting."
  }

  static let freshFor = 60.0
  static func fresh(_ at: String?, _ now: Date) -> Bool { at.flatMap(Wire.date).map { now.timeIntervalSince($0) < freshFor } ?? false }

  /** What the agent is doing on it: its latest move there while that's fresh, else the step its request is on. nil: nothing now. */
  static func doing(_ c: Computer, agentId: String?, step: String?, now: Date = Date()) -> String? {
    if let a = c.activity, fresh(a.at, now), agentId == nil || a.agentId == agentId { return a.text }
    return step
  }

  /** The computer an agent went on to while you watch another: the one it's working on now, or the one it's set to when it does nothing here any more. */
  static func movedTo(shown: Computer, agent: (id: String, computerId: String?)?, computers: [Computer], now: Date = Date()) -> Computer? {
    guard let agent else { return nil }
    func at(_ c: Computer) -> Double {
      guard let a = c.activity, a.agentId == agent.id, fresh(a.at, now) else { return 0 }
      return Wire.date(a.at)?.timeIntervalSince1970 ?? 0
    }
    let here = at(shown)
    if let busy = computers.filter({ $0.id != shown.id && at($0) > here }).max(by: { at($0) < at($1) }) { return busy }
    guard let set = agent.computerId, set != shown.id, here == 0 else { return nil }
    return computers.first { $0.id == set }
  }

  struct Facts {
    var whose: String
    var agent: String? = nil
    var screen: ScreenShown = .shows
    /** the live picture dropped */
    var dropped = false
    var mine = false
    /** whoever else has it, by name */
    var by: String? = nil
    /** control is only of the shared screen, to sign an app in: no agent with a screen of its own waits for that */
    var signing = false
    var cutOff = false
    /** control went back without you pressing Hand back; for a few seconds */
    var went = false
    /** what the agent asked for a hand with, while it waits */
    var ask: String? = nil
    var doing: String? = nil
    var moved: String? = nil
  }

  struct Words: Equatable { var title: String; var sub: String; /** it waits on you */ var needs = false }

  /** The bar's two lines: what's going on, then whose computer it is or why. */
  static func words(_ f: Facts) -> Words {
    let name = f.agent ?? "The agent"
    if f.cutOff { return Words(title: "Not connected", sub: f.mine ? "Nothing you do reaches it now" : f.whose) }
    if case .off(let text, _, _) = f.screen { return Words(title: text, sub: f.whose) }
    if f.mine {
      if f.dropped { return Words(title: "The picture stopped", sub: "You still have control") }
      return Words(title: "You have control", sub: f.ask.map { "\(name) needs you: \($0)" } ?? (f.signing ? f.whose : "\(f.whose) · \(name) waits"), needs: f.ask != nil)
    }
    if let moved = f.moved { return Words(title: "\(name) moved to \(moved)", sub: "You still see \(f.whose)") }
    if let by = f.by { return Words(title: "\(by) has control", sub: f.whose) }
    if let ask = f.ask { return Words(title: ask, sub: "\(name) needs you · \(f.whose)", needs: true) }
    if f.went { return Words(title: "You no longer have control", sub: f.whose) }
    return Words(title: f.doing ?? "\(name) isn't using it now", sub: f.whose)
  }
}

/** Where the picture of a screen is in a view, zoomed and moved: what a finger touches, and where something on it is drawn. */
struct ScreenZoom: Equatable {
  static let most: CGFloat = 6
  var scale: CGFloat = 1
  /** how far the picture's middle is from the view's */
  var shift: CGSize = .zero

  /** The picture's place in a view: whole, in its own shape, then zoomed. */
  func box(_ screen: CGSize, in view: CGSize) -> CGRect {
    guard screen.width > 0, screen.height > 0, view.width > 0, view.height > 0 else { return CGRect(origin: .zero, size: view) }
    let fit = min(view.width / screen.width, view.height / screen.height) * scale
    let size = CGSize(width: screen.width * fit, height: screen.height * fit)
    return CGRect(x: (view.width - size.width) / 2 + shift.width, y: (view.height - size.height) / 2 + shift.height, width: size.width, height: size.height)
  }

  /** The point of the screen under a finger, in the screen's own pixels; nil beside the picture. */
  func point(_ p: CGPoint, screen: CGSize, in view: CGSize) -> CGPoint? {
    let b = box(screen, in: view)
    guard b.width > 0, b.height > 0, p.x >= b.minX, p.y >= b.minY, p.x <= b.maxX, p.y <= b.maxY else { return nil }
    return CGPoint(x: (p.x - b.minX) / b.width * screen.width, y: (p.y - b.minY) / b.height * screen.height)
  }

  /** Two fingers did this much more; what's between them stays there, and the picture never leaves an empty edge it could fill. */
  func moved(by: CGSize = .zero, scaled: CGFloat = 1, around at: CGPoint, screen: CGSize, in view: CGSize) -> ScreenZoom {
    var z = self
    z.scale = min(Self.most, max(1, scale * scaled))
    let grew = z.scale / scale
    let from = CGPoint(x: at.x - view.width / 2 - shift.width, y: at.y - view.height / 2 - shift.height)
    z.shift = CGSize(width: shift.width + by.width - from.x * (grew - 1), height: shift.height + by.height - from.y * (grew - 1))
    let b = z.box(screen, in: view)
    let slack = CGSize(width: max(0, (b.width - view.width) / 2), height: max(0, (b.height - view.height) / 2))
    z.shift = CGSize(width: min(slack.width, max(-slack.width, z.shift.width)), height: min(slack.height, max(-slack.height, z.shift.height)))
    return z
  }
}
