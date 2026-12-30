// What the helper says: one JSON event per line on stdout, in both of its ways of working.

import Foundation

// MARK: events

let outputLock = NSLock()
func emit(_ event: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: event, options: [.sortedKeys, .withoutEscapingSlashes]) else { return }
  outputLock.lock()
  defer { outputLock.unlock() }
  var line = data
  line.append(0x0A)
  line.withUnsafeBytes { bytes in
    var sent = 0
    while sent < bytes.count {
      let n = write(1, bytes.baseAddress! + sent, bytes.count - sent)
      if n <= 0 { _exit(0) } // nobody is listening any more
      sent += n
    }
  }
}

func quit(_ event: [String: Any]?, _ code: Int32 = 0) -> Never {
  if let event { emit(event) }
  _exit(code) // at once: the second ear may be at work, and doesn't like being taken apart
}

func fail(_ code: String, _ message: String) -> Never { quit(["type": "error", "code": code, "message": message], 1) }
func needsLanguage(_ language: String) -> Never { quit(["type": "needs-language", "language": language]) }
