// The parts of "Hey Bubble" that need no microphone and no speech engine (words.swift, gate.swift, quiet.swift, family.swift),
// tried on their own. wake-check.mjs compiles and runs this first; on its own:
//
//   cd apps/desktop/native/listen && xcrun swiftc -swift-version 5 words.swift gate.swift quiet.swift family.swift check/main.swift -o /tmp/wake-pure && /tmp/wake-pure
//
// One "ok" or "FAIL" line for each; exits 1 when one failed.
import Foundation

var failed = false
func check(_ what: String, _ ok: Bool) {
  print("\(ok ? "ok  " : "FAIL") \(what)")
  if !ok { failed = true }
}
func all(_ said: [String], _ are: Heard) {
  let other = said.filter { wakes($0) != are }
  check("\(are): \(said.count) ways\(other.isEmpty ? "" : ", but not \(other)")", other.isEmpty)
}

// the words
all([
  "Hey Bubble", "hey bubble", "Hey, Bubble!", "HEY BUBBLE.", "Hey bubbles", "Hay bubble", "Hi, Bubble", "Hey there, Bubble", "Hi there bubble",
  "Um, hey Bubble", "Oh hey bubble", "OK, hey Bubble.", "Heybubble", "Hey-Bubble", "Hey Bubble what's on my calendar", "Hey, Bubble tea is great",
], .yes)
all([
  "", " . ", "Um", "Hey", "Hey,", "Hey there", "Oh hi", "Hey bub", "Hey buh", "I", "A", "A b", "bubble", "Bubbles.", "Hey Bob", "Hey Bubba", "Hey Bob how", "Bubble tea", "Hey, hey, Bubble",
], .notYet)
all([
  "I told her hey, Bubble tea is great", "So I said hey bubble", "Hey Bob, how are you", "Hey Bubba, come over", "Hey Bubblegum is great",
  "Bubble tea is", "Um oh hey Bubble", "The bubble burst", "Please move the meeting", "Hey there how are you", "Hey, hey, Bubble tea",
], .no)

// whose sound is our own: 10 is the app, 20 its device service, 30 anything else, each with what it started
let parents: [Int32: Int32] = [10: 1, 11: 10, 12: 11, 13: 12, 20: 1, 21: 20, 22: 21, 30: 1, 31: 30, 40: 41, 41: 40]
func family(_ pid: Int32) -> Bool { isFamily(pid, app: 10, parent: { parents[$0] ?? 0 }, inOurApp: { $0 == 20 }) }
check("the app and all it started, however far down", [10, 11, 12, 13].allSatisfy(family))
check("and all its device service started", [20, 21, 22].allSatisfy(family))
check("nobody else, and no going round for ever", ![1, 30, 31, 40, 99].contains(where: family))
check("the app a program is in", appFolder(of: "/Applications/Bubble AI.app/Contents/Resources/listen/bubble-listen") == "/Applications/Bubble AI.app/" && appFolder(of: "/usr/bin/afplay") == nil)
check("a process's parent and program", parentOf(getpid()) == getppid() && programOf(getpid()) != nil)

// which English
check("the Mac's own English when it's here", english(of: ["de-DE", "en-US", "en-GB"], wanted: "en-GB") == "en-GB")
check("else the usual one", english(of: ["en-AU", "en-US"], wanted: "en-GB") == "en-US")
check("else any English here", english(of: ["fr-FR", "en-IN", "en-AU"], wanted: "en-US") == "en-AU")
check("none here is none, and nothing else will do", english(of: ["fr-FR"], wanted: "en-US") == nil && english(of: [], wanted: "en-US") == nil)

// the gate, a tenth of a second at a time
let speech = 0.05, quiet = 0.0003
func run(_ gate: inout WakeGate, _ rms: Double, _ seconds: Double) -> [WakeGate.Step] {
  (0..<Int((seconds * 10).rounded())).map { _ in gate.feed(rms: rms, seconds: 0.1) }
}
/// Someone talking: loud, with the short dips between words that no noise has.
func talk(_ gate: inout WakeGate, _ seconds: Double) -> [WakeGate.Step] {
  (0..<Int((seconds * 10).rounded())).map { gate.feed(rms: $0 % 4 == 3 ? 0.003 : speech, seconds: 0.1) }
}
func opens(_ steps: [WakeGate.Step]) -> [Double] {
  steps.compactMap { if case .open(let keep) = $0 { return keep } else { return nil } }
}
func near(_ a: Double?, _ b: Double) -> Bool { a.map { abs($0 - b) < 0.001 } ?? false }

