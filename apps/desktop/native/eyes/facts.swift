// Asking apps about their things quickly and safely: many answers in one question, a limit on how long
// an app may take, and never what's in a password box.
import AppKit
import ApplicationServices
import Foundation

/// May this program ask apps what's in their windows (Accessibility)? Without it nothing private can be told apart.
func mayLook() -> Bool { AXIsProcessTrusted() && rules.now?.blind != true }

/// How long one question to an app may take. Set for the whole process in main.swift.
let askSeconds: Float = 0.8
/// Apps that didn't answer in time are left alone for a moment, so a hung one costs one wait and not one per
/// question: half a second the first time, since it may only have been busy, two when it goes on.
private let stuck = Locked<[pid_t: (until: Date, last: Date)]>([:])
func isStuck(_ pid: pid_t) -> Bool { stuck.with { s in s[pid].map { $0.until > Date() } ?? false } }
/// Waits for an app to be asked again, no longer than `most`. For what can wait: a recording's own queue.
func waitWhileStuck(_ pid: pid_t, _ most: TimeInterval) {
  let end = Date().addingTimeInterval(most)
  while isStuck(pid), Date() < end { usleep(50_000) }
}
/// Tells whether an app just let a question run out.
func note(_ err: AXError, from pid: pid_t, since began: Date) {
  if err == .cannotComplete, Date().timeIntervalSince(began) > Double(askSeconds) * 0.9 {
    let now = Date()
    stuck.with { s in s[pid] = (now.addingTimeInterval(s[pid].map { now.timeIntervalSince($0.last) < 5 } == true ? 2 : 0.5), now) }
  }
}

/// Several answers at once, nil where the app doesn't say. Nil altogether when it's gone or not answering.
func ask(_ e: AXUIElement, _ names: [String]) -> [AnyObject?]? {
  let p = pid(of: e)
  if isStuck(p) { return nil }
  var out: CFArray?
  let began = Date()
  let err = AXUIElementCopyMultipleAttributeValues(e, names as CFArray, AXCopyMultipleAttributeOptions(), &out)
  note(err, from: p, since: began)
  guard err == .success, let all = out as [AnyObject]?, all.count == names.count else { return nil }
  return all.map { v in
    if v is NSNull { return nil }
    if CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError { return nil }
    return v
  }
}
private func text(_ v: AnyObject?) -> String? {
  guard let s = (v as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
  return s
}
private func point(_ v: AnyObject?) -> CGPoint? { var p = CGPoint.zero; guard let v, CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetValue(v as! AXValue, .cgPoint, &p) else { return nil }; return p }
private func size(_ v: AnyObject?) -> CGSize? { var s = CGSize.zero; guard let v, CFGetTypeID(v) == AXValueGetTypeID(), AXValueGetValue(v as! AXValue, .cgSize, &s) else { return nil }; return s }

/// One thing in an app: what it is and where. What it says is asked for apart (`said`), once it's known not to be secret.
struct Facts {
  let e: AXUIElement
  let role: String, subrole: String
  let title: String?, desc: String?, help: String?, placeholder: String?
  let frame: CGRect?
  let enabled: Bool
  let parent: AXUIElement?
  let kids: [AXUIElement]

  static let names = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, kAXPlaceholderValueAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXEnabledAttribute, kAXParentAttribute]
  init?(_ e: AXUIElement, kids want: Bool = false) {
    guard let a = ask(e, want ? Facts.names + [kAXChildrenAttribute] : Facts.names), let role = a[0] as? String else { return nil }
    self.e = e
    self.role = role
    subrole = a[1] as? String ?? ""
    title = text(a[2]); desc = text(a[3]); help = text(a[4]); placeholder = text(a[5])
    frame = point(a[6]).flatMap { p in size(a[7]).map { CGRect(origin: p, size: $0) } }
    enabled = (a[8] as? NSNumber)?.boolValue ?? true
    parent = a[9].flatMap { CFGetTypeID($0) == AXUIElementGetTypeID() ? ($0 as! AXUIElement) : nil }
    kids = want ? a[10] as? [AXUIElement] ?? [] : []
    isSecret = isPrivateBox(e, role: role, subrole: subrole, names: [title, desc, placeholder], frame: frame)
  }

  var isPassword: Bool { subrole == kAXSecureTextFieldSubrole as String }
  var isText: Bool { textRoles.contains(role) }
  /// a password box, a box for a code, a card or a key by what it's called, or a password someone chose to show
  let isSecret: Bool
  /// the label beside it, for a box that has no name of its own
  var titledBy: String? { labelBeside(e) }
  func can(_ action: String) -> Bool { actions(e).contains(action) }
}

