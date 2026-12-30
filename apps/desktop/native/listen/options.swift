// What it was asked to do, and in which language.

import Foundation

// MARK: options

/// "en-US" for a locale, on every macOS this runs on (identifier(.bcp47) is macOS 13)
func tag(_ locale: Locale) -> String { locale.identifier.replacingOccurrences(of: "_", with: "-").components(separatedBy: "@")[0] }
func languageOf(_ tag: String) -> String { tag.components(separatedBy: "-")[0].lowercased() }

struct Options {
  var language = tag(Locale.current)
  var engine = "auto"
  var silenceMs = 550.0
  var pauseMs = 0.0 // 0: no pauses are told
  var prompt = true
  /// file descriptor 3 says when what was told has been sent, so what wasn't is heard as one
  var control = false
  /// with --control: the second ear's files (ear.swift)
  var earLib = "", earModel = ""
  /// listen for "Hey Bubble" and nothing else (wake.swift)
  var wake = false
  /// with --wake: the sound comes on stdin instead of from the microphone
  var pcm = false
  /// with --wake: how the bundle ids of Bubble AI's own apps begin, whose voice is never listened to
  var own: [String] = []
  /// with --wake: don't listen while any other app plays sound either
  var pauseForSound = false
}

func parseOptions() -> Options {
  var o = Options()
  var args = Array(CommandLine.arguments.dropFirst())
  while !args.isEmpty {
    let a = args.removeFirst()
    if a == "--no-prompt" { o.prompt = false; continue }
    if a == "--control" { o.control = true; continue }
    if a == "--wake" { o.wake = true; continue }
    if a == "--pcm" { o.pcm = true; continue }
    if a == "--pause-for-sound" { o.pauseForSound = true; continue }
    guard !args.isEmpty else { fail("usage", "Missing a value for \(a).") }
    let v = args.removeFirst()
    switch a {
    case "--language": if !v.isEmpty { o.language = v }
    case "--engine": o.engine = v
    case "--ear-lib": o.earLib = v
    case "--ear-model": o.earModel = v
    case "--pause-ms": o.pauseMs = max(0, Double(v) ?? 0)
    case "--silence-ms": o.silenceMs = min(5000, max(200, Double(v) ?? o.silenceMs))
    case "--own": if !v.isEmpty { o.own.append(v) }
    default: fail("usage", "Unknown option \(a).")
    }
  }
  if !o.wake && (o.pcm || o.pauseForSound || !o.own.isEmpty) { fail("usage", "--pcm, --pause-for-sound and --own go with --wake.") }
  return o
}

/// "en" alone means the Mac's own English when that's what it speaks, else the usual one.
func withRegion(_ language: String) -> String {
  if language.contains("-") { return language }
  let mine = tag(Locale.current)
  if languageOf(mine) == language.lowercased() { return mine }
  let usual = ["en": "en-US", "es": "es-ES", "fr": "fr-FR", "de": "de-DE", "it": "it-IT", "pt": "pt-BR", "zh": "zh-CN"]
  return usual[language.lowercased()] ?? language
}
