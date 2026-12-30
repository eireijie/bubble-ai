// Hearing the mouse and keys without being able to change them: a listen-only tap can't swallow, alter or
// hold back anything. What bubble-hands sends an app goes to that app alone and isn't heard here, so only
// what the person does is. Watching and recording share one tap, which hears only what they need between
// them: with watching alone no key ever reaches this program.
import AppKit
import CoreGraphics
import Foundation

final class Tap {
  private let mine: Int
  /// `heard` is called on the tap's own thread and has to be quick. `only`: for tests, these processes' events and no
  /// others, so nothing its owner does on this Mac is heard. Nil when macOS doesn't allow it.
  init?(_ kinds: [CGEventType], only: Set<pid_t>?, _ heard: @escaping (CGEventType, CGEvent) -> Void) {
    guard let n = Ears.shared.add(kinds, only, heard) else { return nil }
    mine = n
  }
  /// Nothing more is heard once this returns, but for one event already on its way.
  func stop() { Ears.shared.remove(mine) }
}

private final class Ears {
  static let shared = Ears()
  private struct Client { let kinds: [CGEventType]; let only: Set<pid_t>?; let heard: (CGEventType, CGEvent) -> Void }
  private let lock = NSLock()
  private var clients: [Int: Client] = [:], last = 0, ear: Ear?
  /// what the tap in use hears
  private var hears: (kinds: Set<UInt32>, only: Set<pid_t>?) = ([], nil)

  func add(_ kinds: [CGEventType], _ only: Set<pid_t>?, _ heard: @escaping (CGEventType, CGEvent) -> Void) -> Int? {
    lock.lock(); defer { lock.unlock() }
    last += 1
    clients[last] = Client(kinds: kinds, only: only, heard: heard)
    if listen() { return last }
    clients[last] = nil
    _ = listen()
    return nil
  }
  func remove(_ n: Int) {
    lock.lock(); defer { lock.unlock() }
    if clients.removeValue(forKey: n) != nil { _ = listen() }
  }
  /// A new tap for what everyone needs now, in place of the last. One that hears just that already is left alone: a click
  /// made while one takes another's place is heard by neither, and watching joins a recording a moment after it carries on.
  private func listen() -> Bool {
    let kinds = Set(clients.values.flatMap(\.kinds).map(\.rawValue))
    // a test's processes, all of them; never everything because one of them said so
    let limits = clients.values.compactMap(\.only), only = limits.isEmpty ? nil : limits.reduce(Set()) { $0.union($1) }
    if ear != nil, !clients.isEmpty, hears == (kinds, only) { return true }
    ear?.stop()
    ear = nil
    guard !clients.isEmpty else { return true }
    hears = (kinds, only)
    ear = Ear(kinds.compactMap(CGEventType.init), only: only) { [unowned self] type, event in heard(type, event) }
    return ear != nil
  }
  private func heard(_ type: CGEventType, _ event: CGEvent) {
    lock.lock()
    let who = clients.values.filter { $0.kinds.contains(type) }
    lock.unlock()
    for c in who { c.heard(type, event) }
  }
}

/// One tap and the thread it's heard on.
private final class Ear {
  private let heard: (CGEventType, CGEvent) -> Void
  private var ports: [CFMachPort] = []
  private var loop: CFRunLoop?

  init?(_ kinds: [CGEventType], only: Set<pid_t>?, _ heard: @escaping (CGEventType, CGEvent) -> Void) {
    self.heard = heard
    let mask = kinds.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
    let me = Unmanaged.passUnretained(self).toOpaque()
    let call: CGEventTapCallBack = { _, type, event, me in
      if let me { Unmanaged<Ear>.fromOpaque(me).takeUnretainedValue().take(type, event) }
      return Unmanaged.passUnretained(event)
    }
    if let only {
      ports = only.compactMap { CGEvent.tapCreateForPid(pid: $0, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: mask, callback: call, userInfo: me) }
    } else {
      ports = [CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly, eventsOfInterest: mask, callback: call, userInfo: me)].compactMap { $0 }
    }
    guard !ports.isEmpty else { return nil }
    let ready = DispatchSemaphore(value: 0)
    // the thread keeps the tap alive until its loop has ended, so a late event never finds it gone
    let thread = Thread { [self] in
      for p in ports { CFRunLoopAddSource(CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, p, 0), .commonModes); CGEvent.tapEnable(tap: p, enable: true) }
      loop = CFRunLoopGetCurrent()
      ready.signal()
      CFRunLoopRun()
      ports.forEach(CFMachPortInvalidate)
    }
    thread.qualityOfService = .userInteractive
    thread.start()
    ready.wait()
  }

  private func take(_ type: CGEventType, _ event: CGEvent) {
    // macOS switches a tap off when this Mac was too busy to keep up: on again
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput { ports.forEach { CGEvent.tapEnable(tap: $0, enable: true) }; return }
    heard(type, event)
  }
  func stop() {
    ports.forEach { CGEvent.tapEnable(tap: $0, enable: false) }
    if let loop { CFRunLoopStop(loop) }
    loop = nil
  }
}
