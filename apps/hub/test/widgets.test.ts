import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { defaultAppearance, type WidgetSnapshot } from "@bubble-ai/core";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/**
 * iPhone widgets: the snapshot and who sees what in it, agents' custom widgets, the widget-only
 * sign-in, answering from a widget, and the pushes that refresh widgets and Live Activities. A fake
 * device runs the agents and a fake transport stands in for APNs: nothing leaves this machine.
 *
 * The JSON the Swift tests decode is written here (UPDATE_WIDGET_FIXTURES=1), so the two can't drift.
 */

const FIXTURES = path.join(import.meta.dirname, "../../ios/WispTests");

let dir: string;
let url: string;
let hub: Hub;
let close: () => Promise<void>;
let ownerToken: string;
let ownerId: string;
let memberToken: string;
let memberId: string;
let guestToken: string;
let ws: string;
let nodeId: string;
let nodeToken: string;
let device: Device;
const sockets: WebSocket[] = [];

const until = async <T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 5000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("timed out");
};
const pause = (ms = 60) => new Promise((r) => setTimeout(r, ms));

interface Device {
  run: (words: string) => Promise<{ runId: string; agentId: string; channelId: string }>;
  event: (runId: string, event: unknown) => void;
  done: (runId: string, finalText?: string) => Promise<void>;
}

async function connectDevice(): Promise<Device> {
  const socket = new WebSocket(url.replace("http", "ws") + "/ws/node", { headers: { authorization: `Bearer ${nodeToken}` } });
  sockets.push(socket);
  const got: any[] = [];
  const send = (msg: unknown) => socket.send(JSON.stringify(msg));
  await new Promise<void>((resolve, reject) => {
    socket.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      got.push(msg);
      if (msg.type === "welcome") resolve();
    });
    socket.on("error", reject);
  });
  send({ type: "hello", nodeName: "box", agents: [] });
  send({ type: "capabilities", capabilities: { platform: "linux", arch: "x64", screen: { ok: false, detail: "off" }, vm: { ok: false, detail: "none" }, paused: false } });
  await until(() => hub.isNodeOnline(nodeId));
  return {
    run: (words) => until(() => got.find((m) => m.type === "run" && m.run.prompt.includes(words))?.run),
    event: (runId, event) => send({ type: "run_event", runId, event }),
    async done(runId, finalText = "ok") {
      send({ type: "run_done", runId, finalText });
      await until(() => hub.store.run(runId)?.status !== "running");
    },
  };
}

// --- APNs, faked ---------------------------------------------------------------

interface Pushed {
  token: string;
  headers: Record<string, string>;
  body: any;
}
const pushed: Pushed[] = [];
const gone = new Set<string>();
const p8 = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const toPhone = (token: string) => pushed.filter((p) => p.token === token);

// --- HTTP --------------------------------------------------------------------------

async function api(method: string, p: string, body?: unknown, token = ownerToken, headers: Record<string, string> = {}) {
  const res = await fetch(url + p, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, etag: res.headers.get("etag"), text, data: (text && text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : null) as any };
}

const snapshot = async (token = ownerToken): Promise<WidgetSnapshot> => {
  const r = await api("GET", "/api/widgets/snapshot", undefined, token);
  expect(r.status).toBe(200);
  return r.data;
};
const agentIn = (s: WidgetSnapshot, agentId: string) => s.agents.find((a) => a.id === agentId)!;

const signIn = async (email: string) => (await api("POST", "/api/auth/login", { email, password: "password123" }, "")).data.token as string;
const widgetToken = async (session = ownerToken) => (await api("POST", "/api/widgets/token", {}, session)).data.token as string;

let n = 0;
async function makeAgent(name = `Agent ${++n}`, onDevice = true) {
  const handle = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const a = (await api("POST", "/api/agents", { handle, name, harness: "custom", ...(onDevice ? { nodeId } : {}) })).data;
  return { id: a.id as string, handle, name };
}
const dmOf = (agentId: string, userId = ownerId) => hub.store.dmChannel(ws, userId, agentId).id;
const say = (channelId: string, body: string, token = ownerToken) => api("POST", `/api/channels/${channelId}/messages`, { body }, token);

/** An agent working on `words` for whoever sent them. */
async function working(words: string, name?: string, token = ownerToken, userId = ownerId) {
  const agent = await makeAgent(name);
  // an agent on the owner's device takes requests from others only once it's opened to them
  hub.store.updateAgent(agent.id, { settings: { anyoneCanAsk: true, respondTo: "anyone" } });
  const channelId = dmOf(agent.id, userId);
  expect((await say(channelId, words, token)).status).toBe(200);
  const run = await device.run(words);
  return { agent, run, channelId, sid: `${agent.id}~${channelId}~` };
}

/** A card from an agent, as approval_request and its cousins post them. */
async function ask(agentId: string, channelId: string, summary: string, extra: Record<string, unknown> = {}) {
  const approval = hub.store.createApproval({ workspaceId: ws, agentId, channelId, threadId: null, summary, details: "", ...extra });
  hub.postMessage({ channelId, author: { kind: "agent", id: agentId }, body: `Can I go ahead? ${summary}`, parts: [{ type: "approval", approvalId: approval.id }], route: false });
  hub.broadcast(ws, { type: "approval", approval }, hub.audience(channelId));
  await pause(5);
  return approval;
}

