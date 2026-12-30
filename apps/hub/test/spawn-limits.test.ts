import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { atLeast } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import { saveAgentDefaults } from "../src/agent-defaults.ts";
import { makeRoomFor } from "./room.ts";
import type { Hub } from "../src/hub.ts";

/** An agent an agent made never does more than its maker, unless a person says so. */

vi.setConfig({ testTimeout: 30_000 });

let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let url: string;
let owner: WispClient;
let ws: string;
let host: string;
let spare: string;

const caps = { platform: "linux", arch: "x64", memoryGb: 8, screen: { ok: false, detail: "" }, vm: { ok: true, detail: "" } };
const agent = (id: string) => hub.store.agent(id)!;
const patch = (id: string, settings: object) => owner.request("PATCH", `/api/agents/${id}`, { settings });
const as = async (id: string) => new WispClient({ url, token: (await owner.request("POST", `/api/agents/${id}/token`)).token });
const spawn = async (makerId: string, name: string) => (await as(makerId)).request("POST", "/api/agents/spawn", { name });
const maker = async (handle: string, settings: object = {}) => (await owner.request("POST", "/api/agents", { handle, name: handle, harness: "custom", nodeId: host, settings: { subAgents: true, ...settings } })).id as string;
const can = (id: string, p: string, level: "read" | "edit") => atLeast(hub.access.checker(ws, hub.access.agentViewer(agent(id)))(p).level, level);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-spawn-limits-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  ws = hub.store.firstWorkspace()!.id;
  await makeRoomFor(hub, owner, { name: "general" });
  host = (await owner.request("POST", "/api/nodes", { name: "a-host" })).node.id;
  spare = (await owner.request("POST", "/api/nodes", { name: "b-spare" })).node.id;
  for (const n of [host, spare]) hub.store.setNodeCapabilities(n, caps);
  hub.store.setSetting(ws, "agents.maxAgentMade", "50");
  vi.spyOn(hub.computers, "startInBackground").mockImplementation(() => {});
});

