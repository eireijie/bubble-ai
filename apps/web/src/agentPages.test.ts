import { describe, expect, it, vi } from "vitest";
import type { Agent, HarnessCatalog } from "@bubble-ai/core";

vi.mock("./theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
import { CLAUDE_MODES } from "../../../packages/adapters/src/claude-code.ts";
import { PAGE_TITLE, SECTIONS, agentPlace, distinct, effortWord, fastWords, heldBy, modeBlock, modeValue, modelList, modelValue, modelWords, offered, watchingCount } from "./agentPages.ts";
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

describe("an agent's pages", () => {
  it("lands every old address in one of the seven places, on a page with a name", () => {
    const at = Object.fromEntries(AGENT_TABS.map((t) => [t, agentPlace(t)]));
    for (const t of AGENT_TABS) {
      const p = at[t]!;
      if (t === "overview") expect(p.at).toBe("profile");
      else if (t === "screen") expect(p.at).toBe("screen");
      else if (t === "more" || t === "remove") expect(p).toEqual({ at: "list", removing: t === "remove" });
      else {
        if (p.at !== "settings") throw new Error(`${t} has no place`);
        if (p.section) expect(SECTIONS).toContain(p.section);
        if (p.page && p.page !== "app") expect(PAGE_TITLE[p.page], t).toBeTruthy();
        // a page off the "…" by its name is still a page
        if (!p.section) expect(p.page, t).toBeTruthy();
      }
    }
    expect(at.effort).toEqual({ at: "settings", section: "model", page: null });
    expect(at.role).toEqual({ at: "settings", section: "settings", page: null });
    expect(at.device).toEqual({ at: "settings", section: "computer", page: null });
    expect(at.background).toEqual({ at: "settings", section: "notifications", page: null });
    expect(at.memory).toEqual({ at: "settings", section: "knowledge", page: "notes" });
    expect(at.skills).toEqual({ at: "settings", section: "knowledge", page: "apps" });
    expect(at.runs).toEqual({ at: "settings", section: null, page: "runs" });
    // Routines isn't added here: its address opens Knowledge
    expect(agentPlace("routines", ["routines"])).toEqual({ at: "settings", section: "knowledge", page: null });
    expect(agentPlace(null)).toEqual({ at: "profile" });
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

  it("knows whose device it runs on, when only they can change it", () => {
    const theirs = { ...mac, mine: false, shared: false, ownerId: "u2", ownerName: "Sam" };
    expect(heldBy(agent(), theirs)).toBe("Sam");
    expect(heldBy(agent(), mac)).toBeNull();
    expect(heldBy(agent(), { ...theirs, shared: true })).toBeNull();
    expect(heldBy(agent({ computerId: "vm", settings: { runIn: "computer" } }), theirs)).toBeNull();
  });
});

it("counts the apps it watches once each, and says nothing for none", () => {
  const w = (app: string, paused = false) => ({ app, paused }) as never;
  expect(watchingCount({ watching: [w("Gmail"), w("Gmail"), w("Slack"), w("Old", true)] } as never)).toBe("2 apps");
  expect(watchingCount({ watching: [w("Gmail")] } as never)).toBe("1 app");
  expect(watchingCount({ watching: [] } as never)).toBeUndefined();
  expect(watchingCount(null)).toBeUndefined();
  expect(distinct([1, 2, 2])).toBe(false);
});
