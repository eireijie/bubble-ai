// bubble-listen: the Mac app's ears. For voice calls, 16 kHz mono signed 16-bit PCM comes in on stdin,
// one JSON event per line goes out on stdout (ready, partial, final, error, needs-language). Speech is
// recognised on this Mac only: SpeechAnalyzer on macOS 26 and later, else SFSpeechRecognizer with
// requiresOnDeviceRecognition. It never falls back to Apple's servers and never downloads anything.
//
//   bubble-listen [--language en-US] [--engine auto|analyzer|recognizer] [--silence-ms 550] [--pause-ms 200] [--control] [--no-prompt]
//                 [--ear-lib libtranscribe.dylib --ear-model model.gguf]
//
// A turn ends (one `final`) after a short silence; closing stdin ends the last turn and exits.
//
// With --pause-ms (the newer engine only), the words are settled at a pause that short: `pause` says what
// was said up to there, in full. Then either the silence goes on and `final` says the same, at once, or
// they talk on: `resume` the moment they do, and the turn goes on as if nothing had happened.
//
// The words shown while someone talks come from the engine's quick setting. What is settled is heard
// again beside it by the careful one, together with the turns before it that weren't sent yet, since a
// scrap on its own ("comp sci", after a pause) is easily misheard: `whole` is all of that, and `parts`
// how many earlier `final`s are in it. Only with --control: there a line on file descriptor 3 says that
// everything told so far has been sent (or was nothing), so the next `whole` begins afresh.
//
// With --ear-lib and --ear-model too (Apple silicon only), a better model writes the `whole`: Cohere
// Transcribe 2 Nano, run by transcribe.cpp, also on this Mac only. The engine's careful setting does
// it until that one is ready, and whenever it can't.
//
//   bubble-listen --wake [--own ai.bubbleai.desktop]... [--pause-for-sound] [--pcm] [--language en-US] [--engine ...] [--no-prompt]
//
// Waits for "Hey Bubble" and says only that it was said (wake.swift).

import Foundation

Task {
  let options = parseOptions()
  if options.wake { await runWake(options) }
  let (engine, name, language) = await makeEngine(options)
  if options.control {
    Thread.detachNewThread {
      var byte: UInt8 = 0
      while read(3, &byte, 1) == 1 { if byte == 0x0A { Task { await engine.forget() } } }
    }
  }
  emit(["type": "ready", "engine": name, "language": language])
  let (stream, room) = audio()
  for await samples in stream {
    await engine.feed(samples)
    room.signal()
  }
  await engine.finish()
  _exit(0)
}
dispatchMain()
