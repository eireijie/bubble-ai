// The microphone, and who else is using the Mac's sound, both from Core Audio. Listeners, never polling.

import CoreAudio
import Foundation

private let system = AudioObjectID(kAudioObjectSystemObject)

private func address(_ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: scope, mElement: kAudioObjectPropertyElementMain)
}

/// One plain value of an audio object, or nil.
private func read<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ start: T) -> T? {
  var where_ = address(selector)
  var value = start
  var size = UInt32(MemoryLayout<T>.size)
  let status = withUnsafeMutableBytes(of: &value) { AudioObjectGetPropertyData(object, &where_, 0, nil, &size, $0.baseAddress!) }
  return status == noErr ? value : nil
}

private func ids(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> [AudioObjectID] {
  var where_ = address(selector, scope)
  var size: UInt32 = 0
  guard AudioObjectGetPropertyDataSize(object, &where_, 0, nil, &size) == noErr, size > 0 else { return [] }
  var list = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
  guard AudioObjectGetPropertyData(object, &where_, 0, nil, &size, &list) == noErr else { return [] }
  return Array(list.prefix(Int(size) / MemoryLayout<AudioObjectID>.size))
}

private func watch(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, on queue: DispatchQueue, _ changed: @escaping () -> Void) {
  var where_ = address(selector)
  AudioObjectAddPropertyListenerBlock(object, &where_, queue) { _, _ in changed() }
}

/// The default input, opened with as few wake-ups as the device allows (about ten a second). Never AVAudioEngine,
/// which makes a device of its own out of this one and the speakers.
final class Microphone {
  typealias Block = (_ samples: UnsafePointer<Float>, _ stride: Int, _ count: Int, _ rate: Double) -> Void
  private let queue: DispatchQueue
  /// Core Audio waits for its blocks here, and `queue` waits for Core Audio when it closes: on one queue the two
  /// could wait for each other, with the microphone open
  private let sound = DispatchQueue(label: "bubble.listen.device")
  private let block: Block
  /// which opening a block of sound came from: one still on its way after a close isn't heard
  private var opening = 0
  private var device: AudioDeviceID = 0
  private var proc: AudioDeviceIOProcID?
  private var rate = 0.0
  private var watched = Set<AudioDeviceID>()
  private let changed: () -> Void

  /// `changed`: the device it was opened on now runs at another rate, so it has to be opened again.
  init(on queue: DispatchQueue, changed: @escaping () -> Void = {}, block: @escaping Block) {
    self.queue = queue
    self.changed = changed
    self.block = block
  }

  var isOpen: Bool { proc != nil }
  /// Open, but not on the device it should be on any more.
  var stale: Bool { isOpen && (Self.choose() != device || read(device, kAudioDevicePropertyNominalSampleRate, 0.0) != rate) }

  private static func hasInput(_ device: AudioDeviceID) -> Bool {
    !ids(device, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput).isEmpty
  }
  private static func transport(_ device: AudioDeviceID) -> UInt32 { read(device, kAudioDevicePropertyTransportType, UInt32(0)) ?? 0 }

  /// The default input, unless that one is Bluetooth (an open Bluetooth microphone spoils what the headphones
  /// play): then the Mac's own. Nil: none to use.
  static func choose() -> AudioDeviceID? {
    let usual = read(system, kAudioHardwarePropertyDefaultInputDevice, AudioDeviceID(0)) ?? 0
    let bluetooth = [kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE]
    if usual != 0 && hasInput(usual) && !bluetooth.contains(transport(usual)) { return usual }
    return ids(system, kAudioHardwarePropertyDevices).first { transport($0) == kAudioDeviceTransportTypeBuiltIn && hasInput($0) }
  }

  func open() -> Bool {
    close()
    guard let chosen = Self.choose(), let rate = read(chosen, kAudioDevicePropertyNominalSampleRate, 0.0), rate > 0 else { return false }
    // a tenth of a second at a time, or the most the device gives
    if let range = read(chosen, kAudioDevicePropertyBufferFrameSizeRange, AudioValueRange()) {
      var frames = UInt32(max(range.mMinimum, min(range.mMaximum, rate / 10)))
      var where_ = address(kAudioDevicePropertyBufferFrameSize)
      AudioObjectSetPropertyData(chosen, &where_, 0, nil, UInt32(MemoryLayout<UInt32>.size), &frames)
    }
    var made: AudioDeviceIOProcID?
    opening += 1
    let mine = opening
    // Core Audio hands a program 32-bit floats whatever the device has; the first channel is enough
    guard AudioDeviceCreateIOProcIDWithBlock(&made, chosen, sound, { [weak self, queue] _, input, _, _, _ in
      guard let first = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input)).first, let data = first.mData else { return }
      let channels = max(1, Int(first.mNumberChannels))
      let from = data.assumingMemoryBound(to: Float.self)
      let samples = (0..<Int(first.mDataByteSize) / MemoryLayout<Float>.size / channels).map { from[$0 * channels] }
      queue.async {
        guard let self, self.opening == mine else { return }
        samples.withUnsafeBufferPointer { if let start = $0.baseAddress { self.block(start, 1, samples.count, rate) } }
      }
    }) == noErr, let made else { return false }
    guard AudioDeviceStart(chosen, made) == noErr else {
      AudioDeviceDestroyIOProcID(chosen, made)
      return false
    }
    if watched.insert(chosen).inserted { watch(chosen, kAudioDevicePropertyNominalSampleRate, on: queue, changed) }
    device = chosen
    proc = made
    self.rate = rate
    return true
  }

  func close() {
    opening += 1
    guard let proc else { return }
    AudioDeviceStop(device, proc)
    AudioDeviceDestroyIOProcID(device, proc)
    self.proc = nil
  }
}

