import crypto from "node:crypto";
import { siteMatches, siteOf } from "@bubble-ai/core";

/**
 * Hiding known secret values (Vault items, connector keys, a password just filled) wherever text is
 * shown or saved: chat, run status lines, the computer log, memory notes and tool answers. Each
 * value is hidden as written and in the encodings it most often turns up in (base64, URL-encoded,
 * hex), so `echo $KEY | base64` in a command's output doesn't show it either. This is a safety net
 * for mistakes, not a wall: an agent allowed to use a key in a command can still transform it.
 */

export const HIDDEN = "[hidden]";

/** Values shorter than this aren't hidden: "1234" or "admin" would blank out ordinary words. */
export const MIN_SECRET_LENGTH = 6;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The forms of one value to look for. */
function variants(v: string): string[] {
  const out = new Set([v]);
  const b64 = Buffer.from(v, "utf8").toString("base64");
  out.add(b64);
  out.add(b64.replace(/=+$/, ""));
  out.add(b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
  out.add(encodeURIComponent(v));
  out.add(Buffer.from(v, "utf8").toString("hex"));
  out.add(JSON.stringify(v).slice(1, -1));
  return [...out].filter((x) => x.length >= MIN_SECRET_LENGTH);
}

/** A compiled matcher for a set of secret values; build once per change, use often. */
export class Redactor {
  private re: RegExp | null;
  readonly size: number;

  constructor(values: Iterable<string>) {
    const all = new Set<string>();
    for (const raw of values) {
      const v = raw?.trim();
      if (!v || v.length < MIN_SECRET_LENGTH) continue;
      for (const x of variants(v)) all.add(x);
    }
    this.size = all.size;
    // longest first, so a value inside a longer one doesn't leave the rest showing
    this.re = all.size ? new RegExp([...all].sort((a, b) => b.length - a.length).map(escape).join("|"), "g") : null;
  }

  /** `text` with every known secret replaced by [hidden]. */
  redact(text: string): string {
    if (!this.re || !text) return text;
    return text.replace(this.re, HIDDEN);
  }

  /** What redact() would replace in `text`, in order. */
  matches(text: string): string[] {
    return (this.re && text && text.match(this.re)) || [];
  }

  /** Whether `text` holds a known secret. */
  has(text: string): boolean {
    if (!this.re || !text) return false;
    this.re.lastIndex = 0;
    const found = this.re.test(text);
    this.re.lastIndex = 0;
    return found;
  }

  /** Every string inside a JSON-like value, redacted (objects and arrays are copied). */
  deep<T>(value: T): T {
    if (!this.re) return value;
    if (typeof value === "string") return this.redact(value) as T;
    if (Array.isArray(value)) return value.map((v) => this.deep(v)) as T;
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.deep(v)])) as T;
    return value;
  }
}

/** RFC 4648 base32, as authenticator apps share TOTP secrets ("JBSW Y3DP …"). */
export function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  if (!clean || /[^A-Z2-7]/.test(clean)) throw new Error("not a base32 secret");
  let bits = 0;
  let acc = 0;
  const out: number[] = [];
  for (const ch of clean) {
    acc = (acc << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((acc >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Takes an `otpauth://totp/...?secret=…` link or a bare base32 secret; returns the secret. */
export function totpSecretOf(input: string): string {
  const raw = input.trim();
  if (/^otpauth:\/\//i.test(raw)) {
    const s = new URL(raw).searchParams.get("secret");
    if (!s) throw new Error("that otpauth link has no secret");
    return s.toUpperCase().replace(/\s/g, "");
  }
  return raw.toUpperCase().replace(/\s/g, "");
}

/** The six-digit RFC 6238 code (SHA-1, 30 seconds) for a base32 secret at `at`. */
export function totpCode(secret: string, at = Date.now(), step = 30, digits = 6): string {
  const counter = Math.floor(at / 1000 / step);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, "0");
}

/** "https://api.example.com/v1" or "api.example.com" → "api.example.com"; "*.example.com" stays a pattern. */
export function hostOf(h: string): string | null {
  const t = h.trim().toLowerCase();
  if (!t) return null;
  if (/^\*\.[a-z0-9.-]+\.[a-z]+$/.test(t)) return t;
  return siteOf(t);
}

/** Whether a request to `host` may carry a key meant for `allowed` (a host, or a "*.example.com" pattern). */
export function hostAllowed(host: string, allowed: string): boolean {
  if (allowed.startsWith("*.")) return host.endsWith(allowed.slice(1)) && host.length > allowed.length - 1;
  return siteMatches(host, allowed);
}
