// What bubble-hands and bubble-eyes both need to read an app's window through macOS Accessibility.
// Each helper is compiled with this folder; nothing here presses, types or moves anything.
import AppKit
import ApplicationServices
import Foundation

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
func pid(of e: AXUIElement) -> pid_t { var p: pid_t = 0; AXUIElementGetPid(e, &p); return p }
func json(_ r: CGRect) -> [String: Any] { ["x": Int(r.minX.rounded()), "y": Int(r.minY.rounded()), "width": Int(r.width.rounded()), "height": Int(r.height.rounded())] }
func short(_ s: String, _ n: Int) -> String { s.count > n ? String(s.prefix(n - 1)) + "…" : s }

let textRoles: Set<String> = [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole, "AXSearchField"]
let roleWords: [String: String] = [
  kAXButtonRole: "button", kAXTextFieldRole: "text box", kAXTextAreaRole: "text area", kAXCheckBoxRole: "checkbox", kAXRadioButtonRole: "radio button",
  kAXPopUpButtonRole: "pop-up menu", kAXMenuButtonRole: "menu button", kAXComboBoxRole: "combo box", "AXSearchField": "search box", "AXLink": "link",
  kAXSliderRole: "slider", kAXIncrementorRole: "stepper", kAXDisclosureTriangleRole: "disclosure", kAXTabGroupRole: "tabs", kAXRowRole: "row", kAXCellRole: "cell",
  kAXStaticTextRole: "text", "AXHeading": "heading", kAXImageRole: "picture", kAXMenuItemRole: "menu item", kAXColorWellRole: "color", "AXDateTimeArea": "date",
  kAXTableRole: "table", kAXOutlineRole: "outline", kAXListRole: "list", "AXWebArea": "web page", kAXSheetRole: "sheet",
]

/// Bubble AI open in a browser: `avoid` holds its addresses. What an agent may do is allowed there, so nobody reads it or presses in it for one.
func isOwnPage(_ e: AXUIElement, _ avoid: Set<String>) -> Bool {
  guard str(e, kAXRoleAttribute) == "AXWebArea" else { return false }
  if let u = attr(e, "AXURL") as? URL, isOwn(u, avoid) { return true }
  return (str(e, kAXTitleAttribute) ?? str(e, kAXDescriptionAttribute) ?? "").localizedCaseInsensitiveContains("Bubble AI")
}
func isOwn(_ u: URL, _ avoid: Set<String>) -> Bool {
  guard let host = u.host?.lowercased() else { return false }
  return avoid.contains(host) || avoid.contains("\(host):\(u.port ?? (u.scheme == "https" ? 443 : 80))")
}
func inOwnPage(_ e: AXUIElement, _ avoid: Set<String>) -> Bool {
  var at: AXUIElement? = e
  for _ in 0..<80 { guard let x = at else { return false }; if isOwnPage(x, avoid) { return true }; at = element(x, kAXParentAttribute) }
  return false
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
