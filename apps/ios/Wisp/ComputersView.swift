import ImageIO
import SwiftUI

// Small pieces of a computer's screen shared by several pages: the picture on a row or card, and the box
// for a screen's code. A computer's own page is ComputerPage.swift; the Computers tab is ComputersHome.swift.

/** The latest screen, refreshed every few seconds while it's visible. */
struct ScreenThumb: View {
  @Environment(Store.self) private var store
  /** its tab is shown and the app is in front: it only refreshes then, and keeps the last picture meanwhile */
  @Environment(\.paneActive) private var paneActive
  var computer: Computer
  /** where each agent has a screen of its own, whose to show */
  var agentId: String? = nil
  var radius: CGFloat = 18
  @State private var image: UIImage?

  /** a new computer, state, code or sign-in starts over from no picture */
  private var source: String { "\(computer.id):\(computer.status):\(computer.code ?? ""):\(store.session)" }

  var body: some View {
    let live = image != nil && computer.status == "ready" && computer.code == nil
    ZStack {
      RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Color(hex: 0x0D0D0F))
      if let image, live {
        Image(uiImage: image).resizable().scaledToFit()
      } else {
        Image(systemName: computer.code != nil ? "lock" : computer.status == "ready" ? "display" : "moon.zzz")
          .font(.system(size: radius > 14 ? 26 : 16))
          .foregroundStyle(Color.white.opacity(0.35))
      }
    }
    .aspectRatio(16 / 10, contentMode: .fit)
    .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Palette.hairline))
    .opacity(computer.isOnline ? 1 : 0.6)
    .onChange(of: source) { image = nil }
    .task(id: "\(source):\(paneActive)") {
      // a screen with a code opens only with it, from its own page
      guard paneActive, store.canViewComputers, computer.status == "ready", computer.code == nil else { return }
      while !Task.isCancelled {
        do {
          let f = try await store.screen(computer, maxAge: 5000, agent: computer.screenOf(agentId))
          try Task.checkCancellation()
          // a small picture: decoded off the main thread, no bigger than it's ever drawn
          let picture = await ScreenStreaming.image(f.image, maxPixels: ScreenStreaming.thumbPixels)
          try Task.checkCancellation()
          image = picture
        } catch {
          if Task.isCancelled { return }
          image = nil
        }
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
      }
    }
  }
}

/**
 * Screens arrive as big images: these turn them into pictures away from the main thread, and say how long
 * to wait before opening a screen again after it failed.
 */
enum ScreenStreaming {
  /** socket messages up to this size are read straight away (errors, notes); bigger ones are frames */
  static let inlineLimit = 16 * 1024
  /** the most pixels across a thumbnail needs: 320 points (the widest ScreenThumb) on a 3x screen */
  static let thumbPixels = 960
  static let maxRetryDelay: Duration = .seconds(30)

  enum Message: Sendable {
    case frame(Frame, UIImage)
    case error(String?)
    case other
  }

  /**
   * How long to wait before trying again after `failures` failures in a row: `base` for the first (and when
   * nothing failed), then doubling up to `cap`. A good frame sets the count back to zero.
   */
  static func retryDelay(failures: Int, base: Duration = .seconds(1), cap: Duration = maxRetryDelay) -> Duration {
    guard failures > 1 else { return min(base, cap) }
    var delay = base
    for _ in 1..<min(failures, 32) {
      delay *= 2
      if delay >= cap { return cap }
    }
    return delay
  }

  /** Image bytes as a picture ready to draw, decoded on a background thread; `maxPixels` shrinks it for small views. */
  static func image(_ data: Data, maxPixels: Int? = nil) async -> UIImage? {
    await Task.detached(priority: .userInitiated) { ScreenStreaming.decode(data, maxPixels: maxPixels) }.value
  }

  /** A socket message read and decoded on a background thread. */
  static func message(_ text: String) async -> Message {
    await Task.detached(priority: .userInitiated) { ScreenStreaming.read(text) }.value
  }

  static func read(_ text: String) -> Message {
    struct Msg: Decodable { var type: String; var image: String?; var width: Int?; var height: Int?; var message: String? }
    guard let msg = try? JSONDecoder().decode(Msg.self, from: Data(text.utf8)) else { return .other }
    if msg.type == "error" { return .error(msg.message) }
    guard msg.type == "frame", let b64 = msg.image, let data = Data(base64Encoded: b64), let img = decode(data, maxPixels: nil) else { return .other }
    return .frame(Frame(image: data, width: msg.width ?? Int(img.size.width), height: msg.height ?? Int(img.size.height)), img)
  }

  static func decode(_ data: Data, maxPixels: Int?) -> UIImage? {
    guard let maxPixels else {
      let img = UIImage(data: data)
      return img?.preparingForDisplay() ?? img
    }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixels,
    ]
    guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
    return UIImage(cgImage: cg)
  }
}

/**
 * One slot for work that arrives faster than it can be done: the first item starts at once; while it runs,
 * a newer item replaces any waiting one, and when the work finishes only the newest waiting item runs next.
 */
struct LatestOnly<Item> {
  private(set) var busy = false
  private(set) var waiting: Item?

  /** true: start on `item` now. false: it waits (replacing an older waiting item) until the current work finishes. */
  mutating func offer(_ item: Item) -> Bool {
    if busy { waiting = item; return false }
    busy = true
    return true
  }

  /** The current work is done: the item to do next, or nil (and the slot is free). */
  mutating func finished() -> Item? {
    guard let next = waiting else { busy = false; return nil }
    waiting = nil
    return next
  }
}

/** The box for a screen's code: six digits, or a password. Typed codes stay in memory only. */
struct ScreenCodeField: View {
  var kind: String
  @Binding var code: String
  var onSubmit: () -> Void = {}

  static func ready(_ kind: String?, _ code: String) -> Bool { kind == nil || (kind == "pin" ? code.count == 6 : !code.isEmpty) }

  var body: some View {
    RevealField(placeholder: kind == "pin" ? "6-digit PIN" : "Password", text: $code, label: "The screen's \(kind == "pin" ? "PIN" : "password")")
      .keyboardType(kind == "pin" ? .numberPad : .default)
      .textContentType(.oneTimeCode) // keeps iOS from offering to save it as a password
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(.go)
      .onSubmit { if Self.ready(kind, code) { onSubmit() } }
      .onChange(of: code) { _, v in
        if kind == "pin" {
          let digits = String(v.filter(\.isNumber).prefix(6))
          if digits != v { code = digits }
        } else if v.count > 200 { code = String(v.prefix(200)) }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 11)
      .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(.secondarySystemBackground)))
  }
}
