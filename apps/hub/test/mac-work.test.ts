import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWispMcp } from "@bubble-ai/mcp";
import { isFinalStep, lookText, type MacAnswer } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

vi.setConfig({ testTimeout: 20_000 });
let dir: string, hub: Hub, url: string, close: () => Promise<void>;
let owner: WispClient, member: WispClient, agentApi: WispClient;
let ownerToken: string, memberToken: string, ownerId: string, memberId: string, agentId: string, otherId: string, dm: string, memberDm: string;
const call = (method: string, p: string, token: string, body?: unknown) => fetch(url + p, { method, headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-mac-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "maya@example.com", name: "Maya", password: "password123", workspace: "Bakery" }) })).json();
  ownerToken = setup.token; ownerId = setup.user.id;
  owner = new WispClient({ url, token: ownerToken });
  memberId = (await owner.request<any>("POST", "/api/members", { email: "sam@example.com", name: "Sam", password: "password123", role: "member" })).id;
  memberToken = (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "sam@example.com", password: "password123" }) })).json()).token;
  member = new WispClient({ url, token: memberToken });
  agentId = (await owner.request<any>("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "custom" })).id;
  otherId = (await owner.request<any>("POST", "/api/agents", { handle: "fern", name: "Fern", harness: "custom" })).id;
  agentApi = new WispClient({ url, token: (await owner.request<any>("POST", `/api/agents/${agentId}/token`)).token });
  const ws = hub.store.firstWorkspace()!.id;
  dm = hub.store.dmChannel(ws, ownerId, agentId).id;
  memberDm = hub.store.dmChannel(ws, memberId ?? hub.store.members(ws).find((m) => m.name === "Sam")!.id, agentId).id;
});
afterAll(async () => { await close(); await fs.rm(dir, { recursive: true, force: true }); });

/** The run the agent is in: who asked, and where. */
let run: { requestedBy: string | null; channelId: string } | null = null;
beforeEach(() => {
  run = { requestedBy: ownerId, channelId: dm };
  const real = Object.getPrototypeOf(hub).currentRun.bind(hub);
  hub.currentRun = ((id: string) => (id === agentId ? (run && { id: "r1", threadId: null, ...run }) : real(id))) as never;
});

/** That person's Mac app: hears requests over the live connection and answers them. */
async function macApp(token: string, answer: (request: any) => MacAnswer | null) {
  const heard: any[] = [];
  const ws = new WebSocket(url.replace("http", "ws") + "/ws");
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
  ws.send(JSON.stringify({ type: "auth", token }));
  await new Promise((r) => setTimeout(r, 100));
  ws.on("message", (d) => {
    const e = JSON.parse(String(d));
    if (e.type !== "mac_request") return;
    heard.push(e);
    const a = answer(e.request);
    if (a) void call("POST", `/api/work/mac/${e.workId}/answers/${e.requestId}`, token, a);
  });
  return { heard, stop: () => ws.close() };
}
const window: MacAnswer = { ok: true, look: 3, app: "Numbers", window: { title: "December orders" }, elements: [{ n: 1, role: "button", name: "Add row", depth: 3, press: true }, { n: 2, role: "text box", name: "Supplier", depth: 3, edit: true, value: "Hollis Mill" }, { n: 3, role: "password box", name: "PIN", depth: 6 }] };

