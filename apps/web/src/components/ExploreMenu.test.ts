import { describe, expect, it, vi } from "vitest";

vi.mock("../api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), uploadFile: vi.fn(), setToken: vi.fn(), getToken: () => null, observeEvents: () => () => {} }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
const { exploreGroups, exploreLabel, exploreResults } = await import("./ExploreMenu.tsx");
const { chatPreviewLine } = await import("./ChatList.tsx");

const nothing = { guest: false, needs: 0, working: 0, openTasks: 0, agents: 0, teams: 0, computersOn: 0, setup: 0 };
const labels = (o: Partial<Parameters<typeof exploreGroups>[0]>) => exploreGroups({ ...nothing, ...o }).map((g) => g.map((r) => `${r.label}${r.hint ? ` (${r.hint})` : ""}`));

describe("Explore", () => {
  it("lists every page that isn't a setting, with real counts", () => {
    expect(labels({ needs: 2, working: 3, openTasks: 3, agents: 6, teams: 2, computersOn: 2, plan: "Claude 26% left" })).toEqual([
      ["Needs you (2)", "Working now (3)", "Tasks (3 open)"],
      ["Agents (6)", "Teams (2)"],
      ["Vault (Notes, files, passwords)", "Computers (2 on)"],
      ["Skills and apps", "Community mods", "Terminals"],
      ["Usage (Claude 26% left)", "Help"],
    ]);
  });

  it("marks only what waits on you", () => {
    expect(exploreGroups({ ...nothing, needs: 1, working: 1 }).flat().filter((r) => r.waiting).map((r) => r.key)).toEqual(["needs"]);
    expect(exploreGroups(nothing).flat().some((r) => r.waiting)).toBe(false);
    expect([exploreLabel(0), exploreLabel(1), exploreLabel(3)]).toEqual(["Explore", "Explore, 1 needs you", "Explore, 3 need you"]);
  });

  it("leaves out a count of nothing, and what a guest may not open", () => {
    expect(labels({})[0]).toEqual(["Needs you", "Working now", "Tasks"]);
    expect(labels({ guest: true, needs: 2, working: 2, computersOn: 2, agents: 1 })).toEqual([["Agents (1)", "Teams"], ["Vault (Notes, files)"], ["Skills and apps"], ["Help"]]);
  });

  it("has Finish setup only while setup isn't finished", () => {
    expect(labels({ setup: 2 })[0]).toContain("Finish setup (2 left)");
    expect(labels({}).flat().join()).not.toContain("setup");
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
  });
});

describe("an agent that can't be reached", () => {
  const line = (harness: string) =>
    chatPreviewLine({ key: "a:a1", kind: "dm", channel: null, agent: { id: "a1", name: "Penny", harness, status: "offline", nodeId: "n1", settings: {} } as never, name: "Penny", at: 0, unread: 0, pinned: false, muted: false, sectionId: null }, {}, { meId: "me", agents: [], members: [], approvals: {} });

  it("says so, quietly", () => expect(line("claude-code")).toMatchObject({ text: "Can't be reached", quiet: true }));
  it("isn't said of an agent that joins from outside, which has no computer to be off", () => expect(line("custom").text).not.toBe("Can't be reached"));
});
