// bubble-hands: how an agent works in one app on this Mac while its person carries on in another.
// One JSON request per line on stdin, one JSON answer per line on stdout. It reads an app's window
// through macOS Accessibility and presses, fills and types there. It never moves the pointer, never
// brings an app to the front, and never touches the app its person is in unless that's the app they
// allowed. Bubble AI's main process starts it and decides which apps are allowed (hands.cjs); this
// side checks that again, and has its own list of apps it won't touch for anyone.
//
//   {"id":1,"op":"look","app":"com.apple.TextEdit","allowed":["com.apple.TextEdit"]}
//   {"id":1,"ok":true,"window":{...},"elements":[...]}

import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Foundation
import ImageIO
import UniformTypeIdentifiers

// MARK: what it won't touch

/// Apps that hold secrets, change this Mac, run commands, reach other computers or drive other agents:
/// working in one would be more than working in one app.
let never: Set<String> = [
  "com.apple.finder", "com.apple.AppStore", "com.apple.ScreenSharing", "com.apple.ScreenContinuity", "com.apple.dt.Xcode", "com.apple.archiveutility", "com.apple.SoftwareUpdate",
  "com.apple.RemoteDesktop", "com.apple.ColorSyncUtility", "com.apple.audio.AudioMIDISetup", "com.apple.AppleScriptUtility", "com.apple.FolderActionsSetup",
  "com.apple.systempreferences", "com.apple.keychainaccess", "com.apple.Passwords", "com.apple.SecurityAgent", "com.apple.loginwindow",
  "com.apple.Terminal", "com.apple.ScriptEditor2", "com.apple.Automator", "com.apple.shortcuts", "com.apple.ActivityMonitor", "com.apple.Console",
  "com.apple.DiskUtility", "com.apple.installer", "com.apple.MigrateAssistant", "com.apple.BootCampAssistant", "com.apple.DirectoryUtility", "com.apple.wallet",
  "com.googlecode.iterm2", "dev.warp.Warp-Stable", "com.mitchellh.ghostty", "net.kovidgoyal.kitty", "org.alacritty", "co.zeit.hyper", "com.github.wez.wezterm",
  "com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop", "com.dashlane.dashlanephonefinal", "com.lastpass.LastPass", "org.keepassxc.keepassxc", "in.sinew.Enpass-Desktop",
  "com.microsoft.VSCode", "com.microsoft.VSCodeInsiders", "org.gnu.Emacs", "org.vim.MacVim", "com.qvacua.VimR", "com.barebones.bbedit", "com.panic.Transmit", "com.binarynights.ForkLift", "com.cocoatech.PathFinder", "com.visualstudio.code.oss", "com.vscodium", "com.todesktop.230313mzl4w4u92", "com.exafunction.windsurf", "dev.zed.Zed", "com.panic.Nova", "com.sublimetext.4", "com.google.android.studio", "com.google.antigravity",
  "com.anthropic.claudefordesktop", "com.openai.chat", "com.openai.codex", "com.lmstudio.lmstudio", "com.ollama.ollama", "ai.perplexity.mac",
  "com.raycast.macos", "com.runningwithcrayons.Alfred", "org.hammerspoon.Hammerspoon", "com.hegenberg.BetterTouchTool", "com.stairways.keyboardmaestro.editor", "com.contextsformac.Contexts",
  "com.carriez.rustdesk", "com.microsoft.rdc.macos", "com.utmapp.UTM", "com.docker.docker", "dev.kdrag0n.MacVirt", "com.tailscale.ipn.macos", "io.tailscale.ipn.macsys",
  "com.nordsec.nordpass", "me.proton.pass.electron", "com.keepersecurity.passwordmanager", "com.roboform.desktop", "com.markmcguill.strongbox.mac", "com.markmcguill.strongbox", "com.exodus.wallet", "io.exodus", "com.ledger.live", "com.electron.trezor-suite",
]
let neverPrefix = ["ai.bubbleai.", "com.binarynights.", "com.p5sys.jump.", "com.edovia.screens", "com.jetbrains.", "com.teamviewer.", "com.anydesk.", "com.philandro.anydesk", "com.realvnc.", "com.parallels.", "com.vmware.", "org.virtualbox.", "com.citrix.", "com.todesktop.", "com.lastpass.", "com.dashlane.", "com.bitwarden.", "org.keepass", "com.warp", "dev.warp.", "com.agilebits.", "com.1password.", "com.apple.security.", "com.apple.systemuiserver"]
func refused(_ bundle: String) -> Bool { never.contains(bundle) || neverPrefix.contains { bundle.lowercased().hasPrefix($0.lowercased()) } }

struct Problem: Error { let text: String; let code: String }
func fail(_ text: String, _ code: String = "failed") -> Problem { Problem(text: text, code: code) }

// MARK: reading accessibility

func attr(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
  var v: CFTypeRef?
  return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}
