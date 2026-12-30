import { describe, expect, it, vi } from "vitest";

vi.mock("../api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), uploadFile: vi.fn(), setToken: vi.fn(), getToken: () => null, observeEvents: () => () => {} }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
const { exploreGroups, exploreLabel, exploreResults } = await import("./ExploreMenu.tsx");
const { placeTabs } = await import("./Places.tsx");
const { href, parseRoute } = await import("../router.ts");
const { chatPreviewLine } = await import("./ChatList.tsx");

const labels = (guest: boolean, needs = 0) => Object.values(exploreGroups({ guest, needs })).map((g) => g.map((r) => `${r.label}${r.hint ? ` (${r.hint})` : ""}`));

describe("Explore", () => {
  it("is five places, with Usage and Help at the foot", () => {
    expect(labels(false)).toEqual([["Activity", "Agents", "Vault", "Computers", "Apps"], ["Usage", "Help"]]);
  });

  it("counts only what waits on you", () => {
    expect(labels(false, 2)[0]).toEqual(["Activity (2)", "Agents", "Vault", "Computers", "Apps"]);
    expect(exploreGroups({ guest: false, needs: 120 }).places[0]).toMatchObject({ hint: "99+", waiting: true });
    expect([exploreLabel(0), exploreLabel(1), exploreLabel(3)]).toEqual(["Explore", "Explore, 1 needs you", "Explore, 3 need you"]);
  });

  it("leaves out what a guest may not open", () => {
    expect(labels(true, 2)).toEqual([["Agents", "Vault", "Apps"], ["Help"]]);
  });

  it("loses no page: each one that was a row is a place or a tab in one", () => {
    const tabs = (guest: boolean) => (["activity", "agents", "computers", "apps"] as const).flatMap((p) => placeTabs(p, guest).map((t) => href(t.to)));
    expect(tabs(false)).toEqual(["#/activity", "#/dashboard", "#/working", "#/tasks", "#/agents", "#/teams", "#/computers", "#/code", "#/marketplace", "#/marketplace/mods"]);
    for (const hidden of ["#/activity", "#/working", "#/tasks", "#/code", "#/marketplace/mods"]) expect(tabs(true)).not.toContain(hidden);
    // and each address opens the page it names
    for (const at of tabs(false)) expect(href(parseRoute(at))).toBe(at);
  });

  const agent = { id: "a1", name: "Holly", handle: "holly", harness: "claude-code", status: "online", settings: {} };
  const found = { messages: [], notes: [{ path: "shared/Hollis Mill.md", title: "Hollis Mill" }], files: [{ path: "shared/Hollis invoice.pdf", name: "Hollis invoice.pdf", kind: "file" }] };
  const search = (q: string, guest = false) => exploreResults(q, { agents: [agent as never], channels: [], computers: [{ id: "pc", name: "Holly's laptop" }], guest, features: {}, found: found as never });

  it("finds chats, computers, files and notes as you type", () => {
    expect(search("holl").map((r) => [r.group, r.label])).toEqual([
      ["Chats", "Holly"],
      ["Computers", "Holly's laptop"],
      ["Files", "Hollis invoice.pdf"],
      ["Notes", "Hollis Mill"],
    ]);
    expect(search("holl", true).map((r) => r.group)).not.toContain("Computers");
    expect(search("vau")[0].label).toBe("Vault");
    expect(search("  ")).toEqual([]);
    // the pages that are tabs now are found by their own names
    for (const [typed, label] of [["activity", "Activity"], ["terminals", "Terminals"], ["teams", "Teams"], ["community", "Community mods"], ["working", "Working now"], ["tasks", "Tasks"], ["usage", "Usage"]]) expect(search(typed).map((r) => r.label), typed).toContain(label);
    expect(search("terminals", true).map((r) => r.label)).not.toContain("Terminals");
  });
});

describe("an agent that can't be reached", () => {
  const line = (harness: string) =>
    chatPreviewLine({ key: "a:a1", kind: "dm", channel: null, agent: { id: "a1", name: "Penny", harness, status: "offline", nodeId: "n1", settings: {} } as never, name: "Penny", at: 0, unread: 0, pinned: false, muted: false, sectionId: null }, {}, { meId: "me", agents: [], members: [], approvals: {} });

  it("says so, quietly", () => expect(line("claude-code")).toMatchObject({ text: "Can't be reached", quiet: true }));
  it("isn't said of an agent that joins from outside, which has no computer to be off", () => expect(line("custom").text).not.toBe("Can't be reached"));
});
