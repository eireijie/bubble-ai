/**
 * How much does an agent read before it does anything, and how fast does a chat grow? A throwaway hub
 * and device on this computer, one agent, a few one-line questions: prints the tokens the harness says
 * it had in its context after each reply. Not part of `npm test` (it spends tokens): run it by hand.
 *
 *   npx tsx apps/hub/test/live/start-size.live.ts                      # Codex and Claude Code, one message
 *   npx tsx apps/hub/test/live/start-size.live.ts claude-code hermes   # only those
 *   LIVE_ALL_TOOLS=1 npx tsx … hermes                                    # with Bubble AI's whole tool list (packages/mcp lean.ts)
 *   LIVE_FULL=1 LIVE_TURNS=4 npx tsx …                                 # an agent with a full memory, four messages
 */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { DeviceCapabilities } from "@bubble-ai/core";
import { deviceAdapters } from "@bubble-ai/adapters";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";

const MODELS: Record<string, string> = { codex: "gpt-6-luna", "claude-code": "haiku" };
const TURNS = Number(process.env.LIVE_TURNS ?? 1);

/** What a person who has used Bubble AI for a while has: facts about them, and three notes loaded for every chat. */
async function fill(api: (method: string, url: string, body: unknown, token?: string) => Promise<any>, agentToken: string, agentId: string) {
  const topics = ["bread", "bikes", "the garden", "the shop", "travel", "music", "the kids", "the car", "the budget", "the website"];
  const facts = [
    ...Array.from({ length: 12 }, (_, i) => ({ kind: "preference", text: `For ${topics[i % 10]}, likes option ${"ABCDEFGHIJKL"[i]} best and wants to be told the price first` })),
    ...Array.from({ length: 40 }, (_, i) => ({ kind: "detail", text: `About ${topics[i % 10]}: fact number ${i + 1}, told in passing over a long chat about ${topics[(i * 3 + 1) % 10]}` })),
    ...Array.from({ length: 6 }, (_, i) => ({ kind: "plan", text: `Wants to sort out ${topics[i]} before spring, step ${i + 1} of the list` })),
  ];
  for (const f of facts) await api("POST", "/api/memory/remember", f, agentToken);
  for (const n of ["house-rules", "brand", "suppliers"]) {
    await api("PUT", "/api/vault/note", { path: `shared/${n}.md`, content: `# ${n}\n\n${Array.from({ length: 30 }, (_, i) => `- ${n} line ${i + 1}: keep this the way it was agreed, and check with Alex before changing it.`).join("\n")}` });
    await api("PUT", "/api/access", { path: `shared/${n}.md`, subject: { kind: "agent", id: agentId }, level: "read", startup: true });
  }
}
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|WISP_|BUBBLE_)/.test(k) && k !== "BUBBLE_KEEP") delete process.env[k];
process.env.BUBBLE_TAILSCALE = "/nonexistent";
const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(MODELS);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** No screen, window or VM: a plain agent. */
class Host extends ComputerHost {
  async capabilities(): Promise<DeviceCapabilities> {
    return { platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" }, window: { ok: false, detail: "off in this test" } };
  }
}

async function measure(harness: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-start-size-"));
  const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  let token = "";
  const api = async (method: string, url: string, body: unknown, as = token) => {
    const res = await fetch(base + url, { method, headers: { "content-type": "application/json", ...(as ? { authorization: `Bearer ${as}` } : {}) }, body: JSON.stringify(body) });
    if (res.status >= 300) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`);
    return res.json() as Promise<any>;
  };
  token = (await api("POST", "/api/setup", { email: "lab@example.com", name: "Alex", password: `lab-${Date.now()}-pw`, workspaceName: "Lab" })).token;
  const me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  const { node, token: nodeToken } = await api("POST", "/api/nodes", { name: "this-computer" });
  const nodeDir = path.join(dir, "node");
  const adapters = deviceAdapters();
  if (process.env.LIVE_ALL_TOOLS) adapters[harness] = { ...adapters[harness], findsTools: () => true };
  const daemon = new NodeDaemon({ hub: base, token: nodeToken, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, () => {}, adapters, new Host({ dir: nodeDir, log: () => {} }));
  Object.assign(daemon, { apple: null });
  daemon.start();
  try {
    await sleep(2000);
    const agent = await api("POST", "/api/agents", { handle: "scout", name: "Scout", harness, model: process.env.LIVE_MODEL ?? MODELS[harness], nodeId: node.id, computerId: null, settings: { headless: true }, greet: "later" });
    const dm = hub.store.dmChannel(hub.store.agent(agent.id)!.workspaceId, me, agent.id).id;
    if (process.env.LIVE_FULL) await fill(api, (await api("POST", `/api/agents/${agent.id}/token`, {})).token, agent.id);
    const sizes: string[] = [];
    const finished = () => hub.store.db.prepare("SELECT status, usage_json FROM runs WHERE agent_id = ? AND status NOT IN ('queued','running') ORDER BY created_at").all(agent.id) as { status: string; usage_json: string | null }[];
    for (let i = 0; i < TURNS; i++) {
      await api("POST", `/api/channels/${dm}/messages`, { body: `What's ${i + 2}+${i + 2}? Just the number, please.` });
      for (const end = Date.now() + 180_000; finished().length <= i && Date.now() < end; ) await sleep(300);
      const r = finished()[i];
      if (!r) throw new Error(`${harness} gave no answer to message ${i + 1}`);
      const u = r.usage_json ? JSON.parse(r.usage_json) : {};
      sizes.push(`${u.contextUsed ?? "?"}${r.status === "done" ? "" : ` (${r.status})`}`);
    }
    const said = hub.store.messages(dm, { limit: 20 }).filter((m) => m.author.kind === "agent").map((m) => m.body.slice(0, 40));
    console.log(`${harness}: ${sizes.join(" → ")} tokens (answers: ${said.join(", ")})`);
  } finally {
    await daemon.stop?.();
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const results = await Promise.allSettled(want.map(measure));
for (const r of results) if (r.status === "rejected") console.error(r.reason);
process.exit(results.some((r) => r.status === "rejected") ? 1 : 0);