func str(_ e: AXUIElement, _ name: String) -> String? {
  guard let s = attr(e, name) as? String else { return nil }
  let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
  return t.isEmpty ? nil : t
}
func element(_ e: AXUIElement, _ name: String) -> AXUIElement? {
  guard let v = attr(e, name), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
  return (v as! AXUIElement)
}
func elements(_ e: AXUIElement, _ name: String) -> [AXUIElement] { attr(e, name) as? [AXUIElement] ?? [] }
func flag(_ e: AXUIElement, _ name: String) -> Bool? { (attr(e, name) as? NSNumber)?.boolValue }
func frame(_ e: AXUIElement) -> CGRect? {
  var p = CGPoint.zero, s = CGSize.zero
  guard let pv = attr(e, kAXPositionAttribute), let sv = attr(e, kAXSizeAttribute), CFGetTypeID(pv) == AXValueGetTypeID(), CFGetTypeID(sv) == AXValueGetTypeID(),
    AXValueGetValue(pv as! AXValue, .cgPoint, &p), AXValueGetValue(sv as! AXValue, .cgSize, &s) else { return nil }
  return CGRect(origin: p, size: s)
}
func can(_ e: AXUIElement, set name: String) -> Bool {
  var ok = DarwinBoolean(false)
  return AXUIElementIsAttributeSettable(e, name as CFString, &ok) == .success && ok.boolValue
}
func actions(_ e: AXUIElement) -> [String] {
  var names: CFArray?
  return AXUIElementCopyActionNames(e, &names) == .success ? names as? [String] ?? [] : []
}
func json(_ r: CGRect) -> [String: Any] { ["x": Int(r.minX.rounded()), "y": Int(r.minY.rounded()), "width": Int(r.width.rounded()), "height": Int(r.height.rounded())] }
func short(_ s: String, _ n: Int) -> String { s.count > n ? String(s.prefix(n - 1)) + "…" : s }

func isSecret(_ e: AXUIElement) -> Bool { str(e, kAXSubroleAttribute) == kAXSecureTextFieldSubrole as String }

let textRoles: Set<String> = [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole, "AXSearchField"]
let roleWords: [String: String] = [
  kAXButtonRole: "button", kAXTextFieldRole: "text box", kAXTextAreaRole: "text area", kAXCheckBoxRole: "checkbox", kAXRadioButtonRole: "radio button",
  kAXPopUpButtonRole: "pop-up menu", kAXMenuButtonRole: "menu button", kAXComboBoxRole: "combo box", "AXSearchField": "search box", "AXLink": "link",
  kAXSliderRole: "slider", kAXIncrementorRole: "stepper", kAXDisclosureTriangleRole: "disclosure", kAXTabGroupRole: "tabs", kAXRowRole: "row", kAXCellRole: "cell",
  kAXStaticTextRole: "text", "AXHeading": "heading", kAXImageRole: "picture", kAXMenuItemRole: "menu item", kAXColorWellRole: "color", "AXDateTimeArea": "date",
  kAXTableRole: "table", kAXOutlineRole: "outline", kAXListRole: "list", "AXWebArea": "web page", kAXSheetRole: "sheet",
]

// MARK: one app

/// What the last look numbered, so "press 12" means the 12 the agent saw.
struct Seen { let look: Int; let pid: pid_t; let window: AXUIElement; let items: [AXUIElement] }
var seen: Seen?
var looks = 0
/// Chrome, Electron and the like only describe their pages once something asks them to.
var opened = Set<pid_t>()

/// Bubble AI open in a browser: an agent must not press Allow for itself there. Its addresses, set with each request.
var avoid = Set<String>()
func isBubblePage(_ e: AXUIElement) -> Bool {
  guard str(e, kAXRoleAttribute) == "AXWebArea" else { return false }
  if let u = attr(e, "AXURL") as? URL, let host = u.host?.lowercased() { if avoid.contains(host) || avoid.contains("\(host):\(u.port ?? (u.scheme == "https" ? 443 : 80))") { return true } }
  return (str(e, kAXTitleAttribute) ?? str(e, kAXDescriptionAttribute) ?? "").localizedCaseInsensitiveContains("Bubble AI")
}
func inBubblePage(_ e: AXUIElement) -> Bool {
  var at: AXUIElement? = e
  for _ in 0..<80 { guard let x = at else { return false }; if isBubblePage(x) { return true }; at = element(x, kAXParentAttribute) }
  return false
}
let ownPage = fail("That's Bubble AI itself, open in a browser. It's off limits: what you may do is your person's to allow.", "blocked")

