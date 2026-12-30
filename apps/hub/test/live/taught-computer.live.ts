/**
 * Showing a task on an agent's computer and having a real agent do it there: a throwaway hub, device and
 * small Linux computer. A made-up till's page is opened on it, a task is shown with the page's own
 * recorder (teachRecorder, what the teach bar uses), the agent writes it up, and then does it.
 * Not part of `npm test` (it spends tokens and needs Docker or Apple's container): run it by hand.
 *
 *   npx tsx apps/hub/test/live/taught-computer.live.ts            # Codex on its small model
 *
 * It uses the computer image that's already here and stops when there is none. The computer it makes is
 * its own ("bubbletest-…") and is deleted at the end; no other is ever named.
 */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { RELEASE_CHANNEL, type DeviceCapabilities, type FocusedBox, type PageElement, type TaughtTaskView } from "@bubble-ai/core";
import { deviceAdapters } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { fromComputer } from "../../../web/src/taught/fromComputer.ts";
import { stepWords } from "../../../web/src/taught/stepWords.ts";
import { teachRecorder } from "../../../web/src/views/teachRecorder.ts";
import { buildHub } from "../../src/app.ts";

for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|WISP_|BUBBLE_)/.test(k)) delete process.env[k];
process.env.BUBBLE_TAILSCALE = "/nonexistent";
Object.assign(RELEASE_CHANNEL, { vm: "bubbletest" });
const harness = process.argv[2] ?? "codex";
const model = process.env.LIVE_MODEL ?? { codex: "gpt-6-luna", "claude-code": "haiku" }[harness];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The device can run a computer; its own screen and windows are off. */
class Host extends ComputerHost {
  async capabilities(): Promise<DeviceCapabilities> {
    const real = await super.capabilities();
    return { ...real, screen: { ok: false, off: true, detail: "off" }, window: { ok: false, detail: "off in this test" } };
  }
}

const SECRET = "made-up-pin-77Q";
/** A made-up till: months, places, and a total that only shows with a PIN in its box and the right ones picked. */
const TILL = `<!doctype html><meta charset=utf-8><title>Maple Street till</title>
<style>body{margin:0;font:22px sans-serif;background:#fff}button,input{font:22px sans-serif;height:56px;width:230px;margin:10px;box-sizing:border-box}h1{margin:16px 10px;font-size:26px}#total{margin:16px 10px;font-weight:700}.on{background:#2f6e58;color:#fff}</style>
<h1>Monthly sales</h1>
<label>Till PIN <input id=pin type=password aria-label="Till PIN"></label><br>
<button data-m=September>September</button><button data-m=October>October</button><button data-m=November>November</button><br>
<button data-p="Harbour Road">Harbour Road</button><button data-p="Maple Street">Maple Street</button><br>
<button id=show>Show total</button><div id=total></div>
<script>const T={"November Maple Street":"52,900","October Maple Street":"50,740","September Maple Street":"48,310"};let m="",p="";
onpageshow=()=>{document.getElementById("pin").value=""};
document.querySelectorAll("[data-m]").forEach(b=>b.onclick=()=>{m=b.dataset.m;document.querySelectorAll("[data-m]").forEach(x=>x.className=x===b?"on":"")});
document.querySelectorAll("[data-p]").forEach(b=>b.onclick=()=>{p=b.dataset.p;document.querySelectorAll("[data-p]").forEach(x=>x.className=x===b?"on":"")});
document.getElementById("show").onclick=()=>{document.getElementById("total").textContent=document.getElementById("pin").value?"Total: "+(T[m+" "+p]||"pick a month and a place"):"Enter the till PIN first"}</script>`;
/** served on the computer itself: only a web address is kept with a step */
const PAGE = "http://localhost:8099/till.html";

