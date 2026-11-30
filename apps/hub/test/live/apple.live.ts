/**
 * Live check: Apple is a Marketplace item that agents use as soon as it's added.
 *
 *   npx tsx apps/hub/test/live/apple.live.ts                 # add Apple, ask a brand-new agent for the latest texts
 *   LIVE_SERVE=4791 npx tsx apps/hub/test/live/apple.live.ts # and keep the hub up on that port for the web app
 *   LIVE_SKIP_ASK=1 LIVE_SECOND_MAC=1 LIVE_SERVE=4791 …      # no agent run; a second Mac joins (its Apple row offers Use this Mac)
 *
 * Starts a throwaway hub in this process (data in a temp folder) and this Mac as its device. HOME
 * stays real, so the device sees Messages (reading them needs Full Disk Access for this process).
 * It adds Apple with POST /api/apple/add, makes a new agent after that, asks it for the latest texts,
 * and reports which tools it called: the apple_messages_* tools, not the screen. Writes report.json
 * (and the owner's token, for the web app) in the temp folder.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AppleView } from "@bubble-ai/core";
import { deviceAdapters } from "@bubble-ai/adapters";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";

for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)/.test(k)) delete process.env[k];
const HARNESS = process.env.LIVE_HARNESS ?? "codex";
const MODEL = process.env.LIVE_MODEL ?? (HARNESS === "codex" ? "gpt-6-luna" : "");
const ASK = process.env.LIVE_ASK ?? "What are my latest texts?";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(what: string, fn: () => T | null | false | Promise<T | null | false>, ms: number): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(300);
  }
}

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-apple-live-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  const hub = built.hub;
  await built.app.listen({ port: Number(process.env.LIVE_SERVE ?? 0), host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  let owner = "";
  const api = async <T = any>(method: string, url: string, body?: unknown): Promise<T> => {
    const res = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(owner ? { authorization: `Bearer ${owner}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${JSON.stringify(data)}`);
    return data as T;
  };

  // a fresh install that starts simple: Apple isn't added
  owner = (await api<{ token: string }>("POST", "/api/setup", { email: "lab@example.com", name: "Alex", password: `lab-${Math.random().toString(36).slice(2)}-${Date.now()}`, features: "simple", workspaceName: "Lab" })).token;
  await fs.writeFile(path.join(dir, "token"), owner, { mode: 0o600 });
  const db = () => hub.store.db;
  const me = (db().prepare("SELECT id FROM users").get() as { id: string }).id;

  // this Mac as the device, every tool call its harness makes written down
  const { node, token } = await api<{ node: { id: string }; token: string }>("POST", "/api/nodes", { name: "This Mac" });
  const calls: string[] = [];
  const log: string[] = [];
  const adapters = deviceAdapters();
  for (const a of Object.values(adapters)) {
    const run = a.run.bind(a);
    a.run = (input, onEvent) =>
      run(input, (e) => {
        if (e.type === "tool_call") {
          calls.push(e.name);
          log.push(`tool ${e.name} ${JSON.stringify(e.input ?? {}).slice(0, 300)}`);
        } else if (e.type === "tool_result") log.push(`result ${JSON.stringify(e).slice(0, 600)}`);
        onEvent(e);
      });
  }
  const daemon = new NodeDaemon({ hub: base, token, name: "This Mac", dir: path.join(dir, "node"), noPrepare: true }, (m) => log.push(m), adapters);
  daemon.start();
  const before = await waitFor("the Mac to report Apple", async () => {
    const v = await api<AppleView>("GET", "/api/apple");
    return v.macs.length > 0 ? v : null;
  }, 60_000);
  console.log(`hub ${base} (data ${dir}); Mac: ${before.macs[0].name}, online ${before.macs[0].online}; Apple added: ${before.on}`);

  // Add, as the Marketplace's Add button does
  const added = await api<AppleView>("POST", "/api/apple/add", {});
  const features = (await api<{ features: Record<string, boolean> }>("GET", "/api/me")).features;
  console.log(`after Add: added ${added.on} (features.apple ${features?.apple}); levels ${JSON.stringify(added.settings.levels)}; every agent ${added.settings.allAgents}`);

  if (process.env.LIVE_SECOND_MAC) {
    const second = await api<{ node: { id: string }; token: string }>("POST", "/api/nodes", { name: "Studio" });
    new NodeDaemon({ hub: base, token: second.token, name: "Studio", dir: path.join(dir, "node2"), noPrepare: true }, (m) => log.push(`studio: ${m}`), deviceAdapters()).start();
    await waitFor("Studio to report Apple", async () => (await api<AppleView>("GET", "/api/apple")).macs.length > 1, 60_000);
    console.log("a second Mac, Studio, joined");
  }
  if (process.env.LIVE_SKIP_ASK) {
    console.log(`serving ${base} without asking an agent (token in ${path.join(dir, "token")})`);
    return;
  }

  // a brand-new agent, made after Apple was added
  const agent = await api<{ id: string; handle: string }>("POST", "/api/agents", { handle: "dio", name: "Dio", harness: HARNESS, model: MODEL || null, nodeId: node.id, greet: "later" });
  await waitFor("Dio to come online", async () => (await api<{ id: string; status: string }[]>("GET", "/api/agents")).find((a) => a.id === agent.id)?.status !== "offline", 60_000);
  const ws = hub.store.agent(agent.id)!.workspaceId;
  const dm = hub.store.dmChannel(ws, me, agent.id).id;
  const since = new Date().toISOString();
  await api("POST", `/api/channels/${dm}/messages`, { body: ASK });
  const busy = () => !!db().prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get();
  await waitFor("the run to start", () => !!db().prepare("SELECT 1 FROM runs WHERE created_at >= ?").get(since), 60_000);
  await waitFor("the run to end", async () => (busy() ? false : (await sleep(2000), !busy())), 20 * 60_000);

  const replies = (db().prepare("SELECT body FROM messages WHERE channel_id = ? AND author_kind = 'agent' AND created_at >= ? AND deleted_at IS NULL AND body != '' ORDER BY created_at").all(dm, since) as { body: string }[]).map((m) => m.body);
  const apple = calls.filter((c) => /apple_messages/.test(c));
  const screen = calls.filter((c) => /screen|computer_|click|screenshot/i.test(c));
  const report = { harness: HARNESS, model: MODEL, askedAt: since, appleAddedBefore: before.on, appleAddedAfter: added.on, levels: added.settings.levels, everyAgent: added.settings.allAgents, toolCalls: calls, usedAppleMessages: apple.length > 0, usedScreen: screen.length > 0, replies };
  await fs.writeFile(path.join(dir, "report.json"), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(dir, "log.txt"), log.join("\n"));
  console.log(`tools Dio called: ${calls.join(", ") || "none"}`);
  console.log(`used apple_messages_*: ${apple.length > 0}; used the screen: ${screen.length > 0}`);
  console.log(`Dio said: ${replies.join("\n---\n").replace(/\s+/g, " ").slice(0, 600)}`);
  console.log(`report ${path.join(dir, "report.json")}`);
  if (process.env.LIVE_SERVE) {
    console.log(`serving ${base} until stopped (token in ${path.join(dir, "token")})`);
    return;
  }
  daemon.stop();
  await built.app.close();
  process.exit(apple.length > 0 && screen.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
