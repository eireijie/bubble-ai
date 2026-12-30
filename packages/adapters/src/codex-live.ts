import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { modelRefused } from "@bubble-ai/core";
import type { AdapterEvent, LiveSession, McpServerSpec, RunInput, RunResult } from "./types.ts";
import { LiveSessionError, noteUsed, withoutRun } from "./claude-live.ts";
import { codexAppServerArgs, codexEnv, codexGoing, codexInstructions, codexPersonal, codexServerAnswer, codexServerEvent, codexSwappedModel, newServerRunState, reportCodexUsage, runCodexHome, type CodexSkill, type ServerRunState } from "./codex.ts";
import { codexHoldArgs, codexHolds, HOLD_ENV } from "./codex-hold.ts";
import { NO_PICTURE, codexInput, shownPictures } from "./pictures.ts";
import { launched, RunFiles, runJsonl, rewriteRunFile } from "./process.ts";

export interface CodexLiveOptions {
  /** how long starting up (its tools too) may take */
  startMs?: number;
  /** how long a cancelled turn gets to end on its own before the process is killed */
  interruptMs?: number;
  /** how long an early start gets to be taken back before the process is killed */
  dropMs?: number;
}
const START_MS = 200_000;
/** An early start nobody confirmed or dropped is dropped, long before its tools would stop waiting (codex-hold.ts). */
const EARLY_MS = 8000;
/** Taking one back takes a tenth of a second. Past this something is wrong, and the process ends with its tools still held. */
const DROP_MS = 5000;
/** Early turns a process ended with still in the conversation, by session: taken out when it's next opened. */
const leftIn = new Map<string, string>();

/** Who Codex is signed in as and its own settings: a process started before they changed must not go on. */
function signInStamp(home: string): string {
  const read = (name: string) => {
    try {
      return readFileSync(path.join(home, name), "utf8");
    } catch {
      return "";
    }
  };
  let who = read("auth.json");
  try {
    // the tokens in it are renewed all the time; whose they are is what counts
    const auth = JSON.parse(who);
    who = JSON.stringify([auth.tokens?.account_id ?? null, auth.OPENAI_API_KEY ?? null]);
  } catch {
    // not there, or not JSON: as it is
  }
  return createHash("sha256").update(JSON.stringify([who, read("config.toml")])).digest("hex");
}

interface Turn {
  st: ServerRunState;
  onEvent: (e: AdapterEvent) => void;
  id: string;
  /** another model may do the work: its error waits (codex.ts) */
  refused: string | null;
  heard?: RunInput["heard"];
  over: () => void;
  ended: Promise<void>;
}
/** A turn that began before it was certain: its tools are held, and what it says is kept. */
interface Early {
  turn: Turn;
  input: RunInput;
  kept: AdapterEvent[];
  /** Codex has taken it on */
  begun: Promise<void>;
  timer: ReturnType<typeof setTimeout>;
}
function newTurn(sessionId: string | null, onEvent: (e: AdapterEvent) => void): Turn {
  let over!: () => void;
  const ended = new Promise<void>((r) => { over = r; });
  return { st: newServerRunState(sessionId), onEvent, id: "", refused: null, over, ended };
}

/**
 * One `codex app-server` kept for a chat: it starts, brings up its tools and opens the chat's session
 * once, then takes a `turn/start` per message, so a later message skips all of that. Bubble AI's tools
 * start once with it, so they read the run they work on from BUBBLE_RUN_FILE (see ClaudeLiveSession).
 */
export class CodexLiveSession implements LiveSession {
  lastUsed = noteUsed();
  sessionId: string | null;
  /** the session it was started with: until its first message, one it opened for itself is nobody's yet */
  private readonly given: string | null;
  private spoken = false;
  private line: { send(obj: unknown): void; end(): void; stop(): void } | null = null;
  private stopper = new AbortController();
  private nextId = 0;
  private waiting = new Map<number, (m: any) => void>();
  private opening: Promise<void> | null = null;
  private opened = false;
  private dead = false;
  private closing: Promise<void> | null = null;
  private current: Turn | null = null;
  private ahead: Early | null = null;
  private dropping: Promise<void> | null = null;
  /** the early turn being dropped, until it has ended */
  private leaving: Turn | null = null;
  /** while this file is there, its tools wait; null where they can't be held */
  private hold: string | null = null;
  /** turns that are over: what still arrives from them isn't the next one's */
  private past = new Set<string>();
  private exited: Promise<void> = Promise.resolve();
  private stderr = "";
  private stamp: string;

