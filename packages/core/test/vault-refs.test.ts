import { describe, expect, it } from "vitest";
import { findVaultRefs, formatVaultRef, parseVaultRef } from "../src/index.ts";

describe("vault refs", () => {
  it("round-trips note paths with spaces, unicode, # and punctuation", () => {
    for (const p of ["shared/My Note.md", "shared/日本語/ノート.md", "shared/C# notes.md", "a/b (draft)! it's *x*.md", "shared/100% sure & more?.md", "x.md"]) {
      const ref = formatVaultRef("note", p);
      expect(ref).toMatch(/^vault:\/\/note\/[A-Za-z0-9\-_.%~/]+$/);
      expect(parseVaultRef(ref)).toEqual({ kind: "note", id: p });
    }
    expect(formatVaultRef("note", "shared/My Note.md")).toBe("vault://note/shared/My%20Note.md");
  });

  it("round-trips file and password ids and tolerates surrounding space", () => {
    for (const kind of ["file", "password"] as const) {
      const ref = formatVaultRef(kind, "abc_DEF-123");
      expect(ref).toBe(`vault://${kind}/abc_DEF-123`);
      expect(parseVaultRef(`  ${ref}\n`)).toEqual({ kind, id: "abc_DEF-123" });
    }
  });

  it("appends .md to note ids that lack it", () => {
    expect(parseVaultRef("vault://note/shared/x")).toEqual({ kind: "note", id: "shared/x.md" });
  });

  it("refuses anything that isn't a safe, exact ref", () => {
    for (const bad of [
      "vault://note/../x.md",
      "vault://note/a/./b.md",
      "vault://note//etc/passwd",
      "vault://note/a//b.md",
      "vault://note/a%2F..%2Fb.md",
      "vault://note/%2e%2e/x.md",
      "vault://note/a%00b.md",
      "vault://note/a%0Ab.md",
      "vault://note/a\\b.md",
      "vault://note/",
      "vault://password/a b",
      "vault://password/a%20b",
      "vault://password/",
      "vault://password/a/b",
      "vault://file/" + "x".repeat(65),
      "vault://file/a.b",
      "vault://other/abc",
      "vault:/file/abc",
      "javascript:alert(1)",
      "https://example.com/vault://file/abc",
      "x vault://file/abc",
      "",
    ]) {
      expect(parseVaultRef(bad), bad).toBeNull();
    }
    expect(parseVaultRef("vault://password/%E0%A4%A")).toBeNull();
  });

  it("finds bare, autolink and markdown-link refs, once each, canonical", () => {
    const md = [
      "See vault://password/pw1 and <vault://file/f_1>.",
      "A [label](vault://note/shared/My%20Note.md) and again [x](vault://password/pw1).",
      "Quoted \"vault://file/f2\" and 'vault://file/f3' and `vault://file/f4` and (vault://file/f5) and [vault://file/f6].",
      "Ends a sentence vault://file/f7, vault://file/f8!",
    ].join("\n");
    expect(findVaultRefs(md)).toEqual(["vault://password/pw1", "vault://file/f_1", "vault://note/shared/My%20Note.md", "vault://file/f2", "vault://file/f3", "vault://file/f4", "vault://file/f5", "vault://file/f6", "vault://file/f7", "vault://file/f8"]);
  });

  it("leaves invalid refs out and canonicalises odd spellings", () => {
    expect(findVaultRefs("vault://note/../x.md vault://password/a%20b vault://other/x javascript:alert(1)")).toEqual([]);
    expect(findVaultRefs("vault://note/shared/a%2fb.md")).toEqual([]);
    expect(findVaultRefs("vault://note/shared/x")).toEqual(["vault://note/shared/x.md"]);
    expect(findVaultRefs("vault://note/a%28b%29.md")).toEqual(["vault://note/a%28b%29.md"]);
    // a raw ")" ends the address, as it does in [label](…)
    expect(findVaultRefs("(vault://note/a.md)")).toEqual(["vault://note/a.md"]);
    expect(findVaultRefs("")).toEqual([]);
  });
});
