import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { AdapterEvent, LiveSession, McpServerSpec, RunInput, RunResult } from "./types.ts";
import { AcpConnection, AcpError, acpFailure, openAcpSession, parseAcpUpdate, permissionOutcome, promptAcp, spawnAcp, type AcpCommand } from "./acp.ts";
import { LiveSessionError, claudeLiveFingerprint, noteUsed } from "./claude-live.ts";
import { RunFiles } from "./process.ts";

/** What keeping one ACP app's process open takes (ACP_KEEP_OPEN). */
export interface AcpKeep {
  /** the folder its sign-in and provider settings are read from, given the run's environment */
  home: (env: Record<string, string | undefined>) => string;
  /** its usage counts everything since the process started, not the last prompt */
  totalUsage?: boolean;
  /** after a cancel it sends the cancelled request again in front of the next message, as something to correct */
  repeatsCancelled?: boolean;
}

/** Said first in that next message: what was stopped stays stopped, whatever comes next. */
export const STOPPED_BEFORE = "(What's written above this was stopped by the person. It isn't being asked again: don't start it or carry on with it unless the message below asks for it.)\n\n";

export interface AcpLiveOptions {
  /** how long a cancelled turn gets to end on its own before the process is killed */
  interruptMs?: number;
}

/**
 * A digest of who the app in `home` is signed in as and what it talks to. auth.json is rewritten for
 * each run and by the app itself, so only its provider and lasting tokens count.
 */
function signinStamp(home: string): string {
  const read = (name: string) => {
    try {
      return readFileSync(path.join(home, name), "utf8");
    } catch {
      return "";
    }
  };
  let auth = read("auth.json");
  try {
    const parsed = JSON.parse(auth);
    const tokens: string[] = [];
    const walk = (v: unknown, key: string) => {
      if (typeof v === "string") key === "refresh_token" && tokens.push(v);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
    };
    walk(parsed, "");
    auth = JSON.stringify([parsed.active_provider ?? null, [...new Set(tokens)].sort()]);
  } catch {
    // not there, or not JSON: as it is
  }
  return createHash("sha256").update(JSON.stringify([read("config.yaml"), read(".env"), read("SOUL.md"), auth])).digest("hex");
}

const USAGE_COUNTS = ["totalTokens", "inputTokens", "outputTokens", "thoughtTokens", "cachedReadTokens", "cachedWriteTokens"];

/** The turn going on: only what arrives while it prompts is its own. */
interface Turn {
  input: RunInput;
  onEvent: (e: AdapterEvent) => void;
  text: string;
  prompting: boolean;
  tools: Map<string, string>;
  agents: Map<string, string[]>;
}

/**
 * One ACP agent process kept for a chat: it is initialized and given its session on the first
 * message, then takes a `session/prompt` per message, so later messages skip the app and Bubble AI's
 * tools starting again. Bubble AI's tools start once with the session, so they read the run they
 * work on from BUBBLE_RUN_FILE (see ClaudeLiveSession), rewritten before each turn.
 */
export class AcpLiveSession implements LiveSession {
  lastUsed = noteUsed();
  sessionId: string | null;
  private readonly fingerprint: string;
  private stamp = "";
  private opened = false;
  private current: Turn | null = null;
  private closing: Promise<void> | null = null;
  private conn!: AcpConnection;
  private last: Record<string, number> = {};
  /** a prompt was cancelled, and no message has gone after it yet */
  private cut = false;

  private constructor(
    private label: string,
    private keep: AcpKeep,
    private files: RunFiles,
    private runFile: string | null,
    private opts: AcpLiveOptions,
    input: RunInput,
  ) {
    this.fingerprint = claudeLiveFingerprint(input);
    this.sessionId = input.sessionId ?? null;
  }

  static async start(label: string, command: AcpCommand, keep: AcpKeep, input: RunInput, opts: AcpLiveOptions = {}): Promise<AcpLiveSession> {
    const files = new RunFiles("wisp-acp-live-", input.lock?.temp);
    try {
      const runFile = input.mcp || input.browser ? (await files.add("run", "")).path : null;
      const live = new AcpLiveSession(label, keep, files, runFile, opts, input);
      live.conn = await spawnAcp(
        label,
        input,
        command,
        (method, params) => live.onUpdate(method, params),
        async (method, params) => {
          if (method !== "session/request_permission") throw new Error(`${method} is not supported by Bubble AI`);
          const turn = live.current;
          // nobody's turn, or a cancelled one: nothing more may run
          if (!turn || turn.input.signal?.aborted) return { outcome: { outcome: "cancelled" } };
          return permissionOutcome(params, turn.input.access ?? "edit");
        },
      );
      return live;
    } catch (err) {
      await files.cleanup();
      throw new LiveSessionError(`couldn't start ${label}: ${(err as Error).message}`);
    }
  }

  get alive() {
    return !this.closing && !this.conn.dead;
  }

  get busy() {
    return !!this.current;
  }

  /** the process id, while it runs */
  get pid() {
    return this.conn.child.pid;
  }

