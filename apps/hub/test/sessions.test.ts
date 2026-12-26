import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { applySessionEvent, type ClientEvent, type Session, type SessionEvent } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { makeRoomFor } from "./room.ts";

/**
 * The session list: what each agent is working on, chat by chat, its sub-agents, and what can be
 * done from it. A fake device stands in for the node daemon, so each event comes when the test says.
 */

let dir: string;
let url: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: WispClient;
let ownerToken: string;
let member: WispClient;
let guest: WispClient;
let memberId: string;
let ownerId: string;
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
const pause = (ms = 120) => new Promise((r) => setTimeout(r, ms));

interface Device {
  got: any[];
  send: (msg: unknown) => void;
  close: () => void;
  /** the run sent for a message, once it arrives */
  run: (words: string) => Promise<{ runId: string; agentId: string; prompt: string; channelId: string }>;
  event: (runId: string, event: unknown) => void;
  done: (runId: string, finalText?: string) => Promise<void>;
  /** answer the next steer */
  steerAnswers: boolean | null;
}

async function connectDevice(): Promise<Device> {
  const socket = new WebSocket(url.replace("http", "ws") + "/ws/node", { headers: { authorization: `Bearer ${nodeToken}` } });
  sockets.push(socket);
  const got: any[] = [];
  const d: Device = {
    got,
    steerAnswers: true,
    send: (msg) => socket.send(JSON.stringify(msg)),
    close: () => socket.close(),
    run: (words) => until(() => got.find((m) => m.type === "run" && m.run.prompt.includes(words))?.run),
    event: (runId, event) => d.send({ type: "run_event", runId, event }),
    async done(runId, finalText = "ok") {
      d.send({ type: "run_done", runId, finalText });
      await until(() => hub.store.run(runId)?.status !== "running");
    },
  };
  await new Promise<void>((resolve, reject) => {
    socket.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      got.push(msg);
      if (msg.type === "welcome") resolve();
      if (msg.type === "steer" && d.steerAnswers !== null) d.send({ type: "result", requestId: msg.requestId, ok: d.steerAnswers });
    });
    socket.on("error", reject);
  });
  d.send({ type: "hello", nodeName: "box", agents: [] });
  d.send({ type: "capabilities", capabilities: { platform: "linux", arch: "x64", screen: { ok: false, detail: "off" }, vm: { ok: false, detail: "none" }, paused: false } });
  await until(() => hub.isNodeOnline(nodeId));
  return d;
}

/** A browser's live events. */
async function watch(token: string) {
  const socket = new WebSocket(url.replace("http", "ws") + "/ws");
  sockets.push(socket);
  const events: ClientEvent[] = [];
  await new Promise<void>((resolve, reject) => {
    socket.on("message", (raw) => {
      const e = JSON.parse(raw.toString());
      if (e.type === "ready") resolve();
      else events.push(e);
    });
    socket.on("error", reject);
    socket.on("open", () => socket.send(JSON.stringify({ token })));
  });
  return events;
}
const sessionEvents = (events: ClientEvent[]) => events.filter((e): e is SessionEvent & ClientEvent => e.type.startsWith("session_"));

const json = async (method: string, p: string, body?: unknown, token = ownerToken) => {
  const res = await fetch(url + p, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: (await res.json().catch(() => null)) as any };
};

let n = 0;
async function makeAgent(handle = `a${++n}`, onDevice = true) {
  const a = await owner.request("POST", "/api/agents", { handle, name: handle, harness: "custom", ...(onDevice ? { nodeId } : {}) });
  return { ...(a as { id: string; handle: string }), dm: hub.store.dmChannel(ws, ownerId, a.id).id };
}
const sid = (agentId: string, channelId: string, threadId = "") => `${agentId}~${channelId}~${threadId}`;
const listed = async (client = owner, q = {}) => (await client.sessions(q)).sessions;
const one = async (id: string, client = owner) => (await client.session(id)).session;
const room = async (members: { kind: "user" | "agent"; id: string }[] = []) => (await makeRoomFor(hub, owner, { name: `room${++n}`, members })).data;
const chatText = async (channelId: string) => (await owner.messages(channelId)).messages.map((m) => `${m.body} ${JSON.stringify(m.parts)}`).join("\n");

