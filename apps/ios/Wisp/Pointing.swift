import CoreGraphics
import Foundation
import Observation

// Pointing at things on an agent's screen (the web's pointing/pointer.ts and asker.ts), as a finger
// does it: a tap picks what's there, a drag picks a region, tapping a pick again takes it off, and Done
// hands them over. No UIKit and no views here: the layer over the screen feeds it places and draws what
// it says, and scripts/logic-tests.sh runs it on a Mac.

/** The screen as it was at one moment, to cut pictures from (PickPictures.swift). */
struct PointingSnapshot: Sendable {
  /** `rect` of the screen as a JPEG of `size` pixels, with `covers` (in those pixels) painted over */
  var cut: @MainActor (_ rect: ScreenRect, _ size: ScreenSize, _ covers: [ScreenRect]) -> Data?
  /** `rect` of the screen shrunk to `cells` each way, as red, green, blue and one more: a look at it, for `same` */
  var look: @MainActor (_ rect: ScreenRect) -> [UInt8]? = { _ in nil }

  static let cells = 96
  /** a cell this much lighter, darker or of another colour (of 255) is another one */
  static let near = 12

  /** Whether this place looked the same then. A compressed picture's noise is the same screen; anything a person could read differently isn't. */
  @MainActor func same(_ other: PointingSnapshot, _ rect: ScreenRect) -> Bool {
    guard let a = look(rect), let b = other.look(rect), !a.isEmpty, a.count == b.count else { return false }
    return zip(a, b).allSatisfy { abs(Int($0) - Int($1)) <= Self.near }
  }
}

@MainActor @Observable
final class Pointing {
  /** The computer being looked at. */
  struct Viewed: Equatable {
    var id: String
    var name: String
    /** whose screen, when it's an agent's own on a shared computer */
    var agentId: String? = nil
  }

  struct Timing {
    /** how long one question may take before it answers "nothing" */
    var patience = 4.0
    /** a tap this soon after pointing opens is the one that opened it, still landing: ignored */
    var settle = 0.5
  }

  /** Where the finger is: on the screen (kept on the picture), whether it's on the picture, and in the view's points. */
  struct Spot: Equatable {
    var at: ScreenPoint
    var inside: Bool
    var client: CGPoint

    static func on(_ client: CGPoint, picture: CGRect, screen: ScreenSize) -> Spot {
      let inside = PointingGeometry.pointerOn(client, picture: picture, screen: screen)
      return Spot(at: inside?.at ?? PointingGeometry.pinnedOn(client, picture: picture, screen: screen), inside: inside != nil, client: client)
    }
  }

  /** A pick as the layer draws it. `rect` is nil until the computer has said what's there. */
  struct Mark: Identifiable, Equatable {
    var n: Int
    var id: String
    var at: ScreenPoint
    var rect: ScreenRect?
    var name: String
  }

  nonisolated static let hint = "Tap or drag to pick"
  nonisolated static let privateWords = "Private, can't be picked"
  nonisolated static let fullWords = "Up to \(PickText.maxInBox) at a time"
  /** a press that moves this far, in the view's points, is a drag */
  private static let dragPoints: CGFloat = 10
  /** two taps this close and this soon are one */
  private static let doubleTap = (points: CGFloat(24), seconds: 0.5)

  private struct Entry {
    var id: String
    var at: ScreenPoint
    var client: CGPoint
    var screen: ScreenSize
    var time: Date
    var rect: ScreenRect? = nil
    var dragged = false
    var element: PageElement? = nil
    var window: Inspection.Window? = nil
    var sure = 0.3
    var pending = true
    /** its pictures wait to hear where the private boxes are */
    var picturing = false
    /** asked only to take a pick off, when there's no room for another */
    var probe = false
    var image: Data? = nil
    var around: Data? = nil
    var hidden = false
    var unchecked = false
    var changed = false
  }

  /** what's being dragged out */
  private(set) var drag: ScreenRect?
  /** Done was tapped and the last answers are still coming */
  private(set) var finishing = false
  /** the last thing that happened, for VoiceOver */
  private(set) var said = ""
  private var entries: [Entry] = []

