// Stands in for "somebody else is recording" in wake-check.mjs --microphone: opens the microphone for a few
// seconds, keeps nothing, and leaves. Built with ../microphone.swift; only that part of the check runs it.
import Foundation

@main
enum Record {
  static func main() {
    let queue = DispatchQueue(label: "record")
    let microphone = Microphone(on: queue) { _, _, _, _ in }
    queue.sync { if !microphone.open() { exit(1) } }
    queue.asyncAfter(deadline: .now() + 5) {
      microphone.close()
      exit(0)
    }
    dispatchMain()
  }
}