afterAll(async () => {
  vi.restoreAllMocks();
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("a new agent never does more than its maker", () => {
  it("a Read only agent's new agent is Read only, through a chain, and hears so", async () => {
    const reader = await maker("reader", { access: "read-only" });
    const child = await spawn(reader, "Qed");
    expect(child.settings.access).toBe("read-only");
    expect(child.note).toMatch(/Read only/);
    await patch(child.id, { subAgents: true });
    expect((await spawn(child.id, "Qed two")).settings.access).toBe("read-only");
  });

  it("stays on its maker's computer, whatever the default says", async () => {
    saveAgentDefaults(hub.store, ws, { nodeId: spare, computer: "device" });
    const child = await spawn(await maker("homebody"), "Stayer");
    expect(child.nodeId).toBe(host);
  });

  it("an agent with no screen makes agents with none", async () => {
    saveAgentDefaults(hub.store, ws, { nodeId: null, computer: "own-vm" });
    const child = await spawn(await maker("blind", { headless: true }), "Blind too");
    expect(child.computerId).toBeNull();
    expect(child.settings.headless).toBe(true);
    saveAgentDefaults(hub.store, ws, { nodeId: null, computer: "device" });
  });

  it("lowering the maker lowers what it made, all the way down, but not what a person raised", async () => {
    const boss = await maker("boss", { access: "edit" });
    const a = await spawn(boss, "Aa");
    await patch(a.id, { subAgents: true });
    const b = await spawn(a.id, "Bb");
    const kept = await spawn(boss, "Kept");
    await patch(kept.id, { access: "full" });
    await patch(boss, { access: "read-only" });
    expect(agent(a.id).settings.access).toBe("read-only");
    expect(agent(b.id).settings.access).toBe("read-only");
    expect(agent(kept.id).settings.access).toBe("full");
    // raising the maker again raises nothing
    await patch(boss, { access: "edit" });
    expect(agent(a.id).settings.access).toBe("read-only");
    // and a person's own yes for one of them sticks through the next lowering
    await patch(a.id, { access: "edit" });
    await patch(boss, { access: "read-only" });
    expect(agent(a.id).settings.access).toBe("edit");
  });

  it("taking a computer from the maker takes it from what it made", async () => {
    const boss = await maker("roamer");
    const me = hub.store.members(ws)[0].id;
    hub.store.db.prepare("UPDATE nodes SET owner_id = ? WHERE id = ?").run(me, spare);
    await patch(boss, { useDevices: { [spare]: "ask" } });
    const child = await spawn(boss, "Rover");
    expect(child.settings.useDevices ?? {}).toEqual({});
    // given to it automatically, as a newly connected device is
    hub.store.updateAgent(child.id, { settings: { useDevices: { [spare]: "ask" } } });
    hub.fullAccess.set(agent(boss), spare, "read-only");
    expect(agent(child.id).settings.deviceLevels?.[spare]).toBe("read-only");
    hub.fullAccess.set(agent(boss), spare, "none");
    expect(agent(child.id).settings.useDevices?.[spare]).toBeUndefined();
  });

  it("reads and changes only the notes its maker may", async () => {
    const boss = await maker("keeper");
    const rule = (path: string, id: string, level: string) => owner.request("PUT", "/api/access", { path, subject: { kind: "agent", id }, level });
    await rule("shared/secret", boss, "none");
    await rule("shared/house", boss, "read");
    const child = await spawn(boss, "Nosy");
    expect(can(child.id, "shared/secret/a.md", "read")).toBe(false);
    expect(can(child.id, "shared/house/a.md", "edit")).toBe(false);
    expect(can(child.id, "shared/house/a.md", "read")).toBe(true);
    expect(can(child.id, "shared/open.md", "edit")).toBe(true);
    expect(can(child.id, `agents/${child.id}/x.md`, "edit")).toBe(true);
    // restricted later, and again down the chain
    await patch(child.id, { subAgents: true });
    const grandchild = await spawn(child.id, "Nosier");
    await rule("shared/later", boss, "none");
    expect(can(grandchild.id, "shared/later/a.md", "read")).toBe(false);
    // a person's own rule for the new agent is their choice
    await rule("shared/secret", child.id, "read");
    expect(can(child.id, "shared/secret/a.md", "read")).toBe(true);
  });

  it("stays out of a team's folder its maker was told to stay out of, and into one it was let in to itself", async () => {
    const boss = await maker("crewlead");
    const kid = (await spawn(boss, "Crew kid")).id as string;
    await patch(kid, { subAgents: true });
    const grandkid = (await spawn(kid, "Crew grandkid")).id as string;
    const team = (name: string, ids: string[]) =>
      owner.request("POST", "/api/channels", { name, settings: { team: { folder: `teams/${name}`, nodes: ids.map((agentId, i) => ({ agentId, lead: i === 0, x: i * 220, y: 0 })), edges: ids.slice(1).map((to) => ({ from: ids[0], to })) } } });
    await team("crewone", [boss, kid, grandkid]);
    await team("crewtwo", [await maker("otherlead"), kid]);
    const none = (p: string, id: string) => owner.request("PUT", "/api/access", { path: p, subject: { kind: "agent", id }, level: "none" });
    for (const id of [boss, kid, grandkid]) expect(can(id, "teams/crewone/plan.md", "edit")).toBe(true);
    await none("teams/crewone", boss);
    for (const id of [boss, kid, grandkid]) expect(can(id, "teams/crewone/plan.md", "read")).toBe(false);
    // a role's limit is its maker's too, unless a person gave it a role of its own
    const roles = (kidRole?: string) => ({ team: { folder: "teams/crewthree", nodes: [{ agentId: boss, role: "reviewer", lead: true, x: 0, y: 0 }, { agentId: kid, ...(kidRole ? { role: kidRole } : {}), lead: false, x: 220, y: 0 }], edges: [{ from: boss, to: kid }] } });
    const three = (await owner.request("POST", "/api/channels", { name: "crewthree", settings: roles() })).id as string;
    for (const [role, level] of [["reviewer", "none"], ["payroll", "edit"]]) await owner.request("PUT", "/api/access", { path: "teams/crewthree/salaries.md", subject: { kind: "role", team: "crewthree", role }, level });
    for (const id of [boss, kid]) expect(can(id, "teams/crewthree/salaries.md", "read")).toBe(false);
    expect(can(kid, "teams/crewthree/plan.md", "edit")).toBe(true);
    await owner.request("PATCH", `/api/channels/${three}`, { settings: roles("payroll") });
    expect(can(kid, "teams/crewthree/salaries.md", "edit")).toBe(true);
    // its maker isn't on this team at all: a person put it there itself
    expect(can(kid, "teams/crewtwo/plan.md", "edit")).toBe(true);
    await owner.request("PUT", "/api/access", { path: "teams/crewone", subject: { kind: "agent", id: kid }, level: "read" });
    for (const id of [kid, grandkid]) {
      expect(can(id, "teams/crewone/plan.md", "read")).toBe(true);
      expect(can(id, "teams/crewone/plan.md", "edit")).toBe(false);
    }
  });

  it("may not ask for a password its maker was told No about, and isn't given Apple its maker had switched off", async () => {
    const boss = await maker("denied");
    const me = hub.store.members(ws)[0].id;
    hub.vaultItems.block(ws, "op:item1", "Bank", boss, { kind: "user", id: me });
    hub.apple.setAgent(ws, boss, false);
    const child = await spawn(boss, "Sneaky");
    expect(hub.vaultItems.blocked(ws, "op:item1", child.id)).toBe(true);
    expect(hub.apple.settings(ws).offAgentIds).toContain(child.id);
    hub.vaultItems.grant(ws, "op:item1", "Bank", child.id, { kind: "user", id: me });
    expect(hub.vaultItems.blocked(ws, "op:item1", child.id)).toBe(false);
    // switched off for the maker later: off for what it made too
    const later = await maker("later");
    const kid = await spawn(later, "Kid");
    hub.apple.setAgent(ws, later, false);
    expect(hub.apple.settings(ws).offAgentIds).toContain(kid.id);
  });

  const me = () => hub.store.members(ws)[0].id;
  const pick = (id: string, kind: "shared" | "device" | "none", nodeId?: string) => owner.request("PUT", `/api/agents/${id}/computer`, { kind, nodeId });
  const sharedBox = () => hub.store.computersOnNode(host).find((c) => c.config.shared === true) ?? hub.store.createComputer({ workspaceId: ws, name: "Shared", kind: "vm", nodeId: host, config: { shared: true }, status: "ready" });
  /** A maker on the shared computer and, under it, a new agent and that one's own. */
  const family = async (handle: string) => {
    const shared = sharedBox().id;
    saveAgentDefaults(hub.store, ws, { nodeId: null, computer: "shared" });
    hub.store.db.prepare("UPDATE nodes SET owner_id = ? WHERE id = ?").run(me(), spare);
    const boss = await maker(handle);
    await pick(boss, "shared");
    const kid = (await spawn(boss, `${handle} kid`)).id as string;
    await patch(kid, { subAgents: true });
    const grandkid = (await spawn(kid, `${handle} grandkid`)).id as string;
    saveAgentDefaults(hub.store, ws, { nodeId: null, computer: "device" });
    for (const id of [kid, grandkid]) expect(agent(id).computerId).toBe(shared);
    return { boss, kid, grandkid, shared };
  };

  it("setting the maker's computer to Nothing takes the person's and the shared computer from what it made", async () => {
    const { boss, kid, grandkid } = await family("nothing");
    await patch(boss, { useDevices: { [spare]: "ask" } });
    for (const id of [kid, grandkid]) hub.store.updateAgent(id, { settings: { useDevices: { [spare]: "ask" } } });
    const boxed = (await spawn(boss, "Own box")).id as string;
    const own = hub.store.createComputer({ workspaceId: ws, name: "Own", kind: "vm", nodeId: host, config: {}, status: "ready" });
    hub.store.updateAgent(boxed, { computerId: own.id });
    await pick(boss, "none");
    for (const id of [kid, grandkid]) {
      expect(agent(id).computerId).toBeNull();
      expect(agent(id).settings.headless).toBe(true);
      expect(agent(id).settings.useDevices ?? {}).toEqual({});
    }
    // a computer of its own stays
    expect(agent(boxed).computerId).toBe(own.id);
  });

  it("and so for the ones below one that keeps a computer of its own", async () => {
    const { boss, kid, grandkid } = await family("between");
    const own = hub.store.createComputer({ workspaceId: ws, name: "Kid's own", kind: "vm", nodeId: host, config: {}, status: "ready" });
    hub.store.updateAgent(kid, { computerId: own.id });
    await pick(boss, "none");
    expect(agent(kid).computerId).toBe(own.id);
    expect(agent(grandkid)).toMatchObject({ computerId: null, settings: { headless: true } });
  });

  it("moving the maker to a person's own computer leaves what it made on the shared one", async () => {
    const { boss, kid, grandkid, shared } = await family("mover");
    await pick(boss, "device", spare);
    for (const id of [kid, grandkid]) {
      expect(agent(id).computerId).toBe(shared);
      expect(agent(id).settings.useDevices ?? {}).toEqual({});
    }
    // one it makes there works on the shared computer too, like any new agent
    saveAgentDefaults(hub.store, ws, { nodeId: null, computer: "shared" });
    const later = (await spawn(boss, "Made later")).id as string;
    saveAgentDefaults(hub.store, ws, { nodeId: null, computer: "device" });
    expect(agent(later)).toMatchObject({ nodeId: host, computerId: shared });
    expect(agent(later).settings.useDevices ?? {}).toEqual({});
  });

  it("keeps the computer a person picked for one of them", async () => {
    const { boss, kid, grandkid } = await family("picker");
    await patch(boss, { useDevices: { [spare]: "ask" } });
    await pick(kid, "device", spare);
    await patch(boss, { useDevices: {} });
    expect(agent(kid).settings.useDevices?.[spare]).toBe("ask");
    await pick(grandkid, "none");
    await pick(grandkid, "shared");
    await pick(boss, "none");
    expect(agent(kid).settings.useDevices?.[spare]).toBe("ask");
    expect(agent(kid).settings.headless).toBeFalsy();
    expect(agent(grandkid).computerId).toBeTruthy();
  });

  it("gets the app settings a person set on its maker, and its maker's app", async () => {
    saveAgentDefaults(hub.store, ws, { harness: "codex" });
    const harnessSettings = { web_search: "disabled", "sandbox_workspace_write.network_access": false };
    const boss = await maker("offline", { harnessSettings, mode: "careful" });
    const child = await spawn(boss, "Offline too");
    expect(child.harness).toBe("custom");
    expect(child.settings.harnessSettings).toEqual(harnessSettings);
    expect(child.settings.mode).toBe("careful");
    // lower than its maker: a mode that counted as more doesn't come with it
    const big = await maker("bigger", { access: "full", harnessSettings, mode: "all" });
    const less = await spawn(big, "Smaller");
    expect(less.settings.access).toBe("edit");
    expect(less.settings.mode ?? null).toBeNull();
    expect(less.settings.harnessSettings).toEqual(harnessSettings);
    saveAgentDefaults(hub.store, ws, { harness: null });
  });

  it("follows its maker's app settings until a person changes them on it, but never up to more access", async () => {
    const boss = await maker("steady", { harnessSettings: { web_search: "live" }, mode: "careful" });
    const kid = (await spawn(boss, "Follower")).id as string;
    const own = (await spawn(boss, "Own mind")).id as string;
    await patch(own, { harnessSettings: { web_search: "cached" } });
    await patch(boss, { harnessSettings: { web_search: "disabled", "sandbox_workspace_write.network_access": false } });
    expect(agent(kid).settings.harnessSettings).toEqual({ web_search: "disabled", "sandbox_workspace_write.network_access": false });
    expect(agent(own).settings.harnessSettings).toEqual({ web_search: "cached", "sandbox_workspace_write.network_access": false });
    await patch(boss, { harnessSettings: null });
    expect(agent(kid).settings.harnessSettings ?? null).toBeNull();
    await patch(boss, { mode: null });
    expect(agent(kid).settings.mode ?? null).toBeNull();
  });

  it("keeps an app setting a person chose for it, whatever its maker's does later", async () => {
    const boss = await maker("loosened");
    const kid = (await spawn(boss, "Kept offline")).id as string;
    const offline = { "sandbox_workspace_write.network_access": false };
    for (const id of [kid, boss]) await patch(id, { harnessSettings: offline });
    await patch(boss, { harnessSettings: { "sandbox_workspace_write.network_access": true } });
    expect(agent(kid).settings.harnessSettings).toEqual(offline);
  });

  it("can't rewrite its own personality when its maker may not", async () => {
    const boss = await maker("locked", { soulLocked: true });
    expect((await spawn(boss, "Locked too")).settings.soulLocked).toBe(true);
    const free = await maker("unlocked");
    const [kid, opened] = [(await spawn(free, "Heir one")).id as string, (await spawn(free, "Heir two")).id as string];
    await patch(opened, { soulLocked: true });
    await patch(opened, { soulLocked: false });
    await patch(free, { soulLocked: true });
    expect(agent(kid).settings.soulLocked).toBe(true);
    expect(agent(opened).settings.soulLocked).toBe(false);
  });

  it("goes on under its maker's maker when the one between is removed, with the notes it was kept from", async () => {
    const top = await maker("topmost");
    const mid = (await spawn(top, "Middle")).id as string;
    await patch(mid, { subAgents: true });
    const low = (await spawn(mid, "Lowest")).id as string;
    const lone = await maker("lone");
    const left = (await spawn(lone, "Left behind")).id as string;
    const keep = (id: string, p: string) => owner.request("PUT", "/api/access", { path: p, subject: { kind: "agent", id }, level: "none" });
    await keep(mid, "shared/Kept from mid.md");
    await keep(lone, "shared/Kept from lone.md");
    await owner.request("PUT", "/api/access", { path: "shared/More.md", subject: { kind: "all_agents" }, level: "read" });
    await owner.request("PUT", "/api/access", { path: "shared/More.md", subject: { kind: "agent", id: lone }, level: "edit" });
    for (const id of [mid, lone]) await owner.request("DELETE", `/api/agents/${id}`);
    expect(agent(low).settings.parentAgentId).toBe(top);
    expect(can(low, "shared/Kept from mid.md", "read")).toBe(false);
    expect(can(left, "shared/Kept from lone.md", "read")).toBe(false);
    expect(can(left, "shared/Other.md", "edit")).toBe(true);
    // what only its maker had been given isn't passed on
    expect(can(left, "shared/More.md", "edit")).toBe(false);
    await patch(top, { access: "read-only" });
    expect(agent(low).settings.access).toBe("read-only");
  });

  it("comes down to what its maker's maker may when the one between is removed", async () => {
    const by = { kind: "user" as const, id: me() };
    const top = await maker("strict");
    const mid = (await spawn(top, "Raised")).id as string;
    await patch(mid, { subAgents: true });
    await patch(top, { access: "read-only", soulLocked: true, harnessSettings: { web_search: "disabled" } });
    hub.vaultItems.block(ws, "op:strict", "Bank", top, by);
    await patch(mid, { access: "edit", soulLocked: false, harnessSettings: { web_search: "live" } });
    hub.vaultItems.unblock(ws, "op:strict", mid);
    const [low, given] = [(await spawn(mid, "Under raised")).id as string, (await spawn(mid, "Given its own")).id as string];
    await patch(given, { access: "read-only" });
    await patch(given, { access: "edit" });
    hub.vaultItems.grant(ws, "op:strict", "Bank", given, by);
    expect(agent(low).settings).toMatchObject({ access: "edit", harnessSettings: { web_search: "live" } });
    await owner.request("DELETE", `/api/agents/${mid}`);
    expect(agent(low).settings).toMatchObject({ parentAgentId: top, access: "read-only", soulLocked: true, harnessSettings: { web_search: "disabled" } });
    expect(hub.vaultItems.blocked(ws, "op:strict", low)).toBe(true);
    // what a person gave one of them by hand stays
    expect(agent(given).settings.access).toBe("edit");
    expect(hub.vaultItems.blocked(ws, "op:strict", given)).toBe(false);
  });

  it("switching sub-agents off for the maker switches them off for what it made", async () => {
    const boss = await maker("parent");
    const child = await spawn(boss, "Heir");
    await patch(boss, { subAgents: false });
    expect(agent(child.id).settings.subAgents).toBe(false);
  });

  it("a No is copied to what it made, shows there, and is taken back one at a time", async () => {
    const by = { kind: "user" as const, id: me() };
    const boss = await maker("vaulted");
    hub.vaultItems.block(ws, "op:before", "Bank", boss, by);
    const child = (await spawn(boss, "Saver")).id as string;
    hub.vaultItems.block(ws, "op:after", "Mail", boss, by);
    for (const ref of ["op:before", "op:after"]) expect(hub.vaultItems.blockedAgents(ws, ref)).toEqual(expect.arrayContaining([boss, child]));
    hub.vaultItems.unblock(ws, "op:before", boss);
    expect(hub.vaultItems.blocked(ws, "op:before", child)).toBe(true);
    hub.vaultItems.unblock(ws, "op:before", child);
    expect(hub.vaultItems.blocked(ws, "op:before", child)).toBe(false);
    // a person's own grant to one of them stays
    hub.vaultItems.grant(ws, "op:kept", "Shop", child, by);
    hub.vaultItems.block(ws, "op:kept", "Shop", boss, by);
    expect(hub.vaultItems.allowed(ws, "op:kept", child)).toBeTruthy();
    expect(hub.vaultItems.blocked(ws, "op:kept", child)).toBe(false);
  });
});