  @ObservationIgnored private var press: (from: ScreenPoint, client: CGPoint, dragged: Bool)?
  @ObservationIgnored private var over = false
  /** this computer was asked where private boxes are and has no answer: it isn't asked again */
  @ObservationIgnored private var cantSay = false
  /** one question at a time: each waits for the one before */
  @ObservationIgnored private var asking: Task<Void, Never>?
  @ObservationIgnored private let computer: Viewed
  @ObservationIgnored private let screen: () -> ScreenSize?
  @ObservationIgnored private let inspect: @MainActor (InspectAsk) async throws -> Inspection
  @ObservationIgnored private let snapshot: () -> PointingSnapshot?
  @ObservationIgnored private let photograph: (@MainActor (ScreenSize) async -> PointingSnapshot?)?
  @ObservationIgnored private let done: ([DraftPick]) -> Void
  @ObservationIgnored private let cancelled: () -> Void
  @ObservationIgnored private let timing: Timing
  @ObservationIgnored private let now: () -> Date
  @ObservationIgnored private let opened: Date

  /** `snapshot`: the live picture as it shows now, which can be a second or two old. `photograph`: the screen as it is, asked for. */
  init(computer: Viewed, screen: @escaping () -> ScreenSize?, inspect: @escaping @MainActor (InspectAsk) async throws -> Inspection,
       snapshot: @escaping () -> PointingSnapshot?, photograph: (@MainActor (ScreenSize) async -> PointingSnapshot?)? = nil, done: @escaping ([DraftPick]) -> Void, cancel: @escaping () -> Void,
       timing: Timing = Timing(), now: @escaping () -> Date = Date.init) {
    self.computer = computer
    self.screen = screen
    self.inspect = inspect
    self.snapshot = snapshot
    self.photograph = photograph
    self.done = done
    self.cancelled = cancel
    self.timing = timing
    self.now = now
    opened = now()
  }

  var picks: [Mark] {
    entries.filter { !$0.probe }.enumerated().map { i, e in
      Mark(n: i + 1, id: e.id, at: e.rect.map { ScreenPoint(x: $0.x, y: $0.y) } ?? e.at, rect: e.pending && !e.dragged ? nil : e.rect, name: e.pending ? "" : Self.label(e.element))
    }
  }

  var full: Bool { entries.filter { !$0.probe }.count >= PickText.maxInBox }

  private static func label(_ el: PageElement?) -> String { el == nil ? "part of the screen" : PointingGeometry.tagText(el) }

  // MARK: the finger

  func down(_ spot: Spot) {
    // after Done, nothing more is added while the last answers come in
    guard !over, !finishing, spot.inside, now().timeIntervalSince(opened) >= timing.settle else { return }
    press = (spot.at, spot.client, false)
  }

  func move(_ spot: Spot) {
    guard !over, var p = press else { return }
    if hypot(spot.client.x - p.client.x, spot.client.y - p.client.y) > Self.dragPoints { p.dragged = true }
    press = p
    if p.dragged { drag = PointingGeometry.spanning(p.from, spot.at) }
  }

  func release(_ spot: Spot) {
    guard !over, let p = press else { return }
    abort()
    if p.dragged || hypot(spot.client.x - p.client.x, spot.client.y - p.client.y) > Self.dragPoints {
      region(from: p.from, p.client, PointingGeometry.spanning(p.from, spot.at))
    } else {
      tap(p.from, p.client)
    }
  }

  /** A press the system took away (a scroll, a call). */
  func abort() {
    press = nil
    drag = nil
  }

  private func tap(_ at: ScreenPoint, _ client: CGPoint) {
    guard let screen = screen() else { return }
    let noRoom = full
    // with no room left, a tap can still take a pick off
    if noRoom && !entries.contains(where: { !$0.pending && $0.rect?.contains(at) == true }) { return said = Self.fullWords }
    let time = now()
    if entries.contains(where: { !$0.dragged && hypot($0.client.x - client.x, $0.client.y - client.y) <= Self.doubleTap.points && time.timeIntervalSince($0.time) < Self.doubleTap.seconds }) { return }
    let shot = snapshot()
    let entry = Entry(id: PointingGeometry.pickId(), at: at, client: client, screen: screen, time: time, probe: noRoom)
    entries.append(entry)
    inTurn { p in p.settle(entry.id, await p.answer(InspectAsk(x: at.x, y: at.y, space: screen)), shot) }
  }

  private func region(from: ScreenPoint, _ client: CGPoint, _ rect: ScreenRect) {
    guard let screen = screen() else { return }
    if rect.width < 8 || rect.height < 8 { return tap(from, client) }
    if full { return said = Self.fullWords }
    let shot = snapshot()
    var entry = Entry(id: PointingGeometry.pickId(), at: ScreenPoint(x: rect.x, y: rect.y), client: client, screen: screen, time: now())
    entry.rect = rect
    entry.dragged = true
    entry.sure = 1
    entries.append(entry)
    inTurn { p in await p.gather(entry.id, shot) }
  }

