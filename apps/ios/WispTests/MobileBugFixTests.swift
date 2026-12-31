import SwiftUI
import XCTest
@testable import Wisp

/** Inputs that used to hang or crash: odd logo paths, repeated arrows in a team, slow pairing addresses. */
final class MobileBugFixTests: XCTestCase {
  // MARK: logo paths always finish

  private func square() -> Path {
    var p = Path()
    p.move(to: .zero)
    p.addLine(to: CGPoint(x: 10, y: 0))
    p.addLine(to: CGPoint(x: 10, y: 10))
    p.closeSubpath()
    return p
  }

  func testNormalPathUnchanged() {
    XCTAssertEqual(SVGShape.parse("M0 0L10 0L10 10Z"), square())
    XCTAssertEqual(SVGShape.parse("M0,0 l10,0 0,10 z"), square(), "relative commands and implicit lines")
  }

  func testCRLFSeparatesLikeASpace() {
    XCTAssertEqual(SVGShape.parse("M0 0\r\nL10 0\r\nL10 10\r\nZ"), square())
    XCTAssertEqual(SVGShape.parse("M0\r0L10\u{A0}0L10 10Z"), square())
  }

  func testStrayCharacterStops() {
    XCTAssertEqual(SVGShape.parse("M0 0L10 0L10 10Z # 5 5"), square())
    XCTAssertEqual(SVGShape.parse("M0 0L10 0L10 10Z ß 5 5"), square(), "a non-ASCII letter is not a command")
  }

  func testNumbersAfterZStop() {
    XCTAssertEqual(SVGShape.parse("M0 0L10 0L10 10Z 5 5"), square())
  }

  func testEmptyAndCutOffPaths() {
    XCTAssertTrue(SVGShape.parse("").isEmpty)
    XCTAssertTrue(SVGShape.parse(" \r\n ").isEmpty)
    _ = SVGShape.parse("M0 0A1 1 0 1") // an arc cut off after its first flag
    _ = SVGShape.parse("M0 0A1 1 0 1 1")
  }

  func testParsedIsCachedAndMatches() {
    let d = "M0 0L10 0L10 10Z"
    XCTAssertEqual(SVGShape.parsed(d), square())
    XCTAssertEqual(SVGShape.parsed(d), square())
    let shape = SVGShape(box: CGRect(x: 0, y: 0, width: 10, height: 10), commands: d + "\r\n5 5")
    XCTAssertEqual(shape.path(in: CGRect(x: 0, y: 0, width: 10, height: 10)), square())
  }

  // MARK: teams with repeated ids don't trap

  private func step(_ id: String, nexts: [String] = [], inputs: [String] = []) -> ChannelTeam.Step {
    .init(id: id, kind: .do, action: id, sendBackTo: nil, nexts: nexts, inputs: inputs, agentId: "nova")
  }

  func testInsertingAfterRepeatedNext() {
    let raw = ChannelTeam(nodes: [], edges: [], roles: [], steps: [step("a", nexts: ["b", "b"]), step("b", inputs: ["a", "a"])])
    let t = raw.inserting(step("c"), after: "a")
    XCTAssertEqual(t.step("a")?.nexts, ["c"])
    XCTAssertEqual(t.step("c")?.nexts, ["b"])
    XCTAssertEqual(ChannelTeam.stepOrder(t.steps!).map(\.id), ["a", "c", "b"])
  }

  func testRepeatedStepIds() {
    let steps = [step("a", nexts: ["b"]), step("b"), step("b")]
    let t = ChannelTeam(nodes: [], edges: [], roles: [], steps: steps)
    _ = ChannelTeam.stepGraph(steps)
    _ = ChannelTeam.startSteps(steps)
    XCTAssertEqual(ChannelTeam.stepOrder(steps).map(\.id), ["a", "b"])
    XCTAssertEqual(t.stepsProblem, "Two steps share an id.")
  }

  // MARK: pairing answers as soon as the order allows

  private func elapsed(_ work: () async -> Int?) async -> (Int?, Duration) {
    let clock = ContinuousClock()
    let start = clock.now
    let result = await work()
    return (result, clock.now - start)
  }

  func testFirstAnsweringDoesNotWaitForSlowLaterAddresses() async {
    let (pick, took) = await elapsed {
      await Pairing.firstAnswering(3) { i in
        if i == 0 { return true }
        try? await Task.sleep(for: .seconds(5))
        return true
      }
    }
    XCTAssertEqual(pick, 0)
    XCTAssertLessThan(took, .seconds(2), "the slow addresses are cancelled")
  }

  func testFirstAnsweringKeepsTheQROrder() async {
    let pick = await Pairing.firstAnswering(3) { i in
      if i == 0 { try? await Task.sleep(for: .milliseconds(200)); return true }
      return true
    }
    XCTAssertEqual(pick, 0, "an earlier address that answers wins over a faster later one")
  }

  func testFirstAnsweringSkipsFailures() async {
    let (pick, took) = await elapsed {
      await Pairing.firstAnswering(3) { i in
        if i == 0 { return false }
        if i == 1 { return true }
        try? await Task.sleep(for: .seconds(5))
        return true
      }
    }
    XCTAssertEqual(pick, 1)
    XCTAssertLessThan(took, .seconds(2))
    let none = await Pairing.firstAnswering(2) { _ in false }
    XCTAssertNil(none)
    let empty = await Pairing.firstAnswering(0) { _ in true }
    XCTAssertNil(empty)
  }
}
