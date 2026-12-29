import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import { HOME_KEY } from "../src/shared-computer.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let url: string;
let owner: WispClient; // owner of the first workspace
let ws1: string;
let ws2: string;
let owner2: WispClient; // same person, signed in to the business workspace
let member: WispClient;
let coOwner: WispClient;
let agentId: string;

const code = async (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? -1);
const login = async (email: string) => new WispClient({ url, token: (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) })).json()).token });

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-step1-ws-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ws1 = hub.store.firstWorkspace()!.id;
  await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
  await owner.request("POST", "/api/members", { email: "co@example.com", name: "Co", password: "password123", role: "owner", ownPassword: "password123" });
  member = await login("m@example.com");
  coOwner = await login("co@example.com");
  // making an organization moves the token it was asked with, so use a spare sign-in for that
  const made = await (await login("me@example.com")).request("POST", "/api/orgs", { name: "Acme" });
  ws2 = made.org.id;
  owner2 = new WispClient({ url, token: made.token });
  agentId = (await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "custom" })).id;
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("workspace kind", () => {
  it("lists kind: the first workspace personal, new ones business unless asked", async () => {
    const rows = await owner.request("GET", "/api/orgs");
    expect(rows.map((r: { id: string; kind: string }) => [r.id, r.kind])).toEqual([[ws1, "personal"], [ws2, "business"]]);
    const mine = await (await login("me@example.com")).request("POST", "/api/orgs", { name: "Side", kind: "personal" });
    expect(mine.org.kind).toBe("personal");
    expect(hub.store.workspace(mine.org.id)!.kind).toBe("personal");
  });

  it("renames and re-kinds through PATCH /api/orgs/:id, owners of that workspace only", async () => {
    expect(await owner.request("PATCH", `/api/orgs/${ws2}`, { kind: "personal", name: "Acme Inc" })).toMatchObject({ kind: "personal", name: "Acme Inc" });
    expect(await owner.request("PATCH", `/api/orgs/${ws2}`, { kind: "business" })).toMatchObject({ kind: "business", name: "Acme Inc" });
    expect(await code(member.request("PATCH", `/api/orgs/${ws1}`, { name: "Nope" }))).toBe(403);
    expect(await code(coOwner.request("PATCH", `/api/orgs/${ws2}`, { name: "Nope" }))).toBe(404);
    expect(await code(owner.request("PATCH", `/api/orgs/${ws1}`, { kind: "weird" }))).toBe(400);
    // the current-workspace route takes a kind too
    expect(await owner.request("PATCH", "/api/workspace", { kind: "personal" })).toMatchObject({ kind: "personal" });
  });
});

describe("workspace overview", () => {
  it("summarises the current workspace", async () => {
    const node = (await owner.request("POST", "/api/nodes", { name: "box" })).node.id;
    hub.store.setSetting(ws1, HOME_KEY, node);
    const o = await owner.request("GET", "/api/workspace/overview");
    expect(o).toMatchObject({ id: ws1, kind: "personal", agents: 1, sharedComputers: [], vault: { primary: true } });
    expect(o.devices).toEqual([{ id: node, name: "box", kind: null, effectiveKind: "server", online: false }]);
    expect(await member.request("GET", "/api/workspace/overview")).toMatchObject({ id: ws1 });
    expect(await owner2.request("GET", "/api/workspace/overview")).toMatchObject({ id: ws2, kind: "business", agents: 0, devices: [], vault: { primary: false } });
  });
});

