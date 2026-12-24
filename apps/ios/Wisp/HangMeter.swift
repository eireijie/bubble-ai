#if DEBUG
import Foundation
import os

/**
 * Times how long the main thread goes without answering, in debug builds started with BUBBLE_HANGS=1. The freezes
 * behind the 0x8BADF00D kills never fail a test by themselves (the simulator has no watchdog), so FreezeTests ask
 * for this number: a thread of its own pings the main queue and reports every stall to the test hub (POST /hang).
 * A stall is reported while it's still going on too, or an endless one would never be.
 */
final class HangMeter: Sendable {
  static let shared = HangMeter()
  /** shorter stalls aren't worth a report */
  private static let floor = 0.25
  /** when the main thread last answered; nil: nothing asked yet */
  private let answered = OSAllocatedUnfairLock<UInt64>(initialState: 0)
  private let started = OSAllocatedUnfairLock(initialState: false)

  func start() {
    let environment = ProcessInfo.processInfo.environment
    guard environment["BUBBLE_HANGS"] == "1", let hub = envVar("HUB", in: environment), let url = URL(string: hub)?.appending(path: "hang"),
          started.withLock({ on in defer { on = true }; return !on }) else { return }
    let thread = Thread { [self] in
      while true {
        let asked = DispatchTime.now().uptimeNanoseconds
        DispatchQueue.main.async { [self] in answered.withLock { $0 = asked } }
        var reported = 0.0
        while answered.withLock({ $0 }) != asked {
          Thread.sleep(forTimeInterval: 0.02)
          let stall = Double(DispatchTime.now().uptimeNanoseconds - asked) / 1e9
          if stall >= Self.floor && stall >= reported + 0.5 { reported = stall; Self.report(stall, to: url) }
        }
        let stall = Double(DispatchTime.now().uptimeNanoseconds - asked) / 1e9
        if stall >= Self.floor { Self.report(stall, to: url) }
        Thread.sleep(forTimeInterval: 0.02)
      }
    }
    thread.name = "hang-meter"
    thread.qualityOfService = .userInteractive
    thread.start()
  }

  private static func report(_ stall: Double, to url: URL) {
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.httpBody = try? JSONSerialization.data(withJSONObject: ["ms": Int(stall * 1000)])
    URLSession.shared.dataTask(with: request).resume()
  }
}
#endif
