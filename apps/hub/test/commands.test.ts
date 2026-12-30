import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { SUMMARY_REQUEST } from "@bubble-ai/core";
import { makeRoomAs } from "./room.ts";

let dir: string;
let base: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: string;
let atlas: any;
let codexer: any;
let general: any;

async function api<T = any>(method: string, url: string, body?: unknown, token = owner): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

/** A plain chat room: the API only makes teams of two or more agents. */
const room = (body: Parameters<typeof makeRoomAs>[3], token = owner) => makeRoomAs(hub, base, token, body);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-commands-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  owner = (await api("POST", "/api/setup", { email: "me@example.com", name: "Me", password: "password123", workspaceName: "Lab" }, "")).data.token;
  await room({ name: "general" });
  const node = (await api("POST", "/api/nodes", { name: "box" })).data.node;
  atlas = (await api("POST", "/api/agents", { handle: "atlas", name: "Atlas", harness: "hermes", nodeId: node.id })).data;
  general = (await api<any[]>("GET", "/api/channels")).data.find((c) => c.name === "general");
  const box2 = (await api("POST", "/api/nodes", { name: "box2" })).data.node;
  codexer = (await api("POST", "/api/agents", { handle: "codexer", name: "Codexer", harness: "codex", nodeId: box2.id, settings: { effort: "max" } })).data;
  hub.store.setNodeCatalog(box2.id, [
    {
      harness: "codex",
      version: "1",
      defaultModel: "gpt-6-astra",
      efforts: ["low", "medium", "high"],
      models: [
        { id: "gpt-6.1-sol", label: "GPT-6.1-Sol", efforts: ["low", "medium", "high", "xhigh", "max"] },
        { id: "gpt-6-astra", label: "GPT-6-Astra", efforts: ["low", "medium", "high"] },
      ],
    },
  ]);
  hub.store.setNodeCatalog(node.id, [
    {
      harness: "hermes",
      version: "1",
      models: [],
      efforts: [],
      commands: [
        { name: "compress", description: "Compress conversation context", kind: "command", via: "raw", builtIn: true },
        { name: "context", description: "Hermes's own", kind: "command", via: "raw", builtIn: true },
        { name: "humanizer", description: "Make text sound human", kind: "skill", via: "prompt", builtIn: true },
      ],
    },
  ]);
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

const post = async (body: string) => (await api("POST", `/api/channels/${general.id}/messages`, { body })).data;