  private constructor(
    private files: RunFiles,
    private runFile: string | null,
    private personal: { servers: string[]; skills: CodexSkill[] },
    private startedAs: string,
    private opts: CodexLiveOptions,
    input: RunInput,
  ) {
    this.sessionId = this.given = input.sessionId ?? null;
    this.stamp = signInStamp(runCodexHome(input));
  }

  static async start(binary: string, input: RunInput, opts: CodexLiveOptions = {}): Promise<CodexLiveSession> {
    if (process.env.BUBBLE_CODEX_EXEC === "1") throw new LiveSessionError("Codex runs once per message here");
    const files = new RunFiles("bubble-codex-live-");
    try {
      const personal = await codexPersonal(input);
      const runFile = input.mcp || input.browser ? (await files.add("run", "")).path : null;
      const live = new CodexLiveSession(files, runFile, personal, startsAs(input, personal), opts, input);
      const withRunFile = (s: McpServerSpec | undefined) => (s && runFile ? { ...s, env: { ...withoutRun(s)!.env, BUBBLE_RUN_FILE: runFile } } : s);
      const model = input.model ?? (await codexSwappedModel(input)) ?? undefined;
      const as: RunInput = { ...input, ...(model ? { model } : {}), mcp: withRunFile(input.mcp), browser: withRunFile(input.browser), signal: undefined };
      const holdArgs = codexHoldArgs(binary);
      const hold = holdArgs.length ? (await files.add("hold", "")).path : null;
      if (hold) rmSync(hold, { force: true });
      live.hold = hold;
      const l = await launched(as, binary, [...codexAppServerArgs(as, personal.servers, personal.skills), ...holdArgs], { ...codexEnv(as), ...(hold ? { [HOLD_ENV]: hold } : {}) });
      live.exited = runJsonl(l.command, l.args, { cwd: l.cwd, env: l.env, signal: live.stopper.signal, talk: (x) => { live.line = x; }, heard: () => live.current?.heard?.() }, (m) => live.onLine(m)).then(
        (r) => { live.stderr = r.stderr; live.gone(); },
        (err) => { live.stderr = (err as Error).message; live.gone(); },
      );
      return live;
    } catch (err) {
      await files.cleanup();
      throw err instanceof LiveSessionError ? err : new LiveSessionError(`couldn't start Codex: ${(err as Error).message}`);
    }
  }

  get alive() {
    return !this.closing && !this.dead;
  }
  get busy() {
    return !!this.current;
  }

  /** The same start-up settings and instructions, the same session, signed in as the same person. Effort goes with each message. */
  compatible(input: RunInput): boolean {
    if (!this.alive || (input.sessionId ?? null) !== (this.spoken ? this.sessionId : this.given)) return false;
    if (signInStamp(runCodexHome(input)) !== this.stamp) return false;
    const now = startsAs(input, this.personal);
    // a harness "/" command comes with no instructions of its own: it fits any
    return now === this.startedAs || (!input.system?.trim() && startsAs({ ...input, system: "" }, this.personal) === strip(this.startedAs));
  }

