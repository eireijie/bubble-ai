import { describe, expect, it, vi } from "vitest";
import type { Agent, HarnessCatalog } from "@bubble-ai/core";

vi.mock("./theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
import { CLAUDE_MODES } from "../../../packages/adapters/src/claude-code.ts";
import { PAGES, PROFILE_TABS, TAB_ROUTE, agentPlace, depthOf, distinct, effortWord, fastWords, heldBy, modeBlock, modeValue, modelList, modelValue, modelWords, offered, pageIn, permissionWord } from "./agentPages.ts";
import { AGENT_TABS } from "./router.ts";
import type { DeviceInfo } from "./devices.ts";

const agent = (more: Partial<Agent> = {}) => ({ id: "a1", name: "Scout", handle: "scout", harness: "claude-code", model: "opus", nodeId: "mac", computerId: null, settings: {}, ...more }) as Agent;
const claude: HarnessCatalog = {
  harness: "claude-code",
  version: "2",
  efforts: ["low", "medium", "high", "xhigh", "max"],
  models: [{ id: "opus", label: "Opus", description: "Deep reasoning for complex, multi-step tasks.", fast: { description: "Faster output, higher usage" } }, { id: "haiku", label: "Haiku" }],
  modes: CLAUDE_MODES,
  defaultMode: "acceptEdits",
};
const codex: HarnessCatalog = { harness: "codex", version: "1", efforts: ["low", "medium", "high"], defaultEffort: "medium", models: [{ id: "gpt-6-luna", label: "GPT-6-Luna", description: "Fast and affordable.", efforts: ["low", "high", "ultra"], defaultEffort: "high" }] };
const info = (catalog: HarnessCatalog | null, models: { id: string; label: string }[] | null = null) => ({ catalog, models });
const mac = { id: "mac", name: "MacBook Air", mine: true, online: true, capabilities: { fullAccess: false } } as unknown as DeviceInfo;

describe("an agent's profile", () => {
  const tabs = PROFILE_TABS.map(([t]) => t);

  it("lands every address on one of the three tabs, or a page inside one", () => {
    expect(PROFILE_TABS.map(([, name]) => name)).toEqual(["Info", "Setup", "Activity"]);
    for (const t of AGENT_TABS) {
      const p = agentPlace(t);
      if (t === "screen") {
        expect(p).toEqual({ at: "screen" });
        continue;
      }
      if (p.at !== "tab") throw new Error(`${t} has no tab`);
      expect(tabs, t).toContain(p.tab);
      if (t in PAGES) expect(p.page, t).toBe(t);
      expect(p.removing, t).toBe(t === "remove");
    }
    // a tab's own address opens that tab, with nothing over it
    for (const t of tabs) expect(agentPlace(TAB_ROUTE[t]), t).toEqual({ at: "tab", tab: t, page: null, removing: false });
    expect(agentPlace(null)).toEqual({ at: "tab", tab: "info", page: null, removing: false });
  });

  it("keeps old links working: they open the tab or page that has what they showed", () => {
    const at = (t: (typeof AGENT_TABS)[number]) => {
      const p = agentPlace(t);
      return p.at === "tab" ? (p.page ?? p.tab) : null;
    };
    expect((["settings", "more", "role", "notifications", "remove"] as const).map(at)).toEqual(["info", "info", "info", "info", "info"]);
    expect((["model", "effort", "harness", "device", "computer", "permissions"] as const).map(at)).toEqual(["setup", "setup", "harness", "computer", "computer", "permissions"]);
    expect((["notes", "memory", "knowledge", "apps", "skills"] as const).map(at)).toEqual(["memory", "memory", "memory", "apps", "apps"]);
    expect((["routines", "watches", "background", "library", "runs", "look"] as const).map(at)).toEqual(["routines", "routines", "routines", "library", "activity", "look"]);
  });

  it("knows how far in each page is, so Back goes one step out", () => {
    const depth = (t: (typeof AGENT_TABS)[number]) => depthOf(agentPlace(t));
    expect((["overview", "model", "runs"] as const).map(depth)).toEqual([0, 0, 0]);
    expect((["look", "harness", "device", "library"] as const).map(depth)).toEqual([1, 1, 1, 1]);
    expect((["voice", "wallpaper", "app"] as const).map(depth)).toEqual([2, 2, 2]);
    expect(agentPlace("voice")).toMatchObject({ tab: "info", page: "voice" });
    expect(agentPlace("app")).toMatchObject({ tab: "setup", page: "app" });
    expect([pageIn("voice"), pageIn("app"), pageIn("library")]).toEqual(["look", "harness", "activity"]);
  });
});

describe("what its app offers", () => {
  it("shows the levels of the model it runs, and nothing before the app has said", () => {
    expect(offered(info(claude), "opus").efforts.map(effortWord)).toEqual(["Low", "Medium", "High", "Extra", "Max"]);
    // a model's own levels win; the device's own default only when the model has it
    expect(offered(info(codex), "gpt-6-luna")).toMatchObject({ efforts: ["low", "high", "ultra"], effort: "high" });
    expect(offered(info(codex), null)).toMatchObject({ efforts: ["low", "medium", "high"], effort: "medium" });
    // Claude Code doesn't say its default level, so none is claimed
    expect(offered(info(claude), "opus").effort).toBeNull();
    expect(offered(info(null), "opus")).toEqual({ model: undefined, efforts: [], effort: null });
    expect(offered(null, "opus").efforts).toEqual([]);
  });

  it("names the model it runs, or says Automatic", () => {
    expect(modelValue(agent(), info(claude))).toBe("Opus");
    expect(modelValue(agent({ model: null }), info({ ...claude, defaultModel: "haiku" }))).toBe("Haiku");
    expect(modelValue(agent({ model: null, harness: "codex" }), info(codex))).toBe("Automatic");
    expect(modelValue(agent({ model: "claude-sonnet-5-5" }), info(null))).toBe("Sonnet 5.5");
    expect(modelValue(agent({ harness: "grok", model: null }), null)).toBe("Set in Grok");
  });

  it("offers the connection's models when it runs on one, with the app's fast tier", () => {
    const list = modelList(info(claude, [{ id: "opus", label: "Opus" }, { id: "other", label: "Other" }]));
    expect(list.map((m) => [m.id, !!m.fast])).toEqual([["opus", true], ["other", false]]);
  });

  it("says each model in a few words, the app's own where it has them", () => {
    expect(modelWords("claude-code", claude.models[0]!)).toBe("Deep reasoning");
    expect(modelWords("codex", codex.models[0]!)).toBe("Fast and affordable");
    expect(modelWords("codex", { id: "x" })).toBe("");
    expect(fastWords({ description: "Faster output, higher usage" })).toBe("Quicker answers, more usage");
    expect(fastWords({ description: "1.5x speed" })).toBe("1.5x speed");
  });
});

describe("permissions", () => {
  it("shows the mode by the app's own name", () => {
    expect(modeValue(agent({ settings: { mode: "auto" } }), claude)).toBe("Auto");
    expect(modeValue(agent(), claude)).toBe("Accept edits");
    expect(modeValue(agent({ settings: { access: "full" } }), null)).toBe("Full access");
  });

  it("blocks only what the device caps, and says so", () => {
    const why = CLAUDE_MODES.map((m) => modeBlock(m, agent(), mac));
    expect(why).toEqual([null, null, null, null, null, "Full access is off on MacBook Air"]);
    // the device allows it, or its own computer is the walls
    expect(modeBlock({ access: "full" }, agent(), { ...mac, capabilities: { ...mac.capabilities!, fullAccess: true } })).toBeNull();
    expect(modeBlock({ access: "full" }, agent({ computerId: "vm", settings: { runIn: "computer" } }), mac)).toBeNull();
    // a device that hasn't said isn't blamed
    expect(modeBlock({ access: "full" }, agent(), { name: "Old laptop" })).toBeNull();
  });

  it("says on Setup the mode it really runs in, not one its computer hasn't given it", () => {
    const full = agent({ settings: { mode: "bypassPermissions", access: "full" } });
    expect(permissionWord(agent({ settings: { mode: "auto" } }), claude, mac)).toBe("Auto");
    expect(permissionWord(full, claude, mac)).toBe("Accept edits");
    expect(permissionWord(full, claude, { ...mac, capabilities: { ...mac.capabilities!, fullAccess: true } })).toBe("Bypass permissions");
    // an app with no modes of its own
    expect(permissionWord(full, null, mac)).toBe("Can edit files");
  });

  it("knows whose device it runs on, when only they can change it", () => {
    const theirs = { ...mac, mine: false, shared: false, ownerId: "u2", ownerName: "Sam" };
    expect(heldBy(agent(), theirs)).toBe("Sam");
    expect(heldBy(agent(), mac)).toBeNull();
    expect(heldBy(agent(), { ...theirs, shared: true })).toBeNull();
    expect(heldBy(agent({ computerId: "vm", settings: { runIn: "computer" } }), theirs)).toBeNull();
  });
});

it("tells rows that look alike from ones that don't", () => {
  expect(distinct([1, 2, 2])).toBe(false);
  expect(distinct([1, 2])).toBe(true);
});
