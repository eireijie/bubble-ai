import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HOST_CONTROL_REMOVED } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { issueToken } from "../src/auth.ts";
import { HOME_KEY, SHARED_KEY, adoptShared, placeWaitingAgents } from "../src/shared-computer.ts";
import { savedAgentDefaults } from "../src/agent-defaults.ts";
import type { Hub } from "../src/hub.ts";

/**
 * An agent's computer (agent-computer.ts): its AI runs on the Bubble server (the home device) and the
 * shared computer there is its computer unless someone picks otherwise. The device someone sets up
 * from never becomes its computer on its own, and switching computers never moves its AI.
 */

let dir: string;
let hub: Hub;
let url: string;
let close: () => Promise<void>;
let owner: WispClient;
let member: WispClient;
let ownerId: string;
let ws: string;
let server: string;
let laptop: string;
let memberMac: string;
let started: ReturnType<typeof vi.spyOn>;
let ownerToken: string;
let memberToken: string;
const send = (token: string, method: string, p: string, body?: unknown) => fetch(url + p, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });

const caps = (vm: boolean, detail = "") => ({ platform: "linux", arch: "x64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: vm, detail } });
const macCaps = { platform: "darwin", arch: "arm64", memoryGb: 16, files: true, screen: { ok: false, detail: "" }, vm: { ok: true, detail: "" } };

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-agent-computer-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ownerToken = setup.token;
  ws = hub.store.firstWorkspace()!.id;
  ownerId = hub.store.members(ws).find((m) => m.role === "owner")!.id;
  // the person's laptop joins first, as when they set up from it; the server's own device after
  laptop = (await owner.request("POST", "/api/nodes", { name: "Laptop" })).node.id;
  server = (await owner.request("POST", "/api/nodes", { name: "Bubble server" })).node.id;
  hub.store.setSetting(ws, HOME_KEY, server);
  hub.store.setNodeCapabilities(laptop, macCaps);
  // the server's container engine is still installing
  hub.store.setNodeCapabilities(server, caps(false, "Docker is still installing."));
  await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
  const login = await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "m@example.com", password: "password123" }) })).json();
  member = new WispClient({ url, token: login.token });
  memberToken = login.token;
  memberMac = (await member.request("POST", "/api/nodes", { name: "Mem's Mac" })).node.id;
  hub.store.setNodeCapabilities(memberMac, macCaps);
  started = vi.spyOn(hub.computers, "startInBackground").mockImplementation(() => {});
});

