/**
 * work_on_my_own, end to end: a real device daemon with a fake AI app, which calls the tool the way
 * an agent does. The task runs in a session of the agent's own while the chat goes on, and how it
 * went comes back to where it was asked, once.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import type { Message, ScreenPick } from "@bubble-ai/core";
import { createWispMcp } from "@bubble-ai/mcp";
import WebSocket from "ws";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { makeRoomFor } from "./room.ts";

// generous: the daemon and fakes are real processes' worth of work, and CI machines are slow
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let dir: string, hub: Hub, url: string, port: number, close: () => Promise<void>, daemon: NodeDaemon;
let owner: WispClient, member: WispClient, ownerToken: string;
let ownerId: string, memberId: string, agentId: string, fernId: string, nodeId: string, ws: string, dm: string, memberDm: string;

/** what the fake app does with a run, and says at the end of it */
type Act = (input: RunInput, me: () => WispClient) => Promise<string>;
let act: Act = async () => "ok";
const calls: RunInput[] = [];
const fake: HarnessAdapter = {
  id: "custom",
  label: "Fake",
  binary: "true",
  async catalog() {
    return { harness: "custom", version: "1", efforts: [], models: [{ id: "big", label: "Big" }] };
  },
  async run(input, onEvent) {
    calls.push(input);
    const sessionId = `sess-${calls.length}`;
    onEvent({ type: "session", id: sessionId });
    const env = input.mcp!.env;
    return { finalText: await act(input, () => new WispClient({ url: env.BUBBLE_URL, token: env.BUBBLE_TOKEN, runId: env.BUBBLE_RUN })), sessionId };
  },
};

const waitFor = async <T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 45_000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out");
};
const going = () => (hub.store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status IN ('queued', 'running')").get() as { n: number }).n;
const idle = () => waitFor(() => !going());
const runCount = () => (hub.store.db.prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }).n;
/** what an agent's app holds open until the test says */
const gate = () => {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
};
const words = (r: any) => r.content.map((c: any) => c.text ?? "").join("\n");
/** The agent's tool call, as its app makes it. */
async function tool(api: WispClient, name: string, args: Record<string, unknown>) {
  const server = await createWispMcp(api, { run: true });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client.callTool({ name, arguments: args });
}
const own = (api: WispClient, task: string) => api.workOnMyOwn(task).then((r) => r, (e: Error) => e.message);
const mine = (input: RunInput) => input.prompt.includes("New message from yourself:");
/** What a run is answering: its newest message (memory can bring older words into the rest). */
const latest = (input: RunInput) => input.prompt.slice(Math.max(0, input.prompt.lastIndexOf("New message")));

const reports = (channelId: string, threadId: string | null = null) => hub.store.messages(channelId, { threadId, limit: 100 }).filter((m) => m.parts.some((p) => p.type === "status" && /on its own$/.test(p.text)));
const root = (task: string) => hub.store.db.prepare("SELECT id FROM messages WHERE body = ? AND author_kind = 'agent' AND thread_id = id").get(task) as { id: string } | undefined;
const inThread = (channelId: string, threadId: string) => hub.store.messages(channelId, { threadId, limit: 100 }).map((m) => m.body);

