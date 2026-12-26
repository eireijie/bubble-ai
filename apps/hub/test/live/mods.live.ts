/**
 * Can a real agent build a mod from bubble_guide and mod_check alone? A throwaway hub, a device on
 * this computer with VMs off, an agent with no computer, and one plain request. A "yes" is then given
 * on its card as the owner and the installed mod is run. Not part of `npm test`: run it by hand.
 *
 *   npx tsx apps/hub/test/live/mods.live.ts             # Codex on its small model
 *   LIVE_ASK="…" LIVE_MODEL=… npx tsx …
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deviceAdapters } from "@bubble-ai/adapters";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";
import { Mods } from "../../src/mods.ts";

const HARNESS = process.env.LIVE_HARNESS ?? "codex";
const MODEL = process.env.LIVE_MODEL ?? (HARNESS === "codex" ? "gpt-6-luna" : "haiku");
const ASK = process.env.LIVE_ASK ?? "Make me a small mod for Bubble AI for my standup: I type what I did, it adds it as a new line to the note shared/standup.md and shows me the note. Send it to me to approve when it works.";
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|WISP_|BUBBLE_)/.test(k)) delete process.env[k];
const TIMEOUT_MS = Number(process.env.LIVE_RUN_TIMEOUT_MS ?? 8 * 60_000);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-mods-live-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  const hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  let owner = "";
  let worked = !!process.env.LIVE_ASK;
  const api = async <T = any>(method: string, url: string, body?: unknown): Promise<T> => {
    const res = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(owner ? { authorization: `Bearer ${owner}` } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
    const data = (await res.json()) as T;
    if (res.status >= 300) throw new Error(`${method} ${url} → ${res.status} ${JSON.stringify(data)}`);
    return data;
  };
  owner = (await api("POST", "/api/setup", { email: "lab@example.com", name: "Alex", password: `lab-${Date.now()}-pw`, features: "everything", workspaceName: "Lab" })).token;
  const { node, token } = await api("POST", "/api/nodes", { name: "this-computer" });

  const calls: string[] = [];
  const adapters = deviceAdapters();
  for (const a of Object.values(adapters)) {
    const run = a.run.bind(a);
    a.run = (input, onEvent) =>
      run(input, (e) => {
        calls.push(JSON.stringify(e));
        onEvent(e);
      });
  }
  // no VMs and no Apple apps: this only needs the harness and Bubble AI's own tools
  const nodeDir = path.join(dir, "node");
  const computers = new ComputerHost({ dir: nodeDir, log: () => {} });
  computers.capabilities = async () => ({ platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" } });
  const daemon = new NodeDaemon({ hub: base, token, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, () => {}, adapters, computers);
  Object.assign(daemon, { apple: null });
  daemon.start();
  const started = Date.now();
  try {
    const agent = await api("POST", "/api/agents", { handle: "maker", name: "Maker", harness: HARNESS, model: MODEL, nodeId: node.id, computerId: null, settings: { headless: true }, greet: "later" });
    while ((await api<{ status: string }[]>("GET", "/api/agents")).some((a) => a.status === "offline")) {
      if (Date.now() - started > 90_000) throw new Error("the device never connected");
      await sleep(500);
    }
    console.log(`${HARNESS} on ${MODEL}, hub ${base}, data ${dir}`);
    const dm = hub.store.dmChannel(hub.store.agent(agent.id)!.workspaceId, (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id, agent.id);
    await api("POST", `/api/channels/${dm.id}/messages`, { body: ASK });
    const ws = hub.store.agent(agent.id)!.workspaceId;
    const proposed = () => hub.store.approvals(ws, "pending").find((a) => a.mod);
    const busy = () => !!hub.store.db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get();
    await sleep(3000);
    while (busy() && Date.now() - started < TIMEOUT_MS) await sleep(1000);

    const said = () => hub.store.messages(dm.id, { limit: 20 }).filter((m) => m.author.kind === "agent").map((m) => m.body);
    console.log(`\nagent said:\n${said().join("\n---\n")}`);
    const card = proposed();
    console.log(`\nproposed: ${card ? card.summary : "NOTHING"} after ${Math.round((Date.now() - started) / 1000)}s`);
    if (card) {
      console.log(card.details);
      await api("POST", `/api/approvals/${card.id}/decide`, { approve: true });
      const mod = new Mods(hub.store.db).get(ws, card.mod!.id)!;
      console.log(`\ninstalled ${mod.package.id} ${mod.package.version}, grants ${mod.grants.join(", ") || "none"}`);
      const open = await api("POST", `/api/mods/${mod.package.id}/run`, {});
      console.log("open →", JSON.stringify(open));
      if (open.actions[0]) {
        const fields = Object.fromEntries(open.fields.map((f: { id: string }) => [f.id, "Wrote the report"]));
        const act = await api("POST", `/api/mods/${mod.package.id}/run`, { event: open.actions[0].id, fields, }).catch((e: Error) => e.message);
        console.log(`${open.actions[0].id} →`, JSON.stringify(act));
        const note: string = await api("GET", "/api/vault/note?path=shared%2Fstandup.md").then((n) => n.content).catch((e: Error) => e.message);
        console.log("shared/standup.md →", JSON.stringify(note));
        // the plain request is checked by what's in the note; another LIVE_ASK is for reading
        if (!process.env.LIVE_ASK) worked = note.split("\n").some((l) => /^[-*\s\d:.,]*.*Wrote the report\s*$/.test(l)) && !note.includes("\\n");
      }
      // let the agent answer the yes before closing
      await sleep(3000);
      while (busy() && Date.now() - started < TIMEOUT_MS) await sleep(1000);
    }
    const tools = calls.map((c) => /(bubble_guide|mod_check|mod_propose|mod_run|mod_list)/.exec(c)?.[1]).filter(Boolean);
    console.log(`\ntool events: ${tools.join(" ")}`);
    await fs.writeFile(path.join(dir, "trace.jsonl"), calls.join("\n"));
  } finally {
    await daemon.stop();
    await built.app.close();
  }
  console.log(worked ? "worked" : "DID NOT WORK");
  process.exit(worked ? 0 : 1);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
