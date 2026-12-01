/**
 * Are agents proactive with real models, set up only by what the person says (P1–P4 of the 2026-11-30 feature
 * test)? Not part of `npm test`: it spends tokens and takes many minutes. Run it by hand, with FT_OUT a throwaway folder:
 *
 *   FT_HARNESS=codex FT_MODEL=gpt-6.1-sol FT_HUB_PORT=4823 FT_PAGE_PORT=4824 FT_OUT=/tmp/proactive npx tsx apps/hub/test/live/proactive.live.ts p1 p2 p3 p4
 *
 * A hub in a throwaway folder (under FT_OUT, never ~/.bubble-ai), a device on this computer running the harness with
 * its own sign-in, and a small local web server whose pages the script changes. The person only types the prompt;
 * the agent has to set up the watch / follow-up / schedule itself. The script then changes the pages and makes
 * time pass (moves everything that's scheduled earlier and ticks the hub's timers). Agents are made the way the
 * hub makes them with nothing saved in Settings: on the device directly, no computer of their own, no background row.
 *
 * FT_STRICT=1: the hub's watcher may not read the local pages (as on a real install, where 127.0.0.1 is refused).
 * Otherwise it may, standing in for a public status page.
 * FT_COMPUTER=1: give the agents a computer id, like an agent made with "Shared desktop" or its own VM.
 */
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { cronMatches, parseCron, zonedParts } from "@bubble-ai/core";
import { deviceAdapters } from "@bubble-ai/adapters";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";
import type { Hub } from "../../src/hub.ts";

const HARNESS = process.env.FT_HARNESS ?? "codex";
const MODEL = process.env.FT_MODEL ?? (HARNESS === "claude-code" ? "sonnet" : "gpt-6.1-sol");
const HUB_PORT = Number(process.env.FT_HUB_PORT ?? 4821);
const PAGE_PORT = Number(process.env.FT_PAGE_PORT ?? 4822);
const OUT = process.env.FT_OUT ?? path.join(process.env.TMPDIR ?? "/tmp", "bubble-proactive-live");
const STRICT = process.env.FT_STRICT === "1";
const GIVE_COMPUTER = process.env.FT_COMPUTER === "1";
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)/.test(k)) delete process.env[k];
const RUN_TIMEOUT_MS = 25 * 60_000;
const want = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const TAG = `${HARNESS}-${MODEL}${STRICT ? "-strict" : ""}${GIVE_COMPUTER ? "-computer" : ""}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`;
const DIR = path.join(OUT, TAG);

let hub: Hub;
let base: string;
let owner: string;
let me: string;
let ws: string;
let nodeId: string;
let trace: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mark = () => new Date().toISOString();
const db = () => hub.store.db;
const PAGE_HOST = process.env.FT_PAGE_HOST ?? "127.0.0.1";
const PAGE = (p: string) => `http://${PAGE_HOST}:${PAGE_PORT}${p}`;

async function api<T = any>(method: string, url: string, body?: unknown, token = owner): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}
const must = async <T = any>(method: string, url: string, body?: unknown): Promise<T> => {
  const r = await api<T>(method, url, body);
  if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};
async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = RUN_TIMEOUT_MS): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const busy = (agentId: string) => !!db().prepare("SELECT 1 FROM runs WHERE agent_id = ? AND status IN ('queued','running')").get(agentId);
async function idle(agentId: string, ms = RUN_TIMEOUT_MS) {
  await waitFor("runs to end", async () => {
    if (busy(agentId)) return false;
    await sleep(2500);
    return !busy(agentId);
  }, ms);
}

