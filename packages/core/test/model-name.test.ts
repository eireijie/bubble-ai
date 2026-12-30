import { describe, expect, it } from "vitest";
import { bareModel, modelMaker, modelNames, shortModel } from "../src/model-name.ts";

/** A real Hermes list (2026-12-28), as it reported it. */
const claude = ["fable-5-2", "fable-5-1", "fable-5", "opus-5-6", "opus-5-5", "opus-5", "sonnet-5-6", "sonnet-5-5", "sonnet-5", "haiku-5-5", "opus-4-8", "opus-4-7", "opus-4-6", "sonnet-4-6", "opus-4-5-20251101", "sonnet-4-5-20250929", "opus-4-20250514", "sonnet-4-20250514", "haiku-4-5-20251001"];
const gpt = ["6.3-astra", "6.2-astra", "6.2-sol", "6.1-terra", "6.1-sol", "6-astra", "6-sol", "6-luna", "5.6-luna"].flatMap((m) => [m, `${m}-900k`]);
export const hermes = [
  { id: "moa:default", label: "Mixture of Agents · default" },
  ...claude.map((m) => ({ id: `anthropic:claude-${m}`, label: `Anthropic · claude-${m}` })),
  ...gpt.map((m) => ({ id: `openai-codex:gpt-${m}`, label: `ChatGPT or Codex Subscription · gpt-${m}` })),
];

describe("a model's short name", () => {
  it("is the same however an app writes it", () => {
    for (const said of ["Anthropic · claude-opus-5-5", "anthropic:claude-opus-5-5", "anthropic/claude-opus-5.5", "openrouter:anthropic/claude-opus-5.5", "Anthropic: Claude Opus 5.5", "Claude Opus 5.5", "claude-opus-5-5-20260301", "us.anthropic.claude-opus-5-5-v1:0", "Opus 5.5"]) expect(shortModel(said), said).toBe("Opus 5.5");
    for (const said of ["ChatGPT or Codex Subscription · gpt-6.1-sol", "openai-codex:gpt-6.1-sol", "GPT-6.1-Sol", "GPT-6.1 Sol", "gpt-6.1-sol"]) expect(shortModel(said), said).toBe("GPT-6.1 Sol");
  });

  it("fits every model of a real Hermes list, each by a name of its own", () => {
    const names = [...modelNames(hermes).values()];
    expect(names.slice(0, 6)).toEqual(["Mixture of Agents", "Fable 5.2", "Fable 5.1", "Fable 5", "Opus 5.6", "Opus 5.5"]);
    expect(names).toContain("Sonnet 4.5");
    expect(names).toContain("GPT-6.3 Astra 900K");
    expect(new Set(names).size).toBe(hermes.length);
    expect(Math.max(...names.map((n) => n.length))).toBeLessThanOrEqual(18);
  });

  it("reads other makers' ids", () => {
    const want: Record<string, string> = { "gemini-3.1-pro-preview": "Gemini 3.1 Pro Preview", "deepseek/deepseek-r1:free": "DeepSeek R1 Free", "codellama:13b": "Codellama 13B", "qwen2.5:1.5b": "Qwen2.5 1.5B", "meta-llama/llama-3.3-70b-instruct": "Llama 3.3 70B Instruct", "gpt-oss-120b": "GPT-OSS 120B", "gpt-4o-mini": "GPT-4o Mini", "o4-mini": "o4 Mini", "x-ai/grok-5": "Grok 5", "gpt-5.5-2026-04-23": "GPT-5.5", "custom:ollama:llama3.2:3b": "Llama3.2 3B" };
    for (const [id, name] of Object.entries(want)) expect(shortModel(id), id).toBe(name);
  });

  it("leaves a name that's already in words", () => {
    for (const name of ["Gemini 3 Pro", "My local model", "Kimi K3"]) expect(shortModel(name)).toBe(name);
  });
});

describe("whose a model is", () => {
  it("uses the names Bubble AI has for them", () => {
    expect(hermes.map(modelMaker).filter((m, i, all) => all.indexOf(m) === i)).toEqual(["Mixture of Agents", "Claude", "ChatGPT"]);
    expect(modelMaker({ id: "openrouter/x-ai/grok-5" })).toBe("Grok");
    expect(modelMaker({ id: "claude-opus-5-5", label: "Opus 5.5" })).toBeNull();
    expect(modelMaker({ id: "qwen2.5:1.5b" })).toBeNull();
  });

  it("tells two of the same name apart", () => {
    const two = modelNames([{ id: "anthropic:claude-opus-5-6", label: "Anthropic · claude-opus-5-6" }, { id: "openrouter:anthropic/claude-opus-5.6", label: "OpenRouter · anthropic/claude-opus-5.6" }]);
    expect([...two.values()]).toEqual(["Opus 5.6 (Claude)", "Opus 5.6 (OpenRouter)"]);
    expect([...modelNames([{ id: "claude-opus-4-5" }, { id: "claude-opus-4-5-20251101" }]).values()]).toEqual(["claude-opus-4-5", "claude-opus-4-5-20251101"]);
  });

  it("finds the id without it", () => {
    expect(bareModel("openai-codex:gpt-6-luna")).toBe("gpt-6-luna");
    expect(bareModel("claude-opus-5-5")).toBe("claude-opus-5-5");
  });
});