describe("agent grants", () => {
  it("lets an owner of both workspaces grant, list and revoke", async () => {
    expect(await owner.request("GET", `/api/agents/${agentId}/grants`)).toEqual([]);
    const g = await owner.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: ws2, access: "read" });
    expect(g).toMatchObject({ agentId, workspaceId: ws2, access: "read", workspaceName: "Acme Inc" });
    expect(hub.store.agentCanReachWorkspace(agentId, ws2, "read")).toBe(true);
    expect(hub.store.agentCanReachWorkspace(agentId, ws2, "edit")).toBe(false);
    // asking again changes how far
    await owner.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: ws2, access: "edit" });
    expect(await owner.request("GET", `/api/agents/${agentId}/grants`)).toHaveLength(1);
    expect(hub.store.agentCanReachWorkspace(agentId, ws2, "edit")).toBe(true);
    // the other workspace sees who came in
    expect(await owner2.request("GET", "/api/workspace/agent-grants")).toEqual([{ agentId, name: "Scout", handle: "scout", appearance: null, fromWorkspace: { id: ws1, name: hub.store.workspace(ws1)!.name }, access: "edit" }]);
    expect(await owner.request("GET", "/api/workspace/agent-grants")).toEqual([]);
    await owner.request("DELETE", `/api/agents/${agentId}/grants/${ws2}`);
    expect(await owner.request("GET", `/api/agents/${agentId}/grants`)).toEqual([]);
    expect(await owner2.request("GET", "/api/workspace/agent-grants")).toEqual([]);
  });

  it("refuses a grant to the agent's own workspace, and anyone who isn't an owner of both", async () => {
    expect(await code(owner.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: ws1, access: "read" }))).toBe(400);
    expect(await code(member.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: ws2, access: "read" }))).toBe(403);
    // an owner of the agent's workspace who isn't in the other one
    expect(await code(coOwner.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: ws2, access: "read" }))).toBe(404);
    // an owner of the target who is only a member of the agent's workspace
    const me = hub.store.members(ws1).find((m) => m.email === "me@example.com")!.id;
    hub.store.addMember(ws1, me, "member");
    expect(await code(owner.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: ws2, access: "read" }))).toBe(403);
    hub.store.addMember(ws1, me, "owner");
    expect(await code(owner.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: "ws_nope", access: "read" }))).toBe(404);
    expect(await code(owner.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: ws2, access: "write" }))).toBe(400);
    expect(await code(owner.request("POST", "/api/agents/agt_nope/grants", { workspaceId: ws2, access: "read" }))).toBe(404);
    expect(await code(member.request("GET", `/api/agents/${agentId}/grants`))).toBe(403);
    expect(hub.store.agentGrants(ws2)).toEqual([]);
  });

  it("also refuses a grant when the caller owns the agent's workspace but only belongs to the target as a member", async () => {
    // co-owner of ws1 joins ws2 as a plain member
    const co = hub.store.members(ws1).find((m) => m.email === "co@example.com")!.id;
    hub.store.addMember(ws2, co, "member");
    expect(await code(coOwner.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: ws2, access: "read" }))).toBe(403);
    expect(hub.store.agentGrants(ws2)).toEqual([]);
  });
});

describe("revoking a grant", () => {
  it("lets an owner of either side revoke, and nobody else", async () => {
    const me = hub.store.members(ws1).find((m) => m.email === "me@example.com")!.id;
    await owner.request("POST", `/api/agents/${agentId}/grants`, { workspaceId: ws2, access: "read" });
    // an owner of the target only (a plain member of the agent's workspace)
    hub.store.addMember(ws1, me, "member");
    expect(await code(member.request("DELETE", `/api/agents/${agentId}/grants/${ws2}`))).toBe(403);
    await owner2.request("DELETE", `/api/agents/${agentId}/grants/${ws2}`);
    expect(hub.store.agentGrants(ws2)).toEqual([]);
    hub.store.addMember(ws1, me, "owner");
    // and an owner of the agent's workspace only
    hub.store.grantAgent(agentId, ws2, "read", me);
    const co = hub.store.members(ws1).find((m) => m.email === "co@example.com")!.id;
    hub.store.addMember(ws2, co, "member");
    await owner.request("DELETE", `/api/agents/${agentId}/grants/${ws2}`);
    expect(hub.store.agentGrants(ws2)).toEqual([]);
    hub.store.grantAgent(agentId, ws2, "read", me);
    expect(await code(coOwner.request("DELETE", `/api/agents/${agentId}/grants/${ws2}`))).toBe(200);
  });
});