/// What a thing says: a box's words, a tick, a slider's number. Nil for anything secret; never asked for when it is.
func said(_ f: Facts, max: Int = 1000) -> String? {
  // a heading's value is only its level
  if f.isSecret || f.role == "AXHeading" { return nil }
  guard let v = attr(f.e, kAXValueAttribute) else { return nil }
  if f.role == kAXCheckBoxRole || f.role == kAXRadioButtonRole { return (v as? NSNumber).map { $0.intValue == 1 ? "on" : $0.intValue == 2 ? "mixed" : "off" } }
  if let s = v as? String {
    let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.isEmpty || isCardNumber(t) ? nil : short(t, max)
  }
  return (v as? NSNumber)?.stringValue
}

/// The app's own thing, which every question about it starts from.
final class Apps {
  private struct Known { let element: AXUIElement; let describesLate: Date? }
  private let known = Locked<[pid_t: Known]>([:])
  func element(_ pid: pid_t) -> AXUIElement { get(pid).element }
  /// Chrome, Electron and the like only describe their pages once something asks them to, and need a moment for it the first time.
  func stillOpening(_ pid: pid_t) -> Bool { get(pid).describesLate.map { Date().timeIntervalSince($0) < 1.2 } ?? false }
  private func get(_ pid: pid_t) -> Known {
    if let k = known.now[pid] { return k }
    let ax = AXUIElementCreateApplication(pid)
    let took = AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success
    let k = Known(element: ax, describesLate: took ? Date() : nil)
    known.with { $0[pid] = k }
    return k
  }
  /// It quit: another app can get its number.
  func forget(_ pid: pid_t) { known.with { $0[pid] = nil } }
}
let apps = Apps()

/// A web page starts describing itself only once it's asked, a moment later: until then it's a big part with nothing
/// in it. One that stayed empty after a wait (a drawing, a game) is remembered, so it isn't waited for again.
enum Waking {
  private static let empty = Locked<[CGWindowID: [CGRect]]>([:])
  static func isBlank(_ f: Facts) -> Bool { f.kids.isEmpty && [kAXGroupRole, kAXScrollAreaRole, "AXWebArea", "AXUnknown"].contains(f.role) && (f.frame.map { $0.width >= 100 && $0.height >= 40 } ?? false) }
  static func mayWake(_ r: CGRect, in w: CGWindowID) -> Bool { !(empty.now[w] ?? []).contains { near($0, r) } }
  static func stays(_ rs: [CGRect], in w: CGWindowID) { empty.with { all in if all.count > 200 { all = [:] }; all[w] = rs } }
  static func stays(_ r: CGRect, in w: CGWindowID) { stays(Array((empty.now[w] ?? []).suffix(20)) + [r], in: w) }
  /// One that has a place and never says what it is (a page that crashed) is only waited for again after a while.
  private static let silent = Locked<[CGWindowID: Date]>([:])
  static func maySpeak(_ w: CGWindowID) -> Bool { silent.now[w].map { Date().timeIntervalSince($0) > 5 } ?? true }
  static func saysNothing(_ w: CGWindowID) { silent.with { all in if all.count > 200 { all = [:] }; all[w] = Date() } }
}
