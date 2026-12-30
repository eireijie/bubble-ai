// The parts of bubble-sound that need no app and no device (plain.swift), tried on their own. It reads no
// window, takes no sound and plays none. sound-check.mjs compiles and runs it first; on its own:
//
//   xcrun swiftc -swift-version 5 apps/desktop/native/sound/plain.swift apps/desktop/native/sound/check/main.swift -o /tmp/sound-plain && /tmp/sound-plain
//
// One "ok" or "FAIL" line for each; exits 1 when one failed.
import CoreGraphics
import Foundation

var failed = false
func check(_ what: String, _ ok: Bool) {
  print("\(ok ? "ok  " : "FAIL") \(what)")
  if !ok { failed = true }
}

// requests
check("a list of apps to hear", ask(#"{"op":"apps","pids":[12,7]}"#) == .apps([12, 7]))
check("an empty list, which stops it", ask(#"{"op":"apps","pids":[]}"#) == .apps([]))
check("which windows they have", ask(#"{"op":"windows","id":3,"pids":[12]}"#) == .windows(id: 3, pids: [12]))
let wrong = [
  "", "nonsense", "[]", #"{"op":"apps"}"#, #"{"op":"apps","pids":"12"}"#, #"{"op":"apps","pids":[12,"7"]}"#, #"{"op":"apps","pids":[0]}"#,
  #"{"op":"apps","pids":[-1]}"#, #"{"op":"apps","pids":[1.5]}"#, #"{"op":"apps","pids":[true]}"#, #"{"op":"apps","pids":[99999999999]}"#,
  #"{"op":"all","pids":[12]}"#, #"{"op":"windows","pids":[12]}"#, #"{"op":"windows","id":"3","pids":[12]}"#,
]
check("anything else is nothing (\(wrong.count))", wrong.allSatisfy { ask($0) == nil })

// which windows count
func window(_ id: Int, pid: Int = 12, layer: Int = 0, title: String? = "Notes", width: CGFloat = 400, height: CGFloat = 300) -> [String: Any] {
  var w: [String: Any] = [kCGWindowNumber as String: id, kCGWindowOwnerPID as String: pid, kCGWindowLayer as String: layer,
    kCGWindowBounds as String: CGRect(x: 0, y: 0, width: width, height: height).dictionaryRepresentation]
  if let title { w[kCGWindowName as String] = title }
  return w
}
let listed = ordinary([
  window(1), window(2, pid: 13), window(3, layer: 25), window(4, title: ""), window(5, title: nil), window(6, width: 99), window(7, height: 99),
  window(8, width: 100, height: 100),
], of: [12])
check("ordinary windows of the apps asked about, and no others", listed.map(\.id) == [1, 8] && listed.allSatisfy { $0.pid == 12 })
check("none asked, none listed", ordinary([window(1)], of: []).isEmpty)

// samples
let floats: [Float] = [0, 1, -1, 0.5, 2, -2, .nan, .infinity]
check("16-bit samples, held to their range", floats.withUnsafeBufferPointer(pcm16) == [0, 32767, -32767, 16384, 32767, -32767, 0, 32767])

// silence
var hush = Hush()
let still = [Int16](repeating: 0, count: 6000), faint = [Int16](repeating: 32, count: 6000), spoken: [Int16] = [0, 900, -900]
check("nothing is sent before there's a sound", hush.pass(still).isEmpty && hush.pass(faint).isEmpty)
check("a sound is sent whole", Array(hush.pass(spoken)) == spoken)
let after = [hush.pass(still).count, hush.pass(faint).count, hush.pass(still).count, hush.pass(still).count]
check("then one second of silence, and no more", after == [6000, 6000, 4000, 0])
check("a loud negative sample is a sound too", hush.pass([Int16.min]).count == 1 && hush.pass(still).count == 6000)

exit(failed ? 1 : 0)