/** A person asks for something in a chat; the agent's app hands it to a session of its own and says so. */
function handsOff(marker: string, task: string, then: Act): Act {
  return async (input, me) => {
    if (latest(input).includes(marker) && !mine(input)) {
      // a refusal fails the run out loud
      await me().workOnMyOwn(task);
      return "On it, beside this chat.";
    }
    return then(input, me);
  };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-own-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  port = (built.app.server.address() as { port: number }).port;
  url = `http://127.0.0.1:${port}`;
  close = () => built.app.close();
  const json = async (p: string, body: unknown) => (await (await fetch(url + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
  const setup = await json("/api/setup", { email: "maya@example.com", name: "Maya", password: "password123", features: "everything" });
  ownerToken = setup.token;
  ownerId = setup.user.id;
  owner = new WispClient({ url, token: ownerToken });
  memberId = (await owner.request<any>("POST", "/api/members", { email: "sam@example.com", name: "Sam", password: "password123", role: "member" })).id;
  member = new WispClient({ url, token: (await json("/api/auth/login", { email: "sam@example.com", password: "password123" })).token });
  const device = await owner.request("POST", "/api/nodes", { name: "box" });
  nodeId = device.node.id;
  const make = async (handle: string) => {
    const id = (await owner.request("POST", "/api/agents", { handle, name: handle === "scout" ? "Scout" : "Fern", harness: "custom", nodeId, greet: "later" })).id as string;
    hub.store.updateAgent(id, { settings: { anyoneCanAsk: true, respondTo: "anyone" } as never });
    return id;
  };
  agentId = await make("scout");
  fernId = await make("fern");
  ws = hub.store.agent(agentId)!.workspaceId;
  dm = hub.store.dmChannel(ws, ownerId, agentId).id;
  memberDm = hub.store.dmChannel(ws, memberId, agentId).id;
  daemon = new NodeDaemon({ hub: url, token: device.token, name: "box", dir: path.join(dir, "node") }, () => {}, { custom: fake });
  daemon.start();
  await waitFor(async () => (await owner.agents()).find((a) => a.id === agentId && a.status === "online"));
  await waitFor(() => hub.catalogFor(hub.store.agent(agentId)!)?.models.length);
});

afterAll(async () => {
  await daemon?.stop();
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

beforeEach(() => {
  // the tests come faster than a chat's runs a minute
  (hub.guard as unknown as { runs: Map<string, unknown> }).runs.clear();
  calls.length = 0;
  act = async () => "ok";
});
afterEach(async () => {
  await idle();
  vi.restoreAllMocks();
});

const PICK: ScreenPick = { id: "p1", n: 1, name: "Flour prices", kind: "region", on: { kind: "mine" }, rect: { x: 0, y: 0, width: 10, height: 10 }, part: { x: 0, y: 0, width: 0.1, height: 0.1 }, sure: 1, at: new Date().toISOString() };

describe("work on its own", () => {
  it("goes on beside the chat while the chat goes on, then says how it went, once, waking nobody", async () => {
    const TASK = "Find three flour suppliers with prices. Compare delivery days.";
    const notified = vi.spyOn(hub.push, "notify");
    const phone = vi.spyOn(hub.apns, "onEvent");
    const held = gate();
    let said = "";
    // they're sharing their screen when they ask: what goes on its own never carries their Mac
    const share = await owner.request<{ id: string; key: string }>("POST", "/api/work/mac", { agentId, channelId: dm, mode: "together" });
    const proof = `${share.id}.${share.key}`;
    // what their page hears on its connection, to see which messages it's told not to notify about
    const heard: { type: string; message?: Message; quiet?: boolean }[] = [];
    const page = new WebSocket(url.replace("http", "ws") + "/ws");
    await new Promise<void>((resolve) => {
      page.on("open", () => page.send(JSON.stringify({ type: "auth", token: ownerToken })));
      page.on("message", (d) => { const e = JSON.parse(String(d)); heard.push(e); if (e.type === "ready") resolve(); });
    });
    const file = await owner.uploadFile("list.txt", new TextEncoder().encode("flour"), "text/plain", dm);
    act = async (input, me) => {
      if (mine(input)) {
        await held.wait;
        return "I found three suppliers: Hollis Mill is cheapest at £12 a bag.\n\nThe others were dearer.";
      }
      if (latest(input).includes("do that on your computer")) {
        said = words(await tool(me(), "work_on_my_own", { task: TASK }));
        return "On it, I'll tell you here.";
      }
      return "Four.";
    };
    // said at their shared Mac, so this request is handed it
    hub.calling.run({ run: undefined, work: proof }, () =>
      hub.postMessage({ channelId: dm, author: { kind: "user", id: ownerId }, body: "Find flour suppliers, and do that on your computer.", parts: [{ type: "screen", picks: [PICK] }, { type: "file", fileId: file.id, name: "list.txt" }], typed: true, onBehalfOf: ownerId }),
    );
    const task = await waitFor(() => calls.find(mine));
    await waitFor(() => inThread(dm, root(TASK)!.id).length && hub.store.messages(dm).some((m) => m.body === "On it, I'll tell you here."));
    expect(said).toBe("Started. It's going on beside this chat. What comes of it comes to this chat by itself: tell them in one short line and end your turn.");

    // the session: the agent's own words, with what they sent, for them, without their Mac
    const opening = hub.store.message(root(TASK)!.id)!;
    expect(opening.author).toEqual({ kind: "agent", id: agentId });
    expect(opening.parts.map((p) => p.type)).toEqual(["screen", "file"]);
    // the agent wrote it, but it's still known whose screen it shows
    expect(opening.parts[0]).toEqual({ type: "screen", picks: [PICK], screenOf: ownerId });
    expect(calls.find((c) => latest(c).includes("do that on your computer"))!.mcp!.env.BUBBLE_MAC).toBe("together");
    expect((hub.macWork as any).said.has(opening.id)).toBe(false);
    expect(task.prompt).toContain(`New message from yourself:\n${TASK}\n[Attached: list.txt (file id ${file.id}`);
    expect(task.prompt).toContain("## A task of your own");
    expect(task.prompt).toMatch(/do all of it here\. Your final reply here, with any files you send, is sent back to your chat with Maya/);
    expect(task.prompt).not.toMatch(/Working on Maya's Mac/);
    expect(task.mcp!.env.BUBBLE_MAC).toBeUndefined();
    const listed = (await owner.sessions({})).sessions.find((s) => s.threadId === opening.id)!;
    expect(listed).toMatchObject({ title: "Find three flour suppliers with prices", state: "working", dm: true });
    expect(listed.asked.startsWith("Find three flour suppliers")).toBe(true);
    expect(listed.unread).toBeUndefined();

    // the chat goes on: another question is answered while that one works, and it's told about it
    await owner.send(dm, "What's two plus two?");
    await waitFor(() => hub.store.messages(dm).some((m) => m.body === "Four."));
    expect(calls.find((c) => c.prompt.includes("two plus two"))!.prompt).toContain(`You're also on this for them in another session right now: "Find three flour suppliers with prices"`);
    expect(going()).toBe(1);

    const before = runCount();
    held.open();
    const report = await waitFor(() => reports(dm)[0]);
    await idle();
    expect(report.author).toEqual({ kind: "agent", id: agentId });
    expect(report.parts[0]).toEqual({ type: "status", text: "Finished on its own", link: { label: "Open it", href: `#/c/${dm}/t/${opening.id}` } });
    expect(report.body).toBe("I found three suppliers: Hollis Mill is cheapest at £12 a bag.\n\nThe others were dearer.\n\nAll of it is under “Find three flour suppliers with prices” beside this chat.");
    // it wakes nobody, and one notification says it: not the session's own messages
    expect(runCount()).toBe(before);
    const reply = hub.store.messages(dm, { threadId: opening.id }).find((m) => m.author.kind === "agent" && m.body.startsWith("I found"))!;
    const pushed = [...notified.mock.calls.map((c) => (c[2] as { tag?: string }).tag), ...phone.mock.calls.flatMap(([, e]) => (e.type === "message" ? [e.message.id] : []))];
    expect(pushed).toContain(report.id);
    expect(pushed).not.toContain(opening.id);
    expect(pushed).not.toContain(reply.id);
    const told = new Map(heard.flatMap((e) => (e.type === "message" ? [[e.message!.id, !!e.quiet] as const] : [])));
    expect([told.get(opening.id), told.get(reply.id), told.get(report.id)]).toEqual([true, true, false]);
    page.close();

    // once: going on in that session says nothing more in the chat
    await owner.send(dm, "Thanks. Any in Leeds?", { threadId: opening.id });
    await waitFor(() => calls.find((c) => c.prompt.includes("Any in Leeds")));
    await idle();
    expect(reports(dm)).toHaveLength(1);
    expect(calls.find((c) => c.prompt.includes("Any in Leeds"))!.prompt).not.toContain("Your final reply here is sent back");
    await fetch(`${url}/api/work/mac/${share.id}/end`, { method: "POST", headers: { authorization: `Bearer ${ownerToken}`, "content-type": "application/json", "x-bubble-work": proof }, body: "{}" });
  });

  it("the files of a team chat's request are open to the agent in its own work, and to the person there", async () => {
    const TASK = "Check the list I sent the team.";
    const { agentMayCopy } = await import("../src/file-access.ts");
    const { startOwnWork } = await import("../src/own-work.ts");
    const room = (await makeRoomFor(hub, owner, { name: "stock", private: true, members: [{ kind: "agent", id: agentId }] })).data.id;
    const list = await owner.uploadFile("stock.txt", Buffer.from("flour"), "text/plain", room);
    const theirs = hub.postMessage({ channelId: room, author: { kind: "user", id: ownerId }, body: "Check this", parts: [{ type: "file", fileId: list.id, name: "stock.txt" }], typed: true, route: false, onBehalfOf: ownerId });
    const run = hub.store.createRun({ agentId, channelId: room, threadId: null, triggerMessageId: theirs.id, hop: 0, requestedBy: ownerId });
    hub.store.setRunStatus(run, "running");
    act = async () => "Checked.";
    const { threadId } = startOwnWork(hub, { workspaceId: ws, agentId, runId: run, task: TASK });
    try {
      const opening = hub.store.message(threadId)!;
      expect(opening.channelId).toBe(dm);
      expect(opening.parts).toEqual([{ type: "file", fileId: list.id, name: "stock.txt" }]);
      // taken out of the team, it still has what it was given; someone who was in neither chat doesn't
      hub.store.removeChannelMember(room, { kind: "agent", id: agentId });
      expect(agentMayCopy(hub, hub.store.agent(agentId)!, hub.store.file(list.id)!)).toBe(true);
      expect(agentMayCopy(hub, hub.store.agent(fernId)!, hub.store.file(list.id)!)).toBe(false);
      const open = (token: string) => fetch(`${url}/api/files/${list.id}`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status);
      expect(await open(ownerToken)).toBe(200);
    } finally {
      hub.cancelRun(run);
      await idle();
    }
  });

  it("doesn't take their screen where it may not go, and lets go of it when they delete their message", async () => {
    const TASK = "Look into the prices I was shown.";
    const picture = await owner.uploadFile("prices.jpg", Buffer.from("jpeg"), "image/jpeg", dm);
    const pointed = { ...PICK, id: "p9", fileId: picture.id };
    const asks = () => hub.postMessage({ channelId: dm, author: { kind: "user", id: ownerId }, body: "What about these?", parts: [{ type: "file", fileId: picture.id, name: "prices.jpg" }, { type: "screen", picks: [pointed] }, { type: "file", fileId: listed.id, name: "list.txt" }], typed: true, route: false, onBehalfOf: ownerId });
    const listed = await owner.uploadFile("list.txt", Buffer.from("flour"), "text/plain", dm);
    const request = (m: Message) => {
      const id = hub.store.createRun({ agentId, channelId: dm, threadId: null, triggerMessageId: m.id, hop: 0, requestedBy: ownerId });
      hub.store.setRunStatus(id, "running");
      return id;
    };
    const { startOwnWork } = await import("../src/own-work.ts");
    const take = (runId: string) => startOwnWork(hub, { workspaceId: ws, agentId, runId, task: TASK });
    act = async () => "Looked.";
    const theirs = asks();
    const run = request(theirs);
    try {
      // this agent's model is on nobody's computer
      await owner.request("PUT", "/api/me/screen-content", { value: "local-only" });
      expect(() => take(run)).toThrow(/^You can't take this on by yourself: it shows their screen\. You keep what's on your screen on your own computers/);
      expect(root(TASK)).toBeUndefined();
      await owner.request("PUT", "/api/me/screen-content", { value: "any" });
      const { threadId } = take(run);
      expect(hub.store.message(threadId)!.parts).toEqual([{ type: "file", fileId: picture.id, name: "prices.jpg" }, { type: "screen", picks: [pointed], screenOf: ownerId }, { type: "file", fileId: listed.id, name: "list.txt" }]);
      expect((await fetch(`${url}/api/messages/${theirs.id}`, { method: "DELETE", headers: { authorization: `Bearer ${ownerToken}` } })).status).toBe(200);
      // the copy lets go of what was pointed at and its picture, and keeps the plain file
      expect(hub.store.message(threadId)!.parts).toEqual([{ type: "file", fileId: listed.id, name: "list.txt" }]);
      expect(hub.store.file(picture.id)).toBeUndefined();
      expect(hub.store.file(listed.id)).toBeDefined();
    } finally {
      await owner.request("PUT", "/api/me/screen-content", { value: "any" });
      hub.cancelRun(run);
      await idle();
    }
  });

  it("says nothing until it has the yes it asked for", async () => {
    const TASK = "Order flour samples from Hollis Mill.";
    act = handsOff("samples please", TASK, async (input, me) => {
      if (latest(input).includes("Approved: go ahead")) return "Ordered the samples.";
      if (mine(input)) {
        await me().request("POST", "/api/approvals", { summary: "order flour samples" });
        return "Asked you for your OK.";
      }
      return "ok";
    });
    await owner.send(dm, "Flour samples please, on your computer");
    const approval = await waitFor(() => hub.store.db.prepare("SELECT id FROM approvals WHERE status = 'pending'").get() as { id: string } | undefined);
    await idle();
    expect(reports(dm).filter((m) => m.body.includes(TASK.slice(0, -1)))).toEqual([]);
    await owner.request("POST", `/api/approvals/${approval.id}/decide`, { approve: true });
    const report = await waitFor(() => reports(dm).find((m) => m.body.startsWith("Ordered the samples.")));
    expect(report.parts[0]).toMatchObject({ text: "Finished on its own" });
  });

  it("says nothing until the work it handed on has come back", async () => {
    const TASK = "Check how much flour is left.";
    const held = gate();
    act = handsOff("stock check", TASK, async (input, me) => {
      if (latest(input).includes("12 bags.")) return "There are 12 bags left.";
      if (latest(input).includes("Count the flour bags")) {
        await held.wait;
        return "12 bags.";
      }
      if (mine(input)) {
        await me().delegate("fern", "Stock", "Count the flour bags");
        return "Asked Fern to count.";
      }
      return "ok";
    });
    await owner.send(dm, "Do a stock check on your computer");
    await waitFor(() => calls.find((c) => c.prompt.includes("Count the flour bags")));
    await waitFor(() => going() === 1);
    expect(reports(dm).filter((m) => m.body.includes("flour is left"))).toEqual([]);
    held.open();
    const report = await waitFor(() => reports(dm).find((m) => m.body.startsWith("There are 12 bags left.")));
    expect(report.body).toContain("“Check how much flour is left”");
  });

  it("says nothing while it needs them on its computer", async () => {
    const TASK = "Renew the till licence.";
    const computer = "cmp_till";
    hub.store.db.prepare("INSERT INTO computers (id, workspace_id, name, kind, config_json, created_at) VALUES (?, ?, 'Till VM', 'vm', '{}', ?)").run(computer, ws, new Date().toISOString());
    act = handsOff("till licence", TASK, async (input) => {
      if (mine(input)) {
        // what computer_ask_human leaves behind, for this session
        hub.store.updateComputer(computer, { help: { agentId, request: "Sign in", channelId: dm, threadId: root(TASK)!.id, at: new Date().toISOString() } });
        return "Please sign in there and I'll finish.";
      }
      return "Renewed it.";
    });
    await owner.send(dm, "Renew the till licence on your computer");
    await waitFor(() => calls.find(mine));
    await idle();
    expect(reports(dm).filter((m) => m.body.includes("till licence"))).toEqual([]);
    // they did it: the agent is woken there, finishes, and only then says so
    hub.store.updateComputer(computer, { help: null });
    await owner.send(dm, "Done, carry on", { threadId: root(TASK)!.id });
    const report = await waitFor(() => reports(dm).find((m) => m.body.includes("till licence”")));
    expect(report.body.startsWith("Renewed it.")).toBe(true);
    hub.store.db.prepare("DELETE FROM computers WHERE id = ?").run(computer);
  });

  it("says nothing while it waits for a computer a person has, and goes on when that's free", async () => {
    const TASK = "Print the shelf labels.";
    const computer = "cmp_labels";
    hub.store.db.prepare("INSERT INTO computers (id, workspace_id, name, kind, config_json, created_at) VALUES (?, ?, 'Label VM', 'vm', '{}', ?)").run(computer, ws, new Date().toISOString());
    const labels = () => hub.store.computer(computer)!;
    act = handsOff("shelf labels", TASK, async (input, me) => {
      if (!mine(input)) return "Printed them.";
      hub.store.updateAgent(agentId, { computerId: computer });
      hub.computers.take(labels(), ownerId);
      return me().request("GET", "/api/computers/mine/free").then(() => "It was free.", (e: Error) => e.message);
    });
    await owner.send(dm, "Print the shelf labels on your computer");
    await waitFor(() => calls.find(mine));
    await idle();
    expect(inThread(dm, root(TASK)!.id).join("\n")).toContain("Maya is using Label VM right now");
    expect(reports(dm).filter((m) => m.body.includes("shelf labels"))).toEqual([]);
    hub.computers.release(labels(), ownerId);
    const report = await waitFor(() => reports(dm).find((m) => m.body.includes("shelf labels”")));
    expect(report.body.startsWith("Printed them.")).toBe(true);
    await idle();
    expect(reports(dm).filter((m) => m.body.includes("shelf labels"))).toHaveLength(1);
    hub.store.updateAgent(agentId, { computerId: null });
    hub.store.db.prepare("DELETE FROM computers WHERE id = ?").run(computer);
  });

  it("says it couldn't, with why, and only the once though they try again there", async () => {
    const TASK = "Check the delivery page.";
    let fails = true;
    act = handsOff("delivery page", TASK, async (input) => {
      if (mine(input) && fails) throw new Error("The site was down.");
      return "It loads now.";
    });
    await owner.send(dm, "Look at the delivery page on your computer");
    const report = await waitFor(() => reports(dm).find((m) => m.body.includes("delivery page”")));
    expect(report.parts[0]).toMatchObject({ text: "Couldn't finish on its own" });
    expect(report.body).toMatch(/^I couldn't finish “Check the delivery page”\. The site was down\.\n\nIt's under “Check the delivery page” beside this chat, where you can try again\.$/);
    fails = false;
    const opening = root(TASK)!.id;
    await idle();
    const sid = (await owner.sessions({})).sessions.find((s) => s.threadId === opening)!.id;
    await owner.request("POST", `/api/sessions/${encodeURIComponent(sid)}/retry`, {});
    await waitFor(() => inThread(dm, opening).includes("It loads now."));
    await idle();
    expect(reports(dm).filter((m) => m.body.includes("delivery page”"))).toHaveLength(1);
  });

  it("tells how it went after all when its app was signed out and it carries on by itself", async () => {
    const TASK = "Check the opening hours page.";
    let out = true;
    act = handsOff("opening hours page", TASK, async (input) => {
      if (mine(input) && out) throw new Error("The app isn't signed in here.");
      return "Open until six.";
    });
    const about = () => reports(dm).filter((m) => m.body.includes("opening hours page”"));
    await owner.send(dm, "Look at the opening hours page on your computer");
    await waitFor(() => about()[0]);
    await idle();
    out = false;
    hub.signedInAgain([hub.store.agent(agentId)!], true);
    await waitFor(() => about()[1]);
    await idle();
    expect(about().map((m) => /couldn't finish/.test(m.body))).toEqual([true, false]);
    expect(about()[1].body).toContain("Open until six.");
  });

  it("says nothing when they stop it there", async () => {
    const TASK = "Write the long supplier report.";
    act = handsOff("long supplier report", TASK, async (input) => {
      if (mine(input)) await new Promise<void>((r) => input.signal!.addEventListener("abort", () => r(), { once: true }));
      return "Stopped, as you asked.";
    });
    await owner.send(dm, "Write the long supplier report on your computer");
    await waitFor(() => calls.find(mine));
    const opening = root(TASK)!.id;
    await owner.send(dm, "stop", { threadId: opening });
    await waitFor(() => inThread(dm, opening).includes("Stopped, as you asked."));
    await idle();
    expect(reports(dm).filter((m) => m.body.includes("supplier report"))).toEqual([]);
  });

  it("for a member's request, is theirs: their chat, their time, and back to them", async () => {
    const TASK = "Find Sam a bakery supplier nearby.";
    act = handsOff("supplier nearby", TASK, async (input) => (mine(input) ? "Found one in York." : "ok"));
    await member.send(memberDm, "Find me a supplier nearby, on your computer");
    const task = await waitFor(() => calls.find(mine));
    expect(task.prompt).toMatch(/for Sam\b/);
    expect(task.prompt).toContain("do a task for Sam");
    await waitFor(() => reports(memberDm).find((m) => m.body.startsWith("Found one in York.")));
    expect(reports(dm).filter((m) => m.body.includes("York"))).toEqual([]);
  });

  it("reports into the team chat it was asked in, which knows about it while it goes on", async () => {
    const TASK = "Price the Saturday menu.";
    const room = hub.store.createChannel(ws, "kitchen").id;
    for (const who of [{ kind: "user", id: ownerId }, { kind: "user", id: memberId }, { kind: "agent", id: agentId }] as const) hub.store.addChannelMember(room, who);
    const held = gate();
    act = handsOff("Saturday menu", TASK, async (input) => {
      if (mine(input)) {
        await held.wait;
        return `${"The menu costs £240 to make. ".repeat(40)}\n\nDetails follow.`;
      }
      return "Sure.";
    });
    await owner.send(room, "@scout price the Saturday menu on your computer");
    const task = await waitFor(() => calls.find(mine));
    expect(task.prompt).toContain("sent back to #kitchen, where others read it too");
    await waitFor(() => hub.store.messages(room).some((m) => m.body === "On it, beside this chat."));
    await owner.send(room, "@scout are you on it?");
    await member.send(room, "@scout what's up?");
    await waitFor(() => calls.filter((c) => c.prompt.includes("are you on it") || c.prompt.includes("what's up")).length === 2);
    expect(calls.find((c) => c.prompt.includes("are you on it"))!.prompt).toContain(`"Price the Saturday menu"`);
    // someone else's request there hears nothing about another person's work
    expect(calls.find((c) => c.prompt.includes("what's up"))!.prompt).not.toContain("Price the Saturday menu");
    held.open();
    const report = await waitFor(() => reports(room)[0]);
    // only they can open the direct chat, so there's no link there
    expect(report.parts).toEqual([{ type: "status", text: "Finished on its own" }]);
    expect(report.body.startsWith("The menu costs £240 to make.")).toBe(true);
    expect(report.body.length).toBeLessThan(900);
    expect(report.body).toMatch(/£240 to make\.\n\nAll of it is under “Price the Saturday menu” in our direct chat\.$/);
  });

  it("says nothing in a chat they can no longer see", async () => {
    const TASK = "Count the sacks.";
    const room = hub.store.createChannel(ws, "private-stock").id;
    hub.store.db.prepare("UPDATE channels SET private = 1 WHERE id = ?").run(room);
    for (const who of [{ kind: "user", id: memberId }, { kind: "agent", id: agentId }] as const) hub.store.addChannelMember(room, who);
    const held = gate();
    act = handsOff("count the sacks", TASK, async (input) => {
      if (mine(input)) {
        await held.wait;
        return "There are 9 sacks.";
      }
      return "ok";
    });
    await member.send(room, "@scout count the sacks on your computer");
    await waitFor(() => calls.find(mine));
    hub.store.removeChannelMember(room, { kind: "user", id: memberId });
    held.open();
    await waitFor(() => hub.store.messages(memberDm, { threadId: root(TASK)!.id }).find((m) => m.body === "There are 9 sacks."));
    await idle();
    expect(reports(room)).toEqual([]);
  });

  it("breaks nothing when the chat it was asked in is gone", async () => {
    const TASK = "Count the eggs.";
    const room = hub.store.createChannel(ws, "eggs").id;
    for (const who of [{ kind: "user", id: ownerId }, { kind: "agent", id: agentId }] as const) hub.store.addChannelMember(room, who);
    const held = gate();
    const notified = vi.spyOn(hub.push, "notify");
    act = handsOff("count the eggs", TASK, async (input) => {
      if (mine(input)) {
        await held.wait;
        return "There are 60 eggs.";
      }
      return "ok";
    });
    await owner.send(room, "@scout count the eggs on your computer");
    await waitFor(() => calls.find(mine));
    await waitFor(() => going() === 1);
    await owner.request("DELETE", `/api/channels/${room}`);
    held.open();
    const opening = root(TASK)!.id;
    const reply = await waitFor(() => hub.store.messages(dm, { threadId: opening }).find((m) => m.body === "There are 60 eggs."));
    await idle();
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE parts_json LIKE '%on its own%' AND body LIKE '%60 eggs%'").get()).toEqual({ n: 0 });
    // with nowhere to say it, the session's own reply is what tells them
    expect(notified.mock.calls.map((c) => (c[2] as { tag?: string }).tag)).toContain(reply.id);
  });

  it("says how it went even when Bubble AI restarted in between", async () => {
    const TASK = "Check the oven booking.";
    const held = gate();
    act = handsOff("oven booking", TASK, async (input) => {
      if (mine(input)) {
        await held.wait;
        return "The oven is booked for 6am.";
      }
      return "ok";
    });
    await owner.send(dm, "Check the oven booking on your computer");
    await waitFor(() => calls.find(mine));
    await waitFor(() => going() === 1);
    await close();
    const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
    hub = built.hub;
    await built.app.listen({ port, host: "127.0.0.1" });
    close = () => built.app.close();
    await waitFor(() => hub.isNodeOnline(nodeId), 60_000);
    held.open();
    const report = await waitFor(() => reports(dm).find((m) => m.body.startsWith("The oven is booked for 6am.")), 60_000);
    expect(report.parts[0]).toMatchObject({ text: "Finished on its own" });
  });
});

describe("when it can't", () => {
  /** A request being worked on, for someone or nobody, as its device would name it. */
  function running(o: { kind?: string; requestedBy?: string | null; discussionId?: string; channelId?: string } = {}) {
    const channelId = o.channelId ?? dm;
    const said = hub.store.insertMessage({ channelId, author: { kind: "user", id: ownerId }, body: "Go on", parts: [] });
    const id = hub.store.createRun({ agentId, channelId, threadId: null, triggerMessageId: said.id, hop: 0, requestedBy: o.requestedBy === undefined ? ownerId : o.requestedBy, ...(o.kind ? { kind: o.kind as never } : {}), ...(o.discussionId ? { discussionId: o.discussionId } : {}) });
    hub.store.setRunStatus(id, "running");
    // as if it were sent to its device, so a device saying what it holds doesn't run it again or count it lost
    const inside = hub as unknown as { sentAt: Map<string, number>; nodes: Map<string, object>; givenTo: Map<string, { conn: object; moved: boolean }> };
    inside.sentAt.set(id, Date.now());
    inside.givenTo.set(id, { conn: inside.nodes.get(nodeId)!, moved: false });
    return { id, api: new WispClient({ url, token: agentToken, runId: id }) };
  }
  let agentToken: string;
  const settle = () => hub.store.db.prepare("UPDATE runs SET status = 'done' WHERE status = 'running'").run();
  beforeAll(async () => {
    agentToken = (await owner.request<any>("POST", `/api/agents/${agentId}/token`)).token;
  });
  afterEach(settle);

  it("only from the agent's own running request that a person made", async () => {
    for (const o of [{ kind: "background" }, { requestedBy: null }, { discussionId: "dsc_1" }]) {
      expect(await own(running(o).api, "Count the loaves"), JSON.stringify(o)).toMatch(/Only for something a person asked you for/);
      settle();
    }
    running();
    running();
    // two going and no name for which: nothing is guessed
    expect(await own(new WispClient({ url, token: agentToken }), "Count the loaves")).toMatch(/can't tell which request/);
    await expect(owner.request("POST", "/api/work/own", { task: "x" })).rejects.toThrow(/Only an agent/);
    await expect(running().api.request("POST", "/api/work/own", { task: "  " })).rejects.toThrow();
    expect(root("Count the loaves")).toBeUndefined();
  });

  it("not for a guest", async () => {
    const guest = hub.store.createUser("guest@example.com", "Guest", "x");
    hub.store.addMember(ws, guest.id, "guest");
    expect(await own(running({ requestedBy: guest.id }).api, "Count the chairs")).toMatch(/Only for something a person asked you for/);
    expect(root("Count the chairs")).toBeUndefined();
  });

  it("one level only, once per task from one request, and three at once", async () => {
    const held = gate();
    let nested = "";
    act = async (input, me) => {
      if (mine(input) && input.prompt.includes("Task one")) nested = String(await own(me(), "Task inside task"));
      if (mine(input)) await held.wait;
      return "done";
    };
    const asked = running();
    const first = await own(asked.api, "Task one");
    expect(typeof first).toBe("object");
    const again = await own(asked.api, "  task   ONE ");
    expect(again).toMatchObject({ threadId: (first as { threadId: string }).threadId, message: expect.stringMatching(/already going/) });
    expect(typeof (await own(asked.api, "Task two"))).toBe("object");
    expect(typeof (await own(asked.api, "Task three"))).toBe("object");
    expect(await own(asked.api, "Task four")).toMatch(/3 going on your own already/);
    hub.store.setRunStatus(asked.id, "done");
    await waitFor(() => nested);
    expect(nested).toMatch(/already on this on your own/);
    expect(root("Task inside task")).toBeUndefined();
    held.open();
    await idle();
    expect(reports(dm).filter((m) => /“Task (one|two|three)”/.test(m.body))).toHaveLength(3);
  });

  it("leaves nothing behind when the chat is too busy to wake it", async () => {
    (hub.guard as unknown as { runs: Map<string, number[]> }).runs.set(dm, Array(20).fill(Date.now()));
    expect(await own(running().api, "Count the spoons")).toMatch(/didn't start: too much is going on/);
    expect(root("Count the spoons")).toBeUndefined();
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE parts_json LIKE '%Not waking%'").get()).toEqual({ n: 0 });
  });

  it("not from work handed to it as a task", async () => {
    let refused = "";
    act = async (input, me) => {
      if (latest(input).includes("Sweep the floor")) refused = String(await own(me(), "Sweep it on my own"));
      return "Swept.";
    };
    await owner.request("POST", "/api/tasks", { to: "scout", title: "Sweep", brief: "Sweep the floor" });
    await waitFor(() => refused);
    expect(refused).toMatch(/handed to you as a task/);
    expect(root("Sweep it on my own")).toBeUndefined();
  });
});