  /** Same start-up settings, same harness session, and signed in the same way as when it last answered. */
  compatible(input: RunInput): boolean {
    if (!this.alive || claudeLiveFingerprint(input) !== this.fingerprint) return false;
    if ((input.sessionId ?? null) !== this.sessionId) return false;
    return !this.stamp || signinStamp(this.keep.home({ ...process.env, ...input.env })) === this.stamp;
  }

  async turn(input: RunInput, onEvent: (e: AdapterEvent) => void, runId?: string): Promise<RunResult> {
    if (!this.alive) throw new LiveSessionError("the live session has ended");
    if (this.current) throw new LiveSessionError("the live session is busy");
    const turn: Turn = { input, onEvent, text: "", prompting: false, tools: new Map(), agents: new Map() };
    this.current = turn;
    this.lastUsed = noteUsed();
    const signal = input.signal;
    let killTimer: NodeJS.Timeout | undefined;
    const onAbort = () => {
      // nothing to interrupt while it is still starting
      if (!turn.prompting) return void this.close();
      // the next message waits for this prompt's answer, so nothing of this turn reaches it
      this.cut = true;
      this.conn.notify("session/cancel", { sessionId: this.sessionId });
      killTimer = setTimeout(() => void this.close(), this.opts.interruptMs ?? 3000);
      killTimer.unref?.();
    };
    try {
      // as its tools were given it: the name may carry a key that proves it's this very request (mac-work.ts)
      if (this.runFile) await fsp.writeFile(this.runFile, input.mcp?.env?.BUBBLE_RUN ?? runId ?? "", { mode: 0o600 });
      if (signal?.aborted) throw new Error("cancelled");
      signal?.addEventListener("abort", onAbort, { once: true });
      let prompt = input.prompt;
      if (!this.opened) {
        const withRunFile = (s: McpServerSpec | undefined) => (s && this.runFile ? { ...s, env: { ...s.env, BUBBLE_RUN_FILE: this.runFile } } : s);
        const s = await openAcpSession(this.conn, this.label, { ...input, mcp: withRunFile(input.mcp), browser: withRunFile(input.browser) }, onEvent, (id) => (this.sessionId = id));
        prompt = s.prompt;
        this.opened = true;
      }
      if (signal?.aborted) throw new Error("cancelled");
      // a "/" command goes as typed, and the cancelled request waits for the message after it
      if (this.cut && this.keep.repeatsCancelled && !prompt.trimStart().startsWith("/")) prompt = STOPPED_BEFORE + prompt;
      if (!prompt.trimStart().startsWith("/")) this.cut = false;
      turn.prompting = true;
      return await promptAcp(this.conn, this.label, input, this.sessionId!, prompt, onEvent, () => turn.text, (u) => this.spent(u));
    } catch (err) {
      if (signal?.aborted) throw new Error("cancelled");
      // the process died or stopped answering, as opposed to the agent answering with an error
      if (!(err instanceof AcpError) && (this.conn.dead || /timed out$/.test((err as Error).message))) {
        void this.close();
        throw new LiveSessionError((err as Error).message);
      }
      throw new Error(acpFailure(err, this.label));
    } finally {
      signal?.removeEventListener("abort", onAbort);
      if (killTimer) clearTimeout(killTimer);
      this.current = null;
      this.lastUsed = noteUsed();
      // a session half set up can't take another message
      if (!this.opened) void this.close();
      else if (this.alive) {
        this.stamp = signinStamp(this.keep.home({ ...process.env, ...input.env }));
        if (this.runFile) await fsp.writeFile(this.runFile, "", { mode: 0o600 }).catch(() => {});
      }
    }
  }

  /** End the process (killed if it won't) and remove its files. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      this.conn.close();
      await Promise.race([Promise.all([this.conn.exited, this.conn.stopped]), new Promise((r) => setTimeout(r, 6000).unref())]);
      await this.files.cleanup();
    })();
    return this.closing;
  }

  private onUpdate(method: string, params: any) {
    const turn = this.current;
    if (method !== "session/update" || !turn?.prompting || params?.sessionId !== this.sessionId) return;
    // the end of a tool call an earlier turn began
    if (params.update?.sessionUpdate === "tool_call_update" && !turn.tools.has(params.update.toolCallId)) return;
    for (const e of parseAcpUpdate(params.update, turn.tools, turn.agents)) {
      if (e.type === "text") turn.text += e.text;
      turn.onEvent(e);
    }
  }

  /** This prompt's share of a usage that counts since the process started. */
  private spent(usage: any) {
    if (!this.keep.totalUsage || !usage) return usage;
    const before = this.last;
    this.last = usage;
    // lower than last time: the app started counting again
    if (USAGE_COUNTS.some((k) => (usage[k] ?? 0) < (before[k] ?? 0))) return usage;
    return { ...usage, ...Object.fromEntries(USAGE_COUNTS.filter((k) => typeof usage[k] === "number").map((k) => [k, usage[k] - (before[k] ?? 0)])) };
  }
}
