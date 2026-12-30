import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api.ts";
import { useStore } from "./store.ts";
import { connectionModels, forgetConnectionModels, harnessSwitch, latestModels, meantModel, modelGroups, modelSections } from "./models.ts";

vi.mock("./api.ts", () => ({ api: vi.fn() }));
vi.mock("./notifications.ts", () => ({ notifyOn: vi.fn() }));
vi.mock("./components/ui.tsx", () => ({ agentColor: () => "" }));
vi.mock("./orgs.ts", () => ({ listOrgs: async () => [] }));

const opus = { id: "claude-opus-5-5", label: "Opus 5.5", efforts: ["low", "medium", "high", "max"] };
const agent = (model: string | null, effort: string | null, connectionId: string | null = "mc1") => ({ model, settings: { effort, connectionId } });

describe("harnessSwitch", () => {
  it("keeps model and effort when the new harness runs them on the connection", () => {
    expect(harnessSwitch("hermes", agent(opus.id, "high"), true, { models: [opus], efforts: ["low", "high"] })).toEqual({ harness: "hermes" });
  });

  it("drops a model the new harness doesn't list for the connection, and an effort it lacks", () => {
    expect(harnessSwitch("hermes", agent("gpt-6", "xhigh"), true, { models: [opus], efforts: ["low", "high"] })).toEqual({ harness: "hermes", model: null, settings: { effort: null } });
  });

  it("drops an effort the kept model doesn't offer (Codex's xhigh into Claude Code)", () => {
    expect(harnessSwitch("claude-code", agent(opus.id, "xhigh"), true, { models: [opus], efforts: ["xhigh"] })).toEqual({ harness: "claude-code", settings: { effort: null } });
  });

  it("checks the default model's effort against the harness's levels", () => {
    expect(harnessSwitch("claude-code", agent(null, "xhigh"), true, { models: [opus], efforts: ["low", "high"] })).toEqual({ harness: "claude-code", settings: { effort: null } });
    expect(harnessSwitch("claude-code", agent(null, "high"), true, { models: [opus], efforts: ["low", "high"] })).toEqual({ harness: "claude-code" });
  });

  it("goes back to the computer's own sign-in when the harness can't use the connection", () => {
    expect(harnessSwitch("codex", agent(opus.id, "high"), false, null)).toEqual({ harness: "codex", model: null, settings: { effort: null, connectionId: null } });
    expect(harnessSwitch("codex", agent("sonnet", "high", null), false, null)).toEqual({ harness: "codex", model: null, settings: { effort: null } });
  });
});

