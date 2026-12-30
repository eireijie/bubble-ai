import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { killProcessTree, spawnCommand } from "./process.ts";
import type { RunInput } from "./types.ts";
import { lockCommand } from "./write-lock.ts";

/**
 * An app's tools (MCP servers), started here instead of by the app. Hermes's background service gives
 * each one five seconds to start and answer, and goes on without those that take longer, saying so only
 * in its log: on a busy Mac that's most of them, Bubble AI's own among them. So they're started and asked
 * who they are first, however long that takes, and the app is given an address on this computer where
 * they answer at once. Here it also shows whether it ever asked for them.
 *
 * They run where the app would have run them: held to the same folders when it is (`lock`).
 */
type Json = any;

/** What Bubble AI's own are called among an app's MCP servers. */
export const OWN_TOOLS = "wisp";
/** How long they get to start: nothing goes on without them, and this computer may be busy. */
const OWN_START_MS = 90_000;
/** How long a connected app gets (it may be downloading itself), while the person waits for an answer that may not need it. */
const START_MS = 30_000;
/** What this speaks with them. An app that knows a later one takes this too. */
const PROTOCOL = "2025-06-18";
const BODY_MAX = 64 * 1024 * 1024;

export class ReadyTools {
  private tools: Tool[] = [];
  private server: http.Server | null = null;
  /** only the app this is for may use them: anything on this computer can reach the address */
  private readonly key = randomBytes(24).toString("hex");
  private given = 0;
  private closed = false;

  constructor(private at: { cwd: string; lock?: RunInput["lock"]; startMs?: number }) {}

  /** Start these (as acpMcpServers lists them), and return those that wouldn't, with why. */
  async start(servers: Json[]): Promise<{ name: string; why: string }[]> {
    this.tools = servers.map((s) => new Tool(s, this.at));
    const failed: { name: string; why: string }[] = [];
    await Promise.all([
      this.listen(),
      ...this.tools.map((t) => t.up().catch((err) => {
        if (!this.closed) failed.push({ name: t.name, why: (err as Error).message });
        this.tools = this.tools.filter((x) => x !== t);
        t.close();
      })),
    ]);
    return failed;
  }

  /** What to tell the app instead: where each one that started is. Different each time, so an app that has given up on one looks again. */
  servers(): Json[] {
    const port = (this.server!.address() as AddressInfo).port;
    this.given++;
    return this.tools.map((t, i) => ({ type: "http", name: t.name, url: `http://127.0.0.1:${port}/${this.given}/${i}`, headers: [{ name: "Authorization", value: `Bearer ${this.key}` }] }));
  }

  /** The ones the app hasn't asked for their tools. */
  unasked(): string[] {
    return this.tools.filter((t) => !t.asked).map((t) => t.name);
  }

  close(): void {
    this.closed = true;
    this.server?.close();
    this.server?.closeAllConnections();
    for (const t of this.tools) t.close();
  }

  private listen(): Promise<void> {
    const server = (this.server = http.createServer((req, res) => void this.answer(req, res).catch(() => res.destroy())));
    // an app keeps its connection between messages, and takes a closed one for a broken tool
    server.keepAliveTimeout = 0;
    return new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  }

  /** MCP over HTTP, the short form: each request is answered on its own, and nothing is sent unasked. */
  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const end = (status: number, body?: Json) => void res.writeHead(status, body === undefined ? {} : { "content-type": "application/json" }).end(body === undefined ? undefined : JSON.stringify(body));
    const said = Buffer.from(req.headers.authorization ?? ""), key = Buffer.from(`Bearer ${this.key}`);
    if (said.length !== key.length || !timingSafeEqual(said, key)) return end(401);
    const tool = this.tools[Number(/^\/\d+\/(\d+)$/.exec(req.url ?? "")?.[1] ?? -1)];
    if (!tool) return end(404);
    if (req.method === "DELETE") return end(200);
    if (req.method !== "POST") return end(405);
    const parts: Buffer[] = [];
    let size = 0;
    for await (const d of req) {
      if ((size += (d as Buffer).length) > BODY_MAX) return end(413);
      parts.push(d as Buffer);
    }
    let body: Json;
    try {
      body = JSON.parse(Buffer.concat(parts).toString("utf8"));
    } catch {
      return end(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "not JSON" } });
    }
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const answers = (await Promise.all((Array.isArray(body) ? body : [body]).map((m: Json) => tool.pass(m, gone.signal)))).filter(Boolean);
    if (!answers.length) return end(202);
    end(200, Array.isArray(body) ? answers : answers[0]);
  }
}

