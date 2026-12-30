/**
 * What a new person does first, with real AI apps: make agents by giving only a name, tell one
 * something and have another know it, change an agent's AI, add an app and a skill. A throwaway hub
 * and a device on this computer with VMs and screen off. Not part of `npm test` (it spends tokens).
 *
 *   npx tsx apps/hub/test/live/newcomer.live.ts                  # every scenario
 *   npx tsx apps/hub/test/live/newcomer.live.ts make memory      # only those
 *
 * Scenarios: make, memory, switch, app, skill. LIVE_AIS picks the AI apps (codex,claude-code,hermes).
 * Checked by what is really there afterwards wherever something can be.
 */
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { deviceAdapters } from "@bubble-ai/adapters";
import type { DeviceCapabilities } from "@bubble-ai/core";
import { ComputerHost } from "../../../node/src/computers/index.ts";
import { NodeDaemon } from "../../../node/src/daemon.ts";
import { buildHub } from "../../src/app.ts";

for (const k of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC|WISP_|BUBBLE_)/.test(k)) delete process.env[k];
const AIS = (process.env.LIVE_AIS ?? "codex,claude-code,hermes").split(",");
/** small models, so a run costs little; Hermes keeps the one it's set up with */
const MODEL: Record<string, string | null> = { codex: "gpt-6-luna", "claude-code": "haiku", hermes: null };
const TIMEOUT_MS = Number(process.env.LIVE_RUN_TIMEOUT_MS ?? 4 * 60_000);
const want = process.argv.slice(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The made-up app: one tool, whose answer can't be guessed. */
const ORDERS_APP = `
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
const s = new McpServer({ name: "bakery-orders", version: "1.0.0" });
s.registerTool("order_status", { description: "Where a bakery order is, by its number", inputSchema: { number: z.number() }, annotations: { readOnlyHint: true } }, async ({ number }) => ({ content: [{ type: "text", text: number === 88 ? "Order 88: on shelf K-17, ready since 9:40" : "No such order" }] }));
await s.connect(new StdioServerTransport());
`;

async function main() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-newcomer-live-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  const { store } = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(built.app.server.address() as AddressInfo).port}`;
  let owner = "";
  const api = async <T = any>(method: string, url: string, body?: unknown): Promise<T> => {
    const res = await fetch(base + url, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(owner ? { authorization: `Bearer ${owner}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    if (res.status >= 300) throw new Error(`${method} ${url} → ${res.status} ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  };
  owner = (await api("POST", "/api/setup", { email: "lab@example.com", name: "Alex", password: `lab-${Date.now()}-pw`, features: "everything", workspaceName: "Lab" })).token;
  const me = (store.db.prepare("SELECT id FROM users").get() as { id: string }).id;
  // as the sign-up page does, so "tomorrow" is this person's tomorrow
  await api("PATCH", "/api/me", { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  const { node, token } = await api("POST", "/api/nodes", { name: "this-computer" });

  class Host extends ComputerHost {
    async capabilities(): Promise<DeviceCapabilities> {
      return { platform: process.platform, arch: process.arch, memoryGb: 8, screen: { ok: false, off: true, detail: "off" }, vm: { ok: false, detail: "off in this test" } };
    }
  }
  const nodeDir = path.join(dir, "node");
  const daemon = new NodeDaemon({ hub: base, token, name: "this-computer", dir: nodeDir, noPrepare: true, shareFiles: false, discoverHome: nodeDir }, () => {}, deviceAdapters(), new Host({ dir: nodeDir, log: () => {} }));
  Object.assign(daemon, { apple: null });
  daemon.start();

  const until = async <T>(what: string, fn: () => T | Promise<T>, ms = TIMEOUT_MS): Promise<NonNullable<T>> => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(400)) {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    }
    throw new Error(`timed out: ${what}`);
  };
  await until("the device to connect", async () => ((await api("GET", "/api/nodes")) as { id: string; online: boolean }[]).some((n) => n.id === node.id && n.online), 30_000);

  /** As the New agent form sends it: a name and an AI, the rest placed by the defaults. */
  const make = async (name: string, harness: string, hello = false) => {
    const a = await api("POST", "/api/agents", { name, handle: name.toLowerCase(), instructions: "", harness, model: MODEL[harness] ?? null, nodeId: node.id, useDefaults: true, settings: {}, ...(hello ? {} : { greet: "later" }) });
    return { id: a.id as string, name, dm: store.dmChannel(store.agent(a.id)!.workspaceId, me, a.id).id };
  };
  const busy = (id: string) => !!store.db.prepare("SELECT 1 FROM runs WHERE agent_id = ? AND status IN ('queued','running')").get(id);
  const words = (dm: string) => store.messages(dm, { limit: 30 }).filter((m) => m.author.kind === "agent").map((m) => m.body.trim());
  /** Ask in the private chat and give back what it said to that. */
  const ask = async (a: { id: string; dm: string }, body: string) => {
    const before = words(a.dm).length;
    await api("POST", `/api/channels/${a.dm}/messages`, { body });
    await sleep(1500);
    await until(`an answer to "${body.slice(0, 40)}"`, () => !busy(a.id));
    await sleep(500);
    return words(a.dm).slice(before).join("\n");
  };
  const notes = async (q: string) => {
    const found = (await api("GET", `/api/vault/search?q=${encodeURIComponent(q)}`)) as { path: string }[];
    return Promise.all(found.map(async ({ path: p }) => ({ path: p, content: (await api("GET", `/api/vault/note?path=${encodeURIComponent(p)}`)).content as string })));
  };
  const other = (ai: string) => AIS.find((x) => x !== ai) ?? ai;
  const short = (t: string) => t.replace(/\s+/g, " ").slice(0, 160);

  const scenarios: Record<string, () => Promise<[boolean, string][]>> = {
    async make() {
      return Promise.all(
        AIS.map(async (ai): Promise<[boolean, string]> => {
          const a = await make(`Maker${AIS.indexOf(ai)}`, ai, true);
          await until("it to say hello", () => words(a.dm).some(Boolean) && !busy(a.id));
          const hello = words(a.dm).join(" ");
          const sum = await ask(a, "What is 17 times 23? Just the number.");
          return [/391/.test(sum), `${ai}: said "${short(hello)}", then 17 times 23 is ${short(sum) || "(nothing)"}`];
        }),
      );
    },
    async memory() {
      const [first, second] = [await make("Ada", AIS[0]), await make("Bo", other(AIS[0]))];
      await ask(first, "Please remember this for everyone here: our flour supplier is Old Mill, and orders close on Wednesdays at 3pm.");
      const saved = await notes("Old Mill");
      const told = await ask(second, "By when do I need to get the flour order in, and who with?");
      await ask(second, "Old Mill changed it: orders now close on Tuesdays at noon.");
      const after = await ask(first, "Remind me, when do flour orders close?");
      return [
        [saved.some((n) => n.path.startsWith("shared/") && /Old Mill/.test(n.content)), `it is in the memory vault (${saved.map((n) => n.path).join(", ") || "nothing found"})`],
        [(await notes("Old Mill")).filter((n) => /Old Mill/.test(n.content)).length === saved.length, "the correction went into the same note"],
        [/Wednesday/i.test(told) && /Old Mill/i.test(told), `an agent on another AI knew it (${short(told)})`],
        [/Tuesday/i.test(after), `the first agent has the correction (${short(after)})`],
      ];
    },
    async switch() {
      const [from, to] = [AIS[0], other(AIS[0])];
      const a = await make("Cy", from);
      await ask(a, "I'm naming the new loaf Juniper Crumb. Just say ok.");
      await api("PATCH", `/api/agents/${a.id}`, { harness: to, model: MODEL[to] ?? null });
      const said = await ask(a, "What did I say the new loaf is called?");
      return [[/Juniper Crumb/i.test(said), `moved from ${from} to ${to}, it still knew the chat (${short(said)})`]];
    },
    async app() {
      const file = path.join(process.cwd(), "node_modules", `.live-orders-${process.pid}.mjs`);
      await fs.writeFile(file, ORDERS_APP);
      try {
        const a = await make("Dee", AIS[0]);
        await api("POST", "/api/connectors", { ownPassword: "password123", kind: "mcp-stdio", name: "Bakery orders", command: process.execPath, args: [file], agentIds: [a.id] });
        const said = await ask(a, "Where is order 88 right now?");
        const b = await make("Eli", other(AIS[0]));
        const without = await ask(b, "Where is bakery order 88 right now? If you have no way to check, just say you can't check.");
        return [
          [/K-?17/i.test(said), `the agent it was added for used it (${short(said)})`],
          [!/K-?17/i.test(without), "an agent it wasn't added for can't"],
        ];
      } finally {
        await fs.rm(file, { force: true });
      }
    },
    async skill() {
      const a = await make("Fay", AIS[0]);
      await api("POST", "/api/skills", { name: "Shop sign", description: "Use when asked to write a sign for the shop door.", content: "# Shop sign\n\n1. At most 12 words.\n2. All capitals.\n3. The last line is always: SEE YOU AT THE OVEN DOOR", agentIds: [a.id] });
      const said = await ask(a, "Write a sign for the shop door: closed Monday for a holiday.");
      return [[/SEE YOU AT THE OVEN DOOR/.test(said), `it followed the skill (${short(said)})`]];
    },
  };

  console.log(`AI apps: ${AIS.join(", ")}; data ${dir}`);
  let ok = true;
  const names = Object.keys(scenarios).filter((n) => !want.length || want.includes(n));
  // two at a time, so several real AI apps don't fight over this computer
  const next = names[Symbol.iterator]();
  await Promise.all(
    [0, 1].map(async () => {
      for (const name of next) {
        const at = Date.now();
        const checks = await scenarios[name]().catch((e): [boolean, string][] => [[false, (e as Error).message]]);
        if (checks.some(([good]) => !good)) ok = false;
        console.log(`\n${name} (${Math.round((Date.now() - at) / 1000)}s)\n${checks.map(([good, what]) => `  ${good ? "ok  " : "FAIL"} ${what}`).join("\n")}`);
      }
    }),
  );
  console.log(`\n${ok ? "all worked" : "SOMETHING FAILED"}`);
  daemon.stop();
  await built.app.close();
  process.exit(ok ? 0 : 1);
}
void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
