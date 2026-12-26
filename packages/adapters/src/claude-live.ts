import fsp from "node:fs/promises";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { AdapterEvent, McpServerSpec, RunInput, RunResult } from "./types.ts";
import { ClaudeTurn, claudeArgs, claudeEnv, claudeMcpConfig, claudeSkipsProject, skippedProject, wantsWorkflow } from "./claude-code.ts";
import { plainFolders } from "./project-settings.ts";
import { RunFiles, killProcessTree, spawnCommand } from "./process.ts";

/**
 * The live process itself failed (it couldn't start, died mid-turn, or broke the protocol), as
 * opposed to Claude Code answering with an error. The caller can still answer the message the
 * one-shot way.
 */
export class LiveSessionError extends Error {}

export interface ClaudeLiveOptions {
  /** what to start instead of `claude` (tests: node) */
  command?: string;
  /** arguments before Claude Code's own (tests: the fake claude script) */
  prefixArgs?: string[];
  /** how long an interrupted turn gets to end on its own before the process is killed */
  interruptMs?: number;
  /** how long a closing process gets after its input ends before it's killed */
  closeMs?: number;
  /** how long to wait for what Claude Code says once its background sub-agents are done */
  followUpMs?: number;
  /** how long background sub-agents may say nothing before the turn stops waiting for them */
  quietAgentsMs?: number;
}

/** Per-run values a live process doesn't restart for (see BUBBLE_RUN_FILE below). */
const PER_RUN_ENV = new Set(["BUBBLE_RUN", "WISP_RUN", "WARREN_RUN"]);

function withoutRun(s: McpServerSpec | undefined) {
  return s && { ...s, env: Object.fromEntries(Object.entries(s.env).filter(([k]) => !PER_RUN_ENV.has(k))) };
}

/**
 * Everything that goes into the command line or environment a Claude Code process starts with.
 * A live process is reused only while this stays the same; when it changes (another model, effort,
 * access, connectors, ...) it restarts with --resume. Exported for tests.
 */
export function claudeLiveFingerprint(input: RunInput): string {
  return JSON.stringify({
    cwd: input.cwd,
    model: input.model ?? null,
    effort: input.effort ?? null,
    access: input.access ?? "edit",
    folders: input.folders ?? [],
    // what the system lets it change: a process never goes on with more than its agent may do now
    lock: input.lock ?? null,
    fast: !!input.fast,
    mode: input.mode ?? null,
    harnessSettings: input.harnessSettings ?? null,
    ownPlugins: input.ownPlugins === true,
    ownMemory: !!input.ownMemory,
    mcp: withoutRun(input.mcp) ?? null,
    browser: withoutRun(input.browser) ?? null,
    connectors: input.connectors ?? [],
    env: input.env ?? {},
    options: input.options ?? {},
    connection: input.connection ?? null,
    // settings that came with a checkout or a pull: the process that read the folder before them ends
    skipsProject: claudeSkipsProject(input),
    addsFolders: plainFolders(input.folders),
  });
}

/** The line Claude Code's realtime input (`--input-format stream-json`) takes for one user message. */
function userLine(prompt: string, sessionId: string | null) {
  return JSON.stringify({ type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null, session_id: sessionId ?? "" }) + "\n";
}

/**
 * One Claude Code process kept for a chat: `claude -p --input-format stream-json ...` stays up
 * between messages, so a new message skips the cold start (the harness and every MCP server
 * starting again) and the conversation stays in the process, like Claude Code in a terminal.
 * Each turn writes one user message and reads until its `result` line; the process exits when its
 * input closes.
 *
 * Instructions (`system`): the process reads --append-system-prompt-file when it starts, and
 * nothing documents it reading the file again mid-process, so a turn whose instructions changed
 * doesn't fit this process (see `compatible`) and the pool restarts it with --resume; with the
 * snapshot off, the resumed process renders the new instructions.
 */
let usedOrder = 0;
export const noteUsed = () => ++usedOrder;

export class ClaudeLiveSession {
  readonly fingerprint: string;
  /** the instructions it started with ("" for none) */
  readonly system: string;
  /** it started with Claude Code's workflow tool (see wantsWorkflow); once there it stays for the rest of the chat */
  readonly workflow: boolean;
  sessionId: string | null;
  /** Later uses are always greater, even when two turns share one millisecond. */
  lastUsed = noteUsed();
  private exited = false;
  private stderr = "";
  private current: { turn: ClaudeTurn; done: (err: Error | null) => void; wait?: NodeJS.Timeout } | null = null;
  private seq = 0;
  private closing: Promise<void> | null = null;
  private exitWaiters: (() => void)[] = [];