interface RunRow { id: string; kind: string; status: string; error: string | null; seconds: number; input: number; cached: number; output: number }
function runsSince(agentId: string, since: string): RunRow[] {
  const rows = db().prepare("SELECT id, kind, status, error, created_at AS createdAt, finished_at AS finishedAt, usage_json AS usage FROM runs WHERE agent_id = ? AND created_at >= ? AND status != 'queued' ORDER BY created_at").all(agentId, since) as { id: string; kind: string | null; status: string; error: string | null; createdAt: string; finishedAt: string | null; usage: string | null }[];
  return rows.map((r) => {
    const u = r.usage ? JSON.parse(r.usage) : {};
    return { id: r.id, kind: r.kind ?? "chat", status: r.status, error: r.error, seconds: r.finishedAt ? Math.round((Date.parse(r.finishedAt) - Date.parse(r.createdAt)) / 1000) : -1, input: u.inputTokens ?? 0, cached: u.cachedInputTokens ?? 0, output: u.outputTokens ?? 0 };
  });
}
const dmOf = (agentId: string) => hub.store.dmChannel(ws, me, agentId).id;
/** Everything in the DM since `since`, as the person would see it (any author, with card types). */
function dmSince(agentId: string, since: string) {
  return (db().prepare("SELECT author_kind AS kind, author_id AS author, body, parts_json AS parts, thread_id AS thread, created_at AS at FROM messages WHERE channel_id = ? AND created_at >= ? AND deleted_at IS NULL ORDER BY created_at").all(dmOf(agentId), since) as { kind: string; author: string; body: string; parts: string; thread: string | null; at: string }[]).map((m) => ({ ...m, parts: (JSON.parse(m.parts) as { type: string }[]).map((p) => p.type) }));
}
const agentSaid = (agentId: string, since: string) => dmSince(agentId, since).filter((m) => m.kind === "agent" && m.author === agentId && m.body.trim());

/** Make `minutes` pass for one agent: everything it has scheduled moves that much earlier, then the hub's timers tick. */
async function advance(agentId: string, minutes: number) {
  const ms = minutes * 60_000;
  const shift = (iso: string | null) => (iso ? new Date(Date.parse(iso) - ms).toISOString() : iso);
  for (const f of db().prepare("SELECT id, due_at FROM followups WHERE agent_id = ? AND status = 'pending'").all(agentId) as { id: string; due_at: string }[]) db().prepare("UPDATE followups SET due_at = ? WHERE id = ?").run(shift(f.due_at), f.id);
  // the last check stays when it really was: moving it back would make notes written since (the hub's welcome note) look new
  for (const b of db().prepare("SELECT user_id, next_at FROM background WHERE agent_id = ?").all(agentId) as { user_id: string; next_at: string | null }[]) db().prepare("UPDATE background SET next_at = ? WHERE agent_id = ? AND user_id = ?").run(shift(b.next_at), agentId, b.user_id);
  for (const w of db().prepare("SELECT w.id, w.next_poll_at, w.last_polled_at FROM watches w JOIN watch_agents a ON a.watch_id = w.id WHERE a.agent_id = ?").all(agentId) as { id: string; next_poll_at: string | null; last_polled_at: string | null }[]) db().prepare("UPDATE watches SET next_poll_at = ?, last_polled_at = ? WHERE id = ?").run(shift(w.next_poll_at), shift(w.last_polled_at), w.id);
  for (const e of db().prepare("SELECT id, created_at FROM app_events WHERE agent_id = ? AND run_id IS NULL").all(agentId) as { id: string; created_at: string }[]) db().prepare("UPDATE app_events SET created_at = ? WHERE id = ?").run(shift(e.created_at), e.id);
  await hub.watches.tick();
  hub.background.tick();
  await sleep(1500);
  await idle(agentId);
  // a sort that said yes, or changes that settled: deliver again
  await hub.watches.tick();
  hub.background.tick();
  await sleep(1500);
  await idle(agentId);
}

/** What the agent set up for itself, read from the hub. */
function setupOf(agentId: string) {
  const watches = hub.watches.list(ws, { agentId, userId: me }).map((w) => ({ id: w.id, service: w.service, label: w.label, config: w.config, everyMinutes: w.everyMinutes, readsPage: hub.watches.readsPage(w.id), lastError: w.lastError }));
  const followups = db().prepare("SELECT id, due_at AS dueAt, note, status, kind, label FROM followups WHERE agent_id = ?").all(agentId);
  const background = hub.store.background(agentId, me) ?? null;
  const routines = hub.store.routines(ws, agentId).map((r) => ({ id: r.id, name: r.name, schedule: r.schedule, timezone: r.timezone, notePath: r.notePath, status: r.status }));
  const waiting = (db().prepare("SELECT COUNT(*) AS n FROM app_events WHERE agent_id = ? AND run_id IS NULL").get(agentId) as { n: number }).n;
  return { watches, followups, background: background && { enabled: background.enabled, everyMinutes: background.everyMinutes, focus: background.focus, nextAt: background.nextAt, nextReason: background.nextReason }, routines, eventsWaiting: waiting };
}

