import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWispMcp } from "@bubble-ai/mcp";
import { lookText, sessionId, type MacAnswer } from "@bubble-ai/core";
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
  agentToken = (await owner.request<any>("POST", `/api/agents/${agentId}/token`)).token;
  agentApi = new WispClient({ url, token: agentToken });
  const ws = hub.store.firstWorkspace()!.id;
  dm = hub.store.dmChannel(ws, ownerId, agentId).id;
  memberDm = hub.store.dmChannel(ws, memberId ?? hub.store.members(ws).find((m) => m.name === "Sam")!.id, agentId).id;
});
afterAll(async () => { await close(); await fs.rm(dir, { recursive: true, force: true }); });

/** Someone writes to the agent and its device gets the request: its id, the key it came with, and the agent's own client for it. */
let agentToken: string;
function ask(by: string, channelId: string, o: { kind?: string; author?: { kind: "user" | "agent"; id: string }; typed?: boolean } = {}) {
  const said = hub.store.insertMessage({ channelId, threadId: null, author: o.author ?? { kind: "user", id: by }, body: "Fill it in", parts: [], hop: 0 } as never);
  if (o.typed !== false) hub.macWork.wrote(said.id);
  const id = hub.store.createRun({ agentId, channelId, threadId: null, triggerMessageId: said.id, hop: 0, requestedBy: by, ...(o.kind ? { kind: o.kind as never } : {}) });
  hub.store.setRunStatus(id, "running");
  const key = hub.macWork.handTo(hub.store.run(id)!);
  return { id, key, api: new WispClient({ url, token: agentToken, runId: key ? `${id}.${key}` : id }) };
}
beforeEach(() => { hub.store.db.prepare("UPDATE runs SET status = 'done'").run(); });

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

const share = (agent = agentId, channelId = dm, by = owner) => by.request<{ id: string }>("POST", "/api/work/mac", { agentId: agent, channelId });
const end = (id: string, apps: string[] = [], by = owner) => by.request("POST", `/api/work/mac/${id}/end`, { apps });

