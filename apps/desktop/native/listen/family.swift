// Whose sound is our own: Bubble AI's app, and everything it or its device service started, however far down (an
// agent's command that plays a file). check/main.swift tries it on made-up families.

import Foundation

/// Whether `pid`, or any process above it, is the app that started this or runs from inside our app.
func isFamily(_ pid: Int32, app: Int32, parent: (Int32) -> Int32, inOurApp: (Int32) -> Bool) -> Bool {
  var one = pid
  // far more than any real one, so a list that changes meanwhile can't keep it here
  for _ in 0..<64 {
    if one <= 1 { return false }
    if one == app || inOurApp(one) { return true }
    one = parent(one)
  }
  return false
}

/// "/Applications/Bubble AI.app/" for a program inside it, else nil.
func appFolder(of program: String) -> String? {
  guard let end = program.range(of: ".app/") else { return nil }
  return String(program[..<end.upperBound])
}

func parentOf(_ pid: Int32) -> Int32 {
  var info = kinfo_proc()
  var size = MemoryLayout<kinfo_proc>.stride
  var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
  return sysctl(&name, UInt32(name.count), &info, &size, nil, 0) == 0 && size > 0 ? info.kp_eproc.e_ppid : 0
}

func programOf(_ pid: Int32) -> String? {
  var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
  return proc_pidpath(pid, &path, UInt32(path.count)) > 0 ? String(cString: path) : nil
}