var gate = WakeGate()
check("a minute of silence opens nothing", run(&gate, 0, 60).allSatisfy { $0 == .nothing })
check("nor does a minute of faint noise", run(&gate, 0.001, 60).allSatisfy { $0 == .nothing })
let first = run(&gate, speech, 0.1)
check("speech opens at once, with the second before it", near(opens(first).first, 1))
var steps = run(&gate, speech, 0.5) + run(&gate, quiet, 0.5)
check("a pause ends the turn", steps.last == .settle && steps.dropLast().allSatisfy { $0 == .add })

gate = WakeGate()
_ = run(&gate, quiet, 2)
steps = talk(&gate, 60)
check("talk without the words is heard for 2.5 s and no more", opens(steps).count == 1 && steps.firstIndex(of: .settle) == 25 && steps[26...].allSatisfy { $0 == .nothing })
// the talk ended on a dip, so this makes 0.4 s
check("a short breath doesn't open it again", (run(&gate, quiet, 0.3) + talk(&gate, 3)).allSatisfy { $0 == .nothing })
_ = run(&gate, quiet, 0.6)
steps = run(&gate, speech, 0.1)
check("a pause does, and what was said before the pause isn't given to it", near(opens(steps).first, 0.7))

gate = WakeGate()
_ = run(&gate, quiet, 2)
_ = run(&gate, speech, 0.5)
gate.refuse()
check("words that can't be them shut it until a pause", talk(&gate, 30).allSatisfy { $0 == .nothing })
_ = run(&gate, quiet, 0.5)
check("and it opens after one", opens(run(&gate, speech, 0.1)).count == 1)
gate.reset()
check("a reset waits for speech afresh", opens(run(&gate, speech, 0.1)).count == 1)

gate = WakeGate()
steps = run(&gate, 0.02, 60)
check("a fan opens it once, then is part of the room", opens(steps).count <= 2 && opens(run(&gate, 0.02, 10)).isEmpty)
check("and speech over the fan opens it", opens(run(&gate, 0.09, 0.3)).count == 1)

// whose sound is waited for, and how long
var hush = Quiet()
check("nothing playing is nothing to wait for", hush.note(nil, at: 0) == nil && hush.reason == nil)
check("sound is waited for at once, and looked at again after two seconds", hush.note(.other, at: 10) == 2 && hush.reason == .other && !hush.lasting)
check("a chime is over a second after it ends, without a word", hush.note(nil, at: 10.5) == 1 && hush.reason == .other && hush.note(nil, at: 11.5) == nil && hush.reason == nil && !hush.lasting)
_ = hush.note(.other, at: 20)
check("music that goes on is worth saying", hush.note(.other, at: 22) == nil && hush.lasting)
_ = hush.note(nil, at: 30)
check("a change meanwhile doesn't end the wait early or make it longer", hush.note(nil, at: 30.25) == 0.75 && hush.reason == .other && hush.lasting)
check("sound that begins again in that second goes on as the same", hush.note(.other, at: 30.5) == nil && hush.lasting)
check("our own voice over it counts as ours", hush.note(.own, at: 31) == nil && hush.reason == .own && hush.reason?.rawValue == "speaking")
_ = hush.note(nil, at: 40)
check("then it's quiet", hush.note(nil, at: 41) == nil && hush.reason == nil && !hush.lasting)

// a call's endpointer, as before
var end = Endpointer(silenceMs: 550)
let loud = [Int16](repeating: 3000, count: frameSamples), still = [Int16](repeating: 0, count: frameSamples)
let changes = (0..<10).map { _ in end.feed(loud[...]) } + (0..<30).map { _ in end.feed(still[...]) }
check("a call's turn starts on the third loud frame and ends after its silence", changes.firstIndex(of: .started) == 2 && changes.firstIndex(of: .ended) == 37)

exit(failed ? 1 : 0)