describe("working on a person's own Mac", () => {
  it("passes a step to the person who started it, and nobody else", async () => {
    const mine = await macApp(ownerToken, () => window), theirs = await macApp(memberToken, () => window);
    const { id } = await share();
    const { api } = ask(ownerId, dm);
    expect(await api.macWork()).toEqual({ on: true, person: "Maya" });
    expect((await api.mac({ op: "look", app: "Numbers" })).window?.title).toBe("December orders");
    expect(mine.heard).toMatchObject([{ workId: id, request: { op: "look", app: "Numbers" } }]);
    expect(theirs.heard).toEqual([]);
    // saying "still here" keeps the same work
    expect((await share()).id).toBe(id);
    expect((await api.macWork()).on).toBe(true);
    await end(id);
    expect(await api.macWork()).toEqual({ on: false, person: null });
    await expect(api.mac({ op: "look", app: "Numbers" })).rejects.toThrow(/Nobody is working with you/);
    mine.stop(); theirs.stop();
  });

  it("only the very request they made reaches it: not another at the same time, a background check, a routine, or the agent's token alone", async () => {
    const mac = await macApp(ownerToken, () => window);
    const { id } = await share();
    const mine = ask(ownerId, dm);
    expect(mine.key).toBeTruthy();
    const others = [
      ask(memberId, memberDm), // someone else, at the same time
      ask(memberId, dm), // someone else in the same chat
      ask(ownerId, memberDm), // them, in another chat
      ask(ownerId, dm, { kind: "background" }), // a check in their name, reading outside text
      ask(ownerId, dm, { author: { kind: "agent", id: otherId } }), // another agent asking in their name
      ask(ownerId, dm, { typed: false }), // a line put in the chat in their name
    ];
    for (const o of others) {
      expect(o.key).toBeUndefined();
      expect((await o.api.macWork()).on).toBe(false);
      await expect(o.api.mac({ op: "look", app: "Numbers" })).rejects.toThrow(/Nobody is working/);
    }
    // whoever holds the agent's token: no request, the right one without its key, with a wrong key, or with that key on another
    for (const named of [undefined, mine.id, `${mine.id}.`, `${mine.id}.${"x".repeat(32)}`, `${others[0].id}.${mine.key}`]) {
      await expect(new WispClient({ url, token: agentToken, runId: named }).mac({ op: "look", app: "Numbers" })).rejects.toThrow(/Nobody is working/);
    }
    // the inner name for the key can't be sent from outside
    const sneaky = await fetch(url + "/api/work/mac/act", { method: "POST", headers: { authorization: `Bearer ${agentToken}`, "content-type": "application/json", "x-wisp-run": mine.id, "x-bubble-run-key": mine.key! }, body: JSON.stringify({ op: "look", app: "Numbers" }) });
    expect(sneaky.status).toBe(409);
    expect(mac.heard).toEqual([]);
    expect((await mine.api.mac({ op: "look", app: "Numbers" })).ok).toBe(true);
    // finished: the key is no good any more
    hub.store.setRunStatus(mine.id, "done");
    await expect(mine.api.mac({ op: "look", app: "Numbers" })).rejects.toThrow(/Nobody is working/);
    await end(id);
    mac.stop();
  });

  it("works on when they answer a question it asked there: not when someone else does, nor a yes to a card from a background check", async () => {
    const { id } = await share();
    const summary = { summary: "Tidy your notes app" };
    const mine = await ask(ownerId, dm).api.request<any>("POST", "/api/approvals", summary);
    hub.store.db.prepare("UPDATE runs SET status = 'done'").run();
    const check = await ask(ownerId, dm, { kind: "background" }).api.request<any>("POST", "/api/approvals", summary);
    for (const [by, approvalId, on] of [[ownerId, mine.id, true], [memberId, mine.id, false], [ownerId, check.id, false], [ownerId, undefined, false]] as const) {
      const card = hub.store.insertMessage({ channelId: dm, threadId: null, author: { kind: "agent", id: agentId }, body: "Which one?", parts: [], hop: 0 } as never);
      const run = hub.store.createRun({ agentId, channelId: dm, threadId: null, triggerMessageId: card.id, hop: 0, requestedBy: ownerId });
      (hub as any).approvalAnswers.set(run, { from: { kind: "user", id: by }, text: "Go ahead", approvalId });
      expect(!!hub.macWork.handTo(hub.store.run(run)!)).toBe(on);
    }
    await end(id);
  });

  it("what they write in the chat counts, and an agent's words posted in their name don't, even when its card is hidden or gone", async () => {
    const { id } = await share();
    const handed: { trigger: string; key: boolean }[] = [];
    const real = hub.dispatchRun.bind(hub);
    const seen = vi.spyOn(hub, "dispatchRun").mockImplementation((runId: string) => { const run = hub.store.run(runId)!; handed.push({ trigger: hub.store.message(run.triggerMessageId)!.body, key: !!hub.macWork.handTo(run) }); });
    try {
      await owner.request("POST", `/api/channels/${dm}/messages`, { body: "Add six bags", voice: true });
      expect(handed.at(-1)).toEqual({ trigger: "Add six bags", key: true });
      const check = ask(ownerId, dm, { kind: "background" }).api;
      const card = await check.request<any>("POST", "/api/approvals", { summary: "wipe the notes app" });
      // buried under messages that mention its id, it's still found
      for (let i = 0; i < 6; i++) hub.store.insertMessage({ channelId: dm, author: { kind: "agent", id: agentId }, body: "?", parts: [{ type: "replies", replies: [card.id] }] as never });
      expect(hub.store.approvalCard(card)?.parts).toEqual([{ type: "approval", approvalId: card.id }]);
      await owner.request("POST", `/api/approvals/${card.id}/decide`, { approve: true });
      expect(handed.at(-1)!.key).toBe(false);
      const second = await check.request<any>("POST", "/api/approvals", { summary: "wipe the notes app" });
      hub.store.db.prepare("DELETE FROM messages WHERE id = ?").run(hub.store.approvalCard(second)!.id);
      await owner.request("POST", `/api/approvals/${second.id}/decide`, { approve: true });
      expect(handed.at(-1)).toEqual({ trigger: expect.stringMatching(/wipe the notes app/), key: false });
    } finally { seen.mockRestore(); void real; }
    await end(id);
  });

  it("a workspace owner can't add words to a member's request while it's on that member's Mac", async () => {
    const steer = vi.spyOn(hub.sessions, "steer").mockResolvedValue(true);
    const say = async (token: string) => { steer.mockClear(); const r = await call("POST", `/api/sessions/${encodeURIComponent(sessionId(agentId, room, null))}/send`, token, { text: "Now open Mail" }); return { status: r.status, added: steer.mock.calls.length > 0 }; };
    const room = hub.store.createChannel(hub.store.firstWorkspace()!.id, "bakery").id;
    for (const who of [{ kind: "user", id: ownerId }, { kind: "user", id: memberId }, { kind: "agent", id: agentId }] as const) hub.store.addChannelMember(room, who);
    const before = hub.store.agent(agentId)!.settings;
    hub.store.updateAgent(agentId, { settings: { ...before, respondTo: "anyone" } as never });
    try {
      // on an ordinary request an owner may
      ask(memberId, room);
      expect(await say(ownerToken)).toEqual({ status: 200, added: true });
      hub.store.db.prepare("UPDATE runs SET status = 'done'").run();
      const { id } = await share(agentId, room, member);
      const run = ask(memberId, room);
      expect(run.key).toBeTruthy();
      expect(await say(ownerToken)).toMatchObject({ added: false });
      expect(await say(memberToken)).toEqual({ status: 200, added: true });
      await end(id, [], member);
      expect(hub.macWork.holds(run.id)).toBe(false);
    } finally { steer.mockRestore(); hub.store.updateAgent(agentId, { settings: before }); }
  });

  it("nobody else can act, end it or answer for it", async () => {
    const { id } = await share();
    const { api } = ask(ownerId, dm);
    expect((await call("POST", "/api/work/mac/act", ownerToken, { op: "look", app: "Numbers" })).status).toBe(403);
    expect((await call("POST", `/api/work/mac/${id}/end`, memberToken, { apps: ["Numbers"] })).status).toBe(200);
    expect((await api.macWork()).on).toBe(true);
    expect((await call("POST", `/api/work/mac/${id}/answers/nope`, memberToken, { ok: true })).status).toBe(404);
    await end(id);
  });

  it("can't be started for a chat you're not in, an agent that isn't there, or by an agent", async () => {
    expect((await call("POST", "/api/work/mac", memberToken, { agentId, channelId: dm })).status).toBe(404);
    expect((await call("POST", "/api/work/mac", ownerToken, { agentId: otherId, channelId: dm })).status).toBe(409);
    expect((await call("POST", "/api/work/mac", ownerToken, { agentId: "agt_nope", channelId: dm })).status).toBe(404);
    await expect(agentApi.request("POST", "/api/work/mac", { agentId, channelId: dm })).rejects.toThrow();
  });

  it("starting with another agent ends the first, and a step under way hears so", async () => {
    const quiet = await macApp(ownerToken, () => null);
    await share();
    const { api } = ask(ownerId, dm);
    const step = api.mac({ op: "look", app: "Numbers" }).then(() => "answered", (e) => (e as Error).message);
    await vi.waitFor(() => expect(quiet.heard).toHaveLength(1));
    const second = await share(otherId, hub.store.dmChannel(hub.store.firstWorkspace()!.id, ownerId, otherId).id);
    expect(await step).toMatch(/ended the work/);
    expect((await api.macWork()).on).toBe(false);
    await end(second.id);
    quiet.stop();
  });

  it("is over once the Mac app has been gone a minute", async () => {
    await share();
    const { api } = ask(ownerId, dm);
    expect((await api.macWork()).on).toBe(true);
    try {
      const later = Date.now() + 61_000;
      (hub.macWork as any).now = () => later;
      expect((await api.macWork()).on).toBe(false);
    } finally { (hub.macWork as any).now = Date.now; }
    expect((await api.macWork()).on).toBe(false);
  });

  it("leaves one line in the chat saying where it worked, and none when it did nothing", async () => {
    const notices = async () => hub.store.messages(dm, { limit: 50 }).flatMap((m) => m.parts).filter((p: any) => p.type === "notice" && /on your Mac/.test(p.text)).map((p: any) => p.text);
    const had = (await notices()).length;
    await end((await share()).id);
    expect(await notices()).toHaveLength(had);
    const { id } = await share();
    await end(id, ["Numbers", "Mail"]);
    await end(id, ["Numbers", "Mail"]);
    expect((await notices()).slice(had)).toEqual(["@scout worked in Numbers and Mail on your Mac"]);
  });

  it("a read-only agent looks but changes nothing, and odd requests are refused before they reach the Mac", async () => {
    const mac = await macApp(ownerToken, () => window);
    const { id } = await share();
    const { api } = ask(ownerId, dm);
    const before = hub.store.agent(agentId)!.settings;
    hub.store.updateAgent(agentId, { settings: { ...before, access: "read-only" } as never });
    expect((await api.mac({ op: "look", app: "Numbers" })).ok).toBe(true);
    await expect(api.mac({ op: "press", app: "Numbers", look: 3, n: 1 })).rejects.toThrow(/read only/);
    hub.store.updateAgent(agentId, { settings: before });
    for (const bad of [{ op: "click", x: 1, y: 2 }, { op: "look" }, { op: "fill", app: "Numbers", look: 1, n: 0, text: "x" }, { op: "menu", app: "Numbers", path: [] }]) await expect(api.mac(bad as never)).rejects.toThrow();
    expect(mac.heard).toHaveLength(1);
    await end(id);
    mac.stop();
  });

  it("a window with an endless title still comes through, cut short", async () => {
    const mac = await macApp(ownerToken, () => ({ ...window, window: { title: "x".repeat(5000) } }) as never);
    const { id } = await share();
    expect((await ask(ownerId, dm).api.mac({ op: "look", app: "Numbers" })).window?.title).toHaveLength(300);
    await end(id);
    mac.stop();
  });
});

