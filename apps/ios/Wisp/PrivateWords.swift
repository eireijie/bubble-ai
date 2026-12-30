import Foundation

// Telling private text from ordinary text, wherever the phone is about to keep, send or show it:
// packages/core/src/secrets.ts and private-boxes.ts. The words are the same there, here, in the Mac
// app and on every computer; WispTests/private-boxes-table.json (a copy of core's) holds them together.
// No UIKit here: scripts/logic-tests.sh runs it on a Mac.

/** A regular expression written once in the code, so a mistake in it is a crash in the tests, never a silent no. */
struct Pattern: @unchecked Sendable {
  let regex: NSRegularExpression

  init(_ pattern: String, _ options: NSRegularExpression.Options = []) {
    regex = try! NSRegularExpression(pattern: pattern, options: options)
  }

  private func all(_ s: String) -> NSRange { NSRange(s.startIndex..., in: s) }
  func isIn(_ s: String) -> Bool { regex.firstMatch(in: s, range: all(s)) != nil }
  func matches(in s: String) -> [String] { regex.matches(in: s, range: all(s)).compactMap { Range($0.range, in: s).map { String(s[$0]) } } }
  /** the first match and what each bracket in it caught (nil: that one caught nothing) */
  func groups(_ s: String) -> [String?]? {
    regex.firstMatch(in: s, range: all(s)).map { m in (0..<m.numberOfRanges).map { i in Range(m.range(at: i), in: s).map { String(s[$0]) } } }
  }
  /** every match: where it is, and what its first bracket caught */
  func found(in s: String) -> [(range: Range<String.Index>, group: String)] {
    regex.matches(in: s, range: all(s)).compactMap { m in
      guard let r = Range(m.range, in: s) else { return nil }
      return (r, m.numberOfRanges > 1 ? Range(m.range(at: 1), in: s).map { String(s[$0]) } ?? "" : "")
    }
  }
  func replace(in s: String, with template: String) -> String { regex.stringByReplacingMatches(in: s, range: all(s), withTemplate: template) }
}

enum PrivateWords {
  // MARK: what a text holds

  private static let key = Pattern(#"(?<![A-Za-z0-9_])(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:sk_live|sk_test|rk_live)_[A-Za-z0-9]|AKIA[0-9A-Z]{16}|xox[abprs]-|AIza[0-9A-Za-z_-]{35}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)"#)
  private static let privateKey = Pattern("-----BEGIN [A-Z ]*PRIVATE KEY-----")
  /** a line naming a secret and giving it ("password: …", "- **API key** = …", "GitHub token: …") */
  private static let namedLine = Pattern(#"^[\s>*-]*(?:[0-9]+[.)]\s*)?(?:\*\*)?(?:[A-Za-z]+\s+){0,3}(?:password|passwd|pwd|passcode|token|api[_ -]?key|secret|pin)(?:\*\*)?\s*[:=]\s*\S"#, [.caseInsensitive, .anchorsMatchLines])
  /** 15–19 digits, maybe in groups split by one space or dash (shorter numbers are order numbers, timestamps) */
  private static let cardLike = Pattern(#"(?<![0-9-])[0-9](?:[ -]?[0-9]){14,18}(?![0-9-])"#)

  /** Only what is unmistakably a key (for source code, where "token = …" is ordinary). */
  static func holdsKey(_ text: String) -> Bool { key.isIn(text) || privateKey.isIn(text) }

  /** An API key or token, a card number that passes the Luhn check, or a "password:" / "token:" line. */
  static func holdsSecret(_ text: String) -> Bool {
    holdsKey(text) || namedLine.isIn(text) || cardLike.matches(in: text).contains { luhn($0.filter(\.isNumber)) }
  }

  private static func luhn(_ digits: String) -> Bool {
    var sum = 0
    for (i, c) in digits.reversed().enumerated() {
      var d = c.wholeNumberValue ?? 0
      if i % 2 == 1 { d = d * 2 > 9 ? d * 2 - 9 : d * 2 }
      sum += d
    }
    return sum % 10 == 0
  }

  private static let code = Pattern(#"^[0-9]{6}$"#)
  private static let space = Pattern(#"\s"#)
  private static let ordinary = [
    // an email, a site or path, a file name, a date, a time, an amount, a phone number
    Pattern(#"^[^@]+@[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)+$"#),
    Pattern(#"^(https?://)?([a-z0-9-]+\.)+[a-z]{2,}(/|$)"#),
    Pattern(#"^[~./\\]"#),
    Pattern(#"^[A-Za-z0-9_()+-]+\.(csv|xlsx?|docx?|pptx?|pdf|txt|md|png|jpe?g|zip|json|html?)$"#, .caseInsensitive),
    Pattern(#"^[+$€£¥]?[0-9.,:/()+%-]+$"#),
  ]
  private static let letter = Pattern("[a-zA-Z]")
  private static let notLetter = Pattern("[^a-zA-Z]")
  private static let joinedWords = Pattern(#"^[a-zA-Z]+([-'_&][a-zA-Z]+)+$"#)

  /**
   * Whether typed text looks like a password or a code by itself: one word mixing letters with digits or
   * signs, or six digits alone. For text typed where nobody could say which box it went in; an address, a
   * file or an amount is let through, and a doubtful one isn't.
   */
  static func looksPrivate(_ text: String) -> Bool {
    let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if t.isEmpty { return false }
    if holdsSecret(t) || code.isIn(t) { return true }
    if space.isIn(t) || t.utf16.count < 6 || t.utf16.count > 128 { return false }
    if ordinary.contains(where: { $0.isIn(t) }) { return false }
    return letter.isIn(t) && notLetter.isIn(t) && !joinedWords.isIn(t)
  }

  // MARK: what a box is called

  /** "userPin", "card_number" and "CVC2" as the words they're made of, in any script. */
  private static let boxWords: [(Pattern, String)] = [
    (Pattern(#"(\p{Ll})(\p{Lu})"#), "$1 $2"),
    (Pattern(#"(\p{Lu})(\p{Lu}\p{Ll})"#), "$1 $2"),
    (Pattern(#"(\p{L})([0-9])"#), "$1 $2"),
    (Pattern(#"[^\p{L}\p{N}]+"#), " "),
  ]

  /** Core's PRIVATE_BOX, word for word and in its order: a test compares the two. */
  static let privateBoxWords = [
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
  ]
  /** Tested on a box's words, in lower case, with a space at each end. */
  private static let privateBox = Pattern(privateBoxWords.joined(separator: "|").replacingOccurrences(of: "\\d", with: "[0-9]"))

  /** Does a box's label, name or id say it's private? When in doubt it is: a person can always say what's in it. */
  static func namesSecret(_ words: String) -> Bool {
    let read = boxWords.reduce(" \(words.precomposedStringWithCanonicalMapping) ") { $1.0.replace(in: $0, with: $1.1) }.lowercased()
    return privateBox.isIn(" \(read.split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")) ")
  }

  private static let autocomplete = Pattern(#"(^|\s)(current-password|new-password|one-time-code|cc-(number|csc|exp|exp-month|exp-year))(\s|$)"#)

  /** The same for a page's autocomplete, which names its purpose: passwords, one-time codes, and a card's number, code and date. */
  static func isPrivateAutocomplete(_ value: String) -> Bool { autocomplete.isIn(value) }
}
