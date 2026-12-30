/**
 * What each AI app's own output tells the device about its silence: that it's alive, whatever it says, and
 * whether a tool or a sub-agent is at work. A run is only ended for being silent when it's neither
 * (apps/node silence.ts), so each state here in which a healthy app says nothing has to say so first.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpLiveSession, ClaudeLiveSession, ClaudeTurn, CodexLiveSession, acpAdapter, codex, codexGoing, type RunInput } from "../src/index.ts";
import { fakeProgram } from "./fake-program.ts";

const dirs: string[] = [];
const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
  // (Windows keeps a folder a moment longer than the program that ran in it)
  for (const d of dirs.splice(0)) await fs.promises.rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const until = async (ok: () => boolean, ms = 15_000) => {
  for (const end = Date.now() + ms; !ok(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error("timed out");
};

/** What the device keeps of it: how often it heard something, and how much is going now. */
function ears() {
  const e = { times: 0, going: 0, most: 0, heard: (n?: number) => void (e.times++, n !== undefined && ((e.going = n), (e.most = Math.max(e.most, n)))) };
  return e;
}

/** A program that plays `lines` after each line it's sent that matches, and otherwise stays up. */
function program(body: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heard-"));
  dirs.push(dir);
  const bin = fakeProgram(dir, "app", `import { createInterface } from "node:readline";
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
createInterface({ input: process.stdin }).on("line", async (l) => { let m = {}; try { m = JSON.parse(l); } catch {} ${body} });
`);
  return { dir, bin };
}

describe("Claude Code", () => {
  const use = (id: string, name: string, input: object = {}, parent: string | null = null) => ({ type: "assistant", message: { id: `m${id}`, content: [{ type: "tool_use", id, name, input }] }, parent_tool_use_id: parent });
  const result = (id: string, parent: string | null = null) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, parent_tool_use_id: parent });
  const turn = () => {
    const e = ears();
    return { e, t: new ClaudeTurn({ prompt: "go", cwd: "/", heard: e.heard } as RunInput, () => {}) };
  };

  it("has a command going until its result is in, and several at once until the last one's is", () => {
    const { e, t } = turn();
    t.line(use("a", "Bash", { command: "npm run build" }));
    t.line(use("b", "mcp__wisp__approval_request"));
    expect(e.going).toBe(2);
    t.line(result("a"));
    expect(e.going).toBe(1);
    t.line(result("b"));
    expect(e.going).toBe(0);
  });

  it("has a sub-agent going while that thinks, also in the background, and what the sub-agent runs", () => {
    const { e, t } = turn();
    t.line(use("s", "Agent", { run_in_background: true }));
    t.line({ type: "system", subtype: "task_started", task_id: "t1", tool_use_id: "s", task_type: "local_agent", is_backgrounded: true });
    t.line(result("s"));
    expect(e.going).toBeGreaterThan(0);
    t.line(use("n", "Bash", {}, "s"));
    t.line(result("n", "s"));
    expect(e.going).toBeGreaterThan(0);
    t.line({ type: "system", subtype: "task_notification", task_id: "t1", tool_use_id: "s", status: "completed" });
    expect(e.going).toBe(0);
  });

  it("is alive when it only thinks, tries again, or tidies up its conversation", () => {
    const { e, t } = turn();
    for (const m of [{ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hm" } } }, { type: "system", subtype: "api_retry", attempt: 3 }, { type: "system", subtype: "status", status: "compacting" }]) {
      const before = e.times;
      t.line(m);
      expect(e.times).toBeGreaterThan(before);
    }
    expect(e.going).toBe(0);
  });

  it("is heard in the process kept for a chat, down to a warning that isn't part of its answer", async () => {
    const f = program(`if (m.type !== "user") return;
      process.stderr.write("still trying\\n"); await wait(100);
      out({ type: "assistant", message: { id: "m", content: [{ type: "tool_use", id: "x", name: "Bash", input: {} }] } }); await wait(300);
      out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "x", content: "ok" }] } });
      out({ type: "result", subtype: "success", is_error: false, result: "Done.", session_id: "s" });`);
    const s = await ClaudeLiveSession.start({ prompt: "", cwd: f.dir }, { command: f.bin });
    open.push(s);
    const e = ears();
    const going = s.turn({ prompt: "build it", cwd: f.dir, heard: e.heard }, () => {});
    await until(() => e.going === 1);
    expect(e.times).toBeGreaterThan(1);
    expect((await going).finalText).toBe("Done.");
    expect(e.going).toBe(0);
  });
});