  // MARK: answers

  private func inTurn(_ what: @escaping @MainActor (Pointing) async -> Void) {
    let before = asking
    asking = Task { [weak self] in
      await before?.value
      guard let self, !self.over else { return }
      await what(self)
    }
  }

  /** What the computer says, or "nothing" when it fails or takes too long. */
  private func answer(_ question: InspectAsk) async -> Inspection? { await within { [inspect] in try await inspect(question) } }

  private func within<T: Sendable>(_ what: @escaping @MainActor () async throws -> T?) async -> T? {
    await withCheckedContinuation { (continuation: CheckedContinuation<T?, Never>) in
      var answered = false
      func finish(_ value: T?) {
        guard !answered else { return }
        answered = true
        continuation.resume(returning: value)
      }
      let asked = Task { finish((try? await what()) ?? nil) }
      Task { [patience = timing.patience] in
        try? await Task.sleep(for: .seconds(patience))
        if !answered { asked.cancel() }
        finish(nil)
      }
    }
  }

  private func drop(_ id: String) { entries.removeAll { $0.id == id } }

  /** The number a pick has now. */
  private func number(_ id: String) -> Int { (entries.filter { !$0.probe }.firstIndex { $0.id == id } ?? 0) + 1 }

  /** The computer said what's where a tap landed (or nothing did): the pick is that, or a patch around it. */
  private func settle(_ id: String, _ answer: Inspection?, _ shot: PointingSnapshot?) {
    guard !over, let i = entries.firstIndex(where: { $0.id == id }) else { return }
    let entry = entries[i], found = answer?.element
    defer { maybeDone() }
    if found?.secret == true {
      drop(id)
      return said = Self.privateWords
    }
    let box = found?.rect.map { PointingGeometry.clipTo($0, screen: entry.screen) }
    let whole = box.map { $0.width > 0 && $0.height > 0 } == true
    let rect = whole ? box! : PointingGeometry.patchAt(entry.at, screen: entry.screen)
    // tapped again: the same thing, or (where nothing has a name) inside a pick that has none, comes off
    let again = entries.first { e in
      guard e.id != id, !e.pending else { return false }
      guard let found else { return e.element == nil && e.rect?.contains(entry.at) == true }
      return e.element?.role == found.role && e.element?.name == found.name && e.rect == rect
    }
    if let again {
      said = "Removed \(number(again.id))"
      drop(id)
      return drop(again.id)
    }
    if entry.probe {
      drop(id)
      return said = Self.fullWords
    }
    entries[i].rect = rect
    entries[i].element = found
    entries[i].window = answer?.window
    entries[i].sure = found != nil ? (whole ? 1 : 0.6) : 0.3
    entries[i].pending = false
    said = "Picked \(number(id)): \(Self.label(found))"
    if cantSay {
      // it may have been about to say this is a private box
      if answer == nil { return entries[i].unchecked = true }
      return picture(i, shot, nil)
    }
    // what a tap finds says nothing about the boxes beside it, and those are in the picture around it
    entries[i].picturing = true
    inTurn { p in await p.gather(id, shot) }
  }

  /** Every private box in a pick's pictures. Once more when something there was too busy to answer: it often does then. */
  private func boxes(of rect: ScreenRect, in wide: ScreenRect, _ screen: ScreenSize) async -> Inspection? {
    let question = InspectAsk(x: (rect.x + rect.width / 2).rounded(), y: (rect.y + rect.height / 2).rounded(), rect: wide, space: screen)
    let first = await answer(question)
    guard first?.unsure == true, !over else { return first }
    return await answer(question)
  }

