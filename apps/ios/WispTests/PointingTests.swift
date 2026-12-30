import XCTest
@testable import Wisp

/** The web's pointing tests (geometry, picks, pointer), for a finger. */
final class PointingGeometryTests: XCTestCase {
  private let screen = ScreenSize(width: 1280, height: 800)

  func testAFingerMapsToTheScreensPixelsWhateverSizeThePictureIsShownAt() {
    let box = CGRect(x: 100, y: 50, width: 640, height: 400)
    XCTAssertEqual(PointingGeometry.pointerOn(CGPoint(x: 100, y: 50), picture: box, screen: screen)?.at, ScreenPoint(x: 0, y: 0))
    let middle = PointingGeometry.pointerOn(CGPoint(x: 420, y: 250), picture: box, screen: screen)
    XCTAssertEqual(middle?.fx, 0.5)
    XCTAssertEqual(middle?.at, ScreenPoint(x: 640, y: 400))
    XCTAssertEqual(PointingGeometry.pointerOn(CGPoint(x: 740, y: 450), picture: box, screen: screen)?.at, ScreenPoint(x: 1280, y: 800))
    for off in [CGPoint(x: 99, y: 100), CGPoint(x: 741, y: 100), CGPoint(x: 400, y: 49), CGPoint(x: 400, y: 451)] {
      XCTAssertNil(PointingGeometry.pointerOn(off, picture: box, screen: screen))
    }
    XCTAssertNil(PointingGeometry.pointerOn(.zero, picture: .zero, screen: screen))
  }

  func testADragThatLeavesThePictureStopsAtItsEdge() {
    let box = CGRect(x: 100, y: 50, width: 640, height: 400)
    XCTAssertEqual(PointingGeometry.pinnedOn(CGPoint(x: 20, y: 250), picture: box, screen: screen), ScreenPoint(x: 0, y: 400))
    XCTAssertEqual(PointingGeometry.pinnedOn(CGPoint(x: 900, y: 900), picture: box, screen: screen), ScreenPoint(x: 1280, y: 800))
    XCTAssertEqual(PointingGeometry.pinnedOn(CGPoint(x: 420, y: -5), picture: box, screen: screen), ScreenPoint(x: 640, y: 0))
  }

  func testARectOnTheScreenLandsWhereThePictureShowsIt() {
    let box = CGRect(x: 100, y: 50, width: 640, height: 400)
    let r = ScreenRect(x: 640, y: 400, width: 128, height: 80)
    XCTAssertEqual(PointingGeometry.onView(r, picture: box, screen: screen, layer: CGPoint(x: 80, y: 30)), CGRect(x: 340, y: 220, width: 64, height: 40))
    XCTAssertEqual(PointingGeometry.onView(r, picture: box, screen: screen, layer: CGPoint(x: 80, y: 30), scale: 2), CGRect(x: 170, y: 110, width: 32, height: 20))
  }

  func testRectsAreWholePixelsInsideTheScreenWhicheverWayTheyWereDragged() {
    XCTAssertEqual(PointingGeometry.spanning(ScreenPoint(x: 300, y: 200), ScreenPoint(x: 100, y: 250)), ScreenRect(x: 100, y: 200, width: 200, height: 50))
    XCTAssertEqual(PointingGeometry.clipTo(ScreenRect(x: -10.4, y: 790, width: 100, height: 40), screen: screen), ScreenRect(x: 0, y: 790, width: 90, height: 10))
    XCTAssertEqual(PointingGeometry.clipTo(ScreenRect(x: 2000, y: 0, width: 5, height: 5), screen: screen), ScreenRect(x: 1280, y: 0, width: 0, height: 5))
    XCTAssertEqual(PointingGeometry.partOf(ScreenRect(x: 320, y: 200, width: 640, height: 400), screen: screen), ScreenRect(x: 0.25, y: 0.25, width: 0.5, height: 0.5))
  }

  func testThePatchAroundATapAndTheViewAroundAPickStayOnTheScreen() {
    XCTAssertEqual(PointingGeometry.patchAt(ScreenPoint(x: 640, y: 400), screen: screen), ScreenRect(x: 520, y: 320, width: 240, height: 160))
    XCTAssertEqual(PointingGeometry.patchAt(ScreenPoint(x: 5, y: 795), screen: screen), ScreenRect(x: 0, y: 640, width: 240, height: 160))
    XCTAssertEqual(PointingGeometry.patchAt(ScreenPoint(x: 5, y: 5), screen: ScreenSize(width: 100, height: 60)), ScreenRect(x: 0, y: 0, width: 100, height: 60))
    XCTAssertEqual(PointingGeometry.around(ScreenRect(x: 600, y: 380, width: 80, height: 32), screen: screen), ScreenRect(x: 320, y: 186, width: 640, height: 420))
    XCTAssertEqual(PointingGeometry.around(ScreenRect(x: 10, y: 10, width: 80, height: 32), screen: screen), ScreenRect(x: 0, y: 0, width: 640, height: 420))
    XCTAssertEqual(PointingGeometry.around(ScreenRect(x: 0, y: 0, width: 1280, height: 800), screen: screen), ScreenRect(x: 0, y: 0, width: 1280, height: 800))
  }

