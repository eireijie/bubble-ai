import SwiftUI
import UIKit
import XCTest
@testable import Wisp

/**
 * The chat's moving window of built messages, scrolled for real: all the way up, all the way down, and to a message
 * far off. Every step checks that what was on screen moved by what was scrolled and nothing else, and that only a
 * few pages are built.
 */
@MainActor
final class WindowScrollTests: XCTestCase {
  private final class Probe {
    var window = MessageWindow()
    var frames: [String: CGRect] = [:]
    var show: ((String) -> Void)?
    /** a finger on the list, which a test can't put there */
    var touch: () -> Void = {}
  }

  private struct Chat: View {
    var list: [Message]
    var probe: Probe
    @State private var window = MessageWindow()
    @State private var place = PlaceKeeper()

    var body: some View {
      let _ = probe.window = window
      ScrollViewReader { proxy in
        ScrollView {
          VStack(alignment: .leading, spacing: 0) {
            ForEach(list[window.range(list)]) { m in
              Text(m.body).font(.system(size: 15)).fixedSize(horizontal: false, vertical: true).padding(8)
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { probe.frames[m.id] = $0 }
                .onDisappear { probe.frames[m.id] = nil }
                .id(m.id)
            }
            Color.clear.frame(height: 1).id(Bottom.id)
          }
          .background { PlaceKeeperView(keeper: place) }
        }
        .readsMessages($window, list: list, place: place, when: true)
        .onChange(of: window, initial: true) { probe.touch = { place.touched($window, list) } }
        .onAppear { probe.show = { place.show($0, in: list, window: $window, proxy: proxy) } }
      }
    }
  }

  private var window: UIWindow?
  override func tearDown() async throws { window?.isHidden = true; window = nil }

  private func list(_ count: Int) -> [Message] {
    let words = "The venue has a step-free entrance, a room for thirty, and catering from the place next door. "
    return (0..<count).map { i in
      Message(id: "m\(i)", channelId: "c1", author: Actor(kind: .user, id: "u1"), body: "Message \(i): " + String(repeating: words, count: i % 7 == 3 ? 40 : i % 3), parts: [],
              createdAt: String(format: "2026-10-01T00:%06d", i + 1000))
    }
  }

