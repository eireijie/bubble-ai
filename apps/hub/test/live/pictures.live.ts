/**
 * Does a real model see a picture sent with a message, without opening it first, and what does that
 * save? A throwaway hub and device on this computer; each harness gets a made-up picture with a random
 * word on it, once shown with the message and once left as a file to open (how it was before). Not
 * part of `npm test` (it spends tokens, and a Mac draws the picture): run it by hand.
 *
 *   npx tsx apps/hub/test/live/pictures.live.ts codex hermes
 *   LIVE_KEPT=1 npx tsx apps/hub/test/live/pictures.live.ts hermes     # in a process kept between messages, shown only
 *   LIVE_ROUNDS=2 npx tsx …                                            # twice each
 *
 * Codex and Hermes run in folders of their own that only borrow this computer's sign-in, so nothing
 * else of its person's is read.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { DeviceCapabilities, MessagePart } from "@bubble-ai/core";
import { deviceAdapters, type HarnessAdapter } from "@bubble-ai/adapters";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";

const MODELS: Record<string, string> = { codex: "gpt-6-luna", "claude-code": "haiku", hermes: process.env.LIVE_HERMES_MODEL ?? "gpt-6-luna" };
for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|WISP_|BUBBLE_)/.test(k)) delete process.env[k];
process.env.BUBBLE_TAILSCALE = "/nonexistent";
const want = process.argv.slice(2).length ? process.argv.slice(2) : ["codex", "hermes"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const oneOf = (from: string) => from[Math.floor(Math.random() * from.length)];
/** Nothing a model could guess: "ZOKEXA". */
const word = () => [0, 1, 2].map(() => oneOf("BDFGHKLMNPRTXZ") + oneOf("AEOU")).join("");
const ROUNDS = Number(process.env.LIVE_ROUNDS ?? 1);

/** A PNG the size of a Mac's screen with the word in the middle, drawn by the Mac itself. */
async function picture(text: string, dir: string): Promise<Buffer> {
  const svg = path.join(dir, "word.svg");
  const png = path.join(dir, "word.png");
  await fs.writeFile(svg, `<svg xmlns="http://www.w3.org/2000/svg" width="2880" height="1800"><rect width="2880" height="1800" fill="#f4f4f4"/><text x="1440" y="980" font-family="Helvetica" font-size="220" text-anchor="middle" fill="#202020">${text}</text></svg>`);
  execFileSync("sips", ["-s", "format", "png", svg, "--out", png], { stdio: "ignore" });
  return fs.readFile(png);
}

