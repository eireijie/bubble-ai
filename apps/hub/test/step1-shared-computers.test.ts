import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { HOME_KEY, SHARED_KEY, sharedComputers } from "../src/shared-computer.ts";
import { makeRoomFor } from "./room.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: WispClient;
let member: WispClient;
let ws: string;
let home: string;
let other: string;
let thin: string;

const caps = (vm = true) => ({ platform: "linux", arch: "x64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: vm, detail: vm ? "" : "no engine" } });
const fails = async (p: Promise<unknown>) => p.then(() => 0, (e: { status?: number }) => e.status ?? -1);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-step1-shared-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ws = hub.store.firstWorkspace()!.id;
  await makeRoomFor(hub, owner, { name: "general" });
  home = (await owner.request("POST", "/api/nodes", { name: "server" })).node.id;
  other = (await owner.request("POST", "/api/nodes", { name: "laptop" })).node.id;
  thin = (await owner.request("POST", "/api/nodes", { name: "tablet" })).node.id;
  hub.store.setSetting(ws, HOME_KEY, home);
  for (const n of [home, other, thin]) hub.store.setNodeCapabilities(n, caps());
  hub.store.setNodeKind(thin, "thin");
  await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
  const login = await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "m@example.com", password: "password123" }) })).json();
  member = new WispClient({ url, token: login.token });
  vi.spyOn(hub.computers, "startInBackground").mockImplementation(() => {});
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("several shared computers", () => {
  it("works as before with a single shared computer", async () => {
    const first = await owner.request("POST", "/api/computers/shared");
    expect(first).toMatchObject({ nodeId: home, name: "Shared computer" });
    expect(hub.store.setting(ws, SHARED_KEY)).toBe(first.id);
    expect(await owner.request("POST", "/api/computers/shared")).toMatchObject({ id: first.id });
    const list = await owner.request("GET", "/api/computers/shared");
    expect(list.defaultId).toBe(first.id);
    expect(list.computers.map((c: { id: string }) => c.id)).toEqual([first.id]);
    const settings = await owner.request("GET", "/api/settings/computers");
    expect(settings.sharedComputerId).toBe(first.id);
    expect(settings.sharedComputers).toEqual([{ id: first.id, name: "Shared computer", nodeId: home, default: true }]);
  });

  it("makes more, on a chosen device, owners only, and never on a thin or incapable one", async () => {
    const second = await owner.request("POST", "/api/computers/shared/new", { name: "Laptop desktop", nodeId: other });
    expect(second).toMatchObject({ nodeId: other, name: "Laptop desktop", status: "stopped" });
    expect(hub.store.computer(second.id)!.config.shared).toBe(true);
    // the first one stays the default
    expect(hub.store.setting(ws, SHARED_KEY)).not.toBe(second.id);
    expect(await fails(member.request("POST", "/api/computers/shared/new", { name: "x" }))).toBe(403);
    expect(await fails(owner.request("POST", "/api/computers/shared/new", { name: "x", nodeId: thin }))).toBe(409);
    expect(await fails(owner.request("POST", "/api/computers/shared/new", { name: "x", nodeId: "nope" }))).toBe(400);
    hub.store.setNodeCapabilities(other, caps(false));
    expect(await fails(owner.request("POST", "/api/computers/shared/new", { name: "x", nodeId: other }))).toBe(409);
    hub.store.setNodeCapabilities(other, caps());
    expect(sharedComputers(hub.store, ws)).toHaveLength(2);
  });

  it("puts an agent on the shared computer on its own device, or the one asked for", async () => {
    const [def, second] = sharedComputers(hub.store, ws);
    expect(def.nodeId).toBe(home);
    const near = await owner.request("POST", "/api/agents", { handle: "near", name: "Near", harness: "codex", nodeId: other });
    const placed = await owner.request("POST", `/api/agents/${near.id}/where`, { where: "shared" });
    expect(placed.agent.computerId).toBe(second.id);
    const onHome = await owner.request("POST", "/api/agents", { handle: "athome", name: "At home", harness: "codex", nodeId: home });
    expect((await owner.request("POST", `/api/agents/${onHome.id}/where`, { where: "shared" })).agent.computerId).toBe(def.id);
    // explicit: must be on the same device as the agent's AI tool
    expect(await fails(owner.request("POST", `/api/agents/${onHome.id}/where`, { where: "shared", computerId: second.id }))).toBe(409);
    expect(await fails(owner.request("POST", `/api/agents/${onHome.id}/where`, { where: "shared", computerId: "nope" }))).toBe(404);
    expect((await owner.request("POST", `/api/agents/${near.id}/where`, { where: "shared", computerId: second.id })).agent.computerId).toBe(second.id);
    // an agent with no device gets the default
    const loose = await owner.request("POST", "/api/agents", { handle: "loose", name: "Loose", harness: "codex" });
    expect((await owner.request("POST", `/api/agents/${loose.id}/where`, { where: "shared" })).agent.computerId).toBe(def.id);
  });

  it("switches the default, owners only", async () => {
    const [def, second] = sharedComputers(hub.store, ws);
    expect(await fails(member.request("PUT", "/api/settings/computers", { defaultSharedId: second.id }))).toBe(403);
    expect(await fails(owner.request("PUT", "/api/settings/computers", { defaultSharedId: "nope" }))).toBe(404);
    const after = await owner.request("PUT", "/api/settings/computers", { defaultSharedId: second.id });
    expect(after.sharedComputerId).toBe(second.id);
    expect(after.sharedComputers.map((c: { id: string; default: boolean }) => [c.id, c.default])).toEqual([[second.id, true], [def.id, false]]);
    expect((await owner.request("GET", "/api/computers/shared")).defaultId).toBe(second.id);
    // an agent on neither device's computer yet and with no device now gets the new default
    const loose = await owner.request("POST", "/api/agents", { handle: "loose2", name: "Loose 2", harness: "codex" });
    expect((await owner.request("POST", `/api/agents/${loose.id}/where`, { where: "shared" })).agent.computerId).toBe(second.id);
  });

  it("falls back to the next shared computer when the default is deleted, and no agent keeps a dangling id", async () => {
    const [def, next] = sharedComputers(hub.store, ws);
    const users = hub.store.agents(ws).filter((a) => a.computerId === def.id).map((a) => a.id);
    expect(users.length).toBeGreaterThan(0);
    await owner.request("DELETE", `/api/computers/${def.id}`);
    expect(hub.store.setting(ws, SHARED_KEY)).toBe(next.id);
    for (const id of users) expect(hub.store.agent(id)!.computerId).toBeNull();
    for (const a of hub.store.agents(ws)) if (a.computerId) expect(hub.store.computer(a.computerId)).toBeTruthy();
    await owner.request("DELETE", `/api/computers/${next.id}`);
    expect(hub.store.setting(ws, SHARED_KEY)).toBeNull();
    expect(sharedComputers(hub.store, ws)).toEqual([]);
    expect((await owner.request("GET", "/api/computers/shared")).defaultId).toBeNull();
  });

  it("the first shared computer made through /new becomes the default", async () => {
    const made = await owner.request("POST", "/api/computers/shared/new", { name: "Fresh" });
    expect(made.nodeId).toBe(home);
    expect(hub.store.setting(ws, SHARED_KEY)).toBe(made.id);
  });

  it("needs the device owner's say-so, the same as a VM of one's own (403, and nothing made)", async () => {
    const memberNode = (await member.request("POST", "/api/nodes", { name: "member-mac" })).node.id;
    hub.store.setNodeCapabilities(memberNode, caps());
    expect(hub.store.node(memberNode)!.shared).toBe(false);
    const before = hub.store.computers(ws).length;
    // the ordinary VM path and the shared one answer alike
    expect(await fails(owner.request("POST", "/api/computers", { kind: "vm", nodeId: memberNode, name: "Own VM" }))).toBe(403);
    const err = await owner.request("POST", "/api/computers/shared/new", { name: "Sneaky", nodeId: memberNode }).catch((e: Error & { status?: number }) => e);
    expect((err as { status?: number }).status).toBe(403);
    expect((err as Error).message).toMatch(/Mem's device; ask Mem to let others add VMs there/);
    expect(hub.store.computers(ws)).toHaveLength(before);
    expect(hub.store.computersOnNode(memberNode)).toEqual([]);
    // once its owner shares it, it works
    await member.request("PATCH", `/api/nodes/${memberNode}`, { shared: true });
    const made = await owner.request("POST", "/api/computers/shared/new", { name: "Now shared", nodeId: memberNode });
    expect(made).toMatchObject({ nodeId: memberNode, name: "Now shared" });
    await owner.request("DELETE", `/api/computers/${made.id}`);
    // thin and VM-less hosts are still refused, even when shared
    hub.store.setNodeCapabilities(memberNode, caps(false));
    expect(await fails(owner.request("POST", "/api/computers/shared/new", { name: "x", nodeId: memberNode }))).toBe(409);
    hub.store.setNodeCapabilities(memberNode, caps());
    hub.store.setNodeKind(memberNode, "thin");
    expect(await fails(owner.request("POST", "/api/computers/shared/new", { name: "x", nodeId: memberNode }))).toBe(409);
    expect(hub.store.computersOnNode(memberNode)).toEqual([]);
  });

  it("refuses a device from another workspace", async () => {
    const me = (await owner.request("GET", "/api/me")).user.id;
    const otherWs = hub.store.createWorkspace("Elsewhere", "business").id;
    hub.store.addMember(otherWs, me, "owner");
    const foreign = hub.store.createNode(otherWs, "foreign-box", me);
    hub.store.setNodeCapabilities(foreign.id, caps());
    const before = hub.store.computers(ws).length;
    expect(await fails(owner.request("POST", "/api/computers/shared/new", { name: "x", nodeId: foreign.id }))).toBe(400);
    expect(await fails(owner.request("POST", "/api/computers", { kind: "vm", nodeId: foreign.id, name: "x" }))).toBe(400);
    expect(hub.store.computers(ws)).toHaveLength(before);
    expect(hub.store.computersOnNode(foreign.id)).toEqual([]);
  });
});
