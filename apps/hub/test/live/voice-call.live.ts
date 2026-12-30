/**
 * A voice call for real: the app's own call page, a recording as its microphone, the ChatGPT sign-in
 * and Codex on this computer. Not part of `npm test` (it spends a little of the plan and takes a minute).
 *
 *   npm run build && npx tsx apps/hub/test/live/voice-call.live.ts <recording.wav> <seconds> [end of each thing said, in seconds]
 *
 * It starts a hub and a device in a throwaway folder (never ~/.bubble-ai), makes an agent with a file
 * in its folder, calls it, and prints how long each answer took to begin. LIVE_MODEL picks the agent's
 * model, LIVE_VOICE=openai OpenAI's live voice instead of Bubble's own, LIVE_HARNESS
 * LIVE_TONE=off without judging by tone (tone/tone.ts), LIVE_OPENING=off without something fitting said at once (opening.ts), LIVE_EARLY=off without starting on words before they are certain, whose agent answers, LIVE_NEAR how loud the caller was on the call before (near.ts). The page, the answers' sound and a picture land in LIVE_DIR.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { TONE_FILE } from "@bubble-ai/core";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "../../../..");
const [mic, seconds, ...ends] = process.argv.slice(2);
const HARNESS = process.env.LIVE_HARNESS ?? "codex";
/** the Mac app's listening helper: this checkout's, or the installed app's */
const LISTEN = [path.join(root, "apps/desktop/build/listen/bubble-listen"), "/Applications/Bubble Beta.app/Contents/Resources/listen/bubble-listen", "/Applications/Bubble AI.app/Contents/Resources/listen/bubble-listen"].find((f) => existsSync(f));
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)/.test(k)) delete process.env[k];
const dir = process.env.LIVE_DIR ?? (await fs.mkdtemp(path.join(os.tmpdir(), "bubble-voice-call-")));
await fs.mkdir(dir, { recursive: true });
const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false, webDir: path.join(root, "apps/web/dist") });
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
await api("PUT", "/api/voice/settings", { listen: "device", speak: "device", openaiKey: "", elevenlabsKey: "", live: process.env.LIVE_VOICE === "openai" ? "chatgpt" : "off" });
const made = await api("POST", "/api/nodes", { name: "this-computer" });
const nodeDir = path.join(dir, "node");
const computers = new ComputerHost({ dir: nodeDir, log: () => {} });
computers.capabilities = async () => ({ platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" } });
const log: string[] = [];
const daemon = new NodeDaemon({ hub: base, token: made.token, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, (m) => log.push(`${new Date().toISOString().slice(11, 23)} ${m}`), undefined, computers); // its own adapters: given some, it holds no app to its folder
Object.assign(daemon, { apple: null });
daemon.start();
const harry = await api("POST", "/api/agents", { handle: "harry", name: "Harry", harness: HARNESS, model: process.env.LIVE_MODEL ?? (HARNESS === "codex" ? "gpt-6-sol" : null), nodeId: made.node?.id ?? made.id, greet: "later" });
await fs.mkdir(path.join(nodeDir, "agents", harry.id), { recursive: true });
for (const d of [path.join(nodeDir, "agents", harry.id), path.join(nodeDir, "agents", "harry")]) { await fs.mkdir(d, { recursive: true }); await fs.writeFile(path.join(d, "menu.txt"), "Dinner: mushroom risotto\nWith: green salad\n"); }
const dm = await api("POST", `/api/dm/${harry.id}`);
const until = Date.now() + 25_000;
while (Date.now() < until && !hub.store.nodeCapabilities(made.node?.id ?? made.id)) await new Promise((r) => setTimeout(r, 100));
// a copy of the voice that's already on this computer saves downloading it again
if (process.env.LIVE_VOICE_FILES) await fs.cp(process.env.LIVE_VOICE_FILES, hub.voiceModel.dir, { recursive: true });
hub.voiceModel.get();
console.log("Bubble's voice:", JSON.stringify(await hub.voiceModel.settled()));
if (process.env.LIVE_TONE === "off") await fs.rm(path.join(hub.voiceModel.dir, TONE_FILE.name));
console.log("live voice:", JSON.stringify(await api("GET", `/api/voice/live?agentId=${harry.id}`)));

// how often the agent was started on words that weren't certain yet, and how often in vain
const began = { early: 0, dropped: 0 };
const startEarly = hub.startEarly.bind(hub), dropEarly = hub.dropEarly.bind(hub);
hub.startEarly = async (...a) => { if (process.env.LIVE_EARLY === "off") return null; const id = await startEarly(...a); if (id) began.early++; return id; };
hub.dropEarly = (...a) => { began.dropped++; dropEarly(...a); };

const child = spawn(path.join(root, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"), [path.join(here, "voice-call/window.cjs")], { env: { ...process.env, VOICE_CALL: JSON.stringify({ url: base, token, channelId: dm.id, dir, mic: path.resolve(mic), seconds: Number(seconds), do: JSON.parse(process.env.LIVE_DO ?? "[]"), near: Number(process.env.LIVE_NEAR) || 0, opening: process.env.LIVE_OPENING !== "off", ...(process.env.LIVE_VOICE === "openai" ? {} : { listen: LISTEN }) }) }, stdio: ["ignore", "pipe", process.env.LIVE_DEBUG ? "inherit" : "ignore"] });
let micAt = 0, dialled = Date.now();
const voice: number[] = [];
// nothing heard long after the first thing was said: there's no use waiting for the rest
const dead = setInterval(() => { if (micAt && ends[0] && !voice.length && Date.now() - micAt > (Number(ends[0]) + 15) * 1000) { console.log("no answer: stopping"); child.kill(); } }, 500);
readline.createInterface({ input: child.stdout! }).on("line", (l) => {
  let m: any;
  try { m = JSON.parse(l); } catch { return; }
  if (m.type === "calling") dialled = Date.now();
  if (m.type === "mic" && !micAt) { micAt = m.at; console.log(`microphone open ${((micAt - dialled) / 1000).toFixed(1)}s after pressing call`); }
  const t = micAt ? ((m.at ?? Date.now()) - micAt) / 1000 : 0;
  if ((m.type === "voice" && m.on) || m.type === "read-out") voice.push(t);
  console.log(t.toFixed(2).padStart(6), m.type, m.type === "voice" ? (m.on ? "starts" : "stops") : (m.text ?? ""));
});
await new Promise((r) => child.on("exit", r));
clearInterval(dead);
const waits = ends.map(Number).map((end, i, all) => { const first = voice.find((v) => v > end - 0.3 && v < (all[i + 1] ?? Infinity)); console.log(`said until ${end}s → heard ${first === undefined ? "nothing" : `${(first - end).toFixed(2)}s later`}`); return first === undefined ? NaN : first - end; }).filter((w) => !Number.isNaN(w)).sort((a, b) => a - b);
if (waits.length) console.log(`${waits.length} of ${ends.length} answered; middle ${waits[Math.floor(waits.length / 2)].toFixed(2)}s, mean ${(waits.reduce((a, b) => a + b, 0) / waits.length).toFixed(2)}s; started early ${began.early} times, ${began.dropped} in vain`);
// the page is gone without hanging up: the line must close by itself, or it stays open on someone's plan
const left = Date.now();
const open = () => (daemon as unknown as { voices: { size: number } }).voices.size;
while (open() && Date.now() - left < 20_000) await new Promise((r) => setTimeout(r, 200));
console.log(open() ? "THE LINE IS STILL OPEN after the page went away" : `the line closed ${((Date.now() - left) / 1000).toFixed(1)}s after the page went away`);
console.log("\nin the chat:");
for (const m of hub.store.messages(dm.id, { limit: 50 })) console.log(` ${m.author.kind === "agent" ? "Harry" : "Ana"}${m.parts.some((p) => p.type === "status") ? " (voice)" : ""}: ${m.body}`);
for (const r of hub.store.db.prepare("SELECT status, created_at, finished_at, error FROM runs").all() as any[]) console.log(" run", r.status, ((Date.parse(r.finished_at) - Date.parse(r.created_at)) / 1000).toFixed(1) + "s", r.error ?? "");
console.log(log.slice(-12).join("\n"));
await daemon.stop(500);
await app.close();
process.exit(0);