  func testAPictureIsNeverLongerThanItsSideAllowsAndNeverBlownUp() {
    XCTAssertEqual(PointingGeometry.pieceSize(ScreenRect(x: 0, y: 0, width: 3200, height: 1600), longest: 1600), ScreenSize(width: 1600, height: 800))
    XCTAssertEqual(PointingGeometry.pieceSize(ScreenRect(x: 0, y: 0, width: 100, height: 40), longest: 1600), ScreenSize(width: 100, height: 40))
    XCTAssertEqual(PointingGeometry.pieceSize(ScreenRect(x: 0, y: 0, width: 4000, height: 1), longest: 1280), ScreenSize(width: 1280, height: 1))
  }

  func testAPrivateBoxIsCoveredALittleWiderThanItIsAndOnlyWhereThePictureHasIt() {
    let piece = ScreenRect(x: 100, y: 100, width: 200, height: 100), size = ScreenSize(width: 100, height: 50)
    XCTAssertEqual(PointingGeometry.covers([ScreenRect(x: 150, y: 120, width: 40, height: 20)], in: piece, size: size), [ScreenRect(x: 24, y: 9, width: 22, height: 12)])
    // half outside: covered to the picture's edge
    XCTAssertEqual(PointingGeometry.covers([ScreenRect(x: 280, y: 190, width: 100, height: 40)], in: piece, size: size), [ScreenRect(x: 89, y: 44, width: 11, height: 6)])
    XCTAssertEqual(PointingGeometry.covers([ScreenRect(x: 600, y: 600, width: 40, height: 20), ScreenRect(x: 150, y: 120, width: 0, height: 20)], in: piece, size: size), [])
  }

  private let button = PageElement(url: "https://till.maplestreet.example/sales?token=secret#x", title: "Monthly sales", role: "button", name: "Export CSV", selector: "#x",
                                   rect: ScreenRect(x: 548, y: 73, width: 100, height: 32), path: ["Monthly sales", "toolbar"], can: ["press"])
  private let rect = ScreenRect(x: 548, y: 73, width: 100, height: 32)
  private func made(_ element: PageElement?, sure: Double = 1, agentId: String? = nil) -> ScreenPick {
    PointingGeometry.makePick(id: "pick-1", n: 1, computerId: "cmp_view", device: "Scout's computer", agentId: agentId, screen: screen, rect: rect, element: element, sure: sure, at: "2026-12-24T12:00:00.000Z")
  }

  func testAPickSaysWhatThePageSaidWhereAndOnWhichComputer() throws {
    let pick = made(button)
    XCTAssertEqual(pick, ScreenPick(id: "pick-1", n: 1, name: "Export CSV", kind: .element, on: .init(kind: "computer", computerId: "cmp_view", device: "Scout's computer"),
                                    window: .init(title: "Monthly sales"), url: "https://till.maplestreet.example/sales",
                                    element: .init(role: "button", name: "Export CSV", path: ["Monthly sales", "toolbar"], can: ["press"]), readBy: "page",
                                    rect: rect, part: ScreenRect(x: 548.0 / 1280, y: 73.0 / 800, width: 100.0 / 1280, height: 32.0 / 800), at: "2026-12-24T12:00:00.000Z"))
    // nothing empty goes: the server refuses a null where it expects nothing
    let sent = try XCTUnwrap(String(data: JSONEncoder().encode(pick), encoding: .utf8))
    XCTAssertFalse(sent.contains("null"), sent)
    XCTAssertFalse(sent.contains("agentId"), sent)
    XCTAssertEqual(made(button, agentId: "a1").on.agentId, "a1")
  }

  func testWhatIsntInTheBrowserSaysItsAppAndWindow() {
    let calc = Inspection.Window(id: 7, title: "Budget", app: "Calc")
    func made(_ element: PageElement?, _ window: Inspection.Window?) -> ScreenPick {
      PointingGeometry.makePick(id: "pick-1", n: 1, computerId: "c", device: "Desk", screen: screen, rect: rect, element: element, window: window, sure: 1, at: "")
    }
    let sum = made(PageElement(role: "button", name: "Sum", app: "Calc"), calc)
    XCTAssertEqual(sum.app, .init(name: "Calc"))
    XCTAssertEqual(sum.window, .init(title: "Budget", id: 7))
    XCTAssertEqual(sum.readBy, "app")
    XCTAssertNil(sum.url)
    // a part of it, or where nothing says more than the window
    let part = made(nil, calc)
    XCTAssertEqual(part.kind, .region)
    XCTAssertEqual(part.name, "Part of Calc")
    XCTAssertEqual(part.window?.title, "Budget")
    XCTAssertNil(part.readBy)
    // in the browser it's still the page's
    let page = made(button, .init(id: 2, title: "Chromium", app: "Chromium", url: "https://till.maplestreet.example/"))
    XCTAssertNil(page.app)
    XCTAssertEqual(page.window, .init(title: "Monthly sales", id: 2))
    XCTAssertEqual(page.url, "https://till.maplestreet.example/sales")
    XCTAssertEqual(page.readBy, "page")
  }

