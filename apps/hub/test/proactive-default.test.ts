import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { HarnessAdapter, RunInput } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { NodeDaemon } from "../../node/src/daemon.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

/**
 * Agents are proactive as they come: made the default way (directly on the person's device, no computer of
 * their own, background work never switched on), they keep the schedules and watches people ask for in chat.
 */

// what's delivered is the point here; the sort before a check has its own suite
process.env.BUBBLE_TRIAGE = "off";

let dir: string;
let close: () => Promise<void>;
let daemon: NodeDaemon;
let owner: WispClient;
let hub: Hub;
let agentId: string;
let me: string;
let ws: string;
const calls: RunInput[] = [];
/** What the agent does in a chat turn (tools it calls), and in a check. */
let onChat: (agent: WispClient, input: RunInput) => Promise<string> = async () => "hi";
let onCheck: (agent: WispClient, input: RunInput) => Promise<string> = async () => "nothing new";

const fake: HarnessAdapter = {
  id: "custom",
  label: "Fake",
  binary: "true",
  async run(input, onEvent) {
    calls.push(input);
    onEvent({ type: "session", id: `sess-${calls.length}` });
    const a = new WispClient({ url: input.mcp!.env.BUBBLE_URL, token: input.mcp!.env.BUBBLE_TOKEN });
    const finalText = input.prompt.includes("## Working in the background") ? await onCheck(a, input) : await onChat(a, input);
    return { finalText, sessionId: `sess-${calls.length}` };
  },
};

const waitFor = async <T>(fn: () => Promise<T | undefined> | T | undefined, ms = 20_000): Promise<T> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("timed out");
};
const idle = () => waitFor(() => !hub.store.db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get() || undefined);
const dm = () => hub.store.dmChannel(ws, me, agentId);
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const runs = () => (hub.store.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE agent_id = ?").get(agentId) as { n: number }).n;

/** Ask the agent something in its chat, and let it answer with `does`. */
async function ask(text: string, does: (agent: WispClient) => Promise<unknown>) {
  let result: unknown;
  let error: unknown;
  onChat = async (a) => {
    try {
      result = await does(a);
    } catch (e) {
      error = e;
    }
    return "ok";
  };
  const n = calls.length;
  await owner.send(dm().id, text);
  await waitFor(() => calls.length > n || undefined);
  await idle();
  onChat = async () => "hi";
  if (error) throw error;
  return result;
}

/** The deploy status page, as the hub reads it. */
const STATUS = "https://status.example.com/deploys";
let deploy = "Latest deploy: #4412 (commit 3e1d07c) to production is rolling out, step 3 of 5";
let stamp = "2026-11-30 20:00:00 UTC";
const statusPage = () =>
  `<html><body><h1>Acme deploy status</h1><p>Status of the web-api service. This page is refreshed by the deploy bot after every deploy.</p><ul><li>Region us-east-1: healthy, 12 instances</li><li>Region eu-west-1: healthy, 8 instances</li></ul><p>${deploy}</p><p>Last refreshed at ${stamp}</p></body></html>`;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-proactive-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  hub.watches.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (url === STATUS) return new Response(statusPage(), { headers: { "content-type": "text/html" } });
    return new Response("sign in", { status: 401 });
  }) as typeof fetch;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  const { node, token } = await owner.request("POST", "/api/nodes", { name: "box" });
  me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  // the default agent: on the person's device, no computer of its own, no background work
  agentId = (await owner.request("POST", "/api/agents", { handle: "dot", name: "Dot", harness: "custom", nodeId: node.id })).id;
  ws = hub.store.agent(agentId)!.workspaceId;
  daemon = new NodeDaemon({ hub: url, token, name: "box", dir: path.join(dir, "node") }, () => {}, { custom: fake });
  daemon.start();
  await waitFor(async () => (await owner.agents()).find((a) => a.id === agentId && a.status === "online"));
  expect(hub.store.agent(agentId)!.computerId).toBeNull();
  expect(hub.store.background(agentId, me)).toBeUndefined();
});

