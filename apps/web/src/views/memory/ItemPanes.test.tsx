import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "light", toggleMode: () => {} }) }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });

const calls: { method: string; path: string }[] = [];
let role = "owner";
vi.mock("../../api.ts", () => ({
  api: vi.fn(async (method: string, path: string) => {
    calls.push({ method, path });
    return {};
  }),
  fileUrl: vi.fn(),
  fileBlob: vi.fn(),
}));
vi.mock("../../store.ts", () => ({
  useStore: (sel: (s: unknown) => unknown) => sel({ me: { role }, agents: [], members: [], memoryVersion: 0 }),
}));
vi.mock("./LinkedItems.tsx", () => ({ LinkedItems: ({ itemRef }: { itemRef: string }) => createElement("i", { "data-ref": itemRef }) }));

import { FileRows, PasswordItem, PasswordsPane, draftOf, PasswordRows, PasswordView, filterFiles, filterPasswords, revealedFor, type SharedFile } from "./ItemPanes.tsx";
import type { VaultItemSummary } from "@bubble-ai/core";

const login = { id: "p1", type: "login", name: "Zendesk", site: "https://zendesk.com", username: "ana@x.co", hasTotp: false, keys: [], hosts: [], grants: [] } as unknown as VaultItemSummary;
const cred = { id: "p2", type: "credential", name: "Stripe", site: null, username: null, hasTotp: false, keys: ["API_KEY"], hosts: [], grants: [] } as unknown as VaultItemSummary;
const note = { id: "p3", type: "note", name: "Wifi", site: null, username: null, hasTotp: false, keys: [], hosts: [], grants: [] } as unknown as VaultItemSummary;
const files: SharedFile[] = [
  { id: "f1", name: "plan.pdf", mime: "application/pdf", size: 2048, uploaderKind: "user", uploaderId: "u1", createdAt: "2026-12-01T00:00:00Z" },
  { id: "f2", name: "logo.png", mime: "image/png", size: 99, uploaderKind: "user", uploaderId: "u1", createdAt: "2026-12-02T00:00:00Z" },
];
const view = (item: VaultItemSummary, open: object | null, isOwner = true) =>
  renderToStaticMarkup(createElement(PasswordView, { id: item.id, item, open, isOwner, onShow: () => {}, onHide: () => {}, secret: async () => null }));

beforeEach(() => {
  calls.length = 0;
  role = "owner";
});

describe("PasswordView", () => {
  it("is masked until something was revealed", () => {
    const html = view(login, null);
    expect(html).toContain("••••••••");
    expect(html).not.toContain("hunter2");
    expect(html).toContain('aria-label="Show"');
    expect(html).toContain('data-ref="vault://password/p1"');
  });
  it("shows the value once revealed, with a Hide", () => {
    const html = view(login, { password: "hunter2" });
    expect(html).toContain("hunter2");
    expect(html).toContain('aria-label="Hide"');
  });
  it("masks credential values and note bodies the same way", () => {
    expect(view(cred, null)).toContain("API_KEY");
    expect(view(cred, null)).not.toContain("sk-live");
    expect(view(cred, { values: { API_KEY: "sk-live" } })).toContain("sk-live");
    expect(view(note, { body: "the code is 1234" })).toContain("the code is 1234");
    expect(view(note, null)).not.toContain("1234");
  });
  it("gives non-owners no Show or Copy password", () => {
    const html = view(login, null, false);
    expect(html).not.toContain('aria-label="Show"');
    expect(html).not.toContain("Copy password");
    expect(html).toContain("••••••••");
  });
  it("links the site only when it's http(s)", () => {
    expect(view(login, null)).toContain('href="https://zendesk.com/"');
    expect(view({ ...login, site: "javascript:alert(1)" } as unknown as VaultItemSummary, null)).not.toContain("<a ");
  });
});

