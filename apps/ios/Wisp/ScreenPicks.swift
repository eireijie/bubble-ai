import CoreGraphics
import Foundation

// What a person points at on a screen (Point and Chat), as it travels with their message:
// packages/core/src/screen.ts. On the phone that's something on an agent's computer; what was pointed
// at elsewhere (their own Mac) is only shown. No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** A rectangle in the screen's own pixels, or as fractions of that screen (`part`). */
struct ScreenRect: Codable, Hashable, Sendable {
  var x: Double
  var y: Double
  var width: Double
  var height: Double

  func contains(_ p: ScreenPoint) -> Bool { p.x >= x && p.y >= y && p.x <= x + width && p.y <= y + height }
}

struct ScreenPoint: Hashable, Sendable {
  var x: Double
  var y: Double
}

struct ScreenSize: Codable, Hashable, Sendable {
  var width: Double
  var height: Double
}

/** What a page says is at a point of an agent's screen (PageElement), or the box typing goes to. */
struct PageElement: Codable, Hashable, Sendable {
  var url: String = ""
  var title: String? = nil
  /** button, link, textbox, checkbox… */
  var role: String
  /** its visible text or label */
  var name: String = ""
  /** a CSS selector when it has a stable one */
  var selector: String? = nil
  /** where it is, in the screen's own pixels (older devices don't say) */
  var rect: ScreenRect? = nil
  /** what a field holds; never a password's */
  var value: String? = nil
  /** what it sits in, outermost first */
  var path: [String]? = nil
  /** what can be done to it: press, edit, open */
  var can: [String]? = nil
  /** a password box: its value is never read, and it can't be pointed at */
  var secret: Bool? = nil
  /** the app it's in, when that isn't the browser (`url` is "" then) */
  var app: String? = nil
}

extension PageElement {
  private enum K: String, CodingKey { case url, title, role, name, selector, rect, value, path, can, secret, app }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: K.self)
    self.init(url: (try? c.decode(String.self, forKey: .url)) ?? "", title: try? c.decode(String.self, forKey: .title), role: (try? c.decode(String.self, forKey: .role)) ?? "",
              name: (try? c.decode(String.self, forKey: .name)) ?? "", selector: try? c.decode(String.self, forKey: .selector), rect: try? c.decode(ScreenRect.self, forKey: .rect),
              value: try? c.decode(String.self, forKey: .value), path: try? c.decode([String].self, forKey: .path), can: try? c.decode([String].self, forKey: .can),
              secret: try? c.decode(Bool.self, forKey: .secret), app: try? c.decode(String.self, forKey: .app))
  }
}

/** What's asked of the computer: what's at this place of its screen, in the screen's pixels (Store.inspect). */
struct InspectAsk: Equatable, Sendable {
  var x: Double
  var y: Double
  /** a place a picture is wanted of, so the answer says which private boxes are in it */
  var rect: ScreenRect? = nil
  /** the size of the screen these places are on */
  var space: ScreenSize
}

/** Its answer (core's `Inspected`): what's there, and for a `rect` where the private boxes in it are. */
struct Inspection: Sendable {
  /** A window there. */
  struct Window: Codable, Hashable, Sendable { var id: Int; var title: String; var app: String; var url: String? = nil }

  var element: PageElement? = nil
  /** nil: this computer couldn't say, which isn't the same as none */
  var secrets: [ScreenRect]? = nil
  /** the window it's in */
  var window: Window? = nil
  /** a computer that looks in its windows: what it can't say of one place, it may of another */
  var looks = false
  /** something there didn't answer in time, so a private box may be missing from `secrets` */
  var unsure = false
  /** a window there can't be looked into, so what's private in it isn't in `secrets`, however often it's asked */
  var blind = false
}

extension Inspection: Decodable {
  private enum K: String, CodingKey { case element, secrets, window, unsure, blind }
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: K.self)
    let found = try? c.decode(PageElement.self, forKey: .element)
    // where nothing but the window is known, that isn't one thing in it
    let element = c.contains(.window) && found?.role == "window" ? nil : found
    self.init(element: element, secrets: try? c.decode([ScreenRect].self, forKey: .secrets), window: try? c.decode(Window.self, forKey: .window),
              looks: c.contains(.window) || c.contains(.secrets), unsure: (try? c.decode(Bool.self, forKey: .unsure)) ?? false, blind: (try? c.decode(Bool.self, forKey: .blind)) ?? false)
  }
}

/** One thing pointed at (core ScreenPick). Reading one is lenient: what this version doesn't know, or can't read, is left out. */
struct ScreenPick: Codable, Hashable, Identifiable, Sendable {
  enum Kind: String, Codable, Sendable { case element, region, window, app, display, text }
  /** where it was: this person's own computer ("mine"), or an agent's ("computer"), and whose screen on a shared one */
  struct On: Codable, Hashable, Sendable { var kind: String; var computerId: String? = nil; var device: String? = nil; var agentId: String? = nil }
  struct App: Codable, Hashable, Sendable { var name: String; var id: String? = nil }
  struct Window: Codable, Hashable, Sendable { var title: String; var id: Int? = nil }
  struct Element: Codable, Hashable, Sendable { var role: String; var name: String; var value: String? = nil; var path: [String] = []; var can: [String] = [] }