afterAll(async () => {
  started.mockRestore();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("a new agent's computer", () => {
  let nova: { id: string };

  it("runs its AI on the server and waits for the shared computer there, saying why, when the server can't run it yet", async () => {
    // what first-run setup sends now: no device of its own, the defaults place it
    // the server is connected; its engine isn't ready
    const online = vi.spyOn(hub, "isNodeOnline").mockImplementation((id) => id === server);
    nova = await owner.request("POST", "/api/agents", { handle: "nova", name: "Nova", harness: "codex", useDefaults: true, greet: "later" });
    const a = hub.store.agent(nova.id)!;
    expect(a.nodeId).toBe(server);
    expect(a.computerId).toBeNull();
    expect(a.settings.waitsForShared).toBe(true);
    const state = await owner.request("GET", `/api/agents/${nova.id}/computer`);
    expect(state.runsOn).toMatchObject({ nodeId: server, home: true });
    expect(state.current).toMatchObject({ kind: "shared", status: "pending", accessible: false, retry: true });
    expect(state.current.why).toContain("Docker is still installing");
    online.mockRestore();
    // nothing was put on the laptop it was set up from
    expect(hub.store.setting(ws, SHARED_KEY)).toBeNull();
  });

  it("keeps the shared pick on the first run's Where step: no fallback to the person's computer", async () => {
    const res = await owner.request("POST", `/api/agents/${nova.id}/where`, { where: "shared" });
    expect(res.agent.computerId).toBeNull();
    expect(res.state.current.status).toBe("pending");
    expect(savedAgentDefaults(hub.store, ws).computer).toBe("shared");
    expect(hub.store.agent(nova.id)!.settings.useDevices?.[laptop]).not.toBe("tell");
  });

  it("gets the shared computer once the server can run it, and retry starts it", async () => {
    hub.store.setNodeCapabilities(server, caps(true));
    expect(adoptShared(hub, ws)).toContain(nova.id);
    const shared = hub.store.setting(ws, SHARED_KEY)!;
    expect(hub.store.computer(shared)).toMatchObject({ kind: "vm", nodeId: server });
    expect(hub.store.agent(nova.id)!.computerId).toBe(shared);
    started.mockClear();
    hub.store.updateComputer(shared, { status: "error", statusText: "The VM didn't boot." });
    let state = await owner.request("GET", `/api/agents/${nova.id}/computer`);
    // the server device isn't connected in this test, so that's what it says first
    expect(state.current).toMatchObject({ kind: "shared", retry: true, accessible: false });
    state = await owner.request("POST", `/api/agents/${nova.id}/computer/retry`);
    expect(started).toHaveBeenCalled();
    expect(state.current.kind).toBe("shared");
  });

  it("never puts a waiting agent on whichever device connects first, only on the server", async () => {
    hub.store.setSetting(ws, HOME_KEY, server);
    const early = hub.store.createAgent({ workspaceId: ws, handle: "early", name: "Early", harness: "codex", nodeId: null });
    hub.store.updateAgent(early.id, { settings: { createdBy: ownerId, waitsForDevice: true } });
    expect(placeWaitingAgents(hub, ws, laptop)).toEqual([]);
    expect(hub.store.agent(early.id)!.nodeId).toBeNull();
    expect(placeWaitingAgents(hub, ws, server)).toContain(early.id);
    expect(hub.store.agent(early.id)!.nodeId).toBe(server);
  });
});

describe("switching an agent's computer", () => {
  let ada: { id: string };

  it("to the owner's own laptop sets only its computer: the AI, its sign-in tokens and its chat stay", async () => {
    ada = await owner.request("POST", "/api/agents", { handle: "ada", name: "Ada", harness: "codex", useDefaults: true });
    expect(hub.store.agent(ada.id)!.nodeId).toBe(server);
    // (the server's code, and the key it got for her)
    issueToken(hub.store.db, "node", server, ws);
    issueToken(hub.store.db, "agent", ada.id, ws, `harness:${server}`);
    const dm = await owner.request("POST", `/api/dm/${ada.id}`);
    await owner.send(dm.id, "remember this");
    const state = await owner.request("PUT", `/api/agents/${ada.id}/computer`, { kind: "device", nodeId: laptop });
    const a = hub.store.agent(ada.id)!;
    expect(a.nodeId).toBe(server);
    expect(hub.store.computer(a.computerId!)).toMatchObject({ kind: "device", nodeId: laptop });
    // picking their own device is the owner's OK, and it still asks once
    expect(a.settings.useDevices?.[laptop]).toBe("ask");
    expect(state.current).toMatchObject({ kind: "device", nodeId: laptop });
    const tokens = hub.store.db.prepare("SELECT COUNT(*) AS n FROM tokens WHERE kind = 'agent' AND subject_id = ? AND label LIKE 'harness:%'").get(ada.id) as { n: number };
    expect(tokens.n).toBe(1);
    expect(hub.store.messages(dm.id).some((m) => m.body === "remember this")).toBe(true);
  });

  it("acts on that laptop through its owner's OK, from where its AI runs", async () => {
    const token = issueToken(hub.store.db, "agent", ada.id, ws, "test");
    const res = await fetch(url + "/api/computers/mine/act", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ action: { action: "screenshot" } }) });
    const body = await res.json();
    // nobody's own screen is ever controlled from here, whatever they allowed
    expect(res.status).toBe(410);
    expect(body.error).toBe(HOST_CONTROL_REMOVED);
    // its files go through Use my computers: only for work the owner asked for
    const files = await fetch(url + "/api/computers/mine/act", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ action: { action: "fs_list", path: "~" }, on: laptop }) });
    expect(files.status).toBe(403);
    expect((await files.json()).error).toContain("only use it for things Me asked for");
  });

  it("says why one set to its person's own screen before 0.1.24 can't use it, until it's allowed the files there", async () => {
    const online = vi.spyOn(hub, "isNodeOnline").mockReturnValue(true);
    const old = hub.store.createAgent({ workspaceId: ws, handle: "olga", name: "Olga", harness: "codex", nodeId: laptop });
    hub.store.updateAgent(old.id, { computerId: hub.store.agent(ada.id)!.computerId, settings: { createdBy: ownerId } });
    const now = async () => (await owner.request("GET", `/api/agents/${old.id}/computer`)).current;
    expect(await now()).toMatchObject({ kind: "device", nodeId: laptop, status: "blocked", accessible: false, why: "Agents don't use a person's own screen any more. Pick another computer for @olga, or let it use the files on Laptop." });
    // the same pick again allows it the files, asking first
    expect((await owner.request("PUT", `/api/agents/${old.id}/computer`, { kind: "device", nodeId: laptop })).current).toMatchObject({ kind: "device", status: "ready", accessible: true, why: null });
    online.mockRestore();
  });

  it("needs the agent's grant for someone else's device", async () => {
    const res = await send(ownerToken, "PUT", `/api/agents/${ada.id}/computer`, { kind: "device", nodeId: memberMac });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("Only Mem can let @ada use Mem's Mac");
    const state = await owner.request("GET", `/api/agents/${ada.id}/computer`);
    expect(state.choices.find((c: { nodeId: string }) => c.nodeId === memberMac)).toMatchObject({ available: false });
  });

  it("goes back to the shared computer, with everything else kept", async () => {
    const state = await owner.request("PUT", `/api/agents/${ada.id}/computer`, { kind: "shared" });
    const a = hub.store.agent(ada.id)!;
    expect(a.nodeId).toBe(server);
    expect(a.computerId).toBe(hub.store.setting(ws, SHARED_KEY));
    expect(state.current.kind).toBe("shared");
    // the grant is the laptop owner's, not undone by switching back
    expect(a.settings.useDevices?.[laptop]).toBe("ask");
  });

  it("refuses a VM on another device than its AI", async () => {
    const vm = hub.store.createComputer({ workspaceId: ws, name: "Laptop VM", kind: "vm", nodeId: laptop, config: {}, status: "stopped" });
    const res = await send(ownerToken, "PATCH", `/api/agents/${ada.id}`, { computerId: vm.id });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("runs on Bubble server");
  });

  it("is only an owner's or its maker's to change", async () => {
    const res = await send(memberToken, "PUT", `/api/agents/${ada.id}/computer`, { kind: "none" });
    expect(res.status).toBe(403);
  });
});
