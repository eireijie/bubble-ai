// Live check (not part of the suite): a real hub and a real device daemon, with a stand-in harness.
// 1) a reply that takes longer than the lost-run grace and a "runs held" report survives;
// 2) a reply whose run message never reaches the device is ended, and the chat's next reply goes out.
// Run: BUBBLE_LIVE_DIR=<scratch> npx tsx apps/hub/test/lost-run.live.ts
import fs from "node:fs/promises";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { NodeDaemon } from "../../node/src/daemon.ts";
import type { HarnessAdapter } from "@bubble-ai/adapters";

const root = process.env.BUBBLE_LIVE_DIR!;
const t0 = Date.now();
const log = (m: string) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const slow: HarnessAdapter = {
  id: "codex", label: "Codex", binary: "node",
  async run(input) {
    const last = input.prompt.trim().split("\n").pop() ?? "";
    if (last.includes("long job")) await sleep(170_000);
    return { finalText: `done: ${last.slice(0, 80)}`, sessionId: null };
  },
};

const dataDir = path.join(root, "data");
await fs.mkdir(dataDir, { recursive: true });
const { app, hub } = await buildHub({ dataDir, setupCode: false });
await app.listen({ port: 0, host: "127.0.0.1" });
const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
let token = "";
const api = async (method: string, url: string, body?: unknown) => {
  const r = await fetch(base + url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return (await r.json()) as any;
};
token = (await api("POST", "/api/setup", { email: "me@example.com", name: "Alex", password: "password123", features: "everything", workspaceName: "Live" })).token;
const n = await api("POST", "/api/nodes", { name: "live-box" });
const agent = await api("POST", "/api/agents", { handle: "harvey", name: "Harvey", harness: "codex", nodeId: n.node.id });
const dm = await api("POST", `/api/dm/${agent.id}`);
const channels = await api("GET", "/api/channels");
const ch = dm?.id ?? channels.find((c: any) => c.kind === "dm")?.id;
log(`hub ${base}, DM ${ch}`);

const daemon = new NodeDaemon({ hub: base, token: n.token, name: "live-box", dir: path.join(root, "device"), harnessHome: path.join(root, "home") } as any, (m) => log(`device: ${m}`), { codex: slow });
// the stand-in for a run message lost on the way: the device never sees a run whose latest message says "vanish"
const onMessage = (daemon as any).onMessage.bind(daemon);
(daemon as any).onMessage = (msg: any) => (msg.type === "run" && (msg.run.prompt.trim().split("\n").pop() ?? "").includes("vanish") ? log("device: (dropped a run on the way)") : onMessage(msg));
void daemon.start();
await sleep(3000);

const runs = () => hub.store.db.prepare("SELECT id, status, error, substr(trigger_message_id,1,12) t FROM runs WHERE agent_id = ? AND kind IS NULL ORDER BY created_at").all(agent.id) as any[];
const replies = async () => ((await api("GET", `/api/channels/${ch}/messages`)).messages as any[]).filter((m) => m.author.id === agent.id).map((m) => m.body || m.parts.map((p: any) => p.text ?? p.type).join(" "));
const say = (body: string) => api("POST", `/api/channels/${ch}/messages`, { body });

if (!process.env.SKIP_LONG) {
  log("1) long job (170 s) in the DM");
  await say("please do the long job");
  await sleep(185_000);
}
log(`runs: ${JSON.stringify(runs())}`);
log(`replies: ${JSON.stringify(await replies())}`);

log("2) a run that never reaches the device, then two more messages");
await say("vanish please");
await sleep(2000);
await say("hey");
await say("bro");
log(`runs right after: ${JSON.stringify(runs())}`);
const until = Date.now() + 300_000;
while (Date.now() < until && !(await replies()).some((r) => r.includes("bro"))) await sleep(5000);
log(`runs: ${JSON.stringify(runs())}`);
log(`replies: ${JSON.stringify(await replies())}`);
await daemon.stop();
await app.close();
process.exit(0);
