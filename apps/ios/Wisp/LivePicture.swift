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
    frame = f.width > 0 ? f : Frame(image: f.image, width: Int(img.size.width * img.scale), height: Int(img.size.height * img.scale))
    image = img
    state = .live
    why = nil
  }

  private func drop(_ because: String?) {
    image = nil; frame = nil
    if state == .live { state = .dropped }
    why = because
  }

  /** Runs until its task is cancelled. `agent`: that agent's own screen. */
  func run(_ store: Store, _ c: Computer, agent: String?) async {
    image = nil; frame = nil; why = nil; state = .connecting; needsCode = false
    if c.code != nil { return await runWithCode(store, c, agent: agent) }
    await pictures(store, c, agent: agent) { true }
  }

  private func pictures(_ store: Store, _ c: Computer, agent: String?, while going: () -> Bool) async {
    while !Task.isCancelled, going() {
      do {
        let f = try await store.screen(c, maxAge: 1000, agent: agent)
        try Task.checkCancellation()
        show(f)
      } catch {
        if Task.isCancelled { return }
        drop(error.localizedDescription)
        try? await Task.sleep(for: .seconds(2))
      }
      try? await Task.sleep(for: .milliseconds(450))
    }
  }

  /**
   * A screen with a code: open it with the code (asked once while the app is open), and keep the
   * live view's socket open, which keeps it open. Its frames come over the socket; with Remote
   * Desktop the socket only holds the screen open and the picture comes from screenshots.
   */
  private func runWithCode(_ store: Store, _ c: Computer, agent: String?) async {
    guard let code = store.screenCodes[c.id] else { needsCode = true; return }
    codeError = nil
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
        try? await Task.sleep(for: .seconds(2))
        continue
      }
      await withTaskCancellationHandler {
        guard !Task.isCancelled else { return }
        ws.resume()
        if view.transport == "frames" {
          struct Msg: Decodable { var type: String; var image: String?; var width: Int?; var height: Int?; var message: String? }
          while !Task.isCancelled {
            guard let m = try? await ws.receive(), !Task.isCancelled else { break }
            guard case .string(let text) = m, let msg = try? JSONDecoder().decode(Msg.self, from: Data(text.utf8)) else { continue }
            if msg.type == "error" { drop(msg.message); break }
            guard msg.type == "frame", let b64 = msg.image, let data = Data(base64Encoded: b64) else { continue }
            show(Frame(image: data, width: msg.width ?? 0, height: msg.height ?? 0))
          }
        } else {
          let drain = Task { while (try? await ws.receive()) != nil {} }
          await pictures(store, c, agent: agent) { ws.state == .running }
          drain.cancel()
        }
      } onCancel: {
        ws.cancel(with: .goingAway, reason: nil)
      }
      ws.cancel(with: .goingAway, reason: nil)
      if Task.isCancelled { return }
      drop(why)
      try? await Task.sleep(for: .seconds(1))
    }
  }
}