/// The window, and a sheet over it when there is one.
func sheet(_ w: AXUIElement) -> AXUIElement? { elements(w, kAXChildrenAttribute).first { str($0, kAXRoleAttribute) == kAXSheetRole as String } }
func isDialog(_ w: AXUIElement) -> Bool { sheet(w) != nil || str(w, kAXRoleAttribute) == kAXSheetRole as String || flag(w, kAXModalAttribute) == true || ["AXDialog", "AXSystemDialog"].contains(str(w, kAXSubroleAttribute) ?? "") }
/// Open and Save panels show every file on this Mac, which nobody allowed by allowing this app.
func filePicker(_ w: AXUIElement) -> AXUIElement? {
  [w, sheet(w)].compactMap { $0 }.first { x in ["open-panel", "save-panel"].contains { (str(x, "AXIdentifier") ?? "").lowercased().contains($0) } }
}
func cancelButton(in e: AXUIElement, _ depth: Int = 0) -> AXUIElement? {
  guard depth < 8 else { return nil }
  let kids = elements(e, kAXChildrenAttribute).prefix(60)
  return kids.first { str($0, kAXRoleAttribute) == kAXButtonRole as String && str($0, "AXIdentifier") == "CancelButton" } ?? kids.lazy.compactMap { cancelButton(in: $0, depth + 1) }.first
}
func noFilePicker(_ w: AXUIElement) throws {
  if filePicker(w) != nil {
    throw fail("A window for choosing a file is open, and it shows their files. Ask your person to choose, or press Escape to close it.", "file-picker")
  }
}

func target(_ bundle: String, _ allowed: Set<String>, _ pid: Int?) throws -> (NSRunningApplication, AXUIElement) {
  guard !refused(bundle) else { throw fail("That app is off limits. Ask your person to do it themselves.", "blocked") }
  guard allowed.contains(bundle) else { throw fail("Your person hasn't allowed that app.", "not-allowed") }
  guard AXIsProcessTrusted() else { throw fail("Bubble AI needs Accessibility turned on in System Settings, Privacy & Security.", "no-permission") }
  // the very one they were asked about: another app can carry the same bundle id
  let app = pid.flatMap { NSRunningApplication(processIdentifier: pid_t($0)) } ?? (pid == nil ? NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first { !$0.isTerminated } : nil)
  guard let app, !app.isTerminated, app.bundleIdentifier == bundle else { throw fail("That app isn't open. Ask your person to open it.", "not-open") }
  let ax = AXUIElementCreateApplication(app.processIdentifier)
  AXUIElementSetMessagingTimeout(ax, 3)
  if opened.insert(app.processIdentifier).inserted {
    AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)
  }
  return (app, ax)
}

func mainWindow(_ ax: AXUIElement) throws -> AXUIElement {
  let all = elements(ax, kAXWindowsAttribute).filter { flag($0, kAXMinimizedAttribute) != true }
  if let w = element(ax, kAXFocusedWindowAttribute) ?? element(ax, kAXMainWindowAttribute), flag(w, kAXMinimizedAttribute) != true { return w }
  if let w = all.first(where: { str($0, kAXSubroleAttribute) == kAXStandardWindowSubrole as String }) ?? all.first { return w }
  throw fail("It has no window on the desktop your person is looking at. It may be minimized, or on another desktop. Ask them to bring it here.", "no-window")
}

func label(_ e: AXUIElement, _ role: String) -> String {
  if let t = str(e, kAXTitleAttribute) ?? str(e, kAXDescriptionAttribute) ?? str(e, kAXPlaceholderValueAttribute) { return short(t, 160) }
  if let by = element(e, kAXTitleUIElementAttribute), let t = str(by, kAXValueAttribute) ?? str(by, kAXTitleAttribute) { return short(t, 160) }
  if role == kAXStaticTextRole || role == "AXHeading", let v = str(e, kAXValueAttribute) { return short(v, 400) }
  // a button that's only a picture often says what it does in its help
  if let h = str(e, kAXHelpAttribute) { return short(h, 160) }
  // a row or link is its words
  if [kAXRowRole, kAXCellRole, "AXLink", kAXButtonRole].contains(role) {
    let words = elements(e, kAXChildrenAttribute).prefix(6).compactMap { str($0, kAXValueAttribute) ?? str($0, kAXTitleAttribute) ?? str($0, kAXDescriptionAttribute) }
    if !words.isEmpty { return short(words.joined(separator: " "), 160) }
  }
  return ""
}

func value(_ e: AXUIElement, _ role: String) -> String? {
  if isSecret(e) { return nil }
  guard let v = attr(e, kAXValueAttribute) else { return nil }
  if role == kAXCheckBoxRole || role == kAXRadioButtonRole { return (v as? NSNumber).map { $0.intValue == 1 ? "on" : $0.intValue == 2 ? "mixed" : "off" } }
  if let s = v as? String { return short(s, role == kAXTextAreaRole ? 2000 : 300) }
  if let n = v as? NSNumber { return n.stringValue }
  return nil
}