let wrong = 0;
const check = (what: string, ok: unknown, more = "") => {
  if (!ok) wrong++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && more ? `: ${more}` : ""}`);
};

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-taught-pc-"));
const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
await app.listen({ port: 0, host: "127.0.0.1" });
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
const setup = await (await fetch(`${url}/api/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "lab@example.com", name: "Rosa", password: `lab-${Date.now()}-pw`, workspaceName: "Lab", features: "everything" }) })).json();
const rosa = new WispClient({ url, token: setup.token });
const { node, token } = await rosa.request("POST", "/api/nodes", { name: "this-computer" });
const nodeDir = path.join(dir, "node");
const daemon = new NodeDaemon({ hub: url, token, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, () => {}, deviceAdapters(), new Host({ dir: nodeDir, log: () => {} }));
Object.assign(daemon, { apple: null });
daemon.start();

let pc: string | null = null;
const act = <T,>(action: object) => rosa.request<T>("POST", `/api/computers/${pc}/act`, { action });
const until = async <T,>(what: string, fn: () => Promise<T | false | null | undefined>, ms = 10 * 60_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(700)) {
    const v = await fn().catch(() => null);
    if (v) return v;
  }
  throw new Error(`gave up waiting for ${what}`);
};
const settled = (id: string, done: (t: TaughtTaskView) => boolean, what: string) => until(what, async () => { const t = await rosa.taughtTask(id); return done(t) && t; });
const said = (channelId: string, threadId: string | null) => hub.store.messages(channelId, { threadId, limit: 50 }).filter((m) => m.author.kind === "agent").map((m) => m.body);