/// The other programs that record or play right now, as Core Audio lists them (macOS 14).
@available(macOS 14.0, *)
final class OtherSound {
  private let queue: DispatchQueue
  private let own: [String]
  private let changed: () -> Void
  private var watched = Set<AudioObjectID>()

  init(on queue: DispatchQueue, own: [String], changed: @escaping () -> Void) {
    self.queue = queue
    self.own = own
    self.changed = changed
    for selector in [kAudioHardwarePropertyProcessObjectList, kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDevices] {
      watch(system, selector, on: queue, changed)
    }
  }

  /// `recording`: anyone but this program has a microphone running (a call, a recording, dictation; macOS's own
  /// speech daemon too, but only while its input really runs). `playing`: whose sound plays, ours before anyone's.
  func look() -> (recording: Bool, playing: Playing?) {
    let here = ids(system, kAudioHardwarePropertyProcessObjectList)
    var recording = false
    var playing: Playing?
    for object in here {
      if !watched.contains(object) {
        watch(object, kAudioProcessPropertyIsRunningInput, on: queue, changed)
        watch(object, kAudioProcessPropertyIsRunningOutput, on: queue, changed)
      }
      guard let pid = read(object, kAudioProcessPropertyPID, pid_t(0)), pid != getpid() else { continue }
      if read(object, kAudioProcessPropertyIsRunningInput, UInt32(0)) != 0 { recording = true }
      if playing != .own && read(object, kAudioProcessPropertyIsRunningOutput, UInt32(0)) != 0 { playing = isOwn(object, pid) ? .own : .other }
    }
    // a process that went takes its listeners with it
    watched = Set(here)
    return (recording, playing)
  }

  /// One of our own (family.swift), or an app with one of Bubble AI's bundle ids.
  private func isOwn(_ object: AudioObjectID, _ pid: pid_t) -> Bool {
    let inside = programOf(getpid()).flatMap(appFolder)
    if isFamily(pid, app: getppid(), parent: parentOf, inOurApp: { one in inside.map { programOf(one)?.hasPrefix($0) == true } ?? false }) { return true }
    var where_ = address(kAudioProcessPropertyBundleID)
    var value: Unmanaged<CFString>?
    var size = UInt32(MemoryLayout<CFString?>.size)
    guard AudioObjectGetPropertyData(object, &where_, 0, nil, &size, &value) == noErr, let bundle = value?.takeRetainedValue() else { return false }
    return own.contains { (bundle as String).hasPrefix($0) }
  }
}
