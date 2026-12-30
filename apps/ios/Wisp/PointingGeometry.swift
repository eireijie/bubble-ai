import CoreGraphics
import Foundation

/**
 * Where a finger is on an agent's screen as the phone shows it, where something on that screen is in
 * the view, and what a pick made there says (the web's pointing/geometry.ts and picks.ts). "View" is
 * the phone's points; "screen" is the computer's own pixels. No UIKit here: scripts/logic-tests.sh
 * runs it on a Mac.
 */
enum PointingGeometry {
  // MARK: places

  /** A finger's place as fractions of the screen and its pixels; nil off the picture. */
  static func pointerOn(_ client: CGPoint, picture: CGRect, screen: ScreenSize) -> (fx: Double, fy: Double, at: ScreenPoint)? {
    let fx = Double((client.x - picture.minX) / picture.width), fy = Double((client.y - picture.minY) / picture.height)
    // a picture with no size gives NaN, which is off it too
    guard fx >= 0, fy >= 0, fx <= 1, fy <= 1 else { return nil }
    return (fx, fy, ScreenPoint(x: (fx * screen.width).rounded(), y: (fy * screen.height).rounded()))
  }

  /** The same, kept on the picture: a drag that leaves it stops at its edge. */
  static func pinnedOn(_ client: CGPoint, picture: CGRect, screen: ScreenSize) -> ScreenPoint {
    func part(_ at: CGFloat, _ start: CGFloat, _ size: CGFloat) -> Double { size > 0 ? max(0, min(1, Double((at - start) / size))) : 0 }
    return ScreenPoint(x: (part(client.x, picture.minX, picture.width) * screen.width).rounded(), y: (part(client.y, picture.minY, picture.height) * screen.height).rounded())
  }

  /** A rect on the screen as points in the layer drawn over it; `layer` is that layer's corner and `scale` how much it was blown up. */
  static func onView(_ r: ScreenRect, picture: CGRect, screen: ScreenSize, layer: CGPoint = .zero, scale: CGFloat = 1) -> CGRect {
    let sx = screen.width > 0 ? picture.width / screen.width : 0, sy = screen.height > 0 ? picture.height / screen.height : 0
    return CGRect(x: (picture.minX + r.x * sx - layer.x) / scale, y: (picture.minY + r.y * sy - layer.y) / scale, width: r.width * sx / scale, height: r.height * sy / scale)
  }

  /** Whole pixels, inside the screen. */
  static func clipTo(_ r: ScreenRect, screen: ScreenSize) -> ScreenRect {
    func within(_ v: Double, _ most: Double) -> Double { max(0, min(most, v.rounded())) }
    let x = within(r.x, screen.width), y = within(r.y, screen.height)
    return ScreenRect(x: x, y: y, width: within(r.x + r.width, screen.width) - x, height: within(r.y + r.height, screen.height) - y)
  }

