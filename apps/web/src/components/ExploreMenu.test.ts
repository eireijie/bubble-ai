import { describe, expect, it, vi } from "vitest";

vi.mock("../api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), uploadFile: vi.fn(), setToken: vi.fn(), getToken: () => null, observeEvents: () => () => {} }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
const { exploreGroups, exploreResults } = await import("./ExploreMenu.tsx");
const { chatPreviewLine } = await import("./ChatList.tsx");

const labels = (o: Parameters<typeof exploreGroups>[0]) => exploreGroups(o).map((g) => g.map((r) => `${r.label}${r.hint ? ` (${r.hint})` : ""}`));

describe("Explore", () => {
  it("lists every place in the board's groups, with real counts", () => {
    expect(labels({ guest: false, working: 2, computersOn: 2 })).toEqual([
      ["Working now (2)", "Tasks"],
      ["Vault (Notes, files, passwords)", "Computers (2 on)"],
      ["Skills and apps", "Community mods", "Terminals", "Settings"],
    ]);
  });

  it("leaves out a count of nothing, and what a guest may not open", () => {
    expect(labels({ guest: false, working: 0, computersOn: 0 })[0]).toEqual(["Working now", "Tasks"]);
    expect(labels({ guest: true, working: 2, computersOn: 2 })).toEqual([["Vault (Notes, files)"], ["Skills and apps", "Settings"]]);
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
