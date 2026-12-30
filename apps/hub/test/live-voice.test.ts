import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HubToNode } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import { defaultLiveVoice, liveRules } from "../src/live-voice.ts";

let built: Awaited<ReturnType<typeof buildHub>>, dir: string, owner: string, second: string, me: string, them: string;
let node: string, harry: any, dm: string;
const bare = { vm: { ok: false, detail: "no Docker" }, screen: { ok: false, off: true, detail: "" } };
const sent: HubToNode[] = [];
let reply: (m: Extract<HubToNode, { type: "voice_start" }>) => void;
async function api(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: object, token = owner) {
  const r = await built.app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: body });
  return { status: r.statusCode, body: r.body ? r.json() : null };
}
const call = (over: object = {}, token = owner) => api("POST", "/api/voice/live", { agentId: harry.id, channelId: dm, sdp: "offer", ...over }, token);
const setLive = (live: string, token = owner) => api("PUT", "/api/voice/settings", { listen: "device", speak: "device", openaiKey: "", elevenlabsKey: "", live }, token);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-live-voice-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Ana", password: "password123", features: "everything", workspaceName: "Lab" }, "")).body.token;
  me = (await api("GET", "/api/me")).body.user?.id ?? built.hub.store.db.prepare("SELECT id FROM users WHERE email = 'me@example.com'").pluck?.().get();
  await api("POST", "/api/members", { email: "second@example.com", name: "Second", password: "password123", role: "member" });
  second = (await api("POST", "/api/auth/login", { email: "second@example.com", password: "password123" }, "")).body.token;
  const users = built.hub.store.db.prepare("SELECT id, email FROM users").all() as { id: string; email: string }[];
  me = users.find((u) => u.email === "me@example.com")!.id;
  them = users.find((u) => u.email === "second@example.com")!.id;
  node = (await api("POST", "/api/nodes", { name: "Mac" })).body.node?.id ?? (built.hub.store.db.prepare("SELECT id FROM nodes").get() as { id: string }).id;
  harry = (await api("POST", "/api/agents", { handle: "harry", name: "Harry", harness: "codex", nodeId: node, instructions: "You look after Ana's calendar." })).body;
  dm = (await api("POST", `/api/dm/${harry.id}`)).body.id;
  // a device that is there and can carry a call
  const { hub } = built;
  vi.spyOn(hub, "isNodeOnline").mockImplementation((n) => n === node);
  vi.spyOn(hub, "sendToNode").mockImplementation((nodeId, m) => {
    sent.push(m);
    if (m.type === "voice_start") queueMicrotask(() => reply(m));
    return nodeId === node;
  });
  hub.store.setNodeCapabilities(node, { ...bare, liveVoice: true } as never);
});
beforeEach(() => {
  sent.length = 0;
  reply = (m) => built.hub.computers.onResult(node, { type: "result", requestId: m.requestId, ok: true, result: { sdp: "answer" } });
});
afterAll(async () => { vi.restoreAllMocks(); await built.app.close(); await fs.rm(dir, { recursive: true, force: true }); });