/** An agent working on `words`, and its run on the device. */
async function working(words: string) {
  const agent = await makeAgent();
  await owner.send(agent.dm, words);
  const run = await device.run(words);
  return { agent, run, id: sid(agent.id, agent.dm) };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-sessions-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  hub.sessions.progressMs = 40;
  hub.sessions.steerMs = 500;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = (await json("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", features: "everything" }, "")).data;
  ownerToken = setup.token;
  ws = setup.workspace.id;
  owner = new WispClient({ url, token: ownerToken });
  ownerId = (await owner.request("GET", "/api/me")).user.id;
  // agents here are made and messaged in bursts; the loop guard isn't what's tested
  await json("PUT", "/api/agent-policy", { maxRunsPerMinute: 1000 });
  const made = await owner.request("POST", "/api/nodes", { name: "box" });
  nodeId = made.node.id;
  nodeToken = made.token;
  const join = async (role: "member" | "guest") => {
    const u = await owner.request("POST", "/api/members", { email: `${role}@example.com`, name: role, password: "password123", role });
    const t = (await json("POST", "/api/auth/login", { email: `${role}@example.com`, password: "password123" }, "")).data.token as string;
    return { id: u.id as string, token: t, client: new WispClient({ url, token: t }) };
  };
  const m = await join("member");
  member = m.client;
  memberId = m.id;
  guest = (await join("guest")).client;
  device = await connectDevice();
});

afterEach(async () => {
  // every test leaves the device connected and nothing running
  if (!hub.isNodeOnline(nodeId)) device = await connectDevice();
  for (const r of hub.store.db.prepare("SELECT id FROM runs WHERE status IN ('queued','running')").all() as { id: string }[]) hub.cancelRun(r.id);
  device.steerAnswers = true;
  await pause(30);
});

