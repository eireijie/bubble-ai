import SwiftUI
import XCTest
@testable import Wisp

/** What's pointed at, drawn: the cut pictures themselves, and (with PICTURES_DIR) the box and sent messages. */
@MainActor
final class PickPicturesTests: XCTestCase {
  /**
   * Drawn by SwiftUI itself, so nothing has to be in a window. Menus, scroll views and text fields don't draw this
   * way, so these are the pieces, not whole pages.
   */
  private func save(_ name: String, width: CGFloat = 390, _ view: some View) throws {
    guard let dir = ProcessInfo.processInfo.environment["PICTURES_DIR"], !dir.isEmpty else { throw XCTSkip("PICTURES_DIR isn't set") }
    for dark in [false, true] {
      let renderer = ImageRenderer(content: view.frame(width: width).background(Palette.ground).environment(\.colorScheme, dark ? .dark : .light))
      renderer.scale = 2
      let png = try XCTUnwrap(renderer.uiImage?.pngData())
      try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(dark ? "dark" : "light").png"))
    }
  }

  /** A pretend screen: a sheet of rows, 1280 by 800. */
  private func screen(_ tint: UIColor = .systemTeal) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: CGSize(width: 1280, height: 800), format: format).image { context in
      UIColor.white.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 1280, height: 800))
      for row in 0..<10 {
        (row == 0 ? tint : UIColor(white: row % 2 == 0 ? 0.93 : 0.98, alpha: 1)).setFill()
        context.fill(CGRect(x: 0, y: row * 80, width: 1280, height: 78))
        "Week \(row)   Invoice 4,250.00   November".draw(at: CGPoint(x: 24, y: row * 80 + 18), withAttributes: [.font: UIFont.systemFont(ofSize: 36), .foregroundColor: UIColor.black])
      }
    }
  }

  private func pixel(_ data: Data, _ x: Int, _ y: Int) throws -> (UInt8, UInt8, UInt8) {
    let image = try XCTUnwrap(UIImage(data: data)?.cgImage)
    var rgba = [UInt8](repeating: 0, count: 4)
    let context = try XCTUnwrap(CGContext(data: &rgba, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: -x, y: y - image.height + 1, width: image.width, height: image.height))
    return (rgba[0], rgba[1], rgba[2])
  }

  func testACutIsTheSizeAskedShowsThatPartAndPaintsOverWhatsPrivate() throws {
    // the frame on the phone needn't be the screen's own size
    let shot = PickPictures.snapshot(screen(.red), screen: ScreenSize(width: 2560, height: 1600))
    let data = try XCTUnwrap(shot.cut(ScreenRect(x: 0, y: 0, width: 800, height: 200), ScreenSize(width: 400, height: 100), [ScreenRect(x: 300, y: 40, width: 60, height: 30)]))
    let image = try XCTUnwrap(UIImage(data: data))
    XCTAssertEqual(image.cgImage?.width, 400)
    XCTAssertEqual(image.cgImage?.height, 100)
    let header = try pixel(data, 4, 4)
    XCTAssertGreaterThan(header.0, 200)
    XCTAssertLessThan(header.1, 80)
    for (x, y) in [(304, 44), (355, 66)] {
      let covered = try pixel(data, x, y)
      XCTAssertLessThan(covered.0, 60, "\(x),\(y)")
      XCTAssertLessThan(covered.1, 60, "\(x),\(y)")
    }
    let beside = try pixel(data, 380, 44)
    XCTAssertGreaterThan(beside.0, 200)
    XCTAssertNil(shot.cut(ScreenRect(x: 0, y: 0, width: 0, height: 0), ScreenSize(width: 1, height: 1), []))
  }

  func testTwoLooksAtAPlaceAreTheSameUntilSomethingThereChanges() throws {
    let size = ScreenSize(width: 1280, height: 800), before = screen()
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let after = UIGraphicsImageRenderer(size: before.size, format: format).image { context in
      before.draw(at: .zero)
      UIColor.red.setFill()
      context.fill(CGRect(x: 700, y: 600, width: 60, height: 20))
    }
    let was = PickPictures.snapshot(before, screen: size), now = PickPictures.snapshot(after, screen: size)
    // what a JPEG adds isn't a change
    let packed = PickPictures.snapshot(try XCTUnwrap(before.jpegData(compressionQuality: 0.75).flatMap(UIImage.init)), screen: size)
    XCTAssertTrue(packed.same(was, ScreenRect(x: 640, y: 400, width: 640, height: 400)))
    XCTAssertFalse(now.same(was, ScreenRect(x: 640, y: 400, width: 640, height: 400)))
    XCTAssertTrue(now.same(was, ScreenRect(x: 640, y: 0, width: 640, height: 400)))
    XCTAssertFalse(now.same(was, ScreenRect(x: 0, y: 0, width: 0, height: 0)))
  }

  private func pick(_ n: Int, _ name: String, fileId: String? = nil, kind: ScreenPick.Kind = .element) -> ScreenPick {
    let one = ScreenRect(x: 0, y: 0, width: 1, height: 1)
    return ScreenPick(id: "\(name)-\(n)", n: n, name: name, kind: kind, on: .init(kind: "computer", computerId: "c1", device: "Desk"), rect: one, part: one, fileId: fileId, at: "now")
  }

  private func picture(_ rect: ScreenRect) -> Data {
    PickPictures.snapshot(screen(), screen: ScreenSize(width: 1280, height: 800)).cut(rect, PointingGeometry.pieceSize(rect, longest: 1600), [])!
  }

  func testTheBoxWithChipsAndSuggestions() throws {
    let picks = [
      DraftPick(pick: pick(1, "Invoice"), image: picture(ScreenRect(x: 0, y: 0, width: 300, height: 200))),
      DraftPick(pick: pick(2, "A very long name for a thing that goes on"), image: picture(ScreenRect(x: 300, y: 80, width: 300, height: 200))),
      DraftPick(pick: pick(3, "Part of the screen", kind: .region)),
    ]
    // a chip's menu doesn't draw here, so each chip is its card around what the menu shows
    func chips(_ shown: [DraftPick], busy: Bool = false) -> some View {
      FlowLayout(spacing: 6) {
        ForEach(shown) { p in PickChipFrame(name: p.name, remove: busy ? nil : {}) { PickChipFace(pick: p, busy: busy) } }
      }.frame(maxWidth: .infinity, alignment: .leading)
    }
    try save("picks-box", VStack(alignment: .leading, spacing: 6) {
      chips(picks)
      PickSuggestions(picks: picks) { _ in }
      Text(PickText.tooMany).font(.caption).foregroundStyle(Palette.red)
      chips(Array(picks.prefix(1)), busy: true)
      HStack { Text("Message Scout").foregroundStyle(Palette.faint); Spacer() }
        .padding(16).background(Palette.control, in: RoundedRectangle(cornerRadius: 26))
    }.padding(12).environment(Store(loadSession: false)))
  }

  func testAMessageWithOneThreeAndFivePicks() throws {
    let store = Store(loadSession: false)
    store.me = User(id: "u1", email: "o@example.test", name: "You")
    func kept(_ n: Int) -> String {
      let id = "pictures-test-\(n)"
      _ = PickImages.decoded(id, picture(ScreenRect(x: Double(n * 60), y: Double((n % 3) * 160), width: n == 2 ? 200 : 600, height: n == 2 ? 600 : 300)), AttachmentThumbnail.maxPixelSize)
      return id
    }
    let names = ["Export CSV", "Invoice column", "November total", "A button with a long name that is cut", "Part of the screen"]
    let picks = names.enumerated().map { i, name in pick(i + 1, name, fileId: i == 4 ? nil : kept(i + 1)) }

    func message(_ id: String, _ body: String, _ shown: [ScreenPick]) -> Message {
      Message(id: id, channelId: "c1", threadId: nil, author: Actor(kind: .user, id: "u1"), body: body,
              parts: shown.compactMap { p in p.fileId.map { MessagePart.file(fileId: $0, name: "Thing.jpg") } } + [.screen(shown)], createdAt: "2026-12-28T10:00:00.000Z")
    }
    let messages = [message("m1", "What does 1 do?", [picks[0]]), message("m3", "Compare 1 against 2 and update 3", Array(picks.prefix(3))),
                    message("m5", "", picks), message("m0", "", [picks[4]])]
    try save("picks-messages", VStack(spacing: 8) {
      ForEach(messages) { MessageRow(message: $0, compact: false, replies: 0, thread: nil) }
    }.padding(.vertical, 12).environment(store))
  }

  func testAPickOpenedLarge() throws {
    var p = pick(2, "Invoice column")
    p.app = .init(name: "Numbers")
    p.text = "4,250.00\n3,980.00\n5,115.00"
    try save("picks-viewer", VStack(spacing: 24) {
      HStack { Spacer(); PickViewerButton(symbol: "square.and.arrow.down", label: "Download") {}; PickViewerButton(symbol: "xmark", label: "Close") {} }
      PickWords(app: "Numbers", words: PickWords.held(p))
      PickCaption(pick: p, many: true, previous: {}, next: nil)
    }.padding(16).background(Color.black.opacity(0.85)).environment(\.colorScheme, .dark))
  }
}