describe("Codex", () => {
  const item = (method: string, it: object, threadId = "t1") => ({ method, params: { threadId, turnId: "u1", item: it } });

  it("has a tool going from its start to its end, whichever kind, in a sub-agent too; its own thinking isn't one", () => {
    const going = new Set<string>();
    for (const type of ["commandExecution", "mcpToolCall", "webSearch", "fileChange", "collabAgentToolCall", "somethingNew"]) {
      codexGoing(item("item/started", { type, id: type }, "a-sub-agent"), going);
      expect(going.size, type).toBe(1);
      codexGoing(item("item/completed", { type, id: type }, "a-sub-agent"), going);
      expect(going.size, type).toBe(0);
    }
    for (const type of ["reasoning", "agentMessage", "userMessage", "plan", "contextCompaction"]) codexGoing(item("item/started", { type, id: type }), going);
    expect(going.size).toBe(0);
    // and as `codex exec` says it; its list of steps stays open for the whole run
    codexGoing({ type: "item.started", item: { type: "todo_list", id: "0" } }, going);
    codexGoing({ type: "item.started", item: { type: "reasoning", id: "1" } }, going);
    expect(going.size).toBe(0);
    codexGoing({ type: "item.started", item: { type: "command_execution", id: "2" } }, going);
    expect(going.size).toBe(1);
    codexGoing({ type: "item.completed", item: { type: "command_execution", id: "2" } }, going);
    expect(going.size).toBe(0);
  });

  it("has a sub-agent going until that is done", () => {
    const going = new Set<string>();
    const activity = (kind: string) => ["item/started", "item/completed"].forEach((m) => codexGoing(item(m, { type: "subAgentActivity", id: `i-${kind}`, agentThreadId: "child", agentPath: "/root/reader", kind }), going));
    activity("started");
    expect(going.size).toBe(1);
    activity("completed");
    expect(going.size).toBe(0);
    activity("started");
    codexGoing({ method: "turn/completed", params: { threadId: "child", turn: { status: "completed" } } }, going);
    expect(going.size).toBe(0);
  });

  const server = `const ok = (result = {}) => out({ id: m.id, result }); const t = { threadId: "t1", turnId: "u1" };
    if (process.argv[2] !== "app-server") process.exit(2);
    if (m.method === "initialize") ok(); else if (m.method === "thread/start") ok({ thread: { id: "t1" } });
    else if (m.method === "turn/start") { ok({ turn: { id: "u1" } }); out({ method: "item/started", params: { ...t, item: { type: "commandExecution", id: "c", command: "make" } } }); await wait(300);
      out({ method: "item/completed", params: { ...t, item: { type: "commandExecution", id: "c", command: "make", exitCode: 0 } } });
      out({ method: "item/completed", params: { ...t, item: { type: "agentMessage", id: "a", text: "Built." } } }); out({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u1", status: "completed" } } }); }
    else if (m.id !== undefined && m.method) ok();`;

  it("is heard in a run of its own and in the process kept for a chat", async () => {
    const f = program(server);
    const home = path.join(f.dir, "home");
    fs.mkdirSync(home);
    const input = (e: ReturnType<typeof ears>) => ({ prompt: "build", cwd: f.dir, env: { CODEX_HOME: home }, heard: e.heard }) as RunInput;
    const once = ears();
    expect((await { ...codex, binary: f.bin }.run(input(once), () => {})).finalText).toBe("Built.");
    expect(once).toMatchObject({ most: 1, going: 0 });
    const s = await CodexLiveSession.start(f.bin, input(ears()));
    open.push(s);
    const kept = ears();
    expect((await s.turn(input(kept), () => {})).finalText).toBe("Built.");
    expect(kept).toMatchObject({ most: 1, going: 0 });
  }, 30_000);
});

describe("an app that speaks ACP", () => {
  const agent = `const up = (u) => out({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: u } }); const ok = (result = {}) => out({ jsonrpc: "2.0", id: m.id, result });
    if (m.method === "initialize") return ok({ protocolVersion: 1, agentCapabilities: {} });
    if (m.method === "session/new") return ok({ sessionId: "s1" });
    if (m.method !== "session/prompt") return m.id !== undefined && ok();
    up({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hm" } }); await wait(100);
    up({ sessionUpdate: "tool_call", toolCallId: "a", title: "make", kind: "execute", status: "pending" });
    up({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "in_progress" }); await wait(300);
    up({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" });
    up({ sessionUpdate: "tool_call", toolCallId: "b", title: "look", status: "completed" });
    up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Built." } }); ok({ stopReason: "end_turn" });`;

  it("is heard thinking, and has a tool going until it's done, in a run of its own and in the process kept for a chat", async () => {
    const f = program(agent);
    const once = ears();
    const adapter = acpAdapter({ id: "fake", label: "Fake", binary: f.bin, args: [] });
    expect((await adapter.run({ prompt: "build", cwd: f.dir, heard: once.heard }, () => {})).finalText).toBe("Built.");
    expect(once).toMatchObject({ most: 1, going: 0 });
    expect(once.times).toBeGreaterThan(4);

    const s = await AcpLiveSession.start("Fake", { command: f.bin, args: [] }, { home: () => f.dir }, { prompt: "", cwd: f.dir });
    open.push(s);
    const kept = ears();
    expect((await s.turn({ prompt: "build", cwd: f.dir, heard: kept.heard }, () => {})).finalText).toBe("Built.");
    expect(kept).toMatchObject({ most: 1, going: 0 });
    expect(kept.times).toBeGreaterThan(4);
  }, 30_000);
});
