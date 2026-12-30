import { LiveSessionError, type AdapterEvent, type LiveSession, type RunInput, type RunResult } from "@bubble-ai/adapters";

export type { LiveSession };
type Start = (input: RunInput) => Promise<LiveSession>;

export interface LiveSessionsOptions {
  /** how to start a process when the message doesn't say (each harness's `live`) */
  start?: Start;
  /** close a process nobody has written to for this long (default 10 minutes) */
  idleMs?: number;
  /** live processes at most on this device (default 4); the one idle longest closes first */
  max?: number;
  log?: (msg: string) => void;
}

export const LIVE_IDLE_MS = 10 * 60_000;
export const LIVE_MAX = 4;
/** One brought up for a call that then said nothing doesn't stay as long. */
export const READY_IDLE_MS = 3 * 60_000;

/**
 * Live harness processes on this device, one per chat (the daemon's session key: agent × channel ×
 * thread × chat). A message for a chat whose process is up goes straight to it; one whose settings
 * changed gets a new process that resumes the same harness session.
 */
export class LiveSessions {
  private sessions = new Map<string, { s: LiveSession; timer?: NodeJS.Timeout }>();

  constructor(private opts: LiveSessionsOptions = {}) {}

  get size() {
    return this.sessions.size;
  }

  has(key: string) {
    return this.sessions.has(key);
  }

  /** One turn in `key`'s live process, started (or restarted) as needed. Throws LiveSessionError when the process itself failed. */
  async run(key: string, input: RunInput, onEvent: (e: AdapterEvent) => void, runId?: string, start = this.opts.start): Promise<RunResult> {
    let entry = this.sessions.get(key);
    if (entry?.s.busy) throw new LiveSessionError("this chat's live session is busy");
    if (entry && !entry.s.compatible(input)) {
      this.opts.log?.(entry.s.alive ? `live session ${key}: settings changed, restarting it` : `live session ${key} had ended; starting it again`);
      await this.drop(key);
      entry = undefined;
    }
    if (!entry) {
      await this.makeRoom();
      let s: LiveSession;
      try {
        s = await start!(input);
      } catch (err) {
        throw err instanceof LiveSessionError ? err : new LiveSessionError((err as Error).message);
      }
      entry = { s };
      this.sessions.set(key, entry);
    }
    const e = entry;
    if (e.timer) clearTimeout(e.timer);
    e.timer = undefined;
    try {
      return await e.s.turn(input, onEvent, runId);
    } finally {
      if (!e.s.alive) {
        if (this.sessions.get(key) === e) this.sessions.delete(key);
        void e.s.close();
      } else if (this.sessions.get(key) === e) {
        e.timer = setTimeout(() => {
          if (this.sessions.get(key) !== e || e.s.busy) return;
          this.opts.log?.(`live session ${key} idle; closing it`);
          void this.drop(key);
        }, this.opts.idleMs ?? LIVE_IDLE_MS);
        e.timer.unref?.();
      }
    }
  }

  /** Bring `key`'s process up without a message. Does nothing when one is there; throws when it can't. */
  async ready(key: string, input: RunInput, start = this.opts.start): Promise<void> {
    const there = this.sessions.get(key);
    if (there && (there.s.busy || there.s.compatible(input))) return;
    await this.drop(key);
    await this.makeRoom();
    const s = await start!(input);
    const e: { s: LiveSession; timer?: NodeJS.Timeout } = { s };
    this.sessions.set(key, e);
    e.timer = setTimeout(() => { if (this.sessions.get(key) === e && !e.s.busy) void this.drop(key); }, READY_IDLE_MS);
    e.timer.unref?.();
    try {
      await s.open?.(input);
    } catch (err) {
      if (this.sessions.get(key) === e) await this.drop(key);
      throw err;
    }
  }