/** One MCP server, kept up. It's told once who it's talking to; what the app says of that is answered here. */
class Tool {
  readonly name: string;
  /** the app has its list of tools */
  asked = false;
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<Json> | null = null;
  private waiting = new Map<number, { from: unknown; done: (answer: Json) => void }>();
  private nextId = 1;
  private closed = false;

  constructor(private spec: Json, private at: { cwd: string; lock?: RunInput["lock"]; startMs?: number }) {
    this.name = spec.name;
  }

  /** Started, and what it said about itself. Again, if it ended since. */
  up(): Promise<Json> {
    return (this.starting ??= this.begin().catch((err) => {
      this.starting = null;
      throw err;
    }));
  }

  close() {
    this.closed = true;
    if (this.child) void killProcessTree(this.child);
  }

  /** One message from the app, and the answer to it; none for a notification. */
  async pass(m: Json, gone: AbortSignal): Promise<Json> {
    if (!m || typeof m.method !== "string") return null;
    if (m.id === undefined) {
      // it has been told it's connected
      if (m.method === "notifications/initialized") return null;
      const about = m.method === "notifications/cancelled" ? [...this.waiting].find(([, w]) => w.from === m.params?.requestId)?.[0] : undefined;
      if (m.method !== "notifications/cancelled") this.send(m);
      else if (about !== undefined) this.send({ ...m, params: { ...m.params, requestId: about } });
      return null;
    }
    const as = (answer: Json) => ({ ...answer, jsonrpc: "2.0", id: m.id });
    try {
      const about = await this.up();
      if (m.method === "initialize") return as({ result: about });
      const answer = await this.ask(m.method, m.params, m.id, gone);
      if (m.method === "tools/list" && answer.result) this.asked = true;
      return as(answer);
    } catch (err) {
      return as({ error: { code: -32000, message: (err as Error).message } });
    }
  }

  private async begin(): Promise<Json> {
    if (this.closed) throw new Error("it has been closed");
    const env = Object.fromEntries((this.spec.env as { name: string; value: string }[]).map((e) => [e.name, e.value]));
    const run = this.at.lock ? lockCommand(this.at.lock, this.spec.command, this.spec.args) : { command: this.spec.command, args: this.spec.args };
    if (!run) throw new Error("it can't be kept to the agent's folder on this computer");
    const child = (this.child = spawnCommand(run.command, run.args, { cwd: this.at.cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] }));
    let out = "", complaint = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      out += d;
      for (let i; (i = out.indexOf("\n")) >= 0; out = out.slice(i + 1)) this.hear(out.slice(0, i));
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => (complaint = (complaint + d).slice(-2000)));
    child.stdin.on("error", () => {});
    const ended = (why: string) => {
      if (this.child !== child) return;
      this.child = this.starting = null;
      for (const w of this.waiting.values()) w.done({ error: { code: -32000, message: why } });
      this.waiting.clear();
    };
    child.on("error", (err) => ended(err.message));
    child.on("close", (code) => ended(complaint.trim().split("\n").pop()?.slice(0, 300) || `it stopped (code ${code})`));
    const answer = await this.ask("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "bubble-ai", version: "1.0.0" } }, undefined, AbortSignal.timeout(this.at.startMs ?? (this.name === OWN_TOOLS ? OWN_START_MS : START_MS)));
    if (answer.error) {
      void killProcessTree(child);
      throw new Error(answer.error.message);
    }
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return answer.result;
  }

  private ask(method: string, params: Json, from: unknown, gone: AbortSignal): Promise<Json> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      const left = () => {
        if (!this.waiting.delete(id)) return;
        this.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
        resolve({ error: { code: -32000, message: "it took too long" } });
      };
      gone.addEventListener("abort", left, { once: true });
      this.waiting.set(id, { from, done: (answer) => (gone.removeEventListener("abort", left), resolve(answer)) });
      this.send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  private send(m: Json) {
    if (this.child?.stdin.writable) this.child.stdin.write(JSON.stringify(m) + "\n");
  }

  private hear(line: string) {
    let m: Json;
    try {
      m = JSON.parse(line);
    } catch {
      return; // a banner
    }
    if (m.method !== undefined) {
      // it was told the app can do nothing for it, so all it may ask is whether somebody's there
      if (m.id !== undefined) this.send({ jsonrpc: "2.0", id: m.id, ...(m.method === "ping" ? { result: {} } : { error: { code: -32601, message: `${m.method} isn't available here` } }) });
      return;
    }
    const w = this.waiting.get(m.id);
    if (!w) return;
    this.waiting.delete(m.id);
    w.done(m.error ? { error: m.error } : { result: m.result });
  }
}
