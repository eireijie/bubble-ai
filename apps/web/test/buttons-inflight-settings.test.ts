import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/** The views need a browser to click, so these read the source for the guard each handler must go through. */
const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
/** the text of one function/handler: from its start up to the next line that closes at the same indent */
const after = (s: string, marker: string, len = 900) => {
  const i = s.indexOf(marker);
  expect(i, marker).toBeGreaterThan(-1);
  return s.slice(i, i + len);
};

describe("settings: one request per click", () => {
  it("sign-in code Send goes through a busy guard, shows a failure, and disables while sending", () => {
    const s = src("views/settings/harnesses.tsx");
    const send = after(s, "const send = async (e: FormEvent) => {\n    e.preventDefault();\n    if (!login", 1200);
    expect(send).toContain("sending.run(");
    expect(send).toMatch(/catch \(err\) \{\s*setError/);
    expect(s).toMatch(/form="harness-code" disabled=\{[^}]*sending\.busy/);
  });

  it("Remove storage only leaves the page when the delete worked, and every edit is serialized", () => {
    const s = src("views/settings/storage.tsx");
    const rm = after(s, "const remove = async", 900);
    expect(rm).toContain("work.run(");
    expect(rm.indexOf("setError")).toBeLessThan(rm.indexOf("onBack()"));
    expect(rm).toMatch(/return;\s*\}\s*await onChange\(\);\s*onBack\(\)/);
    expect(after(s, "const save = ", 300)).toContain("work.run(");
    expect(s).toMatch(/<Sec className="text-bad" disabled=\{work\.busy\}/);
    // chips, the access select, remove-folder and the Who segmented control wait while a save is out
    expect((s.match(/disabled=\{locked\}/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  it("people page: one invite per click; Revoke, Remove rule and Add someone are guarded", () => {
    const s = src("views/settings/workspace.tsx");
    expect(after(s, "const run = (fn", 120)).toContain("work.run(");
    expect(s).toMatch(/variant="primary"\s+disabled=\{work\.busy\}\s+onClick=\{\(\) =>\s+run\(/);
    expect(s).toMatch(/variant="ghost" disabled=\{work\.busy\} onClick=\{\(\) => run\(\(\) => api\("DELETE", `\/api\/invites/);
    expect(s).toMatch(/label="Remove rule"[^>]*disabled=\{removing\.busy\}/);
    expect(after(s, "function AddMember", 700)).toContain("work.run(");
    expect(s).toMatch(/type="submit" disabled=\{work\.busy\}>\s*Add\s*</);
  });

  it("Create token drops a second click, and Revoke shows its error (settings memory and the Memory page)", () => {
    for (const p of ["views/settings/memory.tsx", "views/memory/Storage.tsx"]) {
      const s = src(p);
      expect(after(s, "const create = ", 120), p).toContain('flight.run("create"');
      expect(s, p).toContain('flight.has("create")');
      expect(s, p).toMatch(/flight\.run\(t\.id[\s\S]{0,300}setError\(\(e as Error\)\.message\)/);
      expect(s, p).toContain("disabled={flight.has(t.id)}");
    }
  });

  it("update and Try again can't start the update twice", () => {
    const s = src("views/settings/about.tsx");
    expect(after(s, "const update = ", 400)).toContain("updating.run(");
    expect((s.match(/disabled=\{updating\.busy\}/g) ?? []).length).toBeGreaterThanOrEqual(4);
  });

  it("session sign-outs are busy and disabled", () => {
    const s = src("views/settings/account.tsx");
    expect(after(s, "const signOut = ", 120)).toContain("flight.run(s.id");
    expect(after(s, "const signOutOthers = ", 120)).toContain('flight.run("others"');
    expect(s).toContain('disabled={flight.has(s.id) || flight.has("others")}');
    expect(s).toContain('disabled={flight.has("others")}');
  });
});
