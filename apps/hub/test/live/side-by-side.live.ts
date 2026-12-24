/**
 * One agent on two things at once, with a real AI app. Not part of `npm test` (it spends a few
 * thousand tokens): run it by hand.
 *
 *   npx tsx apps/hub/test/live/side-by-side.live.ts                                   # Codex on its small model
 *   LIVE_HARNESS=claude-code LIVE_MODEL=haiku npx tsx apps/hub/test/live/side-by-side.live.ts
 *
 * The main chat gets something that takes a while (waiting on a command); a session is opened beside
 * it. The session has to answer while the main chat still works, with what the agent was told to
 * remember, and each answer has to land in its own place.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deviceAdapters } from "@bubble-ai/adapters";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";

const HARNESS = process.env.LIVE_HARNESS ?? "codex";
const MODEL = process.env.LIVE_MODEL ?? (HARNESS === "claude-code" ? "haiku" : "gpt-6-luna");
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)/.test(k)) delete process.env[k];
const LIMIT = Number(process.env.LIVE_TIMEOUT_MS ?? 10 * 60_000);

const dir = await fs.mkdtemp(path.join(os.tmpdir(), "side-by-side-"));
const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
await app.listen({ port: 0, host: "127.0.0.1" });
const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
let token = "";
const api = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(base + url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = (await r.json().catch(() => null)) as any;
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status} ${JSON.stringify(data)}`);
  return data;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T>(what: string, fn: () => Promise<T | false | null | undefined>): Promise<T> => {
  for (const end = Date.now() + LIMIT; Date.now() < end; await sleep(500)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`timed out waiting for ${what}`);
};
/** Never this person's own screen or apps: the agent gets a folder and its AI app, nothing else. */
class Host extends ComputerHost {
  override async capabilities() {
    return { ...(await super.capabilities()), screen: { ok: false, detail: "off" }, vm: { ok: false, detail: "off" } };
  }
}

let ok = true;
const check = (what: string, passed: boolean, more = "") => {
  ok &&= passed;
  console.log(`${passed ? "ok  " : "FAIL"} ${what}${more ? `: ${more}` : ""}`);
};
const nodeDir = path.join(dir, "node");
let daemon: NodeDaemon | undefined;
try {
  token = (await api("POST", "/api/setup", { email: "live@example.com", name: "Sam", password: "password123", features: "everything", workspaceName: "Test" })).token;
  const made = await api("POST", "/api/nodes", { name: "this-computer" });
  daemon = new NodeDaemon({ hub: base, token: made.token, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, () => {}, deviceAdapters(), new Host({ dir: nodeDir, log: () => {} }));
  Object.assign(daemon, { apple: null });
  daemon.start();
  await until("the device", async () => hub.isNodeOnline(made.node.id));
  const agent = await api("POST", "/api/agents", { handle: "scout", name: "Scout", harness: HARNESS, model: MODEL, nodeId: made.node.id, greet: "later", instructions: "The bakery's oven man is called Dale. Keep answers to one line." });
  const dm = hub.store.dmChannel(hub.store.agent(agent.id)!.workspaceId, (await api("GET", "/api/me")).user.id, agent.id).id;
  const since = Date.now();
  await api("POST", `/api/channels/${dm}/messages`, { body: "Run the shell command `sleep 30`, wait for it to finish, then answer with exactly: ORDER READY" });
  await until("the main chat to be at it", async () => (await api("GET", `/api/sessions?agent=${agent.id}`)).sessions.some((s: any) => !s.threadId && s.state === "working"));
  await sleep(3000);
  const { threadId } = await api("POST", `/api/agents/${agent.id}/sessions`, { text: "What's our oven man called? Answer with just the name." });
  const inside = async () => (await api("GET", `/api/channels/${dm}/messages?thread=${threadId}`)).messages.filter((m: any) => m.author.kind === "agent");
  const answer = await until("the session's answer", async () => (await inside())[0]);
  const between = (await api("GET", `/api/sessions?agent=${agent.id}`)).sessions;
  console.log(`the session answered after ${Math.round((Date.now() - since) / 1000)} s: ${answer.body}`);
  check("it answered while the main chat was still working", between.find((s: any) => !s.threadId)?.state === "working", between.map((s: any) => `${s.title.slice(0, 30)} = ${s.state}`).join(" | "));
  check("it knows what the agent knows", /dale/i.test(answer.body));
  const main = await until("the main chat's answer", async () => (await api("GET", `/api/channels/${dm}/messages`)).messages.find((m: any) => m.author.kind === "agent" && /ORDER READY/.test(m.body)));
  check("the main chat finished its own work", !!main, `${Math.round((Date.now() - since) / 1000)} s`);
  const top = (await api("GET", `/api/channels/${dm}/messages`)).messages.map((m: any) => m.body).join("\n");
  check("neither answer landed in the other", !/oven man/.test(top) && !(await inside()).some((m: any) => /ORDER READY/.test(m.body)));
} catch (e) {
  check("ran to the end", false, (e as Error).message);
} finally {
  await daemon?.stop(2000);
  await app.close();
  await fs.rm(dir, { recursive: true, force: true });
}
console.log(ok ? "WORKED" : "DID NOT WORK");
process.exit(ok ? 0 : 1);