async function main() {
  await until("the device", async () => (await rosa.request("GET", "/api/nodes")).find((n: { id: string; online: boolean; capabilities?: DeviceCapabilities }) => n.id === node.id && n.online && n.capabilities), 60_000);
  const caps = (await rosa.request("GET", "/api/nodes")).find((n: { id: string }) => n.id === node.id).capabilities as DeviceCapabilities;
  if (!caps.vm.ok) throw new Error(`no computer can run here: ${caps.vm.detail}`);

  let at = Date.now();
  const made = await rosa.request("POST", "/api/computers", { kind: "vm", nodeId: node.id, name: "Till test", cpus: 1, memoryGb: 2, resolution: "1280x800" });
  pc = made.id;
  const agent = await rosa.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness, model, nodeId: node.id, computerId: pc, settings: { headless: true }, greet: "later" });
  await act({ action: "start" }).catch(() => {});
  await until("the computer", async () => (await rosa.request("GET", "/api/computers")).find((c: { id: string; status: string }) => c.id === pc && c.status === "ready"), 5 * 60_000);
  console.log(`a small computer in ${Math.round((Date.now() - at) / 1000)} s`);

  // --- a person shows the task: their clicks and keys go to the computer, and the page's recorder hears them ---
  await rosa.request("POST", `/api/computers/${pc}/control`, { take: true });
  await act({ action: "run", command: `mkdir -p /home/wisp/till && cat > /home/wisp/till/till.html <<'EOT'\n${TILL}\nEOT\ncd /home/wisp/till && (setsid python3 -m http.server 8099 --bind 127.0.0.1 >/dev/null 2>&1 &) && sleep 1` });
  await act({ action: "open", target: PAGE });
  const at_ = (x: number, y: number) => act<{ element: PageElement | null }>({ action: "inspect", x, y }).then((a) => a.element);
  const shot = () => act<{ image?: string; width?: number; height?: number }>({ action: "screenshot" });
  // where each thing is, by looking for it the way a person would
  const wanted = ["Till PIN", "November", "Maple Street", "Show total"];
  const places = new Map<string, { x: number; y: number }>();
  const look = async () => {
    for (let y = 100; y < 700; y += 28) for (const x of [150, 230, 380, 620]) {
      const e = await at_(x, y).catch(() => null);
      const name = e?.name.trim() ?? "";
      if (wanted.includes(name) && !places.has(name)) places.set(name, { x, y });
    }
    return places.size === wanted.length;
  };
  const found = await until("the page", look, 90_000).catch(() => false);
  check("the four things are on its screen", found, [...places.keys()].join() || "nothing");
  if (!found) {
    const seen = await shot();
    if (seen.image && process.env.LIVE_SHOT) await fs.writeFile(process.env.LIVE_SHOT, Buffer.from(seen.image, "base64"));
    return;
  }

  let screen = await shot();
  const size = { width: screen.width ?? 1280, height: screen.height ?? 800 };
  const recorder = teachRecorder({
    focused: () => act<{ focused: FocusedBox | null }>({ action: "focused" }).then((a) => a.focused),
    inspect: (x, y) => at_(x, y),
    picture: () => (screen.image ? `data:image/jpeg;base64,${screen.image}` : null),
    size: () => size,
  });
  const click = async (name: string) => {
    const p = places.get(name)!;
    screen = await shot();
    recorder.press();
    recorder.input({ kind: "click", x: p.x, y: p.y });
    await act({ action: "click", ...p });
    await sleep(500);
  };
  await click("Till PIN");
  recorder.typing();
  recorder.input({ kind: "type", text: SECRET });
  await act({ action: "type", text: SECRET });
  await sleep(800);
  await click("November");
  await click("Maple Street");
  await click("Show total");
  recorder.note("Always last month. Then tell me the total here in the chat.");
  const out = await recorder.finish();
  const { recording, pictures } = fromComputer({ computerId: pc!, steps: out.steps, screen: out.screen, durationMs: recorder.elapsed() });
  await rosa.request("POST", `/api/computers/${pc}/control`, { take: false });
  console.log(recording.steps.map((s) => `     ${stepWords(s, false)}${pictures[s.id] ? "  [picture]" : ""}`).join("\n"));
  check("the PIN is in none of it", !JSON.stringify(recording).includes(SECRET) && recording.steps.some((s) => s.secret), JSON.stringify(recording.steps));
  check("no picture of the step it went in, nor of the page still showing it", !recording.steps.some((s) => s.secret && pictures[s.id]) && recording.steps.filter((s) => pictures[s.id]).length <= 1);
  check("the clicks are on the things themselves", ["November", "Maple Street", "Show total"].every((n) => recording.steps.some((s) => s.kind === "click" && s.on?.name === n)), JSON.stringify(recording.steps.map((s) => s.on)));

  // --- the agent writes it up -------------------------------------------------------------------------------
  for (const s of recording.steps) {
    const p = pictures[s.id];
    if (p) s.imageFileId = (await rosa.request("POST", "/api/files", new Uint8Array(await p.arrayBuffer()), { "content-type": "application/octet-stream", "x-filename": `${s.id}.jpg`, "x-mime-type": "image/jpeg", "x-private": "1" })).id;
  }
  at = Date.now();
  const first = await rosa.startTaught(agent.id, recording);
  let t = await settled(first.task.id, (x) => !x.writing, "the plan");
  check(`${harness} wrote it up in ${Math.round((Date.now() - at) / 1000)} s`, t.status === "review" && t.plan, t.stopped ?? said(first.channelId, first.threadId).join("\n"));
  if (!t.plan) return;
  console.log([...t.plan.inputs.map((i) => `     ${i.label}: ${i.usual ?? "asked"} (${i.kind})`), ...t.plan.steps.map((s, i) => `     ${i + 1}. ${s.say}${s.final ? " [asks first]" : ""}`)].join("\n"));
  check("the month changes each time", t.plan.inputs.some((i) => /month/i.test(`${i.label} ${i.usual}`) && !/november/i.test(i.usual ?? "")), JSON.stringify(t.plan.inputs));
  check("the PIN isn't in it", !JSON.stringify(t).includes(SECRET));

  // --- and does it as it wrote it, from an empty browser --------------------------------------------------------
  check("no private box changes each time", !t.plan.inputs.some((i) => /pin/i.test(`${i.key} ${i.label}`)), JSON.stringify(t.plan.inputs));
  if (t.plan.runs === "mine") t = await rosa.changeTaught(t.id, { ...t.plan, runs: "own" });
  await rosa.request("POST", `/api/computers/${pc}/control`, { take: true });
  // the tab it was shown in still has the PIN in its box: closed, as she'd leave it
  await act({ action: "key", keys: "ctrl+w" });
  await sleep(500);
  await act({ action: "open", target: "about:blank" });
  await rosa.request("POST", `/api/computers/${pc}/control`, { take: false });
  await rosa.saveTaught(t.id);
  at = Date.now();
  const tried = await rosa.tryTaught(t.id, { inputs: Object.fromEntries(t.plan!.inputs.filter((i) => !i.usual).map((i) => [i.key, i.example ?? "Maple Street"])) });
  // Rosa, watching: when it asks for her on the computer she types the PIN into the box herself, and hands it back
  let helped = 0;
  const asks: string[] = [];
  t = await until("the try", async () => {
    const c = (await rosa.request("GET", "/api/computers")).find((x: { id: string }) => x.id === pc);
    if (c?.help && helped < 3) {
      asks.push(c.help.request);
      helped++;
      await rosa.request("POST", `/api/computers/${pc}/control`, { take: true });
      await act({ action: "click", ...places.get("Till PIN")! });
      await act({ action: "type", text: SECRET });
      await rosa.request("POST", `/api/computers/${pc}/control`, { take: false, note: "Done, it's in the box." });
    }
    // a step it marked as asking first: she reads it and says yes
    for (const a of hub.store.approvals(hub.store.agent(agent.id)!.workspaceId, "pending")) {
      console.log(`     asked first: ${a.summary}`);
      await rosa.request("POST", `/api/approvals/${a.id}/decide`, { approve: true });
    }
    const now = await rosa.taughtTask(t.id);
    return !now.trying && now;
  });
  // its reply and what it did are written down when its last request ends
  await until("its last words", async () => !hub.store.db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get(), 120_000);
  await sleep(1000);
  const words = said(tried.channelId, tried.threadId!).join(" | ");
  const did = hub.store.messages(tried.channelId, { threadId: tried.threadId!, limit: 50 }).flatMap((m) => m.parts.flatMap((p) => (p.type === "tool_call" ? [`${p.name} ${JSON.stringify(p.input ?? {}).slice(0, 160)}`] : [])));
  console.log(did.map((d) => `     did: ${d}`).join("\n"));
  console.log(`     tried in ${Math.round((Date.now() - at) / 1000)} s: ${JSON.stringify(t.lastTry)}\n     ${words.slice(0, 600)}`);
  check("it worked, step by step", t.lastTry?.status === "worked" && t.tried?.ok && t.tried.steps.length > 0, JSON.stringify(t.tried));
  check("with last month's own total", words.includes("52,900"), words);
  check("it asked for the PIN on the computer, where she typed it herself", helped > 0 && asks.some((a) => /pin/i.test(a)), JSON.stringify(asks));
  // where, when it is: the words round it, never the PIN
  const kept = (hub.store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).flatMap(({ name }) =>
    (hub.store.db.prepare(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[]).flatMap((row) => Object.entries(row).flatMap(([column, v]) => (typeof v === "string" && v.includes(SECRET) ? [`${name}.${column}: …${v.slice(Math.max(0, v.indexOf(SECRET) - 120), v.indexOf(SECRET))}(the PIN)`] : []))),
  );
  check("the PIN is nowhere on the server", !kept.length, kept.join("\n       "));
}

try {
  await main();
} catch (e) {
  wrong++;
  console.error(e);
} finally {
  if (pc) await rosa.request("DELETE", `/api/computers/${pc}`).catch((e) => console.error(`couldn't delete the computer: ${e.message}`));
  await sleep(1500);
  await daemon.stop?.();
  await app.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(wrong ? `\n${wrong} thing(s) went wrong` : "\nAll good");
process.exit(wrong ? 1 : 0);
