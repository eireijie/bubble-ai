import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// each note saved is a commit: a busy computer needs longer than the usual 5 s
vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WispClient } from "@bubble-ai/sdk";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/**
 * What an agent reads before it does anything, and with every message after that. Budgets are in
 * characters (about four to a token) with a little room; if one of these fails, look for something
 * said twice or loaded "just in case" before raising it. Real numbers: test/live/start-size.live.ts.
 */
let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let owner: WispClient;
let agentClient: WispClient;
let agentId: string;
let url: string;
let me: string;
let dm: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-start-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  close = () => built.app.close();
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Alex", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  me = (await owner.request("GET", "/api/me")).user.id;
  agentId = (await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "claude-code", greet: "later" })).id;
  dm = hub.store.dmChannel(hub.store.agent(agentId)!.workspaceId, me, agentId).id;
  agentClient = new WispClient({ url, token: (await owner.request("POST", `/api/agents/${agentId}/token`)).token });
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const ask = async (body: string) => {
  const m = hub.postMessage({ channelId: dm, threadId: null, author: { kind: "user", id: me }, body, route: false });
  return hub.buildRunParts(agentId, dm, null, m.id);
};
const answer = (body: string) => hub.postMessage({ channelId: dm, threadId: null, author: { kind: "agent", id: agentId }, body, route: false });
const remember = (kind: string, text: string) => agentClient.request("POST", "/api/memory/remember", { kind, text });
const connect = async (opts: { run?: boolean; lean?: boolean }) => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await (await createWispMcp(agentClient, opts)).connect(a);
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(b);
  return mcp;
};

describe("a new agent", () => {
  it("starts small, and says each thing once", async () => {
    const p = await ask("What's 2+2?");
    expect(p.system.length).toBeLessThan(8000);
    expect(p.context.length + p.prompt.length).toBeLessThan(600);
    // its skills are in its instructions with what they're for, not "related notes" to every message with a number in it
    expect(p.prompt).not.toContain("Related notes");
    const mcp = await connect({ run: true });
    expect(mcp.getInstructions()!.length).toBeLessThan(250);
    await mcp.close();
  });

  it("isn't told of Files and the guide on a computer from before 0.1.24, which doesn't have those tools", async () => {
    const before = { platform: "darwin", arch: "arm64", screen: { ok: false, detail: "" }, vm: { ok: false, detail: "" } };
    const node = hub.store.createNode(hub.store.agent(agentId)!.workspaceId, "Alex's Mac", me);
    hub.store.updateAgent(agentId, { nodeId: node.id });
    for (const [caps, told] of [[null, true], [before, false], [{ ...before, fullAccessAgents: [] }, true]] as const) {
      if (caps) hub.store.setNodeCapabilities(node.id, caps as never);
      const { system } = await ask("Where's the plan?");
      expect([system.includes("drive_list"), system.includes("bubble_guide")]).toEqual([told, told]);
      expect(system).toContain("in your working folder");
    }
    hub.store.updateAgent(agentId, { nodeId: null });
  });

  it("connected from outside, still hears how Bubble AI works from its tools", async () => {
    const mcp = await connect({});
    expect(mcp.getInstructions()).toContain("Search memory before answering");
    expect(mcp.getInstructions()).toContain("What you know about Alex");
    await mcp.close();
  });
});

