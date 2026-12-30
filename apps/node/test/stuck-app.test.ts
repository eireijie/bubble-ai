/**
 * An AI app that goes silent for good doesn't hold its chat, and one that's only quiet is left alone.
 * Every quiet but healthy state a run has here gets a test; what the apps themselves say of their tools
 * is in packages/adapters/test/heard.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import { ComputerHost } from "../src/computers/index.ts";
import { NodeDaemon } from "../src/daemon.ts";
import { SILENT_MAX_MS, SilenceWatch } from "../src/silence.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T>(fn: () => T | undefined | false | null, ms = 8000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(10)) {
    const v = fn();
    if (v) return v;
  }
  throw new Error("timed out");
};

describe("how long is too long", () => {
  const MIN = 60_000;
  /** a watch whose time passes when the test says so */
  function watch() {
    let at = 1_000_000;
    const w = new SilenceWatch({ now: () => at });
    const pass = (ms: number, step = 30_000) => {
      let stuck = false;
      for (let left = ms; left > 0; left -= step) {
        at += Math.min(step, left);
        stuck = w.look() || stuck;
      }
      return stuck;
    };
    return { w, pass, jump: (ms: number) => ((at += ms), w.look()) };
  }

  it("is two hours without a word, counted from the last one", () => {
    const { w, pass } = watch();
    expect(SILENT_MAX_MS).toBe(120 * MIN);
    expect(pass(119 * MIN)).toBe(false);
    w.heard();
    expect(pass(119 * MIN)).toBe(false);
    expect(pass(2 * MIN)).toBe(true);
  });

  it("isn't counted while a tool or a sub-agent works, however long", () => {
    const { w, pass } = watch();
    w.heard(1);
    expect(pass(30 * 60 * MIN)).toBe(false);
    // more output from it doesn't say the tool ended
    w.heard();
    expect(pass(30 * 60 * MIN)).toBe(false);
    // it did: the app has the whole time again
    w.heard(0);
    expect(pass(119 * MIN)).toBe(false);
    expect(pass(2 * MIN)).toBe(true);
  });

  it("isn't counted while the computer sleeps, and starts over when it wakes", () => {
    const { pass, jump } = watch();
    expect(pass(100 * MIN)).toBe(false);
    expect(jump(9 * 60 * MIN)).toBe(false);
    expect(pass(119 * MIN)).toBe(false);
    // a Mac that wakes for a moment now and then, all night
    for (let i = 0; i < 40; i++) {
      expect(jump(20 * MIN)).toBe(false);
      expect(pass(MIN)).toBe(false);
    }
    expect(pass(121 * MIN)).toBe(true);
  });

  it("isn't thrown off by a clock that's set back", () => {
    const { pass, jump } = watch();
    expect(pass(60 * MIN)).toBe(false);
    expect(jump(-24 * 60 * MIN)).toBe(false);
    expect(pass(119 * MIN)).toBe(false);
  });
});