afterAll(async () => {
  daemon?.stop();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("a schedule an agent saves for someone", () => {
  it("runs on their behalf, in their chat, even though the agent runs directly on their device", async () => {
    const r = (await ask("Every weekday at 8am send me a 3-line brief of the news page.", (a) => a.saveRoutine({ name: "Weekday news brief", steps: "1. Read the news page\n2. Write 3 lines", schedule: "0 8 * * 1-5", timezone: "UTC" }))) as { id: string; createdBy: { kind: string; id: string } };
    expect(r.createdBy).toEqual({ kind: "user", id: me });
    const n = runs();
    // the next weekday at 8:00 UTC
    const due = new Date();
    due.setUTCHours(8, 0, 0, 0);
    do due.setUTCDate(due.getUTCDate() + 1);
    while ([0, 6].includes(due.getUTCDay()));
    let prompt = "";
    onChat = async (_a, input) => {
      prompt = input.prompt;
      return "Here's your brief.";
    };
    await hub.routines.tick(due);
    await waitFor(() => prompt || undefined);
    await idle();
    expect(runs()).toBe(n + 1);
    expect(prompt).toContain("Weekday news brief");
    const said = hub.store.messages(dm().id).map((m) => m.body);
    expect(said.some((b) => /Not waking/.test(b))).toBe(false);
    expect(said).toContain("Here's your brief.");
    onChat = async () => "hi";
  });

  it("one saved before routines recorded who asked runs for the person who made the agent", async () => {
    const r = hub.store.createRoutine({ workspaceId: ws, agentId, name: "Old brief", notePath: `agents/${agentId}/routines/old.md`, schedule: "30 9 * * *", timezone: "UTC", channelId: null, status: "ready", createdBy: { kind: "agent", id: agentId } });
    expect(hub.routines.personFor(r)).toBe(me);
    expect(hub.routines.channelFor(r)).toBe(dm().id);
    const n = runs();
    const due = later(24 * 60);
    due.setUTCHours(9, 30, 0, 0);
    await hub.routines.tick(due);
    await waitFor(() => runs() > n || undefined);
    await idle();
    expect(hub.store.messages(dm().id).some((m) => /Not waking/.test(m.body))).toBe(false);
    hub.store.deleteRoutine(r.id);
  });
});

describe("a page watch someone asks for in chat", () => {
  let watchId: string;

  it("needs no computer and no switch: the hub reads the page, as often as they need", async () => {
    const w = (await ask("Keep an eye on our deploy status page. Tell me only if the deploy fails.", (a) =>
      a.startWatch({ service: "browser", config: { url: STATUS, lookFor: "the deploy failing, and why" }, everyMinutes: 5 }),
    )) as { id: string; everyMinutes: number; backgroundOn: boolean; turnedOn: boolean; pageRead: boolean; estimate: { note: string } };
    watchId = w.id;
    expect(w).toMatchObject({ everyMinutes: 5, backgroundOn: true, turnedOn: true, pageRead: true });
    expect(w.estimate.note).toMatch(/reads the page itself every 5 minutes, which costs nothing/);
    expect(hub.watches.readsPage(w.id)).toBe(true);
    // asking was the switch: on for them, and kept on (it isn't Bubble AI's default any more)
    expect(hub.store.background(agentId, me)).toMatchObject({ enabled: true, chosen: true });
  });

  it("costs no model calls while quiet, nor while only a timestamp ticks", async () => {
    const n = runs();
    for (let i = 1; i <= 6; i++) {
      stamp = `2026-11-30 20:${String(i * 5).padStart(2, "0")}:00 UTC`;
      await hub.watches.tick(later(i * 6));
      hub.background.tick(later(i * 6));
    }
    await idle();
    expect(runs()).toBe(n);
    expect(hub.store.db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE watch_id = ?").get(watchId)).toEqual({ n: 0 });
  });

  it("wakes the agent once when the deploy fails, with the new line, and it tells the person", async () => {
    // whatever time of day the suite runs at
    await owner.request("PUT", `/api/agents/${agentId}/background`, { quietStart: "00:00", quietEnd: "00:00" });
    deploy = "Latest deploy: #4412 (commit 3e1d07c) to production FAILED: migration 0042 timed out after 300s; production rolled back to #4411";
    stamp = "2026-11-30 21:00:00 UTC";
    let prompt = "";
    onCheck = async (a, input) => {
      prompt = input.prompt;
      await a.messagePerson("Deploy #4412 failed: migration 0042 timed out after 300s. Production rolled back to #4411.", [], [], "deploy-4412-failed");
      return "told them";
    };
    const n = runs();
    await hub.watches.tick(later(60));
    await waitFor(() => prompt || undefined);
    await idle();
    expect(runs()).toBe(n + 1);
    expect(prompt).toContain("migration 0042 timed out after 300s");
    expect(hub.store.messages(dm().id).at(-1)?.body).toMatch(/^Deploy #4412 failed/);
    // still failed, the page keeps ticking: nothing more
    onCheck = async () => "nothing new";
    stamp = "2026-11-30 22:00:00 UTC";
    await hub.watches.tick(later(120));
    await idle();
    expect(runs()).toBe(n + 1);
  });

  it("keeps its own pace when the person changes how often the agent checks in", async () => {
    await owner.request("PUT", `/api/agents/${agentId}/background`, { everyMinutes: 180 });
    expect(hub.watches.get(watchId)!.everyMinutes).toBe(5);
    await owner.request("DELETE", `/api/watches/${watchId}`);
  });

  it("a site only a browser can see is refused plainly for an agent with no computer", async () => {
    await expect(ask("Watch my bank's site for new statements.", (a) => a.startWatch({ service: "browser", config: { url: "https://bank.example.com/statements", lookFor: "a new statement" } }))).rejects.toThrow(
      /couldn't read https:\/\/bank\.example\.com\/statements itself \(the site answered 401\), and Dot has no computer of its own/,
    );
  });

  it("a page that stops answering is tried again, not handed to a browser the agent doesn't have", async () => {
    const w = (await ask("Watch the status page.", (a) => a.startWatch({ service: "browser", config: { url: STATUS, lookFor: "failures" }, everyMinutes: 10 }))) as { id: string };
    const real = hub.watches.fetch;
    hub.watches.fetch = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    const n = runs();
    for (let i = 1; i <= 4; i++) await hub.watches.tick(later(200 + i * 61));
    await idle();
    expect(runs()).toBe(n);
    expect(hub.watches.readsPage(w.id)).toBe(true);
    expect(hub.watches.get(w.id)!.lastError).toMatch(/Couldn't read the page: the site answered 503/);
    hub.watches.fetch = real;
    await owner.request("DELETE", `/api/watches/${w.id}`);
  });

  it("a watch the agent starts on its own, in a check, leaves background work someone turned off alone", async () => {
    await owner.request("PUT", `/api/agents/${agentId}/background`, { enabled: false });
    expect(hub.store.background(agentId, me)).toMatchObject({ enabled: false, chosen: true });
    let result: { turnedOn?: boolean; backgroundOn?: boolean } | undefined;
    onCheck = async (a) => {
      result = await a.startWatch({ service: "browser", config: { url: STATUS, lookFor: "failures" } });
      return "watching";
    };
    hub.background.wake(agentId, me);
    await waitFor(() => result);
    await idle();
    expect(result).toMatchObject({ turnedOn: false, backgroundOn: false });
    expect(hub.store.background(agentId, me)!.enabled).toBe(false);
    onCheck = async () => "nothing new";
  });
});
