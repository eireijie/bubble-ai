// A throwaway app for hands-check.mjs: one window with the things agents meet, parked outside the
// visible screen, never in front. It writes down everything that happens to it.
import AppKit
import WebKit

let logPath = CommandLine.arguments[1]
var lines = ""
func note(_ s: String) { lines += s + "\n"; try? lines.write(toFile: logPath, atomically: true, encoding: .utf8) }

/// `elsewhere`: says it's somewhere it isn't on the screen, as a window on another desktop does.
final class Parked: NSWindow {
  var elsewhere = false
  override func constrainFrameRect(_ r: NSRect, to s: NSScreen?) -> NSRect { r }
  override func accessibilityFrame() -> NSRect { elsewhere ? super.accessibilityFrame().offsetBy(dx: 0, dy: 3000) : super.accessibilityFrame() }
}

/// What macOS lays over a shared window's close buttons: small, in front, and as much a window of this app as the real one.
final class Sign: NSWindow {
  override func constrainFrameRect(_ r: NSRect, to s: NSScreen?) -> NSRect { r }
  override func accessibilitySubrole() -> NSAccessibility.Subrole? { .standardWindow }
}

/// With that sign up it's an app that has no main window just then, and lists the sign first, as macOS does.
final class CheckApplication: NSApplication {
  var sign: NSWindow?
  override func accessibilityMainWindow() -> Any? { sign == nil ? super.accessibilityMainWindow() : nil }
  override func accessibilityFocusedWindow() -> Any? { sign == nil ? super.accessibilityFocusedWindow() : nil }
  override func accessibilityWindows() -> [Any]? {
    let all = super.accessibilityWindows() ?? []
    return sign.map { s in [s] + all.filter { ($0 as AnyObject) !== s } } ?? all
  }
}

