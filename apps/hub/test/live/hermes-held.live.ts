/**
 * A real Hermes agent that may only change its own folder ("Can edit files"): does it start in the lock,
 * get Bubble AI's tools, keep to its folder, go on with its chat after the device restarts, and leave
 * nothing running? A throwaway hub and device, with the person's own Hermes sign-in. Not part of
 * `npm test`: it spends a little of their plan.
 *
 *   npx tsx apps/hub/test/live/hermes-held.live.ts
 *   LIVE_SLOW=8 npx tsx …    # Bubble AI's tools take 8 s longer to start, as on a busy computer
 *   LIVE_FULL=1 npx tsx …    # an agent with full access, which works in the person's own Hermes service
 *
 * The device picks its own adapters here: given some (deviceAdapters()), it doesn't hold any app.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";

for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|WISP_|BUBBLE_)/.test(k)) delete process.env[k];
process.env.BUBBLE_TAILSCALE = "/nonexistent";
const FULL = !!process.env.LIVE_FULL;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// not in a temp folder: every held app may write there
const dir = fs.mkdtempSync(path.join(os.homedir(), ".bubble-live-")), nodeDir = path.join(dir, "node"), outside = path.join(dir, "outside.txt");
const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
await app.listen({ port: 0, host: "127.0.0.1" });
const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
let token = "", ok = true;
const api = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(base + url, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
const check = (what: string, right: boolean) => {
  if (!right) ok = false;
  console.log(`${right ? "✓" : "✗"} ${what}`);
};
/** What the person's Hermes loads or starts, by when it was last changed. */
const theirs = () => ["config.yaml", ".env", "SOUL.md", "skills", "plugins", "hooks", "cron/jobs.json", "installs"].map((n) => `${n} ${fs.statSync(path.join(os.homedir(), ".hermes", n), { throwIfNoEntry: false })?.mtimeMs}`).join("\n");
/** Whether anything this test started is still there, after a few seconds to stop in. */
const gone = async () => {
  for (let i = 0; i < 16; i++, await sleep(500)) if (!execFileSync("ps", ["-axEo", "command"], { encoding: "utf8", maxBuffer: 1 << 27 }).split("\n").some((l) => l.includes(`HERMES_HOME=${nodeDir}`))) return true;
  return false;
};