describe("a live voice call through the hub", () => {
  it("is off until someone turns it on: Bubble's own voice speaks for every agent", async () => {
    expect((await api("GET", `/api/voice/live?agentId=${harry.id}`)).body).toEqual({ ok: false, why: "Live voice is off" });
    expect((await call()).status).toBe(409);
    await setLive("chatgpt");
    await setLive("chatgpt", second);
  });

  it("is offered for an agent on ChatGPT whose device can, and says why not otherwise", async () => {
    const can = (token = owner) => api("GET", `/api/voice/live?agentId=${harry.id}`, undefined, token);
    expect((await can()).body).toEqual({ ok: true });
    expect((await api("GET", `/api/voice/live?agentId=${harry.id}`, undefined, "")).status).toBe(401);
    built.hub.store.setNodeCapabilities(node, bare as never);
    expect((await can()).body).toMatchObject({ ok: false, why: expect.stringContaining("newer Codex") });
    expect((await call()).status).toBe(409);
    built.hub.store.setNodeCapabilities(node, { ...bare, liveVoice: true } as never);
    await setLive("off");
    expect((await can()).body.ok).toBe(false);
    await setLive("chatgpt");
  });

  it("keeps the choice when an app that doesn't know it saves the other settings", async () => {
    await setLive("off");
    await api("PUT", "/api/voice/settings", { listen: "device", speak: "device", openaiKey: "", elevenlabsKey: "" });
    expect((await api("GET", "/api/voice/settings")).body.live).toBe("off");
    await setLive("chatgpt");
  });

  it("uses another AI's agent only when every agent was chosen, and then only the caller's own device", async () => {
    const luna = (await api("POST", "/api/agents", { handle: "luna", name: "Luna", harness: "claude-code", nodeId: node })).body;
    const by = (userId: string, choice: "chatgpt" | "all") => built.hub.liveVoice.carrier(built.hub.store.agent(luna.id)!, userId, choice);
    expect(by(me, "chatgpt")).toMatchObject({ why: expect.stringContaining("run on ChatGPT") });
    expect(by(me, "all")).toEqual({ nodeId: node, credential: null });
    built.hub.store.db.prepare("UPDATE nodes SET shared = 1 WHERE id = ?").run(node);
    expect(by(them, "all")).toHaveProperty("why");
    built.hub.store.db.prepare("UPDATE nodes SET shared = 0 WHERE id = ?").run(node);
  });

  it("lets nobody call on a plan they couldn't use by writing", async () => {
    // the agent runs right on the owner's device, which isn't shared
    const theirDm = (await api("POST", `/api/dm/${harry.id}`, undefined, second)).body?.id;
    const r = await call({ channelId: theirDm ?? dm }, second);
    expect([404, 409]).toContain(r.status);
    expect(sent.filter((m) => m.type === "voice_start")).toEqual([]);
  });

  it("tells the voice who it is, what it's for and what was just said, and gives back the answer", async () => {
    await api("POST", `/api/channels/${dm}/messages`, { body: "The blue one is mine" });
    const r = await call({ voice: "vale", language: "French", speed: 1.25 });
    expect(r.body).toEqual({ id: expect.stringMatching(/^call_/), sdp: "answer" });
    const start = sent.find((m) => m.type === "voice_start") as Extract<HubToNode, { type: "voice_start" }>;
    expect(start).toMatchObject({ voiceId: r.body.id, sdp: "offer", voice: "vale" });
    for (const s of ["You are Harry", "Ana", "You look after Ana's calendar.", "Speak French", "delegate"]) expect(start.prompt).toContain(s);
    expect(start.items[0]).toMatchObject({ role: "developer", text: expect.stringContaining("Your name is Harry") });
    expect(start.items).toContainEqual({ role: "user", text: "The blue one is mine" });
    // dialled again: the call's own words, not the chat's
    await call({ lines: [{ who: "you", text: "And the red one" }] });
    const again = sent.filter((m) => m.type === "voice_start").at(-1) as typeof start;
    expect(again.items.map((i) => i.text)).toEqual([expect.any(String), "And the red one"]);
    // and the call before it was hung up
    expect(sent).toContainEqual({ type: "voice_stop", voiceId: r.body.id });
  });

  it("hands the agent what was asked, as the person's message, with what was said just before", async () => {
    const { id } = (await call()).body;
    const m = (await api("POST", `/api/voice/live/${id}/ask`, { text: "Move it to three", lines: [{ who: "you", text: "The dentist one" }, { who: "agent", text: "At ten?" }] })).body;
    expect(m).toMatchObject({ body: "Move it to three", author: { kind: "user", id: me }, parts: [{ type: "status", text: "Voice message" }] });
    expect(built.hub.store.db.prepare("SELECT id FROM runs WHERE trigger_message_id = ?").get(m.id)).toBeTruthy();
    const prompt = await built.hub.buildPrompt(harry.id, dm, null, m.id);
    expect(prompt).toContain("You're on a voice call");
    expect(prompt).toContain("Ana: The dentist one\nYou: At ten?");
    expect((await api("POST", `/api/voice/live/${id}/say`, { text: "Done, three it is." })).body).toEqual({ ok: true });
    expect(sent.at(-1)).toEqual({ type: "voice_say", voiceId: id, text: "Done, three it is." });
  });

  it("keeps small talk in the chat without waking or notifying anyone", async () => {
    const { id } = (await call()).body;
    const push = vi.spyOn(built.hub.push, "onMessage");
    const before = (built.hub.store.db.prepare("SELECT count(*) n FROM runs").get() as { n: number }).n;
    const said = (await api("POST", `/api/voice/live/${id}/said`, { who: "agent", text: "All good. You?" })).body;
    await api("POST", `/api/voice/live/${id}/said`, { who: "you", text: "Fine." });
    expect(said).toMatchObject({ author: { kind: "agent", id: harry.id }, body: "All good. You?" });
    expect((built.hub.store.db.prepare("SELECT count(*) n FROM runs").get() as { n: number }).n).toBe(before);
    expect(push).not.toHaveBeenCalled();
    push.mockRestore();
  });

  it("is only the caller's: nobody else can speak on it, listen in or hang it up", async () => {
    const { id } = (await call()).body;
    for (const [method, at, body] of [["POST", "/say", { text: "Hi" }], ["POST", "/ask", { text: "Hi" }], ["POST", "/said", { who: "you", text: "Hi" }]] as const) expect((await api(method, `/api/voice/live/${id}${at}`, body, second)).status).toBe(404);
    sent.length = 0;
    await api("DELETE", `/api/voice/live/${id}`, undefined, second);
    expect(sent).toEqual([]);
    await api("DELETE", `/api/voice/live/${id}`);
    expect(sent).toEqual([{ type: "voice_stop", voiceId: id }]);
    expect((await api("POST", `/api/voice/live/${id}/say`, { text: "Hi" })).status).toBe(404);
  });

  it("tells the caller when it ends by itself, and believes only the device that carried it", async () => {
    const { id } = (await call()).body;
    const told = vi.spyOn(built.hub, "broadcast");
    built.hub.liveVoice.onClosed("another", { type: "voice_closed", voiceId: id, error: "x" });
    expect(told).not.toHaveBeenCalled();
    built.hub.liveVoice.onClosed(node, { type: "voice_closed", voiceId: id, error: "limit" });
    expect(told).toHaveBeenCalledWith(expect.any(String), { type: "voice_closed", callId: id, error: "limit" }, expect.any(Function));
    const only = told.mock.calls[0][2]!;
    expect([only(me), only(them)]).toEqual([true, false]);
    told.mockRestore();
  });

  it("passes on why the device couldn't, and lets someone hear a voice without ending their call", async () => {
    reply = (m) => built.hub.computers.onResult(node, { type: "result", requestId: m.requestId, ok: false, error: "You've hit your limit." });
    expect(await call()).toMatchObject({ status: 409, body: { error: "You've hit your limit." } });
    reply = (m) => built.hub.computers.onResult(node, { type: "result", requestId: m.requestId, ok: true, result: { sdp: "answer" } });
    const { id } = (await call()).body;
    const sample = await api("POST", "/api/voice/live", { agentId: harry.id, sdp: "offer", voice: "ember", sample: true });
    expect(sample.status).toBe(200);
    expect(sent).not.toContainEqual({ type: "voice_stop", voiceId: id });
    expect((sent.filter((m) => m.type === "voice_start").at(-1) as { prompt: string }).prompt).not.toContain("calendar");
    expect((await api("POST", `/api/voice/live/${sample.body.id}/ask`, { text: "Hi" })).status).toBe(400);
    expect((await api("POST", "/api/voice/live", { agentId: harry.id, sdp: "offer" })).status).toBe(404);
  });

  it("keeps the live voice picked here when another app saves its own voices, and can go back to automatic", async () => {
    const save = async (voice: object) => (await api("PATCH", `/api/agents/${harry.id}`, { settings: { voice } })).status;
    const saved = () => built.hub.store.agent(harry.id)!.settings.voice;
    expect(await save({ device: "Samantha", live: "vale" })).toBe(200);
    expect(await save({ device: "Daniel" })).toBe(200);
    expect(saved()).toEqual({ device: "Daniel", live: "vale" });
    expect(await save({ live: "" })).toBe(200);
    expect(saved()?.live).toBe("");
    expect(await save({ live: "someone" })).toBe(400);
    expect(await save({ bubble: "miles" })).toBe(200);
    expect(await save({ device: "Daniel" })).toBe(200);
    expect(saved()?.bubble).toBe("miles");
    expect(await save({ bubble: "someone" })).toBe(400);
  });

  it("gets an agent's app up when a call starts, with what its first message would have, and only for whoever may ask it", async () => {
    const { hub } = built;
    const ready = (channelId: string, token = owner) => api("POST", "/api/voice/ready", { agentId: harry.id, channelId }, token);
    const got = () => sent.filter((m) => m.type === "run") as Extract<HubToNode, { type: "run" }>[];
    (hub as unknown as { nodes: Map<string, unknown> }).nodes.set(node, { nodeId: node, workspaceId: hub.store.agent(harry.id)!.workspaceId, given: new Map(), socket: { readyState: 1, OPEN: 1, send: (m: string) => sent.push(JSON.parse(m)), ping() {}, close() {} } });
    try {
      // a device that would take it for a message isn't sent one
      expect((await ready(dm)).body).toEqual({ ok: false });
      expect(got()).toEqual([]);
      hub.store.setNodeCapabilities(node, { ...bare, liveVoice: true, getReady: true, runParts: true } as never);
      hub.store.db.prepare("UPDATE runs SET status = 'done' WHERE status IN ('queued', 'running')").run();
      const before = (hub.store.db.prepare("SELECT count(*) n FROM runs").get() as { n: number }).n;
      expect((await ready(dm)).body).toEqual({ ok: true });
      const { run } = got()[0];
      const chat = hub.store.chatNow(dm)!;
      expect(run).toMatchObject({ ready: true, agentId: harry.id, channelId: dm, prompt: "", conversation: chat });
      // the same instructions its next message brings, or its app would start over for that
      const m = hub.store.messages(dm, { limit: 1 })[0];
      expect(run.system).toBe((await hub.buildRunParts(harry.id, dm, null, m.id, { id: "run_x", discussionId: null, phase: null, kind: null, requestedBy: me })).system);
      expect((hub.store.db.prepare("SELECT count(*) n FROM runs").get() as { n: number }).n).toBe(before);
      sent.length = 0;
      expect((await ready(dm, second)).status).toBe(404);
      hub.store.updateAgent(harry.id, { settings: { ...hub.store.agent(harry.id)!.settings, access: "full" } });
      expect((await ready(dm)).body).toEqual({ ok: false });
      expect(got()).toEqual([]);
    } finally {
      (hub as unknown as { nodes: Map<string, unknown> }).nodes.delete(node);
      hub.store.setNodeCapabilities(node, { ...bare, liveVoice: true } as never);
    }
  });

  it("starts on words before they're certain without a trace, and the message they become asks exactly the same", async () => {
    const { hub } = built;
    const early = (text: string, token = owner, channelId = dm) => api("POST", "/api/voice/early", { agentId: harry.id, channelId, text }, token);
    const got = () => sent.filter((m) => m.type === "run").map((m) => (m as Extract<HubToNode, { type: "run" }>).run);
    const dropped = () => sent.filter((m) => m.type === "early_drop").map((m) => (m as { runId: string }).runId);
    const said = () => hub.store.messages(dm, { limit: 100 }).length;
    hub.store.updateAgent(harry.id, { settings: { ...hub.store.agent(harry.id)!.settings, access: "edit" } });
    hub.store.db.prepare("UPDATE runs SET status = 'done' WHERE status IN ('queued', 'running')").run();
    (hub as unknown as { nodes: Map<string, unknown> }).nodes.set(node, { nodeId: node, workspaceId: hub.store.agent(harry.id)!.workspaceId, given: new Map(), socket: { readyState: 1, OPEN: 1, send: (m: string) => sent.push(JSON.parse(m)), ping() {}, terminate() {} } });
    sent.length = 0;
    try {
      const caps = { ...bare, liveVoice: true, getReady: true, runParts: true };
      hub.store.setNodeCapabilities(node, caps as never);
      expect((await early("What's on tomorrow?")).body).toEqual({ early: null });
      hub.store.setNodeCapabilities(node, { ...caps, startsEarly: ["codex"] } as never);
      const before = said(), runs = (hub.store.db.prepare("SELECT count(*) n FROM runs").get() as { n: number }).n;
      const first = (await early("What's on tomorrow?")).body.early;
      expect(got()).toHaveLength(1);
      expect(got()[0]).toMatchObject({ runId: first, early: true, agentId: harry.id });
      expect([said(), (hub.store.db.prepare("SELECT count(*) n FROM runs").get() as { n: number }).n]).toEqual([before, runs]);
      // only its own person can take it back or use it
      expect((await early("Hi", second)).status).toBe(404);
      await api("DELETE", `/api/voice/early/${first}`, undefined, second);
      expect(dropped()).toEqual([]);
      const posted = (await api("POST", `/api/channels/${dm}/messages`, { body: "What's on tomorrow?", voice: true, early: first })).body;
      await vi.waitFor(() => expect(got()).toHaveLength(2));
      const [ahead, real] = got();
      expect([real.prompt, real.system, real.effort, real.context]).toEqual([ahead.prompt, ahead.system, ahead.effort, ahead.context]);
      expect(real.early).toBeUndefined();
      expect(hub.store.message(posted.id)!.body).toBe("What's on tomorrow?");
      hub.store.db.prepare("UPDATE runs SET status = 'done' WHERE status IN ('queued', 'running')").run();
      expect(real.conversation).toBe(ahead.conversation);
      // where its session was started over so a screen isn't sent to this model, words begun early go on in the new one
      const chat = hub.store.chatNow(dm)!, note = hub.store.db.prepare("INSERT OR REPLACE INTO screen_sessions (agent_id, channel_id, thread_id, base, stamp, seen_json, used_at) VALUES (?, ?, '', ?, 'abcd1234', ?, 99)");
      note.run(harry.id, dm, `${node} codex ${chat}`, "[]");
      expect((await early("And on Friday?")).body.early).toBeTruthy();
      expect(got().at(-1)!.conversation).toBe(`${chat}~abcd1234`);
      // and in one it would have to start over, nothing is begun
      note.run(harry.id, dm, `${node} codex ${chat}`, JSON.stringify([me]));
      const prefs = hub.store.prefs(me);
      hub.store.setPrefs(me, { ...prefs, screenContent: "local-only" });
      expect((await early("And on Friday?")).body).toEqual({ early: null });
      hub.store.setPrefs(me, prefs);
      hub.store.db.prepare("DELETE FROM screen_sessions").run();
      sent.length = 0;
      // other words, going on, or a newer start: it's taken back
      const second_ = (await early("Send it")).body.early, third = (await early("Send it to Sam")).body.early;
      expect(dropped()).toEqual([second_]);
      await api("POST", `/api/channels/${dm}/messages`, { body: "Send it to Sam tomorrow", voice: true, early: third });
      expect(dropped()).toEqual([second_, third]);
      hub.store.db.prepare("UPDATE runs SET status = 'done' WHERE status IN ('queued', 'running')").run();
      expect((await early("/new")).body).toEqual({ early: null });
    } finally {
      (hub as unknown as { nodes: Map<string, unknown> }).nodes.delete(node);
      hub.store.setNodeCapabilities(node, { ...bare, liveVoice: true } as never);
    }
  });

  it("has a steady voice for each agent, and rules that keep it from making things up", () => {
    expect(defaultLiveVoice("harry")).toBe(defaultLiveVoice("harry"));
    expect(liveRules("Harry", "Ana")).toMatch(/never an answer or a guess/);
    expect(liveRules("Harry", "Ana")).toMatch(/Delegate everything else/);
  });
});