func look(_ bundle: String, _ allowed: Set<String>, _ pid: Int?, picture: Bool) throws -> [String: Any] {
  let (app, ax) = try target(bundle, allowed, pid)
  let window = try mainWindow(ax)
  try noFilePicker(window)
  var own = false
  let area = frame(window) ?? .zero
  let end = Date().addingTimeInterval(2.5)
  var items: [AXUIElement] = [], out: [[String: Any]] = [], cut = false, visited = 0

  func add(_ e: AXUIElement, _ role: String, _ depth: Int) {
    let box = frame(e)
    let editable = textRoles.contains(role) && can(e, set: kAXValueAttribute)
    let does = actions(e)
    let pressable = does.contains(kAXPressAction) || does.contains("AXOpen") || does.contains(kAXShowMenuAction) && role == kAXPopUpButtonRole
    let name = label(e, role), said = value(e, role)
    let words = role == kAXStaticTextRole || role == "AXHeading"
    guard editable || pressable || (words && !name.isEmpty) || role == kAXRowRole && !name.isEmpty || isSecret(e) else { return }
    items.append(e)
    var item: [String: Any] = ["n": items.count, "role": isSecret(e) ? "password box" : roleWords[role] ?? role.replacingOccurrences(of: "AX", with: "").lowercased(), "name": name, "depth": depth]
    if let said, said != name { item["value"] = said }
    if editable && !isSecret(e) { item["edit"] = true }
    // only whether something is in it: how many characters isn't said, and what they are isn't read
    if isSecret(e), let count = (attr(e, kAXNumberOfCharactersAttribute) as? NSNumber)?.intValue { item["filled"] = count > 0 }
    if pressable { item["press"] = true }
    if flag(e, kAXEnabledAttribute) == false { item["off"] = true }
    if flag(e, kAXSelectedAttribute) == true { item["selected"] = true }
    if flag(e, kAXFocusedAttribute) == true { item["focused"] = true }
    // scrolled out of view: still there, said so
    if let box, !area.intersects(box) { item["hidden"] = true }
    out.append(item)
  }
  func walk(_ e: AXUIElement, _ depth: Int) {
    visited += 1
    if visited > 6000 || out.count >= 700 || depth > 60 || Date() > end { cut = true; return }
    let role = str(e, kAXRoleAttribute) ?? ""
    if role == "AXWebArea", isBubblePage(e) { own = true; return }
    if role != kAXWindowRole { add(e, role, depth) }
    // what a text box or a button is made of says nothing more
    if textRoles.contains(role) || role == kAXButtonRole || role == kAXStaticTextRole { return }
    // a long table: only the rows in view
    let rows = elements(e, kAXVisibleRowsAttribute)
    for k in rows.isEmpty ? elements(e, kAXChildrenAttribute) : rows { walk(k, depth + 1) }
  }
  walk(window, 0)
  if own { throw ownPage }
  looks += 1
  seen = Seen(look: looks, pid: app.processIdentifier, window: window, items: items)
  var answer: [String: Any] = ["look": looks, "app": app.localizedName ?? bundle, "window": describe(window, app.processIdentifier), "elements": out, "cut": cut]
  if let over = sheet(window) { answer["sheet"] = short(str(over, kAXTitleAttribute) ?? "A sheet is open", 200) }
  if picture, CGPreflightScreenCaptureAccess(), let id = windowId(app.processIdentifier, area), let data = photograph(id) { answer["image"] = data.base64EncodedString() }
  return answer
}

/// Its title, where it is, and its number, so Bubble AI can draw an outline right above it.
func describe(_ w: AXUIElement, _ pid: pid_t) -> [String: Any] {
  let area = frame(w) ?? .zero
  var d: [String: Any] = ["title": short(str(w, kAXTitleAttribute) ?? "", 200), "frame": json(area)]
  if let id = windowId(pid, area) { d["id"] = Int(id) }
  return d
}

/// The window server's number for this window: the one of this app with the same frame.
func windowId(_ pid: pid_t, _ area: CGRect) -> CGWindowID? {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
  for w in list where (w[kCGWindowOwnerPID as String] as? pid_t) == pid && (w[kCGWindowLayer as String] as? Int) == 0 {
    guard let b = w[kCGWindowBounds as String] as? NSDictionary, let r = CGRect(dictionaryRepresentation: b) else { continue }
    if abs(r.minX - area.minX) < 2, abs(r.minY - area.minY) < 2, abs(r.width - area.width) < 2, abs(r.height - area.height) < 2 { return w[kCGWindowNumber as String] as? CGWindowID }
  }
  return nil
}

