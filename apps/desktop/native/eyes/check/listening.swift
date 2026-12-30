// The listener watching and recording share (tap.swift), alone and with no window: this program sends clicks to itself
// and hears only itself, so nothing on this Mac is touched or heard, and a locked one will do.
// Watching joins a moment after a recording carries on from a pause. A click made while it does must still be heard, once.
import AppKit

let me = getpid(), hand = CGEventSource(stateID: .privateState)

/// How often each click was heard, by its number.
final class Heard {
  private let lock = NSLock()
  private var times: [Int64: Int] = [:]
  func take(_ e: CGEvent) { let n = e.getIntegerValueField(.eventSourceUserData); lock.lock(); times[n, default: 0] += 1; lock.unlock() }
  func count(_ n: Int) -> Int { lock.lock(); defer { lock.unlock() }; return times[Int64(n)] ?? 0 }
}
/// By the listener that's checked, and by a plain one of this program's own, which says what there was to hear.
let ours = Heard(), plain = Heard()

/// The plain one, left alone from beginning to end. False when macOS doesn't allow it.
func listenPlainly() -> Bool {
  let call: CGEventTapCallBack = { _, type, event, _ in
    if type == .leftMouseDown { plain.take(event) }
    return Unmanaged.passUnretained(event)
  }
  guard let port = CGEvent.tapCreateForPid(pid: me, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: 1 << CGEventType.leftMouseDown.rawValue, callback: call, userInfo: nil) else { return false }
  CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, port, 0), .commonModes)
  CGEvent.tapEnable(tap: port, enable: true)
  return true
}
func record() -> Tap? {
  Tap([.leftMouseDown, .leftMouseUp, .rightMouseDown, .mouseMoved, .leftMouseDragged, .scrollWheel], only: [me]) { type, e in
    if type == .leftMouseDown { ours.take(e) }
  }
}
func click(_ n: Int) {
  for type in [CGEventType.leftMouseDown, .leftMouseUp] {
    guard let e = CGEvent(mouseEventSource: hand, mouseType: type, mouseCursorPosition: CGPoint(x: -5000, y: -5000), mouseButton: .left) else { return }
    e.setIntegerValueField(.eventSourceUserData, value: Int64(n))
    e.postToPid(me)
  }
}
/// Waits for what should happen, however busy this Mac is, but not for ever.
@discardableResult func wait(_ seconds: Double, _ done: () -> Bool) -> Bool {
  let end = Date().addingTimeInterval(seconds)
  while !done() { if Date() > end { return false }; usleep(2000) }
  return true
}
func finish(_ line: String) -> Never { print(line); exit(0) }

/// One round: a recording carries on, watching joins it, and clicks go on, close together, until a while after it has.
/// Gives how many were sent.
func round(from first: Int) -> Int {
  guard let recording = record() else { finish("FAIL the listener carries on after a pause") }
  let watching = DispatchQueue(label: "watching"), joined = DispatchSemaphore(value: 0)
  var watch: Tap?
  watching.asyncAfter(deadline: .now() + 0.02) { watch = Tap([.leftMouseDown], only: [me]) { _, _ in }; joined.signal() }
  var sent = 0, after = 0, there = false
  let end = Date().addingTimeInterval(20)
  while after < 20, Date() < end {
    click(first + sent)
    sent += 1
    usleep(200)
    if !there { there = joined.wait(timeout: .now()) == .success }
    if there { after += 1 }
  }
  if !there { finish("skip this Mac is too busy: watching never joined") }
  // both have heard what there was, or won't
  let all = first..<first + sent
  wait(10) { all.allSatisfy { plain.count($0) > 0 } }
  wait(2) { all.allSatisfy { ours.count($0) >= plain.count($0) } }
  recording.stop()
  watching.sync { watch?.stop() }
  return sent
}

@main struct Listening {
  static func main() {
    // what's sent to a program is only delivered to one that can have windows, though this has none
    NSApplication.shared.setActivationPolicy(.prohibited)
    let allowed = listenPlainly()
    DispatchQueue.global().async {
      let first = record()
      usleep(100_000)
      click(-1)
      wait(5) { plain.count(-1) > 0 }
      wait(2) { ours.count(-1) > 0 }
      first?.stop()
      if !allowed || plain.count(-1) == 0, ours.count(-1) == 0 { finish("skip nothing can be heard here (Input Monitoring), so no click could be missed either") }
      if ours.count(-1) == 0 { finish("FAIL the listener hears a click: a plain one did") }
      var sent = 0
      for _ in 0..<25 { sent += round(from: sent) }
      let there = (0..<sent).filter { plain.count($0) > 0 }
      let lost = there.filter { ours.count($0) == 0 }.count, twice = there.filter { ours.count($0) > 1 }.count
      let what = "every click is heard once while watching joins a recording"
      finish(lost + twice == 0 ? "ok   \(what)" : "FAIL \(what): of \(there.count), \(lost) lost and \(twice) heard twice")
    }
    NSApplication.shared.run()
  }
}
