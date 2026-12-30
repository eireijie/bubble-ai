import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PlanUse } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { chatgptPlan } from "../src/model-connections.ts";
import { planUse, windowsNow } from "../src/plans.ts";

let dir: string;
let close: () => Promise<void>;
let owner: WispClient;
let hub: Hub;
let me: string;
let ws: string;
let mac: string;
const ids: Record<string, string> = {};
const asked: string[] = [];
let answer: () => Response = () => new Response("{}", { status: 500 });

const soon = () => new Date(Date.now() + 3 * 3_600_000).toISOString();
const nextWeek = () => new Date(Date.now() + 5 * 86_400_000).toISOString();

/** a finished run that used `tokens` on `connectionId` (null: the app's own sign-in; undefined: it didn't say) */
function run(agent: string, tokens: number, o: { connectionId?: string | null; harness?: string; daysAgo?: number; by?: string | null } = {}) {
  const id = hub.store.createRun({ agentId: ids[agent], channelId: "chn_x", threadId: null, triggerMessageId: "msg_x", hop: 0, requestedBy: o.by === undefined ? me : o.by });
  const usage = JSON.stringify({ inputTokens: tokens, outputTokens: 0, ...(o.harness ? { harness: o.harness } : {}), ...(o.connectionId === undefined ? {} : { connectionId: o.connectionId }) });
  hub.store.db.prepare("UPDATE runs SET status = 'done', created_at = ?, usage_json = ? WHERE id = ?").run(new Date(Date.now() - (o.daysAgo ?? 0) * 86_400_000).toISOString(), usage, id);
}
const agent = async (name: string, harness: string, nodeId: string) => (ids[name] = (await owner.request("POST", "/api/agents", { handle: name, name, harness, nodeId })).id as string);
const onConnection = (name: string, connectionId: string) => {
  const a = hub.store.agent(ids[name])!;
  hub.store.updateAgent(a.id, { settings: { ...a.settings, connectionId } });
};
const plans = async (range = "7d") => (await owner.request("GET", `/api/usage/plans?range=${range}`)).plans as PlanUse[];
const named = async (name: string) => (await plans()).find((p) => p.name === name)!;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-plans-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.fetchImpl = (async (url: string | URL | Request) => {
    asked.push(String(url));
    return answer();
  }) as typeof fetch;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  mac = (await owner.request("POST", "/api/nodes", { name: "Maya's Mac" })).node.id;
  me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  for (const [n, h] of [["scout", "claude-code"], ["juno", "claude-code"], ["atlas", "codex"], ["moss", "hermes"], ["penny", "hermes"], ["guest", "custom"]]) await agent(n, h, mac);
  ws = hub.store.agent(ids.scout)!.workspaceId;
});
afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("GET /api/usage/plans", () => {
  it("has nothing for someone with no AI connected and nothing run", async () => {
    expect(await plans()).toEqual([]);
    await expect(plans("year")).rejects.toThrow();
  });

  it("gives each subscription its windows, and which agents used it", async () => {
    const claude = hub.models.create({ workspaceId: ws, userId: me, provider: "anthropic", kind: "oauth", label: "Claude", plan: "Max", secret: { token: "t" } });
    ids.claude = claude;
    hub.models.setUsage(claude, { window: "5-hour", usedFraction: 0.74, resetsAt: soon(), windows: [{ window: "weekly", usedFraction: 0.38, resetsAt: nextWeek() }, { window: "5-hour", usedFraction: 0.74, resetsAt: soon() }] });
    onConnection("scout", claude);
    run("scout", 1000, { connectionId: claude, harness: "claude-code" });
    run("scout", 500, { connectionId: claude, harness: "claude-code", daysAgo: 2 });
    run("juno", 300, { connectionId: claude, harness: "claude-code", by: null });
    run("juno", 9000, { connectionId: claude, harness: "claude-code", daysAgo: 9 });
    const p = await named("Claude");
    expect(p).toMatchObject({ kind: "plan", provider: "anthropic", harness: null, detail: "Max", reports: true, tokens: 1800, agents: [{ agentId: ids.scout, tokens: 1500 }, { agentId: ids.juno, tokens: 300 }] });
    expect(p.windows.map((w) => [w.window, w.usedFraction])).toEqual([["5-hour", 0.74], ["weekly", 0.38]]);
    expect((await plans("today")).find((x) => x.id === claude)!.tokens).toBe(1300);
    expect((await plans("30d")).find((x) => x.id === claude)!.tokens).toBe(10_800);
  });

  it("counts a run that didn't say what it ran on where its agent runs now", async () => {
    run("scout", 200);
    expect((await named("Claude")).tokens).toBe(2000);
  });

  it("says what kind each one is: a key, a model on their own computer, one that never says what's left", async () => {
    const key = hub.models.create({ workspaceId: ws, userId: me, provider: "openrouter", kind: "key", label: "OpenRouter key", secret: { key: "sk-or-abcd1234" } });
    const ollama = hub.models.create({ workspaceId: ws, userId: me, provider: "custom", kind: "key", label: "Ollama", secret: { baseUrl: "http://localhost:11434/v1", model: "llama3.2" } });
    const cloud = hub.models.create({ workspaceId: ws, userId: me, provider: "custom", kind: "key", label: "Ollama cloud", secret: { baseUrl: "http://localhost:11434/v1", model: "gpt-oss:120b-cloud" } });
    const grok = hub.models.create({ workspaceId: ws, userId: me, provider: "xai", kind: "oauth", label: "Grok", secret: {} });
    onConnection("penny", ollama);
    const all = await plans();
    const of = (id: string) => all.find((p) => p.id === id)!;
    expect(of(key)).toMatchObject({ kind: "key", name: "OpenRouter", detail: "Key ····1234", reports: false, windows: [], agents: [] });
    expect(of(ollama)).toMatchObject({ kind: "local", name: "Ollama", detail: "On Maya's Mac" });
    expect(of(cloud)).toMatchObject({ kind: "plan", detail: "gpt-oss:120b-cloud", reports: false });
    expect(of(grok)).toMatchObject({ kind: "plan", name: "Grok", detail: "Signed in", reports: false });
    // subscriptions that say what's left first, models on their own computer last
    expect(all[0].name).toBe("Claude");
    expect(all.at(-1)!.id).toBe(ollama);
  });

  it("shows an app's own sign-in on their device, but not an agent from outside", async () => {
    const atlas = hub.store.agent(ids.atlas)!;
    run("atlas", 400, { connectionId: null, harness: "codex" });
    run("guest", 700, { connectionId: null, harness: "custom" });
    hub.limits.planSeen(atlas, null, { window: "weekly", usedFraction: 0.19, resetsAt: nextWeek(), planType: "pro" });
    const p = await named("ChatGPT");
    expect(p).toMatchObject({ kind: "plan", provider: "openai", harness: "codex", detail: "Pro · On Maya's Mac", reports: true, tokens: 400, agents: [{ agentId: ids.atlas, tokens: 400 }] });
    expect(p.windows).toHaveLength(1);
    expect((await plans()).some((x) => x.agents.some((a) => a.agentId === ids.guest))).toBe(false);
  });

  it("is one entry when a connection shares that device's sign-in", async () => {
    const shared = hub.models.create({ workspaceId: ws, userId: me, provider: "openai", kind: "oauth", label: "ChatGPT", plan: "Pro", secret: {}, sharedNodeId: mac } as never);
    hub.store.db.prepare("UPDATE model_connections SET shared_node_id = ? WHERE id = ?").run(mac, shared);
    const chatgpt = (await plans()).filter((p) => p.provider === "openai");
    expect(chatgpt).toHaveLength(1);
    expect(chatgpt[0]).toMatchObject({ id: shared, tokens: 400, windows: [{ window: "weekly", usedFraction: 0.19 }] });
    hub.models.remove(shared);
  });

  it("never shows someone else's connection or their device's sign-in", async () => {
    const other = hub.store.createUser("other@example.com", "Other", "x");
    hub.store.addMember(ws, other.id, "member");
    const theirs = hub.models.create({ workspaceId: ws, userId: other.id, provider: "anthropic", kind: "oauth", label: "Theirs", secret: { token: "t" } });
    run("scout", 5000, { connectionId: theirs, harness: "claude-code" });
    expect((await plans()).map((p) => p.id)).not.toContain(theirs);
    const seen = planUse(hub, ws, other.id, "7d");
    expect(seen.map((p) => p.id)).toEqual([theirs]);
    expect(seen[0].tokens).toBe(5000);
  });
});