/** No screen, window or VM: a plain agent. */
class Host extends ComputerHost {
  async capabilities(): Promise<DeviceCapabilities> {
    return { platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" }, window: { ok: false, detail: "off in this test" } };
  }
}

/** The harness's folder for this run: empty, but for the sign-in it borrows (a link, so a renewal lands where it belongs). */
async function borrow(harness: string, dir: string) {
  const real = path.join(os.homedir(), harness === "codex" ? ".codex" : ".hermes");
  const home = path.join(dir, `${harness}-home`);
  await fs.mkdir(home, { recursive: true });
  await fs.symlink(path.join(real, "auth.json"), path.join(home, "auth.json"));
  if (harness === "codex") process.env.CODEX_HOME = home;
  else {
    process.env.HERMES_HOME = home;
    await fs.writeFile(path.join(home, "config.yaml"), `model:\n  default: ${MODELS.hermes}\n  provider: openai-codex\n  base_url: https://chatgpt.com/backend-api/codex\n`);
  }
}

/** The same harness, never handed the picture: it opens the file, as it did before. */
const asFile = (a: HarnessAdapter): HarnessAdapter => ({ ...a, live: undefined, run: (input, on) => a.run({ ...input, images: undefined }, on) });
/** One process a message, so both ways are timed alike; LIVE_KEPT=1 keeps the app open between messages where it can be, as Bubble AI does. */
const shown = (a: HarnessAdapter): HarnessAdapter => (process.env.LIVE_KEPT ? a : { ...a, live: undefined });

async function measure(harness: string, way: "shown" | "opened") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-pictures-live-"));
  if (harness !== "claude-code") await borrow(harness, dir);
  const { app, hub } = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  let token = "";
  const api = async (method: string, url: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) => {
    const res = await fetch(base + url, { method, headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) });
    if (res.status >= 300) throw new Error(`${method} ${url} → ${res.status} ${await res.text()}`);
    return res.json() as Promise<any>;
  };
  token = (await api("POST", "/api/setup", { email: "lab@example.com", name: "Alex", password: `lab-${Date.now()}-pw`, workspaceName: "Lab" })).token;
  const me = (hub.store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  const { node, token: nodeToken } = await api("POST", "/api/nodes", { name: "this-computer" });
  const nodeDir = path.join(dir, "node");
  const adapters = deviceAdapters();
  adapters[harness] = (way === "shown" ? shown : asFile)(adapters[harness]);
  const daemon = new NodeDaemon({ hub: base, token: nodeToken, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, process.env.LIVE_LOG ? console.log : () => {}, adapters, new Host({ dir: nodeDir, log: () => {} } as never));
  Object.assign(daemon, { apple: null });
  daemon.start();
  try {
    await sleep(2000);
    const agent = await api("POST", "/api/agents", { handle: "scout", name: "Scout", harness, model: MODELS[harness], nodeId: node.id, computerId: null, settings: { headless: true }, greet: "later" });
    const dm = hub.store.dmChannel(hub.store.agent(agent.id)!.workspaceId, me, agent.id).id;
    // the first message starts everything; only the ones after it are timed
    const ask = async (body: string, parts: MessagePart[]) => {
      const before = hub.store.messages(dm, { limit: 50 }).filter((m) => m.author.kind === "agent").length;
      const at = Date.now();
      hub.postMessage({ channelId: dm, author: { kind: "user", id: me }, body, parts, typed: true });
      const runs = () => hub.store.db.prepare("SELECT status, error FROM runs WHERE agent_id = ? AND kind IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1").get(agent.id) as { status: string; error: string | null };
      for (const end = at + 240_000; Date.now() < end; await sleep(50)) {
        const r = runs();
        if (r.status === "failed") throw new Error(`${harness}: ${r.error}`);
        const said = hub.store.messages(dm, { limit: 50 }).filter((m) => m.author.kind === "agent");
        if (r.status === "done" && said.length > before) return { ms: Date.now() - at, said: said.at(-1)!.body, tools: said.at(-1)!.parts.flatMap((p) => (p.type === "tool_call" ? [p.name] : [])) };
      }
      throw new Error(`${harness} gave no answer in time`);
    };
    await ask("Say only: ready", []);
    for (const pointed of Array.from({ length: ROUNDS }, () => [false, true]).flat()) {
      const secret = word();
      const png = await picture(secret, dir);
      const file = await api("POST", "/api/files", png, { "content-type": "application/octet-stream", "x-filename": "sign.png", "x-mime-type": "image/png", "x-channel-id": dm });
      const whole = { x: 0, y: 0, width: 1, height: 1 };
      const parts: MessagePart[] = [{ type: "file", fileId: file.id, name: "sign.png" }];
      if (pointed) parts.push({ type: "screen", picks: [{ id: "p1", n: 1, name: "The sign", kind: "region", on: { kind: "mine" }, rect: whole, part: whole, fileId: file.id, sure: 1, at: new Date().toISOString() }] });
      const r = await ask(`${pointed ? "What does 1 say" : "What does this picture say"}? It isn't a real word: answer with only its letters, exactly as drawn.`, parts);
      const saw = r.said.toUpperCase().includes(secret);
      console.log(`${harness} ${MODELS[harness]}, ${pointed ? "pointed at" : "attached"}, ${way}: ${saw ? "read it" : "DID NOT read it"} (${secret} → ${JSON.stringify(r.said.slice(0, 60))}) in ${(r.ms / 1000).toFixed(1)} s, tools: ${r.tools.join(", ") || "none"}`);
      if (way === "shown" && !saw) process.exitCode = 1;
    }
  } finally {
    await daemon.stop?.();
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

for (const harness of want)
  for (const way of process.env.LIVE_KEPT ? (["shown"] as const) : (["shown", "opened"] as const))
    await measure(harness, way).catch((err) => {
      console.error(`${harness}, ${way}: ${(err as Error).message}`);
      process.exitCode = 1;
    });
process.exit();