describe("a run on a device", () => {
  let dir: string;
  let server: http.Server;
  let wss: WebSocketServer;
  let daemon: NodeDaemon;
  let ws: WebSocket;
  let got: any[];
  /** what each run's app was given, by the run's name */
  let inputs: Record<string, RunInput>;
  let finish: Record<string, (text: string) => void>;
  let logged: string[];
  /** how long the hub takes to say who the agent is */
  let slow = 0;

  const agent = { id: "a1", handle: "harvey", name: "Harvey", harness: "custom", settings: {} };
  const standIn: HarnessAdapter = {
    id: "custom",
    label: "Stand-in",
    binary: "true",
    async run(input, onEvent) {
      const id = input.mcp!.env!.BUBBLE_RUN;
      inputs[id] = input;
      const finalText = await new Promise<string>((resolve, reject) => {
        finish[id] = resolve;
        // "deaf": stuck so badly that it doesn't hear it's being stopped either
        if (!input.prompt.includes("deaf")) input.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
      });
      onEvent({ type: "text", text: finalText });
      return { finalText, sessionId: "s" };
    },
  };
  const give = (runId: string, prompt = "hi", more: object = {}) => ws.send(JSON.stringify({ type: "run", run: { runId, agentId: "a1", channelId: "c1", threadId: null, prompt, hop: 0, ...more } }));
  const failed = (runId: string) => got.find((m) => m.type === "run_failed" && m.runId === runId);
  const over = (runId: string) => got.some((m) => (m.type === "run_done" || m.type === "run_failed") && m.runId === runId);

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-stuck-"));
    got = [];
    inputs = {};
    finish = {};
    logged = [];
    slow = 0;
    server = http.createServer(async (req, res) => {
      if (req.url === "/api/node/agents") await wait(slow);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(req.url === "/api/node/agents" ? [agent] : { token: "t" }));
    });
    wss = new WebSocketServer({ server });
    wss.on("connection", (c) => {
      ws = c;
      c.on("message", (raw) => got.push(JSON.parse(raw.toString())));
      c.send(JSON.stringify({ type: "welcome", nodeId: "n1", vms: 0 }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    daemon = new NodeDaemon({ hub: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "t", name: "laptop", dir, noPrepare: true, shareFiles: false, discoverHome: dir, silentMs: 600, stuckMs: 200 }, (m) => logged.push(m), { custom: standIn }, new ComputerHost({ dir, log: () => {} }));
    Object.assign(daemon, { apple: null });
    Object.assign(daemon.computers, { capabilities: async () => ({ platform: "darwin", arch: "arm64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" } }) });
    daemon.start();
    await until(() => got.some((m) => m.type === "hello"));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await daemon.stop(200);
    ws.terminate();
    wss.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it.each(["silent", "deaf"])("is ended when its app goes %s, says so plainly, and the next in its chat goes on", async (how) => {
    give("r1", how);
    give("r2", "are you back?");
    expect(await until(() => failed("r1"))).toMatchObject({ error: "Harvey stopped responding, so this was ended. It may have done part of it already.", reason: "error" });
    await until(() => inputs.r2);
    finish.r2("I am.");
    await until(() => got.some((m) => m.type === "run_done" && m.runId === "r2" && m.finalText === "I am."));
    // nothing the first one still says goes anywhere
    const before = got.length;
    finish.r1("late words");
    await wait(100);
    expect(got.slice(before).filter((m) => m.runId === "r1")).toEqual([]);
    expect(got.filter((m) => m.type === "run_failed" && m.runId === "r1")).toHaveLength(1);
  });

  it("isn't ended while its app says anything at all, also what nobody is shown", async () => {
    give("r1");
    await until(() => inputs.r1);
    for (const end = Date.now() + 2000; Date.now() < end; await wait(50)) inputs.r1.heard!();
    expect(over("r1")).toBe(false);
    finish.r1("Done.");
    await until(() => over("r1"));
    expect(failed("r1")).toBeUndefined();
  });

  it("isn't ended while a tool or a sub-agent works without a word: a build, a download, a card somebody hasn't answered", async () => {
    give("r1");
    await until(() => inputs.r1);
    inputs.r1.heard!(1);
    await wait(2000);
    expect(over("r1")).toBe(false);
    inputs.r1.heard!(0);
    finish.r1("Built.");
    await until(() => got.some((m) => m.type === "run_done" && m.runId === "r1"));
  });

  it("doesn't count the time it waits for its turn", async () => {
    give("r1");
    give("r2");
    await until(() => inputs.r1);
    inputs.r1.heard!(1);
    await wait(2000);
    expect(over("r2")).toBe(false);
    finish.r1("ok");
    await until(() => inputs.r2);
    finish.r2("ok too");
    await until(() => got.some((m) => m.type === "run_done" && m.runId === "r2"));
  });

  it("doesn't count the time it takes to set up, nor what comes after its answer", async () => {
    slow = 1500;
    give("r1");
    await until(() => inputs.r1);
    expect(over("r1")).toBe(false);
    finish.r1("Set up at last.");
    await until(() => got.some((m) => m.type === "run_done" && m.runId === "r1"));
    // nobody writes for a while: there's no run to end, and the next one goes as usual
    slow = 0;
    await wait(1500);
    give("r2");
    await until(() => inputs.r2);
    finish.r2("Here.");
    await until(() => got.some((m) => m.type === "run_done" && m.runId === "r2"));
    expect(got.filter((m) => m.type === "run_failed")).toEqual([]);
  });

  it("goes on while the hub is away, and what it says is told once it's back", async () => {
    give("r1");
    await until(() => inputs.r1);
    inputs.r1.heard!(1);
    ws.terminate();
    await until(() => got.filter((m) => m.type === "hello").length === 2);
    inputs.r1.heard!(0);
    finish.r1("Still here.");
    await until(() => got.some((m) => m.type === "run_done" && m.runId === "r1"));
    expect(failed("r1")).toBeUndefined();
  });

  it("still stops as before when a person says so", async () => {
    give("r1");
    await until(() => inputs.r1);
    ws.send(JSON.stringify({ type: "cancel", runId: "r1" }));
    expect(await until(() => failed("r1"))).toMatchObject({ error: "cancelled" });
  });
});