describe("a chat that goes on", () => {
  it("holds what's known about the person once, not once per message", async () => {
    await remember("preference", "Wants the price first");
    const details = ["Rides blue bikes to the harbour", "Bakes rye bread on Sundays", "Plays the cello, slowly", "Grows runner beans behind the shed", "Drives an old green van", "Sister lives in Porto", "Allergic to walnuts", "Collects enamel signs", "Swims before breakfast", "Reads maps for fun", "Keeps two noisy geese", "Learning Welsh from an app"];
    for (const d of details) await remember("detail", d);
    await owner.request("PUT", "/api/vault/note", { path: "shared/house-rules.md", content: `# House rules\n\n${"Check with Alex before changing the sign. ".repeat(60)}` });
    await owner.request("PUT", "/api/access", { path: "shared/house-rules.md", subject: { kind: "agent", id: agentId }, level: "read", startup: true });

    const first = await ask("Hello there");
    // how they like things and notes loaded for it stand with its instructions, which are replaced each turn, never added
    expect(first.system).toContain("Wants the price first");
    expect(first.system).toContain("Check with Alex before changing the sign");
    expect(first.context).toContain("## What you know about Alex");
    for (const d of details) expect(first.context).toContain(d);
    expect(first.prompt).not.toContain("cello");
    answer("Hi!");

    const next = await ask("What's 3+3?");
    expect(next.system).toBe(first.system);
    expect(next.prompt.length).toBeLessThan(300);
    // the tidy-up linking a note that's loaded for it isn't a change to what it was told
    const vault = hub.vault(hub.store.agent(agentId)!.workspaceId);
    const rules = (await vault.read("shared/house-rules.md")).content;
    await vault.write("shared/house-rules.md", `${rules.trimEnd()}\n\nRelated: [[brand]], [[suppliers]]\n`, { name: "Bubble AI", email: "x@agents.wisp" }, "links");
    expect((await ask("What's 4+4?")).system).toBe(first.system);
  });

  it("still brings up what a message is about, and what was saved elsewhere since", async () => {
    const p = await ask("Which bikes did I mention?");
    expect(p.prompt).toContain("From memory, about Alex");
    expect(p.prompt).toContain("Rides blue bikes to the harbour");
    expect(p.prompt).not.toContain("cello");
    answer("The blue ones.");
    await new Promise((r) => setTimeout(r, 5));
    const nova = await owner.request("POST", "/api/agents", { handle: "nova", name: "Nova", harness: "codex", greet: "later" });
    const novaClient = new WispClient({ url, token: (await owner.request("POST", `/api/agents/${nova.id}/token`)).token });
    await novaClient.request("POST", "/api/memory/remember", { kind: "detail", text: "Moved the opening to Thursday" });
    const later = await ask("Thanks!");
    expect(later.prompt).toContain("Moved the opening to Thursday");
    expect(later.prompt).toContain("new since you last spoke here");
  });
});

describe("the short tool list, for an app that reads every tool with every message", () => {
  it("is a fraction of the full one and reaches all of it", async () => {
    const [full, lean] = await Promise.all([connect({ run: true }), connect({ run: true, lean: true })]);
    const all = (await full.listTools()).tools;
    const few = (await lean.listTools()).tools;
    const size = (t: unknown) => JSON.stringify(t).length;
    expect(size(few)).toBeLessThan(size(all) / 2.5);
    expect(size(few)).toBeLessThan(18_000);
    const shelf = few.find((t) => t.name === "more_tools")!.description!;
    for (const t of all) expect(few.some((f) => f.name === t.name) || new RegExp(`\\b${t.name}\\b`).test(shelf), t.name).toBe(true);
    const say = async (name: string, args: object) => ((await lean.callTool({ name, arguments: args as Record<string, unknown> })) as { content: { text: string }[]; isError?: boolean });

    const about = await say("more_tools", { names: ["watch_start", "wisp.teams_list", "memory_read", "nope"] });
    expect(about.content[0].text).toMatch(/^watch_start\(\{ .*every_minutes\?: number/);
    expect(about.content[0].text).toContain("teams_list()");
    expect(about.content[0].text).toContain("memory_read: there's no such tool on the shelf; you have it already");
    expect(about.content[0].text).toContain("nope: there's no such tool");

    expect((await say("use_tool", { name: "agents_list" })).content[0].text).toContain("scout");
    expect((await say("use_tool", { name: "memory_append", arguments: { path: "me/log.md", text: "one line" } })).isError).toBeFalsy();
    const wrong = await say("use_tool", { name: "memory_append", arguments: { path: 3 } });
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0].text).toContain("It takes: memory_append({ path: string");
    expect((await say("use_tool", { name: "memory_read", arguments: {} })).content[0].text).toContain("call it directly");
    await Promise.all([full.close(), lean.close()]);
  });
});
