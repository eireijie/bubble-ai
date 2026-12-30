import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ACP_KEEP_OPEN, AcpLiveSession, LiveSessionError, STOPPED_BEFORE, adapters, type AdapterEvent, type RunInput } from "@bubble-ai/adapters";
import { LiveSessions, keepsOpen, runLiveOrOnce } from "../src/live-sessions.ts";

const FAKE = fileURLToPath(new URL("../../../packages/adapters/test/fake-acp-live.mjs", import.meta.url));
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "acp-live-"));
const home = fs.mkdtempSync(path.join(os.tmpdir(), "acp-live-home-"));
const pools: LiveSessions[] = [];

function pool(opts: { idleMs?: number } = {}) {
  const p = new LiveSessions({ start: (input) => AcpLiveSession.start("Fake", { command: process.execPath, args: [FAKE] }, ACP_KEEP_OPEN.hermes, input, { interruptMs: 500 }), ...opts });
  pools.push(p);
  return p;
}

function input(prompt: string, more: Partial<RunInput> = {}, runId = "r1"): RunInput {
  return { prompt, cwd, env: { HERMES_HOME: home, FAKE_ACP_LOG: path.join(home, "log") }, mcp: { command: "wisp-mcp", args: [], env: { BUBBLE_TOKEN: "t", BUBBLE_RUN: runId } }, ...more };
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
const abortSoon = () => {
  const a = new AbortController();
  setTimeout(() => a.abort(), 150);
  return a.signal;
};

afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.closeAll()));
});

