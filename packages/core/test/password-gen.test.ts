import { describe, expect, it } from "vitest";
import { generatePassword, passwordStrength } from "../src/password-gen.ts";

const LOWER = "abcdefghijklmnopqrstuvwxyz";
const UPPER = LOWER.toUpperCase();
const DIGITS = "0123456789";
const SYMBOLS = "!@#$%^&*()-_=+[]{};:,.?/~";
const has = (s: string, set: string) => [...s].some((c) => set.includes(c));

describe("generatePassword", () => {
  it("honours the length bounds", () => {
    expect(generatePassword().length).toBe(20);
    expect(generatePassword({ length: 8 }).length).toBe(8);
    expect(generatePassword({ length: 128 }).length).toBe(128);
    expect(() => generatePassword({ length: 7 })).toThrow();
    expect(() => generatePassword({ length: 129 })).toThrow();
    expect(() => generatePassword({ length: 12.5 })).toThrow();
  });

  it("has every enabled class in 200 runs, and only allowed characters", () => {
    for (let i = 0; i < 200; i++) {
      const pw = generatePassword({ length: 8 });
      expect(has(pw, LOWER) && has(pw, UPPER) && has(pw, DIGITS) && has(pw, SYMBOLS)).toBe(true);
      const only = generatePassword({ length: 12, lower: true, upper: false, digits: true, symbols: false });
      expect([...only].every((c) => (LOWER + DIGITS).includes(c))).toBe(true);
      expect(has(only, LOWER) && has(only, DIGITS)).toBe(true);
    }
  });

  it("avoidAmbiguous leaves out look-alikes", () => {
    for (let i = 0; i < 200; i++) expect(generatePassword({ length: 40, avoidAmbiguous: true })).not.toMatch(/[Il1O0o|]/);
  });

  it("throws with no character class on", () => {
    expect(() => generatePassword({ lower: false, upper: false, digits: false, symbols: false })).toThrow();
  });

  it("is deterministic with an injected random source", () => {
    const make = () => {
      let n = 12345;
      return (len: number) => Uint32Array.from({ length: len }, () => ((n = (Math.imul(n, 1664525) + 1013904223) >>> 0), n));
    };
    const a = generatePassword({ length: 24 }, make());
    expect(a).toBe(generatePassword({ length: 24 }, make()));
    expect(a.length).toBe(24);
  });

  it("rejects values that would bias the result", () => {
    // a source that first returns the unusable top range, then zeros: must not hang or pick from the biased range
    let calls = 0;
    const random = (len: number) => (calls++ === 0 ? new Uint32Array(len).fill(0xffffffff) : new Uint32Array(len));
    expect(generatePassword({ length: 8, lower: true, upper: false, digits: false, symbols: false }, random)).toBe("aaaaaaaa");
  });

  it("is roughly uniform over a 10-character alphabet (chi-square)", () => {
    const counts = new Map<string, number>();
    let total = 0;
    while (total < 20_000) {
      for (const c of generatePassword({ length: 128, lower: false, upper: false, symbols: false, digits: true })) {
        counts.set(c, (counts.get(c) ?? 0) + 1);
        total++;
      }
    }
    const expected = total / 10;
    const chi = [...DIGITS].reduce((sum, c) => sum + ((counts.get(c) ?? 0) - expected) ** 2 / expected, 0);
    // 9 degrees of freedom: 99.99th percentile is ~33; allow far more slack
    expect(chi).toBeLessThan(60);
  });
});

describe("passwordStrength", () => {
  it("labels by estimated bits", () => {
    expect(passwordStrength("").label).toBe("weak");
    expect(passwordStrength("abc123").label).toBe("weak");
    expect(passwordStrength("abcdefghijkl").bits).toBe(56);
    expect(passwordStrength("abcdefghijkl").label).toBe("fair");
    expect(passwordStrength("Abcdefgh1234").label).toBe("strong");
    expect(passwordStrength("Abcdefgh1234!").bits).toBeGreaterThan(70);
    expect(passwordStrength(generatePassword({ length: 24 })).label).toBe("very strong");
  });
});