async function checkBack(agentId: string, channelId: string, body: string, replies: string[]) {
  const m = hub.postMessage({ channelId, author: { kind: "agent", id: agentId }, body, parts: [{ type: "checkback", replies }], route: false });
  await pause(5);
  return m;
}

/** An agent's own tools, speaking for one run. */
async function toolsFor(agent: { id: string }, runId?: string) {
  const server = await createWispMcp(new WispClient({ url, token: nodeToken, agentId: agent.id, ...(runId ? { runId } : {}) }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(b);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
  };
}

/** Random ids and clock times replaced with steady ones, so a fixture only changes when the shape does. */
function steady(value: unknown): unknown {
  const ids = new Map<string, string>();
  const name = (raw: string) => raw.replace(/\b(agent|agt|ch|chn|apr|msg|wdg|cmp|usr)_[A-Za-z0-9_-]{12}/g, (found, prefix: string) => {
    if (!ids.has(found)) ids.set(found, `${prefix}_${ids.size + 1}`);
    return ids.get(found)!;
  });
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "string") return /^\d{4}-\d{2}-\d{2}T/.test(v) ? "2026-01-02T03:04:05.000Z" : name(v);
    if (typeof v === "number" && ["startedAt", "endedAt", "timestamp", "stale-date", "dismissal-date"].includes(key)) return 1767323045;
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk(value, "");
}

async function matchesFixture(file: string, value: unknown) {
  const at = path.join(FIXTURES, file);
  const made = steady(value);
  if (process.env.UPDATE_WIDGET_FIXTURES) await fs.writeFile(at, JSON.stringify(made, null, 2) + "\n");
  expect(made, `${file} is out of date: run this test with UPDATE_WIDGET_FIXTURES=1`).toEqual(JSON.parse(await fs.readFile(at, "utf8")));
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-widgets-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  hub.sessions.progressMs = 30;
  hub.apns.transport = async (_origin, p, headers, body) => {
    const token = p.split("/").pop()!;
    pushed.push({ token, headers, body: JSON.parse(body) });
    return gone.has(token) ? { status: 410, reason: "Unregistered" } : { status: 200 };
  };
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = (await api("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything" }, "")).data;
  ownerToken = setup.token;
  ws = setup.workspace.id;
  ownerId = (await api("GET", "/api/me")).data.user.id;
  await api("PUT", "/api/settings/agents", { maxRunsPerMinute: 200 });
  const made = (await api("POST", "/api/nodes", { name: "box" })).data;
  nodeId = made.node.id;
  nodeToken = made.token;
  const join = async (role: "member" | "guest") => {
    const u = (await api("POST", "/api/members", { email: `${role}@example.com`, name: role, password: "password123", role })).data;
    return { id: u.id as string, token: await signIn(`${role}@example.com`) };
  };
  const m = await join("member");
  memberId = m.id;
  memberToken = m.token;
  guestToken = (await join("guest")).token;
  hub.apns.saveConfig(ws, { keyId: "KEY1234567", teamId: "TEAM123456", key: p8, topic: "ai.bubbleai.ios", environment: "sandbox" });
  device = await connectDevice();
});

afterEach(async () => {
  // nothing left running or waiting for the next test
  for (const r of hub.store.db.prepare("SELECT id FROM runs WHERE status IN ('queued','running')").all() as { id: string }[]) hub.cancelRun(r.id);
  for (const a of hub.store.approvals(ws, "pending")) hub.store.decideApproval(a.id, "denied", ownerId, "");
  await pause(30);
  for (const a of hub.store.agents(ws)) hub.store.deleteAgent(a.id);
  hub.store.db.prepare("DELETE FROM widget_placed").run();
  hub.store.db.prepare("DELETE FROM widget_activities").run();
  hub.store.db.prepare("DELETE FROM push_devices").run();
  pushed.length = 0;
  gone.clear();
});

