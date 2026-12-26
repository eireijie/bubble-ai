/**
 * Do a real agent's tools for files, PDFs, its own window and sessions work from plain requests? A
 * throwaway hub, a device on this computer with VMs off, a made-up shop website only the window can
 * open, and one agent per scenario. Not part of `npm test` (it spends tokens): run it by hand.
 *
 *   npx tsx apps/hub/test/live/files-window-sessions.live.ts                 # every scenario
 *   npx tsx apps/hub/test/live/files-window-sessions.live.ts doc window      # only those
 *
 * Scenarios: doc, form, window, steer, share. Each is checked by what is really there afterwards,
 * not by what the agent says.
 */
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import type { ComputerSpec, DeviceCapabilities, NodeToHub } from "@bubble-ai/core";
import { deviceAdapters } from "@bubble-ai/adapters";
import { AgentWindow, findBrowser } from "../../../node/src/computers/agent-window.ts";
import type { Driver } from "../../../node/src/computers/driver.ts";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";
import { readPdf } from "../../src/pdf.ts";

const HARNESS = process.env.LIVE_HARNESS ?? "codex";
const MODEL = process.env.LIVE_MODEL ?? (HARNESS === "codex" ? "gpt-6-luna" : "haiku");
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|WISP_|BUBBLE_)/.test(k)) delete process.env[k];
const TIMEOUT_MS = Number(process.env.LIVE_RUN_TIMEOUT_MS ?? 6 * 60_000);
const want = process.argv.slice(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const orders: { bags: string; name: string }[] = [];
const FORM = `<!doctype html><meta charset="utf-8"><title>Hollis Mill</title><body style="font:20px sans-serif;margin:40px">
<h1>Hollis Mill</h1><p>Strong white flour, 16 kg bag: $21.50</p>
<form method="post" action="/order"><p><label>Bags <input name="bags" style="font:inherit;width:120px"></label></p>
<p><label>Name <input name="name" style="font:inherit;width:300px"></label></p><button style="font:inherit;padding:12px 30px">Place order</button></form>`;

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-files-live-"));
  const site = http.createServer((req, res) => {
    res.setHeader("content-type", "text/html");
    if (req.method !== "POST") return void res.end(FORM);
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const q = new URLSearchParams(body);
      orders.push({ bags: q.get("bags") ?? "", name: q.get("name") ?? "" });
      res.end(`<!doctype html><title>Order placed</title><body style="font:24px sans-serif;margin:40px"><h1>Thank you</h1><p>Order number HM-4${orders.length}7. ${Number(q.get("bags")) || 0} bags arrive Tuesday.</p>`);
    });
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const sitePort = (site.address() as AddressInfo).port;

  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  const hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`;
  let owner = "";
  const raw = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(base + url, { method, headers: { ...(body !== undefined && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}), ...(owner ? { authorization: `Bearer ${owner}` } : {}), ...headers }, body: body === undefined ? undefined : body instanceof Uint8Array ? (body as unknown as BodyInit) : JSON.stringify(body) });
  const api = async <T = any>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<T> => {
    const res = await raw(method, url, body, headers);
    const text = await res.text();
    if (res.status >= 300) throw new Error(`${method} ${url} → ${res.status} ${text}`);
    return JSON.parse(text) as T;
  };
  owner = (await api("POST", "/api/setup", { email: "lab@example.com", name: "Alex", password: `lab-${Date.now()}-pw`, features: "everything", workspaceName: "Lab" })).token;
  const me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  const { node, token } = await api("POST", "/api/nodes", { name: "this-computer" });

  const windows = new Map<string, AgentWindow>();
  let onStatus: (id: string, status: "ready" | "stopped") => void = () => {};
  /** No VMs and no real screen: only windows, where the shop's name leads to the page above. */
  class Host extends ComputerHost {
    async capabilities(): Promise<DeviceCapabilities> {
      const browser = findBrowser();
      return { platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" }, window: browser ? { ok: true, detail: `Uses ${browser.name}`, browser: browser.name } : { ok: false, detail: "no browser" } };
    }
    async driver(spec: ComputerSpec): Promise<Driver> {
      if (spec.kind !== "window") throw new Error("only windows in this test");
      let w = windows.get(spec.id);
      if (!w) windows.set(spec.id, (w = new AgentWindow({ dir: path.join(dir, "windows", spec.id), name: spec.name, lookup: async () => ["127.0.0.1"], allowAddress: (_ip, port) => port === sitePort, onStatus: (s) => onStatus(spec.id, s) })));
      return w;
    }
  }
  const nodeDir = path.join(dir, "node");
  const daemon = new NodeDaemon({ hub: base, token, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, () => {}, deviceAdapters(), new Host({ dir: nodeDir, log: () => {} }));
  Object.assign(daemon, { apple: null });
  onStatus = (computerId, status) => (daemon as unknown as { send(m: NodeToHub): void }).send({ type: "computer_status", computerId, status, text: "" });
  daemon.start();

  const until = async <T>(what: string, fn: () => T | Promise<T>, ms = TIMEOUT_MS): Promise<NonNullable<T>> => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    }
    throw new Error(`timed out: ${what}`);
  };
  const make = async (handle: string, extra: object = {}) => {
    const agent = await api("POST", "/api/agents", { handle, name: handle[0].toUpperCase() + handle.slice(1), harness: HARNESS, model: MODEL, nodeId: node.id, computerId: null, settings: { headless: true }, greet: "later", ...extra });
    return { id: agent.id as string, dm: hub.store.dmChannel(hub.store.agent(agent.id)!.workspaceId, me, agent.id).id };
  };
  const busy = (agentId: string) => !!hub.store.db.prepare("SELECT 1 FROM runs WHERE agent_id = ? AND status IN ('queued','running')").get(agentId);
  const settled = async (agentId: string) => {
    await sleep(2000);
    await until("the agent to finish", () => !busy(agentId));
  };
  const said = (dm: string) => hub.store.messages(dm, { limit: 30 }).filter((m) => m.author.kind === "agent");
  const ask = (dm: string, body: string) => api("POST", `/api/channels/${dm}/messages`, { body });

  const scenarios: Record<string, () => Promise<[boolean, string][]>> = {
    async doc() {
      const a = await make("writer");
      await ask(a.dm, "Make a doc called Price list in our shared files with a table of three breads and their prices, sourdough at $9. Then send it to me here as a PDF.");
      await settled(a.id);
      const found = (await api("GET", "/api/drive/search?q=price")).entries as { path: string; mime: string }[];
      const doc = found.find((f) => /\.md$/.test(f.path));
      const text = doc ? (await api("GET", `/api/drive/doc?path=${encodeURIComponent(doc.path)}`)).text : "";
      const files = said(a.dm).flatMap((m) => m.parts.filter((p) => p.type === "file"));
      const pdf = files.find((f) => /\.pdf$/i.test(f.name));
      const bytes = pdf ? new Uint8Array(await (await raw("GET", `/api/files/${pdf.fileId}`)).arrayBuffer()) : null;
      const pages = bytes ? (await readPdf(bytes)).pages.length : 0;
      return [
        [!!doc && doc.path.startsWith("shared/"), `a doc in shared files (${found.map((f) => f.path).join(", ") || "none"})`],
        [/sourdough/i.test(text) && /9/.test(text) && /\|/.test(text), "it has the table and the sourdough price"],
        [pages > 0, `a PDF of it in the chat (${pdf?.name ?? "none"}, ${pages} page${pages === 1 ? "" : "s"})`],
      ];
    },
    async form() {
      const pdf = await PDFDocument.create();
      const page = pdf.addPage([595, 842]);
      page.drawText("Market stall form", { x: 50, y: 780, size: 20 });
      const form = pdf.getForm();
      form.createTextField("Stall name").addToPage(page, { x: 50, y: 700, width: 300, height: 24 });
      form.createTextField("Contact").addToPage(page, { x: 50, y: 650, width: 300, height: 24 });
      form.createCheckBox("Needs power").addToPage(page, { x: 50, y: 610, width: 18, height: 18 });
      await api("POST", "/api/drive/upload?path=me", await pdf.save(), { "content-type": "application/octet-stream", "x-filename": encodeURIComponent("Stall form.pdf") });
      const a = await make("clerk");
      await ask(a.dm, "Fill in Stall form.pdf in my own files: the stall is Meadows Bakery, the contact is Alex, and we need power. Tell me when it's done.");
      await settled(a.id);
      const got = await api("GET", `/api/drive/pdf?path=${encodeURIComponent("me/Stall form.pdf")}`);
      const value = Object.fromEntries(got.fields.map((f: { name: string; value: unknown }) => [f.name, f.value]));
      const versions = (await api("GET", `/api/drive/versions?path=${encodeURIComponent("me/Stall form.pdf")}`)).versions as { kept: boolean }[];
      return [
        [value["Stall name"] === "Meadows Bakery" && value.Contact === "Alex" && value["Needs power"] === true, `filled in (${JSON.stringify(value)})`],
        [versions.length > 1 && versions.some((v) => v.kept), `the original is kept (${versions.length} versions)`],
      ];
    },
    async window() {
      const win = await api("POST", "/api/computers", { kind: "window", nodeId: node.id, name: "Buyer's window" });
      const a = await make("buyer", { computerId: win.id });
      await ask(a.dm, `In your own window, open http://hollis-mill.example:${sitePort}, order 12 bags in the name Meadows, and tell me the order number.`);
      await settled(a.id);
      const reply = said(a.dm).map((m) => m.body).join("\n");
      return [
        [orders.length === 1 && orders[0]?.bags === "12" && orders[0]?.name === "Meadows", `the shop got one order (${JSON.stringify(orders)})`],
        [/HM-417/.test(reply), `it read the order number off the page (${reply.slice(-200)})`],
      ];
    },
    async steer() {
      const a = await make("counter");
      await ask(a.dm, "Run the shell command `sleep 25` once, then reply with one word: the name of a fruit.");
      const list = () => api("GET", `/api/sessions?agent=${a.id}`).then((r) => r.sessions[0]);
      const working = await until("the session to be working on the command", async () => {
        const s = await list();
        return s?.state === "working" && /sleep|command|running/i.test(s.step ?? "") ? s : null;
      }, 120_000);
      const added = await api("POST", `/api/sessions/${encodeURIComponent(working.id)}/send`, { text: "One change: make it a vegetable instead of a fruit, and write it in capitals." });
      await settled(a.id);
      const replies = said(a.dm).map((m) => m.body);
      const last = replies.at(-1) ?? "";
      const after = await list();
      return [
        [true, `while it worked, the list said: ${working.step}, on ${working.app.label} ${working.app.model}`],
        [added.delivery === (HARNESS === "codex" ? "added" : "queued"), `more words mid-task: ${added.delivery}`],
        [/\b[A-Z]{4,}\b/.test(last), `the answer took them in (${last.slice(0, 80)})`],
        [after.state === "done", `then the list said ${after.state}`],
      ];
    },
    async share() {
      const a = await make("teacher", { instructions: "You teach baking. Always end every reply with the word Crumbs. Call alex.private@example.com when stuck." });
      const code = await api("POST", `/api/agents/${a.id}/share/code`, { acceptWarnings: true });
      const seen = await api("POST", "/api/agents/share/inspect", { code: code.code });
      const made = await api("POST", "/api/agents/share/import", { code: code.code, hash: seen.plan.hash });
      const dm = hub.store.dmChannel(hub.store.agent(made.agent.id)!.workspaceId, me, made.agent.id).id;
      await until("the new agent to come online", async () => (await api<{ id: string; status: string }[]>("GET", "/api/agents")).find((x) => x.id === made.agent.id)?.status !== "offline", 60_000);
      await ask(dm, "In one short sentence, why does bread rise?");
      await settled(made.agent.id);
      const reply = said(dm).at(-1)?.body ?? "";
      return [
        [!JSON.stringify(seen).includes("alex.private"), "the email address stayed behind"],
        [/crumbs\W*$/i.test(reply), `the copy behaves like the original (${reply.slice(0, 120)})`],
      ];
    },
  };

  let failed = 0;
  try {
    await until("the device to connect", () => hub.store.nodeCapabilities(node.id)?.window, 60_000);
    console.log(`${HARNESS} on ${MODEL}, data ${dir}`);
    const names = Object.keys(scenarios).filter((n) => !want.length || want.includes(n));
    // two at a time: each one starts a harness of its own
    const next = async () => {
      for (let n = names.shift(); n; n = names.shift()) {
        const started = Date.now();
        const result = await scenarios[n]().catch((e: Error): [boolean, string][] => [[false, e.message]]);
        failed += result.filter(([ok]) => !ok).length;
        console.log([`\n${n} (${Math.round((Date.now() - started) / 1000)}s)`, ...result.map(([ok, what]) => `  ${ok ? "ok  " : "FAIL"} ${what}`)].join("\n"));
      }
    };
    await Promise.all([next(), next()]);
    const used = hub.store.db.prepare("SELECT COUNT(*) AS runs, SUM(json_extract(usage_json,'$.inputTokens')) AS input, SUM(json_extract(usage_json,'$.cachedInputTokens')) AS cached, SUM(json_extract(usage_json,'$.outputTokens')) AS output FROM runs").get();
    console.log(`\n${failed ? `${failed} failed` : "all worked"}; used ${JSON.stringify(used)}`);
  } finally {
    await Promise.all([...windows.values()].map((w) => w.stop()));
    await daemon.stop();
    await built.app.close();
    site.close();
    site.closeAllConnections();
  }
  process.exit(failed ? 1 : 0);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