  private constructor(
    private child: ChildProcessWithoutNullStreams,
    private files: RunFiles,
    private runFile: string | null,
    input: RunInput,
    private opts: ClaudeLiveOptions,
  ) {
    this.fingerprint = claudeLiveFingerprint(input);
    this.system = input.system?.trim() ? input.system : "";
    this.workflow = wantsWorkflow(input.prompt);
    this.sessionId = input.sessionId ?? null;
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let m: any;
        try {
          m = JSON.parse(line);
        } catch {
          continue; // not JSON (a banner, a warning)
        }
        this.onLine(m);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (c: string) => (this.stderr = (this.stderr + c).slice(-8000)));
    // a write after it died would otherwise throw from the stream
    child.stdin.on("error", () => {});
    const gone = (why: string) => {
      if (this.exited) return;
      this.exited = true;
      this.current?.done(new LiveSessionError(why));
      for (const w of this.exitWaiters.splice(0)) w();
    };
    child.on("error", (err) => gone(`claude couldn't run: ${err.message}`));
    child.on("close", (code, signal) => gone(lastLine(this.stderr) || `claude stopped (${signal ?? `code ${code}`})`));
  }

  /**
   * Start Claude Code for a chat, with the flags a one-shot run of `input` gets (claudeArgs) plus
   * realtime input. Its MCP config and instructions go in private files kept while it runs.
   *
   * Run attribution: wisp-mcp (Bubble AI's tools) starts once with the process, so the BUBBLE_RUN it
   * got at start would name the first message's run on every later turn, and most hub routes that
   * read the run header (skills used, file uploads, approvals, background checks) don't fall back
   * to the agent's current run when the header names a finished one. So it also gets
   * BUBBLE_RUN_FILE: a private file this session rewrites with the run id before each turn, which
   * wisp-mcp reads per request instead of BUBBLE_RUN.
   */
  static async start(input: RunInput, opts: ClaudeLiveOptions = {}): Promise<ClaudeLiveSession> {
    const files = new RunFiles("wisp-claude-live-");
    try {
      const runFile = input.mcp || input.browser ? (await files.add("run", "")).path : null;
      const addRunFile = (s: McpServerSpec | undefined) => (s && runFile ? { ...s, env: { ...s.env, BUBBLE_RUN_FILE: runFile } } : s);
      const live: RunInput = { ...input, mcp: addRunFile(input.mcp), browser: addRunFile(input.browser) };
      const mcp = claudeMcpConfig(live);
      const mcpFile = mcp ? await files.add("mcp.json", JSON.stringify(mcp)) : undefined;
      const systemFile = input.system?.trim() ? await files.add("system.md", input.system) : undefined;
      const args = [...claudeArgs(live, { mcpConfigFile: mcpFile?.path, systemFile: systemFile?.path }), "--input-format", "stream-json"];
      const child = spawnCommand(opts.command ?? "claude", [...(opts.prefixArgs ?? []), ...args], { cwd: input.cwd, env: { ...process.env, ...claudeEnv(input) }, stdio: ["pipe", "pipe", "pipe"] });
      return new ClaudeLiveSession(child, files, runFile, input, opts);
    } catch (err) {
      await files.cleanup();
      throw new LiveSessionError(`couldn't start claude: ${(err as Error).message}`);
    }
  }

  get alive() {
    return !this.exited && !this.closing;
  }

  get busy() {
    return !!this.current;
  }

  /** the process id, while it runs */
  get pid() {
    return this.child.pid;
  }

  /**
   * Can this process take `input` as its next turn? Only with the same start-up settings, the same
   * harness session, the workflow tool if this message asks for one, and the same instructions; a
   * run with no instructions of its own (a harness "/" command the hub sends as typed) fits any.
   */
  compatible(input: RunInput): boolean {
    if (!this.alive || claudeLiveFingerprint(input) !== this.fingerprint) return false;
    if ((input.sessionId ?? null) !== this.sessionId) return false;
    if (wantsWorkflow(input.prompt) && !this.workflow) return false;
    return !input.system?.trim() || input.system === this.system;
  }

  /** Send one message and stream its turn. `runId` is the run Bubble AI's tools work on during it. */
  async turn(input: RunInput, onEvent: (e: AdapterEvent) => void, runId?: string): Promise<RunResult> {
    if (!this.alive) throw new LiveSessionError("the live session has ended");
    if (this.current) throw new LiveSessionError("the live session is busy");
    const turn = new ClaudeTurn({ ...input, sessionId: this.sessionId }, onEvent);
    let finished!: (err: Error | null) => void;
    const ended = new Promise<Error | null>((r) => (finished = r));
    this.current = { turn, done: (err) => finished(err) };
    const skipped = claudeSkipsProject(input);
    if (skipped.length) onEvent({ type: "status", text: skippedProject(skipped) });
    this.lastUsed = noteUsed();
    const signal = input.signal;
    let killTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      // an interrupt leaves background sub-agents working: stopping them means stopping the process
      if (turn.agentsRunning || turn.done) return void killProcessTree(this.child);
      // stop this turn and keep the process: Claude Code ends the turn with its `result` line
      this.control({ subtype: "interrupt" });
      killTimer = setTimeout(() => this.current?.turn === turn && void killProcessTree(this.child), this.opts.interruptMs ?? 10_000);
      killTimer.unref?.();
    };
    try {
      // as its tools were given it: the name may carry a key that proves it's this very request (mac-work.ts)
      if (this.runFile) await fsp.writeFile(this.runFile, input.mcp?.env?.BUBBLE_RUN ?? runId ?? "", { mode: 0o600 });
      if (signal?.aborted) throw new Error("cancelled");
      signal?.addEventListener("abort", onAbort, { once: true });
      this.child.stdin.write(userLine(input.prompt, this.sessionId));
      const err = await ended;
      if (turn.sessionId) this.sessionId = turn.sessionId;
      if (signal?.aborted) throw new Error("cancelled");
      if (err) throw err;
      const { finalText, sessionId, error } = await turn.finish();
      if (error) throw new Error(error);
      return { finalText, sessionId };
    } finally {
      signal?.removeEventListener("abort", onAbort);
      if (killTimer) clearTimeout(killTimer);
      if (this.current?.turn === turn) {
        clearTimeout(this.current.wait);
        this.current = null;
      }
      this.lastUsed = noteUsed();
      if (this.runFile && this.alive) await fsp.writeFile(this.runFile, "", { mode: 0o600 }).catch(() => {});
    }
  }

  /** End the process (its input closes, so it exits; killed if it won't) and remove its files. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      if (!this.exited) {
        const exited = new Promise<void>((r) => this.exitWaiters.push(r));
        this.child.stdin.end();
        const t = setTimeout(() => void killProcessTree(this.child), this.opts.closeMs ?? 3000);
        t.unref?.();
        await exited;
        clearTimeout(t);
      }
      await this.files.cleanup();
    })();
    return this.closing;
  }

  private control(request: Record<string, unknown>) {
    this.child.stdin.write(JSON.stringify({ type: "control_request", request_id: `bubble_${++this.seq}`, request }) + "\n");
  }

  private onLine(m: any) {
    if (m.type === "control_response" || m.type === "control_cancel_request") return;
    if (m.type === "control_request") {
      // Claude Code asking its host (us). Nobody is there to approve a tool, as in a one-shot run,
      // so it's refused; routing approvals to a person is a separate change.
      const request_id = m.request_id;
      const response =
        m.request?.subtype === "can_use_tool"
          ? { subtype: "success", request_id, response: { behavior: "deny", message: "Nobody is here to approve this tool; it isn't allowed in this run." } }
          : { subtype: "error", request_id, error: `not supported: ${m.request?.subtype ?? "unknown"}` };
      this.child.stdin.write(JSON.stringify({ type: "control_response", response }) + "\n");
      return;
    }
    const cur = this.current;
    if (!cur) return; // between turns: nobody is listening
    cur.turn.line(m);
    if (!cur.turn.done) return;
    clearTimeout(cur.wait);
    if (!cur.turn.more) {
      cur.done(null);
      // a turn that failed can leave sub-agents going, and they'd write into the next one
      if (cur.turn.agentsRunning) void killProcessTree(this.child);
      return;
    }
    // background sub-agents: the reply isn't finished until Claude Code has heard from them
    const agents = cur.turn.agentsRunning > 0;
    cur.wait = setTimeout(
      () => {
        cur.done(null);
        // sub-agents it gave up on would write into the next turn
        if (agents) void killProcessTree(this.child);
      },
      agents ? (this.opts.quietAgentsMs ?? 30 * 60_000) : (this.opts.followUpMs ?? 20_000),
    );
    cur.wait.unref?.();
  }
}

function lastLine(s: string) {
  return s.trim().split("\n").pop() ?? "";
}
