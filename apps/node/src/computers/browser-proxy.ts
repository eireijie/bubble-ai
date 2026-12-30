import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { lookCall, readLook } from "./private-boxes.ts";
import { PrivateValues } from "./private-values.ts";

/**
 * The browser tools of an agent whose computer may be off. Harnesses start their MCP servers as a
 * run begins, and the real browser tools (Playwright MCP) run inside the VM: starting them there
 * would start the computer for every chat reply. This stands in until a browser tool is used:
 * it answers the handshake and the tool list (from the last time the real one ran here), and on
 * the first call asks the hub to start the computer (which shows "Starting the computer…" in
 * chat), then starts the real tools in the VM and relays everything both ways.
 *
 * Agents on the shared computer share its one Chrome (that's how they share sign-ins), and each
 * agent's tools would otherwise drive the same tab, so one agent's page load cuts off another's.
 * So each run opens a tab of its own as the tools start, and closes it when the run ends.
 *
 * The browser is also a screen a person can take over, so whatever acts on a page asks Bubble AI first,
 * and a refusal is that tool's answer; looking goes on. An agent whose app runs inside the VM gets this
 * same stand-in, copied into the VM (vm-tools.ts), with the computer already up.
 *
 * What's in a private box (a password, a code, a card) never leaves the computer with an answer: the
 * tools describe a page with whatever is typed in it, so before and after each call this asks the open
 * pages which boxes are private (private-boxes.ts) and takes what's in them out (private-values.ts). It's
 * kept in memory only. An ordinary box still shows its value, so an agent can check its own work.
 */

type Msg = { jsonrpc: "2.0"; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: unknown };

/**
 * Playwright MCP's tools that only look (0.0.83, as docker/computer installs it); every other call
 * acts, or could. browser_network_request isn't here: a request's body can hold what a person is
 * typing to sign in.
 */
const LOOKING = new Set(["browser_snapshot", "browser_find", "browser_take_screenshot", "browser_console_messages", "browser_network_requests", "browser_wait_for"]);

function acts(m: Msg): boolean {
  if (m.method !== "tools/call") return false;
  const call = m.params as { name?: string; arguments?: { action?: string } } | undefined;
  return !(LOOKING.has(call?.name ?? "") || (call?.name === "browser_tabs" && call.arguments?.action === "list"));
}

/**
 * As the real tools are started: they'd write the whole page to a file after every click, which nothing
 * takes private boxes out of. The agent asks for the page when it wants it (browser_snapshot).
 */
const NO_PAGE_FILES = ["--snapshot-mode", "none"];
/** Tools that may keep `filename`: a picture is safe to save, and that one reads its code from the file. */
const FILES_OK = new Set(["browser_take_screenshot", "browser_run_code_unsafe"]);
const NO_PICTURE = "No picture: this page couldn't be checked for private boxes (passwords, codes, cards). Try again in a moment.";
const NO_ANSWER = "This answer couldn't be checked for private boxes (passwords, codes, cards), so it isn't given. What you asked for was still done. Ask for less of it at a time.";

/** One of the agent's calls: a picture was asked for, with private boxes as dots if they could be; what to add to its answer. */
interface Asked {
  picture: boolean;
  covered: boolean;
  note?: string;
}

/** A person has the computer: why, in Bubble AI's words. */
class Held extends Error {}

export interface ProxyOptions {
  /** the real tools: a command that runs Playwright MCP in the VM */
  command: string[];
  /** the tool list saved from the last real run, so listing tools doesn't start the computer */
  toolsFile: string;
  /** start the computer (through the hub, so it counts as use and shows in chat) */
  start: () => Promise<void>;
  /** asked before anything that acts: null to go ahead, or why not (a person has the computer). `acting`: a call of the agent's, so what it drew on the screen is over. `ending`: only to close its tab as it stops, so the agent isn't working there again */
  free: (acting?: boolean, ending?: boolean) => Promise<string | null>;
  /** is its page still wanted by its person: marks on it to follow, or something it asked them to do there? */
  showing?: () => Promise<boolean>;
  write: (m: Msg) => void;
  spawnChild?: (command: string[]) => ChildProcess;
}

