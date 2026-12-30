// For ask-bubble-check.mjs, in one program: the app whose Info.plist has the menu entry, with bubble-eyes in it just as
// the Mac app has it, and the program that chooses that entry. No window, never in front.
//
//   Asker                        the app: starts its bubble-eyes, tells it to take the service, and writes what comes to
//                                the file its Info.plist names (CheckLog). It ends by itself after two minutes
//   Asker text|file <what>       chooses the entry (CheckEntry) with these words or this file, and says whether macOS
//                                took it and whether another app came to the front
import AppKit

let info = Bundle.main.infoDictionary ?? [:]
let entry = info["CheckEntry"] as? String ?? "", port = info["CheckPort"] as? String ?? ""
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

if CommandLine.arguments.count > 2 {
  let what = CommandLine.arguments[2], board = NSPasteboard.withUniqueName()
  board.clearContents()
  if CommandLine.arguments[1] == "file" { board.writeObjects([NSURL(fileURLWithPath: what)]) } else { board.setString(what, forType: .string) }
  let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
  let took = NSPerformService(entry, board)
  RunLoop.current.run(until: Date().addingTimeInterval(1))
  // only whether it's still the same one, never which
  print("{\"took\":\(took),\"stayed\":\(front == NSWorkspace.shared.frontmostApplication?.processIdentifier)}")
  board.releaseGlobally()
  exit(0)
}

guard let log = info["CheckLog"] as? String, let out = FileHandle(forWritingAtPath: log), let helper = Bundle.main.url(forResource: "bubble-eyes", withExtension: nil, subdirectory: "eyes") else { exit(1) }
out.seekToEndOfFile()
let eyes = Process(), to = Pipe(), from = Pipe()
eyes.executableURL = helper
eyes.standardInput = to
eyes.standardOutput = from
from.fileHandleForReading.readabilityHandler = { h in
  let d = h.availableData
  if d.isEmpty { exit(0) }
  out.write(d)
}
try eyes.run()
out.write(Data("{\"app\":\(ProcessInfo.processInfo.processIdentifier),\"eyes\":\(eyes.processIdentifier)}\n".utf8))
// `only` names no process: nothing on this Mac is looked at, whatever is in front
to.fileHandleForWriting.write(Data("{\"id\":1,\"op\":\"rules\",\"only\":[]}\n{\"id\":2,\"op\":\"asks\",\"name\":\"\(port)\"}\n".utf8))
DispatchQueue.main.asyncAfter(deadline: .now() + 120) { eyes.terminate(); exit(0) }
app.run()