  private func spin(_ seconds: Double = 0.02) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }

  private func open(_ list: [Message]) throws -> (Probe, UIScrollView) {
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene), probe = Probe()
    self.window = window
    window.rootViewController = UIHostingController(rootView: Chat(list: list, probe: probe))
    window.makeKeyAndVisible()
    spin(0.5)
    func find(_ v: UIView) -> UIScrollView? { v as? UIScrollView ?? v.subviews.lazy.compactMap(find).first }
    return (probe, try XCTUnwrap(find(window)))
  }

  private func top(_ s: UIScrollView) -> CGFloat { -s.adjustedContentInset.top }
  private func bottom(_ s: UIScrollView) -> CGFloat { max(top(s), s.contentSize.height + s.adjustedContentInset.bottom - s.bounds.height) }

  /** Scrolls by `step` a frame at a time until `done`; returns how many frames it took and the furthest anything on screen strayed. */
  private func scroll(_ s: UIScrollView, _ probe: Probe, by step: CGFloat, atMost: Int, until done: () -> Bool) -> (frames: Int, stray: CGFloat) {
    var stray: CGFloat = 0
    let screen = s.bounds
    for frame in 0..<atMost {
      if done() { return (frame, stray) }
      let before = probe.frames.filter { $0.value.maxY > 0 && $0.value.minY < screen.height }
      let from = s.contentOffset.y, to = min(max(from + step, top(s)), bottom(s))
      s.contentOffset.y = to
      probe.touch()
      spin()
      let moved = from - to
      func strayed() -> CGFloat { before.reduce(0) { most, was in probe.frames[was.key].map { max(most, abs($0.minY - was.value.minY - moved)) } ?? most } }
      // SwiftUI reports new places a moment before UIKit has the new size and offset: look again once both are in
      if strayed() > 1 { CATransaction.flush(); spin() }
      stray = max(stray, strayed())
    }
    return (atMost, stray)
  }

  func testReadingBackToTheStartAndDownAgain() throws {
    let list = list(400)
    let (probe, s) = try open(list)
    XCTAssertEqual(s.contentOffset.y, bottom(s), accuracy: 2, "opens at its end")
    // iOS 27 holds the opening position until the list is scrolled by a person or by SwiftUI; this counts, the steps below don't
    probe.show?("m399")
    spin(0.6)
    var most = 0
    let up = scroll(s, probe, by: -400, atMost: 500) { most = max(most, probe.window.built(list)); return probe.window.start(list) == 0 && s.contentOffset.y <= top(s) + 1 }
    print("SCROLL up: \(up.frames) frames, strayed \(up.stray) pt, at most \(most) built")
    XCTAssertEqual(probe.window.start(list), 0, "got to the start")
    XCTAssertLessThan(up.frames, 500)
    XCTAssertLessThan(up.stray, 2, "what's being read stays under the finger")
    let down = scroll(s, probe, by: 400, atMost: 500) { most = max(most, probe.window.built(list)); return probe.window.reachesEnd && s.contentOffset.y >= bottom(s) - 1 }
    print("SCROLL down: \(down.frames) frames, strayed \(down.stray) pt, at most \(most) built")
    XCTAssertTrue(probe.window.reachesEnd, "got to the end")
    XCTAssertLessThan(down.frames, 500)
    XCTAssertLessThan(down.stray, 2, "what's being read stays under the finger")
    XCTAssertLessThanOrEqual(most, MessageWindow.page * (MessageWindow.most + 1))
  }

  /** Thrown to the very top again and again, faster than rows can be laid out: still only a few pages at a time. */
  func testThrowingItToTheTopAndBottomPilesNothingUp() throws {
    let list = list(400)
    let (probe, s) = try open(list)
    probe.show?("m399")
    spin(0.6)
    var most = 0
    for up in [true, false] {
      var throwsLeft = 600
      while throwsLeft > 0 && (up ? probe.window.start(list) > 0 : !probe.window.reachesEnd) {
        s.contentOffset.y = up ? top(s) : bottom(s)
        probe.touch()
        spin(throwsLeft % 3 == 0 ? 0.001 : 0.012)
        most = max(most, probe.window.built(list))
        throwsLeft -= 1
      }
      XCTAssertGreaterThan(throwsLeft, 0, up ? "got to the start" : "got to the end")
    }
    print("SCROLL thrown: at most \(most) built")
    XCTAssertLessThanOrEqual(most, MessageWindow.page * (MessageWindow.most + 1))
  }

  /**
   * Messages that count for much and show little: a few of them make pages shorter than the screen, near both ends at
   * once. The window must come to rest, not go back and forth by itself. (An agent's tool calls did this, before
   * MessageWindow.weight left them out.)
   */
  func testPagesShorterThanTheScreenComeToRest() throws {
    var list = list(300)
    for i in list.indices {
      list[i].body = "Message \(i)"
      list[i].parts = Array(repeating: .task(taskId: "t"), count: 40)
    }
    let (probe, s) = try open(list)
    probe.show?("m150")
    spin(2.5)
    let rest = probe.window
    spin(1.5)
    XCTAssertEqual(probe.window, rest, "still moving by itself")
    XCTAssertGreaterThan(s.contentSize.height, 0)
    // tool calls themselves weigh nothing
    var reply = list[0]
    let plain = MessageWindow.weight(Message(id: "x", channelId: "c1", author: reply.author, body: reply.body, parts: [], createdAt: reply.createdAt))
    reply.parts = Array(repeating: .toolCall(name: "Read", line: "Read main.ts"), count: 60)
    XCTAssertEqual(MessageWindow.weight(reply), plain)
  }

  func testGoingToAMessageFarOff() throws {
    let list = list(400)
    let (probe, s) = try open(list)
    for id in ["m12", "m390", "m200", "m0", "m399"] {
      probe.show?(id)
      spin(1.6)
      let frame = try XCTUnwrap(probe.frames[id], "\(id) is built")
      print("SCROLL \(id) at \(Int(frame.minY))...\(Int(frame.maxY)) of \(Int(s.bounds.height))")
      XCTAssertTrue(frame.maxY > 0 && frame.minY < s.bounds.height - 30, "\(id) is on screen")
    }
  }
}