describe("a window that has reset", () => {
  it("is empty again, and the shortest comes first", () => {
    const at = new Date("2026-12-26T12:00:00Z");
    const w = (window: string, usedFraction: number, resetsAt: string | null) => ({ window, usedFraction, resetsAt });
    expect(windowsNow({ ...w("weekly", 0.9, null), windows: [w("weekly Opus", 0.9, "2026-12-28T00:00:00Z"), w("5-hour", 1, "2026-12-26T11:59:00Z")] }, at)).toEqual([w("5-hour", 0, null), w("weekly Opus", 0.9, "2026-12-28T00:00:00Z")]);
    expect(windowsNow(null, at)).toEqual([]);
  });
});

describe("asking ChatGPT how much is left", () => {
  const body = { plan_type: "pro", rate_limit: { primary_window: { used_percent: 6, limit_window_seconds: 18_000, reset_at: 1_798_300_000 }, secondary_window: { used_percent: 19, limit_window_seconds: 604_800, reset_at: 1_798_700_000 } } };

  it("reads its two windows", () => {
    expect(chatgptPlan(body)).toMatchObject({ window: "weekly", usedFraction: 0.19, planType: "pro", windows: [{ window: "5-hour", usedFraction: 0.06, resetsAt: new Date(1_798_300_000_000).toISOString() }, { window: "weekly" }] });
    expect(chatgptPlan({})).toBeUndefined();
    expect(chatgptPlan({ rate_limit: { primary_window: null } })).toBeUndefined();
  });

  it("asks once in a while, only a sign-in that still works, and keeps the answer", async () => {
    const token = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;
    const make = (access: string) => hub.models.create({ workspaceId: ws, userId: me, provider: "openai", kind: "oauth", label: "ChatGPT", secret: { auth: { tokens: { access_token: access } } } });
    const live = make(token(Date.now() / 1000 + 86_400));
    const expired = make(token(Date.now() / 1000 - 10));
    answer = () => Response.json(body);
    asked.length = 0;
    expect(await hub.models.refreshPlan(expired)).toBe(false);
    expect(await hub.models.refreshPlan(ids.claude)).toBe(false);
    expect(asked).toEqual([]);
    expect(await hub.models.refreshPlan(live)).toBe(true);
    expect(await hub.models.refreshPlan(live)).toBe(false);
    expect(asked).toHaveLength(1);
    expect((await plans()).find((p) => p.id === live)!.windows.map((w) => w.window)).toEqual(["5-hour", "weekly"]);
    // an answer that fails changes nothing
    answer = () => new Response("no", { status: 500 });
    expect(await hub.models.refreshPlan(live, Date.now() + 6 * 60_000)).toBe(false);
    expect((await plans()).find((p) => p.id === live)!.windows).toHaveLength(2);
  });
});
