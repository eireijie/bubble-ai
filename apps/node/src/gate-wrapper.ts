import { spawn } from "node:child_process";
import readline from "node:readline";

/**
 * bubble-ai-gate: runs a connected app that lives on the agent's device (a stdio MCP server)
 * and asks the hub about each tool call before the app sees it. Reads and drafts go straight
 * through; a send, post, buy or delete nobody asked for is answered here and never reaches the
 * app, and the person gets a card. After their yes, the same call goes through once.
 *
 * Everything else (the handshake, tool lists, notifications) passes through untouched.
 * If the hub can't be asked, nothing that changes anything runs.
 */

type Msg = { jsonrpc?: string; id?: number | string | null; method?: string; params?: { name?: unknown; arguments?: unknown }; result?: { tools?: { name?: unknown; annotations?: unknown }[] } };

export interface GateOptions {
  hub: string;
  token: string;
  runId: string;
  connectorId: string;
  /** asks the hub (POST /api/gate/check); replaced in tests */
  check?: (body: unknown) => Promise<{ allow: boolean; text?: string }>;
}

export class GateRelay {
  /** what the app said about its tools, from its tools/list answers */
  private hints = new Map<string, unknown>();
  private listIds = new Set<string | number>();

  constructor(
    private o: GateOptions,
    private toApp: (line: string) => void,
    private toHarness: (line: string) => void,
  ) {}

  private async ask(tool: string, args: unknown): Promise<{ allow: boolean; text?: string }> {
    if (this.o.check) return this.o.check({ connectorId: this.o.connectorId, tool, args, hints: this.hints.get(tool) ?? null });
    const res = await fetch(`${this.o.hub.replace(/\/+$/, "")}/api/gate/check`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.o.token}`, "x-wisp-run": this.o.runId },
      body: JSON.stringify({ connectorId: this.o.connectorId, tool, args, hints: this.hints.get(tool) ?? null }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`the hub answered ${res.status}`);
    return (await res.json()) as { allow: boolean; text?: string };
  }

  /** A line from the harness. */
  async fromHarness(line: string) {
    let m: Msg;
    try {
      m = JSON.parse(line);
    } catch {
      return this.toApp(line);
    }
    if (m.method === "tools/list" && m.id !== undefined && m.id !== null) this.listIds.add(m.id);
    if (m.method !== "tools/call") return this.toApp(line);
    const tool = typeof m.params?.name === "string" ? m.params.name : "";
    let verdict: { allow: boolean; text?: string };
    try {
      verdict = await this.ask(tool, m.params?.arguments ?? {});
    } catch (err) {
      verdict = { allow: false, text: `Not done: Bubble AI couldn't check this (${(err as Error).message}), so it didn't run.` };
    }
    if (verdict.allow) return this.toApp(line);
    this.toHarness(JSON.stringify({ jsonrpc: "2.0", id: m.id ?? null, result: { content: [{ type: "text", text: verdict.text ?? "Not done yet: waiting for a person's OK." }], isError: false } }));
  }

  /** A line from the app. */
  fromApp(line: string) {
    try {
      const m = JSON.parse(line) as Msg;
      if (m.id !== undefined && m.id !== null && this.listIds.delete(m.id)) for (const t of m.result?.tools ?? []) if (typeof t.name === "string") this.hints.set(t.name, t.annotations ?? null);
    } catch {}
    this.toHarness(line);
  }
}

export async function main(argv = process.argv.slice(2)) {
  const [command, ...args] = argv;
  if (!command) {
    process.stderr.write("usage: bubble-ai-gate <command> [args...]\n");
    process.exit(2);
  }
  const env = { ...process.env };
  const opts: GateOptions = { hub: env.BUBBLE_URL ?? "", token: env.BUBBLE_TOKEN ?? "", runId: env.BUBBLE_RUN ?? "", connectorId: env.BUBBLE_GATE_CONNECTOR ?? "" };
  // the app doesn't need Bubble AI's own token
  for (const k of ["BUBBLE_URL", "BUBBLE_TOKEN", "BUBBLE_RUN", "BUBBLE_GATE_CONNECTOR", "ELECTRON_RUN_AS_NODE"]) delete env[k];
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"], env, shell: process.platform === "win32" });
  const relay = new GateRelay(
    opts,
    (line) => child.stdin.write(`${line}\n`),
    (line) => process.stdout.write(`${line}\n`),
  );
  // calls are checked one after another, in the order they came, so nothing overtakes a held call
  let queue = Promise.resolve();
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    queue = queue.then(() => relay.fromHarness(line)).catch(() => {});
  });
  readline.createInterface({ input: child.stdout }).on("line", (line) => relay.fromApp(line));
  process.stdin.on("end", () => queue.then(() => child.stdin.end()));
  child.on("exit", (code) => process.exit(code ?? 0));
  child.on("error", (err) => {
    process.stderr.write(`couldn't start ${command}: ${err.message}\n`);
    process.exit(1);
  });
}
