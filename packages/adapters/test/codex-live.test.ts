import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CodexLiveSession, NO_PICTURE, learnCodexHold, LiveSessionError, type AdapterEvent, type RunInput } from "../src/index.ts";

import { forgetCodexHold } from "../src/codex-hold.ts";
import { fakeProgram } from "./fake-program.ts";

const dirs: string[] = [];
const open: CodexLiveSession[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((s) => s.close())); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });

/** A stand-in for `codex app-server`: writes down what it's sent, and answers each message with "you said …". */
function fakeCodex(body = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-codex-live-"));
  dirs.push(dir);
  const log = path.join(dir, "log.jsonl"), starts = path.join(dir, "starts"), home = path.join(dir, "home");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "auth.json"), JSON.stringify({ tokens: { account_id: "me", refresh_token: "a" } }));
  const bin = fakeProgram(dir, "codex", `import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const fs = require("fs"), rl = require("readline").createInterface({ input: process.stdin });
fs.appendFileSync(${JSON.stringify(starts)}, JSON.stringify(process.argv.slice(2)) + "\\n");
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const note = (method, params) => out({ method, params: { threadId: "t1", ...params } });
let turn = 0;
rl.on("line", (l) => {
  const m = JSON.parse(l);
  fs.appendFileSync(${JSON.stringify(log)}, l + "\\n");
  const ok = (result = {}) => out({ id: m.id, result });
  const say = (id, text) => { note("item/agentMessage/delta", { turnId: id, itemId: "i" + id, delta: text }); note("item/completed", { turnId: id, item: { type: "agentMessage", id: "i" + id, text } }); note("turn/completed", { turn: { id, status: "completed" } }); };
  const run = process.env.BUBBLE_RUN_FILE ? fs.readFileSync(process.env.BUBBLE_RUN_FILE, "utf8") : "";
  ${body}
  if (m.method === "initialize") ok();
  else if (m.method === "thread/start" || m.method === "thread/resume") ok({ thread: { id: "t1" } });
  else if (m.method === "turn/start") { const id = "turn" + ++turn; ok({ turn: { id } }); say(id, "you said " + m.params.input[0].text + (run ? " in " + run : "")); }
  else if (m.id !== undefined && m.method) ok();
});
rl.on("close", () => process.exit(0));
`);
  const lines = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  const input = (prompt: string, over: Partial<RunInput> = {}): RunInput => ({ prompt, cwd: dir, system: "You are Harry", env: { CODEX_HOME: home }, ...over }) as RunInput;
  return { dir, bin, code: path.join(dir, "codex.mjs"), home, input, sent: () => lines(log), starts: () => lines(starts).length, methods: () => lines(log).map((m) => m.method).filter((m) => m !== "initialized") };
}
async function start(f: ReturnType<typeof fakeCodex>, input = f.input(""), opts = {}) {
  const s = await CodexLiveSession.start(f.bin, input, opts);
  open.push(s);
  return s;
}

