// A throwaway app for sound-check.mjs: one small window near the bottom right of the main screen, never key or
// active, and one sound file it plays when told, out loud. It takes "play" on stdin, says on stdout when it has
// begun and when it's over, and quits when stdin closes or after two minutes of its own.
//
//   Player <file> <window title>
import AppKit
import AVFAudio

let args = CommandLine.arguments
let app = NSApplication.shared
// before anything runs: it can never take the keyboard from whoever is at this Mac
app.setActivationPolicy(.prohibited)

func say(_ d: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: d) else { return }
  FileHandle.standardOutput.write(data + Data("\n".utf8))
}

final class Quiet: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

guard args.count == 3, let player = try? AVAudioPlayer(contentsOf: URL(fileURLWithPath: args[1])), let screen = NSScreen.screens.first else { exit(1) }
let spot = screen.visibleFrame
let window = Quiet(contentRect: NSRect(x: spot.maxX - 240, y: spot.minY + 20, width: 220, height: 120), styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
window.title = args[2]
window.isReleasedWhenClosed = false
window.orderFrontRegardless()

Thread.detachNewThread {
  while let line = readLine() {
    guard line == "play" else { continue }
    DispatchQueue.main.async {
      player.currentTime = 0
      player.play()
      say(["playing": player.duration])
      DispatchQueue.main.asyncAfter(deadline: .now() + player.duration) { say(["done": true]) }
    }
  }
  exit(0)
}
DispatchQueue.main.asyncAfter(deadline: .now() + 120) { exit(0) }
say(["ready": Int(ProcessInfo.processInfo.processIdentifier)])
app.run()
