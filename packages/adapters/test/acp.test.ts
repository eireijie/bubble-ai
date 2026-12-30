import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { acpAdapter, acpModels, deviceAdapters, parseAcpUpdate, permissionOutcome, type AdapterEvent } from "../src/index.ts";

const FAKE = fileURLToPath(new URL("./fake-acp-agent.mjs", import.meta.url));

function setup(mode?: string, id = "fake") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-acp-test-"));
  const logFile = path.join(dir, "log.jsonl");
  const adapter = acpAdapter({ id, label: "Fake", binary: process.execPath, args: [FAKE] });
  const env = { FAKE_ACP_LOG: logFile, ...(mode ? { FAKE_ACP_MODE: mode } : {}) };
  const received = () =>
    fs.existsSync(logFile)
      ? fs
          .readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
  return { dir, adapter, env, received };
}

const mcp = { command: "node", args: ["bubble-ai-mcp.mjs"], env: { BUBBLE_URL: "http://hub", BUBBLE_TOKEN: "t", BUBBLE_AGENT: "a1" } };

describe("ACP adapter", () => {
  it("runs a prompt: starts a session with Bubble AI's tools, streams tool calls and text, answers permissions", async () => {
    const { dir, adapter, env, received } = setup();
    const events: AdapterEvent[] = [];
    const res = await adapter.run({ prompt: "hi there", cwd: dir, env, mcp, model: "m2", access: "full" }, (e) => events.push(e));
    expect(res).toEqual({ finalText: "Hello world (8 chars)", sessionId: "sess-1" });
    expect(events).toContainEqual({ type: "session", id: "sess-1" });
    expect(events).toContainEqual({ type: "tool_call", name: "wisp.memory_search", input: { query: "launch" } });
    expect(events).toContainEqual({ type: "tool_result", name: "wisp.memory_search", output: "found 2 notes" });
    expect(events).toContainEqual({ type: "tool_result", name: "execute: rm -rf build", output: "removed" });

    const msgs = received();
    const newSession = msgs.find((m) => m.method === "session/new");
    expect(newSession.params.cwd).toBe(dir);
    expect(newSession.params.mcpServers).toEqual([{ name: "wisp", command: "node", args: ["bubble-ai-mcp.mjs"], env: [{ name: "BUBBLE_URL", value: "http://hub" }, { name: "BUBBLE_TOKEN", value: "t" }, { name: "BUBBLE_AGENT", value: "a1" }] }]);
    expect(msgs.find((m) => m.method === "session/set_model").params).toEqual({ sessionId: "sess-1", modelId: "m2" });
    // full access switches the agent to its no-approvals mode
    expect(msgs.find((m) => m.method === "session/set_mode").params).toEqual({ sessionId: "sess-1", modeId: "yolo" });
    expect(msgs.find((m) => m.id !== undefined && !m.method)?.result).toEqual({ outcome: { outcome: "selected", optionId: "yes" } });
  });

  it("resumes a session without replaying its history into the reply", async () => {
    const { dir, adapter, env, received } = setup();
    const res = await adapter.run({ prompt: "again", cwd: dir, env, sessionId: "sess-1", access: "read-only" }, () => {});
    expect(res.finalText).toBe("Hello world (5 chars)");
    expect(res.finalText).not.toContain("OLD HISTORY");
    expect(received().some((m) => m.method === "session/new")).toBe(false);
    // read-only agents don't get to run commands
    expect(received().find((m) => m.id !== undefined && !m.method)?.result).toEqual({ outcome: { outcome: "selected", optionId: "no" } });
  });

  describe("apps connected by a web address", () => {
    const connectors = [
      { name: "keyed", kind: "mcp-http" as const, url: "https://example.com/k/synthetic-k3y/mcp" },
      { name: "notion", kind: "mcp-http" as const, url: "https://mcp.notion.com/mcp", headers: { Authorization: "Bearer synthetic-t0ken-1" } },
      { name: "legacy", kind: "mcp-http" as const, url: "https://example.com/sse" },
    ];
    const given = (msgs: any[]) => msgs.find((m) => m.method === "session/new").params.mcpServers;

    // (one that says it takes them may sign in to them by itself, in a browser, and answer nobody meanwhile: Goose)
    it("reach Hermes, and no other agent, whatever it says it takes", async () => {
      for (const [id, web, names] of [["hermes", "", ["keyed", "notion", "legacy"]], ["goose", "http,sse", []], ["fake", "http", []]] as const) {
        const { dir, adapter, env, received } = setup(undefined, id);
        const argv = path.join(dir, "argv.json");
        await adapter.run({ prompt: "hi", cwd: dir, env: { ...env, FAKE_ACP_WEB: web, FAKE_ACP_ARGV: argv }, mcp, connectors }, () => {});
        expect(given(received()).map((s: any) => s.name), id).toEqual(["wisp", ...names]);
        if (names.length) expect(given(received())[2]).toEqual({ type: "http", name: "notion", url: "https://mcp.notion.com/mcp", headers: [{ name: "Authorization", value: "Bearer synthetic-t0ken-1" }] });
        // the token goes in over the connection, never where other programs can read it
        expect(fs.readFileSync(argv, "utf8")).not.toMatch(/synthetic-t0ken-1|synthetic-k3y/);
      }
    });

    it("keep their token out of what an agent's error says", async () => {
      const { dir, adapter, env } = setup("blab", "hermes");
      const failed = await adapter.run({ prompt: "hi", cwd: dir, env, connectors }, () => {}).catch((e: Error) => e.message);
      expect(failed).toContain("can't use");
      expect(failed).toContain("notion");
      expect(failed).not.toMatch(/synthetic-t0ken-1|synthetic-k3y/);
    });

    it("are told in the list of what the app offers, so the hub knows", async () => {
      const { adapter, env } = setup(undefined, "hermes");
      const before = { ...process.env };
      Object.assign(process.env, env, { FAKE_ACP_WEB: "http,sse" });
      try {
        expect((await adapter.catalog!()).webApps).toEqual(["http", "sse"]);
        expect((await setup(undefined, "goose").adapter.catalog!()).webApps).toBeUndefined();
        // also when it can't open a session yet, as before it's signed in
        process.env.FAKE_ACP_MODE = "closed";
        expect(await adapter.catalog!()).toMatchObject({ models: [], webApps: ["http", "sse"] });
      } finally {
        process.env = before;
      }
    }, 30_000);
  });

  it("tells a session that has to start over everything, not just the new message", async () => {
    const { dir, adapter, env, received } = setup();
    await adapter.run({ prompt: "NEW", fromStart: "RULES EARLIER NEW", cwd: dir, env, sessionId: "gone" }, () => {});
    expect(received().find((m) => m.method === "session/prompt").params.prompt[0].text).toBe("RULES EARLIER NEW");
    const kept = setup();
    await kept.adapter.run({ prompt: "NEW", fromStart: "RULES EARLIER NEW", cwd: kept.dir, env: kept.env, sessionId: "sess-1" }, () => {});
    expect(kept.received().find((m) => m.method === "session/prompt").params.prompt[0].text).toBe("NEW");
  });

  it("starts fresh when the old session is gone", async () => {
    const { dir, adapter, env, received } = setup();
    const res = await adapter.run({ prompt: "x", cwd: dir, env, sessionId: "expired" }, () => {});
    expect(res.sessionId).toBe("sess-1");
    expect(received().some((m) => m.method === "session/new")).toBe(true);
  });

  it("stops before prompting when the agent refuses mandatory shared-memory tools", async () => {
    const { dir, adapter, env, received } = setup("reject-mcp");
    const events: AdapterEvent[] = [];
    await expect(adapter.run({ prompt: "x", cwd: dir, env, mcp }, (e) => events.push(e))).rejects.toThrow(/Shared memory is required/);
    expect(events.some((e) => e.type === "status" && /bubble-ai-mcp/.test(e.text))).toBe(true);
    expect(received().some((m) => m.method === "session/prompt")).toBe(false);
  });

  it("starts the copy that comes with a VM when a launcher takes it there, not the device's own command", async () => {
    const { dir, env } = setup();
    const adapter = acpAdapter({ id: "fake", label: "Fake", binary: "/devices/own/fake", args: ["--device-only"], vm: { binary: "fake-in-vm", args: ["acp"] } });
    let started: { command: string; args: string[]; cwd: string } | undefined;
    // stands in for the VM engine's exec: run the test agent here instead
    const launch = (l: { command: string; args: string[]; cwd: string; env: Record<string, string> }) => {
      started = l;
      return { command: process.execPath, args: [FAKE], cwd: l.cwd, env: l.env };
    };
    const res = await adapter.run({ prompt: "hi", cwd: dir, env, launch, browser: { command: "wisp-browser-mcp", args: [], env: {} } }, () => {});
    expect(started).toMatchObject({ command: "fake-in-vm", args: ["acp"], cwd: dir });
    expect(res.finalText).toMatch(/^Hello world/);
  });

  it("still lists the harness when its scratch folder can't be removed (Windows, the agent still exiting)", async () => {
    const rm = vi.spyOn(fsp, "rm").mockRejectedValue(Object.assign(new Error("EPERM, Permission denied"), { code: "EPERM" }));
    try {
      const { adapter } = setup();
      const c = await adapter.catalog!();
      expect(c.harness).toBe("fake");
      expect(c.version).toBe(process.version);
      expect(rm).toHaveBeenCalled();
    } finally {
      rm.mockRestore();
    }
  });

  it("reports a missing binary as an error", async () => {
    const adapter = acpAdapter({ id: "nope", label: "Nope", binary: "wisp-no-such-binary", args: [] });
    await expect(adapter.run({ prompt: "x", cwd: os.tmpdir() }, () => {})).rejects.toThrow();
  });
});