export class BrowserProxy {
  private child: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  private init: Msg | null = null;
  private listIds = new Set<number | string>();
  private nextId = 1;
  /** answers to calls this proxy makes itself (its own tab), kept from the harness */
  private own = new Map<string, (r: Msg) => void>();
  /** what's in private boxes, taken out of every answer before it leaves this computer */
  private hidden = new PrivateValues();
  /** the agent's calls being answered, with what to add to the answer */
  private calls = new Map<number | string, Asked>();
  /** answers go out in the order they came */
  private out: Promise<void> = Promise.resolve();

  constructor(private o: ProxyOptions) {}

  private cachedTools(): unknown[] | null {
    try {
      const v = JSON.parse(fs.readFileSync(this.o.toolsFile, "utf8")) as { tools?: unknown[] };
      return Array.isArray(v.tools) && v.tools.length ? v.tools : null;
    } catch {
      return null;
    }
  }

  async handle(m: Msg): Promise<void> {
    // a batch goes through one call at a time, so none slips past the check
    if (Array.isArray(m)) {
      for (const one of m as Msg[]) await this.handle(one);
      return;
    }
    if (m.method === "initialize") {
      this.init = m;
      const asked = (m.params as { protocolVersion?: string } | undefined)?.protocolVersion ?? "2025-06-18";
      return this.o.write({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: asked, capabilities: { tools: {} }, serverInfo: { name: "wisp-browser", version: "1" } } });
    }
    if (m.method === "notifications/initialized") return;
    if (!this.child && m.method === "tools/list") {
      const tools = this.cachedTools();
      if (tools) return this.o.write({ jsonrpc: "2.0", id: m.id, result: { tools } });
    }
    if (!this.child && m.method === "ping") return this.o.write({ jsonrpc: "2.0", id: m.id, result: {} });
    // anything that needs the real tools: start the computer and them, then pass it on
    if (!this.child && m.id === undefined) return; // a notification for tools that aren't running yet
    if (acts(m)) {
      const why = await this.o.free(true);
      if (why !== null) return this.refuse(m, why);
    }
    try {
      await this.up();
    } catch (err) {
      if (err instanceof Held) return this.refuse(m, err.message);
      if (m.id !== undefined) this.o.write({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: `couldn't start the computer for the browser: ${(err as Error).message}` } });
      return;
    }
    if (m.method === "tools/list" && m.id !== undefined) this.listIds.add(m.id);
    if (m.method === "tools/call" && m.id !== undefined) m = await this.prepare(m, m.id);
    // starting takes a while, and so may looking for private boxes: someone may have taken the computer meanwhile
    if (acts(m)) {
      const why = await this.o.free();
      if (why !== null) {
        if (m.id !== undefined) this.calls.delete(m.id);
        return this.refuse(m, why);
      }
    }
    // the tools may have stopped while the pages were asked
    if (!this.child) {
      this.calls.delete(m.id!);
      if (m.id !== undefined) this.o.write({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "the browser tools stopped; try again" } });
      return;
    }
    this.child.stdin!.write(JSON.stringify(m) + "\n");
  }

  /** Before a call: note what's in private boxes now (it may send the page away), and what to do with its answer. */
  private async prepare(m: Msg, id: number | string): Promise<Msg> {
    const call = m.params as { name?: string; arguments?: Record<string, unknown> } | undefined;
    const picture = call?.name === "browser_take_screenshot";
    const covered = await this.look(picture ? "on" : "");
    const { filename, ...rest } = call?.arguments ?? {};
    const toFile = filename !== undefined && !FILES_OK.has(call?.name ?? "");
    this.calls.set(id, { picture, covered, ...(toFile ? { note: `Given here instead of saved to ${String(filename)}: files can't be checked for private boxes.` } : {}) });
    return toFile ? { ...m, params: { ...call, arguments: rest } } : m;
  }

  /** Ask the pages what's in their private boxes. When they can't say, no text box's value is shown until they can. */
  private async look(cover: "" | "on" | "off" = ""): Promise<boolean> {
    const look = await this.ask("tools/call", lookCall(cover), 4000).then((r) => readLook(r.result), () => null);
    try {
      this.hidden.learn(look?.boxes ?? [], look?.sure ?? false);
      return look?.sure ?? false;
    } catch {
      this.hidden.learn([], false);
      return false;
    }
  }

  /** The answer to one of the agent's calls, without what's in private boxes; one that can't be cleaned isn't given, and says so. */
  private async answer(r: Msg, call: Asked) {
    const sure = await this.look(call.picture ? "off" : "");
    let clean: Msg;
    try {
      clean = this.hidden.message(r);
    } catch {
      return this.o.write({ jsonrpc: "2.0", id: r.id, result: { content: [{ type: "text", text: NO_ANSWER }], isError: true } });
    }
    const result = clean.result as { content?: { type: string; text?: string }[] } | undefined;
    if (result?.content && call.picture && !(call.covered && sure) && result.content.some((c) => c.type === "image")) result.content = [{ type: "text", text: NO_PICTURE }];
    if (result?.content && call.note) result.content = [...result.content, { type: "text", text: call.note }];
    this.o.write(clean);
  }

  /** A call refused while a person has the computer: a tool's answer the agent reads; anything else fails with why. */
  private refuse(m: Msg, why: string) {
    if (m.id === undefined) return;
    if (m.method === "tools/call") this.o.write({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: why }], isError: true } });
    else this.o.write({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: why } });
  }

  private up(): Promise<void> {
    if (this.starting) return this.starting;
    if (this.child) return Promise.resolve();
    this.starting ??= (async () => {
      await this.o.start();
      // starting puts Chrome on the screen and opens a tab of its own: not while a person has it
      const why = await this.o.free();
      if (why !== null) throw new Held(why);
      const child = (this.o.spawnChild ?? ((c) => spawn(c[0], c.slice(1), { stdio: ["pipe", "pipe", "inherit"] })))(this.o.command);
      // the real tools get the same handshake the harness gave this one; its answer stays here
      const initId = `wisp-init-${this.nextId++}`;
      const ready = new Promise<void>((resolve, reject) => {
        const lines = readline.createInterface({ input: child.stdout! });
        lines.on("line", (line) => {
          let r: Msg;
          try {
            r = JSON.parse(line) as Msg;
          } catch {
            return;
          }
          const mine = typeof r.id === "string" ? this.own.get(r.id) : undefined;
          if (mine) {
            this.own.delete(r.id as string);
            mine(r);
            return;
          }
          if (r.id === initId) {
            if (r.error) reject(new Error(JSON.stringify(r.error)));
            else resolve();
            return;
          }
          // an answer to a call of this one's own that came after it gave up: what's in every private box, for nobody else
          if (typeof r.id === "string" && /^wisp-(own|init)-/.test(r.id)) return;
          if (r.id !== undefined && this.listIds.delete(r.id)) this.saveTools(r);
          const call = r.id !== undefined && !r.method ? this.calls.get(r.id) : undefined;
          if (call) this.calls.delete(r.id!);
          this.out = this.out.then(() => (call ? this.answer(r, call) : this.o.write(r))).catch(() => {});
        });
        child.once("exit", (code) => {
          reject(new Error(`the browser tools stopped (exit ${code})`));
          if (this.child === child) this.child = null;
        });
        child.once("error", reject);
      });
      const params = (this.init?.params as object | undefined) ?? { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "wisp", version: "1" } };
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: initId, method: "initialize", params }) + "\n");
      await ready;
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      const held = await this.o.free();
      if (held !== null) {
        child.kill();
        throw new Held(held);
      }
      this.child = child;
      // a tab of its own, so other agents on this computer don't navigate it away
      await this.ask("tools/call", { name: "browser_tabs", arguments: { action: "new" } }, 30_000).catch(() => {});
    })().finally(() => (this.starting = null));
    return this.starting;
  }

  private saveTools(r: Msg) {
    const tools = (r.result as { tools?: unknown[] } | undefined)?.tools;
    if (!Array.isArray(tools) || !tools.length) return;
    try {
      fs.mkdirSync(path.dirname(this.o.toolsFile), { recursive: true });
      fs.writeFileSync(this.o.toolsFile, JSON.stringify({ tools }));
    } catch {}
  }

  /** A call of this proxy's own to the real tools; its answer doesn't reach the harness. */
  private ask(method: string, params: unknown, ms: number): Promise<Msg> {
    const child = this.child;
    if (!child) return Promise.reject(new Error("not running"));
    const id = `wisp-own-${this.nextId++}`;
    return new Promise<Msg>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.own.delete(id);
        reject(new Error("timed out"));
      }, ms);
      this.own.set(id, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  /** Close its own tab (the one it's on), then stop the real tools. */
  async close() {
    if (!this.child) return;
    try {
      // closing a tab acts too: while a person has the computer, it's left open. So is a page the agent has just marked for them, or needs their hand on
      if ((await this.o.free(false, true)) === null && !(await this.o.showing?.())) {
        const r = await this.ask("tools/call", { name: "browser_tabs", arguments: { action: "list" } }, 5000);
        const text = ((r.result as { content?: { text?: string }[] } | undefined)?.content ?? []).map((c) => c.text ?? "").join("\n");
        const tabs = text.match(/^- \d+:/gm)?.length ?? 0;
        const current = text.match(/^- (\d+): \(current\)/m)?.[1];
        // never the last tab: closing it would close the browser for everyone
        if (current !== undefined && tabs > 1) await this.ask("tools/call", { name: "browser_tabs", arguments: { action: "close", index: Number(current) } }, 5000);
      }
    } catch {}
    this.child?.kill();
  }
}

