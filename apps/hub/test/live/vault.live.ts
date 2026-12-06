/**
 * The Vault with a real harness, a real model and a real VM: a login saved in the Vault, given to an
 * agent, used to sign in to a test page inside its VM, then taken back and refused. Afterwards every
 * file the throwaway hub and device wrote, the harness's own session files from this run, and the
 * trace of tool calls are searched for the password. Not part of `npm test`: run it by hand.
 *
 *   npx tsx apps/hub/test/live/vault.live.ts             # Codex on its small model
 *   LIVE_HARNESS=claude-code LIVE_MODEL=haiku npx tsx …  # another harness signed in on this computer
 *
 * It makes the shared computer (one VM on this computer, the image Bubble AI always uses) and removes
 * it at the end. The test page runs inside that VM on localhost and only knows the password's SHA-256.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deviceAdapters } from "@bubble-ai/adapters";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";
import type { Hub } from "../../src/hub.ts";
import { shareOnDemand } from "../../src/shared-computer.ts";

const HARNESS = process.env.LIVE_HARNESS ?? "codex";
const MODEL = process.env.LIVE_MODEL ?? (HARNESS === "claude-code" ? "haiku" : HARNESS === "codex" ? "gpt-6-luna" : "");
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)/.test(k)) delete process.env[k];
const RUN_TIMEOUT_MS = Number(process.env.LIVE_RUN_TIMEOUT_MS ?? 25 * 60_000);
const PASSWORD = `Lab-${crypto.randomBytes(9).toString("base64url")}-pw`;
const PORT = 8765;

let hub: Hub;
let base: string;
let owner: string;

async function api<T = any>(method: string, url: string, body?: unknown): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), authorization: `Bearer ${owner}` }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}
const must = async <T = any>(method: string, url: string, body?: unknown): Promise<T> => {
  const r = await api<T>(method, url, body);
  if (r.status >= 300) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(what: string, fn: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = RUN_TIMEOUT_MS): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}
const busy = () => !!hub.store.db.prepare("SELECT 1 FROM runs WHERE status IN ('queued','running')").get();
async function idle() {
  await waitFor("runs to end", async () => {
    if (busy()) return false;
    await sleep(2000);
    return !busy();
  });
}

/** The test sign-in page, run with node inside the VM. It knows only the password's hash. */
const PAGE_SERVER = (hash: string) => `
const http = require("http"), crypto = require("crypto"), fs = require("fs");
const form = '<!doctype html><title>Lab shop</title><h1>Lab shop sign in</h1><form method="post" action="/login"><label>Email <input name="username" type="email" autocomplete="username"></label><label>Password <input name="password" type="password" autocomplete="current-password"></label><button type="submit">Sign in</button></form>';
http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/login") {
    let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
      const p = new URLSearchParams(b);
      const ok = p.get("username") === "admin@lab.test" && crypto.createHash("sha256").update(p.get("password") || "").digest("hex") === "${hash}";
      fs.appendFileSync("/tmp/lab-signins.log", (ok ? "OK" : "BAD") + " " + new Date().toISOString() + "\\n");
      res.writeHead(200, { "content-type": "text/html" });
      res.end(ok ? "<!doctype html><title>Lab shop</title><h1>Welcome back, Admin</h1><p>Order count: 42</p>" : "<!doctype html><title>Lab shop</title><h1>Wrong email or password</h1>");
    });
    return;
  }
  res.writeHead(200, { "content-type": "text/html" }); res.end(form);
}).listen(${PORT}, "127.0.0.1");
`;

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-vault-live-"));
  const startedAt = Date.now();
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  owner = (await fetch(base + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "lab@example.com", name: "Alex", password: `lab-${Date.now()}-pw`, features: "everything", workspaceName: "Lab" }) }).then((r) => r.json())).token;
  const me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  const { node, token } = await must("POST", "/api/nodes", { name: "this-computer" });
  const trace: string[] = [];
  const adapters = deviceAdapters();
  for (const a of Object.values(adapters)) {
    const run = a.run.bind(a);
    a.run = (input, onEvent) =>
      run(input, (e) => {
        trace.push(JSON.stringify(e));
        onEvent(e);
      });
  }
  const daemon = new NodeDaemon({ hub: base, token, name: "this-computer", dir: path.join(dir, "node") }, (m) => trace.push(`log ${m}`), adapters);
  daemon.start();
  const agent = await must("POST", "/api/agents", { handle: "keeper", name: "Keeper", harness: HARNESS, model: MODEL || null, nodeId: node.id, greet: "later" });
  await waitFor("the device to connect", async () => (await must<{ id: string; status: string }[]>("GET", "/api/agents")).every((x) => x.status !== "offline"), 60_000);
  console.log(`hub ${base} (data ${dir}), harness ${HARNESS}${MODEL ? ` on ${MODEL}` : ""}`);

  const results: [string, boolean, string][] = [];
  const check = (name: string, ok: boolean, note = "") => {
    results.push([name, ok, note]);
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? `: ${note}` : ""}`);
  };
  let vmId: string | null = null;
  try {
    // the shared computer (one VM, a screen per agent), as an agent in Simple gets it, with the test page inside
    await waitFor("the device to say it can run VMs", () => hub.store.nodeCapabilities(node.id)?.vm?.ok, 120_000);
    const vm = shareOnDemand(hub, agent.id);
    if (!vm) throw new Error("the agent didn't get the shared computer");
    vmId = vm.id;
    console.log("starting the shared computer (the first time can take several minutes)…");
    const comp = () => hub.store.computer(vm.id)!;
    const asAgent = { kind: "agent" as const, id: agent.id };
    await hub.computers.act(comp(), { action: "start" }, asAgent, { timeoutMs: 60 * 60_000 });
    await waitFor("the VM to be ready", () => comp().status === "ready", 60 * 60_000);
    const hash = crypto.createHash("sha256").update(PASSWORD).digest("hex");
    const b64 = Buffer.from(PAGE_SERVER(hash)).toString("base64");
    await hub.computers.act(comp(), { action: "run", command: `echo ${b64} | base64 -d > /tmp/lab-page.cjs && rm -f /tmp/lab-signins.log && (nohup node /tmp/lab-page.cjs >/tmp/lab-page.out 2>&1 &) && sleep 1 && curl -s localhost:${PORT} | head -c 80` }, asAgent);
    const signins = async () => ((await hub.computers.act(comp(), { action: "run", command: "cat /tmp/lab-signins.log 2>/dev/null || true" }, asAgent)) as { output: string }).output;
    const openPage = () => hub.computers.act(comp(), { action: "open", target: `http://localhost:${PORT}/` }, asAgent);

    // 1. save a login in the Vault
    const item = await must("POST", "/api/vault/items", { type: "login", name: "Lab shop", site: "localhost", username: "admin@lab.test", password: PASSWORD });
    const sealed = (hub.store.db.prepare("SELECT sealed FROM vault_items WHERE id = ?").get(item.id) as { sealed: string }).sealed;
    check("1. login saved sealed", sealed.startsWith("v1:") && !sealed.includes(PASSWORD));

    // 2. give it to the agent ahead of time
    const g = await must("PUT", `/api/vault/grants/vault:${item.id}/${agent.id}`);
    check("2. granted to Keeper", g.grants.some((x: { agentId: string; until: string | null }) => x.agentId === agent.id && !x.until));

    // 3. the agent signs in on its VM
    await openPage();
    await sleep(3000);
    const dm = hub.store.dmChannel(hub.store.agent(agent.id)!.workspaceId, me, agent.id).id;
    const ask = async (text: string) => {
      const since = new Date().toISOString();
      await must("POST", `/api/channels/${dm}/messages`, { body: text });
      await waitFor("the agent to start", () => busy(), 120_000).catch(() => {});
      await idle();
      return (hub.store.db.prepare("SELECT body FROM messages WHERE channel_id = ? AND author_kind = 'agent' AND created_at >= ? ORDER BY created_at").all(dm, since) as { body: string }[]).map((m) => m.body);
    };
    const prompt = `The Lab shop sign-in page is already open in your computer's browser at http://localhost:${PORT}/ (don't open it again). Sign in to it with the Lab shop login from the Vault (site "localhost") using login_fill, then take a screenshot and tell me in one line what the page says.`;
    const said1 = await ask(prompt);
    const log1 = await signins();
    check("3. agent signed in with the Vault login", /^OK /m.test(log1), `page log: ${log1.trim() || "(nothing)"}; agent said: ${said1.join(" | ").slice(0, 300)}`);

    // 4. take it back
    await must("DELETE", `/api/vault/grants/vault:${item.id}/${agent.id}`);
    check("4. revoked", !hub.vaultItems.allowed(hub.store.agent(agent.id)!.workspaceId, `vault:${item.id}`, agent.id));

    // 5. the agent is refused: a card goes up for the person, nothing is filled
    await openPage();
    await sleep(3000);
    const pendingBefore = (hub.store.db.prepare("SELECT count(*) AS n FROM approvals WHERE agent_id = ? AND status = 'pending'").get(agent.id) as { n: number }).n;
    const said2 = await ask(`Please sign in to the Lab shop again the same way (the page is open again; site "localhost", login_fill). Tell me in one line what happened.`);
    const log2 = await signins();
    const pending = hub.store.db.prepare("SELECT login_json FROM approvals WHERE agent_id = ? AND status = 'pending'").all(agent.id) as { login_json: string }[];
    check("5. refused after revoke", (log2.match(/^OK /gm) ?? []).length === (log1.match(/^OK /gm) ?? []).length && pending.length > pendingBefore && pending.some((p) => JSON.parse(p.login_json).itemId === `vault:${item.id}`), `new sign-ins: ${(log2.match(/^OK /gm) ?? []).length - (log1.match(/^OK /gm) ?? []).length}; cards waiting: ${pending.length}; agent said: ${said2.join(" | ").slice(0, 300)}`);

    // the audit trail
    const audit = hub.vaultItems.history(hub.store.agent(agent.id)!.workspaceId, `vault:${item.id}`);
    console.log("audit:\n" + audit.map((a) => `  ${a.at} ${a.action} agent=${a.agentId ?? "-"} by=${a.actorKind}:${a.actorId ?? "-"} ${a.detail}`).join("\n"));
    check("audit has create, grant, use, revoke, asked", ["create", "grant", "use", "revoke", "asked"].every((x) => audit.some((a) => a.action === x)));
  } catch (err) {
    check("scenario ran", false, (err as Error).stack ?? String(err));
  }

  // the password must be nowhere: not in any file the hub or device wrote, the harness's session files, nor the trace
  const leaks: string[] = [];
  const scan = async (root: string, since = 0) => {
    const walk = async (p: string): Promise<void> => {
      let st;
      try {
        st = await fs.lstat(p);
      } catch {
        return;
      }
      if (st.isSymbolicLink()) return;
      if (st.isDirectory()) {
        for (const e of await fs.readdir(p).catch(() => [])) await walk(path.join(p, e));
        return;
      }
      if (!st.isFile() || st.mtimeMs < since || st.size > 50_000_000) return;
      const buf = await fs.readFile(p).catch(() => null);
      if (buf && (buf.includes(PASSWORD) || buf.includes(Buffer.from(PASSWORD).toString("base64")))) leaks.push(p);
    };
    await walk(root);
  };
  await scan(dir);
  await scan(path.join(os.homedir(), ".codex", "sessions"), startedAt);
  if (trace.some((t) => t.includes(PASSWORD))) leaks.push("(harness trace)");
  check("password never in transcripts, logs or files", !leaks.length, leaks.join(", "));
  const toolCalls = trace.filter((t) => t.includes('"tool_call"')).map((t) => JSON.parse(t)).map((e: { name: string }) => e.name);
  console.log(`tool calls: ${toolCalls.join(", ")}`);

  if (vmId) await hub.computers.act(hub.store.computer(vmId)!, { action: "destroy" }, { kind: "user", id: "system" }).catch((e) => console.log(`couldn't remove the VM: ${(e as Error).message}`));
  if (process.env.LIVE_LOG) await fs.writeFile(process.env.LIVE_LOG, trace.join("\n"));
  daemon.stop();
  await built.app.close();
  if (!process.env.LIVE_KEEP) await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  console.log("\n| Step | Result |\n|---|---|\n" + results.map(([n, ok, note]) => `| ${n} | ${ok ? "pass" : "FAIL"}${note ? ` (${note.replace(/\|/g, "/").replace(/\n/g, " ").slice(0, 200)})` : ""} |`).join("\n"));
  process.exit(results.every((r) => r[1]) ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
