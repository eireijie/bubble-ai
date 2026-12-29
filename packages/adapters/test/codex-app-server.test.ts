import { afterAll, afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codex, codexAppServerArgs, codexServerEvent, newServerRunState, parseCodexLine, withoutImages, type AdapterEvent } from "../src/index.ts";
import { fakeProgram } from "./fake-program.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-fake-codex-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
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