/// Only that window, even when other windows cover it; small enough to send.
func photograph(_ id: CGWindowID) -> Data? {
  let file = FileManager.default.temporaryDirectory.appendingPathComponent("bubble-hands-\(UUID().uuidString).png")
  defer { try? FileManager.default.removeItem(at: file) }
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  p.arguments = ["-x", "-o", "-l\(id)", "-t", "png", file.path]
  p.standardError = FileHandle.nullDevice
  p.standardOutput = FileHandle.nullDevice
  guard (try? p.run()) != nil else { return nil }
  p.waitUntilExit()
  guard let src = CGImageSourceCreateWithURL(file as CFURL, nil),
    let img = CGImageSourceCreateThumbnailAtIndex(src, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 1280] as CFDictionary) else { return nil }
  let out = NSMutableData()
  guard let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
  CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: 0.6] as CFDictionary)
  return CGImageDestinationFinalize(dest) ? out as Data : nil
}

// MARK: doing things

func item(_ pid: pid_t, _ look: Int, _ n: Int) throws -> AXUIElement {
  guard let s = seen, s.pid == pid, s.look == look else { throw fail("The window may have changed. Look again first.", "stale") }
  guard n >= 1, n <= s.items.count else { throw fail("There's no \(n) in that look. Look again.", "stale") }
  let e = s.items[n - 1]
  guard attr(e, kAXRoleAttribute) != nil else { throw fail("That's gone from the window. Look again.", "stale") }
  return e
}
func check(_ err: AXError, _ what: String) throws {
  switch err {
  case .success: return
  case .invalidUIElement: throw fail("That's gone from the window. Look again.", "stale")
  case .cannotComplete: throw fail("The app didn't answer in time. It may be busy; look again in a moment.", "busy")
  default: throw fail("The app wouldn't let Bubble AI \(what). Try another way, or ask your person.", "refused")
  }
}

let source = CGEventSource(stateID: .privateState)
func post(_ pid: pid_t, _ key: CGKeyCode, _ flags: CGEventFlags = [], text: String? = nil) {
  for down in [true, false] {
    guard let e = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: down) else { return }
    e.flags = flags
    if let text { var u = Array(text.utf16); e.keyboardSetUnicodeString(stringLength: u.count, unicodeString: &u) }
    e.postToPid(pid)
    usleep(4000)
  }
}
/// A page itself isn't a box, even one that lets its text be selected: a key there may be a shortcut.
func takesText(_ e: AXUIElement) -> Bool {
  let role = str(e, kAXRoleAttribute) ?? ""
  return textRoles.contains(role) || (role != "AXWebArea" && can(e, set: kAXSelectedTextRangeAttribute))
}
/// What has the focus in this app, when it's a box to type in and not a password's.
/// A page in an app that isn't in front may not say what has it: then the box asked for has to say so itself.
func typingInto(_ ax: AXUIElement, _ box: AXUIElement?) throws -> AXUIElement {
  guard let f = element(ax, kAXFocusedUIElementAttribute) ?? box.flatMap({ flag($0, kAXFocusedAttribute) == true ? $0 : nil }) else { throw fail("Nothing in that app is ready for typing. Say which box.", "bad") }
  if isSecret(f) || IsSecureEventInputEnabled() && str(f, kAXRoleAttribute) == nil { throw fail("That's a password box. Ask your person to fill it in.", "secret") }
  guard takesText(f) else { throw fail("Nothing in that app is ready for typing. Say which box.", "bad") }
  if inBubblePage(f) { throw ownPage }
  return f
}
/// New lines and tabs, and no character an app takes for a key: U+0003 is Enter, U+F728 deletes.
func onlyText(_ text: String) throws {
  let bad = text.unicodeScalars.contains { u in
    switch u.properties.generalCategory {
    case .control: return !["\n", "\r", "\t"].contains(u)
    case .privateUse, .lineSeparator, .paragraphSeparator: return true
    default: return false
    }
  }
  if bad { throw fail("That text has characters in it that aren't text. Write it again without them.", "bad") }
}
/// Keys go to the app alone, never through this Mac's keyboard. Every character is checked first: a
/// tab, or the app itself, can move the typing into a password box half way through.
func typeKeys(_ pid: pid_t, _ ax: AXUIElement, _ box: AXUIElement?, _ text: String) throws {
  try onlyText(text)
  var typed = 0
  for ch in text {
    do { _ = try typingInto(ax, box) } catch let p as Problem { throw typed == 0 ? p : fail("Stopped after \(typed) characters: the typing moved somewhere else. Look again. \(p.text)", p.code) }
    if ch == "\n" || ch == "\r\n" || ch == "\r" { post(pid, CGKeyCode(kVK_Return)); usleep(40_000) }
    else if ch == "\t" { post(pid, CGKeyCode(kVK_Tab)); usleep(40_000) }
    else { post(pid, 0, text: String(ch)) }
    typed += 1
  }
}

func inWeb(_ e: AXUIElement) -> Bool {
  var at: AXUIElement? = e
  for _ in 0..<60 { guard let x = at else { return false }; if str(x, kAXRoleAttribute) == "AXWebArea" { return true }; at = element(x, kAXParentAttribute) }
  return false
}
func same(_ a: String?, _ b: String) -> Bool { (a ?? "").replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines) == b.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines) }

