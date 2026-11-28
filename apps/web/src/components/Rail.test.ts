import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
const { shortcutTarget, youStatus, modNav, homeChat, rememberChat } = await import("./Rail.tsx");

describe("the sidebar's foot and keys (2026-11-28 \"Profile holds everything\")", () => {
  it("says what's on and what waits under your name, leaving out what's zero", () => {
    expect(youStatus(2, 1)).toBe("2 computers on · 1 needs you");
    expect(youStatus(1, 3)).toBe("1 computer on · 3 need you");
    expect(youStatus(0, 2)).toBe("2 need you");
    expect(youStatus(4, 0)).toBe("4 computers on");
    expect(youStatus(0, 0)).toBe("");
    expect(youStatus(0, 120)).toBe("99+ need you");
  });

  it("maps ⌘1 to ⌘5 to Computers, Memory, Marketplace, Tasks and Code, and to nothing that isn't there", () => {
    const flags = { guest: false, tasks: true, code: true };
    expect([1, 2, 3, 4, 5].map((n) => shortcutTarget(n, flags))).toEqual(["#/computers", "#/vault", "#/marketplace", "#/tasks", "#/code"]);
    expect(shortcutTarget(5, { ...flags, code: false })).toBeNull();
    expect(shortcutTarget(6, flags)).toBeNull();
  });

  it("sends ⌘4 to the Tasks mod's page while it is off", () => {
    expect(shortcutTarget(4, { guest: false, tasks: false, code: false })).toBe("#/marketplace/app/m%3Atasks");
  });

  it("gives guests Memory alone", () => {
    const guest = { guest: true, tasks: true, code: true };
    expect([1, 2, 3, 4, 5].map((n) => shortcutTarget(n, guest))).toEqual([null, "#/vault", null, null, null]);
  });

  it("lists only the mods that are on under From your mods", () => {
    expect(modNav({}).map((m) => m.label)).toEqual([]);
    expect(modNav({ code: true, apple: true }).map((m) => m.label)).toEqual(["Code", "Apple"]);
    expect(modNav({ code: true, storage: true, apple: true }).map((m) => m.label)).toEqual(["Code", "Storage", "Apple"]);
  });
});

describe("the chat desktops open on", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  });
  afterEach(() => vi.unstubAllGlobals());
  const ch = (id: string, at: string, more: object = {}) => ({ id, kind: "dm", createdAt: "2026-01-01T00:00:00.000Z", last: { at }, ...more });

  it("is the newest chat when you haven't been in one, skipping archived chats and teams you left", () => {
    const channels = [ch("old", "2026-11-01T00:00:00Z"), ch("new", "2026-11-20T00:00:00Z"), ch("gone", "2026-11-25T00:00:00Z", { archivedAt: "2026-11-25T00:00:00Z" }), ch("left", "2026-11-26T00:00:00Z", { kind: "channel", joined: false })];
    expect(homeChat(channels)).toBe("new");
    expect(homeChat([])).toBeNull();
  });

  it("is the chat you were last in, kept on this device, while it's still there", () => {
    const channels = [ch("a", "2026-11-01T00:00:00Z"), ch("b", "2026-11-20T00:00:00Z")];
    rememberChat("a");
    expect(store.get("bubble.last-chat")).toBe("a");
    expect(homeChat(channels)).toBe("a");
    expect(homeChat([ch("b", "2026-11-20T00:00:00Z")])).toBe("b");
  });
});
