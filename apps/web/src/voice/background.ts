/**
 * Work a call keeps going in the background: an agent's long run (tools, computer use) that the call
 * no longer waits on, so the person can go on talking while it works. This file only keeps the
 * books (which runs, what each is doing, what to say about them, and when) and has no timers or
 * browser calls; call.ts decides when it is safe to speak.
 */

export interface BackgroundTask {
  runId: string;
  /** where its answer will be posted: the thread it runs in, null at the top of the chat */
  threadId: string | null;
  /** what it is doing now ("Reading main.ts"), or what it was asked */
  label: string;
  startedAt: number;
  /** when something was last said about it (it was handed over just then, so that counts) */
  spokeAt: number;
  /** progress lines said so far */
  updates: number;
}

export interface Announcement {
  runId: string;
  kind: "progress" | "done";
  text: string;
  at: number;
}

export interface BackgroundOptions {
  /** most announcements held at once; the oldest progress line goes first when it is full */
  maxHeld?: number;
  /** at least this long between two progress lines from one task */
  progressGapMs?: number;
  /** at most this many progress lines per task (its answer is always said) */
  maxUpdates?: number;
  /** a progress line not said within this long is old news and dropped */
  progressStaleMs?: number;
  /** an answer not said within this long is dropped (it is in the chat) */
  doneStaleMs?: number;
  now?: () => number;
}

const DEFAULTS: Required<Omit<BackgroundOptions, "now">> = {
  maxHeld: 3,
  progressGapMs: 30_000,
  maxUpdates: 3,
  progressStaleMs: 45_000,
  doneStaleMs: 5 * 60_000,
};

/** One sentence, at most `max` characters, cut at a word. */
export function brief(text: string, max = 160): string {
  const plain = text.replace(/\s+/g, " ").trim();
  return plain.length > max ? `${plain.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : plain;
}

export class BackgroundWork {
  private tasks = new Map<string, BackgroundTask>();
  private held: Announcement[] = [];
  private o: Required<Omit<BackgroundOptions, "now">>;
  private now: () => number;
  constructor(options: BackgroundOptions = {}) {
    const { now, ...rest } = options;
    this.o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) };
    this.now = now ?? (() => Date.now());
  }

  get size() { return this.tasks.size; }
  has(runId: string) { return this.tasks.has(runId); }
  get(runId: string) { return this.tasks.get(runId); }
  list() { return [...this.tasks.values()]; }
  runIds() { return [...this.tasks.keys()]; }
  /** The task whose answer goes to this thread (null: the top of the chat), if any. */
  forThread(threadId: string | null | undefined): BackgroundTask | undefined {
    return this.list().find((t) => t.threadId === (threadId ?? null));
  }
  /** For the call card: how many are running and what the newest is doing. */
  summary(): { count: number; label: string } {
    const newest = this.list().at(-1);
    return { count: this.tasks.size, label: newest?.label ?? "" };
  }

  /** Start keeping track of a run the call stopped waiting on. */
  add(runId: string, threadId: string | null, label: string) {
    if (this.tasks.has(runId)) return;
    const now = this.now();
    this.tasks.set(runId, { runId, threadId, label, startedAt: now, spokeAt: now, updates: 0 });
  }
  /** What it is doing now. */
  activity(runId: string, label: string) {
    const task = this.tasks.get(runId);
    if (task && label) task.label = label;
  }

  /**
   * Something it said along the way ("I've sorted the first 500"). Held to be said when it's
   * safe, unless one was said lately or enough already were. Returns whether it was kept.
   */
  progress(runId: string, text: string): boolean {
    const task = this.tasks.get(runId);
    const line = brief(text);
    if (!task || !line) return false;
    const now = this.now();
    if (task.updates >= this.o.maxUpdates) return false;
    if (now - task.spokeAt < this.o.progressGapMs) return false;
    // a newer line from the same task replaces one still waiting
    this.held = this.held.filter((a) => !(a.runId === runId && a.kind === "progress"));
    task.spokeAt = now;
    task.updates++;
    this.hold({ runId, kind: "progress", text: line, at: now });
    return true;
  }

  /** It finished: no longer tracked, and its answer waits to be said. Returns the finished task. */
  done(runId: string, text: string): BackgroundTask | undefined {
    const task = this.tasks.get(runId);
    if (!task) return undefined;
    this.tasks.delete(runId);
    // its progress lines are old news now
    this.held = this.held.filter((a) => a.runId !== runId);
    const line = text.trim();
    if (line) this.hold({ runId, kind: "done", text: line, at: this.now() });
    return task;
  }

  /** It was stopped or its answer won't come: forget it and anything waiting to be said about it. */
  forget(runId: string) {
    this.tasks.delete(runId);
    this.held = this.held.filter((a) => a.runId !== runId);
  }

  private hold(a: Announcement) {
    this.held.push(a);
    while (this.held.length > this.o.maxHeld) {
      const oldestProgress = this.held.findIndex((h) => h.kind === "progress");
      this.held.splice(oldestProgress >= 0 ? oldestProgress : 0, 1);
    }
  }

  /** How many announcements are waiting (stale ones not counted). */
  get waiting() { this.dropStale(); return this.held.length; }

  private dropStale() {
    const now = this.now();
    this.held = this.held.filter((a) => now - a.at < (a.kind === "done" ? this.o.doneStaleMs : this.o.progressStaleMs));
  }

  /** The next thing to say, oldest first, skipping what has gone stale. */
  next(): Announcement | undefined {
    this.dropStale();
    return this.held.shift();
  }

  /** Hang-up or "stop": nothing tracked and nothing left to say. */
  clear() {
    this.tasks.clear();
    this.held = [];
  }
}