  func testARegionMakesNothingUpAndAnUnnamedThingIsCalledByWhatItIs() {
    let region = made(nil, sure: 0.3)
    XCTAssertEqual(region.kind, .region)
    XCTAssertEqual(region.name, "Part of the screen")
    XCTAssertNil(region.element); XCTAssertNil(region.readBy); XCTAssertNil(region.url); XCTAssertNil(region.window); XCTAssertNil(region.text)
    var unnamed = button
    unnamed.name = ""
    XCTAssertEqual(made(unnamed).name, "Button")
  }

  func testAPickNeverCarriesAPasswordBoxsWords() throws {
    var box = button
    box.role = "textbox"; box.name = "Password"; box.value = "hunter2"; box.secret = true
    let pick = made(box)
    XCTAssertFalse(try XCTUnwrap(String(data: JSONEncoder().encode(pick), encoding: .utf8)).contains("hunter2"))
    XCTAssertNil(pick.element)
  }

  func testAPickKeepsWithinTheContractWhateverAPageSays() {
    var huge = button
    huge.name = String(repeating: "x", count: 900)
    huge.path = Array(repeating: String(repeating: "p", count: 400), count: 30)
    huge.can = Array(repeating: "press", count: 30)
    huge.value = String(repeating: "v", count: 5000)
    let pick = made(huge)
    XCTAssertLessThanOrEqual(pick.name.utf16.count, 120)
    XCTAssertEqual(pick.element?.name.count, 300)
    XCTAssertEqual(pick.element?.value?.count, 1000)
    XCTAssertEqual(pick.element?.path.count, 12)
    XCTAssertEqual(pick.element?.path.first?.count, 120)
    XCTAssertEqual(pick.element?.can.count, 8)
    XCTAssertEqual(PointingGeometry.cut("a👍b", 2), "a")
  }

  func testEveryPickHasAnIdOfItsOwn() {
    let ids = Set((0..<200).map { _ in PointingGeometry.pickId() })
    XCTAssertEqual(ids.count, 200)
    XCTAssertTrue(ids.allSatisfy { $0.count <= 60 })
  }

  func testTheTagIsTheKindAndTheName() {
    XCTAssertEqual(PointingGeometry.tagText(button), "Button · Export CSV")
    var el = button
    el.role = "table"; el.name = "Prices"
    XCTAssertEqual(PointingGeometry.tagText(el), "Table · Prices")
    el.role = "image"; el.name = ""
    XCTAssertEqual(PointingGeometry.tagText(el), "Picture")
    el.role = "div"; el.name = "Total due"
    XCTAssertEqual(PointingGeometry.tagText(el), "Text · Total due")
    el.role = "section"; el.name = ""
    XCTAssertEqual(PointingGeometry.tagText(el), "Area")
    el.secret = true; el.name = "Password"
    XCTAssertEqual(PointingGeometry.tagText(el), "Private")
    XCTAssertEqual(PointingGeometry.tagText(nil), "Area")
  }
}

/** A pointing over a pretend computer whose answers come when the test says. */
@MainActor
private final class Pretend {
  var asked: [(ask: InspectAsk, answer: (Inspection) -> Void)] = []
  /** where the private boxes are, once asked after a tap; nil: this computer can't say */
  var boxes: [ScreenRect]? = []
  var boxesFail = false
  /** what's said of the places asked about, one after the other; then `boxes` */
  var places: [Inspection] = []
  /** what the screen shows, as one grey: another one is another screen */
  var shows: UInt8 = 0
  /** runs as the screen is photographed; nil: it can't be */
  var photographed: (() -> Void)?
  private(set) var around: [InspectAsk] = []
  /** drags whose question is still to come */
  var drags = 0
  private struct Failed: Error {}
  private static func never() async throws -> Inspection { throw Failed() }
  var done: [[DraftPick]] = []
  var cancelled = 0
  var shots = 0
  var time = Date(timeIntervalSince1970: 1_000)
  let screen = ScreenSize(width: 1280, height: 800)
  private(set) var pointing: Pointing!

  /** The screen as it is now: the text says which one it was, and what was cut from it. */
  private func shot() -> PointingSnapshot {
    shots += 1
    let (shot, grey) = (shots, shows)
    return PointingSnapshot(cut: { r, size, covers in
      Data("shot\(shot):\(Int(r.x)),\(Int(r.y)),\(Int(r.width))x\(Int(r.height))@\(Int(size.width))x\(Int(size.height))\(covers.map { " cover \(Int($0.x)),\(Int($0.y)),\(Int($0.width))x\(Int($0.height))" }.joined())".utf8)
    }, look: { _ in [grey] })
  }

