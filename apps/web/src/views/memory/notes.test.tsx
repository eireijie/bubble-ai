/** The Vault's notes as drawn: the tree, AGENTS.md at the top, the graph's cards and settings, for each kind of person. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AccessRule } from "@bubble-ai/core";
import { AgentsCard } from "./AgentsCard.tsx";
import { FileTree } from "./FileTree.tsx";
import { GraphSettings, SHOW_ALL, firstWords, usePlaces } from "./NotesGraph.tsx";
import { openInTabs, neighbours } from "./vaultLogic.ts";

const state = vi.hoisted(() => ({ role: "owner" as "owner" | "member" | "guest" }));
vi.mock("../../theme.ts", () => ({ motionReduced: () => true, useMotionReduced: () => true, useAppearance: () => ({ resolvedMode: "dark" }) }));
vi.mock("../../api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), getToken: () => null, observeEvents: () => () => {}, ApiError: Error }));
vi.mock("../../store.ts", () => {
  const now = () => ({
    me: { user: { id: "maya", name: "Maya Fields" }, role: state.role, workspace: { id: "w" } },
    agents: [{ id: "a2", name: "Atlas", handle: "atlas" }, { id: "a1", name: "Scout", handle: "scout" }],
    members: [{ id: "maya", name: "Maya Fields" }, { id: "sam", name: "Sam Baker" }],
    memoryVersion: 0,
  });
  return { useStore: Object.assign((pick: (s: unknown) => unknown) => pick(now()), { getState: now }) };
});
vi.mock("../../components/ui.tsx", () => ({
  cx: (...c: unknown[]) => c.filter(Boolean).join(" "),
  AgentAvatar: ({ agent }: { agent?: { name: string } }) => <i data-agent={agent?.name} />,
  UserAvatar: ({ name }: { name: string }) => <i data-person={name} />,
  agentColor: () => "#9db4c6",
  timeAgo: () => "1m ago",
  Modal: () => null,
  BubbleMark: () => null,
}));
beforeEach(() => (state.role = "owner"));

const note = (path: string, updatedAt = 1) => ({ path, title: path.split("/").pop()!.replace(/\.md$/, ""), tags: [], links: [], updatedAt });
const notes = [note("shared/AGENTS.md"), note("shared/Suppliers/Hollis Mill.md", 5), note("shared/Opening hours.md", 9), note("people/maya/Alarm.md"), note("people/sam/Plan.md"), note("agents/a1/SOUL.md"), note("agents/a1/skills/memory/SKILL.md"), note("teams/web/README.md"), note("Ideas/Cake.md")];
const acts = { onOpen: () => {}, onAgent: () => {}, onNew: () => {}, onNewFolder: () => {}, onMove: () => {}, onRename: () => {}, onMoveDialog: () => {}, onDelete: () => {}, onShare: () => {}, onRenameFolder: () => {}, onDeleteFolder: () => {} };
const tree = (over: Partial<Parameters<typeof FileTree>[0]> = {}) => renderToStaticMarkup(<FileTree notes={notes} active={null} reveal={null} sort="name" actions={acts} {...over} />);
const at = (html: string, words: string[]) => words.map((w) => html.indexOf(`>${w}<`));

describe("the tree", () => {
  it("is one list: Shared, Only you, each agent by name, then everyone else's", () => {
    const html = tree();
    const order = at(html, ["Shared", "Only you", "Atlas", "Scout", "Sam Baker", "Teams", "Ideas"]);
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Shared starts open: folders first, then whole file names
    expect([...at(html, ["Suppliers", "AGENTS.md", "Opening hours.md"])].sort((a, b) => a - b)).toEqual(at(html, ["Suppliers", "AGENTS.md", "Opening hours.md"]));
    expect(html).not.toContain(">Hollis Mill.md<");
  });

  it("counts each place's notes, and lists an agent with none yet", () => {
    const html = tree();
    const count = (name: string) => html.slice(html.indexOf(`>${name}<`)).match(/vault-n">(\d+)</)![1];
    expect([count("Shared"), count("Only you"), count("Atlas"), count("Scout")]).toEqual(["3", "1", "0", "2"]);
  });

  it("marks the open note, and the agent whose view is on", () => {
    expect(tree({ active: "shared/Opening hours.md" })).toMatch(/aria-current="page"[^>]*class="vault-row is-sub is-on"/);
    expect(tree({ agent: "a1" })).toMatch(/aria-pressed="true"[^>]*is-on/);
  });

  it("puts the newest first when asked", () => {
    const html = tree({ sort: "new" });
    expect(html.indexOf(">Opening hours.md<")).toBeLessThan(html.indexOf(">AGENTS.md<"));
  });

  it("shows a guest only the places they were given notes in", () => {
    state.role = "guest";
    const html = tree({ notes: notes.filter((n) => n.path.startsWith("shared/")), readOnly: true });
    expect(html).toContain(">Shared<");
    for (const none of ["Only you", "Atlas", "Scout"]) expect(html).not.toContain(`>${none}<`);
    expect(html).not.toContain('draggable="true"');
  });
});

describe("AGENTS.md at the top", () => {
  const all: AccessRule = { id: "r", path: "shared/AGENTS.md", subject: { kind: "all_agents" }, level: "edit", startup: true };
  const card = (rules: AccessRule[], has = true) => renderToStaticMarkup(<AgentsCard notes={has ? notes : []} rules={rules} onEdit={() => {}} onOpen={() => {}} refresh={() => {}} />);

  it("says it's for every agent only when every agent really starts with it", () => {
    expect(card([all])).toContain("For every agent");
    expect(card([])).toContain("Not on yet");
    expect(card([], false)).toContain("Not written yet");
    expect(card([])).toContain('aria-label="Edit AGENTS.md"');
  });

  it("tells a member who can't turn it on who can", () => {
    state.role = "member";
    expect(card([])).toContain("An owner turns it on");
    expect(card([all])).toContain("For every agent");
  });

  it("lets a guest read it, and shows them nothing when it isn't there", () => {
    state.role = "guest";
    expect(card([all])).toContain('aria-label="Open AGENTS.md"');
    expect(card([all])).not.toContain("Edit");
    expect(card([all], false)).toBe("");
  });
});

describe("the graph's places", () => {
  const places = (list: { path: string }[]) => {
    let out: ReturnType<typeof usePlaces> = [];
    const Probe = () => ((out = usePlaces(list)), null);
    renderToStaticMarkup(<Probe />);
    return out;
  };

  it("are Shared, you, each agent, then whoever else's notes you can see", () => {
    expect(places(notes).map((p) => p.name)).toEqual(["Shared", "You", "Atlas", "Scout", "Ideas", "Sam Baker", "web"]);
    expect(places([]).map((p) => p.name)).toEqual(["Shared", "You", "Atlas", "Scout"]);
    expect(places([{ path: "agents/gone/x.md" }, { path: "agents/gone2/y.md" }, { path: "Loose.md" }]).map((p) => p.name)).toEqual(["Shared", "You", "Atlas", "Scout", "Other notes", "Removed agents"]);
  });

  it("take their colours from the app and from each agent's own look", () => {
    const by = Object.fromEntries(places(notes).map((p) => [p.name, p.color]));
    expect(by.Shared).toContain("var(--");
    expect(by.Scout).toContain("#9db4c6");
  });

  it("can each be left out in the settings", () => {
    const html = renderToStaticMarkup(<GraphSettings places={places(notes)} shows={{ ...SHOW_ALL, hidden: ["agents/a1"] }} onShows={() => {}} around={null} onAll={() => {}} onClose={() => {}} />);
    expect(html).toMatch(/aria-checked="false" aria-label="Scout"/);
    expect(html).toMatch(/aria-checked="true" aria-label="Atlas"/);
    expect(html).toMatch(/aria-checked="false" aria-label="Notes not written yet"/);
    // what can't be used says why
    expect(html).toContain("Pick a note first");
  });
});

describe("the small things", () => {
  it("shows a note's first words, plain", () => {
    expect(firstWords("---\ntype: x\n---\n# Hollis Mill\n\nFlour, **delivered** Mondays. See [[Suppliers|the list]].\n", "Hollis Mill")).toBe("Flour, delivered Mondays. See the list.");
    expect(firstWords("# Empty\n", "Empty")).toBe("");
    expect(firstWords("word ".repeat(400), "x").length).toBeLessThanOrEqual(240);
  });

  it("finds what's around a note, a step at a time", () => {
    const links = [{ source: "a", target: "b" }, { source: "c", target: "b" }, { source: "c", target: "d" }];
    expect([...neighbours(links, "a")].sort()).toEqual(["a", "b"]);
    expect([...neighbours(links, "a", 2)].sort()).toEqual(["a", "b", "c"]);
  });

  it("opens a note in a tab of its own when asked", () => {
    expect(openInTabs({ list: ["a"], active: 0 }, "b", true)).toEqual({ list: ["a", "b"], active: 1 });
    expect(openInTabs({ list: ["a"], active: 0 }, "b")).toEqual({ list: ["b"], active: 0 });
  });
});