  /** Start up and open the session, so the first message doesn't wait for it. */
  open(input: RunInput): Promise<void> {
    this.opening ??= this.openUp(input);
    return this.opening;
  }
  private async openUp(input: RunInput) {
    const timer = setTimeout(() => this.stopper.abort(), this.opts.startMs ?? START_MS);
    try {
      await this.call("initialize", { clientInfo: { name: "bubble-ai", title: "Bubble AI", version: "1" }, ...(this.hold ? { capabilities: { experimentalApi: true } } : {}) });
      this.line?.send({ jsonrpc: "2.0", method: "initialized" });
      const instructions = codexInstructions(input);
      const common = { approvalPolicy: "never", ...(instructions ? { developerInstructions: instructions } : {}) };
      if (this.hold && !codexHolds(await this.call("hooks/list", { cwds: [input.cwd] }).catch(() => null))) this.hold = null;
      const left = this.sessionId ? leftIn.get(this.sessionId) : undefined;
      const r = this.sessionId ? await this.call("thread/resume", { threadId: this.sessionId, excludeTurns: true, ...common }) : await this.call("thread/start", common);
      if (!r?.thread?.id) throw new LiveSessionError("Codex didn't open a session");
      this.sessionId = r.thread.id;
      if (left) {
        leftIn.delete(r.thread.id);
        await this.call("thread/revert", { threadId: r.thread.id, beforeTurnId: left }).catch(() => {});
      }
      // a turn can only be taken back out of a conversation kept the newer way
      if (r.thread.historyMode !== "paginated") this.hold = null;
      this.opened = true;
    } catch (err) {
      void this.close();
      throw err instanceof LiveSessionError ? err : new LiveSessionError((err as Error).message);
    } finally {
      clearTimeout(timer);
    }
  }

  private async begin(input: RunInput, onEvent?: (e: AdapterEvent) => void): Promise<any> {
    const start = (pictures: ReturnType<typeof shownPictures>) => this.call("turn/start", { threadId: this.sessionId, input: codexInput(input.prompt, pictures), ...(input.effort ? { effort: input.effort } : {}) });
    const pictures = shownPictures(input, input.prompt);
    if (!pictures.length) return start([]);
    return start(pictures).catch((err) => {
      if (!this.alive || input.signal?.aborted) throw err;
      onEvent?.({ type: "status", text: NO_PICTURE });
      return start([]);
    });
  }

  async early(input: RunInput): Promise<boolean> {
    const free = () => !!this.hold && this.opened && this.alive && !this.current && !this.ahead && !this.dropping;
    if (!free()) return false;
    // a command left running from before could be typed into without the hook, or end with a dropped turn
    const running = await this.call("thread/backgroundTerminals/list", { threadId: this.sessionId }).then((r) => r?.data?.length !== 0, () => true);
    if (running || !free() || !this.hold) return false;
    const kept: AdapterEvent[] = [];
    const turn = newTurn(this.sessionId, (e) => kept.push(e));
    writeFileSync(this.hold, "", { mode: 0o600 });
    this.lastUsed = noteUsed();
    const begun = this.begin(input).then((r) => { turn.id = String(r?.turn?.id ?? ""); if (!turn.id) throw new LiveSessionError("Codex didn't start"); });
    const early: Early = { turn, input, kept, begun, timer: setTimeout(() => void this.dropEarly(), EARLY_MS) };
    early.timer.unref?.();
    this.ahead = early;
    try {
      await begun;
      return true;
    } catch {
      await this.dropEarly();
      return false;
    }
  }

