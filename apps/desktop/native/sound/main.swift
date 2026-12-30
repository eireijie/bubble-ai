// bubble-sound: the Mac's own sound for a live session, from named apps and no others. One JSON request per line
// on stdin; the sound as 16 kHz mono 16-bit PCM on stdout and nothing else; what happens as JSON lines on fd 3.
// Which apps may be heard is decided by the Mac app (src/sound.cjs); this does what it's told and never asks
// macOS for a permission. Closing stdin ends it.
//
//   {"op":"apps","pids":[…]}            take the sound of these apps only; [] stops
//   {"op":"windows","id":1,"pids":[…]}  -> {"id":1,"windows":[{"id","pid"}],"browsers":[pid]} on fd 3
//
// Events on fd 3: ready, {"type":"hearing","on"}, {"type":"error","code":"permission"|"old"|"stopped"|"failed","message"}.
import CoreGraphics
import Foundation

private let outlet = NSLock()
/// All of it, or the process ends: nobody is listening any more.
private func put(_ bytes: UnsafeRawBufferPointer, to fd: Int32) {
  var sent = 0
  while sent < bytes.count {
    let n = write(fd, bytes.baseAddress! + sent, bytes.count - sent)
    if n < 0 && errno == EINTR { continue }
    if n <= 0 { exit(0) }
    sent += n
  }
}
/// What happened, or an answer: one line on fd 3.
func tell(_ event: [String: Any]) {
  guard var line = try? JSONSerialization.data(withJSONObject: event, options: [.sortedKeys, .withoutEscapingSlashes]) else { return }
  line.append(0x0A)
  outlet.lock()
  defer { outlet.unlock() }
  line.withUnsafeBytes { put($0, to: 3) }
}
func send(_ samples: ArraySlice<Int16>) {
  // every Mac this runs on counts from the low byte, as the words' helper expects
  samples.withUnsafeBytes { put($0, to: 1) }
}
func fault(_ code: String, _ message: String) -> Never {
  tell(["type": "error", "code": code, "message": message])
  exit(1)
}

@available(macOS 14.0, *)
private func serve() -> Never {
  // asked without asking: the question is the Mac app's to raise
  guard CGPreflightScreenCaptureAccess() else { fault("permission", "Screen Recording isn't allowed.") }
  let requests = AsyncStream<String> { out in
    Thread.detachNewThread {
      while let line = readLine() { out.yield(line) }
      // nobody is listening any more: what's being taken stops with the process, without waiting for anything
      exit(0)
    }
  }
  let capture = Capture()
  tell(["type": "ready"])
  Task {
    for await line in requests {
      switch ask(line) {
      case .apps(let pids): await capture.take(pids)
      // beside the rest: starting to take sound can last longer than the app waits for this
      case .windows(let id, let pids): Task.detached { tell(windowsAnswer(id, pids)) }
      case nil: break
      }
    }
  }
  dispatchMain()
}

signal(SIGPIPE, SIG_IGN) // a reader that's gone is found by the write

if #available(macOS 14.0, *) { serve() }
fault("old", "Sharing sound needs macOS 14 or newer.")
