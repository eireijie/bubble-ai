// The sound of the named apps, taken with ScreenCaptureKit, which needs only Screen Recording. Always a list of
// the apps to hear, never of those to leave out: an app nobody named is never in it, and with none named there is
// no stream at all. No picture is taken: no screen output is added, and the picture it must be set up with is tiny.
import CoreMedia
import Foundation
import ScreenCaptureKit

@available(macOS 14.0, *)
final class Capture: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  private var stream: SCStream?
  /// the sound arrives here, one buffer after another
  private let samples = DispatchQueue(label: "bubble.sound", qos: .userInitiated)
  private var hush = Hush()

  /// These apps' sound from now on, and no other's.
  func take(_ pids: [Int32]) async {
    do {
      if pids.isEmpty { return try await end() }
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
      let apps = content.applications.filter { pids.contains($0.processID) }
      // none of them is there any more: nothing is taken, rather than whatever the last list said
      guard !apps.isEmpty, let display = content.displays.first else { return try await end() }
      let filter = SCContentFilter(display: display, including: apps, exceptingWindows: [])
      if let stream { return try await stream.updateContentFilter(filter) }
      let c = SCStreamConfiguration()
      c.capturesAudio = true
      c.sampleRate = 16_000
      c.channelCount = 1
      c.excludesCurrentProcessAudio = true
      c.width = 2
      c.height = 2
      c.minimumFrameInterval = CMTime(value: 1, timescale: 1)
      c.showsCursor = false
      let new = SCStream(filter: filter, configuration: c, delegate: self)
      try new.addStreamOutput(self, type: .audio, sampleHandlerQueue: samples)
      try await new.startCapture()
      stream = new
      tell(["type": "hearing", "on": true])
    } catch {
      // a list that couldn't be set mustn't leave the last one being heard
      give(up: error)
    }
  }

  private func end() async throws {
    guard let old = stream else { return }
    stream = nil
    try await old.stopCapture()
    tell(["type": "hearing", "on": false])
  }

  /// Nothing goes on after a fault: the process ends, and the stream with it.
  private func give(up error: Error) -> Never {
    let e = error as NSError
    if e.domain == SCStreamErrorDomain, e.code == SCStreamError.Code.userDeclined.rawValue { fault("permission", "Screen Recording isn't allowed.") }
    // they ended it from macOS's own menu
    if e.domain == SCStreamErrorDomain, e.code == SCStreamError.Code.userStopped.rawValue { fault("stopped", "It was stopped from the menu bar.") }
    fault("failed", "macOS couldn't take the sound.")
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) { give(up: error) }

  func stream(_ stream: SCStream, didOutputSampleBuffer buffer: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .audio, buffer.isValid, buffer.numSamples > 0 else { return }
    // anything but what was asked for would be heard as noise, or at the wrong speed
    guard let f = buffer.formatDescription?.audioStreamBasicDescription, f.mSampleRate == 16_000, f.mChannelsPerFrame == 1,
      f.mBitsPerChannel == 32, f.mFormatFlags & kAudioFormatFlagIsFloat != 0 else { fault("failed", "The sound came in a form that can't be read.") }
    try? buffer.withAudioBufferList { list, _ in
      guard let one = list.first, let data = one.mData else { return }
      let floats = UnsafeBufferPointer(start: data.assumingMemoryBound(to: Float.self), count: Int(one.mDataByteSize) / MemoryLayout<Float>.size)
      send(hush.pass(pcm16(floats)))
    }
  }
}