describe("live ACP sessions", () => {
  it("only Hermes, among the ACP apps, keeps its process, as Claude Code and Codex do", () => {
    expect(adapters.hermes.live).toBeTypeOf("function");
    expect(adapters.gemini.live).toBeUndefined();
    expect(adapters.codex.live).toBeTypeOf("function");
    expect(adapters["claude-code"].live).toBeTypeOf("function");
  });

  it("writes which request it's on only in its own file, not through a link the agent put there", async () => {
    const p = pool(), theirs = path.join(home, "theirs");
    fs.writeFileSync(theirs, "theirs");
    const first = await p.run("k", input("a"), () => {});
    fs.rmSync(reply(first).file);
    fs.symlinkSync(theirs, reply(first).file);
    await p.run("k", input("b", { sessionId: first.sessionId }), () => {}).catch(() => {});
    expect(fs.readFileSync(theirs, "utf8")).toBe("theirs");
  });

  it("changes how hard it thinks without starting over: a call's low effort, then back to its own", async () => {
    const p = pool();
    await p.ready("k", input(""));
    const a = await p.run("k", input("spoken", { effort: "low" }), () => {});
    const b = await p.run("k", input("typed", { sessionId: a.sessionId }), () => {});
    const c = await p.run("k", input("harder", { sessionId: a.sessionId, effort: "high" }), () => {});
    expect([a, b, c].map((r) => reply(r).effort)).toEqual(["low", "medium", "high"]);
    expect(new Set([a, b, c].map((r) => reply(r).pid)).size).toBe(1);
  });

  it("checks, greetings and VM runs stay one-shot", () => {
    expect(keepsOpen(adapters.hermes, {}, false)).toBe(true);
    expect(keepsOpen(adapters.hermes, { fresh: true }, false)).toBe(false);
    expect(keepsOpen(adapters.hermes, { bare: true }, false)).toBe(false);
    expect(keepsOpen(adapters.hermes, {}, true)).toBe(false);
    expect(keepsOpen(adapters.gemini, {}, false)).toBe(false);
  });

  it("two messages use one process and one session, each with its own run and usage", async () => {
    fs.rmSync(path.join(home, "log"), { force: true });
    const p = pool();
    const events: AdapterEvent[] = [];
    const a = await p.run("k", input("one", {}, "run-1"), (e) => events.push(e), "run-1");
    const b = await p.run("k", input("two", { sessionId: a.sessionId }, "run-2.key"), (e) => events.push(e), "run-2");
    expect(reply(b).pid).toBe(reply(a).pid);
    expect(reply(b).history).toEqual(["one", "two"]);
    expect([reply(a).run, reply(b).run]).toEqual(["run-1", "run-2.key"]);
    expect(fs.readFileSync(reply(b).file, "utf8")).toBe("");
    expect(b.sessionId).toBe(a.sessionId);
    expect(events.filter((e) => e.type === "session")).toEqual([{ type: "session", id: a.sessionId }]);
    expect(events.filter((e) => e.type === "tool_result")).toEqual([]);
    expect(events.flatMap((e) => (e.type === "usage" ? [e.inputTokens] : []))).toEqual([100, 100]);
    expect(fs.readFileSync(path.join(home, "log"), "utf8").match(/initialize|session\/(new|load)/g)).toEqual(["initialize", "session/new"]);
  });

  it("changed settings or a changed sign-in restart it and resume; the app's own rewrites don't", async () => {
    const p = pool();
    const auth = (token: string, seen: number) => fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ active_provider: "x", pool: [{ refresh_token: token, seen }] }));
    auth("t1", 1);
    const a = await p.run("k", input("one"), () => {});
    auth("t1", 2);
    const b = await p.run("k", input("two", { sessionId: a.sessionId }), () => {});
    expect(reply(b).pid).toBe(reply(a).pid);
    const c = await p.run("k", input("three", { sessionId: a.sessionId, model: "m2" }), () => {});
    expect(reply(c).pid).not.toBe(reply(a).pid);
    expect(reply(c).session).toBe(a.sessionId);
    auth("t2", 3);
    const d = await p.run("k", input("four", { sessionId: a.sessionId, model: "m2" }), () => {});
    expect(reply(d).pid).not.toBe(reply(c).pid);
    expect(await until(() => !running(reply(a).pid) && !running(reply(c).pid))).toBe(true);
  });

  it("a cancel then a new message: same process, and nothing of the old turn in the reply", async () => {
    const p = pool();
    const a = await p.run("k", input("one"), () => {});
    const said: string[] = [];
    await expect(p.run("k", input("hang", { sessionId: a.sessionId, signal: abortSoon() }), (e) => void (e.type === "text" && said.push(e.text)))).rejects.toThrow("cancelled");
    await new Promise((r) => setTimeout(r, 150));
    const b = await p.run("k", input("next", { sessionId: a.sessionId }), () => {});
    expect(reply(b).pid).toBe(reply(a).pid);
    expect(b.finalText).not.toContain("LATE");
    expect(said.join("")).not.toContain("LATER");
  });

  it("says what was stopped stays stopped, once: Hermes puts the stopped request in front of the next one", async () => {
    const p = pool();
    const a = await p.run("k", input("one"), () => {});
    await expect(p.run("k", input("hang", { sessionId: a.sessionId, signal: abortSoon() }), () => {})).rejects.toThrow("cancelled");
    await p.run("k", input("/usage", { sessionId: a.sessionId }), () => {});
    await p.run("k", input("next", { sessionId: a.sessionId }), () => {});
    const last = await p.run("k", input("and then", { sessionId: a.sessionId }), () => {});
    expect(reply(last).history).toEqual(["one", "hang", "/usage", `${STOPPED_BEFORE}next`, "and then"]);
  });

  it("an app that ignores the cancel is killed, and the next message resumes in a new one", async () => {
    const p = pool();
    const a = await p.run("k", input("one"), () => {});
    await expect(p.run("k", input("deaf", { sessionId: a.sessionId, signal: abortSoon() }), () => {})).rejects.toThrow("cancelled");
    const b = await p.run("k", input("next", { sessionId: a.sessionId }), () => {});
    expect(reply(b).pid).not.toBe(reply(a).pid);
    expect(reply(b).session).toBe(a.sessionId);
    expect(await until(() => !running(reply(a).pid))).toBe(true);
  });

  it("a process that dies mid-turn falls back once; an error it answers with is not rerun", async () => {
    const p = pool();
    const a = await p.run("k", input("one"), () => {});
    let once = 0;
    const answer = (prompt: string) => runLiveOrOnce({ pool: p, key: "k", input: input(prompt, { sessionId: a.sessionId }), onEvent: () => {}, once: async () => (once++, { finalText: "one-shot", sessionId: a.sessionId }), progressed: () => false });
    await expect(answer("fail")).rejects.toThrow("overloaded");
    expect(once).toBe(0);
    expect((await answer("crash")).finalText).toBe("one-shot");
    expect(once).toBe(1);
    expect(p.has("k")).toBe(false);
  });

  it("an app that can't start is a LiveSessionError", async () => {
    const p = new LiveSessions({ start: (i) => AcpLiveSession.start("Fake", { command: "/nonexistent-acp", args: [] }, ACP_KEEP_OPEN.hermes, i) });
    await expect(p.run("k", input("hi"), () => {})).rejects.toBeInstanceOf(LiveSessionError);
  });

  it("closes when idle, and on closeAll", async () => {
    const p = pool({ idleMs: 150 });
    const a = await p.run("k", input("hi"), () => {});
    expect(await until(() => p.size === 0 && !running(reply(a).pid))).toBe(true);
    expect(await until(() => !fs.existsSync(reply(a).file))).toBe(true);
    const q = pool();
    const b = await q.run("k", input("hi"), () => {});
    await q.closeAll();
    expect(running(reply(b).pid)).toBe(false);
  });
});