/** What the proxy asks Bubble AI, as the harness's environment says how. */
export function askBubble(env: NodeJS.ProcessEnv): Pick<ProxyOptions, "start" | "free" | "showing"> {
  const hub = (env.BUBBLE_URL ?? "").replace(/\/+$/, "");
  const ask = (path: string, timeoutMs: number, body?: unknown) => {
    let run = env.BUBBLE_RUN;
    try {
      if (env.BUBBLE_RUN_FILE) run = fs.readFileSync(env.BUBBLE_RUN_FILE, "utf8").trim() || undefined;
    } catch {
      run = undefined;
    }
    // the run's plain name, never the key some carry after a "."
    const plain = run?.split(".")[0];
    return fetch(hub + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${env.BUBBLE_TOKEN}`, ...(body ? { "content-type": "application/json" } : {}), ...(plain ? { "x-wisp-run": plain } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  };
  const said = async (res: Response) => ((await res.json().catch(() => ({}))) as { error?: string }).error;
  return {
    start: async () => {
      // inside the VM, it's up
      if (env.BUBBLE_BROWSER_UP) return;
      const res = await ask("/api/computers/mine/act", 30 * 60_000, { action: { action: "start" } });
      if (!res.ok) throw new Error((await said(res)) ?? `the hub said ${res.status}`);
    },
    showing: async () => {
      const res = await ask("/api/computers/mine/free?ending=1", 5000).catch(() => null);
      const left = res?.ok ? ((await res.json().catch(() => null)) as { marks?: boolean; asked?: boolean } | null) : null;
      return !!(left?.marks || left?.asked);
    },
    free: async (acting, ending) => {
      // an older Bubble AI, which gives these no token and can't say who has the computer
      if (!env.BUBBLE_TOKEN && env.BUBBLE_BROWSER_UP) return null;
      const res = await ask(`/api/computers/mine/free${acting ? "?acting=1" : ending ? "?ending=1" : ""}`, 10_000).catch(() => null);
      if (!res) return "Bubble AI couldn't be reached, so nothing was done. Try again in a moment.";
      // 404: a Bubble AI from before these tools were held back
      if (res.ok || res.status === 404) return null;
      return (await said(res)) ?? "Bubble AI couldn't say whether someone is using the computer. Try again in a moment.";
    },
  };
}

/**
 * Run as the harness's MCP server: env BUBBLE_URL, BUBBLE_TOKEN, BUBBLE_RUN (or BUBBLE_RUN_FILE, as
 * wisp-mcp reads it), BUBBLE_BROWSER_CMD (JSON), BUBBLE_BROWSER_TOOLS, and BUBBLE_BROWSER_UP inside the VM.
 */
export async function main() {
  const env = process.env;
  const command = [...(JSON.parse(env.BUBBLE_BROWSER_CMD ?? "[]") as string[]), ...NO_PAGE_FILES];
  const proxy = new BrowserProxy({
    command,
    toolsFile: env.BUBBLE_BROWSER_TOOLS ?? "",
    write: (m) => process.stdout.write(JSON.stringify(m) + "\n"),
    ...askBubble(env),
  });
  const lines = readline.createInterface({ input: process.stdin });
  // one at a time, in order, like a real server reading its input
  let chain = Promise.resolve();
  lines.on("line", (line) => {
    let m: Msg;
    try {
      m = JSON.parse(line) as Msg;
    } catch {
      return;
    }
    chain = chain.then(() => proxy.handle(m)).catch(() => {});
  });
  const end = () =>
    void chain.finally(async () => {
      await proxy.close();
      process.exit(0);
    });
  lines.on("close", end);
  process.once("SIGTERM", end);
}
