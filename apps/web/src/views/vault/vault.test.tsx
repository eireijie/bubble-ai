/** The Vault's shell: one switch over notes, files and passwords, and where you were in each. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { parseRoute } from "../../router.ts";
import { keep, recall } from "./kept.ts";
import { VaultSwitch, lastIn, vaultPageOf, vaultPages } from "./VaultShell.tsx";

const state = vi.hoisted(() => ({ role: "owner", ws: "w1", user: "u1" }));
vi.mock("../../store.ts", () => {
  const now = () => ({ me: { user: { id: state.user }, role: state.role, workspace: { id: state.ws } } });
  return { useStore: Object.assign((pick: (s: unknown) => unknown) => pick(now()), { getState: now }) };
});
vi.mock("../../router.ts", async (original) => ({ ...(await original<typeof import("../../router.ts")>()), useRoute: () => ({ view: "files", path: null }) }));
vi.mock("../../components/ui.tsx", () => ({ cx: (...c: unknown[]) => c.filter(Boolean).join(" ") }));
vi.mock("../../components/kit.tsx", () => ({ Seg: ({ value, options }: any) => <>{options.map(([v, text]: [string, string]) => <button key={v} aria-checked={v === value}>{text}</button>)}</> }));

beforeEach(() => Object.assign(state, { role: "owner", ws: "w1", user: "u1" }));

describe("the switch", () => {
  it("offers Notes, Files and Passwords, and guests no Passwords", () => {
    expect(vaultPages(false).map(([, name]) => name)).toEqual(["Notes", "Files", "Passwords"]);
    expect(vaultPages(true).map(([, name]) => name)).toEqual(["Notes", "Files"]);
    expect(renderToStaticMarkup(<VaultSwitch on="files" />)).toMatch(/aria-checked="true">Files</);
    state.role = "guest";
    expect(renderToStaticMarkup(<VaultSwitch on="files" />)).not.toContain("Passwords");
  });

  it("knows which page an address belongs to", () => {
    expect(["#/vault", "#/vault/shared/a.md", "#/files/shared", "#/passwords/v1", "#/tasks"].map((h) => vaultPageOf(parseRoute(h)))).toEqual(["notes", "notes", "files", "passwords", null]);
  });
});

describe("where you were", () => {
  it("is each page's front until you've been in it, then where you left it", () => {
    expect([lastIn("notes"), lastIn("files"), lastIn("passwords")]).toEqual([{ view: "vault", path: null }, { view: "files", path: null }, { view: "passwords", itemId: null }]);
    keep("at:files", "#/files/shared/Recipes");
    expect(lastIn("files")).toEqual({ view: "files", path: "shared/Recipes" });
  });

  it("never carries over to another workspace or person", () => {
    keep("at:notes", "#/vault/shared/a.md");
    state.ws = "w2";
    expect(recall("at:notes")).toBeUndefined();
    Object.assign(state, { ws: "w1", user: "u2" });
    expect(recall("at:notes")).toBeUndefined();
  });
});