  var id: String
  /** the number the person sees on it, and says: "compare 1 against 2" */
  var n: Int
  /** what the chip says; the person can change it */
  var name: String
  var kind: Kind
  var on: On
  var app: App? = nil
  var window: Window? = nil
  /** without its query or fragment, where keys travel */
  var url: String? = nil
  var element: Element? = nil
  /** the words in it, and how they were read ("app", "page", "picture") */
  var text: String? = nil
  var readBy: String? = nil
  var rect: ScreenRect
  var part: ScreenRect
  /** pictures of it and of what's around it: files uploaded with the message */
  var fileId: String? = nil
  var aroundFileId: String? = nil
  var sure: Double = 1
  var hidden: Bool? = nil
  /** no picture: a private box could have been in it, and what's there didn't answer */
  var unchecked: Bool? = nil
  /** it looked different a moment after it was picked, and its picture is from then */
  var changed: Bool? = nil
  var at: String

  static let maxInMessage = 12
}

extension ScreenPick {
  private enum K: String, CodingKey { case id, n, name, kind, on, app, window, url, element, text, readBy, rect, part, fileId, aroundFileId, sure, hidden, unchecked, changed, at }
  /** Only its number is needed: a pick with something missing still shows with its name and picture. */
  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: K.self)
    let n = try c.decode(Int.self, forKey: .n)
    let none = ScreenRect(x: 0, y: 0, width: 0, height: 0)
    self.init(id: (try? c.decode(String.self, forKey: .id)) ?? "pick-\(n)", n: n, name: (try? c.decode(String.self, forKey: .name)) ?? "",
              kind: (try? c.decode(Kind.self, forKey: .kind)) ?? .region, on: (try? c.decode(On.self, forKey: .on)) ?? On(kind: "mine"),
              app: try? c.decode(App.self, forKey: .app), window: try? c.decode(Window.self, forKey: .window), url: try? c.decode(String.self, forKey: .url),
              element: try? c.decode(Element.self, forKey: .element), text: try? c.decode(String.self, forKey: .text), readBy: try? c.decode(String.self, forKey: .readBy),
              rect: (try? c.decode(ScreenRect.self, forKey: .rect)) ?? none, part: (try? c.decode(ScreenRect.self, forKey: .part)) ?? none,
              fileId: try? c.decode(String.self, forKey: .fileId), aroundFileId: try? c.decode(String.self, forKey: .aroundFileId),
              sure: (try? c.decode(Double.self, forKey: .sure)) ?? 1, hidden: try? c.decode(Bool.self, forKey: .hidden),
              unchecked: try? c.decode(Bool.self, forKey: .unchecked), changed: try? c.decode(Bool.self, forKey: .changed), at: (try? c.decode(String.self, forKey: .at)) ?? "")
    if name.isEmpty { name = Self.nameFor(kind: kind, element: element, app: app, window: window, text: text) }
  }

  /** An address as a pick keeps it: queries and fragments often carry keys and names, so they go. nil when it isn't a web page's. */
  static func address(_ url: String?) -> String? {
    guard let url, var c = URLComponents(string: url), let scheme = c.scheme?.lowercased(), scheme == "http" || scheme == "https", c.host?.isEmpty == false else { return nil }
    c.scheme = scheme
    c.host = c.host?.lowercased()
    c.user = nil; c.password = nil; c.query = nil; c.fragment = nil
    if c.path.isEmpty { c.path = "/" }
    return c.string.map { String($0.prefix(600)) }
  }

  /** A name for a pick nobody named: what it is, in a few words (core pickName). */
  static func nameFor(kind: Kind, element: Element?, app: App?, window: Window?, text: String?) -> String {
    func clean(_ s: String?) -> String? {
      guard let s else { return nil }
      let t = String(s.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(60))
      return t.isEmpty ? nil : t
    }
    if let name = clean(element?.name) { return name }
    if kind == .text, let words = clean(text) { return words }
    if kind == .window || kind == .app, let name = clean(window?.title) ?? clean(app?.name) { return name }
    let inApp = clean(app?.name)
    if let role = element?.role, !role.isEmpty { return role.prefix(1).uppercased() + role.dropFirst() + (inApp.map { " in \($0)" } ?? "") }
    if let inApp { return "Part of \(inApp)" }
    return kind == .display ? "Whole screen" : "Part of the screen"
  }

  /** The app or page and the computer it was on, for the line under a picture opened large: "Numbers · Studio Mac". */
  var place: String {
    [app?.name ?? window?.title, on.device].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: " · ")
  }
}
