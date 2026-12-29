/** What the hub does with a device's runs, and when its connection dies, comes back, or is taken away. */
import { afterAll, beforeAll, beforeEach, afterEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { DEVICE_FORGOTTEN } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let hub: Hub;
let base: string;
let owner = "";
let nodeId = "";
let token = "";
let agentId = "";
let dm = "";
const open: Device[] = [];

const api = async (method: string, url: string, body?: unknown) => {
  const r = await built.app.inject({ method: method as never, url, headers: owner ? { authorization: `Bearer ${owner}` } : {}, ...(body === undefined ? {} : { payload: body as never }) });
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json() as any;
};
const until = async <T>(fn: () => T | undefined | false | null, ms = 3000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) {
    const v = fn();
    if (v) return v;
  }
  throw new Error("timed out");
};

interface Device {
  ws: WebSocket;
  got: any[];
  closed: number | null;
  why: string;
  say: (m: unknown) => void;
  runs: () => string[];
}
const caps = { type: "capabilities", capabilities: { platform: "darwin", arch: "arm64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" } } };

/** A device on the wire. `runs`: what it says it still has; undefined is a device from before it said. */
async function device(runs?: string[], opts: { autoPong?: boolean } = {}, cut?: string[]): Promise<Device> {
  const ws = new WebSocket(`${base.replace("http", "ws")}/ws/node`, { headers: { authorization: `Bearer ${token}` }, ...opts } as never);
  const d: Device = { ws, got: [], closed: null, why: "", say: (m) => ws.send(JSON.stringify(m)), runs: () => d.got.filter((m) => m.type === "run").map((m) => m.run.runId) };
  open.push(d);
  ws.on("message", (raw) => d.got.push(JSON.parse(raw.toString())));
  ws.on("close", (code, why) => ((d.closed = code), (d.why = why.toString())));
  await until(() => d.got.some((m) => m.type === "welcome"));
  d.say({ type: "hello", nodeName: "laptop", agents: [], ...(runs ? { runs } : {}), ...(cut ? { cut } : {}) });
  d.say(caps);
  return d;
}
const gone = async (d: Device) => {
  d.ws.terminate();
  await until(() => !hub.isNodeOnline(nodeId));
};
const given = (d: Device) => until(() => d.runs()[0]);
const ask = async (body = "Tidy the notes") => (await api("POST", `/api/channels/${dm}/messages`, { body })).id as string;
const run = (id: string) => hub.store.run(id)!;
const failures = () => hub.store.messages(dm, { limit: 20 }).flatMap((m) => m.parts).filter((p) => p.type === "run_failed") as { runId: string; retry?: boolean; why?: string }[];

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-devconn-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`;
  owner = (await api("POST", "/api/setup", { email: "o@example.test", name: "Olive", password: "Synthetic-1234!", features: "everything" })).token;
});
beforeEach(async () => {
  const made = await api("POST", "/api/nodes", { name: "laptop" });
  nodeId = made.node.id;
  token = made.token;
  agentId = (await api("POST", "/api/agents", { name: "Ada", handle: `ada${Date.now()}`, harness: "custom", nodeId, greet: "later" })).id;
  dm = (await api("POST", `/api/dm/${agentId}`)).id;
});
afterEach(async () => {
  for (const d of open.splice(0)) d.ws.terminate();
  if (hub.store.node(nodeId)) await api("DELETE", `/api/nodes/${nodeId}`);
});
afterAll(async () => {
  await built.app.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it("drops a device that stops answering, and keeps one that answers", async () => {
  const quiet = await device([], { autoPong: false });
  hub.beat();
  hub.beat();
  expect(hub.isNodeOnline(nodeId)).toBe(true);
  hub.beat();
  await until(() => !hub.isNodeOnline(nodeId));
  await until(() => quiet.closed !== null);

  const lively = await device([]);
  for (let i = 0; i < 5; i++) {
    hub.beat();
    await new Promise((r) => setTimeout(r, 30));
  }
  expect(lively.closed).toBeNull();
  expect(hub.isNodeOnline(nodeId)).toBe(true);
});

it("sends a request again, once, when the device never began it", async () => {
  const first = await device([]);
  await ask();
  const id = await given(first);
  await gone(first);
  const second = await device([]);
  await until(() => second.runs().includes(id));
  expect(run(id).status).toBe("running");
  expect(failures()).toEqual([]);
  // it went down with that one too: not a third time
  await gone(second);
  const third = await device([]);
  await until(() => run(id).status === "failed");
  expect(third.runs()).toEqual([]);
  expect(failures()).toMatchObject([{ runId: id, retry: true }]);
});

it("leaves a reply with the device it was given to when its chat has moved to another one since", async () => {
  const first = await device([]);
  await ask();
  const id = await given(first);
  const desk = await api("POST", "/api/nodes", { name: "desk" });
  hub.store.db.prepare("INSERT INTO chat_placements (agent_id, channel_id, node_id, stamp, handoff, handoff_pending, created_at) VALUES (?, ?, ?, 'moved', '', 0, ?)").run(agentId, dm, desk.node.id, new Date().toISOString());
  const laptop = token;
  token = desk.token;
  // the other one has never heard of it: that doesn't start it again there, nor end it
  const second = await device([]);
  token = laptop;
  await until(() => hub.isNodeOnline(desk.node.id));
  await new Promise((r) => setTimeout(r, 80));
  expect(second.runs()).toEqual([]);
  expect(run(id).status).toBe("running");
  first.say({ type: "run_done", runId: id, finalText: "Tidied here." });
  await until(() => run(id).status === "done");
  expect(failures()).toEqual([]);
  await api("DELETE", `/api/nodes/${desk.node.id}`);
});

it("says so in the chat when work was cut off, and never does it over by itself", async () => {
  const first = await device([]);
  await ask();
  const id = await given(first);
  first.say({ type: "run_event", runId: id, event: { type: "tool_call", name: "send_email", input: {} } });
  await until(() => hub.store.runningRuns().some((r) => r.begun));
  await gone(first);
  const second = await device([]);
  await until(() => run(id).status === "failed");
  expect(second.runs()).toEqual([]);
  expect(failures()).toMatchObject([{ runId: id, retry: true, why: "laptop stopped or restarted while Ada was working on this." }]);
  // and the next message is answered as usual
  await ask("And now?");
  await until(() => second.runs().length === 1);
});

it("takes the device's word that it had begun, even with nothing heard about it", async () => {
  const first = await device([]);
  await ask();
  const id = await given(first);
  await gone(first);
  const second = await device([], {}, [id]);
  await until(() => run(id).status === "failed");
  expect(second.runs()).toEqual([]);
  expect(failures()).toMatchObject([{ runId: id, retry: true }]);
});

it("leaves work the device still has alone, and takes its answer", async () => {
  const first = await device([]);
  await ask();
  const id = await given(first);
  await gone(first);
  const second = await device([id]);
  await until(() => hub.isNodeOnline(nodeId));
  second.say({ type: "run_done", runId: id, finalText: "Tidied." });
  await until(() => run(id).status === "done");
  // said twice because the device couldn't tell whether it was heard: one answer
  second.say({ type: "run_done", runId: id, finalText: "Tidied." });
  await new Promise((r) => setTimeout(r, 50));
  expect(hub.store.messages(dm, { limit: 20 }).filter((m) => m.body === "Tidied.")).toHaveLength(1);
  expect(second.runs()).toEqual([]);
});

it("stops on the device what was stopped while it was away", async () => {
  const first = await device([]);
  await ask();
  const id = await given(first);
  await gone(first);
  await api("POST", `/api/runs/${id}/cancel`);
  const second = await device([id]);
  await until(() => second.got.some((m) => m.type === "cancel" && m.runId === id));
  expect(run(id).status).toBe("cancelled");
});

it("says it used your computer once, after the answer", async () => {
  await api("PATCH", `/api/agents/${agentId}`, { settings: { useDevices: { [nodeId]: "tell" } } });
  const d = await device([]);
  await ask();
  const id = await given(d);
  const said = () => hub.store.messages(dm, { limit: 20 }).map((m) => m.parts.find((p) => p.type === "notice")?.text ?? m.body);
  for (const name of ["one", "two", "three"]) {
    hub.deviceUse.noteUse(id, nodeId);
    d.say({ type: "run_event", runId: id, event: { type: "tool_call", name, input: {} } });
  }
  await new Promise((r) => setTimeout(r, 100));
  expect(said().filter((t) => t.includes("used your"))).toEqual([]);
  d.say({ type: "run_done", runId: id, finalText: "All tidy." });
  await until(() => said().some((t) => t.includes("used your")));
  await new Promise((r) => setTimeout(r, 50));
  const lines = said().filter((t) => t === "All tidy." || t.includes("used your"));
  expect(lines).toHaveLength(2);
  expect(lines.filter((t) => t.includes("used your laptop"))).toHaveLength(1);
});

it("changes nothing for an older device that doesn't say what it has", async () => {
  const first = await device();
  await ask();
  const id = await given(first);
  await gone(first);
  const second = await device();
  await new Promise((r) => setTimeout(r, 80));
  expect(run(id).status).toBe("running");
  expect(second.runs()).toEqual([]);
});

it("hangs up on a removed device, tells it that it was forgotten, and says what happened to its work", async () => {
  const d = await device([]);
  await ask();
  const id = await given(d);
  await api("DELETE", `/api/nodes/${nodeId}`);
  await until(() => d.closed === 4401);
  expect(d.why).toBe(DEVICE_FORGOTTEN);
  expect(run(id).status).toBe("failed");
  expect(failures()).toMatchObject([{ why: "laptop was removed while Ada was on this." }]);
  // its only device: Ada waits for the next one, this one added again included
  expect(hub.store.agent(agentId)).toMatchObject({ nodeId: null, settings: { waitsForDevice: true } });
});
