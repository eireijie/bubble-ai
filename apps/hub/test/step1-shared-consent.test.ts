import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { saveAgentDefaults } from "../src/agent-defaults.ts";
import { SHARED_KEY, adoptShared, mayShareOnDemand, shareOnDemand, sharedComputers } from "../src/shared-computer.ts";
import { makeRoomFor } from "./room.ts";
import type { Hub } from "../src/hub.ts";

/**
 * Every new shared computer, however it's asked for (/shared, /shared/new, a new agent, a task that
 * needs a screen, adopting older agents), needs the device owner's say-so: the device is the
 * asker's own or its owner shared it. Marking a device Server is not sharing it.
 */

let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let url: string;
let owner: WispClient;
let owner2: WispClient;
let member: WispClient;
let ws: string;
let ownerId: string;
let owner2Id: string;
/** The owner's own device: can't run VMs until a test says so. */
let mine: string;
/** A member's device, not shared. */
let memberDev: string;
/** The second owner's device, not shared. */
let owner2Dev: string;

const caps = (vm = true) => ({ platform: "linux", arch: "x64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: vm, detail: vm ? "" : "no engine" } });
const status = async (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? -1);
const login = async (email: string) => {
  const res = await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) })).json();
  return new WispClient({ url, token: res.token });
};
const onPrivate = () => [...hub.store.computersOnNode(memberDev), ...hub.store.computersOnNode(owner2Dev)];
function madeBy(agentId: string, userId: string) {
  hub.store.updateAgent(agentId, { settings: { ...hub.store.agent(agentId)!.settings, createdBy: userId } });
  return hub.store.agent(agentId)!;
}
async function clearShared() {
  for (const c of sharedComputers(hub.store, ws)) await hub.computers.remove(c);
  hub.store.setSetting(ws, SHARED_KEY, null);
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-step1-consent-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ws = hub.store.firstWorkspace()!.id;
  await makeRoomFor(hub, owner, { name: "general" });
  ownerId = (await owner.request("GET", "/api/me")).user.id;
  mine = (await owner.request("POST", "/api/nodes", { name: "my-mac" })).node.id;
  hub.store.setNodeCapabilities(mine, caps(false));
  await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
  await owner.request("POST", "/api/members", { email: "o2@example.com", name: "Ola", password: "password123", role: "owner", ownPassword: "password123" });
  member = await login("m@example.com");
  owner2 = await login("o2@example.com");
  owner2Id = (await owner2.request("GET", "/api/me")).user.id;
  memberDev = (await member.request("POST", "/api/nodes", { name: "mem-box" })).node.id;
  owner2Dev = (await owner2.request("POST", "/api/nodes", { name: "ola-box" })).node.id;
  hub.store.setNodeCapabilities(memberDev, caps());
  hub.store.setNodeCapabilities(owner2Dev, caps());
  vi.spyOn(hub.computers, "startInBackground").mockImplementation(() => {});
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("a shared computer needs the device owner's say-so on every path", () => {
  it("/shared and /shared/new refuse a member's private device, even one marked Server (403, nothing made)", async () => {
    expect(await status(owner.request("PATCH", `/api/nodes/${memberDev}`, { kind: "server" }))).toBe(200);
    expect(hub.store.node(memberDev)).toMatchObject({ kind: "server", shared: false });
    const before = hub.store.computers(ws).length;
    const err = await owner.request("POST", "/api/computers/shared").catch((e: Error & { status?: number }) => e);
    expect((err as { status?: number }).status).toBe(403);
    expect((err as Error).message).toMatch(/ask/);
    expect(await status(owner.request("POST", "/api/computers/shared/new", { name: "x" }))).toBe(403);
    expect(await status(owner.request("POST", "/api/computers/shared/new", { name: "x", nodeId: memberDev }))).toBe(403);
    expect(hub.store.computers(ws)).toHaveLength(before);
    expect(onPrivate()).toEqual([]);
    expect(hub.store.setting(ws, SHARED_KEY)).toBeNull();
  });

  it("goes to a device the person may use instead, when there is one", async () => {
    hub.store.setNodeCapabilities(mine, caps());
    const made = await owner.request("POST", "/api/computers/shared");
    expect(made.nodeId).toBe(mine);
    expect(onPrivate()).toEqual([]);
    await clearShared();
    const fresh = await owner.request("POST", "/api/computers/shared/new", { name: "Fresh" });
    expect(fresh.nodeId).toBe(mine);
    await clearShared();
    hub.store.setNodeCapabilities(mine, caps(false));
  });

  it("works on the member's device once they share it, and stops when they unshare it", async () => {
    await member.request("PATCH", `/api/nodes/${memberDev}`, { shared: true });
    const made = await owner.request("POST", "/api/computers/shared");
    expect(made.nodeId).toBe(memberDev);
    await clearShared();
    await member.request("PATCH", `/api/nodes/${memberDev}`, { shared: false });
    expect(await status(owner.request("POST", "/api/computers/shared"))).toBe(403);
    expect(onPrivate()).toEqual([]);
  });

  it("with several owners, one owner's unshared device isn't the other owner's to use", async () => {
    expect(await status(owner.request("POST", "/api/computers/shared"))).toBe(403);
    expect(hub.store.computersOnNode(owner2Dev)).toEqual([]);
    // its own owner may
    const theirs = await owner2.request("POST", "/api/computers/shared");
    expect(theirs.nodeId).toBe(owner2Dev);
    await clearShared();
  });

  it("automatic placement never makes one on a private device: new agents, tasks that need a screen, adopting", async () => {
    saveAgentDefaults(hub.store, ws, { computer: "shared" });
    const before = hub.store.computers(ws).length;
    // a new agent with "shared computer" as the default: nothing the owner may use can run one yet, so it waits
    const made = await owner.request("POST", "/api/agents", { handle: "waiter", name: "Waiter", harness: "codex", useDefaults: true });
    expect(made.computerId).toBeNull();
    expect(onPrivate()).toEqual([]);
    // an owner's agent sitting on the member's device (its AI was signed in there): no computer made on demand
    const sitter = madeBy(hub.store.createAgent({ workspaceId: ws, handle: "sitter", name: "Sitter", harness: "codex", nodeId: memberDev }).id, ownerId);
    expect(mayShareOnDemand(hub, sitter.id)).toBe(false);
    expect(shareOnDemand(hub, sitter.id)).toBeNull();
    // older agents being adopted (the hub starting, a device reporting it can run VMs, back to Simple)
    hub.store.setSetting(ws, "computers.sharedAdopted", null);
    adoptShared(hub, ws);
    expect(onPrivate()).toEqual([]);
    expect(hub.store.computers(ws)).toHaveLength(before);
    // nor on the second owner's own device by itself (only on the Bubble server): there it takes asking for one
    const olas = madeBy(hub.store.createAgent({ workspaceId: ws, handle: "olas", name: "Ola's", harness: "codex", nodeId: owner2Dev }).id, owner2Id);
    expect(shareOnDemand(hub, olas.id)).toBeNull();
    expect((await owner2.request("POST", "/api/computers/shared")).nodeId).toBe(owner2Dev);
    expect(shareOnDemand(hub, olas.id)?.nodeId).toBe(owner2Dev);
    expect(hub.store.computersOnNode(memberDev)).toEqual([]);
    await clearShared();
    saveAgentDefaults(hub.store, ws, { computer: "device" });
  });
});