describe("/ commands", () => {
  it("lists Bubble AI's commands, then the harness's own, keeping Bubble AI's names", async () => {
    const { data } = await api<{ commands: any[] }>("GET", `/api/agents/${atlas.id}/commands`);
    expect(data.commands.map((c) => `${c.name}:${c.kind}:${c.group}`)).toEqual(["context:wisp:wisp", "compact:wisp:wisp", "new:wisp:wisp", "stop:wisp:wisp", "model:wisp:wisp", "effort:wisp:wisp", "mode:wisp:wisp", "config:wisp:wisp", "harness:wisp:wisp", "compress:command:harness", "humanizer:skill:harness"]);
  });

  it("puts Bubble AI's commands first, then skills agents learned (with who learned them), and other Bubble AI skills last", async () => {
    const ws = atlas.workspaceId;
    const learned = hub.skills.create(ws, atlas.id, { name: "Humanizer", slug: "humanizer", description: "My own way", source: "learned", content: "1. Do it", learnedBy: atlas.id });
    hub.skills.attach(learned.id, atlas.id, true);
    const shared = hub.skills.create(ws, null, { name: "Notes", slug: "meeting-notes", description: "Take notes", source: "custom", content: "x", allAgents: true });
    const { data } = await api<{ commands: any[] }>("GET", `/api/agents/${atlas.id}/commands`);
    expect(data.commands.map((c) => `${c.name}:${c.group}`)).toEqual(["context:wisp", "compact:wisp", "new:wisp", "stop:wisp", "model:wisp", "effort:wisp", "mode:wisp", "config:wisp", "harness:wisp", "humanizer:learned", "compress:harness", "meeting-notes:skill"]);
    expect(data.commands.find((c: any) => c.group === "learned")).toMatchObject({ kind: "wisp-skill", via: "prompt", learnedBy: "Atlas", isNew: true });
    hub.skills.remove(learned.id);
    hub.skills.remove(shared.id);
  });

  it("passes a harness command through as typed, into the same conversation", async () => {
    const msg = await post("@atlas /compress keep the plan");
    expect(await hub.buildPrompt(atlas.id, general.id, null, msg.id)).toBe("/compress keep the plan");
  });

  it("turns a skill the harness can't run by name into a request to use it", async () => {
    const msg = await post("@atlas /humanizer this paragraph");
    const prompt = await hub.buildPrompt(atlas.id, general.id, null, msg.id);
    expect(prompt).toContain('Use your "humanizer" skill for this: this paragraph');
    expect(prompt).toContain("You are @atlas");
  });

  it("leaves a slash that isn't one of its commands alone", async () => {
    const msg = await post("@atlas /usr/bin is full");
    const prompt = await hub.buildPrompt(atlas.id, general.id, null, msg.id);
    expect(prompt).toContain("/usr/bin is full");
    expect(prompt).toContain("You are @atlas");
  });

  it("answers /context itself, without waking the agent", async () => {
    const msg = await post("@atlas /context");
    const reply = hub.store.messages(general.id, { limit: 20 }).find((m) => m.author.id === atlas.id && m.createdAt >= msg.createdAt && m.parts.some((p) => p.type === "context"));
    expect(reply?.parts).toEqual([{ type: "context", usage: null }]);
    expect(hub.store.messages(general.id, { limit: 20 }).some((m) => m.parts.some((p) => p.type === "status" && p.text.includes("queued")) && m.createdAt >= msg.createdAt)).toBe(false);
  });

  it("changes a Codex agent's model from the chat with /model, without waking it", async () => {
    const notes = () => hub.store.messages(general.id, { limit: 50 }).flatMap((m) => m.parts.flatMap((p) => (p.type === "status" ? [p.text] : [])));
    await post("@codexer /model");
    expect(notes().at(-1)).toContain("is on GPT-6 Astra (the default). It offers GPT-6.1 Sol, GPT-6 Astra.");
    // plain "gpt-6.1" or "sol 6.1" finds the one model it fits
    await post("@codexer /model sol 6.1");
    expect(hub.store.agent(codexer.id)?.model).toBe("gpt-6.1-sol");
    expect(notes().at(-1)).toContain("will use GPT-6.1 Sol");
    expect(hub.store.agent(codexer.id)?.settings.effort).toBe("max");
    await post("@codexer /model gpt-6-astra");
    expect(hub.store.agent(codexer.id)).toMatchObject({ model: "gpt-6-astra", settings: { effort: null } });
    await post("@codexer /model nonsense");
    expect(hub.store.agent(codexer.id)?.model).toBe("gpt-6-astra");
    expect(notes().at(-1)).toContain("can't use");
    await post("@codexer /model default");
    expect(hub.store.agent(codexer.id)?.model).toBeNull();
    expect(hub.store.activeRuns(codexer.id)).toHaveLength(0);
  });
  it("drops an effort the harness's own default model doesn't offer when going back to default", async () => {
    hub.store.updateAgent(codexer.id, { model: "gpt-6.1-sol", settings: { effort: "max" } });
    expect(hub.store.agent(codexer.id)?.settings.effort).toBe("max");
    await post("@codexer /model default");
    expect(hub.store.agent(codexer.id)).toMatchObject({ model: null, settings: { effort: null } });
  });

  it("lets a guest ask which model an agent uses, but not change it", async () => {
    await api("POST", "/api/members", { email: "gus@example.com", name: "Gus", password: "password123", role: "guest" });
    const gus = (await api("POST", "/api/auth/login", { email: "gus@example.com", password: "password123" }, "")).data.token;
    const say = (body: string) => api("POST", `/api/channels/${general.id}/messages`, { body }, gus);
    const notes = () => hub.store.messages(general.id, { limit: 50 }).flatMap((m) => m.parts.flatMap((p) => (p.type === "status" ? [p.text] : [])));
    hub.store.updateAgent(codexer.id, { model: "gpt-6-astra", settings: { respondTo: "anyone" } });
    // on a device its owner shared with everyone, anyone may ask it things
    hub.store.db.prepare("UPDATE nodes SET shared = 1 WHERE id = ?").run(codexer.nodeId);
    expect((await say("@codexer /model gpt-6.1-sol")).status).toBe(200);
    expect(hub.store.agent(codexer.id)?.model).toBe("gpt-6-astra");
    expect(notes().at(-1)).toMatch(/Guests can't change/);
    await say("@codexer /model");
    expect(notes().at(-1)).toContain("is on GPT-6 Astra.");
    // a member still can
    await post("@codexer /model sol 6.1");
    expect(hub.store.agent(codexer.id)?.model).toBe("gpt-6.1-sol");
  });

  it("sends /compact to Hermes as its own /compress, and to Claude Code as /compact", async () => {
    const msg = await post("@atlas /compact keep the plan");
    expect(await hub.buildPrompt(atlas.id, general.id, null, msg.id)).toBe("/compress keep the plan");
    expect(hub.commandFor(atlas, "/compact")).toMatchObject({ via: "raw", name: "compress", compact: true });
    expect(hub.commandFor({ ...atlas, harness: "claude-code" }, "/compact")).toMatchObject({ via: "raw", name: "compact", compact: true });
  });

  it("answers /compact right away when the harness isn't signed in, without starting a run", async () => {
    const nodeId = atlas.nodeId;
    const cat = hub.store.nodeCatalog(nodeId);
    hub.store.setNodeCatalog(nodeId, cat.map((h) => (h.harness === "hermes" ? { ...h, accounts: { default: false } } : h)));
    const before = hub.store.activeRuns(atlas.id).length;
    const msg = await post("@atlas /compact");
    expect(hub.store.activeRuns(atlas.id).filter((r) => r.triggerMessageId === msg.id)).toHaveLength(0);
    expect(hub.store.activeRuns(atlas.id).length).toBe(before);
    const notes = hub.store.messages(general.id, { limit: 10 }).flatMap((m) => m.parts.flatMap((p) => (p.type === "status" ? [p.text] : [])));
    expect(notes.at(-1)).toMatch(/isn't signed in/);
    hub.store.setNodeCatalog(nodeId, cat);
  });

  it("asks a Codex agent for a summary on /compact, and starts the next chat with it", async () => {
    const msg = await post("@codexer /compact");
    expect(await hub.buildPrompt(codexer.id, general.id, null, msg.id)).toBe(SUMMARY_REQUEST);
    for (const r of hub.store.activeRuns(codexer.id)) hub.cancelRun(r.id);
  });

  it("marks the summary and keeps empty notes out of the chat list preview", async () => {
    const ch = general;
    const author = { kind: "agent" as const, id: codexer.id };
    hub.postMessage({ channelId: ch.id, author, body: "hi there", route: false });
    const sum = hub.postMessage({ channelId: ch.id, author, body: "Summary of our last conversation:\n\nPrivate memory prefix: agents/x", parts: [{ type: "summary" }], route: false });
    expect(hub.store.message(sum.id)?.parts).toEqual([{ type: "summary" }]);
    expect(hub.store.lastMessages([ch.id])[ch.id].body).toBe("Compacted the conversation");
    hub.postMessage({ channelId: ch.id, author, body: "", parts: [{ type: "notice", text: "Started a new conversation." }], route: false });
    expect(hub.store.lastMessages([ch.id])[ch.id].body).toBe("Compacted the conversation");
  });

  it("starts a new chat on /new and says so", async () => {
    const before = await post("@atlas hello there");
    const msg = await post("@atlas /new");
    expect(hub.store.message(msg.id)?.conversationId).toBe(msg.id);
    expect(hub.store.message(msg.id)?.conversationId).not.toBe(hub.store.message(before.id)?.conversationId);
    const notes = hub.store.messages(general.id, { limit: 10 }).filter((m) => m.createdAt >= msg.createdAt).flatMap((m) => m.parts.flatMap((p) => (p.type === "status" ? [p.text] : [])));
    expect(notes.some((t) => t.startsWith("Started a new conversation"))).toBe(true);
    const next = await post("@atlas what now?");
    expect(hub.store.message(next.id)?.conversationId).toBe(msg.id);
  });

  it("stops what the agent is doing here on /stop", async () => {
    const msg = await post("@atlas do a long thing");
    const run = hub.store.activeRuns(atlas.id).find((r) => r.triggerMessageId === msg.id);
    expect(run).toBeTruthy();
    await post("@atlas /stop");
    expect(hub.store.run(run!.id)?.status).toBe("cancelled");
    const notes = hub.store.messages(general.id, { limit: 10 }).flatMap((m) => m.parts.flatMap((p) => (p.type === "status" ? [p.text] : [])));
    expect(notes.at(-1)).toContain("Stopped");
  });

  it("takes a Hermes model by the short name it shows, however long its own is", async () => {
    // in a chat of its own: one only takes so many messages in a row
    await room({ name: "model-names" });
    const chat = (await api<any[]>("GET", "/api/channels")).data.find((c) => c.name === "model-names");
    const post = (body: string) => api("POST", `/api/channels/${chat.id}/messages`, { body });
    const notes = () => hub.store.messages(chat.id, { limit: 50 }).flatMap((m) => m.parts.flatMap((p) => (p.type === "status" ? [p.text] : [])));
    const catalog = hub.store.nodeCatalog(atlas.nodeId);
    const models = [["anthropic", "Anthropic", "claude-opus-5"], ["anthropic", "Anthropic", "claude-opus-5-5"], ["openai-codex", "ChatGPT or Codex Subscription", "gpt-6.3-astra"], ["openai-codex", "ChatGPT or Codex Subscription", "gpt-6.3-astra-900k"]].map(([from, name, m]) => ({ id: `${from}:${m}`, label: `${name} · ${m}` }));
    hub.store.setNodeCatalog(atlas.nodeId, catalog.map((h) => ({ ...h, models })));
    await post("@atlas /model Opus 5.5");
    expect(hub.store.agent(atlas.id)?.model).toBe("anthropic:claude-opus-5-5");
    expect(notes().at(-1)).toContain("will use Opus 5.5");
    // each of these is also part of a longer name
    await post("@atlas /model gpt-6.3 astra");
    expect(hub.store.agent(atlas.id)?.model).toBe("openai-codex:gpt-6.3-astra");
    await post("@atlas /model Opus 5");
    expect(hub.store.agent(atlas.id)?.model).toBe("anthropic:claude-opus-5");
    await post("@atlas /model");
    expect(notes().at(-1)).toContain("is on Opus 5. It offers Opus 5, Opus 5.5, GPT-6.3 Astra, GPT-6.3 Astra 900K.");
    await post("@atlas /model default");
    hub.store.setNodeCatalog(atlas.nodeId, catalog);
  });
});
