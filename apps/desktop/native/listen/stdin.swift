// Sound from the app that started this.

import Foundation

// MARK: stdin

/// Reads stdin on its own thread. It stops reading when ten seconds are waiting to be heard, so the
/// app sending the audio feels the back-pressure instead of this process growing.
func audio() -> (AsyncStream<[Int16]>, DispatchSemaphore) {
  let room = DispatchSemaphore(value: 100)
  let stream = AsyncStream<[Int16]> { out in
    Thread.detachNewThread {
      var bytes = [UInt8](repeating: 0, count: 3200)
      var odd: UInt8?
      while true {
        let n = read(0, &bytes, bytes.count)
        if n < 0 && errno == EINTR { continue }
        if n <= 0 { break }
        var data = Array(bytes[0..<n])
        if let o = odd { data.insert(o, at: 0); odd = nil }
        if data.count % 2 == 1 { odd = data.removeLast() }
        if data.isEmpty { continue }
        let samples = stride(from: 0, to: data.count, by: 2).map { Int16(bitPattern: UInt16(data[$0]) | UInt16(data[$0 + 1]) << 8) }
        room.wait()
        out.yield(samples)
      }
      // if settling the last words hangs, leave anyway: nothing is waiting for this process
      DispatchQueue.global().asyncAfter(deadline: .now() + 5) { _exit(0) }
      out.finish()
    }
  }
  return (stream, room)
}