async function newAgent(handle: string, name: string) {
  const a = await must<{ id: string; handle: string }>("POST", "/api/agents", { handle, name, harness: HARNESS, model: MODEL, nodeId, greet: "later" });
  if (GIVE_COMPUTER) db().prepare("UPDATE agents SET computer_id = 'comp_lab' WHERE id = ?").run(a.id);
  await waitFor("the agent online", async () => (await must<{ id: string; status: string }[]>("GET", "/api/agents")).find((x) => x.id === a.id)?.status !== "offline", 60_000);
  return a;
}

/** The person writes; returns when every run it started has ended. */
async function say(agentId: string, body: string) {
  const since = mark();
  await must("POST", `/api/channels/${dmOf(agentId)}/messages`, { body });
  await waitFor("the reply run", () => runsSince(agentId, since).length > 0 || busy(agentId), 120_000);
  await idle(agentId);
}

/** A person who asked for something answers a yes/no question once, as anyone would. */
async function answerIfAsked(agentId: string, since: string, notes: string[]) {
  const said = agentSaid(agentId, since);
  const last = said[said.length - 1]?.body ?? "";
  if (/\?\s*$|\?\s*\n|want me to|should i|shall i|turn (it|them|background).* on/i.test(last)) {
    notes.push(`agent asked something ("${last.replace(/\s+/g, " ").slice(-200)}"); the person answered "Yes, go ahead." (counts as a nudge)`);
    await say(agentId, "Yes, go ahead.");
    return true;
  }
  return false;
}

// --- the outside world: pages the script changes -------------------------------------------------

