// Which boxes are private: a password's, a code's, a card's or a key's, whatever it is that reads them. One rule
// for both helpers, so what bubble-eyes blanks in a picture bubble-hands can't read out in words. What's in one is
// never told, by either; at most that something is.
import AppKit
import ApplicationServices
import Foundation

/// Something used from more than one thread.
final class Locked<T> {
  private var value: T
  private let lock = NSLock()
  init(_ v: T) { value = v }
  func with<R>(_ body: (inout T) throws -> R) rethrows -> R { lock.lock(); defer { lock.unlock() }; return try body(&value) }
  var now: T { with { $0 } }
}

/// Which boxes are private by what they're called: codes, cards, keys, and a password someone chose to show. The
/// same words as packages/core/src/private-boxes.ts, which says why each is here; eyes-check.mjs holds both to one
/// table of real names (private-boxes.json). Change them together.
private let boxWords: [(NSRegularExpression, String)] = [("(\\p{Ll})(\\p{Lu})", "$1 $2"), ("(\\p{Lu})(\\p{Lu}\\p{Ll})", "$1 $2"), ("(\\p{L})(\\d)", "$1 $2"), ("[^\\p{L}\\p{N}]+", " ")].map { (try! NSRegularExpression(pattern: $0.0), $0.1) }
private let privateBox = try! NSRegularExpression(pattern: [
  "pass ?word", "passwd", "pass ?code", "pass ?phrase", " pwd ", " pswd ",
  // "Pin" is also what people do to a message or a picture
  " pin (?!(to|it|this|title|name|description|note|post|board|message|chat|tab|link|up|on|in) )", " pin ?code", " pincode ",
  "2 ?fa ", " 2 fa ", " mfa ", " t?otp ", "one ?time", "\\d digit (code|pin)",
  "(verification|security|recovery|backup|access|authentication|authenticator|auth|confirmation|sms|login|sign in|card) ?code",
  // not "Max tokens" or "Token limit"
  " token (?!(limit|count|budget|usage) )", "api ?key", "(private|secret|access|recovery|encryption|licen[cs]e) ?key", "(seed|recovery|secret) phrase", " (client |app |shared |webhook )?secret $",
  "(credit|debit|payment|bank) card $", "(card|cc|iban|account|routing) ?(number|num |no )", " iban ", " (cvc|cvv|cvn|csc|cvc 2|cvv 2|ssn|sort code) ", "social ?security",
  // the same in other languages: what the boxes of banks, shops and mail are called there
  "passwor[td]", "kennwort", "sicherheitscode", "bestätigungscode", "kartennummer", "wachtwoord", "beveiligingscode", "kaartnummer",
  "mot de passe", "code (de sécurité|secret|de vérification|de confirmation)", "numéro de (la )?carte",
  "contraseña", "contrasena", "clave secreta", "código de (seguridad|verificación|segurança|verificação)", "número de (la |la )?tarjeta", " senha ", "número do cartão",
  "codice (di sicurezza|di verifica)", "numero (della )?carta", "hasło", "lösenord", "adgangskode", "salasana", " şifre", " parola ",
  "пароль", "код (подтверждения|безопасности)", "номер карты", "密码", "密碼", "验证码", "驗證碼", "パスワード", "暗証番号", "認証コード", "비밀번호", "인증번호", "인증 ?번호", "كلمة (المرور|السر)", "סיסמ", "पासवर्ड",
].joined(separator: "|"))
private let namesSeen = Locked<[String: Bool]>([:])
func namesSecret(_ name: String) -> Bool {
  if name.isEmpty { return false }
  let name = short(name, 300)
  if let known = namesSeen.now[name] { return known }
  func all(_ s: String) -> NSRange { NSRange(s.startIndex..., in: s) }
  let words = boxWords.reduce(" \(name.precomposedStringWithCanonicalMapping) ") { s, r in r.0.stringByReplacingMatches(in: s, range: all(s), withTemplate: r.1) }.lowercased()
  let read = " " + words.split(separator: " ").joined(separator: " ") + " "
  let secret = privateBox.firstMatch(in: read, range: all(read)) != nil
  namesSeen.with { if $0.count > 1000 { $0 = [:] }; $0[name] = secret }
  return secret
}
/// A payment card's number, whatever the box is called: 13 to 19 digits that pass the check cards have.
func isCardNumber(_ value: String) -> Bool {
  guard value.count <= 30, value.allSatisfy({ $0.isASCII && ($0.isNumber || $0 == " " || $0 == "-") }) else { return false }
  let d = value.compactMap(\.wholeNumberValue)
  guard (13...19).contains(d.count), Set(d).count > 1 else { return false }
  return d.reversed().enumerated().reduce(0) { $0 + ($1.offset % 2 == 0 ? $1.element : ($1.element * 2 > 9 ? $1.element * 2 - 9 : $1.element * 2)) } % 10 == 0
}