  /** `photos`: the screen can be asked for as it is, not only as the live picture last showed it */
  init(settle: Double = 0, patience: Double = 4, agentId: String? = nil, photos: Bool = false) {
    let photograph: @MainActor (ScreenSize) async -> PointingSnapshot? = { [weak self] _ in
      guard let self, let photographed else { return nil }
      photographed()
      return shot()
    }
    pointing = Pointing(computer: .init(id: "cmp_view", name: "Scout's computer", agentId: agentId), screen: { [screen] in screen },
      // a test can be over with a question still to come: that one finds nobody
      inspect: { [weak self] ask in
        guard let self else { throw Failed() }
        // after a tap it's asked where the private boxes around it are; a drag asks that at once, and the test answers
        if ask.rect != nil, drags == 0 { around.append(ask); return boxesFail ? try await Self.never() : places.isEmpty ? Inspection(secrets: boxes) : places.removeFirst() }
        if ask.rect != nil { drags -= 1 }
        return await withCheckedContinuation { c in asked.append((ask, { c.resume(returning: $0) })) }
      },
      snapshot: { [weak self] in self?.shot() },
      photograph: photos ? photograph : nil,
      done: { [weak self] in self?.done.append($0) }, cancel: { [weak self] in self?.cancelled += 1 },
      timing: .init(patience: patience, settle: settle), now: { [weak self] in self?.time ?? Date() })
  }

  /** The screen is shown at its own size, so a point in the view is that pixel. */
  func spot(_ x: Double, _ y: Double) -> Pointing.Spot { .on(CGPoint(x: x, y: y), picture: CGRect(x: 0, y: 0, width: 1280, height: 800), screen: screen) }

  func press(_ x: Double, _ y: Double) {
    pointing.down(spot(x, y))
    pointing.release(spot(x, y))
  }

  func drag(_ from: (Double, Double), _ to: (Double, Double)) {
    if abs(from.0 - to.0) >= 8, abs(from.1 - to.1) >= 8 { drags += 1 }
    pointing.down(spot(from.0, from.1))
    pointing.move(spot(to.0, to.1))
    pointing.release(spot(to.0, to.1))
  }

  func until(_ condition: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async {
    for _ in 0..<500 where !condition() { try? await Task.sleep(for: .milliseconds(2)) }
    XCTAssertTrue(condition(), "it never happened", file: file, line: line)
  }

  /** Lets whatever's queued run. */
  func rest() async { try? await Task.sleep(for: .milliseconds(30)) }

  /** The button under a point, as the computer would say: 100×40 cells of a grid. */
  static func cell(_ x: Double, _ y: Double) -> PageElement {
    let col = (x / 100).rounded(.down), row = (y / 40).rounded(.down)
    return element("B\(Int(col))-\(Int(row))", ScreenRect(x: col * 100, y: row * 40, width: 100, height: 40))
  }

  static func element(_ name: String, _ rect: ScreenRect, role: String = "button", secret: Bool? = nil) -> PageElement {
    PageElement(url: "https://shop.example/sales", title: "Sales", role: role, name: name, rect: rect, path: [], can: ["press"], secret: secret)
  }

  /** Tap a point and answer what's there; a moment passes before the next. */
  func pick(_ x: Double, _ y: Double, _ answer: Inspection? = nil) async {
    let before = asked.count
    press(x, y)
    await until { asked.count > before }
    asked[before].answer(answer ?? Inspection(element: Self.cell(x, y)))
    await rest()
    time += 1
  }

  var names: [String] { done.first?.map(\.name) ?? [] }
  static func words(_ d: Data?) -> String? { d.map { String(decoding: $0, as: UTF8.self) } }
}

@MainActor
final class PointingTests: XCTestCase {
  func testATapThatLandsAsPointingOpensIsIgnored() async {
    let p = Pretend(settle: 0.5)
    p.press(30, 10)
    await p.rest()
    XCTAssertEqual(p.asked.count, 0)
    XCTAssertEqual(p.pointing.picks.count, 0)
    p.time += 0.5
    await p.pick(30, 10)
    XCTAssertEqual(p.pointing.picks.count, 1)
  }

  func testWhatIsTappedIsNumberedWithAPictureFromThatMomentAndHandedOverOnDone() async throws {
    let p = Pretend()
    await p.pick(30, 10)
    await p.pick(230, 50)
    XCTAssertEqual(p.pointing.picks.map(\.n), [1, 2])
    XCTAssertEqual(p.pointing.picks.map(\.at), [ScreenPoint(x: 0, y: 0), ScreenPoint(x: 200, y: 40)])
    XCTAssertEqual(p.pointing.said, "Picked 2: Button · B2-1")
    p.pointing.finish()
    let picks = try XCTUnwrap(p.done.first)
    XCTAssertEqual(picks[0].pick.n, 1)
    XCTAssertEqual(picks[0].name, "B0-0")
    XCTAssertEqual(picks[0].pick.kind, .element)
    XCTAssertEqual(picks[0].pick.on, .init(kind: "computer", computerId: "cmp_view", device: "Scout's computer"))
    XCTAssertEqual(picks[0].pick.rect, ScreenRect(x: 0, y: 0, width: 100, height: 40))
    XCTAssertEqual(picks[0].pick.sure, 1)
    XCTAssertEqual(picks[0].pick.readBy, "page")
    XCTAssertNil(picks[0].pick.hidden)
    XCTAssertEqual(picks[1].name, "B2-1")
    XCTAssertEqual(Pretend.words(picks[0].image), "shot1:0,0,100x40@100x40")
    XCTAssertEqual(Pretend.words(picks[1].around), "shot2:0,0,640x420@640x420")
    XCTAssertEqual(p.asked[0].ask, InspectAsk(x: 30, y: 10, space: p.screen))
  }