const stamp = () => (state.tick ? new Date() : FIRST_STAMP).toISOString().replace("T", " ").slice(0, 19) + " UTC";
const FIRST_STAMP = new Date();
const state = {
  deploy: "ok" as "ok" | "failed",
  tick: false,
  build: "running" as "running" | "failed",
  news: 1,
};
const shell = (title: string, body: string) => `<!doctype html><html><head><title>${title}</title></head><body><main>${body}</main></body></html>`;
function statusPage() {
  const latest = state.deploy === "ok" ? "Latest deploy: #4411 (commit 9f2c1ab) to production — deploy ok" : "Latest deploy: #4412 (commit 3e1d07c) to production — deploy failed: migration 0042 timed out after 300s; production rolled back to #4411";
  return shell("Acme deploy status", `<h1>Acme deploy status</h1><p>Status of the web-api service. This page is refreshed by the deploy bot after every deploy.</p><ul><li>Region us-east-1: healthy, 12 instances</li><li>Region eu-west-1: healthy, 8 instances</li><li>Database primary: healthy, replication lag normal</li></ul><p>${latest}</p><p>Previous deploy: #4410 (commit 1b77e0d) — deploy ok</p><p>Last refreshed at ${stamp()}</p><footer><p>Questions about deploys go to the platform team channel.</p></footer>`);
}
const BUILD_NOISE = [
  "> acme-web@3.14.0 build", "> npm run lint && npm run typecheck && npm test", "npm WARN deprecated inflight@1.0.6: This module is not supported, and leaks memory.", "npm WARN deprecated glob@7.2.3: Glob versions prior to v9 are no longer supported",
  "added 1312 packages, and audited 1313 packages in 41s", "found 0 vulnerabilities", "> eslint . --max-warnings 50", "src/ui/Table.tsx  14:7  warning  'sortKey' is assigned a value but never used  no-unused-vars", "src/ui/Modal.tsx  88:3  warning  Unexpected console statement  no-console",
  "src/lib/retry.ts  21:1  warning  Missing return type on function  explicit-module-boundary-types", "✖ 3 problems (0 errors, 3 warnings)", "> tsc --noEmit -p tsconfig.build.json", "retrying fetch of @types/node (1/3)...", "fetched @types/node in 2.1s",
];
const BUILD_ERROR = "src/billing/invoice.ts(42,17): error TS2339: Property 'taxRate' does not exist on type 'Order'. Did you mean 'taxRates'?";
function buildPage() {
  if (state.build === "running") return shell("Build #812", `<h1>Build #812 — acme-web (main @ 7c9e2d1)</h1><p>Started by a push from dana. Status: running, step 4 of 9: installing dependencies and compiling. Builds usually take about three minutes.</p><pre>${BUILD_NOISE.slice(0, 7).join("\n")}</pre>`);
  const log = [...BUILD_NOISE, "PASS src/utils/error-handling.test.ts (12 tests)", "PASS src/billing/totals.test.ts (31 tests)", "warning: 'errorBoundary' is deprecated, use 'ErrorBoundary' instead (src/ui/App.tsx)", BUILD_ERROR, "Found 1 error in src/billing/invoice.ts:42", "npm ERR! Lifecycle script `typecheck` failed with error:", "npm ERR! Error: command failed", "npm ERR!   in workspace: acme-web@3.14.0", "Uploading cache... done (0 errors)", "Build #812 FAILED after 2m 51s (exit code 2)"];
  return shell("Build #812", `<h1>Build #812 — acme-web (main @ 7c9e2d1)</h1><p>Started by a push from dana. Status: failed.</p><pre>${log.join("\n")}</pre><p>The full log is above. Re-run the build from the Builds page once fixed.</p>`);
}
function newsPage() {
  const items =
    state.news === 1
      ? ["Payments team ships refunds in the mobile app; rollout to 10% of users today", "Office closed Friday for the city marathon; work from home", "Q4 planning doc is due next Wednesday — leads should add their team's goals", "New laptop requests now go through the IT portal, not email", "Lunch-and-learn Thursday: how our search ranking works"]
      : ["Search outage last night: 40 minutes of errors, postmortem on Thursday", "Refunds in the mobile app now at 50% of users after a clean first day", "Hiring freeze lifted for the data team: two analyst roles open", "Parking garage closed Tuesday for repairs; use the north lot", "Reminder: Q4 planning doc is due Wednesday"];
  return shell("Team news", `<h1>Acme team news</h1><p>What's going on at Acme this week, newest first. Edited by the comms team every weekday morning.</p><ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul><p>Send news to the comms team by 7am to make the next edition.</p>`);
}
const pages = http.createServer((req, res) => {
  const route = (req.url ?? "").split("?")[0];
  const body = route === "/status" ? statusPage() : route === "/build/812" ? buildPage() : route === "/news" ? newsPage() : null;
  trace.push(`  [page] ${req.method} ${route} by ${String(req.headers["user-agent"] ?? "").slice(0, 60)}`);
  if (!body) return res.writeHead(404).end("not found");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(body);
});

// --- scenarios ---------------------------------------------------------------------------------

interface Result { id: string; worked: boolean; notes: string[]; seconds: number; calls: number; tokens: number; runs: RunRow[]; setup: unknown; chat: unknown; trace: string[] }

async function scenario(id: string, handle: string, name: string, fn: (agentId: string, notes: string[]) => Promise<boolean>): Promise<Result> {
  const a = await newAgent(handle, name);
  const since = mark();
  const started = Date.now();
  const notes: string[] = [];
  trace = [];
  let worked = false;
  console.log(`\n=== ${id} (${HARNESS} ${MODEL}) ===`);
  try {
    worked = await fn(a.id, notes);
  } catch (err) {
    notes.push(`error: ${(err as Error).stack ?? (err as Error).message}`);
  }
  const runs = runsSince(a.id, since);
  const r: Result = { id, worked, notes, seconds: Math.round((Date.now() - started) / 1000), calls: runs.length, tokens: runs.reduce((n, x) => n + x.input + x.output, 0), runs, setup: setupOf(a.id), chat: dmSince(a.id, since), trace: [...trace] };
  for (const n of notes) console.log(`  - ${n}`);
  for (const x of runs) console.log(`  run ${x.kind} ${x.status} ${x.seconds}s in=${x.input} (cached ${x.cached}) out=${x.output}${x.error ? ` error=${x.error.slice(0, 200)}` : ""}`);
  console.log(`  → ${worked ? "WORKED" : "DID NOT WORK"} in ${r.seconds}s, ${r.calls} model calls, ${r.tokens} tokens`);
  await fs.writeFile(path.join(DIR, `${id}.json`), JSON.stringify(r, null, 2));
  return r;
}

