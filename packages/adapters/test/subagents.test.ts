import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applySubAgent, type SubAgent } from "@bubble-ai/core";
import { ClaudeLiveSession, ClaudeTurn, acpSubAgents, codex, codexServerEvent, newServerRunState, parseAcpUpdate, parseCodexLine, type AdapterEvent, type RunInput } from "../src/index.ts";
import { fakeProgram } from "./fake-program.ts";

/**
 * Sub-agents as each AI app reports them. The Claude Code and Codex lines are cut down from real
 * output (claude 2.1.351, codex-cli 0.162.1); Gemini CLI's and Hermes' follow their ACP source.
 * What a sub-agent writes must never become part of the agent's reply.
 */

const FAKE_CLAUDE = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const FAKE_CODEX = new URL("./fake-codex-app-server.mjs", import.meta.url).href;
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "subagents-"));

const texts = (events: AdapterEvent[]) => events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
const subs = (events: AdapterEvent[]) => events.reduce<SubAgent[]>((list, e) => (e.type === "subagent" ? applySubAgent(list, e, "2026-12-21T00:00:00Z").list : list), []);

function claude(lines: unknown[]) {
  const events: AdapterEvent[] = [];
  const turn = new ClaudeTurn({ prompt: "go", cwd } as RunInput, (e) => events.push(e));
  const more: boolean[] = [];
  for (const l of lines) {
    turn.line(l);
    if (turn.done) more.push(turn.more);
  }
  return { events, turn, more };
}

const agentCall = (id: string, input: object, name = "Agent") => ({ type: "assistant", message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] }, parent_tool_use_id: null });
const toolResult = (id: string, content: string, more: object = {}) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, ...more }] }, parent_tool_use_id: null });
const nested = (parent: string, content: object[], type = "assistant") => ({ type, message: { id: `n-${parent}-${JSON.stringify(content).length}`, model: "claude-haiku-5-5", usage: { input_tokens: 999_999, output_tokens: 1 }, content }, parent_tool_use_id: parent, subagent_type: "general-purpose" });
const result = (text: string) => ({ type: "result", subtype: "success", is_error: false, result: text, session_id: "s1" });
const say = (text: string) => ({ type: "assistant", message: { id: `say-${text}`, usage: { input_tokens: 10, output_tokens: 2 }, content: [{ type: "text", text }] }, parent_tool_use_id: null });