final class App: NSObject, NSApplicationDelegate, NSTextFieldDelegate, WKScriptMessageHandler, WKNavigationDelegate, NSTableViewDataSource {
  let window = Parked(contentRect: NSRect(x: 9000, y: 120, width: 640, height: 690), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
  let supplier = NSTextField(frame: NSRect(x: 20, y: 570, width: 300, height: 26))
  let secret = NSSecureTextField(frame: NSRect(x: 20, y: 530, width: 300, height: 26))
  // private boxes that aren't password boxes: a code, a card, a card's number in a box with an ordinary name, and a
  // password its person can show, under a name that doesn't give it away. All made up.
  let code = NSTextField(frame: NSRect(x: 20, y: 650, width: 140, height: 24)), card = NSTextField(frame: NSRect(x: 170, y: 650, width: 190, height: 24)), ref = NSTextField(frame: NSRect(x: 370, y: 650, width: 190, height: 24))
  let phrase = NSSecureTextField(frame: NSRect(x: 20, y: 612, width: 200, height: 24)), shownPhrase = NSTextField(frame: NSRect(x: 20, y: 612, width: 200, height: 24))
  let table = NSTableView(frame: NSRect(x: 0, y: 0, width: 600, height: 150))
  var web: WKWebView!
  func applicationDidFinishLaunching(_: Notification) {
    window.title = "Check sheet"
    let v = window.contentView!
    supplier.setAccessibilityLabel("Supplier"); supplier.delegate = self; v.addSubview(supplier)
    secret.setAccessibilityLabel("Password"); secret.stringValue = "hunter2"; v.addSubview(secret)
    let add = NSButton(title: "Add row", target: self, action: #selector(addRow)); add.frame = NSRect(x: 340, y: 568, width: 110, height: 30); v.addSubview(add)
    let off = NSButton(title: "Not yet", target: self, action: #selector(addRow)); off.isEnabled = false; off.frame = NSRect(x: 460, y: 568, width: 110, height: 30); v.addSubview(off)
    let tick = NSButton(checkboxWithTitle: "Repeat weekly", target: self, action: #selector(ticked)); tick.frame = NSRect(x: 340, y: 530, width: 200, height: 26); v.addSubview(tick)
    for (box, name, said) in [(code, "Verification code", "918273"), (card, "Card number", "4242 4242 4242 4242"), (ref, "Reference", "5555 5555 5555 4444"), (phrase, "Door words", "open-sesame-fake"), (shownPhrase, "Door words", "open-sesame-fake")] {
      box.setAccessibilityLabel(name); box.stringValue = said; v.addSubview(box)
    }
    shownPhrase.isHidden = true
    let show = NSButton(title: "Show it", target: self, action: #selector(showPhrase)); show.frame = NSRect(x: 230, y: 610, width: 110, height: 28); v.addSubview(show)
    let scroll = NSScrollView(frame: NSRect(x: 20, y: 360, width: 600, height: 150))
    let col = NSTableColumn(identifier: .init("item")); col.title = "Item"; col.width = 560; table.addTableColumn(col); table.dataSource = self
    scroll.documentView = table; scroll.hasVerticalScroller = true; v.addSubview(scroll)
    let c = WKWebViewConfiguration(); c.userContentController.add(self, name: "t")
    web = WKWebView(frame: NSRect(x: 20, y: 20, width: 600, height: 320), configuration: c); web.navigationDelegate = self; v.addSubview(web)
    web.loadHTMLString("""
      <body style='font:16px system-ui;background:#fff'><h1>Bread flour</h1><input aria-label='Bags' value='2' oninput="webkit.messageHandlers.t.postMessage('bags '+this.value)">
      <input type='password' aria-label='Card code' value='4242'><input id='otp-code' style='width:60px' value='555777'><button onclick="webkit.messageHandlers.t.postMessage('order '+event.isTrusted)">Place order</button><a href='#terms' onclick="webkit.messageHandlers.t.postMessage('terms')">Terms</a></body>
      """, baseURL: nil)
    let bar = NSMenu(), first = NSMenuItem(), file = NSMenuItem(title: "File", action: nil, keyEquivalent: "")
    first.submenu = NSMenu(title: "Check"); let m = NSMenu(title: "File"); m.addItem(withTitle: "Export as PDF…", action: #selector(exported), keyEquivalent: "").target = self
    m.addItem(withTitle: "Choose a file", action: #selector(choose), keyEquivalent: "").target = self
    m.addItem(withTitle: "Ask", action: #selector(askThem), keyEquivalent: "").target = self
    m.addItem(withTitle: "Being shared", action: #selector(share), keyEquivalent: "").target = self
    m.addItem(withTitle: "Other desktop", action: #selector(otherDesktop), keyEquivalent: "").target = self
    m.addItem(withTitle: "Go to Bubble AI", action: #selector(bubble), keyEquivalent: "").target = self
    m.addItem(withTitle: "Go to its address", action: #selector(address), keyEquivalent: "").target = self
    first.submenu!.addItem(withTitle: "Settings", action: #selector(exported), keyEquivalent: "").target = self
    let more = NSMenuItem(title: "Share", action: nil, keyEquivalent: ""); more.submenu = NSMenu(title: "Share"); more.submenu!.addItem(withTitle: "Mail", action: #selector(exported), keyEquivalent: "").target = self; m.addItem(more)
    file.submenu = m; bar.addItem(first); bar.addItem(file); NSApp.mainMenu = bar
    NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
      // how long ago a real mouse or key was used: someone switching apps while this runs isn't the hands' doing
      let idle = [CGEventType.leftMouseDown, .leftMouseUp, .keyDown, .keyUp, .flagsChanged].map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? 99
      note(idle < 1.5 ? "was brought to the front by hand" : String(format: "CAME TO THE FRONT, %.1f s after a real key or click", idle))
    }
    window.orderBack(nil)
    note("pid \(ProcessInfo.processInfo.processIdentifier)")
    DispatchQueue.main.asyncAfter(deadline: .now() + (CommandLine.arguments.count > 2 ? Double(CommandLine.arguments[2]) ?? 55 : 55)) { NSApp.terminate(nil) }
  }
  func webView(_: WKWebView, didFinish _: WKNavigation!) { note("ready") }
  func numberOfRows(in _: NSTableView) -> Int { 200 }
  func tableView(_: NSTableView, objectValueFor _: NSTableColumn?, row: Int) -> Any? { "Item \(row + 1)" }
  @objc func share() {
    let app = NSApp as! CheckApplication
    if let s = app.sign { s.orderOut(nil); app.sign = nil; return note("shared false") }
    let f = window.frame, s = Sign(contentRect: NSRect(x: f.minX + 6, y: f.maxY - 26, width: 66, height: 20), styleMask: [.borderless], backing: .buffered, defer: false)
    s.title = "Window"; s.isReleasedWhenClosed = false; s.orderFrontRegardless(); app.sign = s; note("shared true")
  }
  @objc func otherDesktop() { window.elsewhere.toggle(); note("elsewhere \(window.elsewhere)") }
  @objc func showPhrase() { phrase.isHidden = true; shownPhrase.isHidden = false; note("shown") }
  @objc func addRow() { note("add \(supplier.stringValue)") }
  @objc func ticked(_ b: NSButton) { note("weekly \(b.state == .on)") }
  @objc func exported(_ m: NSMenuItem) { note("menu \(m.title)") }
  @objc func choose() { NSOpenPanel().beginSheetModal(for: window) { _ in note("picker closed") } }
  @objc func askThem() {
    // a sheet of its own: NSAlert brings its app to the front
    let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 260, height: 90), styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
    let go = NSButton(title: "Go", target: self, action: #selector(answered)); go.frame = NSRect(x: 140, y: 20, width: 90, height: 30); go.keyEquivalent = "\r"; p.contentView!.addSubview(go)
    let no = NSButton(title: "Cancel", target: self, action: #selector(answered)); no.frame = NSRect(x: 30, y: 20, width: 90, height: 30); p.contentView!.addSubview(no)
    p.defaultButtonCell = go.cell as? NSButtonCell
    window.beginSheet(p)
  }
  @objc func answered(_ b: NSButton) { note("asked \(b.title)"); if let p = b.window { window.endSheet(p) } }
  @objc func bubble() { web.loadHTMLString("<title>Scout · Bubble AI</title><button>Allow</button><input aria-label='Note'>", baseURL: nil) }
  @objc func address() { web.loadHTMLString("<title>Home</title><button>Allow</button>", baseURL: URL(string: "http://bubble.test:4747/")); window.makeFirstResponder(web) }
  func controlTextDidChange(_: Notification) { note("typing") }
  func userContentController(_: WKUserContentController, didReceive m: WKScriptMessage) { note("\(m.body)") }
}
// before any window is made, or the app is a plain one
_ = CheckApplication.shared
let app = App()
CheckApplication.shared.delegate = app
CheckApplication.shared.run()