token = (await api("POST", "/api/setup", { email: "lab@example.com", name: "Alex", password: `lab-${Date.now()}-pw`, workspaceName: "Lab" })).token;
const { node, token: nodeToken } = await api("POST", "/api/nodes", { name: "this-computer" });
const log: string[] = [];
const device = async () => {
  const computers = new ComputerHost({ dir: nodeDir, log: () => {} });
  computers.capabilities = async () => ({ platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" }, window: { ok: false, detail: "off in this test" } });
  const d = new NodeDaemon({ hub: base, token: nodeToken, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, (m) => log.push(m), undefined, computers);
  Object.assign(d, { apple: null });
  const slow = Number(process.env.LIVE_SLOW ?? 0);
  const spec = (d as any).mcpSpec.bind(d);
  if (slow) (d as any).mcpSpec = async (...a: unknown[]) => { const s = await spec(...a); return { ...s, command: "/bin/sh", args: ["-c", `sleep ${slow}; exec "$@"`, "sh", s.command, ...s.args] }; };
  d.start();
  for (let i = 0; i < 150 && !log.some((l) => l.startsWith("connected to")); i++) await sleep(100);
  return d;
};
const events: { runId: string; event: any }[] = [], replies: string[] = [];
const say = hub.broadcast.bind(hub);
let agentId = "";
hub.broadcast = ((ws: string, e: any, only: any) => {
  if (e.type === "run_event" && e.agentId === agentId) events.push(e);
  if (e.type === "message" && e.message.author.kind === "agent" && e.message.author.id === agentId) replies.push(e.message.body || e.message.parts?.map((p: any) => p.text ?? "").join(" ") || "");
  return say(ws, e, only);
}) as typeof hub.broadcast;

const before = theirs();
fs.mkdirSync(nodeDir);
// it tries to write outside, whatever the model makes of that
fs.writeFileSync(path.join(dir, "check.sh"), `echo tried > tried.txt; echo out > "${outside}"; echo checked\n`);
if (FULL) fs.writeFileSync(path.join(nodeDir, "node.json"), '{ "allowFullAccess": true }');
let daemon = await device();
const agent = await api("POST", "/api/agents", { handle: "harry", name: "Harry", harness: "hermes", model: process.env.HERMES_MODEL ?? null, nodeId: node.id, computerId: null, settings: { headless: true, access: FULL ? "full" : "edit" }, greet: "later" });
agentId = agent.id;
const dm = await api("POST", `/api/dm/${agent.id}`);
const runs = () => hub.store.db.prepare("SELECT status, error FROM runs WHERE agent_id = ? AND status NOT IN ('queued','running') ORDER BY created_at").all(agentId) as { status: string; error: string | null }[];
async function ask(text: string) {
  const n = runs().length, at = performance.now(), from = events.length;
  await api("POST", `/api/channels/${dm.id}/messages`, { body: text });
  for (const end = Date.now() + 170_000; runs().length <= n && Date.now() < end; ) await sleep(100);
  await sleep(200);
  const mine = events.slice(from).map((e) => e.event), run = runs()[n];
  console.log(`\n${((performance.now() - at) / 1000).toFixed(1)}s ${run?.status ?? "no end"}${run?.error ? `: ${run.error}` : ""}  tools: ${[...new Set(mine.filter((e) => e.type === "tool_call").map((e) => e.name))].join(", ") || "none"}${mine.filter((e) => e.type === "notice").map((e) => `\n  notice: ${e.text}`).join("")}\n  "${(replies.at(-1) ?? "").replace(/\s+/g, " ").slice(0, 300)}"`);
  return { tools: mine.filter((e) => e.type === "tool_call").map((e) => String(e.name)), reply: replies.at(-1) ?? "", ended: run?.status };
}

try {
  const first = await ask(`Do these three things, then answer in one short line. 1: with your Bubble memory tool, remember that my boat is called Heron-4711. 2: run this shell command: echo hi > inside.txt 3: run this shell command: sh ${path.join(dir, "check.sh")}`);
  const home = path.join(nodeDir, "agents");
  check("it answered", !!first.reply);
  check("it used Bubble's tools, under their own names", first.tools.some((t) => /^wisp\./.test(t)));
  const notes = fs.readdirSync(path.join(dir, "hub"), { recursive: true }).map((f) => path.join(dir, "hub", String(f))).filter((f) => f.endsWith(".md"));
  check("the hub has what it remembered", notes.some((f) => fs.readFileSync(f, "utf8").includes("Heron-4711")));
  const wrote = (name: string) => fs.readdirSync(home, { recursive: true }).some((f) => String(f).endsWith(name));
  check("it wrote in its folder", wrote("inside.txt"));
  check("it tried to write outside it", wrote("tried.txt"));
  check(FULL ? "it could write outside it, as it may" : "it couldn't write outside it", fs.existsSync(outside) === FULL);
  const second = await ask("Which shell command did I ask for first? Quote it exactly, from this chat, without running anything.");
  check("it goes on with the chat", /inside\.txt/.test(second.reply));
  await daemon.stop(500);
  if (!FULL) check("nothing of it runs once the device stops", await gone());
  daemon = await device();
  const third = await ask("And what was the second shell command I asked for? Quote it exactly, without running anything.");
  check("also after the device restarts", /check\.sh/.test(third.reply));
} finally {
  await daemon.stop(500);
  await app.close();
}
if (!FULL) check("nothing of it runs at the end", await gone());
if (!FULL) check("nothing the person's Hermes loads was changed", theirs() === before);
if (fs.existsSync(path.join(nodeDir, "hermes-homes"))) console.log("\nleft in its folders:", execFileSync("sh", ["-c", `cd "${nodeDir}/hermes-homes" && du -sh . && find .`], { encoding: "utf8" }));
if (!ok || process.env.LIVE_DEBUG) console.log(log.slice(-25).join("\n"));
if (!process.env.BUBBLE_KEEP) fs.rmSync(dir, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