  func testAPatchIsTakenWithoutAMadeUpNameWhenTheComputerCantSay() async {
    let p = Pretend()
    await p.pick(600, 400, Inspection())
    p.pointing.finish()
    let pick = p.done[0][0]
    XCTAssertEqual(pick.pick.kind, .region)
    XCTAssertEqual(pick.name, "Part of the screen")
    XCTAssertEqual(pick.pick.sure, 0.3)
    XCTAssertEqual(pick.pick.rect, ScreenRect(x: 480, y: 320, width: 240, height: 160))
    XCTAssertNil(pick.pick.element)
    XCTAssertNotNil(pick.image)
  }

  func testASilentComputerIsGivenUpOn() async {
    let p = Pretend(patience: 0.05)
    p.press(600, 400)
    await p.until { p.pointing.picks.first?.rect != nil }
    XCTAssertEqual(p.pointing.said, "Picked 1: part of the screen")
    p.asked.first?.answer(Inspection())
  }

  func testTapsAreAskedOneAtATimeAndNoneIsDropped() async {
    let p = Pretend()
    p.press(30, 10)
    p.press(330, 10)
    await p.until { p.asked.count == 1 }
    await p.rest()
    XCTAssertEqual(p.asked.count, 1)
    XCTAssertEqual(p.pointing.picks.map(\.n), [1, 2])
    XCTAssertEqual(p.pointing.picks.map(\.rect), [nil, nil])
    p.asked[0].answer(Inspection(element: Pretend.cell(30, 10)))
    await p.until { p.asked.count == 2 }
    p.asked[1].answer(Inspection(element: Pretend.cell(330, 10)))
    await p.until { p.pointing.picks.allSatisfy { $0.rect != nil } }
    XCTAssertEqual(p.pointing.picks.map(\.name), ["Button · B0-0", "Button · B3-0"])
  }

  func testDoneWaitsForAnswersAndTakesNoMoreTaps() async {
    let p = Pretend()
    p.press(30, 10)
    p.pointing.finish()
    XCTAssertTrue(p.pointing.finishing)
    XCTAssertEqual(p.done.count, 0)
    p.time += 1
    p.press(500, 500)
    await p.until { p.asked.count == 1 }
    p.asked[0].answer(Inspection(element: Pretend.element("Refresh", ScreenRect(x: 0, y: 0, width: 100, height: 40))))
    await p.until { p.done.count == 1 }
    XCTAssertEqual(p.names, ["Refresh"])
    XCTAssertEqual(p.asked.count, 1)
  }

  func testDoneWithNothingPickedDoesNothing() {
    let p = Pretend()
    p.pointing.finish()
    XCTAssertFalse(p.pointing.finishing)
    XCTAssertEqual(p.done.count, 0)
  }

  func testADragPicksARegionEitherWayAndAsksOnlyForThePrivateBoxesInItsPictures() async {
    let p = Pretend()
    p.drags = 1
    p.pointing.down(p.spot(500, 300))
    p.pointing.move(p.spot(400, 250))
    XCTAssertEqual(p.pointing.drag, ScreenRect(x: 400, y: 250, width: 100, height: 50))
    // off the picture, it stops at the edge
    p.pointing.release(p.spot(-90, -40))
    XCTAssertNil(p.pointing.drag)
    await p.until { p.asked.count == 1 }
    XCTAssertEqual(p.asked[0].ask.rect, ScreenRect(x: 0, y: 0, width: 1000, height: 600))
    XCTAssertEqual(p.asked[0].ask.x, 250)
    p.asked[0].answer(Inspection(element: Pretend.element("A button in the middle", ScreenRect(x: 0, y: 0, width: 10, height: 10))))
    await p.rest()
    p.pointing.finish()
    let pick = p.done[0][0].pick
    XCTAssertEqual(pick.kind, .region)
    XCTAssertEqual(pick.sure, 1)
    XCTAssertEqual(pick.rect, ScreenRect(x: 0, y: 0, width: 500, height: 300))
    XCTAssertNil(pick.element)
  }

  func testAWobblyPressIsATap() async {
    let p = Pretend()
    p.pointing.down(p.spot(30, 10))
    p.pointing.move(p.spot(34, 13))
    XCTAssertNil(p.pointing.drag)
    p.pointing.release(p.spot(34, 13))
    await p.until { p.asked.count == 1 }
    XCTAssertNil(p.asked[0].ask.rect)
    XCTAssertEqual(p.asked[0].ask.x, 30)
  }

  func testAPasswordBoxIsNeverPicked() async {
    let p = Pretend()
    let password = Pretend.element("Password", ScreenRect(x: 100, y: 100, width: 200, height: 40), role: "textbox", secret: true)
    await p.pick(150, 110, Inspection(element: password))
    XCTAssertEqual(p.pointing.picks.count, 0)
    XCTAssertEqual(p.pointing.said, "Private, can't be picked")
    p.pointing.finish()
    XCTAssertEqual(p.done.count, 0)
    // the same when the computer only says where the private boxes are
    p.boxes = [ScreenRect(x: 100, y: 100, width: 200, height: 40)]
    await p.pick(150, 110, Inspection())
    XCTAssertEqual(p.pointing.picks.count, 0)
    XCTAssertEqual(p.pointing.said, "Private, can't be picked")
  }

