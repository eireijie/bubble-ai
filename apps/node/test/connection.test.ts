/** What a device does when its connection to the hub dies, against a hub played by this file. */
import { afterEach, beforeEach, expect, it } from "vitest";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { HarnessAdapter } from "@bubble-ai/adapters";
import { DEVICE_QUIT } from "@bubble-ai/core";
import { ComputerHost } from "../src/computers/index.ts";
import { NodeDaemon } from "../src/daemon.ts";

let dir: string;
let server: http.Server;
let wss: WebSocketServer;
let daemon: NodeDaemon;
/** every connection the device made, with what it said on it */
let lines: { ws: WebSocket; got: any[] }[] = [];
/** questions the hub leaves unanswered, as over a dead connection */
let hang = 0;
let began: string[] = [];
let finish: Record<string, (text: string) => void> = {};

const agent = { id: "a1", handle: "ada", name: "Ada", harness: "custom", settings: {} };
const standIn: HarnessAdapter = {
  id: "custom",
  label: "Stand-in",
  binary: "true",
  async run(input) {
    const id = input.mcp!.env!.BUBBLE_RUN;
    began.push(id);
    const finalText = await new Promise<string>((resolve, reject) => {
      finish[id] = resolve;
      input.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
    });
    return { finalText, sessionId: "s" };
  },
};
const until = async <T>(fn: () => T | undefined | false | null, ms = 4000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) {
    const v = fn();
    if (v) return v;
  }
  throw new Error("timed out");
};
const hello = (n: number) => until(() => lines[n]?.got.find((m) => m.type === "hello"));
const give = (ws: WebSocket, runId: string, channelId = "c1") => ws.send(JSON.stringify({ type: "run", run: { runId, agentId: "a1", channelId, threadId: null, prompt: "hi", hop: 0 } }));

function make() {
  const d = new NodeDaemon({ hub: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "t", name: "laptop", dir, noPrepare: true, shareFiles: false, discoverHome: dir, beatMs: 100 }, () => {}, { custom: standIn }, new ComputerHost({ dir, log: () => {} }));
  Object.assign(d, { apple: null });
  Object.assign(d.computers, { capabilities: async () => ({ platform: "darwin", arch: "arm64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" } }) });
  return d;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-conn-"));
  lines = [];
  began = [];
  finish = {};
  hang = 0;
  server = http.createServer((req, res) => {
    if (hang > 0) return void hang--;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url === "/api/node/agents" ? [agent] : { token: "t" }));
  });
  wss = new WebSocketServer({ server, autoPong: false } as never);
  wss.on("connection", (ws) => {
    const line = { ws, got: [] as any[] };
    lines.push(line);
    ws.on("message", (raw) => line.got.push(JSON.parse(raw.toString())));
    ws.on("ping", (data) => pong && ws.pong(data));
    ws.send(JSON.stringify({ type: "welcome", nodeId: "n1", vms: 0 }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  daemon = make();
});
let pong = true;
afterEach(async () => {
  pong = true;
  await daemon.stop(200);
  for (const l of lines) l.ws.terminate();
  wss.close();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it("connects again by itself when the hub goes quiet without closing", async () => {
  daemon.start();
  await hello(0);
  await new Promise((r) => setTimeout(r, 500));
  expect(lines).toHaveLength(1); // answered, so it stays
  pong = false;
  await until(() => lines.length === 2);
});

it("keeps the connection when the device itself was too busy to look", async () => {
  daemon.start();
  await hello(0);
  let dropped = false;
  lines[0].ws.on("close", () => (dropped = true));
  for (const end = Date.now() + 700; Date.now() < end; ); // seven checks' worth, blocking everything
  await new Promise((r) => setTimeout(r, 400));
  expect(dropped).toBe(false);
});

it("says which runs it still has, and repeats an answer the hub may not have heard", async () => {
  daemon.start();
  await hello(0);
  give(lines[0].ws, "r1", "c1");
  give(lines[0].ws, "r2", "c2"); // waits behind r1
  await until(() => began.includes("r1"));
  pong = false; // from here nothing is confirmed
  finish.r1("done one");
  await until(() => lines[0].got.some((m) => m.type === "run_done" && m.runId === "r1"));
  await until(() => began.includes("r2"));
  await until(() => lines.length >= 2);
  pong = true;
  const n = lines.length - 1;
  expect((await hello(n)).runs.sort()).toEqual(["r1", "r2"]);
  expect(await until(() => lines[n].got.find((m) => m.type === "run_done"))).toMatchObject({ runId: "r1", finalText: "done one" });
  // confirmed now: a later connection doesn't hear it again
  await new Promise((r) => setTimeout(r, 200));
  lines[n].ws.terminate();
  expect((await hello(n + 1)).runs).toEqual(["r2"]);
});

it("after a crash, says what it had begun until the hub has heard it", async () => {
  const file = path.join(dir, "working.json");
  daemon.start();
  await hello(0);
  give(lines[0].ws, "r1", "c1");
  give(lines[0].ws, "r2", "c2"); // never gets its turn
  await until(() => began.includes("r1"));
  expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual(["r1"]);
  // the crash: the same folder, a new process, and a hub that doesn't answer at first
  const crashed = daemon;
  Object.assign(crashed, { send: () => {} });
  await fs.copyFile(file, file + ".kept");
  await crashed.stop(200);
  await fs.rename(file + ".kept", file);
  pong = false;
  daemon = make();
  daemon.start();
  expect(await hello(1)).toMatchObject({ runs: [], cut: ["r1"] });
  pong = true;
  lines[1].ws.terminate();
  expect(await hello(2)).toMatchObject({ runs: [], cut: ["r1"] });
  await until(() => fsSync.readFileSync(file, "utf8") === "[]");
  // an ordinary answer leaves nothing behind either
  give(lines[2].ws, "r3", "c1");
  await until(() => began.includes("r3"));
  finish.r3("done");
  await until(() => lines[2].got.some((m) => m.type === "run_done" && m.runId === "r3"));
  await until(() => fsSync.readFileSync(file, "utf8") === "[]");
});

it("never starts a run that was stopped while it waited its turn", async () => {
  daemon.start();
  await hello(0);
  give(lines[0].ws, "r1", "c1");
  give(lines[0].ws, "r2", "c2");
  await until(() => began.includes("r1"));
  lines[0].ws.send(JSON.stringify({ type: "cancel", runId: "r2" }));
  await until(() => lines[0].got.some((m) => m.type === "run_failed" && m.runId === "r2" && m.error === "cancelled"));
  finish.r1("ok");
  await until(() => lines[0].got.some((m) => m.type === "run_done" && m.runId === "r1"));
  await new Promise((r) => setTimeout(r, 100));
  expect(began).toEqual(["r1"]);
});

it.each([["stopped", () => daemon.stop(200)], ["quit with no time to stop", () => daemon.leave()]] as const)("says goodbye when it's %s, so nobody is told that it's gone", async (_, end) => {
  daemon.start();
  await hello(0);
  const bye = new Promise((r) => lines[0].ws.on("close", (code, why) => r([code, why.toString()])));
  await end();
  expect(await bye).toEqual([1000, DEVICE_QUIT]);
  await new Promise((r) => setTimeout(r, 300));
  expect(lines).toHaveLength(1);
});

it("asks again when a question to the hub is never answered", async () => {
  hang = 1; // its first question goes nowhere
  daemon.start();
  await until(() => lines[0]?.got.find((m) => m.type === "hello"), 8000);
}, 12_000);
