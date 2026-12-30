// A throwaway app for eyes-check.mjs: small windows with the things a person might point at, near the
// bottom right of the main screen. Never key, never active: non-activating panels of a program that macOS
// may not activate (otherwise it can give a new app the focus while its owner is away), so a click from
// whoever is using this Mac does nothing here and nothing is taken from them. It
// takes commands as JSON lines on stdin and says on stdout where its things are and what happened to them.
// The clicks and keys it "gets" are posted to its own process only (CGEvent.postToPid): the pointer never
// moves and no other app hears them. It quits on its own when nothing has been asked of it for 90
// seconds, and when stdin closes.
//
//   Check [--seconds 90]                      the main app
//   Check --banner x y width height           a second process standing in for a notification banner
import AppKit
import WebKit

let args = CommandLine.arguments
func argument(_ name: String, _ count: Int) -> [String]? {
  guard let i = args.firstIndex(of: name), i + count < args.count else { return nil }
  return Array(args[(i + 1)...(i + count)])
}
let lifetime = argument("--seconds", 1).flatMap { Double($0[0]) } ?? 90

/// Accessibility asks the application who has the focus and which window is its main one. Nothing here is ever key or
/// main, so it says both itself.
final class CheckApplication: NSApplication {
  var pretendFocus: Any?, pretendMain: Any?
  override var accessibilityFocusedUIElement: Any? {
    get { pretendFocus ?? super.accessibilityFocusedUIElement }
    set { pretendFocus = newValue }
  }
  // Swift has no property to override for this one: it's asked for the old way, which is what macOS still calls
  @available(macOS, deprecated: 10.10)
  override func accessibilityAttributeValue(_ name: NSAccessibility.Attribute) -> Any? {
    name == .mainWindow ? pretendMain : super.accessibilityAttributeValue(name)
  }
}
let app = CheckApplication.shared as! CheckApplication
// before anything runs; the script fails should it ever be activated
app.setActivationPolicy(.prohibited)
app.appearance = NSAppearance(named: .aqua)

func say(_ d: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: d) else { return }
  FileHandle.standardOutput.write(data + Data("\n".utf8))
}

/// The primary display's height: screen points count from its top left, AppKit from its bottom left.
let top = NSScreen.screens[0].frame.height
func topLeft(_ r: NSRect) -> [String: Any] { ["x": r.minX.rounded(), "y": (top - r.maxY).rounded(), "width": r.width.rounded(), "height": r.height.rounded()] }
func appKitPoint(_ x: CGFloat, _ y: CGFloat) -> NSPoint { NSPoint(x: x, y: top - y) }

/// A window that's only ever ordered front: never key or main, and clicking it doesn't activate the app. (One
/// that ignored the mouse would be skipped by accessibility's hit test too.)
final class Quiet: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}
func quiet(_ frame: NSRect, _ title: String, style: NSWindow.StyleMask = [.titled, .closable, .resizable]) -> Quiet {
  let w = Quiet(contentRect: frame, styleMask: style.union(.nonactivatingPanel), backing: .buffered, defer: false)
  w.title = title
  w.isReleasedWhenClosed = false
  w.hidesOnDeactivate = false
  w.isFloatingPanel = false
  w.isMovable = false
  w.animationBehavior = .none
  return w
}

/// A view whose coordinates count from the top, as the script's do.
final class Flipped: NSView { override var isFlipped: Bool { true } }
/// Words drawn as a picture: nothing in it says anything to accessibility.
final class Drawn: NSView {
  override var isFlipped: Bool { true }
  override func draw(_: NSRect) {
    NSColor.white.setFill()
    bounds.fill()
    ("DRAWN WORDS 7731" as NSString).draw(at: NSPoint(x: 6, y: 3), withAttributes: [.font: NSFont.boldSystemFont(ofSize: 16), .foregroundColor: NSColor.black])
  }
}
/// A button whose words are a label inside it, as many apps draw theirs.
final class LabelButton: NSView {
  var pressed: () -> Void = {}
  override var isFlipped: Bool { true }
  init(_ frame: NSRect, _ words: String) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.backgroundColor = NSColor(white: 0.9, alpha: 1).cgColor
    layer?.cornerRadius = 5
    let l = NSTextField(labelWithString: words)
    l.frame = NSRect(x: 12, y: 5, width: frame.width - 24, height: 16)
    addSubview(l)
    setAccessibilityElement(true)
    setAccessibilityRole(.button)
  }
  required init?(coder _: NSCoder) { fatalError() }
  override func accessibilityPerformPress() -> Bool { pressed(); return true }
}

