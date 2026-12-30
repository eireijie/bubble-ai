// Pictures of a window, a screen or part of one. ScreenCaptureKit takes them (macOS 14 and later) without
// Bubble AI's own windows and private ones (notification banners too), so their pixels are never captured,
// and where a private one would have shown is painted grey. Password boxes and card numbers, found through
// Accessibility, are painted over too. Nothing here makes macOS ask for anything. What's left out and painted
// is decided in geometry.swift (Stack), which check/logic.swift can try.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// What a picture is of, as a request says it.
struct Shot {
  enum Subject { case window(CGWindowID), display(CGDirectDisplayID), rect(CGRect) }
  let subject: Subject
  /// which part of that window or screen, as fractions of it
  var part: CGRect?
  /// the longest side in pixels, and the JPEG's quality
  var longest: CGFloat = 1600, quality: CGFloat = 0.6

  init(rect: CGRect) { subject = .rect(rect) }
  init(window: Win) { subject = .window(window.id) }
  init(_ r: [String: Any], _ rules: Rules) throws {
    func id(_ v: Any?) -> UInt32? { (v as? NSNumber).flatMap { UInt32(exactly: $0.doubleValue) } }
    let given = ["window", "display", "rect"].filter { r[$0] != nil && !(r[$0] is NSNull) }
    switch given.count == 1 ? given[0] : "" {
    case "window":
      guard let w = id(r["window"]) else { throw fail("Say which window.", "bad") }
      subject = .window(w)
    case "display":
      guard let d = id(r["display"]) ?? (r["display"] as? String).flatMap({ UInt32($0) }) else { throw fail("Say which screen.", "bad") }
      subject = .display(d)
    case "rect":
      guard let rect = sane(rect: r["rect"]) else { throw fail("Say which part of the screen.", "bad") }
      subject = .rect(rect)
    default: throw fail("Say what to picture: a window, a screen or part of one.", "bad")
    }
    if let given = r["part"], !(given is NSNull) {
      if case .rect = subject { throw fail("A part is of a window or a screen, not of a rectangle.", "bad") }
      guard let p = sane(part: given) else { throw fail("Say which part of it.", "bad") }
      part = p
    }
    longest = min(4000, max(200, sane(r["max"]) ?? 1600))
    quality = min(0.95, max(0.3, sane(r["quality"]) ?? 0.6))
  }
}

/// A picture as it may be shown: what's private is already painted over.
struct Taken {
  let image: CGImage
  /// what it shows, in screen points, and its pixels per point
  let rect: CGRect, scale: CGFloat
  /// windows and boxes painted over, and whether something couldn't be checked
  let blanked: Int, unsure: Bool
}

private let noRecording = fail("Bubble AI needs Screen Recording turned on in System Settings, Privacy & Security.", "no-permission")
private let windowGone = fail("That window isn't on screen any more.", "gone")
private let screenOff = fail("The screen is off.", "gone")
private let noPicture = fail("macOS couldn't take the picture.")
/// how long looking through all the windows for secret boxes may take
private let lookingTime: TimeInterval = 1.2

/// The picture, checked. `max`: the longest side in pixels, nil for every pixel there is (reading needs them).
func take(_ shot: Shot, _ rules: Rules, max longest: CGFloat?) throws -> Taken {
  guard #available(macOS 14.0, *) else { throw fail("Pictures need macOS 14 or newer. Words still work.", "old") }
  guard CGPreflightScreenCaptureAccess() else { throw noRecording }
  guard !displays().isEmpty else { throw screenOff }
  // a private window can come up while the picture is made: then it's made again
  for _ in 0..<3 {
    if let done = try attempt(shot, rules, longest) {
      warmWords()
      return done
    }
  }
  throw fail("Windows kept changing while the picture was made. Try again.", "busy")
}

