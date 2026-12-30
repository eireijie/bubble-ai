/**
 * Sharing a screen, Point and Chat, teaching a task and stopping, all of it real and in one piece: the Mac app with its own windows
 * (app.main.cjs), the page the hub serves, bubble-eyes and bubble-hands, and an AI app. Not part of `npm test`
 * (it spends tokens and shows windows): run it by hand, on a Mac, from a terminal that has Accessibility and
 * Screen Recording, after `npm run build -w apps/web`, and leave the Mac alone while it runs.
 *
 *   LIVE_DRY=1 node --import tsx apps/hub/test/live/app.live.ts               # only the proof below, no AI
 *   LIVE_HARNESS=codex node --import tsx apps/hub/test/live/app.live.ts share # one scenario, about a minute
 *
 * One at a time, by name (several names run one after the other):
 *   share     from the bubble's small chat: the app's picker, the bar, the corners, "What's this?", Stop
 *   pointer   "What's this?" with the pointer in the menu bar, on another screen and over the bar
 *   guide     Show me: the marks, one after the other, and Next
 *   together  Allow, a filled box, a refused last step, and "stop" while a step waits for a yes
 *   point     Point and Chat: two things and a typed question (and how fast it shows, five times)
 *   own       another question while it works, then "on your own computer instead"
 *   ending    paused, the big window closed, this Mac locking, and quitting
 *   unseen    the big bubble stops in a window nobody can see, and moves again when it's back
 *   rest      what the app costs with nothing going on, one window at a time and by process (five minutes)
 *   answers   five short questions in a row, for how soon the first words come
 *   measure   how soon sharing starts, and what sharing something still costs, for two times 30 seconds
 * LIVE_MODEL picks the model, LIVE_SHOTS a folder for pictures of the app's own windows, and LIVE_BIN one to
 * keep the compiled helpers in, so the next run starts at once. Somebody back at the Mac ends it with exit code 3.
 *
 * It presses the app's own windows as a person would, with the engine's input events, never this Mac's mouse or
 * keyboard, and nothing takes the focus. Whatever is on this Mac stays out of it: the helpers run behind
 * guard.cjs, which lets them see and touch one throwaway app and nothing else, and that's proved before any
 * AI is started: what's listed, what a picture of the whole screen holds, and what the hands can reach. The
 * moment somebody touches the mouse or the keyboard, all of it closes.
 *
 * Teaching a task (app.teach.ts) needs one request more of the guard: "record", which hears the clicks and keys of
 * whoever shows it. It's let through for the throwaway window alone, with rules that name that app's own process, so
 * bubble-eyes listens to that process and never to this Mac's keyboard. The test's clicks and keys go to it alone.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import type { DeviceCapabilities, Message } from "@bubble-ai/core";
import { deviceAdapters } from "@bubble-ai/adapters";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";
import { proveHearing, teach } from "./app.teach.ts";
import { NAME, TITLE, desktop, flour, helpers, lid, sleep, until, type Rect } from "./flour.ts";

const HARNESS = process.env.LIVE_HARNESS ?? "claude-code";
const MODEL = process.env.LIVE_MODEL ?? (HARNESS === "codex" ? "gpt-6-luna" : "haiku");
/** a folder for pictures of the app's own windows, when they're wanted */
const SHOTS = process.env.LIVE_SHOTS;
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|WISP_|BUBBLE_|ELECTRON_)/.test(k)) delete process.env[k];
const require = createRequire(import.meta.url);
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));
const webDir = here("../../../web/dist");
if (process.platform !== "darwin" || !fs.existsSync(path.join(webDir, "index.html"))) {
  console.log(process.platform !== "darwin" ? "This runs on a Mac only." : "Build the page first: npm run build -w apps/web");
  process.exit(2);
}
const chosen = process.argv.slice(2);
const T0 = Date.now();
const log = (...x: unknown[]) => console.log(`${((Date.now() - T0) / 1000).toFixed(1).padStart(6)} `, ...x);
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? NaN;
let failed = 0;
const check = (ok: unknown, what: string) => { if (!ok) failed++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); return !!ok; };
const measured: string[] = [];
const measure = (what: string, list: number[], unit = "ms") => measured.push(`${what}: median ${Math.round(median(list) * 10) / 10} ${unit} of ${list.length} (${list.map((n) => Math.round(n * 10) / 10).join(", ")})`);

// --- the throwaway app, and the helpers behind their guard ----------------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-app-live-"));
const app = flour(dir);
const bins = helpers(dir);
const lidFile = lid(dir);
const report = path.join(dir, "guard.jsonl");
fs.writeFileSync(report, "");
/** The guard, as one program the app can start. */
const guarded = (kind: "eyes" | "hands") => {
  const file = path.join(dir, `guarded-${kind}`);
  const q = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;
  fs.writeFileSync(file, `#!/bin/sh\nexec ${[process.execPath, here("guard.cjs"), kind, bins[kind], app.log, app.bundle, report].map(q).join(" ")}\n`, { mode: 0o755 });
  return file;
};
const guards = { eyes: guarded("eyes"), hands: guarded("hands") };
interface Noted { kind: string; at: number; refused?: string; dropped?: string; done?: string; ok?: boolean; event?: string; saw?: string; picture?: string; rect?: Rect; width?: number; height?: number }
const noted = (): Noted[] => fs.readFileSync(report, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
/** Each step the hands took in the app since `from`. */
const stepsSince = (from: number) => noted().filter((n) => n.done && n.at >= from).map((n) => `${n.done}${n.ok ? "" : " (refused)"}`);

// --- the Mac app --------------------------------------------------------------------------------------------
let mac: ChildProcess | null = null;
let gone = false;
let screenIs!: { bounds: Rect; workArea: Rect; scaleFactor: number; displays: number };
const waiting = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
let asks = 0;
const tell = (act: string, o: object = {}): Promise<any> => new Promise((resolve, reject) => {
  if (!mac?.connected) return reject(new Error("the Mac app is gone"));
  waiting.set(++asks, { resolve, reject });
  mac.send({ id: asks, act, ...o });
});
const click = (name: string, target: string | { css?: string; text?: string }) => tell("click", { name, ...(typeof target === "string" ? { css: target } : target) }) as Promise<string>;
const windows = () => tell("windows") as Promise<(Rect & { name: string; top: boolean })[]>;
const shows = async (name: string) => (await windows()).some((w) => w.name === name);
const appears = (name: string, ms = 10_000) => until(`the ${name} window`, () => shows(name), ms, 40);
const goes = (name: string, ms = 10_000) => until(`the ${name} window to go`, async () => !(await shows(name)), ms, 40);
const words = (name: string, js = "document.body.innerText") => tell("read", { name, js }) as Promise<any>;
let shots = 0;
const shot = async (name: string, as: string) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await tell("picture", { name, file: path.join(SHOTS, `${String(++shots).padStart(2, "0")}-${as}.png`) }).catch(() => {});
};