func fill(_ pid: pid_t, _ ax: AXUIElement, _ e: AXUIElement, _ text: String) throws -> String? {
  guard !isSecret(e) else { throw fail("That's a password box. Ask your person to fill it in.", "secret") }
  guard textRoles.contains(str(e, kAXRoleAttribute) ?? "") else { throw fail("That isn't something to type in.", "refused") }
  if inBubblePage(e) { throw ownPage }
  try onlyText(text)
  // in a page, Return may send what's there: a text with lines goes in whole or not at all
  let lines = text.contains(where: \.isNewline)
  let now = { attr(e, kAXValueAttribute) as? String }
  let byKeys = {
    AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    usleep(60_000)
    guard flag(e, kAXFocusedAttribute) == true else { return }
    // everything in it is picked, so typing replaces it
    var all = CFRange(location: 0, length: (now() ?? "").utf16.count)
    if all.length > 0, let v = AXValueCreate(.cfRange, &all) { AXUIElementSetAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, v) }
    if text.isEmpty { post(pid, CGKeyCode(kVK_Delete)) } else { try typeKeys(pid, ax, e, text) }
    usleep(80_000)
  }
  // a web page only notices typing; an app's own box takes its new text in one go
  if inWeb(e), !lines { try byKeys(); if same(now(), text) { return now() } }
  try? check(AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, text as CFString), "type there")
  usleep(40_000)
  if !same(now(), text), !inWeb(e), !lines { try byKeys() }
  guard same(now(), text) else { throw fail("The text didn't go in as asked. It now says: \(short(now() ?? "", 200))", "refused") }
  return now()
}

let keyCodes: [String: Int] = [
  "enter": kVK_Return, "return": kVK_Return, "tab": kVK_Tab, "escape": kVK_Escape, "esc": kVK_Escape, "space": kVK_Space, "backspace": kVK_Delete, "delete": kVK_ForwardDelete,
  "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow, "right": kVK_RightArrow, "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
  "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F, "g": kVK_ANSI_G, "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M,
  "n": kVK_ANSI_N, "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U, "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
  "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
]
func press(_ pid: pid_t, _ ax: AXUIElement, keys: String) throws {
  var flags: CGEventFlags = [], key: Int?
  let parts = keys.lowercased().split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces) }
  for part in parts {
    switch part {
    case "cmd", "command", "meta": flags.insert(.maskCommand)
    case "ctrl", "control": flags.insert(.maskControl)
    case "alt", "option", "opt": flags.insert(.maskAlternate)
    case "shift": flags.insert(.maskShift)
    // the key comes last, so a shortcut reads the same to whoever judged it
    default: guard key == nil, part == parts.last, let k = keyCodes[part] else { throw fail("Bubble AI doesn't know the key \"\(short(part, 20))\".", "bad") }; key = k
    }
  }
  guard let key else { throw fail("Say which key, for example Enter or cmd+s.", "bad") }
  if let f = element(ax, kAXFocusedUIElementAttribute) {
    if isSecret(f) { throw fail("A password box is in use. Ask your person to finish there.", "secret") }
    if inBubblePage(f) { throw ownPage }
  }
  post(pid, CGKeyCode(key), flags)
}

/// "File" › "Export as PDF…": the way to a menu command without the pointer or a shortcut. The Apple menu isn't the app's.
func choose(_ ax: AXUIElement, _ path: [String]) throws {
  guard let bar = element(ax, kAXMenuBarAttribute) else { throw fail("That app has no menus.", "refused") }
  let plain = { (s: String) in s.lowercased().replacingOccurrences(of: "...", with: "…").trimmingCharacters(in: .whitespaces) }
  // not the Apple menu, nor the app's own (Settings, Services, Quit)
  var here = Array(elements(bar, kAXChildrenAttribute).dropFirst(2))
  for (i, name) in path.enumerated() {
    guard let next = here.first(where: { plain(str($0, kAXTitleAttribute) ?? "") == plain(name) }) else {
      throw fail("There's no \"\(short(name, 60))\" there. It has: \(short(here.compactMap { str($0, kAXTitleAttribute) }.joined(separator: ", "), 600))", "bad")
    }
    if i == path.count - 1 {
      guard flag(next, kAXEnabledAttribute) != false else { throw fail("\"\(short(name, 60))\" is greyed out right now.", "refused") }
      guard elements(next, kAXChildrenAttribute).isEmpty else { throw fail("\"\(short(name, 60))\" opens more. It has: \(short(elements(next, kAXChildrenAttribute).flatMap { elements($0, kAXChildrenAttribute) }.compactMap { str($0, kAXTitleAttribute) }.joined(separator: ", "), 600))", "bad") }
      // the app may be slow to answer while a dialog opens: that isn't a failure
      let err = AXUIElementPerformAction(next, kAXPressAction as CFString)
      if err != .cannotComplete { try check(err, "choose that") }
      return
    }
    here = elements(next, kAXChildrenAttribute).flatMap { elements($0, kAXChildrenAttribute) }
  }
}

