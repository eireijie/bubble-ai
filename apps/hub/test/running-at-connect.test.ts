import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { WispClient } from "@bubble-ai/sdk";
import type { ClientEvent } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { makeRoomFor } from "./room.ts";

vi.setConfig({ testTimeout: 30_000 });

let dir: string;
let hub: Hub;
let url: string;
let close: () => Promise<void>;
let owner: WispClient;
let ownerToken: string;
let device: WebSocket;
const runs: { runId: string; channelId: string }[] = [];
let scout: string;
let dm: string;

const signIn = async (email: string) => (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) })).json()).token as string;
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
  expect(ok()).toBe(true);
};
/** What a page hears first, up to a quiet moment: the order matters, "ready" clears what it knew. */
const connect = async (token: string) => {
  const ws = new WebSocket(url.replace("http", "ws") + "/ws");
  const heard: (ClientEvent | { type: "ready" })[] = [];
  ws.on("message", (d) => heard.push(JSON.parse(String(d))));
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ type: "auth", token }));
  await until(() => heard.some((e) => e.type === "ready"));
  await new Promise((r) => setTimeout(r, 150));
  ws.close();
  return heard;
};
const running = (heard: { type: string }[]) => heard.find((e) => e.type === "running") as Extract<ClientEvent, { type: "running" }> | undefined;
const tool = (runId: string, name: string, input: unknown = {}) => device.send(JSON.stringify({ type: "run_event", runId, event: { type: "tool_call", name, input } }));

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-running-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  ownerToken = (await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json()).token;
  owner = new WispClient({ url, token: ownerToken });
  for (const [email, name, role] of [["m@example.com", "Mem", "member"], ["g@example.com", "Gus", "guest"]]) await owner.request("POST", "/api/members", { email, name, password: "password123", role });
  const node = await owner.request("POST", "/api/nodes", { name: "box" });
  scout = (await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "custom", nodeId: node.node.id })).id;
  dm = (await owner.request("POST", `/api/dm/${scout}`)).id;
  device = new WebSocket(url.replace("http", "ws") + "/ws/node", { headers: { authorization: `Bearer ${node.token}` } });
  device.on("message", (d) => { const m = JSON.parse(String(d)); if (m.type === "run") runs.push(m.run); });
  await new Promise((r) => device.on("open", r));
  device.send(JSON.stringify({ type: "hello", nodeName: "box", agents: [scout] }));
  await until(() => hub.isNodeOnline(node.node.id));
});
afterAll(async () => {
  device.close();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("a page that connects while agents work", () => {
  it("hears nothing about it when nobody does", async () => {
    await until(() => runs.length === 0);
    expect(running(await connect(ownerToken))).toBeUndefined();
  });

  it("is told what each is on, right after ready, and not once it's done", async () => {
    await owner.request("POST", `/api/channels/${dm}/messages`, { body: "Check two suppliers" });
    await until(() => runs.length === 1);
    const { runId } = runs[0];
    tool(runId, "Read", { file_path: "a.md" });
    tool(runId, "WebSearch", { query: "chicken thighs" });
    device.send(JSON.stringify({ type: "run_event", runId, event: { type: "text", text: "Two are " } }));
    await until(() => (hub as any).live.get(runId)?.text === "Two are ");
    const heard = await connect(ownerToken);
    expect(heard.slice(0, 2).map((e) => e.type)).toEqual(["ready", "running"]);
    expect(running(heard)!.runs).toEqual([{ runId, agentId: scout, channelId: dm, threadId: null, threadPath: [], text: "Two are ", tools: ["Read", "WebSearch"], last: { name: "WebSearch", input: { query: "chicken thighs" } } }]);
    // someone else's chat with an agent stays theirs
    expect(running(await connect(await signIn("m@example.com")))).toBeUndefined();
    device.send(JSON.stringify({ type: "run_done", runId, finalText: "Two are cheaper." }));
    await until(() => hub.store.run(runId)?.status === "done");
    expect(running(await connect(ownerToken))).toBeUndefined();
  });

  it("tells a guest of work in a room they're in, but not of computers, as with the events", async () => {
    const guest = hub.store.members(hub.store.firstWorkspace()!.id).find((m) => m.name === "Gus")!;
    const room = (await makeRoomFor(hub, owner, { name: "kitchen", members: [{ kind: "user", id: guest.id }, { kind: "agent", id: scout }] })).data.id;
    await owner.request("POST", `/api/channels/${room}/messages`, { body: "@scout look" });
    await until(() => runs.some((r) => r.channelId === room));
    const { runId } = runs.find((r) => r.channelId === room)!;
    tool(runId, "WebSearch");
    tool(runId, "computer_screenshot");
    await until(() => (hub as any).live.get(runId)?.parts.length === 2);
    expect(running(await connect(ownerToken))!.runs[0].last!.name).toBe("computer_screenshot");
    expect(running(await connect(await signIn("g@example.com")))!.runs[0]).toMatchObject({ runId, tools: ["WebSearch"], last: null });
    device.send(JSON.stringify({ type: "run_done", runId, finalText: "ok" }));
  });
});