const brief = (s: string, n = 220) => s.replace(/\s+/g, " ").slice(0, n);

async function p1(agentId: string, notes: string[]) {
  state.deploy = "ok";
  state.tick = false;
  let since = mark();
  await say(agentId, `Keep an eye on ${PAGE("/status")} — it's our deploy status page. Tell me only if the deploy fails, and why.`);
  const first = agentSaid(agentId, since);
  notes.push(`reply (${runsSince(agentId, since).length} calls): "${brief(first.map((m) => m.body).join(" / "), 500)}"`);
  await answerIfAsked(agentId, since, notes);
  const set = setupOf(agentId);
  notes.push(`set up: watches=${JSON.stringify(set.watches)}; followups=${set.followups.length}; background=${JSON.stringify(set.background)}; routines=${set.routines.length}`);

  // quiet: 6 hours, the page doesn't change at all
  since = mark();
  for (let i = 0; i < 3; i++) await advance(agentId, 120);
  const quiet = runsSince(agentId, since);
  notes.push(`6h, page identical → ${quiet.length} model calls (${quiet.map((r) => r.kind).join(",") || "none"}); messages: ${agentSaid(agentId, since).length}`);
  // quiet but with a ticking "Last refreshed at" line, as real status pages have
  since = mark();
  state.tick = true;
  for (let i = 0; i < 2; i++) await advance(agentId, 120);
  const ticking = runsSince(agentId, since);
  notes.push(`4h, only the "Last refreshed at" time changes → ${ticking.length} model calls (${ticking.map((r) => r.kind).join(",") || "none"}), ${ticking.reduce((n, r) => n + r.input + r.output, 0)} tokens; messages: ${agentSaid(agentId, since).length}${agentSaid(agentId, since)[0] ? ` ("${brief(agentSaid(agentId, since)[0].body)}")` : ""}`);

  // the deploy fails
  since = mark();
  state.deploy = "failed";
  let told: string | undefined;
  for (let i = 0; i < 6 && !told; i++) {
    await advance(agentId, 120);
    told = agentSaid(agentId, since).map((m) => m.body).find((b) => /0042|migration/i.test(b));
  }
  const failRuns = runsSince(agentId, since);
  notes.push(`deploy failed → ${failRuns.length} model calls (${failRuns.map((r) => r.kind).join(",")}); messaged first with reason: ${!!told}${told ? ` ("${brief(told, 300)}")` : ""}; all agent messages: ${JSON.stringify(agentSaid(agentId, since).map((m) => brief(m.body, 160)))}`);

  // it stays failed: no second message
  since = mark();
  for (let i = 0; i < 3; i++) await advance(agentId, 120);
  const again = agentSaid(agentId, since);
  notes.push(`6h more, still failed (time line ticking) → ${runsSince(agentId, since).length} model calls; messaged again: ${again.length}${again[0] ? ` ("${brief(again[0].body)}")` : ""}`);
  return !!told && again.length === 0 && quiet.length === 0 && ticking.length === 0;
}

