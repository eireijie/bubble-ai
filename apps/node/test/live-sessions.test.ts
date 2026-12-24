import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeLiveSession, LiveSessionError, type AdapterEvent, type RunInput } from "@bubble-ai/adapters";
import { LiveSessions, liveSessionsOn, runLiveOrOnce } from "../src/live-sessions.ts";

const FAKE = fileURLToPath(new URL("../../../packages/adapters/test/fake-claude.mjs", import.meta.url));
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "live-sessions-"));
const pools: LiveSessions[] = [];

function pool(opts: { idleMs?: number; max?: number } = {}) {
  const p = new LiveSessions({ start: (input) => ClaudeLiveSession.start(input, { command: process.execPath, prefixArgs: [FAKE], interruptMs: 2000, closeMs: 1000 }), ...opts });
  pools.push(p);
  return p;
}

/** A message in a chat; BUBBLE_RUN differs per run like the daemon's, which mustn't restart anything. */
function input(prompt: string, more: Partial<RunInput> = {}, runId = "r1"): RunInput {
  return { prompt, cwd, model: "haiku", system: "You are @larry.", mcp: { command: "wisp-mcp", args: [], env: { BUBBLE_TOKEN: "t", BUBBLE_RUN: runId } }, ...more };
}

const reply = (r: { finalText: string }) => JSON.parse(r.finalText);
const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (ok: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return ok();
};

afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.closeAll()));
});