  /**
   * Where the private boxes are in a pick's pictures, and then those pictures. The answer is about the screen as it is
   * now, and the picture is of the moment it was picked, so the screen is photographed once the answer is in: if it still
   * looks the same, they're the boxes of that picture. If not, the photograph is used, without the boxes of an answer from
   * before it or of one from after (the web's gather.ts).
   */
  private func gather(_ id: String, _ shot: PointingSnapshot?) async {
    guard let entry = entries.first(where: { $0.id == id }), let rect = entry.rect else { return }
    let wide = PointingGeometry.around(rect, screen: entry.screen)
    let found = await boxes(of: rect, in: wide, entry.screen)
    var secrets = found?.secrets, blind = found?.blind == true, use = shot, changed = false
    // no answer, or not a whole one, isn't "nothing private there"
    var unchecked = found == nil || found?.unsure == true
    if !unchecked, let known = secrets, let photograph, !over {
      let later = await within { await photograph(entry.screen) }
      if let shot, let later, later.same(shot, wide) {} else {
        let after = later == nil || over ? nil : await boxes(of: rect, in: wide, entry.screen)
        if let more = after?.secrets, after?.unsure != true { secrets = known + more } else { unchecked = true }
        blind = blind || after?.blind == true
        use = later
        changed = !unchecked && !(shot.map { later?.same($0, rect) == true } ?? false)
      }
    }
    guard !over, let i = entries.firstIndex(where: { $0.id == id }) else { return }
    defer { maybeDone() }
    entries[i].picturing = false
    if let found, !found.unsure, found.secrets == nil, !found.looks { cantSay = true }
    if entry.dragged {
      entries[i].pending = false
      entries[i].window = found?.window
      said = "Picked \(number(id)): part of the screen"
    } else if entry.element == nil, secrets?.contains(where: { $0.contains(entry.at) }) == true {
      // nothing said what's there, but it's a private box: it can't be picked after all
      drop(id)
      return said = Self.privateWords
    }
    entries[i].unchecked = unchecked
    entries[i].changed = changed
    if unchecked { return }
    // an older server only says what's at the middle: a password box there is painted over too
    let middle = entry.dragged && found?.element?.secret == true ? found?.element?.rect : nil
    picture(i, use, secrets, also: middle, blind: blind)
  }

  /**
   * A pick's pictures, with private boxes painted over. When the computer can't say where those are (`secrets` is nil),
   * or not in every window there (`blind`), there's only the picture of what the person outlined themselves: what's around
   * it could show a card's number they never pointed at.
   */
  private func picture(_ i: Int, _ shot: PointingSnapshot?, _ secrets: [ScreenRect]?, also: ScreenRect? = nil, blind: Bool = false) {
    guard let shot, let rect = entries[i].rect else { return }
    let screen = entries[i].screen
    func cut(_ r: ScreenRect, _ longest: Double) -> Data? {
      let r = PointingGeometry.clipTo(r, screen: screen)
      guard r.width > 0, r.height > 0 else { return nil }
      let size = PointingGeometry.pieceSize(r, longest: longest)
      let covers = PointingGeometry.covers((secrets ?? []) + (also.map { [$0] } ?? []), in: r, size: size)
      guard let jpeg = shot.cut(r, size, covers) else { return nil }
      if !covers.isEmpty { entries[i].hidden = true }
      return jpeg
    }
    entries[i].image = cut(rect, PointingGeometry.longest)
    guard secrets != nil, !blind else { return }
    let wide = PointingGeometry.around(rect, screen: screen)
    if wide.width > rect.width + 8 || wide.height > rect.height + 8 { entries[i].around = cut(wide, PointingGeometry.aroundLongest) }
  }

  // MARK: the end

  /** Takes one off (its number on the screen); the others move up. */
  func remove(_ id: String) {
    guard !over, entries.contains(where: { $0.id == id }) else { return }
    said = "Removed \(number(id))"
    drop(id)
    maybeDone()
  }

  /** Done: hand over what's picked, once the computer has said what each one is. */
  func finish() {
    guard !over, !finishing, !picks.isEmpty else { return }
    finishing = true
    maybeDone()
  }

  private func maybeDone() {
    guard !over, finishing else { return }
    if entries.isEmpty { return finishing = false }
    guard !entries.contains(where: { $0.pending || $0.picturing }) else { return }
    over = true
    done(entries.enumerated().map { i, e in
      var pick = PointingGeometry.makePick(id: e.id, n: i + 1, computerId: computer.id, device: computer.name, agentId: computer.agentId,
                                           screen: e.screen, rect: e.rect!, element: e.element, window: e.window, sure: e.sure, at: e.time.ISO8601Format(.init(includingFractionalSeconds: true)))
      if e.hidden { pick.hidden = true }
      if e.unchecked { pick.unchecked = true }
      if e.changed { pick.changed = true }
      return DraftPick(pick: pick, image: e.image, around: e.around)
    })
  }

  func cancel() {
    guard !over else { return }
    stop()
    cancelled()
  }

  /** Gone without a word: the view closed. */
  func stop() {
    over = true
    abort()
    asking?.cancel()
  }
}