describe("working on a person's own Mac", () => {
  it("passes a step to the person who started it, and nobody else", async () => {
    const mine = await macApp(ownerToken, () => window), theirs = await macApp(memberToken, () => window);
    const { id } = await owner.request<any>("POST", "/api/work/mac", { agentId, channelId: dm });
    expect(await agentApi.macWork()).toEqual({ on: true, person: "Maya" });
    expect((await agentApi.mac({ op: "look", app: "Numbers" })).window?.title).toBe("December orders");
    expect(mine.heard).toMatchObject([{ workId: id, request: { op: "look", app: "Numbers" } }]);
    expect(theirs.heard).toEqual([]);
    // saying "still here" keeps the same work
    expect((await owner.request<any>("POST", "/api/work/mac", { agentId, channelId: dm })).id).toBe(id);
    await owner.request("POST", `/api/work/mac/${id}/end`, {});
    expect(await agentApi.macWork()).toEqual({ on: false, person: null });
    await expect(agentApi.mac({ op: "look", app: "Numbers" })).rejects.toThrow(/Nobody is working with you/);
    mine.stop(); theirs.stop();
  });

  it("only in that person's own request, in that chat, by that agent", async () => {
    const { id } = await owner.request<any>("POST", "/api/work/mac", { agentId, channelId: dm });
    for (const other of [{ requestedBy: memberId, channelId: dm }, { requestedBy: ownerId, channelId: memberDm }, { requestedBy: null, channelId: dm }, null]) {
      run = other as never;
      expect((await agentApi.macWork()).on).toBe(false);
      await expect(agentApi.mac({ op: "apps" })).rejects.toThrow(/Nobody is working/);
    }
    // a person can't act as the agent, and nobody else can end it or answer for it
    expect((await call("POST", "/api/work/mac/act", ownerToken, { op: "apps" })).status).toBe(403);
    expect((await call("POST", `/api/work/mac/${id}/end`, memberToken, { apps: ["Numbers"] })).status).toBe(200);
    run = { requestedBy: ownerId, channelId: dm };
    expect((await agentApi.macWork()).on).toBe(true);
    expect((await call("POST", `/api/work/mac/${id}/answers/nope`, memberToken, { ok: true })).status).toBe(404);
    await owner.request("POST", `/api/work/mac/${id}/end`, {});
  });

  it("can't be started for a chat you're not in, an agent that isn't there, or by an agent", async () => {
    expect((await call("POST", "/api/work/mac", memberToken, { agentId, channelId: dm })).status).toBe(404);
    expect((await call("POST", "/api/work/mac", ownerToken, { agentId: otherId, channelId: dm })).status).toBe(409);
    expect((await call("POST", "/api/work/mac", ownerToken, { agentId: "agt_nope", channelId: dm })).status).toBe(404);
    await expect(agentApi.request("POST", "/api/work/mac", { agentId, channelId: dm })).rejects.toThrow();
  });

  it("starting with another agent ends the first, and a step under way hears so", async () => {
    const quiet = await macApp(ownerToken, () => null);
    await owner.request("POST", "/api/work/mac", { agentId, channelId: dm });
    const step = agentApi.mac({ op: "look", app: "Numbers" }).then(() => "answered", (e) => (e as Error).message);
    await vi.waitFor(() => expect(quiet.heard).toHaveLength(1));
    const fernDm = hub.store.dmChannel(hub.store.firstWorkspace()!.id, ownerId, otherId).id;
    const second = await owner.request<any>("POST", "/api/work/mac", { agentId: otherId, channelId: fernDm });
    expect(await step).toMatch(/ended the work/);
    expect((await agentApi.macWork()).on).toBe(false);
    await owner.request("POST", `/api/work/mac/${second.id}/end`, {});
    quiet.stop();
  });

  it("is over once the Mac app has been gone a minute", async () => {
    await owner.request("POST", "/api/work/mac", { agentId, channelId: dm });
    const real = Date.now;
    try {
      const later = real() + 61_000;
      (hub.macWork as any).now = () => later;
      expect((await agentApi.macWork()).on).toBe(false);
    } finally { (hub.macWork as any).now = Date.now; }
    expect((await agentApi.macWork()).on).toBe(false);
  });

  it("leaves one line in the chat saying where it worked, and none when it did nothing", async () => {
    const notices = async () => hub.store.messages(dm, { limit: 50 }).flatMap((m) => m.parts).filter((p: any) => p.type === "notice" && /on your Mac/.test(p.text)).map((p: any) => p.text);
    const had = (await notices()).length;
    const a = await owner.request<any>("POST", "/api/work/mac", { agentId, channelId: dm });
    await owner.request("POST", `/api/work/mac/${a.id}/end`, { apps: [] });
    expect(await notices()).toHaveLength(had);
    const b = await owner.request<any>("POST", "/api/work/mac", { agentId, channelId: dm });
    await owner.request("POST", `/api/work/mac/${b.id}/end`, { apps: ["Numbers", "Mail"] });
    await owner.request("POST", `/api/work/mac/${b.id}/end`, { apps: ["Numbers", "Mail"] });
    expect((await notices()).slice(had)).toEqual(["@scout worked in Numbers and Mail on your Mac"]);
  });

  it("a read-only agent looks but changes nothing, and odd requests are refused before they reach the Mac", async () => {
    const mac = await macApp(ownerToken, () => window);
    const { id } = await owner.request<any>("POST", "/api/work/mac", { agentId, channelId: dm });
    const before = hub.store.agent(agentId)!.settings;
    hub.store.updateAgent(agentId, { settings: { ...before, access: "read-only" } as never });
    expect((await agentApi.mac({ op: "look", app: "Numbers" })).ok).toBe(true);
    await expect(agentApi.mac({ op: "press", app: "Numbers", look: 3, n: 1 })).rejects.toThrow(/read only/);
    hub.store.updateAgent(agentId, { settings: before });
    for (const bad of [{ op: "click", x: 1, y: 2 }, { op: "look" }, { op: "fill", app: "Numbers", look: 1, n: 0, text: "x" }, { op: "menu", app: "Numbers", path: [] }]) await expect(agentApi.mac(bad as never)).rejects.toThrow();
    expect(mac.heard).toHaveLength(1);
    await owner.request("POST", `/api/work/mac/${id}/end`, {});
    mac.stop();
  });
});

