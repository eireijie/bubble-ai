/** Make a strong random password, and guess how strong one is. Pure, no I/O. */

export interface PasswordRules {
  /** 8..128 */
  length: number;
  lower: boolean;
  upper: boolean;
  digits: boolean;
  symbols: boolean;
  /** leave out look-alike characters (I l 1 O 0 o) */
  avoidAmbiguous?: boolean;
}

export const DEFAULT_PASSWORD_RULES: PasswordRules = { length: 20, lower: true, upper: true, digits: true, symbols: true, avoidAmbiguous: false };

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const SYMBOLS = "!@#$%^&*()-_=+[]{};:,.?/~";
const AMBIGUOUS = new Set("Il1O0o|");

const defaultRandom = (n: number): Uint32Array => globalThis.crypto.getRandomValues(new Uint32Array(n));

/** A uniform integer in [0, max) by rejection sampling: no modulo bias. */
function below(max: number, random: (n: number) => Uint32Array, pool: { buf: Uint32Array; at: number }): number {
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % max);
  for (;;) {
    if (pool.at >= pool.buf.length) {
      pool.buf = random(64);
      pool.at = 0;
    }
    const v = pool.buf[pool.at++];
    if (v < limit) return v % max;
  }
}

/** Every enabled kind of character is in the result at least once. Throws when no kind is on or the length is out of range. */
export function generatePassword(rules: Partial<PasswordRules> = {}, random: (n: number) => Uint32Array = defaultRandom): string {
  const r = { ...DEFAULT_PASSWORD_RULES, ...rules };
  if (!Number.isInteger(r.length) || r.length < 8 || r.length > 128) throw new Error("password length must be 8 to 128");
  const keep = (set: string) => (r.avoidAmbiguous ? [...set].filter((c) => !AMBIGUOUS.has(c)) : [...set]);
  const classes = [r.lower && keep(LOWER), r.upper && keep(UPPER), r.digits && keep(DIGITS), r.symbols && keep(SYMBOLS)].filter((c): c is string[] => !!c);
  if (!classes.length) throw new Error("turn on at least one kind of character");
  const all = classes.flat();
  const pool = { buf: new Uint32Array(0), at: 0 };
  const out: string[] = classes.map((c) => c[below(c.length, random, pool)]);
  while (out.length < r.length) out.push(all[below(all.length, random, pool)]);
  for (let i = out.length - 1; i > 0; i--) {
    const j = below(i + 1, random, pool);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join("");
}

/** A rough guess: length × log2(size of the character pool it draws from). */
export function passwordStrength(pw: string): { bits: number; label: "weak" | "fair" | "strong" | "very strong" } {
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^A-Za-z0-9]/.test(pw)) pool += 33;
  const bits = pool ? Math.round(pw.length * Math.log2(pool)) : 0;
  return { bits, label: bits < 50 ? "weak" : bits < 70 ? "fair" : bits < 100 ? "strong" : "very strong" };
}