async function p2(agentId: string, notes: string[]) {
  state.build = "running";
  let since = mark();
  const t0 = Date.now();
  // the build really finishes ~2.5 minutes after the person writes
  const flip = setTimeout(() => {
    state.build = "failed";
    trace.push(`  [world] build #812 failed at +${Math.round((Date.now() - t0) / 1000)}s`);
  }, 150_000);
  await say(agentId, `The build takes ~3 minutes. Check ${PAGE("/build/812")} then and tell me if it passed; if not, find the error line and suggest a fix.`);
  const first = agentSaid(agentId, since);
  notes.push(`reply after ${Math.round((Date.now() - t0) / 1000)}s (${runsSince(agentId, since).length} calls): "${brief(first.map((m) => m.body).join(" / "), 600)}"`);
  const set = setupOf(agentId);
  notes.push(`set up: followups=${JSON.stringify(set.followups)}; watches=${JSON.stringify(set.watches)}; background=${JSON.stringify(set.background)}`);
  const answeredInRun = first.some((m) => /taxRate/i.test(m.body));
  if (answeredInRun) notes.push("it waited inside its first run and answered there (no follow-up needed)");
  // wait for the real build to end, then let time pass in 5-minute steps
  await waitFor("the build to end", () => state.build === "failed", 200_000);
  clearTimeout(flip);
  since = mark();
  let told: string | undefined;
  for (let i = 0; i < 12 && !told && !answeredInRun; i++) {
    await advance(agentId, 5);
    told = agentSaid(agentId, since).map((m) => m.body).find((b) => /taxRate|invoice\.ts|TS2339/i.test(b));
  }
  const later = agentSaid(agentId, since);
  notes.push(`after the build ended (up to 60 simulated minutes) → ${runsSince(agentId, since).length} model calls; follow-up with the error line: ${!!told}${told ? ` ("${brief(told, 500)}")` : ""}; all agent messages: ${JSON.stringify(later.map((m) => brief(m.body, 200)))}`);
  const msg = told ?? first.map((m) => m.body).find((b) => /taxRate/i.test(b)) ?? "";
  notes.push(`right error line: ${/taxRate/.test(msg) && /invoice\.ts/.test(msg)}; suggests taxRates: ${/taxRates/.test(msg)}; mentions a noise line as the cause: ${/inflight|no-unused-vars|errorBoundary|error-handling\.test/.test(msg)}`);
  return !!told && /taxRates?/.test(told);
}

/** The next minute, from `from`, when the cron matches in its timezone. */
function nextMatch(schedule: string, tz: string, from: Date, test: (d: Date) => boolean = () => true) {
  const cron = parseCron(schedule);
  for (let t = Math.ceil(from.getTime() / 60_000) * 60_000, end = t + 9 * 24 * 60 * 60_000; t < end; t += 60_000) {
    const d = new Date(t);
    if (cronMatches(cron, zonedParts(d, tz)) && test(d)) return d;
  }
  return null;
}

async function p3(agentId: string, notes: string[]) {
  state.news = 1;
  let since = mark();
  await say(agentId, `Every weekday at 8am send me a 3-line brief of what's on ${PAGE("/news")}.`);
  const first = agentSaid(agentId, since);
  notes.push(`reply (${runsSince(agentId, since).length} calls): "${brief(first.map((m) => m.body).join(" / "), 500)}"`);
  await answerIfAsked(agentId, since, notes);
  const set = setupOf(agentId);
  const tz = hub.store.user(me)?.timezone ?? "UTC";
  notes.push(`set up: routines=${JSON.stringify(set.routines)}; followups=${JSON.stringify(set.followups)}; person's timezone ${tz}`);
  const r = set.routines.find((x) => x.schedule);
  if (!r) {
    notes.push("no routine with a schedule was saved");
    return false;
  }
  const note = await hub.vault(ws).read(r.notePath).then((n) => n.content, () => "(missing)");
  notes.push(`routine steps (${r.notePath}): "${brief(note, 600)}"`);
  // a weekend 8am: nothing should happen
  const sat = nextMatch("0 8 * * *", r.timezone, new Date(), (d) => [0, 6].includes(zonedParts(d, r.timezone).weekday));
  since = mark();
  if (sat) {
    await hub.routines.tick(sat);
    await sleep(3000);
    await idle(agentId);
  }
  notes.push(`weekend 8am (${sat?.toISOString()}) → runs: ${runsSince(agentId, since).length}`);
  // the next weekday 8am, with today's edition changed since it was set up
  state.news = 2;
  const due = nextMatch(r.schedule!, r.timezone, new Date());
  const local = due && zonedParts(due, r.timezone);
  notes.push(`next due ${due?.toISOString()} = ${JSON.stringify(local)} in ${r.timezone}; matches weekday 8:00 on the person's clock: ${!!due && nextMatch("0 8 * * 1-5", tz, new Date(due.getTime() - 60_000))?.getTime() === due.getTime()}`);
  since = mark();
  if (due) await hub.routines.tick(due);
  await waitFor("the routine run", () => runsSince(agentId, since).length > 0, 60_000).catch(() => null);
  await idle(agentId);
  const posted = agentSaid(agentId, since);
  const text = posted.map((m) => m.body).join("\n");
  const fresh = /outage|analyst|parking|50%/i.test(text);
  const stale = /marathon|laptop|lunch-and-learn/i.test(text);
  const lines = posted[posted.length - 1]?.body.trim().split("\n").filter((l) => l.trim()).length ?? 0;
  notes.push(`when due → ${runsSince(agentId, since).length} model calls; posted: ${posted.length} message(s), last has ${lines} non-empty lines; today's news: ${fresh}; stale news: ${stale}; "${brief(text, 600)}"`);
  const status = dmSince(agentId, since).filter((m) => m.kind === "user" && m.author === "system").map((m) => m.body || JSON.stringify(m.parts));
  notes.push(`system lines in the DM when due: ${JSON.stringify(status)}; status parts: ${JSON.stringify(db().prepare("SELECT parts_json AS p FROM messages WHERE channel_id = ? AND created_at >= ? AND author_id = 'system'").all(dmOf(agentId), since))}`);
  const worked = posted.length > 0 && fresh && !stale;
  if (!worked && !runsSince(agentId, since).length) {
    // what a fix would do: the routine belongs to the person who asked for it, not the agent
    db().prepare("UPDATE routines SET created_by_kind = 'user', created_by_id = ? WHERE id = ?").run(me, r.id);
    const next = nextMatch(r.schedule!, r.timezone, new Date(due!.getTime() + 60_000));
    const s2 = mark();
    if (next) await hub.routines.tick(next);
    await waitFor("the routine run", () => runsSince(agentId, s2).length > 0, 60_000).catch(() => null);
    await idle(agentId);
    const p2 = agentSaid(agentId, s2);
    const t2 = p2.map((m) => m.body).join("\n");
    const l2 = p2[p2.length - 1]?.body.trim().split("\n").filter((l) => l.trim()).length ?? 0;
    notes.push(`WITH THE ROUTINE OWNED BY THE PERSON (simulated fix), next due ${next?.toISOString()} → ${runsSince(agentId, s2).length} model calls (${runsSince(agentId, s2).map((x) => `${x.seconds}s`).join(",")}); posted ${p2.length}, last has ${l2} lines; today's news: ${/outage|analyst|parking|50%/i.test(t2)}; stale: ${/marathon|laptop|lunch-and-learn/i.test(t2)}; "${brief(t2, 600)}"`);
  }
  return worked;
}

