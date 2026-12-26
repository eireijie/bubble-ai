import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { HOME_KEY, SHARED_KEY, homeDevice, placeWaitingAgents, sharedComputer } from "../src/shared-computer.ts";
import { grantLocalDevice, REQUEST_FILE } from "../src/local-device.ts";
import { makeRoomFor } from "./room.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: WispClient;
let member: WispClient;
let ws: string;
let a: string; // oldest device
let b: string;
let c: string;
let memberNode: string;

const caps = (vm = true) => ({ platform: "linux", arch: "x64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: vm, detail: "" } });
const status = async (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 0);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-step1-kinds-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ws = hub.store.firstWorkspace()!.id;
  await makeRoomFor(hub, owner, { name: "general" });
  a = (await owner.request("POST", "/api/nodes", { name: "a-box" })).node.id;
  b = (await owner.request("POST", "/api/nodes", { name: "b-box" })).node.id;
  c = (await owner.request("POST", "/api/nodes", { name: "c-box" })).node.id;
  for (const n of [a, b, c]) hub.store.setNodeCapabilities(n, caps());
  await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
  const login = await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "m@example.com", password: "password123" }) })).json();
  member = new WispClient({ url, token: login.token });
  memberNode = (await member.request("POST", "/api/nodes", { name: "m-laptop" })).node.id;
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("explicit device kinds", () => {
  it("lists kind (null until set) and effectiveKind, with the oldest owner device counted as the server", async () => {
    const nodes = await owner.request("GET", "/api/nodes");
    const byId = Object.fromEntries(nodes.map((n: { id: string }) => [n.id, n]));
    expect(byId[a]).toMatchObject({ kind: null, effectiveKind: "server" });
    expect(byId[b]).toMatchObject({ kind: null, effectiveKind: "personal" });
    const onboarding = await owner.request("GET", "/api/onboarding");
    expect(onboarding.devices.find((d: { id: string }) => d.id === b)).toMatchObject({ kind: null, effectiveKind: "personal" });
  });

  it("lets a device's owner pick personal, compute or thin", async () => {
    expect(await owner.request("PATCH", `/api/nodes/${b}`, { kind: "compute" })).toMatchObject({ kind: "compute", effectiveKind: "compute" });
    expect(await owner.request("PATCH", `/api/nodes/${b}`, { kind: "personal" })).toMatchObject({ kind: "personal" });
    expect(await owner.request("PATCH", `/api/nodes/${b}`, { kind: null })).toMatchObject({ kind: null, effectiveKind: "personal" });
    expect(await status(owner.request("PATCH", `/api/nodes/${b}`, { kind: "bogus" }))).toBe(400);
  });

  it("keeps someone else's device to its owner, and the server to a workspace owner", async () => {
    expect(await status(member.request("PATCH", `/api/nodes/${a}`, { kind: "compute" }))).toBe(403);
    expect(await status(member.request("PATCH", `/api/nodes/${memberNode}`, { kind: "server" }))).toBe(403);
    expect(await member.request("PATCH", `/api/nodes/${memberNode}`, { kind: "compute" })).toMatchObject({ kind: "compute" });
    // a workspace owner may make a member's device the server, and undo it
    expect(await owner.request("PATCH", `/api/nodes/${memberNode}`, { kind: "server" })).toMatchObject({ kind: "server" });
    expect(await status(member.request("PATCH", `/api/nodes/${memberNode}`, { kind: "personal" }))).toBe(403);
    expect(await owner.request("PATCH", `/api/nodes/${memberNode}`, { kind: null })).toMatchObject({ kind: null });
    await owner.request("PATCH", `/api/nodes/${a}`, { kind: null });
  });

  it("allows one server: setting it stores the home device and clears the old one", async () => {
    await owner.request("PATCH", `/api/nodes/${b}`, { kind: "server" });
    expect(hub.store.setting(ws, HOME_KEY)).toBe(b);
    await owner.request("PATCH", `/api/nodes/${c}`, { kind: "server" });
    expect(hub.store.setting(ws, HOME_KEY)).toBe(c);
    expect(hub.store.node(b)!.kind).toBeNull();
    expect(hub.store.nodes(ws).filter((n) => n.kind === "server").map((n) => n.id)).toEqual([c]);
    expect(homeDevice(hub.store, ws)).toBe(c);
    // an explicit server wins over a saved home device
    hub.store.setSetting(ws, HOME_KEY, a);
    expect(homeDevice(hub.store, ws)).toBe(c);
    hub.store.setNodeKind(c, null);
    expect(homeDevice(hub.store, ws)).toBe(a);
  });

  it("hosts the shared computer on a compute device before the home device, and never on a thin one", async () => {
    hub.store.setSetting(ws, HOME_KEY, a);
    hub.store.setNodeKind(b, "compute");
    const made = sharedComputer(hub, ws, { by: null })!;
    expect(made.nodeId).toBe(b);
    await hub.computers.remove(made);
    hub.store.setSetting(ws, SHARED_KEY, null);
    hub.store.setNodeKind(b, "thin");
    hub.store.setNodeKind(a, "thin");
    const next = sharedComputer(hub, ws, { by: null })!;
    expect(next.nodeId).toBe(c);
    await hub.computers.remove(next);
    hub.store.setSetting(ws, SHARED_KEY, null);
    hub.store.setNodeKind(c, "thin");
    expect(sharedComputer(hub, ws, { by: null })).toBeNull();
    for (const n of [a, b, c]) hub.store.setNodeKind(n, null);
  });

  it("refuses thin devices for agents and computers", async () => {
    await owner.request("PATCH", `/api/nodes/${b}`, { kind: "thin" });
    expect(await status(owner.request("POST", "/api/agents", { handle: "thinny", name: "Thinny", harness: "custom", nodeId: b }))).toBe(409);
    const fine = await owner.request("POST", "/api/agents", { handle: "fine", name: "Fine", harness: "custom", nodeId: c });
    expect(await status(owner.request("PATCH", `/api/agents/${fine.id}`, { nodeId: b }))).toBe(409);
    expect(hub.store.agent(fine.id)!.nodeId).toBe(c);
    expect(await status(owner.request("POST", "/api/computers", { kind: "vm", nodeId: b, name: "nope" }))).toBe(409);
    // a thin device is skipped for agents waiting for a device
    const waiting = await owner.request("POST", "/api/agents", { handle: "waits", name: "Waits", harness: "codex" });
    hub.store.updateAgent(waiting.id, { settings: { ...hub.store.agent(waiting.id)!.settings, waitsForDevice: true } });
    expect(placeWaitingAgents(hub, ws, b)).toEqual([]);
    expect(hub.store.agent(waiting.id)!.nodeId).toBeNull();
    // nor does it go to whichever device connects: only the Bubble server's own
    expect(placeWaitingAgents(hub, ws, c)).toEqual([]);
    hub.store.setSetting(ws, HOME_KEY, c);
    expect(placeWaitingAgents(hub, ws, c)).toContain(waiting.id);
  });

  it("never moves a chat onto a thin device", async () => {
    const ag = hub.store.agent((await owner.request("GET", "/api/agents")).find((x: { handle: string }) => x.handle === "fine").id)!;
    hub.store.updateAgent(ag.id, { settings: { ...ag.settings, useDevices: { [b]: "ask" } } });
    const ch = hub.store.channelByName(ws, "general")!;
    expect(() => hub.placements.suggest(hub.store.agent(ag.id)!, "b-box", "notes", "heavy", { channelId: ch.id, threadId: null })).toThrow(/thin/);
  });

  it("drops chat placements on a device when it becomes thin", async () => {
    const e = (await owner.request("POST", "/api/nodes", { name: "e-box" })).node.id;
    const ag = hub.store.agentByHandle(ws, "fine")!;
    const ch = hub.store.channelByName(ws, "general")!;
    hub.store.db.prepare("INSERT INTO chat_placements (agent_id, channel_id, node_id, stamp, created_at) VALUES (?, ?, ?, 's', ?)").run(ag.id, ch.id, e, new Date().toISOString());
    expect(hub.placements.nodeFor(ag, { agentId: ag.id, channelId: ch.id })).toBe(e);
    await owner.request("PATCH", `/api/nodes/${e}`, { kind: "thin" });
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM chat_placements WHERE node_id = ?").get(e)).toEqual({ n: 0 });
    expect(hub.placements.nodeFor(ag, { agentId: ag.id, channelId: ch.id })).toBe(ag.nodeId);
  });

  it("refuses to make a device thin while agents or computers are on it, naming them", async () => {
    const d = (await owner.request("POST", "/api/nodes", { name: "d-box" })).node.id;
    hub.store.setNodeCapabilities(d, caps());
    await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "custom", nodeId: d });
    const vm = hub.store.createComputer({ workspaceId: ws, name: "Shared computer", kind: "vm", nodeId: d, config: { shared: true }, status: "stopped" });
    const err = await owner.request("PATCH", `/api/nodes/${d}`, { kind: "thin" }).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/Move Scout and Shared computer off this device first\./);
    expect(hub.store.node(d)!.kind).toBeNull();
    hub.store.deleteComputer(vm.id);
  });

  it("marks the hub's own computer as the server when it registers", async () => {
    const local = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-step1-local-"));
    const built = await buildHub({ dataDir: local, setupCode: false });
    try {
      await built.app.listen({ port: 0, host: "127.0.0.1" });
      const base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
      await fetch(base + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "x@example.com", name: "X", password: "password123" }) });
      writeFileSync(path.join(local, REQUEST_FILE), JSON.stringify({ name: "home-mac" }));
      expect(grantLocalDevice(built.hub, local, 4747)).toBe(true);
      const w = built.hub.store.firstWorkspace()!.id;
      expect(built.hub.store.nodes(w)[0]).toMatchObject({ name: "home-mac", kind: "server" });
    } finally {
      await built.app.close();
      await fs.rm(local, { recursive: true, force: true });
    }
  });
});