describe("Codex kept open between messages", () => {
  it("is shown the pictures that go with a message, and answers without them when they're turned down", async () => {
    const f = fakeCodex(`if (m.method === "turn/start" && /refuse/.test(JSON.stringify(m.params.input)) && m.params.input[0].type === "image") return out({ id: m.id, error: { message: "unknown input type: image" } });
  if (m.method === "turn/start") { const id = "turn" + ++turn; ok({ turn: { id } }); return say(id, m.params.input.map((i) => i.type).join(" ")); }`);
    const s = await start(f);
    const images = [{ fileId: "file_1", name: "shot.jpg", mime: "image/jpeg", data: "/9j/" }] as never;
    expect((await s.turn(f.input("What's this? file_1", { images }), () => {})).finalText).toBe("image text");
    expect(f.sent().filter((m: any) => m.method === "turn/start").at(-1)!.params.input[0].url).toBe("data:image/jpeg;base64,/9j/");
    expect((await s.turn(f.input("And now?", { sessionId: "t1" }), () => {})).finalText).toBe("text");
    const events: AdapterEvent[] = [];
    expect((await s.turn(f.input("refuse file_1", { sessionId: "t1", images }), (e) => events.push(e))).finalText).toBe("text");
    expect(events).toContainEqual({ type: "status", text: NO_PICTURE });
  });

  it("starts once and takes message after message in the same session", async () => {
    const f = fakeCodex();
    const s = await start(f);
    const events: AdapterEvent[] = [];
    expect(await s.turn(f.input("one", { effort: "low" }), (e) => events.push(e))).toEqual({ finalText: "you said one", sessionId: "t1" });
    expect(events).toContainEqual({ type: "session", id: "t1" });
    expect(events).toContainEqual({ type: "text", text: "you said one" });
    const next = f.input("two", { sessionId: "t1", effort: "high" });
    expect(s.compatible(next)).toBe(true);
    const later: AdapterEvent[] = [];
    expect((await s.turn(next, (e) => later.push(e))).finalText).toBe("you said two");
    expect(later.some((e) => e.type === "session")).toBe(false);
    expect(f.starts()).toBe(1);
    expect(f.methods()).toEqual(["initialize", "thread/start", "turn/start", "turn/start"]);
    expect(f.sent().filter((m) => m.method === "turn/start").map((m) => m.params.effort)).toEqual(["low", "high"]);
  });

  it("opens the session ahead of the first message, and carries on one from before", async () => {
    const f = fakeCodex();
    const s = await start(f, f.input("", { sessionId: "t1" }));
    await s.open(f.input("", { sessionId: "t1" }));
    expect(f.methods()).toEqual(["initialize", "thread/resume"]);
    await s.turn(f.input("hi", { sessionId: "t1" }), () => {});
    expect(f.methods()).toEqual(["initialize", "thread/resume", "turn/start"]);
  });

  it("one opened ahead for a chat that hasn't begun is that chat's with its first message", async () => {
    const f = fakeCodex();
    const s = await start(f);
    await s.open(f.input(""));
    expect(s.compatible(f.input("hi"))).toBe(true);
    expect(s.compatible(f.input("hi", { sessionId: "another" }))).toBe(false);
    const events: AdapterEvent[] = [];
    await s.turn(f.input("hi"), (e) => events.push(e));
    expect(events).toContainEqual({ type: "session", id: "t1" });
    expect(s.compatible(f.input("again", { sessionId: "t1" }))).toBe(true);
    expect(s.compatible(f.input("a new chat"))).toBe(false);
    expect(f.methods()).toEqual(["initialize", "thread/start", "turn/start"]);
  });

  it("tells its tools which request each message is", async () => {
    const f = fakeCodex();
    const mcp = (run: string) => ({ mcp: { command: "node", args: ["mcp"], env: { BUBBLE_RUN: run, BUBBLE_HUB: "x" } } });
    const s = await start(f, f.input("", mcp("r1")));
    expect((await s.turn(f.input("a", mcp("r1")), () => {}, "r1")).finalText).toBe("you said a in r1");
    const next = f.input("b", { ...mcp("r2"), sessionId: "t1" });
    expect(s.compatible(next)).toBe(true);
    expect((await s.turn(next, () => {}, "r2")).finalText).toBe("you said b in r2");
  });

  it("isn't reused once what the agent may do, its instructions, its settings or its sign-in changed", async () => {
    const f = fakeCodex();
    const s = await start(f);
    await s.turn(f.input("one"), () => {});
    const now = (over: Partial<RunInput> = {}) => f.input("two", { sessionId: "t1", ...over });
    expect(s.compatible(now())).toBe(true);
    for (const over of [{ access: "full" }, { access: "read-only" }, { system: "You are Luna" }, { model: "other" }, { env: { CODEX_HOME: f.home, KEY: "x" } }, { sessionId: "t2" }, { folders: ["/tmp/x"] }] as Partial<RunInput>[]) expect(s.compatible(now(over)), JSON.stringify(over)).toBe(false);
    // a "/" command comes with no instructions of its own
    expect(s.compatible(now({ system: "" }))).toBe(true);
    expect(s.compatible(now({ system: "", access: "full" }))).toBe(false);
    // the same person's tokens are renewed; another person signs in
    fs.writeFileSync(path.join(f.home, "auth.json"), JSON.stringify({ tokens: { account_id: "me", refresh_token: "b" } }));
    expect(s.compatible(now())).toBe(true);
    fs.writeFileSync(path.join(f.home, "auth.json"), JSON.stringify({ tokens: { account_id: "them", refresh_token: "b" } }));
    expect(s.compatible(now())).toBe(false);
  });

  it("stops a turn without closing, and nothing left of it reaches the next", async () => {
    const f = fakeCodex(`
      if (m.method === "turn/start" && turn === 0) { const id = "turn" + ++turn; ok({ turn: { id } }); return; }
      if (m.method === "turn/interrupt") { ok(); note("turn/completed", { turn: { id: "turn1", status: "interrupted" } }); setTimeout(() => say("turn1", "late"), 30); return; }`);
    const s = await start(f);
    const stop = new AbortController();
    const first = s.turn(f.input("long", { signal: stop.signal }), () => {});
    await vi.waitFor(() => expect(f.methods()).toContain("turn/start"));
    await new Promise((r) => setTimeout(r, 50));
    stop.abort();
    await expect(first).rejects.toThrow("cancelled");
    expect(s.alive).toBe(true);
    const heard: AdapterEvent[] = [];
    expect((await s.turn(f.input("next", { sessionId: "t1" }), (e) => heard.push(e))).finalText).toBe("you said next");
    expect(JSON.stringify(heard)).not.toContain("late");
  });

  it("takes more words while it works", async () => {
    const f = fakeCodex(`
      if (m.method === "turn/start") { const id = "turn" + ++turn; ok({ turn: { id } }); return; }
      if (m.method === "turn/steer") { ok(); return say(m.params.expectedTurnId, "also " + m.params.input[0].text); }`);
    const s = await start(f);
    let steer!: (t: string) => Promise<boolean>;
    const done = s.turn(f.input("go", { onSteerable: (x) => { steer = x; } }), () => {});
    await vi.waitFor(() => expect(steer).toBeTypeOf("function"));
    expect(await steer("the blue one")).toBe(true);
    expect((await done).finalText).toBe("also the blue one");
    expect(await steer("too late")).toBe(false);
  });

  it("fails as a session, so the message is answered the other way, when Codex dies or refuses the model", async () => {
    const dies = fakeCodex(`if (m.method === "turn/start") return process.exit(3);`);
    const s = await start(dies);
    await expect(s.turn(dies.input("x"), () => {})).rejects.toBeInstanceOf(LiveSessionError);
    expect(s.alive).toBe(false);
    const refuses = fakeCodex(`if (m.method === "turn/start") { ok({ turn: { id: "t" } }); return note("turn/completed", { turn: { id: "t", status: "failed", error: { message: "The 'gpt-x' model is not supported when using Codex with a ChatGPT account." } } }); }`);
    const r = await start(refuses);
    const events: AdapterEvent[] = [];
    await expect(r.turn(refuses.input("x"), (e) => events.push(e))).rejects.toBeInstanceOf(LiveSessionError);
    expect(events.some((e) => e.type === "error")).toBe(false);
  });

  it("passes on an answer that is an error as it is: asking again would only fail again", async () => {
    const f = fakeCodex(`if (m.method === "turn/start") { ok({ turn: { id: "t" } }); return note("turn/completed", { turn: { id: "t", status: "failed", error: { message: "You've hit your usage limit." } } }); }`);
    const s = await start(f);
    const failed = await s.turn(f.input("x"), () => {}).catch((e) => e);
    expect(failed.message).toBe("You've hit your usage limit.");
    expect(failed).not.toBeInstanceOf(LiveSessionError);
  });

  it("closes with its process and its files", async () => {
    const f = fakeCodex();
    const s = await start(f, f.input("", { mcp: { command: "node", args: [], env: { BUBBLE_RUN: "r" } } }));
    await s.turn(f.input("a", { mcp: { command: "node", args: [], env: { BUBBLE_RUN: "r" } } }), () => {});
    await s.close();
    expect(s.alive).toBe(false);
    await expect(s.turn(f.input("b"), () => {})).rejects.toThrow(/ended/);
  });
});