afterAll(async () => {
  for (const s of sockets) s.terminate();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("what's listed", () => {
  it("says who is working on what, where, with which app and device, and what it's doing", async () => {
    const { agent, run, id } = await working("count   the\nbananas");
    device.event(run.runId, { type: "tool_call", name: "Edit", input: { file_path: "/repo/hub.ts" } });
    device.event(run.runId, { type: "usage", model: "sonnet", inputTokens: 1200, outputTokens: 30 });
    const s = await until(async () => {
      const s = await one(id);
      return s.step === "Editing hub.ts" && s.tokens ? s : null;
    });
    expect(s).toMatchObject({ agentId: agent.id, agentHandle: agent.handle, channelId: agent.dm, dm: true, asked: "count the bananas", state: "working", app: { harness: "custom", model: "sonnet" }, device: { id: nodeId, name: "box", online: true }, tokens: { input: 1200, output: 30 }, subAgents: [], background: false, retryable: false, steerable: false, note: null });
    expect(Date.parse(s.lastActivityAt)).toBeGreaterThanOrEqual(Date.parse(s.startedAt));
    expect((await listed())[0].id).toBe(id);
    await device.done(run.runId);
    expect(await one(id)).toMatchObject({ state: "done", step: null });
    expect((await owner.session(id)).steps.map((x) => x.text)).toContain("Editing hub.ts");
  });

  it("keeps sub-agents with the run: their words never reach the reply, and ones left working end with it", async () => {
    const events = await watch(ownerToken);
    const { agent, run, id } = await working("split the work");
    device.event(run.runId, { type: "subagent", id: "s1", name: "explorer", task: "Find the config", state: "working" });
    device.event(run.runId, { type: "subagent", id: "s2", name: "writer", task: "Draft the note", state: "working" });
    device.event(run.runId, { type: "subagent", id: "s1", step: "Reading files" });
    device.event(run.runId, { type: "subagent", id: "s1", state: "done", tokens: 900 });
    device.event(run.runId, { type: "subagent", id: "ghost", step: "a stray line invents nothing" });
    const s = await until(async () => {
      const s = await one(id);
      return s.subAgents.length === 2 && s.subAgents[0].state === "done" ? s : null;
    });
    expect(s.subAgents.map((a) => [a.name, a.state, a.step])).toEqual([["explorer", "done", "Reading files"], ["writer", "working", null]]);
    // live, without the raw report ever going out as a run event
    await until(() => sessionEvents(events).some((e) => e.type === "session_progress" && e.subAgents?.some((a) => a.id === "s1")));
    expect(events.filter((e) => e.type === "run_event" && e.event.type === "subagent")).toEqual([]);
    await device.done(run.runId, "All done.");
    expect((await one(id)).subAgents.map((a) => a.state)).toEqual(["done", "stopped"]);
    await until(async () => (await chatText(agent.dm)).includes("All done."));
    const chat = await chatText(agent.dm);
    expect(chat).not.toContain("Find the config");
    expect(chat).not.toContain("explorer");
  });

  it("says what was asked in plain words, and hides a secret made of the same marks or cut off at the end", async () => {
    await owner.request("POST", "/api/vault/items", { type: "login", name: "Marks", site: "marks.test", password: "a**b__c`d-9931-xyz" });
    const agent = await makeAgent();
    await owner.send(agent.dm, "## Prices\n**Spelt** in `2027`, using a**b__c`d-9931-xyz");
    await device.run("Prices");
    const one = (await owner.request<{ sessions: Session[] }>("GET", "/api/sessions")).sessions.find((x) => x.agentId === agent.id)!.asked;
    expect(one).toMatch(/^Prices Spelt in 2027, using /);
    expect(one).not.toMatch(/9931|a\*\*b|ab/);
    for (let pad = 120; pad < 141; pad += 4) {
      const s = await makeAgent();
      await owner.send(s.dm, `${"y".repeat(pad)} a**b__c\`d-9931-xyz`);
      expect((await owner.request<{ sessions: Session[] }>("GET", "/api/sessions")).sessions.find((x) => x.agentId === s.id)!.asked, String(pad)).not.toMatch(/a\*|ab/);
    }

    // woken by a finished task's result, which has no words of its own: the task's title says what it's about
    const { agent: boss, run } = await working("hand out the prices");
    const kid = await makeAgent();
    const { token } = await owner.request("POST", `/api/agents/${boss.id}/token`);
    const task = (await new WispClient({ url, token, runId: run.runId }).delegate(`@${kid.handle}`, "Spelt **2027**", "What does it cost?")) as { id: string };
    await device.done(run.runId, "Asked.");
    const its = (await owner.request<{ sessions: Session[] }>("GET", "/api/sessions")).sessions.find((x) => x.agentId === kid.id)!;
    expect(its.asked).toContain("Spelt 2027");
    const { token: kidToken } = await owner.request("POST", `/api/agents/${kid.id}/token`);
    await new WispClient({ url, token: kidToken, runId: its.runId }).updateTask(task.id, "done", "$33.50");
    await until(async () => (await owner.request<{ sessions: Session[] }>("GET", "/api/sessions")).sessions.some((x) => x.agentId === boss.id && x.asked === "Spelt 2027"));
  });

  it("hides saved secrets in what was asked, in steps and in a sub-agent's task", async () => {
    await owner.request("POST", "/api/vault/items", { type: "login", name: "Shop", site: "shop.test", password: "pw-very-secret-1234" });
    const events = await watch(ownerToken);
    const agent = await makeAgent();
    await owner.send(agent.dm, "log in with pw-very-secret-1234 please");
    const run = await device.run("log in with");
    const id = sid(agent.id, agent.dm);
    device.event(run.runId, { type: "subagent", id: "s1", name: "n", task: `${"x".repeat(290)} pw-very-secret-1234`, state: "working" });
    device.event(run.runId, { type: "tool_call", name: "Bash", input: { command: "x", description: "Try pw-very-secret-1234" } });
    await until(async () => (await one(id)).step?.startsWith("Try"));
    await pause();
    const all = JSON.stringify([await owner.session(id), sessionEvents(events)]);
    expect(all).not.toContain("pw-very");
    expect(all).toContain("[hidden]");
  });

  it("shows waiting for you while a card is unanswered, and queued with why when the device is away", async () => {
    const { agent, run, id } = await working("delete the old logs");
    const events = await watch(ownerToken);
    const { token } = await owner.request("POST", `/api/agents/${agent.id}/token`);
    await new WispClient({ url, token, runId: run.runId }).requestApproval("Delete 40 old logs");
    await device.done(run.runId, "Asked.");
    expect(await one(id)).toMatchObject({ state: "waiting", note: "Delete 40 old logs" });
    await until(() => sessionEvents(events).some((e) => e.type === "session_changed" && e.session.id === id && e.session.state === "waiting"));

    const away = await makeAgent(undefined, false);
    await owner.send(away.dm, "anyone there");
    expect(await one(sid(away.id, away.dm))).toMatchObject({ state: "queued", note: "No device yet.", device: null, step: null });
    device.close();
    await until(() => !hub.isNodeOnline(nodeId));
    const off = await makeAgent();
    await owner.send(off.dm, "you there");
    expect(await one(sid(off.id, off.dm))).toMatchObject({ state: "queued", note: "box is offline. It starts when it reconnects.", device: { online: false } });
  });

  it("filters by state, agent and chat, and pages", async () => {
    const { agent, run, id } = await working("page me");
    expect((await listed(owner, { agent: agent.id })).map((s) => s.id)).toEqual([id]);
    expect((await listed(owner, { channel: agent.dm })).map((s) => s.id)).toEqual([id]);
    expect((await listed(owner, { state: "working" })).map((s) => s.id)).toEqual([id]);
    await device.done(run.runId);
    const first = await owner.sessions({ limit: 2 });
    expect(first.sessions).toHaveLength(2);
    expect(first.next).toBe(2);
    const rest = await owner.sessions({ limit: 200, offset: 2 });
    expect(rest.sessions.length).toBe(first.total - 2);
    expect(rest.next).toBeNull();
    expect((await json("GET", "/api/sessions?state=sleeping")).status).toBe(400);
  });
});

describe("who sees what", () => {
  it("keeps sessions to the people in the chat: none for guests, strangers or another organization", async () => {
    const memberEvents = await watch((await json("POST", "/api/auth/login", { email: "member@example.com", password: "password123" }, "")).data.token);
    const guestEvents = await watch((await json("POST", "/api/auth/login", { email: "guest@example.com", password: "password123" }, "")).data.token);
    const { run, id } = await working("private words for my own chat");
    device.event(run.runId, { type: "tool_call", name: "Bash", input: { command: "ls" } });
    await pause();
    // a member can't see the owner's DM, by list or by name
    expect((await listed(member)).map((s) => s.id)).not.toContain(id);
    for (const call of [() => member.session(id), () => member.stopSession(id), () => member.sendToSession(id, "hi"), () => member.retrySession(id), () => member.freshSession(id)]) await expect(call()).rejects.toMatchObject({ status: 404 });
    expect(hub.store.run(run.runId)!.status).toBe("running");
    expect(sessionEvents(memberEvents)).toEqual([]);
    // guests see nothing at all, live or asked for, even for a chat everyone can see
    const shared = await room([{ kind: "user", id: memberId }]);
    const open = await makeAgent();
    hub.store.addChannelMember(shared.id, { kind: "agent", id: open.id });
    await owner.send(shared.id, `@${open.handle} open question`);
    await device.run("open question");
    await until(() => sessionEvents(memberEvents).some((e) => e.type === "session_changed" && e.session.channelId === shared.id));
    expect((await listed(member)).map((s) => s.channelId)).toContain(shared.id);
    await expect(guest.sessions()).rejects.toMatchObject({ status: 403 });
    await expect(guest.session(id)).rejects.toMatchObject({ status: 403 });
    await expect(guest.stopSession(sid(open.id, shared.id))).rejects.toMatchObject({ status: 403 });
    expect(sessionEvents(guestEvents)).toEqual([]);
    expect((await json("GET", "/api/sessions", undefined, "")).status).toBe(401);

    const org = (await json("POST", "/api/orgs", { name: "Side" })).data;
    const elsewhere = new WispClient({ url, token: org.token });
    expect(await elsewhere.sessions()).toMatchObject({ sessions: [], total: 0 });
    await expect(elsewhere.session(id)).rejects.toMatchObject({ status: 404 });
    await expect(elsewhere.stopSession(id)).rejects.toMatchObject({ status: 404 });
    await expect(elsewhere.stopAllSessions()).resolves.toMatchObject({ stopped: 0 });
    expect(hub.store.run(run.runId)!.status).toBe("running");
    // switching back: moving the session above signed the owner's token into the other organization
    await json("POST", `/api/orgs/${ws}/switch`, undefined, org.token).then((r) => {
      ownerToken = r.data.token;
      owner = new WispClient({ url, token: ownerToken });
    });
  });
});

describe("stopping", () => {
  it("stops what's working and what's queued behind it, tells the device, and ends sub-agents", async () => {
    const { agent, run, id } = await working("a long job");
    device.event(run.runId, { type: "subagent", id: "s1", name: "n", state: "working" });
    await owner.send(agent.dm, "and one more thing");
    await until(() => hub.store.activeRuns(agent.id).length === 2);
    const events = await watch(ownerToken);
    expect(await owner.stopSession(id)).toMatchObject({ stopped: 2, offline: [], message: "Stopped." });
    await until(() => device.got.some((m) => m.type === "cancel" && m.runId === run.runId));
    expect(await one(id)).toMatchObject({ state: "stopped", retryable: true, subAgents: [{ state: "stopped" }] });
    await pause();
    // the queued one didn't start as the working one ended
    expect(device.got.filter((m) => m.type === "run" && m.run.prompt.includes("one more thing"))).toEqual([]);
    expect(hub.store.activeRuns(agent.id)).toEqual([]);
    await until(() => sessionEvents(events).some((e) => e.type === "session_changed" && e.session.id === id && e.session.state === "stopped"));
    // a report that comes in late changes nothing
    device.event(run.runId, { type: "subagent", id: "s2", name: "late", state: "working" });
    device.send({ type: "run_done", runId: run.runId, finalText: "too late" });
    await pause();
    expect(await one(id)).toMatchObject({ state: "stopped" });
    expect((await one(id)).subAgents).toHaveLength(1);
  });

  it("says so when the run finished just as stop was pressed", async () => {
    const { run, id } = await working("quick one");
    const real = hub.cancelRun.bind(hub);
    hub.cancelRun = (runId) => {
      hub.store.setRunStatus(runId, "done");
      return real(runId);
    };
    try {
      expect(await owner.stopSession(id)).toEqual({ stopped: 0, offline: [], message: "Nothing was running." });
    } finally {
      hub.cancelRun = real;
    }
    expect(await one(id)).toMatchObject({ state: "done" });
    expect(device.got.some((m) => m.type === "cancel" && m.runId === run.runId)).toBe(false);
  });

  it("is honest about an offline device, and tells it to stop when it's back", async () => {
    const { run, id } = await working("keep going without me");
    device.close();
    await until(() => !hub.isNodeOnline(nodeId));
    const r = await owner.stopSession(id);
    expect(r).toMatchObject({ stopped: 1, offline: ["box"] });
    expect(r.message).toContain("box is offline");
    expect(await one(id)).toMatchObject({ state: "stopped", note: "box was offline. It's told to stop when it reconnects." });
    device = await connectDevice();
    await until(() => device.got.some((m) => m.type === "cancel" && m.runId === run.runId));
    expect((await one(id)).note).toBeNull();
  });

  it("stopping only the working run still answers what was added behind it", async () => {
    const { agent, run } = await working("first thing");
    await owner.send(agent.dm, "second thing");
    await until(() => hub.store.activeRuns(agent.id).length === 2);
    await owner.request("POST", `/api/runs/${run.runId}/cancel`);
    await device.run("second thing");
  });

  it("stop everything is for owners, and asks to be sure", async () => {
    const a = await working("stop me one");
    const b = await working("stop me two");
    expect((await json("POST", "/api/sessions/stop-all", { confirm: true }, (await json("POST", "/api/auth/login", { email: "member@example.com", password: "password123" }, "")).data.token)).status).toBe(403);
    expect((await json("POST", "/api/sessions/stop-all", {})).status).toBe(400);
    expect((await json("POST", "/api/sessions/stop-all", { confirm: "yes" })).status).toBe(400);
    expect(hub.store.run(a.run.runId)!.status).toBe("running");
    expect(await owner.stopAllSessions()).toMatchObject({ stopped: 2, offline: [] });
    expect([a.run.runId, b.run.runId].map((r) => hub.store.run(r)!.status)).toEqual(["cancelled", "cancelled"]);
    const c = await working("stop me while away");
    device.close();
    await until(() => !hub.isNodeOnline(nodeId));
    expect(await owner.stopAllSessions()).toMatchObject({ stopped: 1, offline: ["box"] });
    expect(hub.store.run(c.run.runId)!.status).toBe("cancelled");
  });
});

describe("more words, again, and afresh", () => {
  it("adds words to a working run when its app takes them", async () => {
    const { agent, run, id } = await working("write the summary");
    device.send({ type: "run_steerable", runId: run.runId });
    await until(async () => (await one(id)).steerable);
    expect(await owner.sendToSession(id, "keep it short")).toMatchObject({ delivery: "added" });
    expect(device.got.find((m) => m.type === "steer")).toMatchObject({ runId: run.runId, text: "keep it short" });
    expect(await chatText(agent.dm)).toContain("keep it short");
    expect(hub.store.activeRuns(agent.id)).toHaveLength(1);
  });

  it("queues them, and says so, when it can't: no support, a refusal or no answer", async () => {
    for (const [words, answer, supports] of [["no support", true, false], ["refuses", false, true], ["silent", null, true]] as const) {
      const { agent, run, id } = await working(`job: ${words}`);
      if (supports) {
        device.send({ type: "run_steerable", runId: run.runId });
        await until(async () => (await one(id)).steerable);
      }
      device.steerAnswers = answer;
      const r = await owner.sendToSession(id, `more: ${words}`);
      expect(r, words).toMatchObject({ delivery: "queued" });
      expect(hub.store.activeRuns(agent.id), words).toHaveLength(2);
      await device.done(run.runId);
      await device.run(`more: ${words}`);
      await owner.stopSession(id);
    }
  });

  it("never lets one person add to work running on another's say-so", async () => {
    const shared = await room([{ kind: "user", id: memberId }]);
    const agent = await makeAgent();
    hub.store.addChannelMember(shared.id, { kind: "agent", id: agent.id });
    await owner.send(shared.id, `@${agent.handle} owner's job`);
    const run = await device.run("owner's job");
    device.send({ type: "run_steerable", runId: run.runId });
    const id = sid(agent.id, shared.id);
    await until(async () => (await one(id)).steerable);
    const before = device.got.filter((m) => m.type === "steer").length;
    // it runs on the owner's own device, so a member can't ask it for anything yet
    await expect(member.sendToSession(id, "also do mine")).rejects.toMatchObject({ status: 403 });
    hub.store.updateAgent(agent.id, { settings: { anyoneCanAsk: true, respondTo: "anyone" } });
    expect(await member.sendToSession(id, "also do mine")).toMatchObject({ delivery: "queued" });
    expect(device.got.filter((m) => m.type === "steer")).toHaveLength(before);
    expect(await chatText(shared.id)).toContain(`@${agent.handle} also do mine`);
  });

  it("refuses commands, empty words and archived chats", async () => {
    const { id } = await working("something");
    expect((await json("POST", `/api/sessions/${id}/send`, { text: "/new" })).status).toBe(400);
    expect((await json("POST", `/api/sessions/${id}/send`, { text: "  " })).status).toBe(400);
    const shared = await room();
    const agent = await makeAgent();
    hub.store.addChannelMember(shared.id, { kind: "agent", id: agent.id });
    await owner.send(shared.id, `@${agent.handle} before archiving`);
    const run = await device.run("before archiving");
    await device.done(run.runId);
    hub.store.updateChannel(shared.id, { archivedAt: new Date().toISOString() });
    const r = await json("POST", `/api/sessions/${sid(agent.id, shared.id)}/send`, { text: "hello" });
    expect(r).toMatchObject({ status: 409, data: { error: expect.stringMatching(/archived/) } });
  });

  it("tries a failed one again, and only a failed or stopped one", async () => {
    const { agent, run, id } = await working("flaky job");
    await expect(owner.retrySession(id)).rejects.toMatchObject({ status: 409 });
    device.send({ type: "run_failed", runId: run.runId, error: "API Error: overloaded" });
    await until(async () => (await one(id)).state === "failed");
    expect(await one(id)).toMatchObject({ retryable: true, note: expect.stringContaining("overloaded") });
    const again = await owner.retrySession(id);
    expect(again.runId).not.toBe(run.runId);
    await until(() => device.got.some((m) => m.type === "run" && m.run.runId === again.runId));
    expect(await one(id)).toMatchObject({ runId: again.runId, state: "working" });
    await expect(owner.retrySession(id)).rejects.toMatchObject({ status: 409 });
    expect(hub.store.activeRuns(agent.id)).toHaveLength(1);
  });

  it("starts a new conversation in the same chat once it's idle", async () => {
    const { agent, run, id } = await working("old topic");
    await expect(owner.freshSession(id)).rejects.toMatchObject({ status: 409 });
    await device.done(run.runId);
    const before = hub.store.message(hub.store.run(run.runId)!.triggerMessageId)!.conversationId;
    const fresh = await owner.freshSession(id);
    expect(fresh.conversationId).not.toBe(before);
    expect(await chatText(agent.dm)).toContain("Started a new conversation.");
    await owner.send(agent.dm, "new topic");
    const next = await device.run("new topic");
    expect(next.prompt).not.toContain("old topic");
  });
});

describe("agents and their own sessions", () => {
  it("lists and stops its own and those of agents it made, never the one it's in or anyone else's", async () => {
    const boss = await working("boss job");
    const kid = await working("kid job");
    const other = await working("someone else's job");
    hub.store.updateAgent(kid.agent.id, { settings: { parentAgentId: boss.agent.id } });
    const { token } = await owner.request("POST", `/api/agents/${boss.agent.id}/token`);
    const agent = new WispClient({ url, token, runId: boss.run.runId });

    const seen = await listed(agent);
    expect(seen.map((s) => s.agentId).sort()).toEqual([boss.agent.id, kid.agent.id].sort());
    // the one it made is talking with a person in a chat it isn't in: that it's working, not what was said
    expect(seen.find((s) => s.agentId === kid.agent.id)).toMatchObject({ state: "working", asked: "", channelName: "", step: null });
    expect((await agent.session(kid.id)).steps).toEqual([]);
    expect(seen.find((s) => s.agentId === boss.agent.id)).toMatchObject({ asked: "boss job" });

    await expect(agent.session(other.id)).rejects.toMatchObject({ status: 404 });
    await expect(agent.stopSession(other.id)).rejects.toMatchObject({ status: 404 });
    await expect(agent.stopSession(boss.id)).rejects.toMatchObject({ status: 409 });
    await expect(new WispClient({ url, token, runId: "run_gone" }).stopSession(boss.id)).rejects.toMatchObject({ status: 409 });
    await expect(agent.sendToSession(kid.id, "x")).rejects.toMatchObject({ status: 403 });
    await expect(agent.retrySession(kid.id)).rejects.toMatchObject({ status: 403 });
    await expect(agent.stopAllSessions()).rejects.toMatchObject({ status: 403 });
    expect(hub.store.run(other.run.runId)!.status).toBe("running");
    expect(hub.store.run(boss.run.runId)!.status).toBe("running");

    // working for a member, it reaches no chat they can't see
    hub.store.db.prepare("UPDATE runs SET requested_by = ? WHERE id = ?").run(memberId, boss.run.runId);
    await expect(agent.stopSession(kid.id)).rejects.toMatchObject({ status: 403 });
    hub.store.db.prepare("UPDATE runs SET requested_by = ? WHERE id = ?").run(ownerId, boss.run.runId);
    expect(await agent.stopSession(kid.id)).toMatchObject({ stopped: 1 });
    expect(hub.store.run(kid.run.runId)!.status).toBe("cancelled");
  });
});

describe("live events", () => {
  it("send a session whole when it changes and only what moved while it works", async () => {
    const events = await watch(ownerToken);
    const { run, id } = await working("stream of steps");
    await pause();
    const whole = () => sessionEvents(events).filter((e) => e.type === "session_changed" && e.session.id === id).length;
    const before = whole();
    for (let i = 0; i < 40; i++) device.event(run.runId, { type: "tool_call", name: "Read", input: { file_path: `f${i}.ts` } });
    await until(async () => (await one(id)).step === "Reading f39.ts");
    await pause();
    const progress = sessionEvents(events).filter((e) => e.type === "session_progress" && e.id === id);
    // throttled: forty steps, a few messages
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.length).toBeLessThan(8);
    expect(whole()).toBe(before);
    expect(progress.at(-1)).not.toHaveProperty("session");
    // a client keeping its list from the stream ends up where the server is
    let list: Session[] = [];
    for (const e of sessionEvents(events)) list = applySessionEvent(list, e);
    expect(list.find((s) => s.id === id)).toMatchObject({ step: "Reading f39.ts", state: "working" });
  });
});

describe("speed", () => {
  it("lists 300 sessions quickly", async () => {
    const agents = await Promise.all(Array.from({ length: 20 }, () => makeAgent(undefined, false)));
    const rooms = await Promise.all(Array.from({ length: 15 }, () => room()));
    let made = 0;
    for (const a of agents)
      for (const c of rooms) {
        // a little history behind each session, as a used hub has
        for (let i = 0; i < 10; i++) {
          const msg = hub.store.insertMessage({ channelId: c.id, author: { kind: "user", id: ownerId }, body: `question ${made}-${i}` });
          const runId = hub.store.createRun({ agentId: a.id, channelId: c.id, threadId: null, triggerMessageId: msg.id, hop: 0, requestedBy: ownerId });
          hub.store.setRunStatus(runId, "done");
        }
        made++;
      }
    expect(made).toBe(300);
    await pause(300);
    const time = async (q: object) => {
      const t = performance.now();
      const r = await owner.sessions(q);
      return { ms: Math.round(performance.now() - t), r };
    };
    const first = await time({ limit: 50 });
    const all = await time({ limit: 200 });
    const filtered = await time({ agent: agents[3].id });
    console.log(`sessions: ${first.r.total} total over ${made * 10}+ runs; page of 50 ${first.ms} ms, page of 200 ${all.ms} ms, one agent ${filtered.ms} ms`);
    expect(first.r.total).toBeGreaterThanOrEqual(300);
    expect(all.r.sessions).toHaveLength(200);
    expect(filtered.r.total).toBe(15);
    expect(first.ms).toBeLessThan(1000);
    expect(all.ms).toBeLessThan(2000);
  }, 60_000);
});