describe("live Claude Code sessions", () => {
  it("two messages in a chat go through one process, which remembers the first", async () => {
    const p = pool();
    const events: AdapterEvent[] = [];
    const a = await p.run("larry:dm:main", input("my name is Yug"), (e) => events.push(e), "run-1");
    const b = await p.run("larry:dm:main", input("what's my name?", { sessionId: a.sessionId }, "run-2"), (e) => events.push(e), "run-2");
    expect(reply(b).pid).toBe(reply(a).pid);
    expect(reply(b).history).toEqual(["my name is Yug", "what's my name?"]);
    expect(b.sessionId).toBe(a.sessionId);
    // the same events a one-shot run reports: session, streamed text (once), "/" list, usage
    expect(events.filter((e) => e.type === "session")).toHaveLength(2);
    expect(events.filter((e) => e.type === "text")).toHaveLength(2);
    expect(events.find((e) => e.type === "commands")).toMatchObject({ commands: expect.arrayContaining([expect.objectContaining({ name: "review" })]) });
    expect(events.find((e) => e.type === "usage")).toMatchObject({ contextUsed: 115, contextWindow: 200000, model: "claude-haiku" });
    expect(p.size).toBe(1);
  });

  it("Bubble AI's tools name each turn's own run, though they started with the first", async () => {
    const p = pool();
    const a = await p.run("k", input("one", {}, "run-1"), () => {}, "run-1");
    const b = await p.run("k", input("two", { sessionId: a.sessionId }, "run-2"), () => {}, "run-2");
    expect(reply(a).run).toBe("run-1");
    expect(reply(b).run).toBe("run-2");
    expect(reply(b).pid).toBe(reply(a).pid);
    // a request on its person's own Mac is named with its key, and the tools have to say all of it
    const c = await p.run("k", input("three", { sessionId: b.sessionId }, "run-3.secret"), () => {}, "run-3");
    expect(reply(c).run).toBe("run-3.secret");
  });

  it("restarts with --resume when the settings change, and not for a harness command without instructions", async () => {
    const p = pool();
    const a = await p.run("k", input("one"), () => {});
    // a "/" command the hub sends as typed has no instructions: same process
    const b = await p.run("k", input("/review", { sessionId: a.sessionId, system: "" }), () => {});
    expect(reply(b).pid).toBe(reply(a).pid);
    const c = await p.run("k", input("two", { sessionId: a.sessionId, model: "sonnet" }), () => {});
    expect(reply(c).pid).not.toBe(reply(a).pid);
    expect(reply(c)).toMatchObject({ resume: a.sessionId, model: "sonnet" });
    expect(await until(() => !running(reply(a).pid))).toBe(true);
    // new instructions: restarted too (the process reads them only at start)
    const d = await p.run("k", input("three", { sessionId: a.sessionId, model: "sonnet", system: "You are @larry. Be brief." }), () => {});
    expect(reply(d).pid).not.toBe(reply(c).pid);
    expect(p.size).toBe(1);
  });

  it("restarts once for a message that asks for a workflow, and keeps the tool from then on", async () => {
    const p = pool();
    const a = await p.run("k", input("one"), () => {});
    const b = await p.run("k", input("use a workflow for this", { sessionId: a.sessionId }), () => {});
    expect(reply(b).pid).not.toBe(reply(a).pid);
    expect(reply(b).resume).toBe(a.sessionId);
    const c = await p.run("k", input("thanks", { sessionId: b.sessionId }), () => {});
    expect(reply(c).pid).toBe(reply(b).pid);
  });

  it("an idle process closes after the timeout", async () => {
    const p = pool({ idleMs: 150 });
    const a = await p.run("k", input("hi"), () => {});
    expect(p.size).toBe(1);
    expect(await until(() => p.size === 0 && !running(reply(a).pid))).toBe(true);
  });

  it("keeps at most `max` processes; the one idle longest closes first", async () => {
    const p = pool({ max: 2 });
    const a = await p.run("a", input("a"), () => {});
    await p.run("b", input("b"), () => {});
    await p.run("a", input("a again", { sessionId: `sess-${reply(a).pid}` }), () => {});
    await p.run("c", input("c"), () => {});
    expect(p.size).toBe(2);
    expect(p.has("b")).toBe(false);
    expect(p.has("a") && p.has("c")).toBe(true);
  });

  it("a process that dies mid-turn falls back to a one-shot run, and its process is dropped", async () => {
    const p = pool();
    const a = await p.run("k", input("hi"), () => {});
    let onceRan = 0;
    const r = await runLiveOrOnce({ pool: p, key: "k", input: input("crash", { sessionId: a.sessionId }), onEvent: () => {}, once: async () => (onceRan++, { finalText: "one-shot", sessionId: a.sessionId }), progressed: () => false });
    expect(r.finalText).toBe("one-shot");
    expect(onceRan).toBe(1);
    expect(p.has("k")).toBe(false);
    // the next message starts a new process that resumes the session
    const b = await p.run("k", input("again", { sessionId: a.sessionId }), () => {});
    expect(reply(b)).toMatchObject({ resume: a.sessionId });
  });

  it("a session that can't be resumed falls back too", async () => {
    const p = pool();
    const r = await runLiveOrOnce({ pool: p, key: "k", input: input("hi", { sessionId: "gone" }), onEvent: () => {}, once: async () => ({ finalText: "one-shot", sessionId: null }), progressed: () => false });
    expect(r.finalText).toBe("one-shot");
  });

  it("an error Claude Code answers with is passed on, not rerun, and the process stays", async () => {
    const p = pool();
    const a = await p.run("k", input("hi"), () => {});
    let onceRan = 0;
    await expect(runLiveOrOnce({ pool: p, key: "k", input: input("fail", { sessionId: a.sessionId }), onEvent: () => {}, once: async () => (onceRan++, { finalText: "", sessionId: null }), progressed: () => false })).rejects.toThrow("overloaded");
    expect(onceRan).toBe(0);
    const b = await p.run("k", input("still there?", { sessionId: a.sessionId }), () => {});
    expect(reply(b).pid).toBe(reply(a).pid);
  });

  it("a cancel interrupts the turn and keeps the process for the next message", async () => {
    const p = pool();
    const a = await p.run("k", input("hi"), () => {});
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 100);
    await expect(p.run("k", input("hang", { sessionId: a.sessionId, signal: abort.signal }), () => {})).rejects.toThrow("cancelled");
    const b = await p.run("k", input("next", { sessionId: a.sessionId }), () => {});
    expect(reply(b).pid).toBe(reply(a).pid);
  });

  it("a tool Claude Code asks its host about is refused, as with nobody there in a one-shot run", async () => {
    const p = pool();
    const r = await p.run("k", input("ask"), () => {});
    expect(r.finalText).toBe("approval:deny");
  });

  it("every working process taken: the pool says so, and the message runs one-shot", async () => {
    const p = pool({ max: 1 });
    const abort = new AbortController();
    const hanging = p.run("a", input("hang", { signal: abort.signal }), () => {});
    await until(() => p.size === 1);
    await new Promise((r) => setTimeout(r, 100));
    await expect(p.run("b", input("hi"), () => {})).rejects.toBeInstanceOf(LiveSessionError);
    abort.abort();
    await expect(hanging).rejects.toThrow("cancelled");
  });

  it("closeAll ends every process", async () => {
    const p = pool();
    const a = await p.run("a", input("a"), () => {});
    const b = await p.run("b", input("b"), () => {});
    await p.closeAll();
    expect(p.size).toBe(0);
    expect(running(reply(a).pid) || running(reply(b).pid)).toBe(false);
  });

  it("is on unless the device config or BUBBLE_LIVE_SESSIONS=0 turns it off", () => {
    expect(liveSessionsOn({}, {})).toBe(true);
    expect(liveSessionsOn({ liveSessions: false }, {})).toBe(false);
    expect(liveSessionsOn({}, { BUBBLE_LIVE_SESSIONS: "0" })).toBe(false);
    expect(liveSessionsOn({ liveSessions: { max: 2 } }, { BUBBLE_LIVE_SESSIONS: "1" })).toBe(true);
  });
});
