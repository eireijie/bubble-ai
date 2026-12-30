/**
 * Which boxes are private, by what they're called: a password, a code, a card, a key. Everything that
 * reads a screen or a page asks this one question: recordings, Point and Chat, live sessions, on a Mac
 * and on an agent's computer. So there is one list of words, here, and one table of real names
 * (private-boxes.json) that every place is tested against. bubble-eyes has its own copy in Swift
 * (native/eyes/rules.swift), held to the same table.
 *
 * It's about boxes only, by their label, name or id, never about what's in them. When in doubt a box is
 * private: a person can always say what's in it.
 */

/** "userPin", "card_number" and "CVC2" as the words they're made of, in any script. */
export const BOX_WORDS: [RegExp, string][] = [
  [/(\p{Ll})(\p{Lu})/gu, "$1 $2"],
  [/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2"],
  [/(\p{L})(\d)/gu, "$1 $2"],
  [/[^\p{L}\p{N}]+/gu, " "],
];
/** Tested on those words, in lower case, with a space at each end. */
export const PRIVATE_BOX = new RegExp(
  [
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
  ].join("|"),
  "u",
);

/** Does a box's label, name or id say it's private? */
export function namesSecret(words: string): boolean {
  const read = BOX_WORDS.reduce((s, [from, to]) => s.replace(from, to), ` ${words.normalize("NFC")} `).toLowerCase();
  return PRIVATE_BOX.test(` ${read.replace(/ +/g, " ").trim()} `);
}

/** The same as source text, for code that runs inside a page and can't import anything: `(words) => boolean`. */
export const NAMES_SECRET_SOURCE = `(words) => {
  const steps = [${BOX_WORDS.map(([from, to]) => `[${from}, ${JSON.stringify(to)}]`).join(", ")}];
  const read = steps.reduce((s, [from, to]) => s.replace(from, to), " " + String(words || "").normalize("NFC") + " ").toLowerCase();
  return ${PRIVATE_BOX}.test(" " + read.replace(/ +/g, " ").trim() + " ");
}`;

/** The same for a page's autocomplete, which names its purpose: passwords, one-time codes, and a card's number, code and date. */
export const PRIVATE_AUTOCOMPLETE = /(^|\s)(current-password|new-password|one-time-code|cc-(number|csc|exp|exp-month|exp-year))(\s|$)/;