describe("the agent's tools for it", () => {
  const connect = async (api = agentApi) => {
    const server = await createWispMcp(api);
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
    const { id } = await share();
    // someone else's request at the same time isn't even told about them
    expect((await (await connect(ask(memberId, memberDm).api)).listTools()).tools.some((t) => t.name.startsWith("mac_"))).toBe(false);
    client = await connect(ask(ownerId, dm).api);
    expect((await client.listTools()).tools.filter((t) => t.name.startsWith("mac_")).map((t) => t.name).sort()).toEqual(["mac_do", "mac_look"]);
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
    const lines = (r: { id: string }) => hub.macWork.promptLines(hub.store.run(r.id)!);
    expect(lines(ask(ownerId, dm))).toBe("");
    const { id } = hub.macWork.start({ workspaceId: hub.store.firstWorkspace()!.id, userId: ownerId, agentId, channelId: dm });
    expect(lines(ask(ownerId, dm))).toMatch(/Working on Maya's Mac/);
    expect(lines(ask(memberId, dm))).toBe("");
    expect(lines(ask(ownerId, memberDm))).toBe("");
    expect(lines(ask(ownerId, dm, { kind: "background" }))).toBe("");
    hub.macWork.end(id);
  });
});

it("a window reads as numbered lines", () => {
  expect(lookText(window)).toBe(['Look 3 at Numbers, window "December orders"', '1 button "Add row"', '2 text box "Supplier" = "Hollis Mill"', '  3 password box "PIN"'].join("\n"));
  const box = { n: 1, role: "password box", name: "Card code", depth: 1 };
  expect(lookText({ ...window, elements: [{ ...box, filled: true }, { ...box, n: 2, filled: false }] })).toMatch(/1 password box "Card code" \(filled in\)\n2 password box "Card code" \(empty\)$/);
  expect(lookText({ ok: true, look: 1, app: "Game", window: { title: "" }, elements: [] })).toMatch(/Nothing in it can be read/);
});