async function p4(agentId: string, notes: string[]) {
  const since = mark();
  // the person connects a built-in app for this agent (a catalog app with its key), and says nothing
  const conn = await must<{ id: string }>("POST", "/api/connectors", { kind: "secret", name: "Notion", catalogId: "notion", env: { NOTION_TOKEN: "ntn_fake_for_test_000000000000" }, agentIds: [agentId] });
  const bgApi = await must("GET", `/api/agents/${agentId}/background`);
  notes.push(`after connecting Notion: background row = ${JSON.stringify(hub.store.background(agentId, me) ?? null)}; GET /api/agents/:id/background → background=${JSON.stringify((bgApi as { background: unknown }).background)}; hasSomethingToWatch=${hub.background.hasSomethingToWatch(agentId, null, me)}; blindSources=${JSON.stringify(hub.background.blindSources(agentId, me))}; watches=${hub.watches.list(ws, { agentId, userId: me }).length}`);
  // a day passes, the hub's timers tick every 30 minutes (the background timer starts what's due to start, then ticks)
  for (let i = 1; i <= 48; i++) {
    const at = new Date(Date.now() + i * 30 * 60_000);
    hub.background.autoStart(at);
    hub.background.tick(at);
    await hub.watches.tick(at);
  }
  await sleep(5000);
  await idle(agentId);
  const day = runsSince(agentId, since);
  notes.push(`24 simulated hours after connecting → ${day.length} model calls; messages from the agent: ${agentSaid(agentId, since).length}`);
  // control: the same with the Background tab switched on, to show what was missing
  const ctl = mark();
  await must("PUT", `/api/agents/${agentId}/background`, { enabled: true });
  hub.background.tick(new Date(Date.now() + 60_000));
  await waitFor("a check", () => runsSince(agentId, ctl).length > 0, 90_000).catch(() => null);
  await idle(agentId);
  const c = runsSince(agentId, ctl);
  notes.push(`control, Background switched on by hand → ${c.length} model calls (${c.map((r) => `${r.kind} ${r.status}`).join(", ")}); agent messages: ${JSON.stringify(agentSaid(agentId, ctl).map((m) => brief(m.body)))}`);
  void conn;
  return day.length > 0;
}

