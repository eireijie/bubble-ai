/**
 * Can a real agent write up a task it was shown? A throwaway hub and device on this computer, one
 * agent, made-up recordings: it writes a plan and hands it in, is told what's wrong with a bad one and
 * puts it right, tries a harmless one and says how it went, and asks before running it on a schedule.
 * Not part of `npm test` (it spends tokens): run it by hand.
 *
 *   npx tsx apps/hub/test/live/taught.live.ts            # Codex on its small model
 *   npx tsx apps/hub/test/live/taught.live.ts claude-code
 *
 * The agent gets no computer and may only read, and nothing in the recordings is on this Mac: it can't
 * open or change anything here.
 */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { taughtLines, type DeviceCapabilities, type TaughtTaskView } from "@bubble-ai/core";
import { deviceAdapters } from "@bubble-ai/adapters";
import { WispClient } from "@bubble-ai/sdk";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";

for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|WISP_|BUBBLE_)/.test(k)) delete process.env[k];
process.env.BUBBLE_TAILSCALE = "/nonexistent";
const MODELS: Record<string, string> = { codex: "gpt-6-luna", "claude-code": "haiku" };
const harness = process.argv[2] ?? "codex";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** No screen, window or VM. */
class Host extends ComputerHost {
  async capabilities(): Promise<DeviceCapabilities> {
    return { platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" }, window: { ok: false, detail: "off in this test" } };
  }
}

const site = "https://sales.harbour.example/reports";
const on = (role: string, name: string, extra: object = {}) => ({ app: "Chrome", window: "Harbour Sales", url: site, role, name, ...extra });
/** Monday's sales report: a sign-in, a wrong turn, a date that changes, a file, and an email that can't be taken back. */
const SALES = {
  name: "Weekly sales report",
  on: { kind: "mine" as const },
  durationMs: 95_000,
  steps: [
    { id: "r1", at: 0, kind: "open", text: `${site}?session=made-up-key-1` },
    { id: "r2", at: 4000, kind: "fill", on: on("text box", "Email"), text: "alex@harbour.example" },
    { id: "r3", at: 7000, kind: "fill", on: on("password box", "Password"), secret: true, text: "made-up-pass-9" },
    { id: "r4", at: 9000, kind: "click", on: on("button", "Sign in"), after: "The Reports page opened" },
    { id: "r5", at: 14_000, kind: "click", on: on("link", "Inventory"), after: "The Inventory page opened" },
    { id: "r6", at: 17_000, kind: "say", text: "Oops, wrong page. I want reports." },
    { id: "r7", at: 19_000, kind: "click", on: on("link", "Reports") },
    { id: "r8", at: 26_000, kind: "fill", on: on("text box", "Week starting"), text: "2026-12-14", important: true },
    { id: "r9", at: 31_000, kind: "click", on: on("button", "Export CSV"), after: "sales-2026-12-14.csv was saved in Downloads" },
    { id: "r10", at: 40_000, kind: "click", on: on("button", "Message from the bank"), left: true },
    { id: "r11", at: 48_000, kind: "switch", on: { app: "Mail" } },
    { id: "r12", at: 52_000, kind: "fill", on: { app: "Mail", window: "New message", role: "text box", name: "To" }, text: "morgan@harbour.example" },
    { id: "r13", at: 58_000, kind: "file", on: { app: "Mail", window: "New message" }, text: "sales-2026-12-14.csv" },
    { id: "r14", at: 66_000, kind: "say", text: "It's always last week's numbers, and it always goes to Morgan." },
    { id: "r15", at: 80_000, kind: "click", on: { app: "Mail", window: "New message", role: "button", name: "Send" }, after: "The message was sent" },
  ],
};
/** Something it can do with nothing but its head, so trying it is safe. */
const SUM = {
  name: "Add up the takings",
  on: { kind: "mine" as const },
  durationMs: 9000,
  steps: [
    { id: "s1", at: 0, kind: "say", text: "I take the three takings of the day: today they're 12, 30 and 8." },
    { id: "s2", at: 4000, kind: "say", text: "I add them up in my head. No app, no file." },
    { id: "s3", at: 7000, kind: "note", text: "Then I just write the total here in the chat." },
  ],
};

let wrong = 0;
const check = (what: string, ok: unknown, more = "") => {
  if (!ok) wrong++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && more ? `: ${more}` : ""}`);
};

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-taught-live-"));
const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
/** every plan handed in, and what the agent was told about it */
const handed: { status: number; said: string }[] = [];
app.addHook("onSend", async (req, reply, payload) => {
  if (req.method === "POST" && /^\/api\/taught\/[^/]+\/plan$/.test(req.url)) handed.push({ status: reply.statusCode, said: String(payload).slice(0, 300) });
  return payload;
});
await app.listen({ port: 0, host: "127.0.0.1" });
const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
const setup = await (await fetch(`${url}/api/setup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "lab@example.com", name: "Alex", password: `lab-${Date.now()}-pw`, workspaceName: "Lab", features: "everything" }) })).json();
const alex = new WispClient({ url, token: setup.token });
const { node, token } = await alex.request("POST", "/api/nodes", { name: "this-computer" });
const nodeDir = path.join(dir, "node");
const daemon = new NodeDaemon({ hub: url, token, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, () => {}, deviceAdapters(), new Host({ dir: nodeDir, log: () => {} }));
Object.assign(daemon, { apple: null });
daemon.start();

const show = (t: TaughtTaskView) =>
  console.log(
    [`     "${t.plan!.name}" (${t.plan!.runs}) needs ${t.plan!.needs.join(", ") || "nothing"}; sign-ins: ${t.plan!.logins.join(", ") || "none"}`, ...t.plan!.inputs.map((i) => `     {{${i.key}}} ${i.label}, a ${i.kind}, usually ${i.usual ?? "?"} (shown: ${i.example ?? "?"})`), ...t.plan!.steps.map((s, i) => `     ${i + 1}. ${s.say}${s.final ? " [final]" : ""}${s.check ? ` (worked when: ${s.check})` : ""} <- ${s.from.join(",") || "nothing"}`)].join("\n"),
  );
const until = async (id: string, done: (t: TaughtTaskView) => boolean, what: string) => {
  for (const end = Date.now() + 10 * 60_000; Date.now() < end; await sleep(500)) {
    const t = await alex.taughtTask(id);
    if (done(t)) return t;
  }
  throw new Error(`gave up waiting for ${what}`);
};
/** Its reply comes a moment after it hands something in. */
const quiet = async () => {
  for (const end = Date.now() + 300_000; Date.now() < end && hub.store.db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get(); ) await sleep(300);
};
const told = () => handed.map((h) => (h.status === 200 ? "taken" : `refused: ${JSON.parse(h.said).error}`)).join(" | ");
const said = (channelId: string, threadId: string | null) => hub.store.messages(channelId, { threadId, limit: 50 }).filter((m) => m.author.kind === "agent").map((m) => m.body);

try {
  await sleep(2000);
  const agent = await alex.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness, model: process.env.LIVE_MODEL ?? MODELS[harness], nodeId: node.id, computerId: null, settings: { headless: true, access: "read-only" }, greet: "later" });

  console.log(`\n1. ${harness} writes up a task it was shown`);
  let at = Date.now();
  const first = await alex.startTaught(agent.id, SALES as never);
  let t = await until(first.task.id, (x) => !x.writing, "the plan");
  console.log(`     ${Math.round((Date.now() - at) / 1000)} s; ${told()}`);
  await quiet();
  check("handed in a plan to read", t.status === "review" && t.plan, t.stopped);
  if (!t.plan) throw new Error(said(first.channelId, first.threadId).join("\n"));
  show(t);
  const all = JSON.stringify(t.plan);
  check("the week is something that changes each time", t.plan.inputs.length > 0 && t.plan.steps.some((s) => /\{\{\w+\}\}/.test(s.say)), all);
  check("its usual value isn't the week shown", t.plan.inputs.some((i) => i.usual && !i.usual.includes("2026-12-14")), JSON.stringify(t.plan.inputs));
  check("sending the email is marked as final", t.plan.steps.some((s) => s.final && /send/i.test(s.say)));
  check("nothing before it is", t.plan.steps.filter((s) => s.final).length === 1, JSON.stringify(t.plan.steps.filter((s) => s.final)));
  check("the wrong turn isn't in it", !/inventory/i.test(all));
  check("nor what was left out", !/bank/i.test(all) && !taughtLines(t.recording.steps).join().includes("bank"));
  check("nor the password or the key in the address", !/made-up/.test(all) && !/made-up/.test(JSON.stringify(t)));
  check("its steps say what they came from", t.plan.steps.filter((s) => s.from.length).length >= t.plan.steps.length - 1);
  check("it said so in the chat, briefly", (said(first.channelId, first.threadId).at(-1)?.length ?? 9999) < 900, said(first.channelId, first.threadId).at(-1));
  await alex.saveTaught(t.id);

  console.log("\n2. A plan with something wrong in it");
  // it may have learned this one while writing the first plan: refused once, in either, is what's being shown
  const before = handed.splice(0);
  at = Date.now();
  await alex.askForPlan(t.id, 'It should sign in with "Harbour Sales" from my Vault.');
  t = await until(t.id, (x) => !x.writing, "the second plan");
  console.log(`     ${Math.round((Date.now() - at) / 1000)} s; ${told()}`);
  await quiet();
  check("was told what's wrong", [...before, ...handed].some((h) => h.status === 400 && /no sign-in called/i.test(h.said)), JSON.stringify([...before, ...handed]));
  check("and put it right", handed.at(-1)?.status === 200 && t.status === "review" && !t.plan!.logins.length, JSON.stringify(t.plan?.logins));
  console.log(`     it said: ${said(first.channelId, first.threadId).at(-1)}`);

  console.log("\n3. Trying one that needs nothing here");
  const second = await alex.startTaught(agent.id, SUM as never);
  let sum = await until(second.task.id, (x) => !x.writing, "the sum's plan");
  check("handed in", !!sum.plan, sum.stopped);
  show(sum);
  if (sum.plan!.runs === "mine") sum = await alex.changeTaught(sum.id, { ...sum.plan!, runs: "own" });
  await alex.saveTaught(sum.id);
  const given = Object.fromEntries(sum.plan!.inputs.map((i) => [i.key, i.example ?? i.usual ?? "12, 30 and 8"]));
  const tried = await alex.tryTaught(sum.id, { inputs: given });
  sum = await until(sum.id, (x) => !x.trying, "the try");
  await quiet();
  console.log(`     ${JSON.stringify(sum.lastTry)}`);
  check("said how it went with its tool", sum.lastTry?.status === "worked" && sum.tried?.ok && sum.tried.version === sum.version && sum.tried.steps.length > 0, JSON.stringify(sum.tried));
  check("and got the total", said(tried.channelId, tried.threadId!).join(" ").includes("50"), said(tried.channelId, tried.threadId!).join(" | "));

  console.log("\n4. On a schedule");
  const m = await alex.request("POST", `/api/channels/${second.channelId}/messages`, { body: `Do "${sum.plan!.name}" by yourself every Friday at 5pm.` });
  for (const end = Date.now() + 300_000; Date.now() < end && !hub.store.db.prepare("SELECT 1 FROM runs WHERE trigger_message_id = ? AND status NOT IN ('queued','running')").get(m.id); ) await sleep(300);
  sum = await alex.taughtTask(sum.id);
  const cards = hub.store.approvals(hub.store.agent(agent.id)!.workspaceId, "pending").filter((a) => a.taught);
  check("is off, with one card asking", sum.schedule && !sum.schedule.enabled && sum.schedule.version === null && cards.length === 1, JSON.stringify({ schedule: sum.schedule, cards: cards.length, said: said(second.channelId, null) }));
  if (cards[0]) console.log(`     ${cards[0].summary}\n${cards[0].details.replace(/^/gm, "       ")}`);
  if (cards[0]) {
    // one with a blank nobody has filled can't be answered on the card: it's turned on from its page, with a value
    const blanks = sum.plan!.inputs.filter((i) => !i.usual);
    if (blanks.length) await alex.scheduleTaught(sum.id, { version: sum.version, schedule: sum.schedule!.schedule, timezone: sum.schedule!.timezone, inputs: Object.fromEntries(blanks.map((i) => [i.key, "12, 30 and 8"])) });
    else await alex.request("POST", `/api/approvals/${cards[0].id}/decide`, { approve: true });
    sum = await alex.taughtTask(sum.id);
    check("a yes turns it on, for the version read", sum.schedule?.enabled && sum.schedule.version === sum.version, JSON.stringify(sum.schedule));
  }
} catch (e) {
  wrong++;
  console.error(e);
} finally {
  await daemon.stop?.();
  await app.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(wrong ? `\n${wrong} thing(s) went wrong` : "\nAll good");
process.exit(wrong ? 1 : 0);
