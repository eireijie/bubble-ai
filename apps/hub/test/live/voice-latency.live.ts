/**
 * How long each agent takes on a call from being asked to its first words, with real sign-ins. Not
 * part of `npm test`: it spends a little of each plan. A throwaway hub and device, as in voice-call.live.ts.
 *
 *   npx tsx apps/hub/test/live/voice-latency.live.ts codex claude-code hermes
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deviceAdapters } from "@bubble-ai/adapters";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";

const MODELS: Record<string, string | undefined> = { codex: process.env.CODEX_MODEL ?? "gpt-6-sol", "claude-code": process.env.CLAUDE_MODEL ?? "sonnet", hermes: process.env.HERMES_MODEL };
const SAID = ["Hey, how's it going?", "What's a good quick dinner with mushrooms?", "And what would go with that for dessert?"];
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)/.test(k) && k !== "CLAUDE_MODEL") delete process.env[k];
const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-voice-latency-"));
const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
await app.listen({ port: 0, host: "127.0.0.1" });
const base = `http://localhost:${(app.server.address() as { port: number }).port}`;
let token = "";
const api = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(base + url, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
token = (await api("POST", "/api/setup", { email: "ana@example.com", name: "Ana", password: "password123", features: "everything", workspaceName: "Lab" })).token;
const made = await api("POST", "/api/nodes", { name: "this-computer" });
const nodeId = made.node?.id ?? made.id, nodeDir = path.join(dir, "node");
const computers = new ComputerHost({ dir: nodeDir, log: () => {} });
computers.capabilities = async () => ({ platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" } });
const log: string[] = [];
const daemon = new NodeDaemon({ hub: base, token: made.token, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, (m) => log.push(m), deviceAdapters(), computers);
Object.assign(daemon, { apple: null });
daemon.start();
for (let i = 0; i < 300 && !hub.store.nodeCapabilities(nodeId); i++) await new Promise((r) => setTimeout(r, 200));

const seen: { at: number; e: any }[] = [];
const say = hub.broadcast.bind(hub);
hub.broadcast = ((ws: string, e: any, only: any) => { seen.push({ at: performance.now(), e }); return say(ws, e, only); }) as typeof hub.broadcast;
for (const harness of process.argv.slice(2)) {
  const agent = await api("POST", "/api/agents", { handle: `a${harness.replace(/\W/g, "")}`, name: "Harry", harness, model: MODELS[harness] ?? null, nodeId, greet: "later" });
  const dm = await api("POST", `/api/dm/${agent.id}`);
  for (const text of SAID) {
    const from = seen.length, t = performance.now();
    await api("POST", `/api/channels/${dm.id}/messages`, { body: text, voice: true });
    const mine = () => seen.slice(from).filter(({ e }) => (e.type === "run_event" ? e.agentId === agent.id : e.type === "message" && e.message.author.kind === "agent" && e.message.author.id === agent.id));
    const end = Date.now() + 70_000;
    while (Date.now() < end && !mine().some(({ e }) => e.type === "message")) await new Promise((r) => setTimeout(r, 20));
    const first = mine().find(({ e }) => e.type === "run_event" && e.event.type === "text"), done = mine().find(({ e }) => e.type === "message");
    const s = (x?: { at: number }) => (x ? `${((x.at - t) / 1000).toFixed(1)}s` : "never");
    console.log(`${harness.padEnd(12)} first words ${s(first).padStart(6)}  all of it ${s(done).padStart(6)}  "${(done?.e.message.body || done?.e.message.parts.map((p: any) => p.text ?? "").join(" ") || "").replace(/\s+/g, " ").slice(0, 110)}"`);
  }
}
if (process.env.LIVE_DEBUG) console.log(log.slice(-15).join("\n"));
await daemon.stop(500);
await app.close();
process.exit(0);