describe("edit and delete", () => {
  const withActions = (item: VaultItemSummary, isOwner = true) =>
    renderToStaticMarkup(createElement(PasswordView, { id: item.id, item, open: null, isOwner, onEdit: () => {}, onDelete: () => {}, onShow: () => {}, onHide: () => {}, secret: async () => null }));
  it("gives the owner Edit and Delete on a login", () => {
    const html = withActions(login);
    expect(html).toContain("Edit");
    expect(html).toContain('aria-label="Delete password"');
  });
  it("gives non-owners and other types neither", () => {
    expect(withActions(login, false)).not.toContain('aria-label="Delete password"');
    expect(withActions(cred)).not.toContain('aria-label="Delete password"');
  });
  it("shows url, tags and masked notes", () => {
    const rich = { ...login, url: "https://zendesk.com/login", tags: ["work"], hasNotes: true } as unknown as VaultItemSummary;
    const html = withActions(rich);
    expect(html).toContain("https://zendesk.com/login");
    expect(html).toContain("work");
    expect(html).toContain("Notes");
  });
  it("starts the form from the item plus what reveal returned", () => {
    const d = draftOf({ ...login, tags: ["a"], url: "https://x.co" } as unknown as VaultItemSummary, { password: "pw", notes: "n" });
    expect(d).toEqual({ name: "Zendesk", username: "ana@x.co", password: "pw", url: "https://x.co", notes: "n", tags: ["a"] });
  });
  it("puts New password and the menu on the owner's list header only", () => {
    const html = renderToStaticMarkup(createElement(PasswordsPane, { active: null, onOpen: () => {} }));
    expect(html).toContain('aria-label="New password"');
    role = "member";
    expect(renderToStaticMarkup(createElement(PasswordsPane, { active: null, onOpen: () => {} }))).not.toContain('aria-label="New password"');
  });
});

describe("PasswordItem", () => {
  it("never reveals on mount", () => {
    renderToStaticMarkup(createElement(PasswordItem, { id: "p1" }));
    expect(calls.filter((c) => c.path.endsWith("/reveal"))).toEqual([]);
  });
  it("a value revealed for one item is nothing for another", () => {
    const shown = { id: "p1", data: { password: "hunter2" } };
    expect(revealedFor(shown, "p1")).toEqual({ password: "hunter2" });
    expect(revealedFor(shown, "p2")).toBeNull();
    expect(revealedFor(null, "p1")).toBeNull();
  });
});

describe("the lists", () => {
  it("filters files by name, newest first", () => {
    expect(filterFiles(files, "").map((f) => f.id)).toEqual(["f2", "f1"]);
    expect(filterFiles(files, "PLAN").map((f) => f.id)).toEqual(["f1"]);
  });
  it("renders file rows and the empty line", () => {
    const html = renderToStaticMarkup(createElement(FileRows, { files, q: "", active: "@file/f1", onOpen: () => {} }));
    expect(html).toContain("plan.pdf");
    expect(html).toContain("2 KB");
    expect(renderToStaticMarkup(createElement(FileRows, { files: [], q: "", active: null, onOpen: () => {} }))).toContain("No files yet");
  });
  it("filters passwords by name, site and username", () => {
    expect(filterPasswords([login, cred], "zendesk.com")).toEqual([login]);
    expect(filterPasswords([login, cred], "ana@")).toEqual([login]);
    expect(filterPasswords([login, cred], "stripe")).toEqual([cred]);
  });
  it("renders password rows and the empty line", () => {
    const html = renderToStaticMarkup(createElement(PasswordRows, { items: [login, cred], q: "", active: null, onOpen: () => {} }));
    expect(html).toContain("Zendesk");
    expect(html).toContain("Stripe");
    expect(html).not.toContain("hunter2");
    expect(renderToStaticMarkup(createElement(PasswordRows, { items: [], q: "", active: null, onOpen: () => {} }))).toContain("No passwords yet");
  });
});