  func testPrivateBoxesInAPictureArePaintedOverAndThePickSaysSo() async {
    let p = Pretend()
    // the box is beside what's tapped: only the picture of what's around holds it
    p.boxes = [ScreenRect(x: 200, y: 100, width: 100, height: 30)]
    await p.pick(30, 10)
    XCTAssertEqual(p.around[0].rect, ScreenRect(x: 0, y: 0, width: 640, height: 420))
    // and one inside what's dragged
    p.drag((600, 400), (800, 500))
    await p.until { p.asked.count == 2 }
    p.asked[1].answer(Inspection(secrets: [ScreenRect(x: 650, y: 420, width: 50, height: 20)]))
    await p.rest()
    p.pointing.finish()
    let picks = p.done[0]
    XCTAssertEqual(Pretend.words(picks[0].image), "shot1:0,0,100x40@100x40")
    XCTAssertEqual(Pretend.words(picks[0].around), "shot1:0,0,640x420@640x420 cover 198,98,104x34")
    XCTAssertEqual(picks[0].pick.hidden, true)
    XCTAssertEqual(Pretend.words(picks[1].image), "shot2:600,400,200x100@200x100 cover 48,18,54x24")
    XCTAssertEqual(picks[1].pick.hidden, true)
  }

  func testWhatsAroundIsntPicturedWhenTheComputerCantSayWhereItsPrivateBoxesAre() async {
    let p = Pretend()
    p.boxes = nil
    await p.pick(30, 10)
    // it couldn't say once: it isn't asked for every pick
    await p.pick(330, 10)
    XCTAssertEqual(p.around.count, 1)
    p.drag((600, 400), (800, 500))
    await p.until { p.asked.count == 3 }
    p.asked[2].answer(Inspection())
    await p.rest()
    p.pointing.finish()
    XCTAssertEqual(p.done[0].count, 3)
    XCTAssertTrue(p.done[0].allSatisfy { $0.image != nil && $0.around == nil })
  }

  func testAQuestionThatFailsIsntTakenForNoPrivateBoxes() async {
    let p = Pretend()
    p.boxesFail = true
    await p.pick(30, 10)
    p.pointing.finish()
    // this server would have said: one could be right where they tapped, so there's no picture, and the pick says why
    XCTAssertNil(p.done[0][0].image)
    XCTAssertNil(p.done[0][0].around)
    XCTAssertEqual(p.done[0][0].pick.unchecked, true)
  }

  func testWhatsAroundIsntPicturedBesideAWindowThatCantBeLookedInto() async {
    let p = Pretend()
    p.places = [Inspection(secrets: [ScreenRect(x: 20, y: 10, width: 30, height: 10)], looks: true, blind: true)]
    await p.pick(30, 10)
    // the next place has no such window, and is asked about as ever
    await p.pick(330, 10)
    p.drag((600, 400), (800, 500))
    await p.until { p.asked.count == 3 }
    p.asked[2].answer(Inspection(secrets: [], looks: true, blind: true))
    await p.rest()
    p.pointing.finish()
    let picks = p.done[0]
    XCTAssertEqual(p.around.count, 2)
    XCTAssertTrue(Pretend.words(picks[0].image)!.contains("cover 18,8,34x14"))
    XCTAssertNil(picks[0].around)
    XCTAssertNil(picks[0].pick.unchecked)
    XCTAssertNotNil(picks[1].around)
    XCTAssertNotNil(picks[2].image)
    XCTAssertNil(picks[2].around)
  }

  func testAWindowThatCantBeLookedIntoCountsWhicheverAnswerHasIt() async {
    for first in [true, false] {
      let p = Pretend(photos: true)
      p.photographed = { p.shows = 200 }
      p.places = [Inspection(secrets: [], looks: true, blind: first), Inspection(secrets: [], looks: true, blind: !first)]
      await p.pick(30, 10)
      p.pointing.finish()
      XCTAssertEqual(p.around.count, 2)
      XCTAssertNotNil(p.done[0][0].image)
      XCTAssertNil(p.done[0][0].around)
    }
  }

  func testATapWithNoAnswerIsntPicturedEvenWhereItsPrivateBoxesCantBeAskedAbout() async {
    let p = Pretend(patience: 0.3)
    p.boxes = nil
    await p.pick(30, 10)
    // it can't say where they all are, but it does say when a tapped one is private: silence isn't "no"
    p.press(330, 10)
    await p.until { p.pointing.picks.count == 2 && p.pointing.picks[1].rect != nil }
    p.pointing.finish()
    XCTAssertEqual(p.around.count, 1)
    XCTAssertNotNil(p.done[0][0].image)
    XCTAssertNil(p.done[0][0].pick.unchecked)
    XCTAssertNil(p.done[0][1].image)
    XCTAssertNil(p.done[0][1].around)
    XCTAssertEqual(p.done[0][1].pick.unchecked, true)
    p.asked.last?.answer(Inspection())
  }