/// Password boxes seen lately. "Show password" makes one an ordinary box, sometimes the same one and sometimes a
/// new one in its place: either way what's in it is still a password.
private struct Secure { let e: AXUIElement; let pid: pid_t; let frame: CGRect?; let at: Date }
private let secures = Locked<[Secure]>([])
func seenSecure(_ e: AXUIElement, _ frame: CGRect?) {
  let s = Secure(e: e, pid: pid(of: e), frame: frame, at: Date())
  secures.with { all in
    all.removeAll { CFEqual($0.e, s.e) || s.at.timeIntervalSince($0.at) > 900 }
    all.append(s)
    if all.count > 200 { all.removeFirst(all.count - 200) }
  }
}
func wasSecure(_ e: AXUIElement, _ frame: CGRect?) -> Bool {
  let all = secures.now
  if all.isEmpty { return false }
  let p = pid(of: e)
  return all.contains { s in
    guard s.pid == p, Date().timeIntervalSince(s.at) < 900 else { return false }
    if CFEqual(s.e, e) { return true }
    guard let a = s.frame, let b = frame else { return false }
    return abs(a.minX - b.minX) < 6 && abs(a.midY - b.midY) < 6 && abs(a.width - b.width) < 60
  }
}

/// A password box; a box for a code, a card or a key, by its label or by what whoever made the page calls it; one
/// with a payment card's number in it; or one that was a password box a moment ago. `names`: what it's called, when
/// that was asked already. Everything that reads or fills a box asks this first.
func isPrivateBox(_ e: AXUIElement, role: String, subrole: String, names: [String?], frame: CGRect?) -> Bool {
  if subrole == kAXSecureTextFieldSubrole as String { seenSecure(e, frame); return true }
  guard textRoles.contains(role) else { return false }
  if names.contains(where: { $0.map(namesSecret) ?? false }) || wasSecure(e, frame) { return true }
  for name in [labelBeside(e), str(e, "AXDOMIdentifier"), str(e, "AXIdentifier")] { if let name, namesSecret(name) { return true } }
  // a long text isn't a card's number: it isn't read to find out
  return role != kAXTextAreaRole as String && (str(e, kAXValueAttribute).map(isCardNumber) ?? false)
}
func isSecret(_ e: AXUIElement) -> Bool {
  isPrivateBox(e, role: str(e, kAXRoleAttribute) ?? "", subrole: str(e, kAXSubroleAttribute) ?? "", names: [str(e, kAXTitleAttribute), str(e, kAXDescriptionAttribute), str(e, kAXPlaceholderValueAttribute)], frame: frame(e))
}
/// The label beside a box that has no name of its own.
func labelBeside(_ e: AXUIElement) -> String? { element(e, kAXTitleUIElementAttribute).flatMap { str($0, kAXValueAttribute) ?? str($0, kAXTitleAttribute) } }