/// {op:"picture"}: a JPEG, and what it shows.
func picture(_ shot: Shot, _ rules: Rules) throws -> [String: Any] {
  // reading the words still works: that picture goes nowhere
  guard !rules.wordsOnly else { throw fail("Pictures stay on this Mac.", "words-only") }
  return try autoreleasepool {
    let taken = try take(shot, rules, max: shot.longest)
    let data = NSMutableData()
    guard let out = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { throw noPicture }
    CGImageDestinationAddImage(out, taken.image, [kCGImageDestinationLossyCompressionQuality: shot.quality] as CFDictionary)
    guard CGImageDestinationFinalize(out) else { throw noPicture }
    var d: [String: Any] = ["image": data.base64EncodedString(), "width": taken.image.width, "height": taken.image.height, "scale": Double((taken.scale * 1000).rounded() / 1000), "rect": json(taken.rect), "blanked": taken.blanked]
    if taken.unsure { d["unsure"] = true }
    return d
  }
}

/// One go at it: nil when it has to be made again.
@available(macOS 14.0, *)
private func attempt(_ shot: Shot, _ rules: Rules, _ longest: CGFloat?) throws -> Taken? {
  switch shot.subject {
  case .window(let id): return try ofWindow(id, shot.part, rules, longest)
  case .display(let id):
    guard let d = displays().first(where: { $0.id == id }) else { throw fail("That screen isn't there.", "gone") }
    return try ofScreen(portion(d.frame, shot.part), d, rules, longest)
  case .rect(let wanted):
    // across two screens, the one that holds most of it, cut to that one
    guard let d = display(holding: wanted, displays()) else { throw screenOff }
    let rect = wanted.integral.intersection(d.frame)
    guard area(rect) > 0 else { throw fail("That part isn't on a screen.", "bad") }
    return try ofScreen(rect, d, rules, longest)
  }
}

@available(macOS 14.0, *)
private func ofScreen(_ rect: CGRect, _ d: Display, _ rules: Rules, _ longest: CGFloat?) throws -> Taken? {
  let before = Look(rect, rules)
  let size = fit(rect.size, scale: d.scale, max: longest ?? .greatestFiniteMagnitude)
  let canLook = mayLook()
  var finds = Finds()
  if canLook {
    let end = Date().addingTimeInterval(lookingTime)
    // the desktop's windows below them all hold no boxes to type in
    for w in before.windows where w.layer >= 0 && !before.stack.leftOut.contains(w.id) && !before.stack.showing(w.id, in: rect, others: true).isEmpty { finds.look(w, rect, until: end) }
  }

  // Leave out what never shows. In a test (`only`) it's the other way round: only the named windows are put in,
  // so nothing of this Mac's owner is ever captured, and with none of them to put in, nothing is.
  let named = before.stack.named(only: rules.only != nil)
  let content = try shareable(before.windows.filter { named.contains($0.id) }, display: d.id)
  guard let screen = content.displays.first(where: { $0.displayID == d.id }) else { throw fail("That screen isn't there.", "gone") }
  let theirs = content.windows.filter { named.contains($0.windowID) }
  let slipped = rules.only == nil ? before.stack.inPicture(listed: Set(theirs.map(\.windowID))) : []
  var image: CGImage?
  if rules.only == nil || !theirs.isEmpty {
    let filter = rules.only == nil ? SCContentFilter(display: screen, excludingWindows: theirs) : SCContentFilter(display: screen, including: theirs)
    image = try shoot(filter, size.width, size.height, source: rect.offsetBy(dx: -d.frame.minX, dy: -d.frame.minY))
  }

  let after = Look(rect, rules)
  // a private window, or one of Bubble AI's, that came up meanwhile may be in it
  guard after.stack.leftOut.isSubset(of: before.stack.leftOut) else { return nil }
  let known = Set(before.windows.map(\.id))
  if canLook { finds.lookAgain(also: after.windows.filter { $0.layer >= 0 && !known.contains($0.id) }, now: after.windows, rect) }

  var grey: [CGRect] = [], blanked = 0
  func cover(_ parts: [CGRect]) {
    if parts.isEmpty { return }
    grey += parts
    blanked += 1
  }
  for id in before.stack.hidden { cover([before.stack, after.stack].flatMap { $0.greyed(id, in: rect, whole: slipped.contains(id)) }) }
  for w in finds.unchecked { cover(before.stack.showing(w.id, in: rect) + after.stack.showing(w.id, in: rect)) }
  // the app's real windows and sheets hide what's on a window behind them
  let whole = finds.matched.union(finds.sheetWindows(before.windows, after.windows))
  for box in finds.boxes {
    let spot = swept(box)
    cover([before.stack, after.stack].flatMap { $0.showing(box: spot, of: box.pid, on: box.window, whole: whole, in: rect) })
  }
  return Taken(image: try paint(image, grey: grey, of: rect, size), rect: rect, scale: size.scale, blanked: blanked, unsure: !canLook || !finds.unchecked.isEmpty)
}