describe("a yes before what can't be taken back", () => {
  it("knows it by what the button, command or key does", () => {
    const press = { op: "press", app: "Shop", look: 1, n: 1 } as const;
    for (const name of ["Place order", "Buy now", "Pay $128.40", "Send", "Post", "Delete", "Move to Trash", "Submit", "Confirm", "Sign out", "CHECKOUT"]) expect(isFinalStep(press, name, "Shop"), name).toBe(true);
    for (const name of ["Add row", "Reply", "Next", "Search orders", "Order history", "Sender", "Postcode", "Bold", "Strong white", ""]) expect(isFinalStep(press, name, "Shop"), name).toBe(false);
    expect(isFinalStep({ op: "menu", app: "Mail", path: ["Message", "Send"] }, "", "Mail")).toBe(true);
    expect(isFinalStep({ op: "menu", app: "Pages", path: ["File", "Export as PDF…"] }, "", "Pages")).toBe(false);
    expect(isFinalStep({ op: "key", app: "Messages", keys: "Enter" }, "", "Messages")).toBe(true);
    expect(isFinalStep({ op: "type", app: "Slack", text: "On my way\n" }, "", "Slack")).toBe(true);
    expect(isFinalStep({ op: "key", app: "Numbers", keys: "Enter" }, "", "Numbers")).toBe(false);
    expect(isFinalStep({ op: "key", app: "Notes", keys: "cmd+Enter" }, "", "Notes")).toBe(true);
    expect(isFinalStep({ op: "key", app: "Mail", keys: "cmd+shift+d" }, "", "Mail")).toBe(true);
    expect(isFinalStep({ op: "key", app: "Pages", keys: "cmd+s" }, "", "Pages")).toBe(false);
  });

  it("stops the step until its person says yes in that chat, and one yes is one step", async () => {
    const shop: MacAnswer = { ok: true, look: 5, app: "Shop", window: { title: "Cart" }, elements: [{ n: 1, role: "button", name: "Place order", depth: 1, press: true }, { n: 2, role: "button", name: "Add bag", depth: 1, press: true }] };
    let fails = false;
    const mac = await macApp(ownerToken, (r) => (r.op === "look" ? shop : fails ? { ok: false, code: "stale", error: "Look again." } : { ok: true }));
    const yes = (over: object = {}) => {
      const a = hub.store.createApproval({ workspaceId: hub.store.firstWorkspace()!.id, agentId, channelId: dm, threadId: null, summary: "Order six bags?", details: "", ...over } as never);
      return (approve: boolean, by = ownerId) => hub.store.db.prepare("UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? WHERE id = ?").run(approve ? "approved" : "denied", by, new Date().toISOString(), a.id);
    };
    // a yes from before this began doesn't count
    yes()(true);
    await new Promise((r) => setTimeout(r, 20));
    const { id } = await owner.request<any>("POST", "/api/work/mac", { agentId, channelId: dm });
    const order = () => agentApi.mac({ op: "press", app: "Shop", look: 5, n: 1 }).then((a) => (a.ok ? "pressed" : "didn't work"), (e) => (/approval_request/.test(e.message) ? "ask first" : e.message));
    await agentApi.mac({ op: "look", app: "Shop" });
    expect((await agentApi.mac({ op: "press", app: "Shop", look: 5, n: 2 })).ok).toBe(true);
    expect(await order()).toBe("ask first");
    yes()(false);
    expect(await order()).toBe("ask first");
    yes({ channelId: memberDm })(true);
    expect(await order()).toBe("ask first");
    yes()(true, memberId);
    expect(await order()).toBe("ask first");
    expect(mac.heard.filter((h) => h.request.op === "press" && h.request.n === 1)).toHaveLength(0);
    yes()(true);
    // a press that didn't go through doesn't use it up
    fails = true; expect(await order()).toBe("didn't work"); fails = false;
    expect(await order()).toBe("pressed");
    expect(await order()).toBe("ask first");
    await owner.request("POST", `/api/work/mac/${id}/end`, {});
    mac.stop();
  });
});