  private earlies = new Map<string, LiveSession>();
  /** Start on something that isn't certain, in the process already open for this chat. False when there's none, or it can't. */
  async early(key: string, input: RunInput, id: string): Promise<boolean> {
    const s = this.sessions.get(key)?.s;
    if (!s?.early || s.busy || !s.compatible(input)) return false;
    this.earlies.set(id, s);
    const begun = await s.early(input);
    if (!begun) this.earlies.delete(id);
    // confirmed or dropped, nobody asks for it by this name for long
    else setTimeout(() => this.earlies.delete(id), 30_000).unref?.();
    return begun;
  }
  async dropEarly(id: string): Promise<boolean> {
    const s = this.earlies.get(id);
    this.earlies.delete(id);
    await s?.dropEarly?.();
    return !!s;
  }

  /** The process brought up for a chat that had no name yet is this chat's. */
  adopt(from: string, to: string): boolean {
    const e = this.sessions.get(from);
    if (!e || this.sessions.has(to)) return false;
    this.sessions.delete(from);
    this.sessions.set(to, e);
    // its closing was set for the name it had; the message about to go to it sets the next
    if (e.timer) clearTimeout(e.timer);
    e.timer = undefined;
    return true;
  }

  /** Close one chat's process. */
  async drop(key: string) {
    const e = this.sessions.get(key);
    if (!e) return;
    this.sessions.delete(key);
    if (e.timer) clearTimeout(e.timer);
    // words it had started on that nobody confirmed don't stay in the conversation
    await e.s.dropEarly?.();
    await e.s.close();
  }

  /** Close them all (the device paused or stopped). */
  async closeAll() {
    await Promise.all([...this.sessions.keys()].map((k) => this.drop(k)));
  }

  /** Get under the cap before a new process starts: the one idle longest goes; when every one is working, this message runs one-shot. */
  private async makeRoom() {
    const max = this.opts.max ?? LIVE_MAX;
    while (this.sessions.size >= max) {
      const idle = [...this.sessions.entries()].filter(([, e]) => !e.s.busy).sort((a, b) => a[1].s.lastUsed - b[1].s.lastUsed)[0];
      if (!idle) throw new LiveSessionError(`all ${max} live sessions on this device are working`);
      this.opts.log?.(`live session ${idle[0]} closed to make room`);
      await this.drop(idle[0]);
    }
  }
}

/**
 * Answer a message in its chat's live process, or the one-shot way when the live process failed
 * before the harness got going (it died, couldn't start, every live slot is working). Its process
 * is dropped then, and the agent is never left silent. A harness that answered with an error, a
 * cancel, or a failure after real work is passed on as is: running it again would double it.
 */
export async function runLiveOrOnce(o: {
  pool: LiveSessions;
  key: string;
  input: RunInput;
  onEvent: (e: AdapterEvent) => void;
  runId?: string;
  start?: Start;
  once: () => Promise<RunResult>;
  progressed: () => boolean;
  log?: (msg: string) => void;
}): Promise<RunResult> {
  try {
    return await o.pool.run(o.key, o.input, o.onEvent, o.runId, o.start);
  } catch (err) {
    if (!(err instanceof LiveSessionError) || o.input.signal?.aborted || o.progressed()) throw err;
    o.log?.(`live session failed (${err.message}); answering this one the one-shot way`);
    await o.pool.drop(o.key).catch(() => {});
    return o.once();
  }
}

/**
 * Does this run go to its chat's kept process? Only for a harness that can stay open. Background
 * checks, sorting, memory and greetings (fresh or bare) and VM runs are one-shot.
 */
export function keepsOpen(adapter: { live?: unknown }, run: { fresh?: boolean; bare?: boolean }, inside: boolean): boolean {
  return !!adapter.live && !run.fresh && !run.bare && !inside;
}

/** Live sessions are on unless the device's config or BUBBLE_LIVE_SESSIONS=0 turns them off. */
export function liveSessionsOn(cfg: { liveSessions?: boolean | object }, env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.BUBBLE_LIVE_SESSIONS ?? env.WISP_LIVE_SESSIONS;
  if (v !== undefined && /^(0|false|off|no)$/i.test(v.trim())) return false;
  return cfg.liveSessions !== false;
}