  func testAComputerTooBusyToAnswerInFullIsAskedOnceMoreAndThenThereIsNoPicture() async {
    let p = Pretend()
    p.places = [Inspection(secrets: [], looks: true, unsure: true), Inspection(secrets: [ScreenRect(x: 200, y: 100, width: 100, height: 30)], looks: true)]
    await p.pick(30, 10)
    p.places = [Inspection(looks: true, unsure: true), Inspection(secrets: [], looks: true, unsure: true)]
    await p.pick(330, 10)
    XCTAssertEqual(p.around.count, 4)
    p.pointing.finish()
    let picks = p.done[0]
    XCTAssertTrue(Pretend.words(picks[0].around)!.contains("cover 198,98,104x34"))
    XCTAssertNil(picks[0].pick.unchecked)
    XCTAssertNil(picks[1].image)
    XCTAssertNil(picks[1].around)
    XCTAssertEqual(picks[1].pick.unchecked, true)
  }

  func testOnePlaceItsWindowsCantSayAnythingOfDoesntStopTheNextFromBeingAskedAbout() async {
    let p = Pretend()
    p.places = [Inspection(looks: true)]
    await p.pick(30, 10)
    await p.pick(330, 10)
    p.pointing.finish()
    XCTAssertNotNil(p.done[0][0].image)
    XCTAssertNil(p.done[0][0].around)
    XCTAssertNotNil(p.done[0][1].around)
  }

  func testThePictureIsTheOneFromThePickWhenTheScreenStillLooksTheSame() async {
    let p = Pretend(photos: true)
    p.photographed = {}
    await p.pick(30, 10)
    p.pointing.finish()
    XCTAssertEqual(p.around.count, 1)
    XCTAssertEqual(Pretend.words(p.done[0][0].around), "shot1:0,0,640x420@640x420")
    XCTAssertNil(p.done[0][0].pick.changed)
  }

  func testAScreenThatChangedUnderAPickIsNeverPicturedWithTheBoxesOfAnotherMoment() async {
    let p = Pretend(photos: true)
    // the page moved on: where the box is now says nothing of where it was in the picture from the pick
    p.photographed = { p.shows = 200 }
    p.places = [Inspection(secrets: [ScreenRect(x: 200, y: 100, width: 100, height: 30)], looks: true), Inspection(secrets: [ScreenRect(x: 400, y: 300, width: 50, height: 20)], looks: true)]
    await p.pick(30, 10)
    p.pointing.finish()
    let pick = p.done[0][0]
    XCTAssertEqual(p.around.count, 2)
    XCTAssertEqual(Pretend.words(pick.image), "shot2:0,0,100x40@100x40")
    XCTAssertEqual(Pretend.words(pick.around), "shot2:0,0,640x420@640x420 cover 198,98,104x34 cover 398,298,54x24")
    XCTAssertEqual(pick.pick.changed, true)
  }

  func testWithoutAPhotographToCheckItAgainstThereIsNoPicture() async {
    let p = Pretend(photos: true)
    await p.pick(30, 10)
    p.pointing.finish()
    XCTAssertNil(p.done[0][0].image)
    XCTAssertNil(p.done[0][0].around)
    XCTAssertEqual(p.done[0][0].pick.unchecked, true)
  }

  func testNothingIsPickedWhenPointingWasCancelledWhileItsPictureWasChecked() async {
    let p = Pretend(photos: true)
    p.photographed = { p.shows = 200; p.pointing.cancel() }
    await p.pick(30, 10)
    XCTAssertEqual(p.done.count, 0)
    XCTAssertEqual(p.around.count, 1)
  }

  // MARK: what the server's answer says

  private func answer(_ json: String) throws -> Inspection { try JSONDecoder().decode(Inspection.self, from: Data(json.utf8)) }