// what holds its tools until then is a line of shell, so on Windows it never starts early (codex-hold.ts)
describe.skipIf(process.platform === "win32")("Codex started before it's certain what was said", () => {
  /** This stand-in knows about the hook, takes turns back, and answers only after a moment. */
  const able = (over = "") => fakeCodex(`
  const COMMAND = (process.argv.join(" ").match(/command=("(?:[^"\\\\]|\\\\.)*")/) || [])[1];
  if (m.method === "hooks/list") return ok({ data: [{ hooks: COMMAND ? [{ key: "k", eventName: "preToolUse", command: JSON.parse(COMMAND), currentHash: "h", enabled: true, trustStatus: process.argv.join(" ").includes('trusted_hash="h"') ? "trusted" : "untrusted" }] : [] }] });
  if (m.method === "thread/start" || m.method === "thread/resume") return ok({ thread: { id: "t1", historyMode: "paginated" } });
  if (m.method === "thread/backgroundTerminals/list") return ok({ data: [] });
  if (m.method === "turn/start") { const id = "turn" + ++turn; ok({ turn: { id } }); globalThis.open = { id, timer: setTimeout(() => say(id, (process.env.BUBBLE_HOLD && fs.existsSync(process.env.BUBBLE_HOLD) ? "held: " : "free: ") + m.params.input[0].text), 80) }; return; }
  if (m.method === "turn/interrupt") { clearTimeout(globalThis.open.timer); ok(); note("turn/completed", { turn: { id: m.params.turnId, status: "interrupted" } }); return; }
  ${over}`);
  const talk = (r: { sent: () => any[] }) => r.sent().filter((m) => /^turn|revert/.test(m.method)).map((m) => (m.method === "turn/start" ? m.params.input[0].text : m.method));
  afterEach(() => forgetCodexHold());

  it("says nothing until the same words come for real, and then carries on", async () => {
    const f = able();
    expect(await learnCodexHold(f.bin)).toBe(true);
    const s = await start(f);
    await s.open(f.input(""));
    expect(await s.early(f.input("What's on tomorrow?"))).toBe(true);
    await new Promise((r) => setTimeout(r, 150));
    const events: AdapterEvent[] = [];
    expect((await s.turn(f.input("What's on tomorrow?"), (e) => events.push(e))).finalText).toBe("held: What's on tomorrow?");
    expect(events.filter((e) => e.type === "text")).toEqual([{ type: "text", text: "held: What's on tomorrow?" }]);
    expect(talk(f)).toEqual(["What's on tomorrow?"]);
    expect((await s.turn(f.input("And after?", { sessionId: "t1" }), () => {})).finalText).toBe("free: And after?");
  });
  it("takes it out of the conversation when something else is said, or nothing", async () => {
    const f = able();
    await learnCodexHold(f.bin);
    const s = await start(f);
    await s.open(f.input(""));
    await s.early(f.input("Send it"));
    expect((await s.turn(f.input("Send it tomorrow"), () => {})).finalText).toBe("free: Send it tomorrow");
    await s.early(f.input("And then", { sessionId: "t1" }));
    await s.dropEarly();
    expect(talk(f)).toEqual(["Send it", "turn/interrupt", "thread/revert", "Send it tomorrow", "And then", "turn/interrupt", "thread/revert"]);
    expect(f.sent().filter((m) => m.method === "thread/revert").map((m) => m.params.beforeTurnId)).toEqual(["turn1", "turn3"]);
    expect(s.alive).toBe(true);
  });
  it("keeps asking a turn to stop that has only just begun", async () => {
    const f = able();
    // the first two times, as a real one does just after it has taken a turn on
    fs.writeFileSync(f.code, fs.readFileSync(f.code, "utf8").replace('if (m.method === "turn/interrupt") { clearTimeout', 'if (m.method === "turn/interrupt" && (globalThis.asked = (globalThis.asked || 0) + 1) < 3) return out({ id: m.id, error: { message: "no active turn to interrupt" } });\n  if (m.method === "turn/interrupt") { clearTimeout'));
    await learnCodexHold(f.bin);
    const s = await start(f);
    await s.open(f.input(""));
    await s.early(f.input("Hey, Harry."));
    const t = Date.now();
    await s.dropEarly();
    expect(Date.now() - t).toBeLessThan(500);
    expect(talk(f)).toEqual(["Hey, Harry.", "turn/interrupt", "turn/interrupt", "turn/interrupt", "thread/revert"]);
    expect(s.alive).toBe(true);
  });
  it("ends the process, tools still held, when a start can't be taken back", async () => {
    const f = able(`if (m.method === "thread/revert") return out({ id: m.id, error: { message: "no" } });`);
    await learnCodexHold(f.bin);
    const s = await start(f);
    await s.open(f.input(""));
    await s.early(f.input("Send it"));
    await s.dropEarly();
    expect(s.alive).toBe(false);
  });
  it("ends with its tools held when it doesn't answer, and takes the words out once the conversation is opened again", async () => {
    const f = able(`if (m.method === "thread/revert" && turn && !globalThis.deaf) { globalThis.deaf = 1; return; }`);
    // the stand-in says nothing to being asked to take it back
    await learnCodexHold(f.bin);
    const s = await start(f, f.input(""), { dropMs: 300 });
    await s.open(f.input(""));
    await s.early(f.input("Send it"));
    const t = Date.now();
    await s.dropEarly();
    expect(Date.now() - t).toBeLessThan(4000);
    expect(s.alive).toBe(false);
    const again = await start(f, f.input("", { sessionId: "t1" }));
    await again.open(f.input("", { sessionId: "t1" }));
    expect(f.sent().filter((m) => m.method === "thread/revert").map((m) => m.params.beforeTurnId)).toEqual(["turn1", "turn1"]);
  });
  it("ends too when the message is stopped just as it's confirmed, before its tools were let go", async () => {
    const f = able();
    await learnCodexHold(f.bin);
    const s = await start(f);
    await s.open(f.input(""));
    await s.early(f.input("Send it"));
    const stop = new AbortController();
    stop.abort();
    await expect(s.turn(f.input("Send it", { signal: stop.signal }), () => {})).rejects.toThrow("cancelled");
    expect(s.alive).toBe(false);
  });
  it("doesn't start early beside a command still running, or hooks of the person's own", async () => {
    const busy = able(`if (m.method === "nothing") return;`);
    fs.writeFileSync(busy.code, fs.readFileSync(busy.code, "utf8").replace("return ok({ data: [] })", 'return ok({ data: [{ command: "npm run deploy" }] })'));
    await learnCodexHold(busy.bin);
    const a = await start(busy);
    await a.open(busy.input(""));
    expect(await a.early(busy.input("yes"))).toBe(false);
    const theirs = able();
    fs.writeFileSync(theirs.code, fs.readFileSync(theirs.code, "utf8").replace("return ok({ data: [{ hooks: COMMAND ? [", 'return ok({ data: [{ hooks: COMMAND ? [{ key: "u", eventName: "userPromptSubmit", command: "log", enabled: true, trustStatus: "trusted" }, '));
    await learnCodexHold(theirs.bin);
    const b = await start(theirs);
    await b.open(theirs.input(""));
    expect(await b.early(theirs.input("Hi"))).toBe(false);
    expect([...talk(busy), ...talk(theirs)]).toEqual([]);
  });
  it("never starts early where its tools can't be held or a turn can't be taken back", async () => {
    const plain = able();
    const a = await start(plain);
    await a.open(plain.input(""));
    expect(await a.early(plain.input("Hi"))).toBe(false);
    const old = fakeCodex();
    expect(await learnCodexHold(old.bin)).toBe(false);
    const other = able(), bin = other.bin;
    await learnCodexHold(bin);
    fs.writeFileSync(other.code, fs.readFileSync(other.code, "utf8").replace('? "trusted" : "untrusted"', '? "modified" : "untrusted"'));
    const b = await start(other);
    await b.open(other.input(""));
    expect(await b.early(other.input("Hi"))).toBe(false);
    expect(talk(other)).toEqual([]);
  });
});