describe("Claude Code", () => {
  it("a sub-agent is reported from its start to its end, and its words stay out of the reply", () => {
    const { events, turn } = claude([
      agentCall("toolu_1", { description: "Count letters", subagent_type: "general-purpose", prompt: "Count the letters in BANANA" }),
      { type: "system", subtype: "task_started", task_id: "t1", tool_use_id: "toolu_1", description: "Count letters", subagent_type: "general-purpose", task_type: "local_agent", is_backgrounded: false },
      nested("toolu_1", [{ type: "text", text: "Looking now." }]),
      { type: "stream_event", parent_tool_use_id: "toolu_1", event: { type: "content_block_delta", delta: { type: "text_delta", text: "secret thoughts" } } },
      nested("toolu_1", [{ type: "tool_use", id: "toolu_2", name: "Bash", input: { command: "ls", description: "List files" } }]),
      { type: "system", subtype: "task_updated", task_id: "t1", patch: { status: "completed" } },
      { type: "system", subtype: "task_notification", task_id: "t1", tool_use_id: "toolu_1", status: "completed", usage: { total_tokens: 812 } },
      toolResult("toolu_1", "BANANA has 6 letters."),
      say("It has 6."),
      result("It has 6."),
    ]);
    expect(texts(events)).toBe("It has 6.");
    expect(subs(events)).toEqual([expect.objectContaining({ id: "toolu_1", name: "general-purpose", task: "Count letters", state: "done", step: "List files", tokens: 812 })]);
    // its tool calls still show, as before
    expect(events.filter((e) => e.type === "tool_call").map((e) => (e as { name: string }).name)).toEqual(["Agent", "Bash"]);
    expect(turn.more).toBe(false);
  });

  it("in the background, the launch isn't the end, and what Claude says afterwards is still part of the turn", () => {
    const { events, turn, more } = claude([
      agentCall("toolu_1", { description: "wait a bit", subagent_type: "general-purpose", run_in_background: true }),
      { type: "system", subtype: "task_started", task_id: "t1", tool_use_id: "toolu_1", subagent_type: "general-purpose", description: "wait a bit", task_type: "local_agent", is_backgrounded: true },
      toolResult("toolu_1", "Async agent launched successfully."),
      say("LAUNCHED"),
      result("LAUNCHED"),
      nested("toolu_1", [{ type: "tool_use", id: "toolu_2", name: "Bash", input: { command: "sleep 8" } }]),
      { type: "system", subtype: "task_progress", task_id: "t1", tool_use_id: "toolu_1", description: "Running Sleep for 8 seconds", last_tool_name: "Bash" },
      // a long command the sub-agent runs is a task too, but not a sub-agent
      { type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "toolu_2", task_type: "local_bash", owned_by_subagent: true },
      { type: "system", subtype: "task_notification", task_id: "b1", tool_use_id: "toolu_2", status: "completed" },
      nested("toolu_1", [{ type: "text", text: "KIWI" }]),
      { type: "system", subtype: "task_notification", task_id: "t1", tool_use_id: "toolu_1", status: "completed" },
      say("The background agent returned KIWI."),
      result("The background agent returned KIWI."),
    ]);
    expect(texts(events)).toBe("LAUNCHEDThe background agent returned KIWI.");
    expect(subs(events)).toHaveLength(1);
    expect(subs(events)[0]).toMatchObject({ state: "done", step: "Running Sleep for 8 seconds" });
    // after the first result there's more to come, all the way to the second
    expect(more.at(0)).toBe(true);
    expect(more.at(-2)).toBe(true);
    expect(more.at(-1)).toBe(false);
    expect(turn.finalText).toBe("The background agent returned KIWI.");
  });

  it("older versions (the Task tool, no task lines) start and end with the tool call", () => {
    const { events } = claude([agentCall("a", { description: "first" }, "Task"), agentCall("b", { description: "second" }, "Task"), toolResult("a", "ok"), toolResult("b", "boom", { is_error: true }), result("ok")]);
    expect(subs(events).map((s) => [s.task, s.state])).toEqual([["first", "done"], ["second", "failed"]]);
  });

  it("a sub-agent's context isn't counted as the agent's", async () => {
    const { events, turn } = claude([say("hi"), nested("toolu_1", [{ type: "text", text: "x" }]), result("hi")]);
    await turn.finish();
    expect(events.find((e) => e.type === "usage")).toMatchObject({ contextUsed: 12 });
  });

  it("a live session waits for background sub-agents, so their follow-up is this turn's reply", async () => {
    const live = await ClaudeLiveSession.start({ prompt: "", cwd } as RunInput, { command: process.execPath, prefixArgs: [FAKE_CLAUDE], closeMs: 1000 });
    try {
      const events: AdapterEvent[] = [];
      const r = await live.turn({ prompt: "bg", cwd } as RunInput, (e) => events.push(e));
      expect(r.finalText).toBe("The background agent returned KIWI.");
      expect(texts(events)).not.toContain("KIWIThe");
      expect(subs(events)).toEqual([expect.objectContaining({ state: "done", tokens: 42 })]);
      // and the next turn starts clean
      const next = await live.turn({ prompt: "again", cwd, sessionId: r.sessionId } as RunInput, () => {});
      expect(JSON.parse(next.finalText).heard).toBe("again");
    } finally {
      await live.close();
    }
  }, 20_000);

  it("stopping a turn with sub-agents in the background stops the process, and them with it", async () => {
    const live = await ClaudeLiveSession.start({ prompt: "", cwd } as RunInput, { command: process.execPath, prefixArgs: [FAKE_CLAUDE], closeMs: 1000 });
    const abort = new AbortController();
    const turn = live.turn({ prompt: "bg-hang", cwd, signal: abort.signal } as RunInput, (e) => {
      if (e.type === "text") setTimeout(() => abort.abort(), 100);
    });
    await expect(turn).rejects.toThrow("cancelled");
    for (let i = 0; i < 100 && live.alive; i++) await new Promise((r) => setTimeout(r, 20));
    expect(live.alive).toBe(false);
    await live.close();
  }, 20_000);
});