/// The last thing Bubble AI was told about, so the step after it lands on that very thing.
var lastAbout: AXUIElement?
var aboutToken = 0
func stillThere(_ token: Int, _ e: AXUIElement?) -> Bool {
  guard let e else { return token == 0 }
  return token == aboutToken && lastAbout.map { CFEqual($0, e) } == true
}
/// What a step is about to touch, read right now, for Bubble AI to judge before it happens.
func about(_ ax: AXUIElement, _ on: AXUIElement?) throws -> [String: Any] {
  let w = try? mainWindow(ax)
  var d: [String: Any] = ["dialog": w.map(isDialog) ?? false]
  let e = on ?? element(ax, kAXFocusedUIElementAttribute)
  // what Return presses in that window, wherever the focus is
  if on == nil, let main = [w.flatMap(sheet), w].compactMap({ $0 }).lazy.compactMap({ element($0, kAXDefaultButtonAttribute) }).first {
    let words = label(main, kAXButtonRole)
    d["main"] = words.isEmpty ? "a button with no name" : words
  }
  guard let e else { lastAbout = nil; d["token"] = 0; return d }
  if inBubblePage(e) { throw ownPage }
  // the same thing keeps its token; a twin with the same words gets another
  if lastAbout.map({ CFEqual($0, e) }) != true { lastAbout = e; aboutToken += 1 }
  d["token"] = aboutToken
  let role = str(e, kAXRoleAttribute) ?? ""
  let sub = str(e, kAXSubroleAttribute) ?? ""
  d["role"] = isSecret(e) ? "password box" : sub == "AXSwitch" ? "switch" : sub == "AXTabButton" ? "tab" : roleWords[role] ?? "other"
  d["name"] = label(e, role)
  if on == nil {
    d["editable"] = !isSecret(e) && takesText(e)
    // the start of it to show, and a mark that changes when any of it does
    if !isSecret(e), let v = attr(e, kAXValueAttribute) as? String { d["value"] = short(v, 400); d["mark"] = "\(v.utf16.count) \(v.hashValue)" }
  }
  for box in [w, w.flatMap(sheet)].compactMap({ $0 }) { if let main = element(box, kAXDefaultButtonAttribute), CFEqual(main, e) { d["isDefault"] = true } }
  return d
}

func scroll(_ pid: pid_t, _ e: AXUIElement, _ direction: String, _ pages: Double) throws {
  let across = direction == "left" || direction == "right", back = direction == "up" || direction == "left"
  var at: AXUIElement? = e
  while let x = at {
    if let bar = element(x, across ? kAXHorizontalScrollBarAttribute : kAXVerticalScrollBarAttribute), let v = (attr(bar, kAXValueAttribute) as? NSNumber)?.doubleValue {
      // how much of what's inside shows at once, so a page is a page
      let inside = elements(x, kAXContentsAttribute).compactMap(frame).map { across ? $0.width : $0.height }.max() ?? 0
      let shown = frame(x).map { across ? $0.width : $0.height } ?? 0
      let step = inside > shown && shown > 0 ? Double(shown / (inside - shown)) * 0.9 : 0.2
      let next = max(0, min(1, v + (back ? -1 : 1) * step * pages))
      guard abs(next - v) > 0.0001 else { throw fail(back ? "It's already at the start." : "It's already at the end.", "end") }
      try check(AXUIElementSetAttributeValue(bar, kAXValueAttribute as CFString, NSNumber(value: next)), "scroll")
      return
    }
    at = element(x, kAXParentAttribute)
  }
  post(pid, CGKeyCode(across ? (back ? kVK_LeftArrow : kVK_RightArrow) : (back ? kVK_PageUp : kVK_PageDown)))
}

// MARK: requests