@available(macOS 14.0, *)
private func ofWindow(_ id: CGWindowID, _ part: CGRect?, _ rules: Rules, _ longest: CGFloat?) throws -> Taken? {
  let before = onScreen(rules)
  guard let w = before.first(where: { $0.id == id }) else { throw windowGone }
  if isPrivate(w, rules) { throw fail("That window is private, so there's no picture of it.", "private") }
  let rect = w.frame, shows = portion(rect, part), d = display(holding: rect, displays())
  // the whole window at the size asked for; a part is cut from every pixel of the window's own picture, so it
  // comes out sharp and nothing over or around the window can be in it
  let limit = longest ?? .greatestFiniteMagnitude
  let full = fit(rect.size, scale: d?.scale ?? 1, max: part == nil ? limit : .greatestFiniteMagnitude)
  let size = part == nil ? full : fit(shows.size, scale: full.scale, max: limit)
  let canLook = mayLook()
  var finds = Finds()
  if canLook { finds.look(w, rect, until: Date().addingTimeInterval(lookingTime)) }

  // the sheets and popovers over it, which are windows of their own
  let above = before.prefix { $0.id != w.id }.filter { v in v.pid == w.pid && v.frame.intersects(shows) && finds.popups.contains { near($0.frame, v.frame) } }
  let content = try shareable([w] + above, display: d?.id)
  var image = try shootWindow(w, with: Array(above), d, content, full.width, full.height)
  if part != nil {
    guard let cut = inPicture(shows, of: rect, scale: full.scale).flatMap({ image.cropping(to: $0) }) else { throw noPicture }
    image = cut
  }

  let after = onScreen(rules)
  guard let now = after.first(where: { $0.id == id }) else { throw windowGone }
  // resized meanwhile, it was scaled into the picture some other way: made again
  if isPrivate(now, rules) || now.frame.size != w.frame.size { return nil }
  if canLook { finds.lookAgain(also: [], now: [now], now.frame) }

  var grey: [CGRect] = [], blanked = 0
  if !finds.unchecked.isEmpty {
    grey = [shows]
    blanked = 1
  } else {
    // if the window moved meanwhile, a box was found where it was before or after: paint both
    let moved = CGPoint(x: rect.minX - now.frame.minX, y: rect.minY - now.frame.minY)
    let sheets = finds.sheetWindows(before, after)
    for box in finds.boxes {
      // what's on the window itself is hidden where one of its sheets is over it
      let hiding = box.window == nil ? [] : before.filter { sheets.contains($0.id) }.flatMap { solid($0.frame) }
      let spots = subtract(swept(box), hiding)
      let parts = spots.flatMap { [$0, $0.offsetBy(dx: moved.x, dy: moved.y)] }.filter { $0.intersects(shows) }
      if parts.isEmpty { continue }
      grey += parts
      blanked += 1
    }
  }
  return Taken(image: try paint(image, grey: grey, of: shows, size), rect: shows, scale: size.scale, blanked: blanked, unsure: !canLook || !finds.unchecked.isEmpty)
}

// MARK: which windows are over it

/// The windows over a picture at one moment, front to back, and what's left out of it (Stack, geometry.swift).
private struct Look {
  let windows: [Win]
  let stack: Stack

