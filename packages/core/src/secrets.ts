/** Telling private text from ordinary text, wherever Bubble AI is about to keep or show it. */

/**
 * Whether text looks like it holds a secret: an API key or token (sk-…, ghp_…, Stripe, AWS, Slack,
 * Google, a private key, a JWT), a card number (15–19 digits that pass the Luhn check), or a
 * "password:" / "token:" / "api key:" line. Learned skills can't.
 */
export function holdsSecret(text: string): boolean {
  if (holdsKey(text)) return true;
  // a line naming a secret and giving it ("password: …", "- **API key** = …", "GitHub token: …")
  if (/^[\s>*-]*(?:\d+[.)]\s*)?(?:\*\*)?(?:[A-Za-z]+\s+){0,3}(?:password|passwd|pwd|passcode|token|api[_ -]?key|secret|pin)(?:\*\*)?\s*[:=]\s*\S/im.test(text)) return true;
  // 15–19 digits, maybe in groups split by one space or dash (shorter numbers are order numbers, timestamps)
  for (const m of text.matchAll(/(?<![\d-])\d(?:[ -]?\d){14,18}(?![\d-])/g)) if (luhn(m[0].replace(/\D/g, ""))) return true;
  return false;
}

/** Only what is unmistakably a key (for source code, where "token = …" is ordinary). */
export function holdsKey(text: string): boolean {
  if (/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|(?:sk_live|sk_test|rk_live)_[A-Za-z0-9]|AKIA[0-9A-Z]{16}|xox[abprs]-|AIza[0-9A-Za-z_-]{35}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/.test(text)) return true;
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return true;
  return false;
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Whether typed text looks like a password or a code by itself: one word mixing letters with digits or
 * signs, or six digits alone. For text typed where nobody could say which box it went in; an address, a
 * file or an amount is let through, and a doubtful one isn't.
 */
export function looksPrivate(text: string): boolean {
  const t = text.trim();
  if (!t || holdsSecret(t)) return !!t;
  if (/^\d{6}$/.test(t)) return true;
  if (/\s/.test(t) || t.length < 6 || t.length > 128) return false;
  // an email, a site or path, a file name, a date, a time, an amount, a phone number
  if (/^[^@]+@[\w-]+(\.[\w-]+)+$/.test(t) || /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/|$)/.test(t) || /^[~./\\]/.test(t) || /^[\w()+-]+\.(csv|xlsx?|docx?|pptx?|pdf|txt|md|png|jpe?g|zip|json|html?)$/i.test(t)) return false;
  if (/^[+$€£¥]?[\d.,:/()+%-]+$/.test(t)) return false;
  return /[a-z]/i.test(t) && /[^a-z]/i.test(t) && !/^[a-z]+([-'_&][a-z]+)+$/i.test(t);
}