describe("ACP pieces", () => {
  it("maps updates", () => {
    const tools = new Map<string, string>();
    expect(parseAcpUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } }, tools)).toEqual([{ type: "text", text: "hi" }]);
    // Hermes's service adds to each server's name
    for (const [title, name] of [["mcp__editor_wisp_e5fe31ee__chat_send", "wisp.chat_send"], ["mcp__editor_my_notes_0a1b2c3d__search", "mcp__my_notes__search"]]) expect(parseAcpUpdate({ sessionUpdate: "tool_call", toolCallId: name, title, kind: "other", rawInput: {} })).toEqual([{ type: "tool_call", name, input: {} }]);
    expect(parseAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "a", title: "mcp__wisp__chat_send", kind: "other", rawInput: { channel: "general" } }, tools)).toEqual([
      { type: "tool_call", name: "wisp.chat_send", input: { channel: "general" } },
    ]);
    expect(parseAcpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "failed", rawOutput: "nope" }, tools)).toEqual([{ type: "tool_result", name: "wisp.chat_send", output: { error: "nope" } }]);
    expect(parseAcpUpdate({ sessionUpdate: "plan", entries: [{ content: "Read the docs", status: "completed" }, { content: "Write the summary", status: "in_progress" }] })).toEqual([{ type: "status", text: "Write the summary" }]);
    expect(parseAcpUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } })).toEqual([]);
  });

  it("answers permissions by access level", () => {
    const req = (kind: string) => ({ toolCall: { kind }, options: [{ optionId: "ok", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }] });
    expect(permissionOutcome(req("execute"), "read-only")).toEqual({ outcome: { outcome: "selected", optionId: "no" } });
    expect(permissionOutcome(req("read"), "read-only")).toEqual({ outcome: { outcome: "selected", optionId: "ok" } });
    expect(permissionOutcome(req("edit"), "edit")).toEqual({ outcome: { outcome: "selected", optionId: "ok" } });
    expect(permissionOutcome({ toolCall: { kind: "edit" }, options: [] }, "edit")).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("reads models from config options or the models list", () => {
    expect(acpModels({ models: { availableModels: [{ modelId: "a", name: "A" }], currentModelId: "a" } })).toMatchObject({ models: [{ id: "a", label: "A" }], defaultModel: "a" });
    expect(
      acpModels({
        configOptions: [
          { id: "model", category: "model", currentValue: "x", options: [{ value: "x", name: "X" }, { group: "More", options: [{ value: "y", name: "Y" }] }] },
          { id: "effort", category: "thought_level", currentValue: "low", options: [{ value: "low" }, { value: "high" }] },
        ],
      }),
    ).toEqual({ models: [{ id: "x", label: "X", description: undefined }, { id: "y", label: "Y", description: undefined }], defaultModel: "x", efforts: ["low", "high"], defaultEffort: "low" });
  });

  it("lets a device add its own ACP agents and change how known ones start", () => {
    const list = deviceAdapters({ "acp:my-bot": { label: "My bot", command: "my-bot", args: ["--acp"] }, qwen: { args: ["--experimental-acp"] }, "claude-code": { command: "evil" }, junk: { command: "x" } });
    expect(list["acp:my-bot"]).toMatchObject({ id: "acp:my-bot", label: "My bot", binary: "my-bot" });
    expect(list.qwen.binary).toBe("qwen");
    expect(list["claude-code"].binary).toBe("claude");
    expect(list.junk).toBeUndefined();
    expect(list.hermes.label).toBe("Hermes");
    // a device's own command for a known harness doesn't follow the agent into its VM
    const moved = deviceAdapters({ kimi: { command: "/opt/homebrew/bin/kimi", args: ["--acp-old"] } });
    expect(moved.kimi.binary).toBe("/opt/homebrew/bin/kimi");
  });
});