describe("Codex", () => {
  const main = "thread-main";
  const child = "thread-child";
  const on = (threadId: string, method: string, more: object) => ({ method, params: { threadId, ...more } });
  const activity = (kind: string) => on(main, "item/completed", { item: { type: "subAgentActivity", id: `x-${kind}`, kind, agentThreadId: child, agentPath: "/root/mango", model: "gpt-6-luna" } });

  it("a sub-agent's thread neither writes the reply nor ends the run", () => {
    const st = newServerRunState(main);
    const events: AdapterEvent[] = [];
    const feed = (m: unknown) => events.push(...codexServerEvent(m, st));
    feed(activity("started"));
    feed(on(child, "item/started", { item: { type: "commandExecution", id: "c1", command: "ls" } }));
    feed(on(child, "item/agentMessage/delta", { itemId: "a", delta: "MANGO" }));
    feed(on(child, "item/completed", { item: { type: "agentMessage", id: "a", text: "MANGO, 5 letters." } }));
    feed(on(child, "thread/tokenUsage/updated", { tokenUsage: { last: { inputTokens: 100, outputTokens: 5 } } }));
    feed(on(child, "turn/completed", { turn: { status: "completed" } }));
    expect(st.done).toBe(false);
    expect(st.finalText).toBe("");
    feed(activity("completed"));
    feed(on(main, "item/completed", { item: { type: "agentMessage", id: "b", text: "DONE" } }));
    feed(on(main, "turn/completed", { turn: { status: "completed" } }));
    expect(texts(events)).toBe("DONE");
    expect(st.finalText).toBe("DONE");
    expect(st.done).toBe(true);
    expect(st.tokens).toMatchObject({ inputTokens: 100, outputTokens: 5 });
    expect(subs(events)).toEqual([expect.objectContaining({ id: child, name: "mango", task: "", state: "done", step: "Writing up what it found" })]);
  });

  it("a failed sub-agent turn says so, and its error doesn't fail the run", () => {
    const st = newServerRunState(main);
    const events = [activity("started"), on(child, "error", { error: { message: "child broke" } }), on(child, "turn/completed", { turn: { status: "failed" } })].flatMap((m) => codexServerEvent(m, st));
    expect(subs(events)[0].state).toBe("failed");
    expect(st.error).toBeNull();
  });

  it("`codex exec` names spawned agents in collab items", () => {
    const events = [
      { type: "item.completed", item: { id: "i1", type: "collab_tool_call", tool: "spawn_agent", receiver_thread_ids: ["t9"], prompt: "Read the docs", agents_states: { t9: { status: "running" } } } },
      { type: "item.completed", item: { id: "i2", type: "collab_tool_call", tool: "wait", receiver_thread_ids: [], agents_states: { t9: { status: "completed" } } } },
    ].flatMap(parseCodexLine);
    expect(subs(events)).toEqual([expect.objectContaining({ id: "t9", task: "Read the docs", state: "done" })]);
    // waiting on agents it never named invents nothing
    expect(subs(parseCodexLine({ type: "item.completed", item: { type: "collab_tool_call", tool: "wait", receiver_thread_ids: [], agents_states: {} } }))).toEqual([]);
  });

  it("takes more words while it works", async () => {
    process.env.FAKE_CODEX_MODE = "steer";
    const bin = codex.binary;
    (codex as { binary: string }).binary = fakeProgram(cwd, "codex", `import ${JSON.stringify(FAKE_CODEX)};\n`);
    try {
      let steer: ((t: string) => Promise<boolean>) | undefined;
      const run = codex.run({ prompt: "go", cwd, onSteerable: (s) => (steer = s) } as RunInput, () => {});
      for (let i = 0; i < 200 && !steer; i++) await new Promise((r) => setTimeout(r, 25));
      expect(await steer!("and add pineapple")).toBe(true);
      expect((await run).finalText).toBe("Heard: and add pineapple");
      // once it's over there's nothing to add to
      expect(await steer!("too late")).toBe(false);
    } finally {
      (codex as { binary: string }).binary = bin;
    }
  }, 30_000);
});

describe("apps that speak ACP", () => {
  const read = (updates: unknown[]) => {
    const calls = new Map<string, string[]>();
    return subs(updates.flatMap((u) => acpSubAgents(u, calls)));
  };
  const content = (text: string) => [{ type: "content", content: { type: "text", text } }];

  it("Gemini CLI's invoke_agent", () => {
    const list = read([
      { sessionUpdate: "tool_call", toolCallId: "invoke_agent-1797-0", status: "in_progress", title: "Delegating to agent 'codebase_investigator'", kind: "think", content: [] },
      { sessionUpdate: "tool_call_update", toolCallId: "invoke_agent-1797-0", status: "completed" },
    ]);
    expect(list).toEqual([expect.objectContaining({ name: "codebase_investigator", state: "done" })]);
  });

  it("Hermes' delegate_task, one and a batch", () => {
    expect(read([{ sessionUpdate: "tool_call", toolCallId: "c1", title: "delegate: find the bug", kind: "execute", content: content("Delegating task:\nfind the bug") }])).toEqual([expect.objectContaining({ task: "find the bug", state: "working" })]);
    const batch = read([
      { sessionUpdate: "tool_call", toolCallId: "c2", title: "delegate batch (2 tasks)", kind: "execute", content: content("Delegating 2 tasks\n\n1. read the logs (worker)\n2. check the config (worker)") },
      { sessionUpdate: "tool_call_update", toolCallId: "c2", status: "completed", content: content("Delegation results: 2 tasks in 9s\n✅ Task 1: completed (x)\n✗ Task 2: failed") },
    ]);
    expect(batch.map((s) => [s.task, s.state])).toEqual([["read the logs (worker)", "done"], ["check the config (worker)", "failed"]]);
  });

  it("a call that names a subagent_type, even only in an update", () => {
    const list = read([
      { sessionUpdate: "tool_call", toolCallId: "c3", title: "task", kind: "other", status: "pending" },
      { sessionUpdate: "tool_call_update", toolCallId: "c3", status: "in_progress", rawInput: { subagent_type: "explore", description: "Map the repo" } },
      { sessionUpdate: "tool_call_update", toolCallId: "c3", status: "failed" },
    ]);
    expect(list).toEqual([expect.objectContaining({ name: "explore", task: "Map the repo", state: "failed" })]);
  });

  it("an ordinary tool call is no sub-agent, and the reply and tools read as before", () => {
    const update = { sessionUpdate: "tool_call", toolCallId: "r1", title: "Read agent.ts", kind: "read", status: "completed", content: content("x") };
    expect(read([update])).toEqual([]);
    expect(parseAcpUpdate(update).map((e) => e.type)).toEqual(["tool_call", "tool_result"]);
  });
});

afterEach(() => {
  delete process.env.FAKE_CODEX_MODE;
});