/// A command as it looks in an open menu. A real menu would have to be opened on this Mac's screen, which
/// would take its input, so this stands in for one.
final class Command: NSView {
  var chosen: () -> Void = {}
  private let words: String
  override var isFlipped: Bool { true }
  init(_ words: String) {
    self.words = words
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.menuItem)
    setAccessibilityTitle(words)
  }
  required init?(coder _: NSCoder) { fatalError() }
  override func draw(_: NSRect) {
    NSColor(white: 0.93, alpha: 1).setFill()
    bounds.fill()
    (words as NSString).draw(at: NSPoint(x: 6, y: 3), withAttributes: [.font: NSFont.menuFont(ofSize: 12), .foregroundColor: NSColor.black])
  }
}

// MARK: the banner stand-in

if let at = argument("--banner", 4)?.compactMap(Double.init), at.count == 4 {
  let w = quiet(NSRect(x: at[0], y: top - at[1] - at[3], width: at[2], height: at[3]), "", style: [.borderless])
  w.level = .floating
  let v = Flipped(frame: NSRect(x: 0, y: 0, width: at[2], height: at[3]))
  v.wantsLayer = true
  v.layer?.backgroundColor = NSColor(red: 0.95, green: 0.95, blue: 0.2, alpha: 1).cgColor
  let l = NSTextField(labelWithString: "BANNER-SECRET from Alex")
  l.frame = NSRect(x: 10, y: at[3] / 2 - 9, width: at[2] - 20, height: 18)
  v.addSubview(l)
  w.contentView = v
  w.orderFrontRegardless()
  say(["ready": true, "pid": Int(ProcessInfo.processInfo.processIdentifier), "frame": topLeft(w.frame)])
  Thread.detachNewThread { while readLine() != nil {}; exit(0) }
  DispatchQueue.main.asyncAfter(deadline: .now() + lifetime) { exit(0) }
  app.run()
}

// MARK: the main app

let pageHTML = """
<!doctype html><meta charset="utf-8"><title>Orders</title>
<body style="font:12px -apple-system;margin:4px 6px;background:#fff;color:#000">
<h1 id="heading" style="font-size:15px;margin:0 0 2px">Orders</h1>
<p style="margin:2px 0">Flour delivery arrives Tuesday. <a id="link" href="#details">Delivery details</a></p>
<table border="1" style="border-collapse:collapse;margin:2px 0"><tr><th>Stock</th><th>Qty</th></tr>
<tr><th scope="row">Bread flour</th><td id="qty">12</td></tr><tr><th scope="row">Rye flour</th><td>3</td></tr></table>
<p style="margin:3px 0"><label>Password <input id="pw" type="password" value="web-secret-fake" style="width:110px"></label>
<label>One-time code <input id="otp" autocomplete="one-time-code" inputmode="numeric" value="918273" style="width:70px"></label></p>
<p style="margin:3px 0"><button id="update" onclick="document.getElementById('note').textContent='Note: updated '+new Date().getTime()">Update note</button>
<span id="note">Note: unchanged</span></p>
<script>
function rects() {
  const all = {};
  for (const id of ['heading', 'link', 'qty', 'pw', 'otp', 'update', 'note']) { const r = document.getElementById(id).getBoundingClientRect(); all[id] = [r.x, r.y, r.width, r.height]; }
  return all;
}
</script>
"""
let pageAddress = URL(string: "https://shop.test/orders?token=abc#x")!
let textLines = ["Order 1042 for Hollis Mill", "Error 0x80070057: file not found", "Check the path and try again.", "Total due: $1,284.50"]
var stock: [(String, String)] = [("Bread flour", "$4.20"), ("Rye flour", "$5.10"), ("Sea salt", "$1.30")] + (4...24).map { ("Item \($0)", "$\($0).00") }

