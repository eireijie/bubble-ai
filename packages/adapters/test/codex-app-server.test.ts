import { afterAll, afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { codex, codexAppServerArgs, codexServerEvent, newServerRunState, parseCodexLine, withoutImages, type AdapterEvent } from "../src/index.ts";
import { fakeProgram } from "./fake-program.ts";

const dir = mkdtempSync(path.join(os.tmpdir(), "wisp-fake-codex-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const FAKE = fakeProgram(dir, "codex", `import ${JSON.stringify(new URL("./fake-codex-app-server.mjs", import.meta.url).href)};\n`);
const text = (events: AdapterEvent[]) => events.filter((e) => e.type === "text").map((e) => (e as { text: string }).text);

afterEach(() => {
  delete process.env.FAKE_CODEX_MODE;
  delete process.env.FAKE_CODEX_ARGS;
});

// C1 of the 2026-11-30 chat test: a Codex reply showed nothing for 8 s, then all at once
describe("Codex through its app server", () => {
  it("streams the reply as it's written, with tools as events and the last message as the reply", { timeout: 60_000 }, async () => {
    const events: AdapterEvent[] = [];
    const res = await { ...codex, binary: FAKE }.run({ prompt: "What's in the picture?", cwd: process.cwd() }, (e) => events.push(e));
    expect(text(events)).toEqual(["Looking ", "now.", "\n\nA red ", "triangle ", "on yellow."]);
    expect(res).toEqual({ finalText: "A red triangle on yellow.", sessionId: "thr_1" });
    expect(events.find((e) => e.type === "session")).toEqual({ type: "session", id: "thr_1" });
    expect(events.filter((e) => e.type === "tool_call").map((e) => (e as { name: string }).name)).toEqual(["wisp.file_view", "shell"]);
    // the picture a tool returned isn't kept as base64 in the message
    expect(JSON.stringify(events)).not.toContain("iVBORw0KGgo");
    expect(events.find((e) => e.type === "usage")).toMatchObject({ inputTokens: 220, cachedInputTokens: 140, outputTokens: 19 });
  });

  describe("when Codex's own settings name a model this account can't use", () => {
    const refused = async (refuses: string, extra: Record<string, unknown> = {}, config = 'model = "gpt-old"\n[x]\nmodel = "no"\n') => {
      const home = await fs.mkdtemp(path.join(os.tmpdir(), "codex-home-"));
      await fs.writeFile(path.join(home, "config.toml"), config);
      process.env.FAKE_CODEX_REFUSES = refuses;
      const env = { CODEX_HOME: home, FAKE_CODEX_REFUSES: refuses, FAKE_CODEX_DEFAULT: "gpt-old" };
      const go = async () => {
        const events: AdapterEvent[] = [];
        const result = await { ...codex, binary: FAKE }.run({ prompt: "hi", cwd: process.cwd(), env, ...extra }, (e) => events.push(e)).then((r) => r.finalText, (e: Error) => e);
        return { result, events, said: events.filter((e) => e.type === "status").map((e) => (e as { text: string }).text), errors: events.filter((e) => e.type === "error").length };
      };
      return { go, end: () => (delete process.env.FAKE_CODEX_REFUSES, fs.rm(home, { recursive: true, force: true })) };
    };
    it("uses the best one it can, says so once, and goes straight to it next time", async () => {
      const t = await refused("gpt-old,gpt-b");
      expect(await t.go()).toMatchObject({ result: "A red triangle on yellow.", said: ["This account can't use gpt-old. Using GPT-A."], errors: 0 });
      expect(await t.go()).toMatchObject({ result: "A red triangle on yellow.", said: [], errors: 0 });
      await t.end();
    }, 60_000);
    it("never swaps a model a person picked, or another service's", async () => {
      const picked = await refused("gpt-mine", { model: "gpt-mine" });
      expect((await picked.go()).result).toMatchObject({ message: expect.stringContaining("gpt-mine") });
      await picked.end();
      const other = await refused("gpt-old", {}, 'model = "gpt-old"\nmodel_provider = "mine"\n');
      expect((await other.go()).result).toBeInstanceOf(Error);
      await other.end();
    }, 60_000);
    it("says so when none of them work", async () => {
      const t = await refused("gpt-old,gpt-a,gpt-b,gpt-c");
      const r = await t.go();
      expect(r.result).toMatchObject({ message: expect.stringContaining("gpt-old") });
      expect(r).toMatchObject({ said: [], errors: 1 });
      await t.end();
    }, 60_000);
  });

  it("falls back to codex exec when this Codex has no app server", async () => {
    process.env.FAKE_CODEX_MODE = "no-server";
    // the fake says which subcommand it was given and exits: exec was tried once the app server wasn't there
    await expect({ ...codex, binary: FAKE }.run({ prompt: "hi", cwd: process.cwd() }, () => {})).rejects.toThrow(/unrecognized subcommand 'exec'/);
  }, 60_000);

  it("runs with exec's config: sandbox, model, instructions as overrides, and never asks for approval", () => {
    const args = codexAppServerArgs({ prompt: "hi", cwd: "/w", model: "gpt-6.1-sol", access: "read-only", system: "Be brief." });
    expect(args[0]).toBe("app-server");
    expect(args).not.toContain("--json");
    expect(args).not.toContain("-m");
    expect(args).not.toContain("-");
    const pairs = args.filter((_, i) => args[i - 1] === "-c");
    expect(pairs).toEqual(expect.arrayContaining([`sandbox_mode="read-only"`, `model="gpt-6.1-sol"`, `developer_instructions="Be brief."`, `approval_policy="never"`]));
  });

  it("hands over a project's own instructions when its Codex settings don't count", async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "codex-project-")));
    const saved = path.join(dir, "started.json");
    await fs.mkdir(path.join(dir, "repo", ".codex"), { recursive: true });
    await fs.mkdir(path.join(dir, "repo", ".git"));
    await fs.writeFile(path.join(dir, "repo", "AGENTS.md"), "Use tabs.");
    const told = async (extra: object) => {
      await { ...codex, binary: FAKE }.run({ prompt: "hi", cwd: path.join(dir, "repo"), system: "Be brief.", env: { FAKE_CODEX_SAVE: saved }, ...extra }, () => {});
      return JSON.parse(await fs.readFile(saved, "utf8")).developerInstructions;
    };
    // what a thread is started with replaces the flag's, so both are in it
    for (const extra of [{ access: "edit" }, { access: "edit", sessionId: "thr_1" }]) expect(await told(extra)).toMatch(/^Be brief\.\n\n# AGENTS\.md instructions for .*\n\nUse tabs\.$/);
    expect(await told({ access: "full" })).toBe("Be brief.");
    await fs.rm(dir, { recursive: true, force: true });
  }, 60_000);

  it("keeps the agent's own Codex mode and settings", () => {
    const args = codexAppServerArgs({ prompt: "hi", cwd: "/w", access: "full", mode: "read-only", harnessSettings: { web_search: "live", hide_agent_reasoning: true } });
    const pairs = args.filter((_, i) => args[i - 1] === "-c");
    expect(pairs).toEqual(expect.arrayContaining([`sandbox_mode="read-only"`, `web_search="live"`, "hide_agent_reasoning=true"]));
  });

  it("a message that arrives whole (no deltas) still shows, on its own paragraph", () => {
    const st = newServerRunState();
    const out = [
      ...codexServerEvent({ method: "item/agentMessage/delta", params: { itemId: "a", delta: "First." } }, st),
      ...codexServerEvent({ method: "item/completed", params: { item: { type: "agentMessage", id: "a", text: "First." } } }, st),
      ...codexServerEvent({ method: "item/completed", params: { item: { type: "agentMessage", id: "b", text: "Second." } } }, st),
      ...codexServerEvent({ method: "turn/completed", params: { turn: { status: "completed" } } }, st),
    ];
    expect(text(out)).toEqual(["First.", "\n\nSecond."]);
    expect(st.finalText).toBe("Second.");
    expect(st.done).toBe(true);
  });

  it("a failed turn says why", () => {
    const st = newServerRunState();
    const out = codexServerEvent({ method: "turn/completed", params: { turn: { status: "failed", error: { message: "usage limit reached" } } } }, st);
    expect(out).toEqual([{ type: "error", message: "usage limit reached" }]);
  });
});

describe("pictures in tool results", () => {
  it("are left out of what's kept, in exec output too", () => {
    const result = { content: [{ type: "text", text: "a photo" }, { type: "image", data: "AAAA".repeat(1000), mimeType: "image/png" }] };
    expect(withoutImages(result)).toEqual({ content: [{ type: "text", text: "a photo" }, { type: "text", text: "[image]" }] });
    const [e] = parseCodexLine({ type: "item.completed", item: { type: "mcp_tool_call", server: "wisp", tool: "file_view", result } });
    expect(JSON.stringify(e)).not.toContain("AAAA");
  });
});