func handle(_ r: [String: Any]) throws -> [String: Any] {
  let op = r["op"] as? String ?? "", bundle = r["app"] as? String ?? ""
  let allowed = Set(r["allowed"] as? [String] ?? []), which = r["pid"] as? Int
  avoid = Set((r["avoid"] as? [String] ?? []).map { $0.lowercased() })
  switch op {
  case "status":
    return ["accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess()]
  case "ask":
    // macOS shows its own question and opens System Settings; the answer is the person's
    let ok = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    return ["accessibility": ok]
  case "apps":
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
    let list = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && !$0.isTerminated && $0.bundleIdentifier != nil }
    return ["apps": list.map { ["app": $0.bundleIdentifier!, "pid": Int($0.processIdentifier), "name": $0.localizedName ?? $0.bundleIdentifier!, "blocked": refused($0.bundleIdentifier!), "front": $0.processIdentifier == front] as [String: Any] }]
  case "look":
    return try look(bundle, allowed, which, picture: r["picture"] as? Bool ?? true)
  default: break
  }
  let (app, ax) = try target(bundle, allowed, which)
  let pid = app.processIdentifier
  var on: AXUIElement?
  if let n = r["n"] as? Int { on = try item(pid, r["look"] as? Int ?? -1, n) }
  if let on, inBubblePage(on) { throw ownPage }
  if let w = try? mainWindow(ax), let picker = filePicker(w) {
    // Escape is its Cancel button (it's drawn by another program, so a key sent to this app doesn't reach it); nothing else is done in one
    guard op == "key", ["escape", "esc"].contains((r["keys"] as? String)?.lowercased() ?? "") else { if op == "about" { return ["dialog": true] }; try noFilePicker(w); return [:] }
    guard let cancel = element(picker, kAXCancelButtonAttribute) ?? cancelButton(in: picker) else { throw fail("That window has no Cancel button. Ask your person to close it.", "file-picker") }
    try check(AXUIElementPerformAction(cancel, kAXPressAction as CFString), "close that")
    return [:]
  }
  if op == "about" { return try about(ax, on) }
  // they were asked about what it said then: it still has to say so now
  if let token = (r["token"] as? NSNumber)?.intValue, !stillThere(token, on ?? element(ax, kAXFocusedUIElementAttribute)) { throw fail("That changed before it could be pressed. Look again.", "stale") }
  if let e = on, let was = r["expect"] as? String, label(e, str(e, kAXRoleAttribute) ?? "") != was { throw fail("That changed before it could be pressed. Look again.", "stale") }
  var said: [String: Any] = [:]
  switch op {
  case "press":
    guard let e = on else { throw fail("Say which number to press.", "bad") }
    guard flag(e, kAXEnabledAttribute) != false else { throw fail("That's greyed out right now.", "refused") }
    let does = actions(e)
    if let a = [kAXPressAction as String, "AXOpen", kAXShowMenuAction as String, kAXPickAction as String].first(where: does.contains) {
      // an app that opens a dialog doesn't answer until it closes: that isn't a failure
      let err = AXUIElementPerformAction(e, a as CFString)
      if err != .cannotComplete { try check(err, "press that") }
    } else if can(e, set: kAXSelectedAttribute) { try check(AXUIElementSetAttributeValue(e, kAXSelectedAttribute as CFString, kCFBooleanTrue), "pick that") }
    else { throw fail("That can only be clicked with the pointer, which is your person's. Ask them to click it, or find another way.", "needs-pointer") }
  case "fill":
    guard let e = on, let text = r["text"] as? String else { throw fail("Say which number, and the text.", "bad") }
    if let v = try fill(pid, ax, e, text) { said["value"] = short(v, 300) }
  case "type":
    guard let text = r["text"] as? String, !text.isEmpty else { throw fail("Say what to type.", "bad") }
    if let e = on { guard !isSecret(e) else { throw fail("That's a password box. Ask your person to fill it in.", "secret") }; AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue); usleep(60_000) }
    try typeKeys(pid, ax, on, text)
  case "key":
    try press(pid, ax, keys: r["keys"] as? String ?? "")
  case "menu":
    guard let path = r["path"] as? [String], !path.isEmpty, path.count <= 5 else { throw fail("Say the menu and the command, for example File, Save.", "bad") }
    try choose(ax, path)
  case "scroll":
    guard let e = try on ?? Optional(mainWindow(ax)) else { throw fail("Say what to scroll.", "bad") }
    try scroll(pid, e, r["direction"] as? String ?? "down", max(0.1, min(20, (r["pages"] as? NSNumber)?.doubleValue ?? 1)))
  default:
    throw fail("Bubble AI doesn't know how to \"\(short(op, 30))\".", "bad")
  }
  if let e = on, let f = frame(e) { said["at"] = json(f) }
  if let w = try? mainWindow(ax) { said["window"] = describe(w, pid) }
  return said
}

func answer(_ line: String) {
  guard let data = line.data(using: .utf8), let r = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let id = r["id"] as? Int else { return }
  var said: [String: Any]
  do { said = try handle(r); said["ok"] = true } catch let p as Problem { said = ["ok": false, "error": p.text, "code": p.code] } catch { said = ["ok": false, "error": "Something went wrong on this Mac.", "code": "failed"] }
  said["id"] = id
  if let out = try? JSONSerialization.data(withJSONObject: said), let s = String(data: out, encoding: .utf8) { print(s) }
}

setvbuf(stdout, nil, _IOLBF, 1 << 16)
// the main loop keeps the list of open apps fresh; requests are read beside it and answered in order
Thread.detachNewThread {
  while let line = readLine(strippingNewline: true) { DispatchQueue.main.async { answer(line) } }
  DispatchQueue.main.async { exit(0) }
}
RunLoop.main.run()
