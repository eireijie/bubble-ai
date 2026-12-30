import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { agentDefaults, saveAgentDefaults } from "../src/agent-defaults.ts";
import { makeRoomFor } from "./room.ts";
import type { Hub } from "../src/hub.ts";

/**
 * A thin device never gets an agent or a computer, through any path: making an agent, an agent
 * making a sub-agent (spawn), its own-VM branch, bringing in an agent from a device (import), and
 * the saved defaults those use. The P1-2 review reproduced spawn and import placing agents on one.
 */

let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let url: string;
let owner: WispClient;
let ws: string;
let host: string; // an ordinary device
let spare: string; // another ordinary device
let thin: string;

const caps = (vm = true) => ({ platform: "linux", arch: "x64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: vm, detail: "" } });
const status = async (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? 0);
const onThin = () => hub.store.agentsOnNode(thin).length + hub.store.computersOnNode(thin).length;

/** A parent agent on `host` that may make sub-agents, and its own token. */
async function parent(handle: string) {
  const p = await owner.request("POST", "/api/agents", { handle, name: handle, harness: "custom", nodeId: host, settings: { subAgents: true } });
  return { id: p.id as string, api: new WispClient({ url, token: (await owner.request("POST", `/api/agents/${p.id}/token`)).token }) };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-step1-thin-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ws = hub.store.firstWorkspace()!.id;
  await makeRoomFor(hub, owner, { name: "general" });
  // names sort host < spare < thin, so "the first by name" is predictable
  host = (await owner.request("POST", "/api/nodes", { name: "a-host" })).node.id;
  spare = (await owner.request("POST", "/api/nodes", { name: "b-spare" })).node.id;
  thin = (await owner.request("POST", "/api/nodes", { name: "c-thin" })).node.id;
  for (const n of [host, spare, thin]) hub.store.setNodeCapabilities(n, caps());
  await owner.request("PATCH", `/api/nodes/${thin}`, { kind: "thin" });
  vi.spyOn(hub.computers, "startInBackground").mockImplementation(() => {});
});

afterAll(async () => {
  vi.restoreAllMocks();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("thin devices in every placement path", () => {
  it("won't save a thin device as the new-agent default", async () => {
    expect(await status(owner.request("PUT", "/api/settings/agent-defaults", { nodeId: thin, computer: "device" }))).toBe(409);
    expect((await owner.request("GET", "/api/settings/agent-defaults")).nodeId).not.toBe(thin);
  });

  it("a default saved before the device became thin falls back to the same eligible device every time", async () => {
    // as an older hub (or the device's role changing afterwards) would leave it
    saveAgentDefaults(hub.store, ws, { nodeId: thin, computer: "device" });
    const first = agentDefaults(hub.store, ws).nodeId;
    expect(first).not.toBe(thin);
    expect([host, spare]).toContain(first);
    expect(agentDefaults(hub.store, ws).nodeId).toBe(first);
    expect((await owner.request("GET", "/api/settings/agent-defaults")).nodeId).toBe(first);
  });

  it("spawn: with thin saved as the default, the child goes to the eligible fallback, never the thin device", async () => {
    saveAgentDefaults(hub.store, ws, { nodeId: thin, computer: "device" });
    const p = await parent("lead-one");
    const child = await p.api.request("POST", "/api/agents/spawn", { name: "Helper one" });
    expect(child.nodeId).not.toBe(thin);
    expect(child.nodeId).toBe(agentDefaults(hub.store, ws).nodeId);
    expect(onThin()).toBe(0);
  });

  it("spawn: refused (409) with nothing made when the only place left is thin", async () => {
    saveAgentDefaults(hub.store, ws, { nodeId: null, computer: "device" });
    const p = await parent("lead-two");
    // its maker's device turned thin underneath it (an older hub, or a role set straight in the database)
    hub.store.setNodeKind(host, "thin");
    hub.store.setNodeKind(spare, "thin");
    const agentsBefore = hub.store.agents(ws).length;
    const err = await p.api.request("POST", "/api/agents/spawn", { name: "Helper two" }).catch((e: Error & { status?: number }) => e);
    expect((err as { status?: number }).status).toBe(409);
    expect((err as Error).message).toMatch(/thin device/);
    expect(hub.store.agents(ws)).toHaveLength(agentsBefore);
    hub.store.setNodeKind(host, null);
    hub.store.setNodeKind(spare, null);
  });

  it("spawn's own-VM branch: refused before any VM is made on a thin device", async () => {
    saveAgentDefaults(hub.store, ws, { nodeId: null, computer: "own-vm" });
    const p = await parent("lead-three");
    hub.store.setNodeKind(host, "thin");
    hub.store.setNodeKind(spare, "thin");
    const agentsBefore = hub.store.agents(ws).length;
    const computersBefore = hub.store.computers(ws).length;
    expect(await status(p.api.request("POST", "/api/agents/spawn", { name: "Helper three" }))).toBe(409);
    expect(hub.store.agents(ws)).toHaveLength(agentsBefore);
    expect(hub.store.computers(ws)).toHaveLength(computersBefore);
    expect(hub.store.computersOnNode(host)).toEqual([]);
    hub.store.setNodeKind(host, null);
    hub.store.setNodeKind(spare, null);
  });

  it("spawn's own-VM branch on an eligible device still makes the VM", async () => {
    saveAgentDefaults(hub.store, ws, { nodeId: spare, computer: "own-vm" });
    const p = await parent("lead-four");
    const child = await p.api.request("POST", "/api/agents/spawn", { name: "Helper four" });
    // its maker's device, whatever the default: a new agent reaches no computer its maker doesn't
    expect(child.nodeId).toBe(host);
    expect(hub.store.computer(child.computerId)).toMatchObject({ kind: "vm", nodeId: host });
    expect(onThin()).toBe(0);
  });

  it("import: refused for a thin device before the device is even asked", async () => {
    const ask = vi.spyOn(hub.computers, "nodeRequest");
    ask.mockClear();
    const before = hub.store.agents(ws).length;
    expect(await status(owner.request("POST", "/api/agents/import", { nodeId: thin, key: "codex:default", handle: "imported-thin" }))).toBe(409);
    expect(ask).not.toHaveBeenCalled();
    expect(hub.store.agents(ws)).toHaveLength(before);
    ask.mockRestore();
  });

  it("import: the device turning thin while its agent is read is caught before anything is saved", async () => {
    const ask = vi.spyOn(hub.computers, "nodeRequest").mockImplementation(async () => {
      // the role changes while the hub waits for the device's answer
      hub.store.setNodeKind(spare, "thin");
      return { key: "codex:default", harness: "codex", name: "Raced", model: null, instructions: "", soul: "", memories: [] } as never;
    });
    const before = hub.store.agents(ws).length;
    const err = await owner.request("POST", "/api/agents/import", { nodeId: spare, key: "codex:default", handle: "raced" }).catch((e: Error & { status?: number }) => e);
    expect((err as { status?: number }).status).toBe(409);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(hub.store.agents(ws)).toHaveLength(before);
    expect(hub.store.agentByHandle(ws, "raced")).toBeUndefined();
    hub.store.setNodeKind(spare, null);
    ask.mockRestore();
  });

  it("import: an eligible device still works when the read succeeds", async () => {
    const ask = vi.spyOn(hub.computers, "nodeRequest").mockResolvedValue({ key: "codex:default", harness: "codex", name: "Brought in", model: null, instructions: "Be brief.", soul: "", memories: [] } as never);
    const a = await owner.request("POST", "/api/agents/import", { nodeId: spare, key: "codex:default", handle: "brought-in" });
    expect(a).toMatchObject({ handle: "brought-in", harness: "codex", nodeId: spare });
    ask.mockRestore();
  });

  it("ordinary creation with defaults skips a thin default too", async () => {
    saveAgentDefaults(hub.store, ws, { nodeId: thin, computer: "device" });
    const a = await owner.request("POST", "/api/agents", { handle: "with-defaults", name: "With defaults", harness: "custom", useDefaults: true, greet: "later" });
    expect(a.nodeId).not.toBe(thin);
    expect(onThin()).toBe(0);
  });
});