afterAll(async () => {
  for (const s of sockets) s.terminate();
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("the snapshot", () => {
  it("has each agent's state, what it's doing, what needs you and your widgets", async () => {
    const atlas = await makeAgent("Atlas", false);
    const sage = await makeAgent("Sage", false);
    await makeAgent("Echo", false);
    const { agent: nova, run, channelId } = await working("Count the flour sacks", "Nova");
    device.event(run.runId, { type: "tool_call", name: "Edit", input: { file_path: "/shop/stock.csv" } });
    await ask(atlas.id, dmOf(atlas.id), "Send the order to the mill?");
    const q = await checkBack(sage.id, dmOf(sage.id), "How did the tasting go?", ["Went well", "Not yet"]);
    const call = await toolsFor(nova, run.runId);
    for (const args of [
      { key: "flour", kind: "number", title: "Flour left", value: "62%", caption: "Tuesday", progress: 0.62 },
      { key: "orders", kind: "progress", title: "Orders packed", current: 3, total: 8, unit: "boxes" },
      { key: "today", kind: "list", title: "Today", items: [{ label: "Proof dough", done: true }, { label: "Call Sam", value: "3 pm" }] },
      { key: "note", kind: "note", title: "Oven", text: "Runs 10° hot" },
      { key: "fair", kind: "countdown", title: "Food fair", until: "2027-03-01T09:00:00Z", caption: "Stall 12", stale_after_minutes: 60 },
    ]) expect(await call("widget_set", args)).toMatchObject({ isError: false });

    const s = await until(async () => {
      const s = await snapshot();
      return agentIn(s, nova.id).line === "Editing stock.csv" ? s : null;
    });
    expect(s.counts).toEqual({ working: 1, waiting: 2, idle: 1, needsYou: 2 });
    expect(s.agents.map((a) => [a.name, a.state])).toEqual([["Atlas", "waiting"], ["Sage", "waiting"], ["Nova", "working"], ["Echo", "idle"]]);
    expect(agentIn(s, nova.id)).toMatchObject({ channelId, since: expect.any(String), look: { color: expect.stringMatching(/^#/) } });
    expect(agentIn(s, atlas.id)).toMatchObject({ line: "Send the order to the mill?" });
    expect(s.needsYou).toEqual([
      expect.objectContaining({ id: q.id, kind: "question", agentId: sage.id, text: "How did the tasting go?", openInApp: false, choices: [{ id: "0", label: "Went well", openInApp: false }, { id: "1", label: "Not yet", openInApp: false }] }),
      expect.objectContaining({ kind: "approval", agentId: atlas.id, openInApp: true, channelId: dmOf(atlas.id), choices: [{ id: "approve", label: "Approve", openInApp: true }, { id: "deny", label: "Deny", openInApp: false }] }),
    ]);
    expect(s.widgets.map((w) => w.kind)).toEqual(["number", "progress", "list", "note", "countdown"]);
    expect(s.widgets[0]).toMatchObject({ agentId: nova.id, key: "flour", title: "Flour left", value: "62%", channelId });
    expect(s.widgets[4].staleAfter).toEqual(expect.any(String));
    await matchesFixture("widget-snapshot-fixture.json", s);
  });

  it("costs nothing when unchanged", async () => {
    const atlas = await makeAgent("Atlas", false);
    const first = await api("GET", "/api/widgets/snapshot");
    expect(first.etag).toBeTruthy();
    const again = await api("GET", "/api/widgets/snapshot", undefined, ownerToken, { "if-none-match": first.etag! });
    expect([again.status, again.text]).toEqual([304, ""]);
    await ask(atlas.id, dmOf(atlas.id), "Post the menu?");
    const changed = await api("GET", "/api/widgets/snapshot", undefined, ownerToken, { "if-none-match": first.etag! });
    expect(changed.status).toBe(200);
    expect(changed.etag).not.toBe(first.etag);
  });

  it("gives members and guests only what the app already shows them", async () => {
    const { agent, run } = await working("Draft the owner's private plan", "Private");
    device.event(run.runId, { type: "tool_call", name: "Edit", input: { file_path: "/x/private-plan.md" } });
    const ownerCard = await ask(agent.id, dmOf(agent.id), "Delete the private plan?");
    await checkBack(agent.id, dmOf(agent.id), "How was it?", ["Fine"]);
    const asMember = await snapshot(memberToken);
    // the agent is busy for everyone (the app's list says so), and that's all a member learns
    expect(agentIn(asMember, agent.id)).toEqual({ id: agent.id, name: "Private", look: expect.any(Object), state: "working" });
    expect(asMember.needsYou).toEqual([]);
    expect(JSON.stringify(asMember)).not.toMatch(/private plan|private-plan/i);
    const asGuest = await snapshot(guestToken);
    expect(asGuest).toMatchObject({ needsYou: [], widgets: [], counts: { needsYou: 0 } });
    expect(Object.keys(agentIn(asGuest, agent.id)).sort()).toEqual(["id", "look", "name", "state"]);
    expect((await api("GET", "/api/widgets/snapshot", undefined, "")).status).toBe(401);
    expect((await api("GET", "/api/widgets/snapshot", undefined, nodeToken)).status).toBe(401);
    expect(ownerCard.status).toBe("pending");
  });

  it("keeps other people's private chats off an owner's screen, and a member sees their own", async () => {
    const { agent, run } = await working("Plan the member's surprise party", "Helper", memberToken, memberId);
    device.event(run.runId, { type: "tool_call", name: "Edit", input: { file_path: "/x/surprise.md" } });
    await ask(agent.id, dmOf(agent.id, memberId), "Book the hall?");
    const owner = await snapshot();
    expect(owner.needsYou).toEqual([]);
    expect(JSON.stringify(owner)).not.toMatch(/surprise|hall/i);
    const member = await snapshot(memberToken);
    expect(member.needsYou).toEqual([expect.objectContaining({ agentId: agent.id, text: "Book the hall?" })]);
  });

  it("shows cards that are one person's or an owner's only to them, all opening in the app", async () => {
    const atlas = await makeAgent("Atlas", false);
    const room = (await api("POST", "/api/channels", { name: "crew-widgets", members: [{ kind: "agent", id: atlas.id }, { kind: "agent", id: (await makeAgent("Bo", false)).id }, { kind: "user", id: memberId }] })).data;
    await ask(atlas.id, room.id, "Use your Bank login", { login: { itemId: "i", title: "Bank", site: "bank.example", ownerId: memberId } });
    await ask(atlas.id, room.id, "Text Sam", { apple: { op: { op: "messages_send", to: "Sam", text: "hi" } } });
    const owner = await snapshot();
    const member = await snapshot(memberToken);
    expect(owner.needsYou.map((x) => x.text)).toEqual(["Text Sam"]);
    expect(member.needsYou.map((x) => x.text)).toEqual(["Use your Bank login"]);
    for (const need of [...owner.needsYou, ...member.needsYou]) expect(need.choices.every((c) => c.openInApp)).toBe(true);
  });

  it("hides secrets and cuts long text", async () => {
    const atlas = await makeAgent("Atlas", false);
    expect((await api("POST", "/api/vault/items", { type: "credential", name: "Mill", values: { MILL_KEY: "mill-secret-value-123456" }, hosts: ["mill.test"] })).status).toBe(200);
    await ask(atlas.id, dmOf(atlas.id), `Use mill-secret-value-123456 and sk-abcdefghijklmnopqrstuvwxyz ${"x".repeat(300)}`);
    const s = await snapshot();
    expect(JSON.stringify(s)).not.toMatch(/mill-secret-value|sk-abcdef/);
    expect(s.needsYou[0].text.length).toBeLessThanOrEqual(120);
    expect(agentIn(s, atlas.id).line!.length).toBeLessThanOrEqual(60);
  });

  // twenty agents take a few seconds to make: each starts its own memory notes
  it("stays under 8 KB for 20 agents with work, cards and widgets", async () => {
    const first = await working("Reconcile the supplier invoices for October and November", "Bookkeeper Bernadette");
    const call = await toolsFor(first.agent, first.run.runId);
    for (let i = 0; i < 5; i++) await call("widget_set", { key: `w${i}`, kind: "number", title: `Flour left shelf ${i}`, value: "62%", caption: "Tuesday afternoon", progress: 0.62 });
    for (let i = 0; i < 19; i++) {
      const a = await makeAgent(`Shop assistant number ${i}`, false);
      if (i < 6) await ask(a.id, dmOf(a.id), `Send the weekly summary number ${i} to the whole team?`);
      else dmOf(a.id);
    }
    const r = await api("GET", "/api/widgets/snapshot");
    expect(r.data.agents).toHaveLength(20);
    expect(r.data.needsYou).toHaveLength(5);
    expect(r.data.counts.needsYou).toBe(6);
    expect(Buffer.byteLength(r.text)).toBeLessThan(8192);
    // setting up twenty agents takes 7 s on a quiet computer; it is the size that counts here
  }, 120_000);
});

describe("custom widgets", () => {
  const number = (value: string) => ({ key: "flour", kind: "number", title: "Flour left", value });

  it("belong to the person the agent is working for, and update in place", async () => {
    const mine = await working("Keep an eye on my flour", "Atlas");
    const call = await toolsFor(mine.agent, mine.run.runId);
    await call("widget_set", number("62%"));
    await call("widget_set", number("58%"));
    expect((await snapshot()).widgets).toEqual([expect.objectContaining({ value: "58%" })]);
    expect((await snapshot(memberToken)).widgets).toEqual([]);
    expect((await call("widget_list")).text).toContain("58%");

    await device.done(mine.run.runId);
    await say(dmOf(mine.agent.id, memberId), "and my sugar please", memberToken);
    const theirs = await device.run("and my sugar please");
    const forMember = await toolsFor(mine.agent, theirs.runId);
    expect((await forMember("widget_list")).text).toBe("You have no widgets for them.");
    await forMember("widget_set", { ...number("10%"), title: "Sugar" });
    expect((await snapshot(memberToken)).widgets).toEqual([expect.objectContaining({ title: "Sugar" })]);
    expect((await snapshot()).widgets).toEqual([expect.objectContaining({ title: "Flour left" })]);
    // a run that's over names nobody
    expect((await call("widget_set", number("1%"))).text).toContain("not working for anyone");
    // the member can't remove the owner's
    expect((await api("DELETE", `/api/widgets/${(await snapshot()).widgets[0].id}`, undefined, memberToken)).status).toBe(404);
    expect((await forMember("widget_remove", { key: "flour" })).text).toBe('Removed "Sugar".');
    expect((await snapshot()).widgets).toHaveLength(1);
  });

  it("are each agent's own, within 5 an agent and 20 a person", async () => {
    const calls = [];
    for (let i = 0; i < 5; i++) {
      const w = await working(`track things ${i}`, `Keeper ${i}`);
      calls.push(await toolsFor(w.agent, w.run.runId));
    }
    for (let i = 0; i < 4; i++) for (let k = 0; k < 5; k++) expect((await calls[i]("widget_set", { ...number("1"), key: `k${k}` })).isError).toBe(false);
    expect((await calls[0]("widget_set", { ...number("1"), key: "sixth" })).text).toContain("already have 5 widgets");
    expect((await calls[4]("widget_set", number("1"))).text).toContain("already have 20 widgets");
    // changing one that exists is still fine
    expect((await calls[0]("widget_set", { ...number("2"), key: "k0" })).isError).toBe(false);
    const all = (await snapshot()).widgets;
    expect(all).toHaveLength(20);
    // another agent's widget is out of reach, by key or by id
    expect((await calls[4]("widget_remove", { key: all[0].id })).text).toContain("you have no widget");
  });

  it("refuse secrets, bad values and chats they shouldn't link", async () => {
    const w = await working("watch the shop", "Atlas");
    const call = await toolsFor(w.agent, w.run.runId);
    const other = await makeAgent("Other", false);
    expect((await api("POST", "/api/vault/items", { type: "credential", name: "Till", values: { TILL_KEY: "till-secret-9988776655" }, hosts: ["till.test"] })).status).toBe(200);
    const note = (text: string) => call("widget_set", { key: "n", kind: "note", title: "Note", text });
    for (const secret of ["till-secret-9988776655", "password: hunter2222", "sk-abcdefghijklmnopqrstuvwxyz", "4242 4242 4242 4242"]) expect((await note(secret)).text).toContain("can't hold passwords");
    expect((await note("x".repeat(161))).isError).toBe(true);
    expect((await call("widget_set", { key: "Bad Key", kind: "note", title: "N", text: "hi" })).isError).toBe(true);
    expect((await call("widget_set", { key: "n", kind: "number", title: "N" })).text).toContain("value");
    expect((await call("widget_set", { key: "n", kind: "note", title: "N", text: "hi", value: "3" })).text).toContain("a note widget has no value");
    const direct = new WispClient({ url, token: nodeToken, agentId: w.agent.id, runId: w.run.runId });
    await expect(direct.setWidget({ key: "n", content: { kind: "note", title: "N", text: "hi" }, channelId: dmOf(other.id) })).rejects.toThrow("isn't one you're both in");
    expect((await snapshot()).widgets).toEqual([]);
  });

  it("can be listed, removed and switched off by their person", async () => {
    const w = await working("keep the count", "Atlas");
    const call = await toolsFor(w.agent, w.run.runId);
    await call("widget_set", number("9"));
    await call("widget_set", { ...number("8"), key: "second" });
    const listed = (await api("GET", "/api/widgets")).data;
    expect(listed).toMatchObject({ widgets: [{ key: "flour", agentId: w.agent.id }, { key: "second" }], off: [], placed: [] });
    expect((await api("DELETE", `/api/widgets/${listed.widgets[1].id}`)).status).toBe(200);

    expect((await api("PATCH", "/api/widgets/settings", { agentId: w.agent.id, enabled: false })).data).toEqual({ off: [w.agent.id] });
    expect((await snapshot()).widgets).toEqual([]);
    expect((await call("widget_set", number("7"))).text).toContain("turned your widgets off");
    expect((await call("widget_list")).text).toContain("turned your widgets off");
    expect((await api("PATCH", "/api/widgets/settings", { agentId: w.agent.id, enabled: true })).data).toEqual({ off: [] });
    expect((await snapshot()).widgets).toEqual([expect.objectContaining({ value: "9" })]);
    expect((await api("PATCH", "/api/widgets/settings", { agentId: "nope", enabled: false })).status).toBe(404);
    // people don't write widgets, agents don't change settings
    expect((await api("PUT", "/api/widgets", { key: "x", content: { kind: "note", title: "t", text: "t" } })).status).toBe(403);
    expect((await api("PATCH", "/api/widgets/settings", { agentId: w.agent.id, enabled: false }, nodeToken, { "x-wisp-agent": w.agent.id })).status).toBe(403);
    // gone with its agent
    hub.store.deleteAgent(w.agent.id);
    expect((await api("GET", "/api/widgets")).data.widgets).toEqual([]);
  });
});

describe("the widget's own sign-in", () => {
  it("reads and reports for widgets, and is refused everywhere else", async () => {
    const atlas = await makeAgent("Atlas", false);
    const card = await ask(atlas.id, dmOf(atlas.id), "Wire the money?");
    const token = await widgetToken();
    expect(token).toMatch(/^wr_widget_/);
    expect((await api("GET", "/api/widgets/snapshot", undefined, token)).data.needsYou).toHaveLength(1);
    expect((await api("PUT", "/api/widgets/placed", { kinds: ["agents", "custom"] }, token)).status).toBe(200);
    for (const [method, p, body] of [
      ["GET", "/api/me"],
      ["GET", "/api/agents"],
      ["GET", "/api/channels"],
      ["GET", `/api/channels/${dmOf(atlas.id)}/messages`],
      ["GET", "/api/approvals"],
      ["GET", `/api/approvals/${card.id}`],
      ["GET", "/api/sessions"],
      ["GET", "/api/widgets"],
      ["POST", "/api/widgets/token", {}],
      ["PATCH", "/api/widgets/settings", { agentId: atlas.id, enabled: false }],
      ["DELETE", "/api/widgets/wdg_x"],
      ["POST", "/api/auth/logout", {}],
      ["POST", "/api/me/push", { token: "a".repeat(64) }],
      ["POST", `/api/dm/${atlas.id}`, {}],
    ] as [string, string, unknown?][]) {
      const r = await api(method, p, body, token);
      expect([p, r.status === 401 || r.status === 403 || p === "/api/auth/logout"]).toEqual([p, true]);
    }
    // logging "out" with it ends nothing
    expect((await api("GET", "/api/widgets/snapshot", undefined, token)).status).toBe(200);
    // no live events either
    const socket = new WebSocket(url.replace("http", "ws") + "/ws");
    sockets.push(socket);
    const code = await new Promise<number>((resolve) => {
      socket.on("open", () => socket.send(JSON.stringify({ token })));
      socket.on("close", resolve);
    });
    expect(code).toBe(4401);
  });

  it("fetches an agent's photo, and no other file", async () => {
    const atlas = await makeAgent("Atlas", false);
    const token = await widgetToken();
    const photo = () => api("GET", `/api/widgets/agents/${atlas.id}/photo`, undefined, token);
    expect((await photo()).status).toBe(404);
    const upload = async (mime: string) => {
      const res = await fetch(url + "/api/files", { method: "POST", headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/octet-stream", "x-filename": "face", "x-mime-type": mime }, body: Buffer.from(`${mime} bytes`) });
      return ((await res.json()) as { id: string }).id;
    };
    const wear = (file: string) => hub.store.updateAgent(atlas.id, { settings: { appearance: { ...defaultAppearance("atlas"), photo: `/api/files/${file}` } } });
    const image = await upload("image/png");
    wear(image);
    expect(agentIn(await snapshot(token), atlas.id).look.photo).toBe(`/api/files/${image}`);
    expect(await photo()).toMatchObject({ status: 200, text: "image/png bytes" });
    expect((await api("GET", `/api/files/${image}`, undefined, token)).status).toBe(401);
    wear(await upload("text/html"));
    expect((await photo()).status).toBe(404);
  });

  it("is replaced by the next one and ends with the sign-in it came from", async () => {
    const session = await signIn("member@example.com");
    const first = await widgetToken(session);
    const second = await widgetToken(session);
    expect((await api("GET", "/api/widgets/snapshot", undefined, first)).status).toBe(401);
    expect((await api("GET", "/api/widgets/snapshot", undefined, second)).status).toBe(200);
    await api("POST", "/api/auth/logout", {}, session);
    expect((await api("GET", "/api/widgets/snapshot", undefined, second)).status).toBe(401);

    const expired = await signIn("member@example.com");
    const third = await widgetToken(expired);
    hub.store.db.prepare("UPDATE tokens SET expires_at = '2000-01-01T00:00:00.000Z' WHERE hash = ?").run(crypto.createHash("sha256").update(expired).digest("hex"));
    expect((await api("GET", "/api/widgets/snapshot", undefined, third)).status).toBe(401);
    expect((await api("POST", "/api/widgets/token", {}, nodeToken)).status).toBe(401);
  });
});

describe("answering from a widget", () => {
  const decide = (id: string, body: unknown, token: string) => api("POST", `/api/approvals/${id}/decide`, body, token);

  it("says no to a card once; a yes needs the app", async () => {
    const atlas = await makeAgent("Atlas", false);
    const card = await ask(atlas.id, dmOf(atlas.id), "Order 40 sacks?");
    const token = await widgetToken();
    expect((await decide(card.id, { approve: true }, token)).data).toEqual({ error: "Open Bubble AI to answer this one." });
    expect((await decide(card.id, { approve: false, note: "typed words" }, token)).status).toBe(403);
    expect((await decide(card.id, { approve: false, always: true }, token)).status).toBe(403);
    expect(hub.store.approval(card.id)!.status).toBe("pending");
    const two = await Promise.all([decide(card.id, { approve: false }, token), decide(card.id, { approve: false }, token)]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(two.find((r) => r.status === 409)!.data).toEqual({ error: "That was already answered." });
    expect(hub.store.approval(card.id)).toMatchObject({ status: "denied", decidedBy: ownerId });
    // answered elsewhere first: the late tap is refused, and nothing is answered twice
    expect((await snapshot()).needsYou).toEqual([]);
    expect((await decide("apr_nothing", { approve: false }, token)).status).toBe(404);
  });

  it("can't touch someone else's card, or one that belongs in the app", async () => {
    const atlas = await makeAgent("Atlas", false);
    const theirs = await ask(atlas.id, dmOf(atlas.id, memberId), "Tidy the drive?");
    const special = await ask(atlas.id, dmOf(atlas.id), "Text Sam", { apple: { op: { op: "messages_send", to: "Sam", text: "hi" } } });
    const owner = await widgetToken();
    const member = await widgetToken(await signIn("member@example.com"));
    const guest = await widgetToken(await signIn("guest@example.com"));
    expect((await decide(special.id, { approve: false }, owner)).status).toBe(403);
    expect((await decide(special.id, { approve: false }, member)).status).toBe(404);
    expect((await decide(theirs.id, { approve: false }, owner)).status).toBe(404);
    expect((await decide(theirs.id, { approve: false }, guest)).status).toBe(404);
    expect((await decide(theirs.id, { approve: false }, member)).status).toBe(200);
  });

  it("sends a question's quick answer once, as a reply to that question", async () => {
    const atlas = await makeAgent("Atlas", false);
    const channelId = dmOf(atlas.id);
    const q = await checkBack(atlas.id, channelId, "How did the tasting go?", ["Went well", "Not yet"]);
    const token = await widgetToken();
    const answer = (body: unknown, t = token, ch = channelId) => api("POST", `/api/channels/${ch}/messages`, body, t);
    expect((await answer({ body: "Buy everything", replyToId: q.id })).status).toBe(403);
    expect((await answer({ body: "Went well", replyToId: q.id, fileIds: [] })).status).toBe(403);
    expect((await answer({ body: "Went well" })).status).toBe(409);
    const two = await Promise.all([answer({ body: "Went well", replyToId: q.id }), answer({ body: "Went well", replyToId: q.id })]);
    expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(two.find((r) => r.status === 409)!.data).toEqual({ error: "That question was already answered." });
    const said = hub.store.db.prepare("SELECT body FROM messages WHERE channel_id = ? AND author_kind = 'user' AND author_id != 'system'").all(channelId);
    expect(said).toEqual([{ body: "Went well" }]);
    expect((await snapshot()).needsYou).toEqual([]);
    // an older question's widget can't answer a newer one
    const newer = await checkBack(atlas.id, channelId, "And the second batch?", ["Went well"]);
    expect((await answer({ body: "Went well", replyToId: q.id })).status).toBe(409);
    expect((await answer({ body: "Went well", replyToId: newer.id })).status).toBe(200);
    // a chat that isn't theirs
    const theirs = dmOf(atlas.id, memberId);
    const mq = await checkBack(atlas.id, theirs, "How was lunch?", ["Good"]);
    expect((await answer({ body: "Good", replyToId: mq.id }, token, theirs)).status).toBe(409);
  });

  it("sends anything about money, sending, deleting or a go-ahead to the app", async () => {
    const token = await widgetToken();
    const risky: [string, string[]][] = [
      ["The mill quoted $400. Good?", ["Yes"]],
      ["The draft is ready.", ["Send it", "Wait"]],
      ["Three old files are left over. Delete them?", ["Yes"]],
      ["Should I go ahead?", ["Yes", "No"]],
      ["¿Lo mando ahora? Está listo", ["Sí"]],
      ["How did it go?", ["@helper do it"]],
      ["How did it go?", ["/new"]],
      [`How did it go? ${"tell me ".repeat(30)}`, ["Fine"]],
      ["How did it go?", ["Fine, although there is a great deal more to say about it"]],
    ];
    for (const [i, [body, replies]] of risky.entries()) {
      const a = await makeAgent(`Risky ${i}`, false);
      const channelId = dmOf(a.id);
      const q = await checkBack(a.id, channelId, body, replies);
      const need = (await snapshot()).needsYou.find((x) => x.id === q.id)!;
      expect([body, need.openInApp, need.choices.every((c) => c.openInApp)]).toEqual([body, true, true]);
      expect((await api("POST", `/api/channels/${channelId}/messages`, { body: replies[0], replyToId: q.id }, token)).status).toBe(403);
    }
  });
});

describe("refreshing the phone", () => {
  const phone = "a1".repeat(32);
  const register = (session = ownerToken, token = phone) => api("POST", "/api/me/push", { token, bundleId: "ai.bubbleai.ios", environment: "sandbox" }, session);

  it("marks pushes already going out, only for someone with a widget on a screen", async () => {
    await register();
    const atlas = await makeAgent("Atlas", false);
    hub.postMessage({ channelId: dmOf(atlas.id), author: { kind: "agent", id: atlas.id }, body: "Done.", route: false });
    const plain = await until(() => toPhone(phone)[0]);
    expect(plain.body.wisp.widgets).toBeUndefined();
    expect(plain.body.aps["content-available"]).toBeUndefined();
    await api("PUT", "/api/widgets/placed", { kinds: ["agent"] });
    hub.postMessage({ channelId: dmOf(atlas.id), author: { kind: "agent", id: atlas.id }, body: "And again.", route: false });
    const marked = await until(() => toPhone(phone)[1]);
    expect(marked.body).toMatchObject({ aps: { "content-available": 1, alert: { body: "And again." } }, wisp: { kind: "message", widgets: true } });
    expect(marked.headers["apns-push-type"]).toBe("alert");
    expect((await api("PUT", "/api/widgets/placed", { kinds: ["watch"] })).status).toBe(400);
  });

  it("wakes it silently for custom widget changes, at most once a window", async () => {
    await register();
    const w = await working("keep count", "Atlas");
    const call = await toolsFor(w.agent, w.run.runId);
    const silent = () => toPhone(phone).filter((p) => p.headers["apns-push-type"] === "background");
    const set = (value: string) => call("widget_set", { key: "n", kind: "number", title: "Count", value });
    hub.store.db.prepare("DELETE FROM widget_pushed").run();
    hub.widgets.pushEveryMs = 300;
    // no custom widget on a screen: nothing to wake it for
    await api("PUT", "/api/widgets/placed", { kinds: ["agents"] });
    // and the agent is told it isn't showing, so it doesn't say it is
    expect((await set("1")).text).toContain("isn't showing");
    expect((await call("widget_list", {})).text).toContain("isn't showing");
    await pause();
    expect(silent()).toEqual([]);
    await api("PUT", "/api/widgets/placed", { kinds: ["custom"] });
    expect((await set("2")).text).toContain("On their phone: n · number");
    await until(() => silent().length === 1);
    expect(silent()[0]).toMatchObject({ body: { aps: { "content-available": 1 }, wisp: { kind: "widgets" } }, headers: { "apns-priority": "5", "apns-topic": "ai.bubbleai.ios" } });
    await set("3");
    await set("4");
    await pause();
    expect(silent()).toHaveLength(1);
    // the changes inside the window go out together when it ends
    await until(() => silent().length === 2, 2000);
    await pause(400);
    expect(silent()).toHaveLength(2);
    // the same value again wakes nothing
    await set("4");
    await pause(400);
    expect(silent()).toHaveLength(2);
    hub.widgets.pushEveryMs = 20 * 60_000;
  });
});

describe("Live Activities", () => {
  const start = "5a".repeat(32);
  const update = "7b".repeat(32);
  const register = (body: Record<string, unknown>, token = ownerToken) => api("POST", "/api/widgets/activity-token", { bundleId: "ai.bubbleai.ios", environment: "sandbox", ...body }, token);

  it("starts one for a long job, updates it and ends it", async () => {
    hub.widgets.activities.longJobMs = 150;
    hub.widgets.activities.updateEveryMs = 100;
    expect((await register({ kind: "start", token: start })).status).toBe(200);
    const w = await working("Sort the year's receipts", "Atlas");
    const [begun] = await until(() => (toPhone(start).length ? toPhone(start) : null));
    expect(begun.headers).toMatchObject({ "apns-push-type": "liveactivity", "apns-topic": "ai.bubbleai.ios.push-type.liveactivity", "apns-priority": "10" });
    expect(begun.body.aps).toMatchObject({
      event: "start",
      timestamp: expect.any(Number),
      "attributes-type": "AgentJobAttributes",
      attributes: { sessionId: w.sid, agentName: "Atlas", channelId: w.channelId },
      "content-state": { state: "working", line: "Sort the year's receipts", startedAt: expect.any(Number) },
      "input-push-token": 1,
      alert: { title: "Atlas" },
    });
    await matchesFixture("widget-activity-fixture.json", begun.body);

    expect((await register({ kind: "update", token: update, sessionId: w.sid })).status).toBe(200);
    device.event(w.run.runId, { type: "subagent", id: "s1", name: "reader", task: "March", state: "working" });
    device.event(w.run.runId, { type: "subagent", id: "s2", name: "adder", task: "April", state: "done" });
    const moved = await until(() => toPhone(update).find((p) => p.body.aps["content-state"].total === 2));
    expect(moved.body.aps).toMatchObject({ event: "update", "content-state": { done: 1, total: 2 }, "stale-date": expect.any(Number) });
    expect(moved.headers["apns-priority"]).toBe("5");

    await device.done(w.run.runId, "All sorted.");
    const ended = await until(() => toPhone(update).find((p) => p.body.aps.event === "end"));
    expect(ended.body.aps).toMatchObject({ "content-state": { state: "done", line: "Done", endedAt: expect.any(Number) }, "dismissal-date": expect.any(Number) });
    expect(hub.store.db.prepare("SELECT kind FROM widget_activities").all()).toEqual([{ kind: "start" }]);
    expect(toPhone(start)).toHaveLength(1);
  });

  it("starts nothing for a short job, and forgets a token Apple says is gone", async () => {
    hub.widgets.activities.longJobMs = 300;
    await register({ kind: "start", token: start });
    const quick = await working("say hi", "Quick");
    await device.done(quick.run.runId);
    await pause(450);
    expect(toPhone(start)).toEqual([]);
    gone.add(update);
    const w = await working("a long one", "Atlas");
    await register({ kind: "update", token: update, sessionId: w.sid });
    await until(() => !hub.store.db.prepare("SELECT 1 FROM widget_activities WHERE token = ?").get(update));
  });

  it("only follows jobs the person can see, and stops at sign-out", async () => {
    const w = await working("the owner's job", "Atlas");
    expect((await register({ kind: "update", token: update, sessionId: w.sid }, memberToken)).status).toBe(404);
    expect((await register({ kind: "update", token: update, sessionId: w.sid }, guestToken)).status).toBe(403);
    expect((await register({ kind: "update", token: update })).status).toBe(400);
    expect((await register({ kind: "start", token: "not hex" })).status).toBe(400);
    const session = await signIn("me@example.com");
    expect((await register({ kind: "update", token: update, sessionId: w.sid }, await widgetToken(session))).status).toBe(200);
    await until(() => toPhone(update).length);
    await api("POST", "/api/auth/logout", {}, session);
    pushed.length = 0;
    await device.done(w.run.runId);
    await pause(100);
    expect(toPhone(update)).toEqual([]);
  });
});