  /** The rect between two corners, whichever way they were dragged. */
  static func spanning(_ a: ScreenPoint, _ b: ScreenPoint) -> ScreenRect { ScreenRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y)) }

  /** A rect as fractions of the screen (a pick's `part`). */
  static func partOf(_ r: ScreenRect, screen: ScreenSize) -> ScreenRect {
    func share(_ v: Double, _ of: Double) -> Double { of > 0 ? max(0, min(1, v / of)) : 0 }
    return ScreenRect(x: share(r.x, screen.width), y: share(r.y, screen.height), width: share(r.width, screen.width), height: share(r.height, screen.height))
  }

  /** A patch of the screen around a point, kept on it: what a tap takes when nothing says what's there. */
  static func patchAt(_ p: ScreenPoint, screen: ScreenSize) -> ScreenRect {
    let width = min(240, screen.width), height = min(160, screen.height)
    func start(_ at: Double, _ size: Double, _ most: Double) -> Double { max(0, min(most - size, (at - size / 2).rounded())) }
    return ScreenRect(x: start(p.x, width, screen.width), y: start(p.y, height, screen.height), width: width, height: height)
  }

  /** What's around a rect, for the second picture: twice its size, never less than a fair view, kept on the screen. */
  static func around(_ r: ScreenRect, screen: ScreenSize) -> ScreenRect {
    let width = min(screen.width, max(640, r.width * 2)), height = min(screen.height, max(420, r.height * 2))
    func start(_ middle: Double, _ size: Double, _ most: Double) -> Double { max(0, min(most - size, (middle - size / 2).rounded())) }
    return ScreenRect(x: start(r.x + r.width / 2, width, screen.width), y: start(r.y + r.height / 2, height, screen.height), width: width, height: height)
  }

  // MARK: pictures (PickPictures.swift draws them)

  /** The longest side of a pick's picture and of the one around it, and their JPEG quality, as on the web. */
  static let longest = 1600.0
  static let aroundLongest = 1280.0
  static let quality = 0.85

  /** How many pixels a picture of `r` has: never more than `longest` on a side, never blown up. */
  static func pieceSize(_ r: ScreenRect, longest: Double) -> ScreenSize {
    let s = min(1, longest / max(r.width, r.height, 1))
    return ScreenSize(width: max(1, (r.width * s).rounded()), height: max(1, (r.height * s).rounded()))
  }

  static func overlaps(_ a: ScreenRect, _ b: ScreenRect) -> Bool { a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height }

  /** Where the private boxes are in a picture of `r` that has `size` pixels, a little larger than they are so no edge shows. */
  static func covers(_ secrets: [ScreenRect], in r: ScreenRect, size: ScreenSize) -> [ScreenRect] {
    guard r.width > 0, r.height > 0 else { return [] }
    let sx = size.width / r.width, sy = size.height / r.height, edge = 2.0
    return secrets.compactMap { s in
      let grown = ScreenRect(x: s.x - edge, y: s.y - edge, width: s.width + edge * 2, height: s.height + edge * 2)
      guard s.width > 0, s.height > 0, overlaps(grown, r) else { return nil }
      let x = max(0, ((grown.x - r.x) * sx).rounded(.down)), y = max(0, ((grown.y - r.y) * sy).rounded(.down))
      let right = min(size.width, ((grown.x + grown.width - r.x) * sx).rounded(.up)), bottom = min(size.height, ((grown.y + grown.height - r.y) * sy).rounded(.up))
      return ScreenRect(x: x, y: y, width: right - x, height: bottom - y)
    }
  }

  // MARK: what's there

  private static let kinds = [
    "button": "Button", "link": "Link", "textbox": "Text box", "searchbox": "Search box", "checkbox": "Checkbox", "radio": "Option", "switch": "Switch", "combobox": "Drop-down", "listbox": "List", "option": "Option",
    "tab": "Tab", "menuitem": "Menu item", "menuitemcheckbox": "Menu item", "menuitemradio": "Menu item", "menu": "Menu", "image": "Picture", "img": "Picture", "figure": "Picture", "video": "Video", "canvas": "Picture",
    "table": "Table", "grid": "Table", "row": "Row", "cell": "Cell", "gridcell": "Cell", "columnheader": "Column", "rowheader": "Row", "heading": "Heading", "listitem": "Item", "list": "List", "slider": "Slider",
    "spinbutton": "Number box", "dialog": "Dialog", "alertdialog": "Dialog", "toolbar": "Toolbar", "navigation": "Menu", "tablist": "Tabs", "form": "Form", "frame": "Frame", "label": "Label", "paragraph": "Text",
  ]

  /** What's there, in a few words; "Private" for a password box, "Area" when nothing says. */
  static func tagText(_ el: PageElement?) -> String {
    guard let el else { return "Area" }
    if el.secret == true { return "Private" }
    let kind = kinds[el.role] ?? (el.name.isEmpty ? "Area" : "Text"), name = el.name.trimmingCharacters(in: .whitespacesAndNewlines)
    return !name.isEmpty && name != kind ? "\(kind) · \(name)" : kind
  }

  /** No longer than `most`, as the server counts it, and never half a character. */
  static func cut(_ s: String, _ most: Int) -> String {
    guard s.utf16.count > most else { return s }
    var out = String.UnicodeScalarView(), n = 0
    for c in s.unicodeScalars {
      n += UTF16.width(c)
      if n > most { break }
      out.append(c)
    }
    return String(out)
  }

  /**
   * The pick itself: what the page said, where it was, and whose computer. The computer is the one being
   * viewed, never one an answer names, and a password box's words are never in it. `element` is nil for a region;
   * `window` is the one it's in, when the computer says.
   */
  static func makePick(id: String, n: Int, computerId: String, device: String, agentId: String? = nil, screen: ScreenSize, rect: ScreenRect,
                       element: PageElement?, window: Inspection.Window? = nil, sure: Double, at: String) -> ScreenPick {
    let el = element?.secret == true ? nil : element
    var pick = ScreenPick(id: id, n: n, name: "", kind: el == nil ? .region : .element,
                          on: ScreenPick.On(kind: "computer", computerId: computerId, device: cut(device, 120), agentId: agentId),
                          rect: rect, part: partOf(rect, screen: screen), sure: sure, at: at)
    func said(_ s: String?) -> String? { s?.isEmpty == false ? s : nil }
    // in a browser what's there is the page's; in any other app, that app's
    if let app = said(el == nil ? window?.app : el?.app) { pick.app = ScreenPick.App(name: cut(app, 120)) }
    let title = el != nil && el?.app == nil ? said(el?.title) ?? said(window?.title) : said(window?.title) ?? said(el?.title)
    if title != nil || window != nil { pick.window = ScreenPick.Window(title: cut(title ?? "", 300), id: window?.id) }
    pick.url = ScreenPick.address(el == nil ? window?.url : el?.url)
    if let el {
      let value = el.value.flatMap { $0.isEmpty ? nil : cut($0, 1000) }
      pick.element = ScreenPick.Element(role: cut(el.role, 60), name: cut(el.name, 300), value: value,
                                        path: (el.path ?? []).suffix(12).map { cut($0, 120) }, can: (el.can ?? []).prefix(8).map { cut($0, 30) })
      pick.readBy = el.app == nil ? "page" : "app"
    }
    pick.name = ScreenPick.nameFor(kind: pick.kind, element: pick.element, app: pick.app, window: pick.window, text: pick.text)
    return pick
  }

  /** An id no other pick has. */
  static func pickId() -> String { "pick-" + UUID().uuidString.lowercased() }
}
