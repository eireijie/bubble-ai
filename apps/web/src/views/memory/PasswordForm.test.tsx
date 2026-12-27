import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "light", toggleMode: () => {} }) }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.mock("../../api.ts", () => ({ api: vi.fn(async () => ({})), getToken: () => null, ApiError: class extends Error {} }));
vi.mock("./LinkedItems.tsx", () => ({ LinkedItems: ({ itemRef }: { itemRef: string }) => createElement("i", { "data-ref": itemRef }) }));

import { EMPTY_DRAFT, PasswordForm, changedFields, formProblem, parseTags, strengthLine, toggleRule, type PasswordDraft } from "./PasswordForm.tsx";
import { CsvWarningDialog, ExportDialog, DUPLICATE_CHOICES, PreviewView, csvWarningGate, exportFileName, formatLabel, importCounts, importKind, importSummary, passphraseProblem, type ImportPreview } from "./PasswordTransfer.tsx";
import { DEFAULT_PASSWORD_RULES } from "@bubble-ai/core";

const orig: PasswordDraft = { name: "Zendesk", username: "ana@x.co", password: "hunter2", url: "https://zendesk.com", notes: "codes", tags: ["work"] };

describe("changedFields", () => {
  it("is empty when nothing changed, and never carries the password then", () => {
    expect(changedFields(orig, { ...orig })).toEqual({});
  });
  it("sends only what changed", () => {
    expect(changedFields(orig, { ...orig, name: " Zendesk 2 ", password: "new-pass" })).toEqual({ name: "Zendesk 2", password: "new-pass" });
    expect(changedFields(orig, { ...orig, tags: ["work", "Work", "money"] })).toEqual({ tags: ["work", "money"] });
  });
  it("sends null for a cleared username, url or notes", () => {
    expect(changedFields(orig, { ...orig, url: " ", notes: "", username: "" })).toEqual({ url: null, notes: null, username: null });
  });
});

describe("parseTags", () => {
  it("trims, drops empties and dedupes ignoring case", () => {
    expect(parseTags(" a, B ,,b, A,c ")).toEqual(["a", "B", "c"]);
  });
  it("caps 20 tags of 40 characters", () => {
    const many = Array.from({ length: 30 }, (_, i) => `t${i}`).join(",");
    expect(parseTags(many)).toHaveLength(20);
    expect(parseTags("x".repeat(60))[0]).toHaveLength(40);
  });
});

describe("form rules", () => {
  it("needs a title and a password", () => {
    expect(formProblem(EMPTY_DRAFT)).toBe("Give it a title");
    expect(formProblem({ ...EMPTY_DRAFT, name: "a" })).toBe("Add a password");
    expect(formProblem({ ...EMPTY_DRAFT, name: "a", password: "b" })).toBeNull();
  });
  it("keeps one kind of character on", () => {
    const only = { ...DEFAULT_PASSWORD_RULES, upper: false, digits: false, symbols: false };
    expect(toggleRule(only, "lower")).toBe(only);
    expect(toggleRule(DEFAULT_PASSWORD_RULES, "symbols").symbols).toBe(false);
  });
  it("says how strong a password is", () => {
    expect(strengthLine("")).toBe("");
    expect(strengthLine("aaaa")).toMatch(/^Weak · \d+ bits$/);
  });
});

describe("PasswordForm", () => {
  it("masks the password by default, with labelled fields", () => {
    const html = renderToStaticMarkup(createElement(PasswordForm, { original: orig, item: { id: "p1" } as never, onSaved: () => {}, onCancel: () => {} }));
    expect(html).toMatch(/id="pw-pass"[^>]*type="password"|type="password"[^>]*id="pw-pass"/);
    expect(html).toContain('for="pw-title"');
    expect(html).toContain("Generate");
    expect(html).toContain('data-ref="vault://password/p1"');
  });
  it("a new password has no linked items yet", () => {
    const html = renderToStaticMarkup(createElement(PasswordForm, { original: null, onSaved: () => {}, onCancel: () => {} }));
    expect(html).not.toContain("data-ref");
    expect(html).toContain("Add password");
  });
});

describe("transfer helpers", () => {
  it("checks the passphrase pair", () => {
    expect(passphraseProblem("short", "short")).toMatch(/at least 10/);
    expect(passphraseProblem("long enough pass", "different one!!")).toMatch(/match/);
    expect(passphraseProblem("long enough pass", "long enough pass")).toBeNull();
  });
  it("names the files", () => {
    const d = new Date(2026, 11, 23);
    expect(exportFileName("bubble", d)).toBe("bubble-vault-2026-12-23.bubble-vault.json");
    expect(exportFileName("csv", d)).toBe("bubble-passwords-2026-12-23.csv");
  });
  it("gates the CSV export on the checkbox", () => {
    expect(csvWarningGate(false)).toBe(false);
    expect(csvWarningGate(true)).toBe(true);
  });
  it("names formats", () => {
    expect(formatLabel("chrome")).toBe("Chrome");
    expect(formatLabel("1password")).toBe("1Password");
    expect(formatLabel("apple")).toBe("Apple Passwords");
    expect(formatLabel("generic")).toBe("CSV");
    expect(formatLabel("whatever")).toBe("CSV");
  });
  it("reads a file kind from its name", () => {
    expect(importKind("x.CSV")).toBe("csv");
    expect(importKind("a.bubble-vault.json")).toBe("bubble");
  });
  it("sums up an import", () => {
    expect(importSummary({ format: "csv", created: 12, updated: 2, skipped: 1, invalid: [] })).toBe("Added 12, updated 2, skipped 1");
    expect(importSummary({ format: "csv", created: 0, updated: 0, skipped: 0, invalid: [] })).toBe("Nothing was added");
  });
  it("counts a preview and never shows passwords", () => {
    const p: ImportPreview = { format: "chrome", total: 5, valid: 4, duplicates: 1, invalid: [{ row: 5, reason: "no password" }], preview: [{ name: "Zendesk", site: "zendesk.com", username: "ana", type: "login", duplicate: false }] };
    expect(importCounts(p)).toEqual({ ready: 3, saved: 1, invalid: 1 });
    const html = renderToStaticMarkup(createElement(PreviewView, { preview: p }));
    expect(html).toContain("Chrome");
    expect(html).toContain("Row 5: no password");
    expect(DUPLICATE_CHOICES[0]!.id).toBe("skip");
  });
});

describe("export dialogs", () => {
  it("offers the encrypted backup, with CSV only as the secondary link", () => {
    const html = renderToStaticMarkup(createElement(ExportDialog, { onClose: () => {} }));
    expect(html).toContain("Encrypted backup (recommended)");
    expect(html).toContain("Plain-text CSV…");
    expect(html).not.toContain("Export plain-text CSV");
  });
  it("keeps the red button off until I understand is ticked", () => {
    const html = renderToStaticMarkup(createElement(CsvWarningDialog, { onClose: () => {}, onDone: () => {} }));
    expect(html).toContain("I understand");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Export plain-text CSV/);
    expect(html).toContain("bg-bad");
  });
});