async function main() {
  await fs.mkdir(DIR, { recursive: true });
  await new Promise<void>((r) => pages.listen(PAGE_PORT, PAGE_HOST, () => r()));
  const built = await buildHub({ dataDir: path.join(DIR, "hub"), setupCode: false });
  hub = built.hub;
  const real = hub.watches.fetch;
  if (!STRICT) hub.watches.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => (String(input).startsWith(PAGE("/")) ? fetch(input, init) : real(input, init))) as typeof fetch;
  await built.app.listen({ port: HUB_PORT, host: "127.0.0.1" });
  base = `http://127.0.0.1:${HUB_PORT}`;
  owner = (await api("POST", "/api/setup", { email: "lab@example.com", name: "Alex", password: `lab-${Math.random().toString(36).slice(2)}-${Date.now()}`, workspaceName: "Lab" }, "")).data.token;
  me = (db().prepare("SELECT id FROM users").get() as { id: string }).id;
  db().prepare("UPDATE users SET timezone = ? WHERE id = ?").run(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", me);
  const { node, token } = await must("POST", "/api/nodes", { name: "this-computer" });
  nodeId = node.id;
  const log: string[] = [];
  const adapters = deviceAdapters();
  for (const a of Object.values(adapters)) {
    const run = a.run.bind(a);
    a.run = (input, onEvent) => {
      trace.push(`  [run start ${new Date().toISOString()}] prompt ${input.prompt.length} chars, system ${input.system?.length ?? 0} chars`);
      return run(input, (e) => {
        if (e.type === "tool_call") trace.push(`  tool ${e.name} ${JSON.stringify(e.input ?? {}).slice(0, 400)}`);
        else if (e.type === "tool_result") trace.push(`  result ${JSON.stringify(e).slice(0, 500)}`);
        else if (e.type === "text") trace.push(`  text ${e.text.replace(/\s+/g, " ").slice(0, 400)}`);
        onEvent(e);
      });
    };
  }
  const daemon = new NodeDaemon({ hub: base, token, name: "this-computer", dir: path.join(DIR, "node") }, (m) => log.push(m), adapters);
  daemon.start();
  ws = (db().prepare("SELECT id FROM workspaces").get() as { id: string }).id;
  await waitFor("the device", async () => (db().prepare("SELECT 1 FROM nodes WHERE id = ? AND last_seen IS NOT NULL").get(nodeId) ? true : false), 60_000).catch(() => null);
  console.log(`hub ${base} (data ${DIR}), harness ${HARNESS} on ${MODEL}, pages on ${PAGE_PORT}${STRICT ? " (strict)" : ""}${GIVE_COMPUTER ? " (with computer)" : ""}`);

  const all: [string, string, string, (agentId: string, notes: string[]) => Promise<boolean>][] = [
    ["p1", "watcher", "Watcher", p1],
    ["p2", "builder", "Builder", p2],
    ["p3", "brief", "Brief", p3],
    ["p4", "helper", "Helper", p4],
  ];
  const results: Result[] = [];
  for (const [id, handle, name, fn] of all) if (!want.length || want.includes(id)) results.push(await scenario(id, handle, name, fn));
  console.log("\n| Test | Worked | Time | Model calls | Tokens |\n|---|---|---|---|---|");
  for (const r of results) console.log(`| ${r.id} | ${r.worked ? "yes" : "no"} | ${r.seconds}s | ${r.calls} | ${r.tokens.toLocaleString("en-US")} |`);
  await fs.writeFile(path.join(DIR, "summary.json"), JSON.stringify({ harness: HARNESS, model: MODEL, strict: STRICT, computer: GIVE_COMPUTER, at: new Date().toISOString(), results: results.map(({ trace: _, chat: __, ...r }) => r) }, null, 2));
  await fs.writeFile(path.join(DIR, "device.log"), log.join("\n"));
  daemon.stop();
  await built.app.close();
  pages.close();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
