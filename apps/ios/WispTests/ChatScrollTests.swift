import XCTest
@testable import Wisp

/**
 * The chat's scroll bookkeeping. The 0.1.16 watchdog kills (0x8BADF00D) were a long chat re-measuring
 * its lazy list over and over on the main thread; these pin down the pieces that keep that from happening.
 */
final class ChatScrollTests: XCTestCase {
  // MARK: the ↓ button's "away" state

  /** Runs distances through the band watcher and the hysteresis, as the chat does, from a starting state. */
  private func awayStates(_ distances: [CGFloat], from start: Bool = false) -> [Bool] {
    var away = start
    return distances.map { d in
      away = ChatScroll.away(ChatScroll.band(d), was: away)
      return away
    }
  }

  func testBands() {
    XCTAssertEqual(ChatScroll.band(0), .near)
    XCTAssertEqual(ChatScroll.band(ChatScroll.awayOff - 1), .near)
    XCTAssertEqual(ChatScroll.band(ChatScroll.awayOff), .between)
    XCTAssertEqual(ChatScroll.band(ChatScroll.awayOn), .between)
    XCTAssertEqual(ChatScroll.band(ChatScroll.awayOn + 1), .far)
    // a negative distance (overscroll at the end) is still at the end
    XCTAssertEqual(ChatScroll.band(-40), .near)
  }

  func testAwayTurnsOnFarAndOffNear() {
    XCTAssertEqual(awayStates([0, 100, 300, 400, 300, 250, 200, 0]), [false, false, false, true, true, true, false, false])
  }

  func testInBetweenKeepsWhatItWas() {
    XCTAssertFalse(ChatScroll.away(.between, was: false))
    XCTAssertTrue(ChatScroll.away(.between, was: true))
  }

  /** The old single threshold was 320: a height wobbling around it flipped the button every frame. */
  func testWobbleAroundTheOldThresholdNeverFlips() {
    let wobble: [CGFloat] = Array(repeating: [310, 330], count: 20).flatMap { $0 }
    XCTAssertEqual(Set(awayStates(wobble, from: false)), [false])
    XCTAssertEqual(Set(awayStates(wobble, from: true)), [true])
  }

  func testWobbleAroundEitherThresholdFlipsAtMostOnce() {
    let aroundOn: [CGFloat] = Array(repeating: [ChatScroll.awayOn - 5, ChatScroll.awayOn + 5], count: 20).flatMap { $0 }
    let on = awayStates(aroundOn)
    XCTAssertEqual(zip(on, on.dropFirst()).filter { $0 != $1 }.count, 1, "on once, then stays on")
    XCTAssertTrue(on.last!)

    let aroundOff: [CGFloat] = Array(repeating: [ChatScroll.awayOff + 5, ChatScroll.awayOff - 5], count: 20).flatMap { $0 }
    let off = awayStates(aroundOff, from: true)
    XCTAssertEqual(zip(off, off.dropFirst()).filter { $0 != $1 }.count, 1, "off once, then stays off")
    XCTAssertFalse(off.last!)
  }

  func testDistanceFromTheEnd() {
    XCTAssertEqual(ChatScroll.distance(contentHeight: 2000, offsetY: 1200, containerHeight: 800), 0)
    XCTAssertEqual(ChatScroll.distance(contentHeight: 2000, offsetY: 700, containerHeight: 800), 500)
    // a bottom content inset is part of what can be scrolled to
    XCTAssertEqual(ChatScroll.distance(contentHeight: 2000, offsetY: 1234, containerHeight: 800, bottomInset: 34), 0)
  }
}