  func testNoWordOfPrivateBoxesIsntTakenForNone() throws {
    let old = try answer(#"{"element":null}"#)
    XCTAssertNil(old.secrets)
    XCTAssertFalse(old.looks)
    let none = try answer(#"{"element":null,"window":null,"things":[],"text":"","secrets":[]}"#)
    XCTAssertEqual(none.secrets, [])
    XCTAssertTrue(none.looks)
    let busy = try answer(#"{"element":null,"window":{"id":7,"title":"Notes","app":"Mousepad","rect":{"x":0,"y":0,"width":10,"height":10}},"unsure":true}"#)
    XCTAssertNil(busy.secrets)
    XCTAssertTrue(busy.looks)
    XCTAssertTrue(busy.unsure)
    XCTAssertFalse(busy.blind)
    XCTAssertTrue(try answer(#"{"element":null,"window":null,"things":[],"text":"","secrets":[],"blind":true}"#).blind)
  }

  func testAWindowAloneIsntAThingInIt() throws {
    let window = #""window":{"id":7,"title":"Budget","app":"Calc","rect":{"x":0,"y":0,"width":900,"height":700}}"#
    let bare = try answer(#"{"element":{"url":"","app":"Calc","role":"window","name":"Budget","rect":{"x":0,"y":0,"width":900,"height":700}},\#(window)}"#)
    XCTAssertNil(bare.element)
    XCTAssertEqual(bare.window, .init(id: 7, title: "Budget", app: "Calc"))
    XCTAssertEqual(try answer(#"{"element":{"url":"","app":"Calc","role":"button","name":"Sum"},\#(window)}"#).element?.app, "Calc")
  }

  func testAnOlderServersPasswordBoxInTheMiddleOfADragIsPaintedOverToo() async {
    let p = Pretend()
    p.drag((100, 100), (300, 200))
    await p.until { p.asked.count == 1 }
    p.asked[0].answer(Inspection(element: Pretend.element("Password", ScreenRect(x: 150, y: 130, width: 100, height: 30), role: "textbox", secret: true)))
    await p.rest()
    p.pointing.finish()
    XCTAssertEqual(p.done[0][0].pick.hidden, true)
    XCTAssertTrue(Pretend.words(p.done[0][0].image)!.contains("cover"))
  }

  func testTappingAPickAgainTakesItOff() async {
    let p = Pretend()
    await p.pick(30, 10)
    await p.pick(230, 10)
    await p.pick(32, 11)
    XCTAssertEqual(p.pointing.picks.map(\.name), ["Button · B2-0"])
    XCTAssertEqual(p.pointing.picks.map(\.n), [1])
    XCTAssertEqual(p.pointing.said, "Removed 1")
    // where nothing has a name, a tap inside what was picked takes it off
    p.drag((600, 400), (900, 600))
    await p.until { p.asked.count == 4 }
    p.asked[3].answer(Inspection())
    await p.rest()
    p.time += 1
    await p.pick(700, 500, Inspection())
    XCTAssertEqual(p.pointing.picks.map(\.name), ["Button · B2-0"])
  }

  func testSomethingInsideAPickIsAPickOfItsOwn() async {
    let p = Pretend()
    await p.pick(30, 30, Inspection(element: Pretend.element("Weekly", ScreenRect(x: 0, y: 0, width: 400, height: 90), role: "table")))
    await p.pick(30, 10)
    XCTAssertEqual(p.pointing.picks.map(\.name), ["Table · Weekly", "Button · B0-0"])
  }

  func testADoubleTapIsOnePick() async {
    let p = Pretend()
    p.press(30, 10)
    p.time += 0.2
    p.press(36, 14)
    await p.until { p.asked.count == 1 }
    p.asked[0].answer(Inspection(element: Pretend.cell(30, 10)))
    await p.rest()
    XCTAssertEqual(p.pointing.picks.count, 1)
    XCTAssertEqual(p.asked.count, 1)
  }

  func testNineAtMostYetOneCanStillBeTakenOff() async {
    let p = Pretend()
    for i in 0..<9 { await p.pick(30, 10 + Double(i) * 40) }
    XCTAssertTrue(p.pointing.full)
    p.press(900, 10)
    XCTAssertEqual(p.pointing.said, "Up to 9 at a time")
    p.drag((900, 100), (1000, 200))
    await p.rest()
    XCTAssertEqual(p.asked.count, 9)
    // inside a pick but something else: still no room
    await p.pick(30, 10, Inspection(element: Pretend.element("Other", ScreenRect(x: 0, y: 0, width: 40, height: 20))))
    XCTAssertEqual(p.pointing.picks.count, 9)
    XCTAssertEqual(p.pointing.said, "Up to 9 at a time")
    // the pick itself: off it comes
    await p.pick(30, 10)
    XCTAssertEqual(p.pointing.picks.map(\.n), Array(1...8))
    XCTAssertEqual(p.pointing.said, "Removed 1")
  }

  func testANumberCanBeRemovedAndTheOthersMoveUp() async {
    let p = Pretend()
    await p.pick(30, 10)
    await p.pick(230, 10)
    p.pointing.remove(p.pointing.picks[0].id)
    XCTAssertEqual(p.pointing.picks.map(\.n), [1])
    XCTAssertEqual(p.pointing.picks.map(\.name), ["Button · B2-0"])
    XCTAssertEqual(p.pointing.said, "Removed 1")
  }

  func testNothingComesAfterCancelWhateverArrivesLater() async {
    let p = Pretend()
    p.press(30, 10)
    p.pointing.finish()
    await p.until { p.asked.count == 1 }
    p.pointing.cancel()
    p.pointing.cancel()
    p.asked[0].answer(Inspection(element: Pretend.cell(30, 10)))
    await p.rest()
    XCTAssertEqual(p.cancelled, 1)
    XCTAssertEqual(p.done.count, 0)
    p.time += 1
    p.press(330, 10)
    await p.rest()
    XCTAssertEqual(p.asked.count, 1)
  }

  func testTheComputerIsTheOneViewedAndTheScreensAgentGoesAlong() async {
    let p = Pretend(agentId: "a1")
    await p.pick(30, 10)
    p.pointing.finish()
    XCTAssertEqual(p.done[0][0].pick.on, .init(kind: "computer", computerId: "cmp_view", device: "Scout's computer", agentId: "a1"))
  }
}