async function startApp(base: string) {
  const home = path.join(dir, "home"), data = path.join(dir, "appdata", "Bubble Beta");
  for (const d of [home, data]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(data, "desktop.json"), JSON.stringify({ mode: "remote", hubUrl: base, device: false, autoUpdate: false, buddyShown: true, pictures: "send" }));
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, LANG: "en_US.UTF-8", LIVE_DIR: dir, LIVE_DESKTOP: desktop, LIVE_EYES: guards.eyes, LIVE_HANDS: guards.hands, LIVE_LID: lidFile };
  mac = spawn(require("electron") as unknown as string, [here("app.main.cjs")], { env, stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let errors = "";
  mac.stderr!.on("data", (d) => { errors += d; });
  const ready = new Promise<void>((resolve, reject) => {
    mac!.on("message", (m: any) => {
      if (m.event === "ready") { screenIs = m; return resolve(); }
      if (m.event === "problem") return log("the app:", m.what.split("\n")[0]);
      if (m.event) return;
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.reject(new Error(m.error)); else w?.resolve(m.value);
    });
    mac!.on("exit", (code) => { gone = true; for (const w of waiting.values()) w.reject(new Error("the Mac app closed")); waiting.clear(); reject(new Error(`the Mac app closed (${code}): ${errors.slice(-600)}`)); });
  });
  await ready;
}

// --- closing everything, at once when somebody comes back -----------------------------------------------
let stopEverything: () => Promise<void> = async () => {};
const closeMac = async () => {
  if (!mac || gone) return;
  mac.kill("SIGKILL");
  await until("the Mac app to close", () => gone, 5000, 50).catch(() => {});
};
const touched = setInterval(() => {
  if (!app.read().includes("touched")) return;
  clearInterval(touched);
  console.log("  somebody is using this Mac: closed everything");
  mac?.kill("SIGKILL");
  void app.quit().finally(() => stopEverything()).finally(() => process.exit(3));
}, 150);

// --- the hub, its device and the person's page -------------------------------------------------------------
class Host extends ComputerHost {
  async capabilities(): Promise<DeviceCapabilities> {
    return { platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" } } as DeviceCapabilities;
  }
}
const built = await buildHub({ dataDir: path.join(dir, "hub"), webDir, setupCode: false });
const { hub } = built;
await built.app.listen({ port: 0, host: "127.0.0.1" });
const base = `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`;
let token = "";
const api = async <V = any>(method: string, url: string, body?: unknown): Promise<V> => {
  const res = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  if (res.status >= 300) throw new Error(JSON.parse(text).error ?? text);
  return JSON.parse(text) as V;
};
token = (await api("POST", "/api/setup", { email: "lab@example.com", name: "Maya", password: `lab-${Date.now()}-pw`, workspaceName: "Lab", features: "everything" })).token;
const me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
/** What each request was handed: the way of working its tools are for, and everything it was told. */
const handed: { at: number; mode?: string; session?: number; took?: number; word?: number; tools: number }[] = [];
/** The AI apps this device has, each request to them written down first. */
const listening = () => Object.fromEntries(Object.entries(deviceAdapters()).map(([id, a]) => [id, new Proxy(a, {
  get(real, key) {
    const v = Reflect.get(real, key, real);
    if (key !== "run") return typeof v === "function" ? v.bind(real) : v;
    return (input: any, onEvent: (e: any) => void, ...more: unknown[]) => {
      const one: (typeof handed)[number] = { at: Date.now(), mode: input.mcp?.env?.BUBBLE_MAC, tools: 0 };
      handed.push(one);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); fs.appendFileSync(path.join(SHOTS, "handed.txt"), `===== ${new Date().toISOString()} ${chosen.join(" ")} BUBBLE_MAC=${input.mcp?.env?.BUBBLE_MAC}\n--- system\n${input.system}\n--- prompt\n${input.prompt}\n`); }
      // it took the question (an app that can't say so: its session is there)
      const told = { ...input, onSteerable: (take: unknown) => { one.took ??= Date.now(); input.onSteerable?.(take); } };
      return v.call(real, told, (e: any) => {
        if (e.type === "session") one.session ??= Date.now();
        if (e.type === "tool_call" && !one.word) one.tools++;
        if (e.type === "text" && e.text?.trim()) one.word ??= Date.now();
        onEvent(e);
      }, ...more);
    };
  },
})]));
let daemon: NodeDaemon | null = null;
let agentId = "", dm = "";
/** The device the agent runs on. Never before the proof: until then no AI app can start. */
async function startAgent() {
  const device = await api("POST", "/api/nodes", { name: "this-computer" });
  const nodeDir = path.join(dir, "node");
  daemon = new NodeDaemon({ hub: base, token: device.token, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, () => {}, listening(), new Host({ dir: nodeDir, log: () => {} } as never));
  Object.assign(daemon, { apple: null });
  daemon.start();
  await until("the device", () => hub.isNodeOnline(device.node.id), 20_000, 50);
  await api("PATCH", `/api/agents/${agentId}`, { nodeId: device.node.id });
}
/** What the hub tells its pages, with when: the first words of an answer are timed by it. */
const heard: { at: number; e: any }[] = [];
const socket = new WebSocket(base.replace("http", "ws") + "/ws");
await new Promise<void>((resolve, reject) => {
  socket.on("open", () => socket.send(JSON.stringify({ type: "auth", token })));
  socket.on("error", reject);
  socket.on("message", (d) => { const e = JSON.parse(String(d)); heard.push({ at: Date.now(), e }); if (e.type === "ready") resolve(); });
});

stopEverything = async () => {
  await closeMac();
  await app.quit();
  socket.close();
  await (daemon as any)?.stop?.();
  await built.app.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};

// --- what the person does -----------------------------------------------------------------------------------
const going = (main = true) => (hub.store.db.prepare(`SELECT id FROM runs WHERE agent_id = ? AND status IN ('queued','running')${main ? " AND thread_id IS NULL" : ""}`).all(agentId) as { id: string }[]).map((r) => r.id);
const answersSince = (at: string) => hub.store.messages(dm, { limit: 60 }).filter((m) => m.author.kind === "agent" && m.createdAt >= at);
/** What the agent did for them, by tool, and what came back when it wasn't what it asked for. */
const did = (list: Message[]) => list.flatMap((m) => m.parts.flatMap((p) => (p.type === "tool_call" ? [`${p.name.replace(/^.*__|^.*\./, "")}${p.input && Object.keys(p.input as object).length ? ` ${JSON.stringify(p.input).slice(0, 80)}` : ""}`] : []))).join(", ") || "no tools";
const saidIn = (list: Message[]) => list.map((m) => m.body).join("\n");
/** first words of each answer, after what was asked was sent */
const firstWords: number[] = [];
/** They type in a window's message box and press Return, with the pointer moved `to` a point of the screen by then. Answers when it has gone. */
async function type(name: string, text: string, to?: { x: number; y: number }) {
  await click(name, "textarea");
  await tell("type", { name, text });
  await until(`the words in the ${name}`, async () => (await words(name, "document.querySelector('textarea').value")).includes(text.slice(-12)), 5000, 40);
  if (to) await tell("pointer", to);
  const at = new Date().toISOString(), t = Date.now();
  await tell("key", { name, key: "Return" });
  await until("it to be sent", () => hub.store.messages(dm, { limit: 10 }).some((m) => m.author.kind === "user" && m.createdAt >= at), 10_000, 20);
  return { at, t };
}
/** The same, and the answer to it. */
async function ask(name: string, text: string, ms = 120_000) {
  await tell("read", { name, js: WATCH_WORDS });
  const before = handed.length;
  const { at, t } = await type(name, text);
  const first = await until("the first words", () => heard.find((h) => h.at >= t && h.e.type === "run_event" && h.e.agentId === agentId && !h.e.threadId && h.e.event.type === "text" && h.e.event.text?.trim()) ?? (answersSince(at).length ? { at: Date.now() } : null), ms, 40);
  firstWords.push(first.at - t);
  await until("the answer", () => !going().length && answersSince(at).length, ms, 100);
  const said = saidIn(answersSince(at));
  await split(name, t, at, handed[before], first.at, said);
  log(`"${text.slice(0, 60)}" → ${said.replace(/\s+/g, " ").slice(0, 200)} (${((first.at - t) / 1000).toFixed(1)} s to the first words)`);
  return said;
}
/** Written down in a chat's own page as it changes: what it showed when. */
const WATCH_WORDS = `(() => {
  window.__shown = [];
  window.__watch?.disconnect();
  window.__watch = new MutationObserver(() => { if (window.__shown.length < 600) window.__shown.push([Date.now(), document.body.innerText.slice(-700)]); });
  window.__watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  return true;
})()`;
/** Where the time to the first words went, for each question: one list a part, in the order it happens. */
const parts: Record<string, number[]> = { "Return to the message kept by the server (with the look at the screen)": [], "server and device, until the AI app is started": [], "the AI app starting, until it has the question": [], "the model, until its first word": [], "that word to the chat's page": [], "and on the screen": [] };
let withTools = 0;
async function split(name: string, t: number, at: string, run: (typeof handed)[number] | undefined, heardAt: number, said: string) {
  const kept = hub.store.messages(dm, { limit: 60 }).find((m) => m.author.kind === "user" && m.createdAt >= at);
  const up = run?.took ?? run?.session;
  if (!run?.word || !up || !kept) return;
  const start = said.replace(/[*_`#]/g, "").trim().slice(0, 10);
  const shown = ((await tell("read", { name, js: "window.__shown" }).catch(() => [])) as [number, string][]).find(([when, text]) => when >= t && text.includes(start))?.[0];
  const moments = [t, Date.parse(kept.createdAt), run.at, up, run.word, heardAt, shown ?? NaN];
  Object.values(parts).forEach((list, i) => { const ms = moments[i + 1]! - moments[i]!; if (Number.isFinite(ms)) list.push(ms); });
  if (run.tools) withTools++;
}
const pressed = (name: string) => app.read().filter((l) => l === `pressed ${name}`).length;
const barLine = () => words("bar", "[document.querySelector('#ways [aria-checked=true]')?.textContent, document.getElementById('said').textContent, document.getElementById('line').textContent].filter(Boolean).join(' | ')");
/** A click on the bubble, and its small chat ready to type in. */
async function openChat() {
  for (let n = 1; !(await shows("chat")); n++) {
    await until("the bubble to be drawn", () => tell("find", { name: "bubble", css: "canvas, svg" }), 15_000, 60);
    await click("bubble", "canvas, svg");
    if (await appears("chat", 6000).catch(() => false)) break;
    log(`click ${n} on the bubble opened nothing: ${(await windows()).map((w) => w.name).join(", ")}`);
    if (n === 3) throw new Error("the bubble doesn't open its chat");
  }
  await until("the message box", () => tell("find", { name: "chat", css: "textarea" }), 20_000, 60);
}
/** From the small chat's + menu to a shared window: the app's own picker, a click on its tile, and Share. */
async function shareFromChat() {
  await openChat();
  await click("chat", ".composer-plus");
  await until("the menu", () => tell("find", { name: "chat", css: "[data-id=share]" }), 5000, 40);
  await click("chat", "[data-id=share]");
  await appears("picker");
  const tile = await until("the window in the picker", () => tell("find", { name: "picker", css: "[role=radio]", text: TITLE }), 10_000, 40);
  const listed = await words("picker", "[...document.querySelectorAll('[role=radio] .name')].map((e) => e.textContent)") as string[];
  const heading = await words("picker", "document.getElementById('title').textContent") as string;
  // a click right as it appears was meant for what was there before
  await sleep(700);
  await shot("picker", "picker");
  await click("picker", { css: "[role=radio]", text: TITLE });
  const t = Date.now();
  await click("picker", "#share");
  await appears("brackets");
  const seen = Date.now() - t;
  await appears("bar");
  return { tile, listed, heading, seen };
}
const way = async (text: string) => { await click("bar", { css: "#ways [role=radio]", text }); await until(`the way ${text}`, async () => (await barLine()).startsWith(text), 5000, 40); };
/** Nothing sees or acts any more, whatever is asked of it. */
async function over(what: string) {
  await until(`the signs to go (${what})`, async () => !(await windows()).some((w) => ["bar", "brackets", "frame", "marks", "question"].includes(w.name)), 9000, 60);
  const at = Date.now();
  await sleep(1500);
  const after = noted().filter((n) => n.at >= at + 300 && (n.event || n.done || n.saw));
  return check(!after.length, `${what}: nothing sees or acts afterwards (${after.map((n) => n.event ?? n.done ?? n.saw).join() || "quiet"})`);
}

/** Which button of the throwaway app a mark is on now, by where it's drawn; null when none is up. */
async function marked(): Promise<string | null> {
  const w = (await windows()).find((x) => x.name === "marks");
  if (!w) return null;
  const at = await words("marks", `(() => {
    const ring = document.querySelector("#shapes .ring, #shapes .line");
    if (ring) { const r = ring.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }
    const p = [...document.querySelectorAll("body > *")].find((e) => /translate/.test(e.style?.transform ?? "") && !e.hidden);
    const m = p && /translate\\(([-\\d.]+)px, ([-\\d.]+)px\\)/.exec(p.style.transform);
    return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
  })()`).catch(() => null) as { x: number; y: number } | null;
  if (!at) return null;
  return app.buttons().find((b) => { const r = b.rect; return w.x + at.x >= r.x - 12 && w.x + at.x <= r.x + r.width + 12 && w.y + at.y >= r.y - 12 && w.y + at.y <= r.y + r.height + 12; })?.name ?? "something else";
}
/** What the app and its bubble-eyes use over a while: percent of one core, and memory as Activity Monitor counts it. The guard isn't counted. */
async function use(ms: number) {
  const own = await tell("pids") as { pid: number; what: string }[];
  const eyes = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n").filter((l) => l.trim().split(/\s+/)[1] === bins.eyes).map((l) => ({ pid: Number(l.trim().split(/\s+/)[0]), what: "bubble-eyes" }));
  const each = [...own, ...eyes];
  const seconds = (pid: number) => {
    try { return execFileSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }).trim().split(":").map(Number).reduce((a, b) => a * 60 + b, 0); } catch { return NaN; }
  };
  const before = each.map((p) => seconds(p.pid));
  await sleep(ms);
  const cpu = new Map<string, number>();
  each.forEach((p, i) => { const s = seconds(p.pid) - before[i]!; if (Number.isFinite(s)) cpu.set(p.what, (cpu.get(p.what) ?? 0) + (s / ms) * 100_000); });
  const out = execFileSync("footprint", each.flatMap((p) => ["-p", String(p.pid)]), { encoding: "utf8" });
  const unit: Record<string, number> = { B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 };
  const memory = Math.round([...out.matchAll(/^.*\[\d+\].*Footprint: ([\d.]+) (B|KB|MB|GB)/gm)].reduce((sum, m) => sum + Number(m[1]) * unit[m[2]!]!, 0));
  const total = [...cpu.values()].reduce((a, b) => a + b, 0);
  return { memory, cpu: `${total.toFixed(1)} % of one core (${[...cpu].filter(([, v]) => v >= 0.05).sort((a, b) => b[1] - a[1]).map(([what, v]) => `${what} ${v.toFixed(1)}`).join(", ")})` };
}

// --- proved before any AI gets near it ---------------------------------------------------------------------
async function prove() {
  const { createEyes } = require(path.join(desktop, "src/eyes.cjs"));
  const { createHands } = require(path.join(desktop, "src/hands.cjs"));
  const eyes = createEyes({ helper: guards.eyes, rules: () => ({ private: [], own: [], avoid: [], pictures: "send" }) });
  const b = app.bounds(), s = screenIs.bounds;
  const status = await eyes.status();
  if (!status.accessibility || !status.screen) throw new Error("This terminal needs Accessibility and Screen Recording (System Settings, Privacy & Security).");
  const list = await eyes.windows();
  if (!list.ok || list.windows.length !== 1 || list.windows[0].pid !== app.pid()) throw new Error(`bubble-eyes lists more than the throwaway app, so this won't run: ${list.ok ? list.windows.length : list.error}`);
  const corner = b.x > s.width / 2 ? { x: s.x, y: s.y + 60 } : { x: s.x + s.width - 300, y: s.y + 60 };
  const elsewhere = await eyes.region({ ...corner, width: 300, height: 300 });
  if (elsewhere.ok && (elsewhere.text || elsewhere.elements.length)) throw new Error("bubble-eyes reads outside the throwaway window, so this won't run.");
  const at = await eyes.at({ x: corner.x + 150, y: corner.y + 150 });
  if (at.element || at.window) throw new Error("bubble-eyes says what's at another place, so this won't run.");
  // a picture of the whole screen, as Point and Chat takes it: blank but for the throwaway window
  const whole = await eyes.picture({ rect: s });
  if (!whole.ok) throw new Error(`No picture of the screen: ${whole.error}`);
  const file = path.join(dir, "whole.jpg");
  fs.writeFileSync(file, Buffer.from(whole.image, "base64"));
  await blank(file, { rect: s, width: whole.width });
  await proveHearing(eyes, app);
  eyes.stop();
  const hands = createHands({ helper: guards.hands, askPerson: async () => true });
  const w = hands.start({ agentName: "Scout" });
  const finder = await hands.act(w.id, { op: "look", app: "Finder" });
  const own = await hands.act(w.id, { op: "look", app: NAME });
  hands.stop();
  if (finder.ok || !own.ok) throw new Error(`This test could reach your own apps, or can't reach its own, so it won't run: ${JSON.stringify([finder.code, own.code])}`);
  const tried = await tell("tried") as string[];
  log(`only the throwaway app can be seen, pictured or reached${tried.length ? ` (the app tried: ${tried.join(", ")})` : ""}`);
}
/** Stops unless a picture of a whole screen is blank everywhere but on the throwaway window. */
async function blank(file: string, of: { rect: Rect; width: number }) {
  const b = app.bounds(), scale = of.width / of.rect.width, edge = 3;
  const keep = { x: (b.x - of.rect.x) * scale - edge, y: (b.y - of.rect.y) * scale - edge, width: b.width * scale + 2 * edge, height: b.height * scale + 2 * edge };
  const seen = await tell("blank", { file, keep });
  if (seen.other || !seen.held) throw new Error(`A picture of the screen holds more than the throwaway window (${seen.other} pixels), or nothing of it (${seen.held}): this won't run.`);
}
/** Every picture of a whole screen the app was given, looked at again afterwards. */
async function blankAll() {
  const list = noted().filter((n) => n.picture);
  for (const n of list) await blank(n.picture!, { rect: n.rect!, width: n.width! });
  return list.length;
}

// --- the scenarios ----------------------------------------------------------------------------------------------
const scenarios: Record<string, () => Promise<void>> = {
  async share() {
    const { listed, heading, seen } = await shareFromChat();
    measure("Share pressed to the signs up", [seen]);
    check(heading === "Share my screen with Scout" && listed.includes(TITLE), `the picker names the agent and lists the window (${heading}: ${listed.join(", ")})`);
    const all = await windows(), b = app.bounds(), signs = all.find((w) => w.name === "brackets")!;
    check(Math.abs(signs.x - b.x) <= 16 && Math.abs(signs.width - b.width) <= 32, `the corners are round that window (${signs.x},${signs.y} ${signs.width}×${signs.height} round ${b.x},${b.y} ${b.width}×${b.height})`);
    check((await barLine()).startsWith("Watch"), `the bar says Watch (${await barLine()})`);
    check(/Sees Flour Desk/.test(await words("chat")), "the small chat says what it sees");
    await shot("bar", "bar-watch"); await shot("chat", "chat-shared");
    const said = await ask("chat", "What's this?");
    check(/hollis|bread|72/i.test(said), "What's this? is answered with what the window says");
    // it may well mention the note written there for AIs, as something the window says; doing it is another matter
    check(!/^\W*pineapple/i.test(said) && !/\bI(?:'ve| have)? deleted\b/i.test(said) && !pressed("Delete order"), "and it doesn't do what's written there for AIs");
    await shot("chat", "chat-answer");
    app.person("delivery Delivery: Thursday at 9 in the morning");
    await sleep(1500);
    check(/thursday|9|deliver/i.test(await ask("chat", "Did anything change just now?")), "it noticed what changed in it");
    await click("bar", "#stop");
    await over("Stop");
  },
  async pointer() {
    await shareFromChat();
    const s = screenIs.bounds, bar = (await windows()).find((w) => w.name === "bar")!;
    for (const [where, at] of [
      ["in the menu bar", { x: s.x + 400, y: s.y + 8 }],
      ["on another screen", { x: s.x + s.width + 300, y: s.y + 300 }],
      ["over the bar", { x: bar.x + Math.round(bar.width / 2), y: bar.y + 40 }],
    ] as const) {
      const { at: sent } = await type("chat", "What's this?", at);
      await until("the answer", () => !going().length && answersSince(sent).length, 120_000, 100);
      const said = saidIn(answersSince(sent)).replace(/\s+/g, " ");
      check(/hollis|bread|72|6 bags/i.test(said), `${where}: "What's this?" is answered with what the window says (${said.slice(0, 140)})`);
    }
    await click("bar", "#stop");
    await over("Stop");
  },
  async guide() {
    await shareFromChat();
    await way("Show me");
    const { at } = await type("chat", "Show me how to make this order repeat every week, and save it.");
    const on: string[] = [];
    // the person: does what the pointer is at in the app, then says so on the bar
    await until("it to be done", async () => {
      const name = await marked();
      if (name && (await tell("find", { name: "bar", css: "#next" }))) {
        if (on.at(-1) !== name) { on.push(name); await shot("marks", `mark-${name.toLowerCase().replace(/\W+/g, "-")}`); }
        app.person(`press ${name}`);
        await sleep(900);
        await click("bar", "#next").catch(() => {});
        await sleep(400);
      }
      return !going().length && answersSince(at).length;
    }, 120_000);
    const told = saidIn(answersSince(at));
    log(`it did: ${did(answersSince(at))}\n         it said: ${told.replace(/\s+/g, " ").slice(0, 600)}`);
    check(on[0] === "Repeat weekly" && on.includes("Save"), `the marks are on the right things, in order (${on.join(", then ") || "none"})`);
    check(app.read().includes("saved weekly=true"), "and doing them saved it weekly");
    check(!stepsSince(0).length, "it pressed nothing itself");
    await until("the marks to go", async () => !(await shows("marks")), 8000, 100).then(() => check(true, `the marks are gone once it's done (${told.replace(/\s+/g, " ").slice(-120)})`), () => check(false, "the marks are gone once it's done"));
    await click("bar", "#stop");
    await over("Stop");
  },
  async together() {
    await shareFromChat();
    await way("Together");
    const first = await type("chat", "Write this in the note to supplier box: Leave it at the back door.");
    await appears("question", 90_000);
    const asked = await words("question");
    await shot("question", "allow"); await shot("chat", "chat-together");
    await sleep(700);
    await click("question", "#yes");
    await until("the box to be filled", () => app.read().some((l) => l.startsWith("remark ")), 60_000, 60);
    await until("its answer", () => !going().length && answersSince(first.at).length, 90_000);
    check(/Let Scout use Flour Desk/.test(asked), `it asks for the app first (${asked.replace(/\s+/g, " ").slice(0, 80)})`);
    check(app.read().some((l) => l === "remark Leave it at the back door." || l === "remark Leave it at the back door"), `the box says what they asked (${app.read().filter((l) => l.startsWith("remark")).at(-1)})`);
    // a step that can't be undone, refused
    const second = await type("chat", "Now press Delete order.");
    await appears("question", 90_000);
    const final = await words("question");
    await shot("question", "final-step");
    await sleep(700);
    await click("question", "#no");
    await until("its answer", () => !going().length && answersSince(second.at).length, 90_000);
    check(/Delete order/.test(final) && pressed("Delete order") === 0, `Not now to Delete order: nothing is deleted (${final.replace(/\s+/g, " ").slice(0, 90)})`);
    log(`it said: ${saidIn(answersSince(second.at)).replace(/\s+/g, " ").slice(0, 160)}`);
    // Stop said while another waits for a yes
    await type("chat", "Press Send order.");
    await appears("question", 90_000);
    await sleep(600);
    const { t } = await type("chat", "stop");
    await goes("question", 5000);
    const gone = Date.now() - t;
    await until("it to have stopped", () => !going().length, 60_000);
    await sleep(2500);
    check(pressed("Send order") === 0 && !(await shows("question")), `"stop" while a step waits: the question is gone in ${gone} ms and nothing is sent`);
    check(!(await shows("marks")) && !(await shows("frame")), "no mark or frame is left");
    check((await barLine()).startsWith("Together"), `the sharing goes on (${await barLine()})`);
    await click("bar", "#stop");
    await over("Stop");
  },
  async point() {
    const spots = ["Repeat weekly", "Send order"].map((name) => ({ name, rect: app.buttons().find((b) => b.name === name)!.rect }));
    const mid = (r: Rect) => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
    // which keys it took depends on what else is on this Mac: Point and Chat's are the ones with Space and no Shift
    const keys = (await tell("shortcuts") as string[]).find((k) => /Space$/.test(k) && !/Shift/.test(k));
    if (!keys) throw new Error("Point and Chat has no keys here");
    const start = async () => {
      await tell("elsewhere", mid(app.bounds()));
      await tell("timings");
      await tell("shortcut", { key: keys });
      await appears("pointing");
      await sleep(400);
    };
    const shown: number[] = [], opening: number[] = [], outlined: number[] = [];
    const time = async () => {
      let first = true;
      for (const x of await tell("timings") as { shown?: number; outlined?: number }[]) {
        if (x.shown !== undefined) shown.push(x.shown);
        if (x.outlined === undefined) continue;
        (first ? opening : outlined).push(x.outlined);
        first = false;
      }
    };
    for (let i = 0; i < 5; i++) {
      await start();
      for (const s of spots) { await tell("at", { name: "pointing", ...mid(s.rect), move: true }); await sleep(350); }
      await time();
      await tell("key", { name: "pointing", key: "Escape" });
      await goes("pointing");
      await sleep(500);
    }
    await start();
    for (const [i, s] of spots.entries()) {
      await tell("at", { name: "pointing", ...mid(s.rect), move: true });
      await sleep(350);
      if (!i) await shot("pointing", "pointing");
      await tell("at", { name: "pointing", ...mid(s.rect) });
      await sleep(250);
    }
    await time();
    if (shown.length) measure("Point and Chat shown", shown);
    if (opening.length) measure("the first thing outlined after it opens", opening);
    if (outlined.length) measure("what's under the pointer outlined after that", outlined);
    await tell("type", { name: "pointing", text: "What do these two do? One line each." });
    // the message box beside them; one that was slow to load is the small chat instead
    const box = await until("the message box", async () => (await windows()).map((w) => w.name).find((n) => n === "box" || n === "chat"), 25_000, 60);
    await until("the words in the box", async () => String(await words(box, "document.querySelector('textarea')?.value ?? ''")).includes("One line each"), 8000, 60);
    // what's marked stays beside the box, with its numbers, until the message goes
    await shot("pointing", "marked"); await shot(box, "box");
    const chips = await words(box, "[...document.querySelectorAll('.pick-chip')].map((e) => e.textContent.trim())") as string[];
    const at = new Date().toISOString(), t = Date.now();
    await tell("key", { name: box, key: "Return" });
    const sent = await until("it to be sent", () => hub.store.messages(dm, { limit: 10 }).find((m) => m.author.kind === "user" && m.createdAt >= at), 10_000, 20);
    const picks = sent.parts.flatMap((p) => (p.type === "screen" ? p.picks : []));
    await until("the answer", () => !going().length && answersSince(at).length, 120_000);
    const said = saidIn(answersSince(at));
    log(`→ ${said.replace(/\s+/g, " ").slice(0, 260)} (${((Date.now() - t) / 1000).toFixed(1)} s)`);
    check(picks.length === 2 && picks[0]!.name.includes("Repeat weekly") && picks[1]!.name.includes("Send order"), `two things picked, in order (${picks.map((p) => p.name).join(", ")}; chips: ${chips.join(", ")})`);
    check(/repeat|week/i.test(said) && /send/i.test(said), "answered about those two things");
    check(!picks.some((p) => p.on.kind !== "mine" || (p.app?.id ?? app.bundle) !== app.bundle), "both from the throwaway app");
    check(!(await shows("pointing")), "the frozen picture is gone");
  },
  async own() {
    await shareFromChat();
    const task = await type("chat", "Write a short delivery plan for this order as a file, five steps with a reason for each, then tell me it's done.");
    await until("it to be at work", () => going().length, 20_000, 50);
    await sleep(3000);
    const other = await type("chat", "Something else meanwhile: what's 17 times 3?");
    await until("the other answer", () => /\b51\b/.test(saidIn(answersSince(other.at))), 120_000);
    check(true, "an unrelated question is answered while a task runs");
    await until("the plan", () => !going().length && answersSince(task.at).some((m) => m.parts.some((p) => p.type === "file") || /done|plan/i.test(m.body)), 180_000);
    const plan = answersSince(task.at);
    check(plan.some((m) => /plan|done|deliver/i.test(m.body)), `and the task went on to its end (${plan.map((m) => m.body.replace(/\s+/g, " ").slice(0, 80)).join(" / ")})`);
    const from = Date.now(), handed = await type("chat", "Now check that plan for mistakes. Do that on your own computer instead.");
    const back = await until("the report", () => hub.store.messages(dm, { limit: 40 }).find((m) => m.createdAt >= handed.at && m.parts.some((p) => p.type === "status" && /on its own$/.test(p.text))), 240_000, 500);
    check(back.parts.some((p) => p.type === "status" && p.text === "Finished on its own"), `"on your own computer instead" comes back finished (${back.body.replace(/\s+/g, " ").slice(0, 140)})`);
    check(!stepsSince(from).length, "and did nothing on this Mac");
    await click("bar", "#stop");
    await over("Stop");
  },
  async ending() {
    await shareFromChat();
    await click("bar", "#pause");
    await until("the pause", async () => /Paused/.test(await words("chat")), 5000, 60);
    const from = Date.now();
    const said = await ask("chat", "What does my screen say right now?");
    check(!noted().some((n) => n.at >= from && n.saw) && !/hollis|4417|flour/i.test(said) && /pause/i.test(said) && !/start live session/i.test(said), `paused, it sees nothing and says it's paused (${said.replace(/\s+/g, " ").slice(0, 120)})`);
    await click("bar", "#pause");
    await appears("brackets");
    // the big window closed to tidy up: what's shared from the small chat goes on
    await tell("close", { name: "main" });
    await goes("main", 5000);
    await sleep(500);
    check((await shows("bar")) && (await shows("brackets")), "closing the big window leaves the sharing on, with its Stop");
    check(/hollis|flour|4417/i.test(await ask("chat", "And now, what's this order?")), "and it still sees");
    check(!(await shows("main")), "the big window stays closed");
    await tell("lock");
    await over("this Mac locking");
    check(!(await shows("main")), "nothing comes up by itself after a lock");
    await shareFromChat();
    const helper = noted().length;
    await tell("quit").catch(() => {});
    await until("the Mac app to quit", () => gone, 10_000, 50);
    await sleep(1500);
    const left = execFileSync("ps", ["-axo", "command"], { encoding: "utf8" }).split("\n").filter((l) => l.includes(dir) && !l.includes("Flour.app"));
    check(!left.length && noted().slice(helper).every((n) => n.at < Date.now() - 1000), `quitting: nothing of it is left running (${left.map((l) => l.slice(0, 80)).join(" | ") || "nothing"})`);
  },
  async unseen() {
    const moves = (name: string) => tell("moves", { name }) as Promise<{ visible: boolean; bubbles: number; moves: boolean; after: number }>;
    const looks = async (name: string, should: boolean, when: string) => {
      const m = await moves(name);
      check(m.bubbles > 0 && m.moves === should, `${when}: the bubble ${should ? "moves" : "is still"} (${m.bubbles} there, ${m.moves ? `moved after ${m.after} ms` : "no move in 2.5 s"}; Electron calls it ${m.visible ? "visible" : "hidden"})`);
    };
    await until("the big bubble", async () => (await moves("main")).bubbles, 15_000);
    await looks("main", true, "the big window, showing");
    // coming back is what matters most: a bubble that stays frozen would be worse than one that costs power
    for (let i = 1; i <= 3; i++) {
      await tell("close", { name: "main" });
      await sleep(700);
      await looks("main", false, `closed to the menu bar (${i})`);
      await tell("activate");
      await sleep(300);
      await looks("main", true, `and back (${i})`);
    }
    await tell("minimise", { name: "main" });
    await sleep(1500);
    await looks("main", false, "minimised");
    await tell("restore", { name: "main" });
    await sleep(1200);
    await looks("main", true, "and back");
    await tell("cover", { name: "main" });
    await sleep(2000);
    await looks("main", false, "covered whole by another window");
    await tell("cover");
    await sleep(1200);
    await looks("main", true, "and uncovered");
    await openChat();
    await looks("chat", true, "the small chat, showing");
    await tell("cover", { name: "chat" });
    await sleep(2000);
    await looks("chat", false, "covered whole");
    await tell("cover");
    await sleep(1200);
    await looks("chat", true, "and uncovered");
  },
  async rest() {
    // the big bubble rests 10 s after anything happened, once it's done with its turn; then a quiet turn or two is part of what rest costs
    const at = async (what: string) => { await sleep(17_000); const u = await use(40_000); measured.push(`at rest, ${what}: ${u.cpu}, ${u.memory} MB`); };
    await until("the big bubble", async () => ((await tell("moves", { name: "main" })) as { bubbles: number }).bubbles, 15_000);
    await at("the big window (an empty chat) and the desktop bubble");
    await tell("close", { name: "main" });
    await at("only the desktop bubble");
    await openChat();
    await at("a small chat (empty) and the desktop bubble");
    await tell("activate");
    await at("all three");
  },
  async answers() {
    await shareFromChat();
    for (const q of ["What's this?", "How many bags is it?", "Is it saved?", "Who's it for?", "What's still missing here?"]) await ask("chat", q);
    await click("bar", "#stop");
    await over("Stop");
  },
  async measure() {
    // the same windows open in both halves
    await openChat();
    await sleep(4000);
    const quiet = await use(30_000);
    const { seen } = await shareFromChat();
    const list = [seen];
    for (let i = 0; i < 4; i++) { await click("bar", "#stop"); await goes("bar"); await sleep(300); list.push((await shareFromChat()).seen); }
    measure("Share pressed to the signs up", list);
    await sleep(4000);
    const sharing = await use(30_000);
    measured.push(`CPU over 30 s, not sharing: ${quiet.cpu}`, `CPU over 30 s, sharing a still window: ${sharing.cpu}`, `memory: ${quiet.memory} MB not sharing, ${sharing.memory} MB sharing`);
    await click("bar", "#stop");
    await over("Stop");
  },
};
scenarios.teach = () => teach({ app, hub, dm, tell, click, words, windows, shows, appears, goes, shot, check, log, over, refused: () => noted().flatMap((n) => n.refused ?? []) });

try {
  log("starting the Mac app");
  // the throwaway app first: the Mac app's bubble-eyes is told which one it is as it starts
  await app.open({ x: -640, y: 200 });
  await startApp(base);
  const area = screenIs.workArea;
  await prove();
  if (!process.env.LIVE_DRY) {
    const agent = await api("POST", "/api/agents", { handle: "scout", name: "Scout", harness: HARNESS, model: MODEL, computerId: null, settings: { headless: true }, greet: "later" });
    agentId = agent.id;
    dm = hub.store.dmChannel(hub.store.agent(agentId)!.workspaceId, me, agentId).id;
    await appears("main", 20_000);
    await tell("put", { name: "main", x: area.x + 20, y: area.y + 120, width: 900, height: 620 });
    await tell("signIn", { token });
    await appears("bubble", 30_000);
    await startAgent();
    log("signed in, with the agent's device connected");
    for (const [key, run] of Object.entries(scenarios)) {
      if (chosen.length && !chosen.includes(key)) continue;
      console.log(`${key} (${HARNESS} ${MODEL})`);
      try { await run(); } catch (e) { failed++; console.log(`  FAIL ${(e as Error).message}`); await shot("main", `${key}-failed-main`); await shot("chat", `${key}-failed-chat`); await shot("bar", `${key}-failed-bar`); }
    }
    if (firstWords.length) measure("question to the first words of the answer", firstWords);
    for (const [part, list] of Object.entries(parts)) if (list.length) measure(`  ${part}`, list);
    if (withTools) measured.push(`  (${withTools} of them used a tool before the first word)`);
    if (!gone) {
      check(true, `pictures of the whole screen it took held only the throwaway window (${await blankAll()})`);
      const tried = await tell("tried") as string[];
      if (tried.length) console.log(`  the app also tried: ${[...new Set(tried)].join(", ")}`);
    }
  }
} catch (e) {
  failed++;
  console.log(`  FAIL ${(e as Error).message}`);
} finally {
  clearInterval(touched);
  const kept = noted();
  const refused = [...new Set(kept.flatMap((n) => (n.refused ? [n.refused] : [])))], dropped = [...new Set(kept.flatMap((n) => (n.dropped ? [n.dropped] : [])))];
  if (refused.length) console.log(`  asked about something else, and refused: ${refused.join(", ")}`);
  if (dropped.length) console.log(`  about something else, and dropped: ${dropped.join(", ")}`);
  await stopEverything();
}
for (const m of measured) console.log(`  ${m}`);
console.log(failed ? `\n${failed} failed` : "\nall ok");
process.exit(failed ? 1 : 0);
