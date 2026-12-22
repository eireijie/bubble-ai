import { describe, expect, it } from "vitest";
import { HIDDEN, Redactor, base32Decode, totpCode, totpSecretOf } from "../src/redact.ts";

describe("hiding known secrets", () => {
  const r = new Redactor(["s3cret-Pa55word", "sk_live_ABCDEFGH12345", "abc", ""]);

  it("hides each value as written and as it's commonly encoded", () => {
    expect(r.redact("password is s3cret-Pa55word, ok")).toBe(`password is ${HIDDEN}, ok`);
    expect(r.redact(`b64 ${Buffer.from("sk_live_ABCDEFGH12345").toString("base64")}`)).toBe(`b64 ${HIDDEN}`);
    expect(r.redact(`hex ${Buffer.from("s3cret-Pa55word").toString("hex")}`)).toBe(`hex ${HIDDEN}`);
    expect(r.redact(`url ${encodeURIComponent("s3cret-Pa55word")}`)).not.toContain("Pa55word");
    expect(r.has("…sk_live_ABCDEFGH12345…")).toBe(true);
    expect(r.has("nothing here")).toBe(false);
  });

  it("leaves short values alone, and works inside JSON-like values", () => {
    expect(r.redact("abc def")).toBe("abc def");
    expect(r.deep({ a: ["x s3cret-Pa55word"], b: 2, c: { d: "sk_live_ABCDEFGH12345" } })).toEqual({ a: [`x ${HIDDEN}`], b: 2, c: { d: HIDDEN } });
    expect(new Redactor([]).redact("s3cret-Pa55word")).toBe("s3cret-Pa55word");
  });
});

describe("one-time codes", () => {
  it("matches RFC 6238 (SHA-1)", () => {
    // the RFC's secret "12345678901234567890" in base32
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    expect(base32Decode(secret).toString()).toBe("12345678901234567890");
    expect(totpCode(secret, 59_000, 30, 8)).toBe("94287082");
    expect(totpCode(secret, 1111111109_000, 30, 8)).toBe("07081804");
    expect(totpCode(secret, 59_000)).toBe("287082");
  });

  it("takes an otpauth link or spaced base32, and refuses anything else", () => {
    expect(totpSecretOf("otpauth://totp/Shop:me?secret=jbsw y3dp&issuer=Shop")).toBe("JBSWY3DP");
    expect(totpSecretOf("jbsw y3dp ehpk 3pxp")).toBe("JBSWY3DPEHPK3PXP");
    expect(() => base32Decode("not base32!")).toThrow();
  });
});