  dropEarly(): Promise<void> {
    const early = this.ahead;
    if (!early) return this.dropping ?? Promise.resolve();
    this.ahead = null;
    clearTimeout(early.timer);
    const { turn } = early;
    this.leaving = turn;
    let out = false, timer: NodeJS.Timeout | undefined;
    const back = async () => {
      await early.begun;
      // a turn it has only just taken on can't be interrupted for a moment, so it's asked until it does
      while (!turn.st.done && this.alive) {
        const heard = await this.call("turn/interrupt", { threadId: this.sessionId, turnId: turn.id }).then(() => true, () => false);
        await Promise.race([turn.ended, new Promise((r) => setTimeout(r, heard ? 1000 : 25))]);
      }
      this.past.add(turn.id);
      await this.call("thread/revert", { threadId: this.sessionId, beforeTurnId: turn.id });
      out = true;
      if (this.alive) rmSync(this.hold!, { force: true });
    };
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("it didn't stop")), this.opts.dropMs ?? DROP_MS); });
    return (this.dropping = Promise.race([back(), late])
      // its tools stay held until it's gone: it must not carry on with something nobody asked
      .catch(async () => { if (!out) { this.leave(turn); await this.close(); } })
      .finally(() => { clearTimeout(timer); this.leaving = null; this.dropping = null; }));
  }
  /** The process ends with this in the conversation: it's taken out when the conversation is next opened. */
  private leave(turn: Turn) {
    if (turn.id && this.sessionId) leftIn.set(this.sessionId, turn.id);
  }

  /** The turn that's on its way already, when this is what it was asked. */
  private async confirmed(input: RunInput): Promise<Early | null> {
    const early = this.ahead;
    if (early && early.input.prompt === input.prompt && !input.images?.length && (early.input.effort ?? null) === (input.effort ?? null)) {
      // it's this message's turn from here on: what it says next is already the answer
      this.ahead = null;
      this.current = early.turn;
      clearTimeout(early.timer);
      let timer: NodeJS.Timeout | undefined;
      const slow = new Promise<boolean>((r) => { timer = setTimeout(() => r(false), this.opts.dropMs ?? DROP_MS); });
      if (await Promise.race([early.begun.then(() => true, () => false), slow]).finally(() => clearTimeout(timer))) return early;
      this.current = null;
      this.ahead = early;
    }
    await this.dropEarly();
    if (!this.alive) throw new LiveSessionError("Codex stopped");
    return null;
  }

  async turn(input: RunInput, onEvent: (e: AdapterEvent) => void, runId?: string): Promise<RunResult> {
    if (!this.alive) throw new LiveSessionError("the live session has ended");
    if (this.current) throw new LiveSessionError("the live session is busy");
    const early = this.ahead || this.dropping ? await this.confirmed(input) : null;
    const turn = early?.turn ?? newTurn(this.sessionId, onEvent);
    this.current = turn;
    turn.heard = input.heard;
    // one that began early may have a tool waiting already
    turn.heard?.(turn.st.going.size);
    this.lastUsed = noteUsed();
    const { signal } = input;
    let killTimer: NodeJS.Timeout | undefined;
    let released = !early;
    const onAbort = () => {
      // nothing to interrupt while it is still starting
      if (!turn.id) return void this.close();
      void this.call("turn/interrupt", { threadId: this.sessionId, turnId: turn.id }).catch(() => {});
      killTimer = setTimeout(() => void this.close(), this.opts.interruptMs ?? 3000);
      killTimer.unref?.();
    };
    try {
      // as its tools were given it: the name may carry a key that proves it's this very request (mac-work.ts)
      if (this.runFile) await rewriteRunFile(this.runFile, input.mcp?.env?.BUBBLE_RUN ?? runId ?? "");
      if (signal?.aborted) throw new Error("cancelled");
      signal?.addEventListener("abort", onAbort, { once: true });
      await this.open(input);
      if (signal?.aborted) throw new Error("cancelled");
      turn.st.sessionId = this.sessionId;
      if ((input.sessionId ?? null) !== this.sessionId) onEvent({ type: "session", id: this.sessionId! });
      this.spoken = true;
      if (early) {
        // its tools know whose work it is by now, so they may go
        rmSync(this.hold!, { force: true });
        released = true;
        for (const e of early.kept.splice(0)) onEvent(e);
        turn.onEvent = onEvent;
      } else turn.id = String((await this.begin(input, onEvent))?.turn?.id ?? "");
      const turnId = turn.id;
      if (signal?.aborted) onAbort();
      else if (turnId)
        input.onSteerable?.(async (text) => {
          if (this.current !== turn || turn.st.done) return false;
          return this.call("turn/steer", { threadId: this.sessionId, input: [{ type: "text", text, text_elements: [] }], expectedTurnId: turnId }).then(() => true, () => false);
        });
      await turn.ended;
      if (signal?.aborted) throw new Error("cancelled");
      const { st } = turn;
      // a model this sign-in can't use: the one-shot way finds one it can, and the next process starts on that
      if (turn.refused && !st.wrote) throw new LiveSessionError(turn.refused);
      if (!st.done) throw new LiveSessionError(this.stderr.trim().split("\n").pop() || "Codex stopped before it finished");
      await reportCodexUsage(input, this.sessionId, st.tokens, onEvent);
      if (st.error && !st.finalText) throw new Error(st.error);
      return { finalText: st.finalText, sessionId: this.sessionId };
    } catch (err) {
      if (signal?.aborted) throw new Error("cancelled");
      if (turn.refused) void this.close();
      throw err;
    } finally {
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(killTimer);
      if (turn.id) this.past.add(turn.id);
      // stopped before its tools were let go: it ends here, still held, or they'd go by themselves later
      if (!released) { this.leave(turn); await this.close(); }
      this.current = null;
      this.lastUsed = noteUsed();
      if (this.runFile && this.alive) await rewriteRunFile(this.runFile, "").catch(() => {});
    }
  }

  /** End the process (its input closes, so it exits; killed if it won't) and remove its files. */
  close(): Promise<void> {
    this.closing ??= (async () => {
      if (this.ahead) { clearTimeout(this.ahead.timer); this.leave(this.ahead.turn); }
      this.line?.end();
      const timer = setTimeout(() => this.stopper.abort(), 2000);
      timer.unref?.();
      if (this.current || this.ahead || this.dropping) this.stopper.abort();
      await Promise.race([this.exited, new Promise((r) => setTimeout(r, 9000).unref())]);
      clearTimeout(timer);
      await this.files.cleanup();
    })();
    return this.closing;
  }

  private gone() {
    this.dead = true;
    for (const done of this.waiting.values()) done({ gone: true });
    this.waiting.clear();
    this.current?.over();
    this.ahead?.turn.over();
  }

  private call(method: string, params: unknown): Promise<any> {
    if (this.dead) return Promise.reject(new LiveSessionError("Codex stopped"));
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.waiting.set(id, (m) => {
        if (m.gone) reject(new LiveSessionError(this.stderr.trim().split("\n").pop() || "Codex stopped"));
        else if (m.error) reject(new LiveSessionError(m.error.message ?? `Codex refused ${method}`));
        else resolve(m.result);
      });
      this.line?.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  private onLine(m: any) {
    if (m.id !== undefined && !m.method) {
      const done = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      return done?.(m);
    }
    // its questions to us (approvals, sign-in prompts): declined, since nobody is there to answer
    if (m.id !== undefined) return this.line?.send({ jsonrpc: "2.0", id: m.id, result: codexServerAnswer(m.method) });
    const turn = this.current ?? this.ahead?.turn ?? this.leaving;
    if (!turn || !this.opened) return;
    const of = m.params?.turnId ?? m.params?.turn?.id;
    if (of && this.past.has(of)) return;
    for (const e of codexServerEvent(m, turn.st)) {
      if (e.type === "error" && !turn.st.wrote && modelRefused(e.message) !== null) turn.refused = e.message;
      else turn.onEvent(e);
    }
    const going = codexGoing(m, turn.st.going);
    turn.heard?.(going);
    if (turn.st.done) turn.over();
  }
}

/** Everything a process starts with, as one text: another is needed once any of it changes. */
function startsAs(input: RunInput, personal: { servers: string[]; skills: CodexSkill[] }): string {
  const as: RunInput = { ...input, effort: undefined, mcp: withoutRun(input.mcp), browser: withoutRun(input.browser), sessionId: undefined };
  return JSON.stringify([input.cwd, codexAppServerArgs(as, personal.servers, personal.skills), codexEnv(as), input.options ?? {}]);
}
/** The same without the instructions. */
function strip(startedAs: string): string {
  const [cwd, args, ...rest] = JSON.parse(startedAs) as [string, string[], ...unknown[]];
  const at = args.findIndex((a) => a.startsWith("developer_instructions="));
  return JSON.stringify([cwd, at < 1 ? args : [...args.slice(0, at - 1), ...args.slice(at + 1)], ...rest]);
}