describe("connectionModels", () => {
  beforeEach(() => {
    forgetConnectionModels();
    vi.mocked(api).mockReset();
  });

  it("caches a list", async () => {
    vi.mocked(api).mockResolvedValue({ models: [opus], efforts: [] });
    await connectionModels("mc1", "hermes");
    await connectionModels("mc1", "hermes");
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("doesn't keep an empty list", async () => {
    vi.mocked(api).mockResolvedValueOnce({ models: [] }).mockResolvedValueOnce({ models: [opus] });
    expect(await connectionModels("mc1", "hermes")).toEqual([]);
    expect(await connectionModels("mc1", "hermes")).toEqual([opus]);
  });

  it("asks again when connections change", async () => {
    vi.mocked(api).mockResolvedValue({ models: [opus] });
    await connectionModels("mc1", "hermes");
    useStore.setState((s) => ({ modelsVersion: s.modelsVersion + 1 }));
    await connectionModels("mc1", "hermes");
    expect(api).toHaveBeenCalledTimes(2);
  });
});

describe("latestModels", () => {
  const ids = (list: string[]) => latestModels(list.map((id) => ({ id }))).map((m) => m.id);
  it("keeps the newest of each line, and nothing from an older generation", () => {
    expect(ids(["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5"])).toEqual(["gpt-6.1-sol", "gpt-6-astra", "gpt-6-luna"]);
  });
  it("reads versions split by dashes, and ignores release dates", () => {
    expect(ids(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2", "claude-opus-5-1", "claude-sonnet-4-5-20250929"])).toEqual(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"]);
  });
  it("keeps models with no version, and each maker on its own", () => {
    expect(ids(["llama3.2", "llama3.1", "qwen2.5:1.5b", "my-model", "gemini-3.1-pro", "gemini-3-flash"])).toEqual(["llama3.2", "qwen2.5:1.5b", "my-model", "gemini-3.1-pro", "gemini-3-flash"]);
  });
});

describe("the model menu's blocks", () => {
  const blocks = (list: { id: string; label?: string }[]) => modelGroups(list).map((g) => g.models.map((m) => m.id));
  // as Claude Code reports them: the newest of a line by its short name, older ones in full
  const claude = [
    { id: "fable", label: "Fable 5.2" }, { id: "claude-fable-5-1", label: "Fable 5.1" }, { id: "claude-fable-5", label: "Fable 5" },
    { id: "opus", label: "Opus 5.6" }, { id: "claude-opus-4-8", label: "Opus 4.8" }, { id: "claude-opus-5-5", label: "Opus 5.5" },
    { id: "sonnet", label: "Sonnet 5.6" }, { id: "claude-sonnet-5", label: "Sonnet 5" },
    { id: "haiku", label: "Haiku 5.5" }, { id: "claude-haiku-4-5", label: "Haiku 4.5" },
  ];

  it("puts a block per line, newest first, with the short names among their line", () => {
    expect(blocks(claude)).toEqual([
      ["fable", "claude-fable-5-1", "claude-fable-5"],
      ["opus", "claude-opus-5-5", "claude-opus-4-8"],
      ["sonnet", "claude-sonnet-5"],
      ["haiku", "claude-haiku-4-5"],
    ]);
    expect(modelGroups(claude).every((g) => g.lead)).toBe(true);
    // four short names and nothing else: still a block each
    expect(blocks([{ id: "fable", label: "Fable" }, { id: "opus", label: "Opus" }, { id: "sonnet", label: "Sonnet" }, { id: "haiku", label: "Haiku" }])).toHaveLength(4);
  });

  it("groups GPT names by their line", () => {
    expect(blocks(["gpt-6-sol", "gpt-6.1-sol", "gpt-6-luna", "gpt-5.6-luna", "gpt-5.5"].map((id) => ({ id })))).toEqual([["gpt-6.1-sol", "gpt-6-sol"], ["gpt-6-luna", "gpt-5.6-luna"], ["gpt-5.5"]]);
  });

  it("doesn't rule off every one of dozens of provider/model names, and loses none", () => {
    const list = [
      ...["alpha", "bravo", "cedar", "delta", "ember", "fjord", "grove", "harbor"].map((n) => ({ id: `openrouter/acme/${n}` })),
      ...["anthropic/claude-opus-5.5", "anthropic/claude-opus-5", "meta-llama/llama-3.3-70b-instruct", "qwen/qwen3-235b"].map((id) => ({ id })),
    ];
    const groups = modelGroups(list);
    expect(groups.flatMap((g) => g.models)).toHaveLength(list.length);
    expect(groups.length).toBeLessThan(6);
    expect(groups[0]).toMatchObject({ lead: false });
    expect(blocks(list)).toContainEqual(["anthropic/claude-opus-5.5", "anthropic/claude-opus-5"]);
  });

  it("reads Hermes's names, where every id starts with whose it is", () => {
    const list = ["claude-opus-5-5", "claude-opus-5-6", "claude-haiku-5-5"].map((m) => ({ id: `anthropic:${m}`, label: `Anthropic · ${m}` })).concat(["gpt-6-sol", "gpt-6-sol-900k", "gpt-6.2-sol", "gpt-6.2-sol-900k"].map((m) => ({ id: `openai-codex:${m}`, label: `ChatGPT or Codex Subscription · ${m}` })));
    // newest first; the bigger window of a model comes after it, and never leads
    expect(blocks(list).map((b) => b[0])).toEqual(["anthropic:claude-opus-5-6", "anthropic:claude-haiku-5-5", "openai-codex:gpt-6.2-sol"]);
    expect(latestModels(list).map((m) => m.id)).toEqual(["anthropic:claude-opus-5-6", "anthropic:claude-haiku-5-5", "openai-codex:gpt-6.2-sol"]);
  });

  it("has a section for each maker, and names it only when there's more than one", () => {
    const names = (list: { id: string; label?: string }[]) => modelSections(list).map((s) => [s.name, s.newest.map((m) => m.id)]);
    expect(names(claude)).toEqual([[null, ["fable", "opus", "sonnet", "haiku"]]]);
    expect(names(["gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna", "gpt-5.5"].map((id) => ({ id })))).toEqual([[null, ["gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-luna"]]]);
    // dozens of makers: a few of the first ones', all of them in the whole list
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `maker-${String.fromCharCode(97 + (i % 12))}/model-${i}` }));
    const sections = modelSections(many);
    expect(sections).toHaveLength(12);
    expect(sections.flatMap((s) => s.newest).length).toBeLessThanOrEqual(12);
    expect(sections.flatMap((s) => s.models)).toHaveLength(60);
  });

  it("reads a short name on a connection that lists full versions only", () => {
    const list = [{ id: "claude-opus-5-5", label: "Claude Opus 5.5" }, { id: "claude-opus-5-6", label: "Claude Opus 5.6" }];
    expect(meantModel("claude-code", list, "opus")).toBe("claude-opus-5-6");
    expect(meantModel("claude-code", claude, "opus")).toBe("opus");
    expect(meantModel("codex", list, "opus")).toBe("opus");
  });
});
