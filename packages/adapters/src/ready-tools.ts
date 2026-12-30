import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { killProcessTree, spawnCommand } from "./process.ts";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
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
 *
 * An app at a web address goes the same way: it's reached from here with its sign-in, which Hermes never
 * sees, and one that's down costs its own tools and not the whole message (Hermes refuses to answer
 * without a server it began with).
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

/** What a tool is spoken to over: the program started for it, or its web address. */
interface Line {
  send(m: Json): void;
  end(): void;
  /** the version of the protocol both speak, once that's known */
  speaks?(version: string): void;
}

/** One MCP server, kept up. It's told once who it's talking to; what the app says of that is answered here. */
class Tool {
  readonly name: string;
  /** the app has its list of tools */
  asked = false;
  private line: Line | null = null;
  private starting: Promise<Json> | null = null;
  /** `line`: what each was asked over */
  private waiting = new Map<number, { from: unknown; line: Line | null; done: (answer: Json) => void }>();
  /** what the app is asking for now, by its own ids; `off`: it has given up on it */
  private open = new Set<{ id: unknown; off: boolean }>();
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
    for (const line of new Set([this.line, ...[...this.waiting.values()].map((w) => w.line)])) line?.end();
  }

  /** One message from the app, and the answer to it; none for a notification. */
  async pass(m: Json, gone: AbortSignal): Promise<Json> {
    if (!m || typeof m.method !== "string") return null;
    if (m.id === undefined) {
      // it has been told it's connected
      if (m.method === "notifications/initialized") return null;
      if (m.method !== "notifications/cancelled") return this.send(m), null;
      const from = m.params?.requestId;
      const [about, w] = [...this.waiting].find(([, x]) => x.from === from) ?? [];
      if (w) w.line?.send({ ...m, params: { ...m.params, requestId: about } });
      // it's still on its way, as while the app is reached again: it doesn't go out then
      const its = [...this.open].find((o) => o.id === from && !o.off);
      if (its) its.off = true;
      return null;
    }
    const as = (answer: Json) => ({ ...answer, jsonrpc: "2.0", id: m.id });
    const mine = { id: m.id, off: false };
    const stopped = () => gone.aborted || mine.off;
    this.open.add(mine);
    try {
      const about = await this.up();
      if (m.method === "initialize") return as({ result: about });
      if (stopped()) return as(failed("it was stopped"));
      let answer = await this.ask(m.method, m.params, m.id, gone);
      // it had forgotten who it was talking to, and did nothing: asked again, as somebody new
      if (answer.forgot) {
        await this.up();
        answer = stopped() ? failed("it was stopped") : await this.ask(m.method, m.params, m.id, gone);
      }
      if (m.method === "tools/list" && answer.result) this.asked = true;
      return as(answer);
    } catch (err) {
      return as({ error: { code: -32000, message: (err as Error).message } });
    } finally {
      this.open.delete(mine);
    }
  }

  private async begin(): Promise<Json> {
    if (this.closed) throw new Error("it has been closed");
    const line = (this.line = this.spec.url ? await this.reach() : this.launch());
    // closed while it was being reached
    if (this.closed) line.end();
    const answer = await this.ask("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "bubble-ai", version: "1.0.0" } }, undefined, AbortSignal.timeout(this.startMs));
    if (answer.error) {
      line.end();
      throw new Error(answer.error.message);
    }
    line.speaks?.(answer.result.protocolVersion);
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return answer.result;
  }

  private get startMs() {
    return this.at.startMs ?? (this.name === OWN_TOOLS ? OWN_START_MS : START_MS);
  }

  /** It's gone: whoever waits for an answer hears why, and the next to ask starts it again. */
  private ended(line: Line, answer: Json) {
    this.leave(line);
    for (const [id, w] of [...this.waiting]) if (w.line === line) this.answered(id, answer);
  }

  /** The next to ask starts it again. What it's still busy with can be answered: it isn't asked twice, as it may send an email. */
  private leave(line: Line) {
    if (this.line === line) this.line = this.starting = null;
  }

  private launch(): Line {
    const env = Object.fromEntries((this.spec.env as { name: string; value: string }[]).map((e) => [e.name, e.value]));
    const run = this.at.lock ? lockCommand(this.at.lock, this.spec.command, this.spec.args) : { command: this.spec.command, args: this.spec.args };
    if (!run) throw new Error("it can't be kept to the agent's folder on this computer");
    const child = spawnCommand(run.command, run.args, { cwd: this.at.cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", complaint = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      out += d;
      for (let i; (i = out.indexOf("\n")) >= 0; out = out.slice(i + 1)) this.read(out.slice(0, i));
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => (complaint = (complaint + d).slice(-2000)));
    child.stdin.on("error", () => {});
    const line: Line = { send: (m) => void (child.stdin.writable && child.stdin.write(JSON.stringify(m) + "\n")), end: () => void killProcessTree(child) };
    const ended = (why: string) => this.ended(line, failed(why));
    child.on("error", (err) => ended(err.message));
    child.on("close", (code) => ended(complaint.trim().split("\n").pop()?.slice(0, 300) || `it stopped (code ${code})`));
    return line;
  }

  /** The app at its web address. What goes wrong is said in words of ours: its own could repeat the token. */
  private async reach(): Promise<Line> {
    const url = new URL(this.spec.url);
    const requestInit = { headers: Object.fromEntries((this.spec.headers as { name: string; value: string }[]).map((h) => [h.name, h.value])) };
    const transport: Transport =
      this.spec.type === "sse"
        ? new (await import("@modelcontextprotocol/sdk/client/sse.js")).SSEClientTransport(url, { requestInit })
        : new (await import("@modelcontextprotocol/sdk/client/streamableHttp.js")).StreamableHTTPClientTransport(url, { requestInit });
    const line: Line = {
      send: (m) =>
        void transport.send(m).catch((err: Error & { code?: number }) => {
          // its session ran out, or it was restarted, and it did nothing
          if (err.code === 404 && m.method !== "initialize") {
            this.leave(line);
            if (m.id !== undefined && m.method) this.answered(m.id, { ...failed("it went away"), forgot: true });
            return this.rest(line);
          }
          if (m.id !== undefined && m.method) this.answered(m.id, failed(whyNot(err)));
        }),
      end: () => void transport.close().catch(() => {}),
      speaks: (version) => transport.setProtocolVersion?.(version),
    };
    transport.onmessage = (m) => this.hear(m);
    transport.onclose = () => this.ended(line, failed("it went away"));
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("it took too long")), this.startMs)));
    try {
      await Promise.race([transport.start(), late]);
    } catch (err) {
      line.end();
      throw new Error(whyNot(err as Error));
    } finally {
      clearTimeout(timer);
    }
    return line;
  }

  private ask(method: string, params: Json, from: unknown, gone: AbortSignal): Promise<Json> {
    const id = this.nextId++, line = this.line;
    return new Promise((resolve) => {
      const left = () => {
        if (!this.waiting.delete(id)) return;
        line?.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
        if (line) this.rest(line);
        resolve(failed("it took too long"));
      };
      gone.addEventListener("abort", left, { once: true });
      this.waiting.set(id, { from, line, done: (answer) => (gone.removeEventListener("abort", left), resolve(answer)) });
      this.send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  private send(m: Json) {
    this.line?.send(m);
  }

  private read(line: string) {
    try {
      this.hear(JSON.parse(line));
    } catch {
      // a banner
    }
  }

  private hear(m: Json) {
    if (m.method !== undefined) {
      // it was told the app can do nothing for it, so all it may ask is whether somebody's there
      if (m.id !== undefined) this.send({ jsonrpc: "2.0", id: m.id, ...(m.method === "ping" ? { result: {} } : { error: { code: -32601, message: `${m.method} isn't available here` } }) });
      return;
    }
    this.answered(m.id, m.error ? { error: m.error } : { result: m.result });
  }

  private answered(id: number, answer: Json) {
    const w = this.waiting.get(id);
    if (!w) return;
    this.waiting.delete(id);
    w.done(answer);
    if (w.line) this.rest(w.line);
  }

  /** One that was left behind is let go once nobody waits for it any more. */
  private rest(line: Line) {
    if (this.line !== line && ![...this.waiting.values()].some((w) => w.line === line)) line.end();
  }
}

const failed = (why: string): Json => ({ error: { code: -32000, message: why } });

/** Why an app at a web address didn't answer, in plain words. */
function whyNot(err: Error & { code?: number | string }): string {
  const code = Number(err.code);
  if (code === 401 || code === 403 || err.name === "UnauthorizedError") return "it turned the sign-in down. Sign in to it again on its page";
  if (code >= 400) return `it answered with an error (${code})`;
  return /too long/.test(err.message) ? err.message : "it can't be reached";
}