final class Check: NSObject, NSApplicationDelegate, NSTableViewDataSource, NSTableViewDelegate, WKNavigationDelegate {
  let window: Quiet
  let content = Flipped(frame: NSRect(x: 0, y: 0, width: 520, height: 420))
  var things: [String: NSView] = [:]
  let table = NSTableView()
  let tableScroll = NSScrollView(frame: NSRect(x: 10, y: 108, width: 240, height: 86))
  let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 250, height: 86))
  var web: WKWebView!
  var webRects: [String: [Double]] = [:]
  var cover: Quiet?
  var popover: NSPopover?
  var badge: NSTitlebarAccessoryViewController?
  var asked = Date()
  var blinking: Timer?
  var spinning: Timer?
  let square = NSView(frame: NSRect(x: 20, y: 300, width: 60, height: 60))
  let caret = NSView(frame: NSRect(x: 448, y: 204, width: 2, height: 16))
  let tick = NSView(frame: NSRect(x: 470, y: 210, width: 4, height: 4))
  var typingInto: NSTextField?
  var shown = false
  var loads = 0

  override init() {
    let screen = NSScreen.screens[0].visibleFrame
    window = quiet(NSRect(x: screen.maxX - 540, y: screen.minY + 12, width: 520, height: 420), "Eyes check")
    super.init()
  }

  func place<V: NSView>(_ v: V, _ name: String, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> V {
    v.frame = NSRect(x: x, y: y, width: w, height: h)
    content.addSubview(v)
    things[name] = v
    return v
  }
  func field(_ name: String, _ label: String, _ value: String, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, secure: Bool = false) -> NSTextField {
    let f = place(secure ? NSSecureTextField() : NSTextField(), name, x, y, w, 24)
    f.stringValue = value
    f.setAccessibilityLabel(label)
    return f
  }

  func build() {
    content.wantsLayer = true
    content.layer?.backgroundColor = NSColor.white.cgColor
    window.contentView = content
    app.pretendMain = window

    _ = place(NSButton(title: "Add row", target: self, action: #selector(clicked(_:))), "add", 10, 10, 90, 26)
    let save = place(LabelButton(NSRect(x: 0, y: 0, width: 100, height: 26), "Save draft"), "save", 108, 10, 100, 26)
    save.pressed = { say(["app": "clicked", "name": "Save draft"]) }
    let supplierLabel = place(NSTextField(labelWithString: "Supplier"), "supplierLabel", 222, 14, 58, 18)
    let supplier = place(NSTextField(), "supplier", 284, 11, 226, 24)
    supplier.stringValue = "Hollis Mill"
    supplier.setAccessibilityTitleUIElement(supplierLabel.cell!)

    _ = field("secret", "Secret word", "hunter2-fake", 10, 44, 150, secure: true)
    _ = field("card", "Card number", "4242 4242 4242 4242", 170, 44, 170)
    _ = field("password", "Password", "correct-horse-fake", 350, 44, 160, secure: true)

    _ = place(NSButton(checkboxWithTitle: "Repeat weekly", target: self, action: #selector(clicked(_:))), "repeat", 10, 76, 130, 24)
    let slider = place(NSSlider(value: 4, minValue: 0, maxValue: 10, target: nil, action: nil), "slider", 150, 76, 150, 24)
    slider.setAccessibilityLabel("Quantity")
    let often = place(NSPopUpButton(), "often", 308, 75, 124, 26)
    often.addItems(withTitles: ["Weekly", "Monthly", "Yearly"])
    often.setAccessibilityLabel("How often")
    _ = place(NSTextField(labelWithString: "Stock: 42"), "stock", 440, 80, 70, 18)

    for (id, title, width) in [("item", "Item", 140.0), ("price", "Price", 80.0)] {
      let c = NSTableColumn(identifier: .init(id))
      c.title = title
      c.width = width
      table.addTableColumn(c)
    }
    table.dataSource = self
    table.delegate = self
    table.rowHeight = 17
    table.setAccessibilityLabel("Stock")
    tableScroll.documentView = table
    tableScroll.hasVerticalScroller = true
    content.addSubview(tableScroll)
    things["table"] = tableScroll

    let textScroll = NSScrollView(frame: NSRect(x: 260, y: 108, width: 250, height: 86))
    textView.string = textLines.joined(separator: "\n")
    textView.font = .systemFont(ofSize: 12)
    textView.isEditable = false
    textView.setAccessibilityLabel("Message")
    textScroll.documentView = textView
    textScroll.borderType = .bezelBorder
    content.addSubview(textScroll)
    things["text"] = textScroll

    let drawn = place(Drawn(), "drawn", 10, 200, 300, 26)
    drawn.setAccessibilityElement(false)
    let export = place(Command("Export as PDF…"), "command", 316, 202, 120, 22)
    export.chosen = { say(["app": "menu", "name": "Export as PDF…"]) }
    for (v, color) in [(caret, NSColor.black), (tick, NSColor.systemBlue)] {
      v.wantsLayer = true
      v.layer?.backgroundColor = color.cgColor
      v.isHidden = true
      content.addSubview(v)
    }

    web = place(WKWebView(frame: .zero, configuration: WKWebViewConfiguration()), "web", 10, 232, 500, 180)
    web.navigationDelegate = self
    web.loadHTMLString(pageHTML, baseURL: pageAddress)
    square.wantsLayer = true
    square.layer?.backgroundColor = NSColor.systemOrange.cgColor
    square.isHidden = true
    content.addSubview(square)

    let bar = NSMenu(), first = NSMenuItem(), file = NSMenuItem(title: "File", action: nil, keyEquivalent: "")
    first.submenu = NSMenu(title: "Eyes check")
    let menu = NSMenu(title: "File")
    menu.addItem(withTitle: "Save", action: #selector(menuChose(_:)), keyEquivalent: "s").target = self
    menu.addItem(withTitle: "Export as PDF…", action: #selector(menuChose(_:)), keyEquivalent: "").target = self
    file.submenu = menu
    bar.addItem(first)
    bar.addItem(file)
    app.mainMenu = bar

    // what's posted to this process is for the helper to see; nothing here acts on it by itself
    let input: NSEvent.EventTypeMask = [.leftMouseDown, .leftMouseUp, .leftMouseDragged, .rightMouseDown, .rightMouseUp, .rightMouseDragged, .otherMouseDown, .otherMouseUp, .mouseMoved, .keyDown, .keyUp, .flagsChanged, .scrollWheel]
    NSEvent.addLocalMonitorForEvents(matching: input) { _ in nil }
    for (name, what) in [(NSApplication.didBecomeActiveNotification, "active"), (NSWindow.didBecomeKeyNotification, "key")] {
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in say(["app": what]) }
    }
  }

  func applicationDidFinishLaunching(_: Notification) {
    build()
    window.orderFrontRegardless()
    Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in if Date().timeIntervalSince(self.asked) > lifetime { exit(0) } }
  }

  // MARK: where everything is

  func rect(_ v: NSView) -> [String: Any] {
    guard let w = v.window else { return [:] }
    return topLeft(w.convertToScreen(v.convert(v.bounds, to: nil)))
  }
  func rect(_ r: NSRect, in v: NSView) -> [String: Any] {
    guard let w = v.window else { return [:] }
    return topLeft(w.convertToScreen(v.convert(r, to: nil)))
  }
  func report(_ extra: [String: Any] = [:]) {
    var all: [String: Any] = [:]
    for (name, v) in things { all[name] = rect(v) }
    for row in 0..<3 {
      for (i, column) in ["item", "price"].enumerated() {
        all["cell.\(column).\(row)"] = rect(table.frameOfCell(atColumn: i, row: row), in: table)
      }
    }
    if let layout = textView.layoutManager, let container = textView.textContainer {
      var from = 0
      for (i, line) in textLines.enumerated() {
        let glyphs = layout.glyphRange(forCharacterRange: NSRange(location: from, length: (line as NSString).length), actualCharacterRange: nil)
        let box = layout.boundingRect(forGlyphRange: glyphs, in: container).offsetBy(dx: textView.textContainerOrigin.x, dy: textView.textContainerOrigin.y)
        all["line.\(i)"] = rect(box, in: textView)
        from += (line as NSString).length + 1
      }
    }
    for (name, r) in webRects {
      let y = web.isFlipped ? r[1] : Double(web.bounds.height) - r[1] - r[3]
      all["web.\(name)"] = rect(NSRect(x: r[0], y: y, width: r[2], height: r[3]), in: web)
    }
    var d: [String: Any] = ["things": all, "window": topLeft(window.frame), "windowId": window.windowNumber, "here": window.isOnActiveSpace || !window.isVisible, "screen": topLeft((window.screen ?? NSScreen.screens[0]).frame)]
    if let c = cover { d["cover"] = topLeft(c.frame); d["coverId"] = c.windowNumber }
    if let w = popover?.contentViewController?.view.window { d["popoverId"] = w.windowNumber }
    for (k, v) in extra { d[k] = v }
    say(d)
  }
  func webView(_: WKWebView, didFinish _: WKNavigation!) {
    web.evaluateJavaScript("rects()") { value, _ in
      self.webRects = (value as? [String: [Double]]) ?? [:]
      self.loads += 1
      // the page needs a moment to say what's in it
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self.report(self.loads == 1 ? ["ready": true, "pid": Int(ProcessInfo.processInfo.processIdentifier)] : ["did": "page"]) }
    }
  }

  func numberOfRows(in _: NSTableView) -> Int { stock.count }
  func tableView(_: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
    let cell = NSTableCellView()
    let l = NSTextField(labelWithString: column?.identifier.rawValue == "price" ? stock[row].1 : stock[row].0)
    l.frame = NSRect(x: 2, y: 0, width: (column?.width ?? 80) - 4, height: 17)
    cell.addSubview(l)
    cell.textField = l
    return cell
  }

  @objc func clicked(_ b: NSButton) { say(["app": "clicked", "name": b.title]) }
  @objc func menuChose(_ m: NSMenuItem) { say(["app": "menu", "name": m.title]) }

  // MARK: its own input, posted to itself

  let source = CGEventSource(stateID: .privateState)
  func windowNumber(at p: CGPoint) -> Int {
    let q = appKitPoint(p.x, p.y)
    return [cover, window].compactMap { $0 }.first { $0.isVisible && $0.frame.contains(q) }?.windowNumber ?? window.windowNumber
  }
  func post(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton = .left, clicks: Int = 1) {
    guard let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button) else { return }
    let n = Int64(windowNumber(at: p))
    e.setIntegerValueField(.mouseEventClickState, value: Int64(clicks))
    e.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: n)
    e.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: n)
    e.postToPid(getpid())
  }
  func click(_ p: CGPoint, button: CGMouseButton = .left, clicks: Int = 1) {
    post(button == .left ? .leftMouseDown : .rightMouseDown, p, button, clicks: clicks)
    post(button == .left ? .leftMouseUp : .rightMouseUp, p, button, clicks: clicks)
  }
  func press(_ code: CGKeyCode, _ flags: CGEventFlags = [], text: String? = nil) {
    for down in [true, false] {
      guard let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else { continue }
      e.flags = flags
      if let text {
        var units = Array(text.utf16)
        e.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
      }
      e.postToPid(getpid())
    }
  }
  /// What a click there does here: a button is pressed, a text box takes the focus, anything else takes it away.
  func land(_ p: CGPoint) {
    let inWindow = window.convertPoint(fromScreen: appKitPoint(p.x, p.y))
    var v = content.hitTest(content.superview?.convert(inWindow, from: nil) ?? inWindow)
    while let x = v, !(x is NSButton || x is LabelButton || x is Command || x is NSTextField && (x as! NSTextField).isEditable || x is NSTableView || x is NSSlider) { v = x.superview }
    if let f = v as? NSTextField, f.isEditable { return focus(f) }
    focus(nil)
    // the pop-up is left closed: an open menu would take this Mac's input
    if let b = v as? NSButton, !(b is NSPopUpButton) { b.performClick(nil) }
    if let b = v as? LabelButton { b.pressed() }
    if let c = v as? Command { c.chosen() }
    if let t = v as? NSTableView { t.selectRowIndexes([t.row(at: t.convert(inWindow, from: nil))], byExtendingSelection: false) }
    let onWeb = web.convert(inWindow, from: nil)
    if web.bounds.contains(onWeb) {
      let y = web.isFlipped ? onWeb.y : web.bounds.height - onWeb.y
      web.evaluateJavaScript("document.elementFromPoint(\(onWeb.x), \(y))?.click()")
    }
  }
  func focus(_ f: NSTextField?) {
    typingInto = f
    window.makeFirstResponder(f)
    declare(f?.cell)
  }
  /// Says another window is in use, and the main one now, as an app does when one becomes key. These never do.
  func windowChanged(_ main: NSWindow?) {
    app.pretendMain = main
    NSAccessibility.post(element: app, notification: .focusedWindowChanged)
  }
  /// Says who has the focus, as a key window would.
  func declare(_ element: Any?) {
    app.pretendFocus = element
    NSAccessibility.post(element: element ?? content, notification: .focusedUIElementChanged)
  }

  // MARK: commands

  func run(_ c: [String: Any]) {
    asked = Date()
    let what = c["do"] as? String ?? ""
    func n(_ k: String) -> CGFloat { CGFloat((c[k] as? NSNumber)?.doubleValue ?? 0) }
    let p = CGPoint(x: n("x"), y: n("y"))
    var delay = 0.15
    var extra: [String: Any] = [:]
    switch what {
    case "report": delay = 0
    case "move":
      // in small steps, as a window dragged by hand
      let from = window.frame.origin, steps = 12
      for i in 1...steps {
        DispatchQueue.main.asyncAfter(deadline: .now() + Double(i) * 0.025) {
          self.window.setFrameOrigin(NSPoint(x: from.x + n("dx") * CGFloat(i) / CGFloat(steps), y: from.y - n("dy") * CGFloat(i) / CGFloat(steps)))
        }
      }
      delay = 0.5
    case "resize": window.setFrame(NSRect(x: window.frame.minX, y: window.frame.minY, width: n("width"), height: n("height")), display: true)
    case "title": window.title = c["title"] as? String ?? "Eyes check"
    case "incognito":
      // as a browser says in its toolbar that a window is private
      let on = c["on"] as? Bool == true
      if on, badge == nil {
        let b = NSTitlebarAccessoryViewController(), button = NSButton(title: "Incognito", target: nil, action: nil)
        button.controlSize = .small
        button.sizeToFit()
        b.view = button
        b.layoutAttribute = .right
        window.addTitlebarAccessoryViewController(b)
        badge = b
      }
      if !on, let b = badge, let i = window.titlebarAccessoryViewControllers.firstIndex(of: b) {
        window.removeTitlebarAccessoryViewController(at: i)
        badge = nil
      }
    case "cover":
      let box = window.convertToScreen(things["text"]!.convert(things["text"]!.bounds, to: nil))
      let w = quiet(NSRect(x: box.minX + 90, y: box.minY - 20, width: 190, height: 90), "Cover")
      let v = Flipped(frame: NSRect(x: 0, y: 0, width: 190, height: 90))
      v.wantsLayer = true
      v.layer?.backgroundColor = NSColor(red: 1, green: 0, blue: 1, alpha: 1).cgColor
      let l = NSTextField(labelWithString: "COVER-WINDOW")
      l.frame = NSRect(x: 40, y: 36, width: 130, height: 18)
      v.addSubview(l)
      w.contentView = v
      w.orderFrontRegardless()
      cover = w
      windowChanged(w)
    case "uncover": cover?.close(); cover = nil; windowChanged(window)
    case "raise":
      let w = c["cover"] as? Bool == true ? cover : window
      w?.orderFrontRegardless()
      windowChanged(w)
    case "sheet":
      let p = quiet(NSRect(x: 0, y: 0, width: 240, height: 90), "", style: [.titled])
      p.contentView!.addSubview(NSTextField(labelWithString: "SHEET"))
      window.beginSheet(p)
      windowChanged(window)
      delay = 0.6
    case "unsheet":
      if let p = window.attachedSheet { window.endSheet(p); p.orderOut(nil) }
      windowChanged(window)
      delay = 0.6
    case "popover":
      // reaching past the window it hangs on, as one from something at its edge does
      let p = NSPopover(), inside = NSViewController()
      inside.view = Flipped(frame: NSRect(x: 0, y: 0, width: 200, height: 80))
      inside.view.addSubview(NSTextField(labelWithString: "POPOVER"))
      p.contentViewController = inside
      p.animates = false
      p.behavior = .applicationDefined
      p.show(relativeTo: things["add"]!.bounds, of: things["add"]!, preferredEdge: .minX)
      popover = p
      windowChanged(window)
      delay = 0.6
    case "unpopover":
      popover?.close()
      popover = nil
      windowChanged(window)
      delay = 0.6
    case "close": window.close()
    case "change":
      let stock = things["stock"] as! NSTextField
      stock.stringValue = stock.stringValue == "Stock: 42" ? "Stock: 41" : "Stock: 42"
    case "showPassword":
      // as "Show password" does: the box of dots becomes a box of plain words
      let old = things["password"] as! NSTextField
      let plain = field("password", "Password", old.stringValue, old.frame.minX, old.frame.minY, old.frame.width)
      old.removeFromSuperview()
      things["password"] = plain
    case "blink":
      blinking?.invalidate()
      blinking = nil
      caret.isHidden = true
      tick.isHidden = true
      if c["on"] as? Bool == true {
        tick.isHidden = false
        var beat = 0
        blinking = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in
          beat += 1
          self.caret.isHidden.toggle()
          self.tick.layer?.backgroundColor = (beat % 4 < 2 ? NSColor.systemBlue : NSColor.systemRed).cgColor
        }
      }
    case "spin":
      // something that never stops moving, as a video does
      spinning?.invalidate()
      spinning = nil
      square.isHidden = c["on"] as? Bool != true
      if !square.isHidden {
        var step = 0
        spinning = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { _ in
          step += 1
          self.square.setFrameOrigin(NSPoint(x: 20 + (step * 7) % 420, y: 300))
        }
      }
    case "select":
      typingInto = nil
      window.makeFirstResponder(textView)
      textView.setSelectedRange((textView.string as NSString).range(of: c["text"] as? String ?? ""))
      declare(textView)
      NSAccessibility.post(element: textView, notification: .selectedTextChanged)
    case "click": click(p); DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { self.land(p) }
    case "double": click(p); click(p, clicks: 2); DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { self.land(p) }
    case "right": click(p, button: .right)
    // a button held down, and let go: something can happen in between
    case "down": post(.leftMouseDown, p)
    case "up": post(.leftMouseUp, p)
    case "drag":
      post(.leftMouseDown, p)
      let to = CGPoint(x: n("x2"), y: n("y2"))
      for i in 1...8 { post(.leftMouseDragged, CGPoint(x: p.x + (to.x - p.x) * CGFloat(i) / 8, y: p.y + (to.y - p.y) * CGFloat(i) / 8)) }
      post(.leftMouseUp, to)
    case "scroll":
      for _ in 0..<Int(n("times")) {
        if let e = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 1, wheel1: -30, wheel2: 0, wheel3: 0) {
          e.location = p
          e.postToPid(getpid())
        }
        tableScroll.contentView.scroll(to: NSPoint(x: 0, y: tableScroll.contentView.bounds.minY + 20))
      }
      tableScroll.reflectScrolledClipView(tableScroll.contentView)
    case "scrollTo":
      // as a scroll bar does it: no wheel turns
      tableScroll.contentView.scroll(to: NSPoint(x: 0, y: n("y")))
      tableScroll.reflectScrolledClipView(tableScroll.contentView)
    case "rename":
      // another row of the same name, right where one was looked for
      stock[1] = ("Sea salt", "$1.30")
      table.reloadData()
    case "type":
      let words = c["text"] as? String ?? ""
      for ch in words { press(0, text: String(ch)) }
      if let f = typingInto {
        // through the field's editor, as typing goes, so accessibility hears of it the same way
        if let editor = f.currentEditor() as? NSTextView { editor.insertText(words, replacementRange: NSRange(location: (editor.string as NSString).length, length: 0)) }
        else { f.stringValue += words }
        NSAccessibility.post(element: f.cell!, notification: .valueChanged)
      }
      // whether it arrived, never what's there: a check of a private box means nothing if nothing went in
      extra["took"] = typingInto.map { ($0.currentEditor()?.string ?? $0.stringValue).hasSuffix(words) } ?? false
    case "key":
      switch c["keys"] as? String {
      case "cmd+s": press(1, .maskCommand)
      case "tab": press(48)
      case "return": press(36)
      default: break
      }
    case "page":
      let html = pageHTML.replacingOccurrences(of: "<h1 id=\"heading\" style=\"font-size:15px;margin:0 0 2px\">Orders</h1>", with: "<h1 id=\"heading\" style=\"font-size:15px;margin:0 0 2px\">Receipts</h1>").replacingOccurrences(of: "<title>Orders</title>", with: "<title>Receipts</title>")
      web.loadHTMLString(html, baseURL: URL(string: "https://shop.test/receipts?session=zzz#top")!)
      return
    case "quit": exit(0)
    default: break
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { self.report(extra.merging(["did": what]) { a, _ in a }) }
  }
}

let check = Check()
app.delegate = check
Thread.detachNewThread {
  while let line = readLine() {
    guard let d = line.data(using: .utf8), let c = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { continue }
    DispatchQueue.main.async { check.run(c) }
  }
  exit(0)
}
app.run()
