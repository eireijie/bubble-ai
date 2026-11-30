import XCTest
import SwiftUI
@testable import Wisp

/** Hidden tabs and a backgrounded app stop polling and live screens; live screens decode off the main thread and back off. */
final class ScreenPauseTests: XCTestCase {
  func testOnlyTheShownTabOfAnAppInFrontIsActive() {
    XCTAssertTrue(PaneActivity.active(scene: .active))
    XCTAssertTrue(PaneActivity.active(scene: .active, selected: true, parent: true))
    XCTAssertFalse(PaneActivity.active(scene: .active, selected: false))
    XCTAssertFalse(PaneActivity.active(scene: .inactive, selected: true))
    XCTAssertFalse(PaneActivity.active(scene: .background, selected: true))
    // the app-wide value (RootView) already said no
    XCTAssertFalse(PaneActivity.active(scene: .active, selected: true, parent: false))
  }

  func testRetryDelayDoublesUpToTheCapAndStartsAtTheBase() {
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 0), .seconds(1))
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 1), .seconds(1))
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 2), .seconds(2))
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 3), .seconds(4))
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 5), .seconds(16))
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 6), .seconds(30))
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 10_000), .seconds(30))
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 1, base: .seconds(2)), .seconds(2))
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 3, base: .seconds(2)), .seconds(8))
    XCTAssertEqual(ScreenStreaming.retryDelay(failures: 1, base: .seconds(60)), .seconds(30))
  }

  func testOnlyTheNewestWaitingFrameIsDecodedNext() {
    var slot = LatestOnly<Int>()
    XCTAssertTrue(slot.offer(1))
    XCTAssertFalse(slot.offer(2))
    XCTAssertFalse(slot.offer(3))
    XCTAssertEqual(slot.waiting, 3)
    XCTAssertEqual(slot.finished(), 3)
    XCTAssertTrue(slot.busy)
    XCTAssertNil(slot.finished())
    XCTAssertFalse(slot.busy)
    XCTAssertTrue(slot.offer(4))
  }

  private func png(width: Int, height: Int) -> Data {
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    return UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { ctx in
      UIColor.systemBlue.setFill()
      ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    }.pngData()!
  }

  func testSocketMessagesAreReadAsFramesErrorsOrNothing() {
    let data = png(width: 40, height: 25)
    let frame = #"{"type":"frame","image":"\#(data.base64EncodedString())","width":1600,"height":1000}"#
    guard case .frame(let f, let img) = ScreenStreaming.read(frame) else { return XCTFail("not a frame") }
    XCTAssertEqual(f.width, 1600)
    XCTAssertEqual(f.height, 1000)
    XCTAssertEqual(img.size.width, 40)
    // without sizes, the picture's own
    guard case .frame(let g, _) = ScreenStreaming.read(#"{"type":"frame","image":"\#(data.base64EncodedString())"}"#) else { return XCTFail("not a frame") }
    XCTAssertEqual(g.width, 40)
    XCTAssertEqual(g.height, 25)

    guard case .error(let message) = ScreenStreaming.read(#"{"type":"error","message":"The screen is locked"}"#) else { return XCTFail("not an error") }
    XCTAssertEqual(message, "The screen is locked")
    XCTAssertLessThan(#"{"type":"error","message":"The screen is locked"}"#.utf8.count, ScreenStreaming.inlineLimit)

    guard case .other = ScreenStreaming.read("not json") else { return XCTFail() }
    guard case .other = ScreenStreaming.read(#"{"type":"frame","image":"%%%"}"#) else { return XCTFail() }
    guard case .other = ScreenStreaming.read(#"{"type":"hello"}"#) else { return XCTFail() }
  }

  func testThumbnailsShrinkBigScreensButNeverGrowSmallOnes() async throws {
    let big = await ScreenStreaming.image(png(width: 2400, height: 1500), maxPixels: ScreenStreaming.thumbPixels)
    XCTAssertEqual(try XCTUnwrap(big?.cgImage).width, 960)
    XCTAssertEqual(try XCTUnwrap(big?.cgImage).height, 600)
    let small = await ScreenStreaming.image(png(width: 300, height: 200), maxPixels: ScreenStreaming.thumbPixels)
    XCTAssertEqual(try XCTUnwrap(small?.cgImage).width, 300)
    let full = await ScreenStreaming.image(png(width: 2400, height: 1500))
    XCTAssertEqual(full?.size.width, 2400)
    let junk = await ScreenStreaming.image(Data("nope".utf8))
    XCTAssertNil(junk)
  }
}