  init(_ rect: CGRect, _ rules: Rules) {
    var all = rules
    all.own = []
    // with the desktop's own windows: a private app's there is left out too
    let windows = onScreen(all, [.optionOnScreenOnly]).filter { $0.frame.intersects(rect) }
    let byId = Dictionary(windows.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let end = Date().addingTimeInterval(browserTime)
    self.windows = windows
    stack = Stack(windows.map { Pane(id: $0.id, pid: $0.pid, app: $0.app, name: $0.name, frame: $0.frame, layer: $0.layer) }, rules,
      privately: { p in byId[p.id].map { isPrivate($0, rules, until: end) } ?? true },
      insides: { p in byId[p.id].map(solidParts) ?? [p.frame] },
      clear: seeThrough())
  }
}

private func seeThrough() -> Set<CGWindowID> {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  return Set(list.compactMap { w in
    let faint = ((w[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1) < 0.9 || (w[kCGWindowSharingState as String] as? NSNumber)?.intValue == 0
    return faint ? (w[kCGWindowNumber as String] as? NSNumber)?.uint32Value : nil
  })
}

// MARK: what mustn't show

/// A box that mustn't show, its app, and where it was. `window`: the one it's on, or nil when it's on a sheet or
/// a popover, or it isn't known which.
private struct SecretBox { let e: AXUIElement; let pid: pid_t; let window: CGWindowID?; let frame: CGRect }

/// Everywhere a box was while the picture was made, and a little more: it may have scrolled through any place
/// between where it was found and where it is now.
private func swept(_ box: SecretBox) -> CGRect {
  let now = frame(box.e).flatMap { $0.isEmpty ? nil : $0 }
  return (now.map { box.frame.union($0) } ?? box.frame).insetBy(dx: -3, dy: -3)
}

/// What looking through windows found: secret boxes, sheets and popovers, and where one look wasn't enough.
private struct Finds {
  var boxes: [SecretBox] = []
  /// sheets and popovers of the windows looked through
  var popups: [(pid: pid_t, sheet: Bool, frame: CGRect)] = []
  /// windows whose own element in the app was found
  var matched: Set<CGWindowID> = []
  /// windows that couldn't be looked through in time
  var unchecked: [Win] = []
  /// windows with a large empty part, where a web page may only wake because it was looked at
  private var waking: [Win] = []
  private var seen: [CGWindowID: Seen] = [:]

  /// The sheets' own windows that were there both before and after the picture.
  func sheetWindows(_ before: [Win], _ after: [Win]) -> Set<CGWindowID> {
    let there = before.filter { w in popups.contains { $0.sheet && $0.pid == w.pid && near($0.frame, w.frame) } }
    return Set(there.filter { w in after.contains { $0.id == w.id && near($0.frame, w.frame) } }.map(\.id))
  }

  mutating func look(_ w: Win, _ area: CGRect, until end: Date) {
    if !walk(w, area, end) && !unchecked.contains(where: { $0.id == w.id }) { unchecked.append(w) }
  }

  /// After the picture: windows that came up since, and ones that may not have been awake. A web page starts
  /// describing itself only once it's asked, and bit by bit, so a window with an empty part is looked at until
  /// that's filled and it stops growing, for a moment. What stays empty is remembered: it isn't waited for again.
  mutating func lookAgain(also new: [Win], now: [Win], _ area: CGRect) {
    for w in new { look(w, area, until: Date().addingTimeInterval(lookingTime / 2)) }
    var open = waking.map { w in now.first { $0.id == w.id } ?? w }
    let first = seen
    let end = Date().addingTimeInterval(1.5)
    while !open.isEmpty && Date() < end {
      usleep(200_000)
      open = open.filter { w in
        let had = seen[w.id]?.count ?? 0
        look(w, area, until: Date().addingTimeInterval(lookingTime))
        guard !unchecked.contains(where: { $0.id == w.id }), let s = seen[w.id] else { return false }
        return s.count > had || s.gaps || unsettled(s.empty, w.id)
      }
    }
    for w in waking { if let s = seen[w.id], s.count == first[w.id]?.count { settled.with { $0[w.id] = s.empty } } }
  }

  /// Walks a window for password boxes, card numbers and boxes named for a code or a key, only what meets `area`.
  /// False when it couldn't be done in time.
  private mutating func walk(_ w: Win, _ area: CGRect, _ end: Date) -> Bool {
    // a hung or stopped app tells nothing, so nothing in its window is known
    guard answers(w.pid) else { return false }
    // Chrome and the like describe their pages only once asked, and need a moment the first time
    while apps.stillOpening(w.pid) {
      if Date() >= end { return false }
      usleep(50_000)
    }
    // a window the app doesn't list under this frame (it's moving, or it's a sheet or a popover): all of its
    // windows then, all the way down, since a popover can hang off something far from it
    let top = axWindow(w)
    if top != nil { matched.insert(w.id) }
    var queue = (top.map { [$0] } ?? elements(apps.element(w.pid), kAXWindowsAttribute)).map { (e: $0, floating: top == nil) }
    let roots = queue.count
    var i = 0, found = Seen()
    while i < queue.count {
      guard Date() < end, i < 5000 else { return false }
      let e = queue[i].e
      var floating = queue[i].floating
      i += 1
      guard let f = Facts(e, kids: true) else {
        // a window that can't be asked isn't one with nothing in it; a thing in it may just have gone
        if i <= roots || isStuck(pid(of: e)) { return false }
        found.gaps = true
        continue
      }
      // a locked Mac answers with the app itself where its window should be: that's no look at all
      if f.role == kAXApplicationRole as String { return false }
      if top != nil, let r = f.frame, r.width > 0, r.height > 0, !r.intersects(area) { continue }
      if f.role == kAXSheetRole as String || f.role == "AXPopover" {
        floating = true
        // only this window's own: another's sheet, drawn onto this picture, would show what isn't in it
        if top != nil, let r = f.frame { popups.append((w.pid, f.role == kAXSheetRole as String, r)) }
      }
      let secret = f.isSecret || f.isText && holdsCard(e)
      if secret, let r = f.frame, !boxes.contains(where: { CFEqual($0.e, e) }) { boxes.append(SecretBox(e: e, pid: w.pid, window: floating ? nil : w.id, frame: r)) }
      // in text and buttons there's only a popover hung on them to find, among the first things they hold
      if secret || f.isText || f.role == kAXButtonRole as String || f.role == kAXStaticTextRole as String {
        queue += f.kids.prefix(8).map { ($0, floating) }
        continue
      }
      if f.kids.isEmpty, f.role == kAXGroupRole as String || f.role == "AXWebArea", let r = f.frame, r.width >= 100, r.height >= 40, r.intersects(area) { found.empty.append(r) }
      if f.role == "AXWebArea", let inside = textBoxes(e) {
        queue += inside.map { ($0, floating) }
        continue
      }
      // a long table: only the rows in view
      let rows = f.role == kAXTableRole as String || f.role == kAXOutlineRole as String ? elements(e, kAXVisibleRowsAttribute) : []
      queue += (rows.isEmpty ? f.kids : rows).map { ($0, floating) }
    }
    found.count = i
    seen[w.id] = found
    if unsettled(found.empty, w.id) && !waking.contains(where: { $0.id == w.id }) { waking.append(w) }
    return true
  }
}

/// What a walk saw of a window, for telling whether a web page in it may still be waking.
private struct Seen {
  var count = 0
  /// large empty parts, and whether something in it couldn't be asked
  var empty: [CGRect] = [], gaps = false
}
/// The parts of windows that stayed empty when they were waited for.
private let settled = Locked<[CGWindowID: [CGRect]]>([:])
private func unsettled(_ empty: [CGRect], _ window: CGWindowID) -> Bool {
  let known = settled.now[window] ?? []
  return empty.contains { e in !known.contains { near($0, e) } }
}

/// Whether an app answers at all. Asked first: a stopped one would otherwise look like one with nothing in it.
private func answers(_ pid: pid_t) -> Bool {
  _ = ask(AXUIElementCreateApplication(pid), [kAXRoleAttribute])
  return !isStuck(pid)
}

private func holdsCard(_ e: AXUIElement) -> Bool { str(e, kAXValueAttribute).map(isCardNumber) ?? false }

/// A web page's text boxes in one question, since walking a big page takes too long. Nil when it can't say.
private func textBoxes(_ page: AXUIElement) -> [AXUIElement]? {
  let query: [String: Any] = ["AXSearchKey": ["AXTextFieldSearchKey"], "AXDirection": "AXDirectionNext", "AXImmediateDescendantsOnly": false, "AXResultsLimit": 500, "AXVisibleOnly": true]
  var out: CFTypeRef?
  guard AXUIElementCopyParameterizedAttributeValue(page, "AXUIElementsForSearchPredicate" as CFString, query as CFDictionary, &out) == .success, let found = out as? [AXUIElement], found.count < 500 else { return nil }
  return found
}

// MARK: ScreenCaptureKit

/// ScreenCaptureKit's own list takes about 55 ms: the last one is used while it still has every window that matters.
private let kept = Locked<Any?>(nil)

@available(macOS 14.0, *)
private func shareable(_ windows: [Win], display: CGDirectDisplayID?) throws -> SCShareableContent {
  if let c = kept.now as? SCShareableContent, windows.allSatisfy({ w in c.windows.contains { $0.windowID == w.id && $0.frame == w.frame } }), display.map({ id in c.displays.contains { $0.displayID == id } }) ?? true { return c }
  let c: SCShareableContent = try waitFor { SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true, completionHandler: $0) }
  kept.with { $0 = c }
  return c
}

/// One window, exactly as big as its frame, covered or not. A picture of one window squeezes its child windows
/// in or leaves them out, so with a sheet or a popover over it (or before macOS 14.2) it's cut from its screen
/// with only those windows in it.
@available(macOS 14.0, *)
private func shootWindow(_ w: Win, with above: [Win], _ d: Display?, _ content: SCShareableContent, _ width: Int, _ height: Int) throws -> CGImage {
  let ids = Set([w.id] + above.map(\.id)), theirs = content.windows.filter { ids.contains($0.windowID) }
  guard let one = theirs.first(where: { $0.windowID == w.id }) else { throw windowGone }
  if above.isEmpty, #available(macOS 14.2, *) { return try shoot(SCContentFilter(desktopIndependentWindow: one), width, height, alone: true) }
  guard let d, let screen = content.displays.first(where: { $0.displayID == d.id }) else { throw windowGone }
  return try shoot(SCContentFilter(display: screen, including: theirs), width, height, source: w.frame.offsetBy(dx: -d.frame.minX, dy: -d.frame.minY), alone: true)
}

/// `alone`: a picture of one window, with nothing but what the filter names.
@available(macOS 14.0, *)
private func shoot(_ filter: SCContentFilter, _ width: Int, _ height: Int, source: CGRect? = nil, alone: Bool = false) throws -> CGImage {
  let c = SCStreamConfiguration()
  c.width = width
  c.height = height
  c.showsCursor = false
  c.colorSpaceName = CGColorSpace.sRGB
  if let source { c.sourceRect = source }
  if alone {
    // its shadow and child windows would be squeezed into the picture with it
    c.ignoreShadowsSingleWindow = true
    if #available(macOS 14.2, *) { c.includeChildWindows = false }
  }
  return try waitFor { SCScreenshotManager.captureImage(contentFilter: filter, configuration: c, completionHandler: $0) }
}

/// ScreenCaptureKit answers later, on its own threads. A request waits for it, but not for long.
@available(macOS 14.0, *)
private func waitFor<T>(_ start: (@escaping (T?, Error?) -> Void) -> Void) throws -> T {
  let done = DispatchSemaphore(value: 0)
  let got = Locked<(T?, Error?)>((nil, nil))
  start { value, error in
    got.with { $0 = (value, error) }
    done.signal()
  }
  guard done.wait(timeout: .now() + 4) == .success else { throw fail("Taking the picture took too long. Try again.", "busy") }
  let (value, error) = got.now
  if let value { return value }
  if (error as? SCStreamError)?.code == .userDeclined { throw noRecording }
  throw noPicture
}

/// The picture at its size with grey over what mustn't show, in one pass.
private func paint(_ image: CGImage?, grey: [CGRect], of rect: CGRect, _ size: (width: Int, height: Int, scale: CGFloat)) throws -> CGImage {
  guard let space = CGColorSpace(name: CGColorSpace.sRGB),
    let ctx = CGContext(data: nil, width: size.width, height: size.height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
    let gray = CGColor(colorSpace: space, components: [CGFloat(0x8a) / 255, CGFloat(0x8a) / 255, CGFloat(0x8a) / 255, 1])
  else { throw noPicture }
  // CGContext counts from the bottom
  func up(_ r: CGRect) -> CGRect { CGRect(x: r.minX, y: CGFloat(size.height) - r.maxY, width: r.width, height: r.height) }
  ctx.interpolationQuality = .high
  if let image { ctx.draw(image, in: CGRect(x: 0, y: 0, width: size.width, height: size.height)) }
  ctx.setFillColor(gray)
  for r in grey.compactMap({ inPicture($0, of: rect, scale: size.scale) }) { ctx.fill(up(r)) }
  guard let out = ctx.makeImage() else { throw noPicture }
  return out
}