describe("the agent's tools for it", () => {
  const connect = async () => {
    const server = await createWispMcp(agentApi);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  };
  const words = (r: any) => r.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
  it("are there only while someone is working with it, and give back the window after each step", async () => {
    let client = await connect();
    expect((await client.listTools()).tools.some((t) => t.name.startsWith("mac_"))).toBe(false);
    const mac = await macApp(ownerToken, (r) => (r.op === "look" ? window : r.op === "press" && r.n === 9 ? { ok: false, code: "stale", error: "The window may have changed. Look again first." } : { ok: true, ...(r.op === "fill" ? { value: r.text } : {}) }));
    const { id } = await owner.request<any>("POST", "/api/work/mac", { agentId, channelId: dm });
    client = await connect();
    expect((await client.listTools()).tools.filter((t) => t.name.startsWith("mac_")).map((t) => t.name).sort()).toEqual(["mac_apps", "mac_do", "mac_look"]);
    const filled = await client.callTool({ name: "mac_do", arguments: { app: "Numbers", do: "fill", look: 3, n: 2, text: "Green Gate" } });
    expect(words(filled)).toMatch(/It now says "Green Gate"[\s\S]*Look 3 at Numbers/);
    expect(mac.heard.map((h) => h.request.op)).toEqual(["fill", "look"]);
    const stale = await client.callTool({ name: "mac_do", arguments: { app: "Numbers", do: "press", look: 2, n: 9 } });
    expect(stale.isError).toBe(true);
    expect(words(stale)).toMatch(/Look again first/);
    expect(words(await client.callTool({ name: "mac_do", arguments: { app: "Numbers", do: "press" } }))).toMatch(/press needs look and n/);
    await owner.request("POST", `/api/work/mac/${id}/end`, {});
    mac.stop();
  });
  it("its prompt says so only then, and only in that chat for that person", () => {
    expect(hub.macWork.promptLines({ id: agentId }, ownerId, dm)).toBe("");
    const { id } = hub.macWork.start({ workspaceId: hub.store.firstWorkspace()!.id, userId: ownerId, agentId, channelId: dm });
    expect(hub.macWork.promptLines({ id: agentId }, ownerId, dm)).toMatch(/Working on Maya's Mac/);
    expect(hub.macWork.promptLines({ id: agentId }, memberId, dm)).toBe("");
    expect(hub.macWork.promptLines({ id: agentId }, ownerId, memberDm)).toBe("");
    hub.macWork.end(id);
  });
});

it("a window reads as numbered lines", () => {
  expect(lookText(window)).toBe(['Look 3 at Numbers, window "December orders"', '1 button "Add row"', '2 text box "Supplier" = "Hollis Mill"', '  3 password box "PIN"'].join("\n"));
  expect(lookText({ ok: true, look: 1, app: "Game", window: { title: "" }, elements: [] })).toMatch(/Nothing in it can be read/);
});
