import SwiftUI

/** The live picture of one screen of an agent's computer, for as long as its view shows: about two frames a second, which feels no worse on a phone than more. */
@MainActor @Observable
final class LivePicture {
  enum State: Equatable { case connecting, live, dropped }

  private(set) var state = State.connecting
  private(set) var frame: Frame?
  private(set) var image: UIImage?
  /** why it isn't there, in the computer's own words, once it dropped */
  private(set) var why: String?
  /** a screen with a code: it has to be asked for, and what the computer said about the last one */
  private(set) var needsCode = false
  private(set) var codeError: String?

  /** the screen in its own pixels */
  var size: CGSize { frame.map { CGSize(width: $0.width, height: $0.height) } ?? .zero }

  #if DEBUG
  /** tests and pictures of screens show one frame without a server */
  func showForTests(_ data: Data) { show(Frame(image: data, width: 0, height: 0)) }
  #endif

  private func show(_ f: Frame) {
    guard let img = UIImage(data: f.image) else { return }
    show(f, img)
  }

  private func show(_ f: Frame, _ img: UIImage) {
    frame = f.width > 0 ? f : Frame(image: f.image, width: Int(img.size.width * img.scale), height: Int(img.size.height * img.scale))
    image = img
    state = .live
    why = nil
  }

  /** A fetched screenshot, decoded off the main thread, becomes the picture. Says whether it did. */
  private func decodeAndShow(_ f: Frame) async throws -> Bool {
    let img = await ScreenStreaming.image(f.image)
    try Task.checkCancellation()
    guard let img else { return false }
    show(f, img)
    return true
  }

  private func drop(_ because: String?) {
    image = nil; frame = nil
    if state == .live { state = .dropped }
    why = because
  }

  /** what the last run was showing (`run`'s `resuming`) */
  private var ran: AnyHashable?

  /**
   * Runs until its task is cancelled. `agent`: that agent's own screen. `resuming`: what is being shown; a run for
   * the same thing as the last one (the app came back to the front) keeps the last frame until a new one arrives,
   * anything else starts over from no picture.
   */
  func run(_ store: Store, _ c: Computer, agent: String?, resuming key: AnyHashable? = nil) async {
    if key == nil || key != ran {
      image = nil; frame = nil; why = nil; state = .connecting
    }
    ran = key
    needsCode = false
    if c.code != nil { return await runWithCode(store, c, agent: agent) }
    await pictures(store, c, agent: agent) { true }
  }

  /** Says whether at least one picture came through. */
  @discardableResult
  private func pictures(_ store: Store, _ c: Computer, agent: String?, while going: () -> Bool) async -> Bool {
    var good = false
    /** fetches in a row that failed: each waits longer before the next (ScreenStreaming.retryDelay) */
    var failures = 0
    while !Task.isCancelled, going() {
      do {
        let f = try await store.screen(c, maxAge: 1000, agent: agent)
        try Task.checkCancellation()
        if try await decodeAndShow(f) { good = true }
        failures = 0
      } catch {
        if Task.isCancelled { return good }
        drop(error.localizedDescription)
        failures += 1
        try? await Task.sleep(for: ScreenStreaming.retryDelay(failures: failures, base: .seconds(2)))
      }
      try? await Task.sleep(for: .milliseconds(450))
    }
    return good
  }

  /**
   * The "frames" transport: the device pushes full screens over the socket. Each is decoded off the main
   * thread; while one decodes, newer ones wait in a single slot and only the newest is decoded next, so a
   * slow phone skips frames instead of falling behind. Small messages (the device's errors) are read
   * straight away and never skipped. Says whether at least one good frame came through.
   */
  private func receiveFrames(_ ws: URLSessionWebSocketTask) async -> Bool {
    let gate = FrameGateBox()
    defer { gate.worker?.cancel() }
    receiving: while !Task.isCancelled {
      guard let m = try? await ws.receive(), !Task.isCancelled else { break }
      guard case .string(let text) = m else { continue }
      if text.utf8.count <= ScreenStreaming.inlineLimit {
        switch await ScreenStreaming.message(text) {
        case .error(let message):
          drop(message)
          break receiving
        case .frame(let f, let img):
          guard !Task.isCancelled else { break receiving }
          show(f, img); gate.good = true
        case .other: continue
        }
        continue
      }
      guard gate.slot.offer(text) else { continue }
      gate.worker = Task {
        var next: String? = text
        while let current = next, !Task.isCancelled {
          if case .frame(let f, let img) = await ScreenStreaming.message(current), !Task.isCancelled {
            show(f, img); gate.good = true
          }
          next = gate.slot.finished()
        }
      }
    }
    return gate.good
  }

  /**
   * A screen with a code: open it with the code (asked once while the app is open), and keep the
   * live view's socket open, which keeps it open. Its frames come over the socket; with Remote
   * Desktop the socket only holds the screen open and the picture comes from screenshots.
   */
  private func runWithCode(_ store: Store, _ c: Computer, agent: String?) async {
    guard let code = store.screenCodes[c.id] else { needsCode = true; return }
    codeError = nil
    /** sockets in a row that ended without a good frame: each waits longer before the next (ScreenStreaming.retryDelay) */
    var failures = 0
    while !Task.isCancelled {
      let view: Store.LiveView, ws: URLSessionWebSocketTask
      do {
        (view, ws) = try await store.openView(c, code: code, agent: agent)
      } catch let f as API.Failure where f.status == 403 {
        guard !Task.isCancelled else { return }
        // a wrong code, or too many: ask again with what the device said
        store.screenCodes[c.id] = nil
        drop(nil)
        codeError = f.message
        needsCode = true
        return
      } catch {
        if Task.isCancelled { return }
        drop(error.localizedDescription)
        failures += 1
        try? await Task.sleep(for: ScreenStreaming.retryDelay(failures: failures, base: .seconds(2)))
        continue
      }
      let good: Bool = await withTaskCancellationHandler {
        guard !Task.isCancelled else { return false }
        ws.resume()
        if view.transport == "frames" { return await receiveFrames(ws) }
        let drain = Task { while (try? await ws.receive()) != nil {} }
        let got = await pictures(store, c, agent: agent) { ws.state == .running }
        drain.cancel()
        return got
      } onCancel: {
        ws.cancel(with: .goingAway, reason: nil)
      }
      ws.cancel(with: .goingAway, reason: nil)
      if Task.isCancelled { return }
      drop(why)
      failures = good ? 0 : failures + 1
      try? await Task.sleep(for: ScreenStreaming.retryDelay(failures: failures))
    }
  }
}

/** The live view's frame slot and its decoding task, shared between the socket loop and the decoder. */
@MainActor private final class FrameGateBox {
  var slot = LatestOnly<String>()
  var worker: Task<Void, Never>?
  var good = false
}
