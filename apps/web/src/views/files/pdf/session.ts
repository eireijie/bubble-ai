/**
 * Saving an open PDF. Changes collect here, go to the server a few at a time with the version they
 * were made on, and stay on this device until the server has them: closing the tab, losing the
 * connection or someone else changing the file doesn't lose them. One per file and person; it goes
 * on saving after the screen is closed.
 */
import { fieldValues, invertStep, newKey, rebase, replay, toOps, type Clash, type Op, type Sheet, type Step, type Values } from "./model.ts";

export interface Server {
  edit(ops: Op[], ifVersion: number): Promise<{ version: number | null }>;
  restore(version: number, ifVersion: number): Promise<{ version: number | null }>;
  /** whether `version` is one this person made */
  madeByMe(version: number): Promise<boolean>;
}

/** The file as just loaded: its version, its pages (with keys of their own) and what its fields hold. */
export interface Loaded {
  version: number;
  sheets: Sheet[];
  values: Values;
  words(src: number): Promise<string>;
  /** whatever else the screen needs with these pages; it changes when they do */
  handle?: unknown;
}

export type SaveState = "idle" | "saving" | "saved" | "error";

interface Batch {
  before: number;
  sheets: Sheet[];
  values: Values;
  steps: Step[];
}

interface Kept {
  v: 1;
  version: number;
  sheets: Sheet[];
  values: Values;
  steps: Step[];
  clashes: Clash[];
  /** how many of `steps` were on their way when this was written */
  sending: number;
}

/** How long to wait before saving after each kind of change, and the longest anything waits. */
export const DELAY = { fill: 1200, mark: 2500, page: 150, longest: 8000 };
const RETRY = [2000, 5000, 15_000, 30_000, 60_000];
/** Setting fields twice does no harm; anything else (a mark, a page) mustn't be sent twice. */
const onlyFills = (steps: Step[]) => steps.every((s) => s.edits.every((e) => e.kind === "fill"));
const delayFor = (step: Step) => DELAY[step.edits.some((e) => e.kind !== "fill" && e.kind !== "mark") ? "page" : step.edits.some((e) => e.kind === "mark") ? "mark" : "fill"];

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const device = (): Store | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

export class Session {
  /** the version the server had when we last heard */
  version = 0;
  /** the loaded document's pages, then every change made on top of them; the first `saved` are on the server */
  private doc: Sheet[] = [];
  private values: Values = {};
  private log: Step[] = [];
  private saved = 0;
  private undone: Step[] = [];
  private done: Step[] = [];
  private batches: Batch[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waitingSince = 0;
  private tries = 0;
  private inflight: Promise<void> | null = null;
  private recovered: Kept | null = null;

  state: SaveState = "idle";
  error = "";
  /** the error won't go away by trying again: the change itself can't be saved */
  stuck = false;
  clashes: Clash[] = [];
  /** the loaded document no longer matches: load it again and call `load` */
  stale = false;
  loaded = false;
  handle: unknown = null;
  /** a note to show once ("Couldn't undo…") */
  note = "";

  private listeners = new Set<() => void>();
  private stamp = 0;

  constructor(private key: string, private server: Server, private store: Store | null = device()) {
    try {
      const raw = this.store?.getItem(key);
      const kept = raw ? (JSON.parse(raw) as Kept) : null;
      if (kept?.v === 1 && (kept.steps.length || kept.clashes.length)) this.recovered = kept;
    } catch {
      // unreadable: nothing to bring back
    }
  }

  subscribe = (on: () => void) => {
    this.listeners.add(on);
    return () => void this.listeners.delete(on);
  };
  snapshot = () => this.stamp;
  private changed() {
    this.stamp++;
    this.listeners.forEach((l) => l());
  }

  // --- what to show ------------------------------------------------------------------------------

  get sheets(): Sheet[] {
    return replay(this.doc, this.log);
  }
  get shownValues(): Values {
    return fieldValues(this.values, this.log);
  }
  /** every change on top of the loaded document, saved or not */
  get steps(): Step[] {
    return this.log;
  }
  /** changes the server doesn't have yet */
  get queue(): Step[] {
    return this.log.slice(this.saved);
  }
  get unsaved(): boolean {
    return this.queue.length > 0 || this.clashes.length > 0 || !!this.recovered;
  }
  get sending(): boolean {
    return !!this.inflight;
  }
  get canUndo(): boolean {
    return this.done.length > 0;
  }
  get canRedo(): boolean {
    return this.undone.length > 0;
  }
  private serverSheets(): Sheet[] {
    return replay(this.doc, this.log.slice(0, this.saved));
  }
  private serverValues(): Values {
    return fieldValues(this.values, this.log.slice(0, this.saved));
  }

  // --- loading -----------------------------------------------------------------------------------

  /** The document as loaded from the server; anything not saved yet is put back on top of it. */
  async load(file: Loaded): Promise<void> {
    await this.inflight;
    let was: Kept | null = this.recovered;
    if (!was && this.loaded && (this.queue.length || this.clashes.length || file.version === this.version)) was = this.keep(0);
    if (was && was.sending && !onlyFills(was.steps.slice(0, was.sending)) && file.version > was.version && (await this.server.madeByMe(was.version + 1).catch(() => false))) {
      // the last send did arrive, though we never heard
      const sent = was.steps.slice(0, was.sending);
      was = { ...was, version: was.version + 1, sheets: replay(was.sheets, sent), values: fieldValues(was.values, sent), steps: was.steps.slice(was.sending), sending: 0 };
    }
    const ours = this.loaded && file.version === this.version;
    if (!was) {
      this.doc = file.sheets;
      this.log = [];
    } else if (was.version === file.version && was.sheets.length === file.sheets.length) {
      // the same file we last saw: its pages keep their keys
      this.doc = file.sheets.map((s, i) => ({ ...s, key: was.sheets[i]!.key }));
      this.log = was.steps;
      this.clashes = was.clashes;
    } else {
      const next = await rebase(was.sheets, was.values, file.sheets, file.values, was.steps, file.words);
      this.doc = next.sheets;
      this.log = next.steps;
      this.clashes = [...was.clashes, ...next.clashes];
    }
    this.values = file.values;
    this.handle = file.handle ?? null;
    this.saved = 0;
    this.version = file.version;
    if (!ours) {
      // someone else's version: what's already saved can't be taken back from here
      this.done = [...this.log];
      this.undone = [];
      this.batches = [];
    }
    this.recovered = null;
    this.loaded = true;
    this.stale = false;
    this.stuck = false;
    this.waitingSince = 0;
    this.persist();
    if (this.queue.length) this.plan(DELAY.page);
    this.changed();
  }

  // --- changes -----------------------------------------------------------------------------------

  /**
   * Make a change. `merge` keeps typing in one field as one step: it replaces the last step's value
   * while that step hasn't been sent.
   */
  add(step: Step, merge = false): void {
    const last = this.log.at(-1);
    const a = last?.edits[0];
    const b = step.edits[0];
    if (merge && last && this.log.length > this.saved && !this.sendingLast() && this.done.at(-1) === last && last.edits.length === 1 && step.edits.length === 1 && a?.kind === "fill" && b?.kind === "fill" && a.name === b.name) {
      const joined: Step = { id: last.id, edits: [{ ...b, before: a.before }] };
      this.log = [...this.log.slice(0, -1), joined];
      this.done[this.done.length - 1] = joined;
    } else {
      this.log = [...this.log, step];
      this.done.push(step);
    }
    this.undone = [];
    this.after(step);
  }

  private sentCount = 0;
  private sendingLast() {
    return !!this.inflight && this.log.length <= this.saved + this.sentCount;
  }

  private after(step: Step) {
    this.stuck = false;
    this.error = "";
    if (this.state === "error") this.state = "idle";
    this.persist();
    this.plan(delayFor(step));
    this.changed();
  }

  /** Take a change that hasn't been sent back out, to move or edit it again. */
  take(stepId: string): Step | null {
    const i = this.log.findIndex((s) => s.id === stepId);
    if (i < this.saved + (this.inflight ? this.sentCount : 0)) return null;
    const step = this.log[i]!;
    this.log = this.log.filter((s) => s !== step);
    this.done = this.done.filter((s) => s.id !== stepId);
    this.persist();
    this.changed();
    return step;
  }

  async undo(): Promise<void> {
    await this.inflight;
    const step = this.done.pop();
    if (!step) return;
    const i = this.log.findIndex((s) => s.id === step.id);
    if (i >= this.saved) {
      // never sent: just leave it out
      this.log = this.log.filter((_, j) => j !== i);
      this.undone.push(step);
      return this.after(step);
    }
    const back = invertStep(step);
    if (back) {
      this.log = [...this.log, back];
      this.undone.push(step);
      return this.after(back);
    }
    const batch = [...this.batches].reverse().find((b) => b.steps.some((s) => s.id === step.id));
    if (!batch) return this.changed();
    const run = async () => {
      this.state = "saving";
      this.changed();
      try {
        const r = await this.server.restore(batch.before, this.version);
        // the file as it was before that save, then what else went in the same save
        const kept: Step[] = batch.steps.slice(0, batch.steps.findIndex((s) => s.id === step.id));
        this.version = r.version ?? this.version;
        this.recovered = { v: 1, version: this.version, sheets: batch.sheets, values: batch.values, steps: kept, clashes: [], sending: 0 };
        this.batches = this.batches.slice(0, this.batches.indexOf(batch));
        this.undone.push(step);
        this.log = [];
        this.saved = 0;
        this.stale = true;
        this.state = "saved";
      } catch (e) {
        this.done.push(step);
        this.failed(e, false);
        if ((e as { status?: number }).status === 409) {
          this.note = "Couldn't undo: the file changed since. Earlier versions has every copy.";
          this.done = [];
          this.stale = true;
        }
      }
    };
    await this.track(run());
    this.changed();
  }

  redo(): void {
    const step = this.undone.pop();
    if (!step) return;
    const again = { id: newKey("s"), edits: step.edits };
    this.log = [...this.log, again];
    this.done.push(again);
    this.after(again);
  }

  /** The person's answer about changes that didn't fit: add them anyway, or leave the other ones. */
  resolve(mine: boolean): void {
    const edits = mine ? this.clashes.flatMap((c) => (c.mine ? [c.mine] : [])) : [];
    this.clashes = [];
    if (edits.length) this.add({ id: newKey("s"), edits });
    else {
      this.persist();
      this.changed();
    }
  }

  /** The history can't be trusted past this (a version was restored by hand). */
  forget(): void {
    this.done = [...this.queue];
    this.undone = [];
    this.batches = [];
  }

  // --- saving ------------------------------------------------------------------------------------

  private plan(delay: number) {
    clearTimeout(this.timer);
    if (!this.waitingSince) this.waitingSince = Date.now();
    const wait = Math.max(0, Math.min(delay, this.waitingSince + DELAY.longest - Date.now()));
    this.timer = setTimeout(() => void this.send(), wait);
  }

  private track(run: Promise<void>): Promise<void> {
    const done = run.finally(() => {
      if (this.inflight === done) this.inflight = null;
    });
    return (this.inflight = done);
  }

  /** Send what's waiting now. Resolves when that try is over, whether or not it worked. */
  async send(): Promise<void> {
    if (this.inflight) return this.inflight;
    clearTimeout(this.timer);
    if (!this.loaded || this.stale || this.stuck || !this.queue.length) return;
    const steps = this.queue;
    const start = this.serverSheets();
    const values = this.serverValues();
    const { ops } = toOps(start, steps);
    this.waitingSince = 0;
    if (!ops.length) {
      this.saved += steps.length;
      this.persist();
      return this.changed();
    }
    const before = this.version;
    this.sentCount = steps.length;
    const run = async () => {
      this.state = "saving";
      this.persist(steps.length);
      this.changed();
      try {
        const r = await this.server.edit(ops, before);
        this.version = r.version ?? before;
        this.saved += steps.length;
        this.batches.push({ before, sheets: start, values, steps });
        this.sentCount = 0;
        this.tries = 0;
        this.error = "";
        this.state = "saved";
        // pages from another PDF are only there to see once the file is loaded again
        if (steps.some((s) => s.edits.some((e) => e.kind === "insert"))) this.stale = true;
        this.persist();
      } catch (e) {
        this.failed(e, true);
      }
    };
    await this.track(run());
    this.changed();
    // more was changed while that was on its way
    const next = this.queue.at(-1);
    if (next && this.state === "saved") this.plan(delayFor(next));
  }

  private failed(e: unknown, sending: boolean) {
    const status = (e as { status?: number }).status;
    this.state = "error";
    // a refusal means nothing arrived
    if (status !== undefined && status < 500 && status !== 429) this.sentCount = 0;
    if (status === 409) {
      // someone got there first: load theirs and put ours on top
      this.state = "idle";
      this.stale = true;
      this.persist();
      return;
    }
    if (status === undefined || status >= 500 || status === 429) {
      this.error = status === undefined ? "No connection. Your changes are kept on this device." : (e as Error).message;
      // it may have arrived: remember how much was on its way
      this.persist(sending ? this.sentCount : 0);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.retry(), RETRY[Math.min(this.tries++, RETRY.length - 1)]);
    } else {
      this.error = (e as Error).message;
      this.stuck = true;
      this.persist();
    }
  }

  /** Try again after a failure. A send that may have arrived is checked before anything is sent twice. */
  async retry(): Promise<void> {
    if (this.state !== "error" || this.inflight) return;
    const maybe = this.sentCount;
    let arrived = false;
    // fields are simply sent again: if they did arrive, the version check brings the file back first
    if (maybe && !onlyFills(this.queue.slice(0, maybe))) {
      try {
        arrived = await this.server.madeByMe(this.version + 1);
      } catch (e) {
        // still can't tell: don't send anything until we can
        this.failed(e, true);
        return this.changed();
      }
    }
    this.sentCount = 0;
    this.stuck = false;
    this.error = "";
    if (arrived) {
      this.batches.push({ before: this.version, sheets: this.serverSheets(), values: this.serverValues(), steps: this.queue.slice(0, maybe) });
      this.saved += maybe;
      this.version += 1;
      this.state = "saved";
      this.stale = true;
      this.persist();
      return this.changed();
    }
    this.state = "idle";
    this.changed();
    await this.send();
  }

  /** Resolves once nothing is on its way. */
  async settle(): Promise<void> {
    await this.inflight;
  }

  /** Save everything now; false when something couldn't be. */
  async flush(): Promise<boolean> {
    await this.inflight;
    if (this.state === "error" && !this.stuck) await this.retry();
    for (let i = 0; i < 3 && this.queue.length && this.state !== "error" && !this.stale; i++) await this.send();
    return !this.unsaved;
  }

  // --- keeping it ----------------------------------------------------------------------------------

  private keep(sending: number): Kept {
    return { v: 1, version: this.version, sheets: this.serverSheets(), values: this.serverValues(), steps: this.queue, clashes: this.clashes, sending };
  }

  private persist(sending = 0) {
    try {
      if (!this.queue.length && !this.clashes.length) this.store?.removeItem(this.key);
      else this.store?.setItem(this.key, JSON.stringify(this.keep(sending)));
    } catch {
      // too big for this device's storage: keep everything but the large files, which the tab still
      // holds (and it warns before closing)
      try {
        const kept = this.keep(sending);
        kept.steps = kept.steps.filter((s) => !s.edits.some((e) => e.kind === "insert" && e.data));
        this.store?.setItem(this.key, JSON.stringify(kept));
      } catch {
        // storage is off altogether
      }
    }
  }

  dispose() {
    clearTimeout(this.timer);
  }
}

// --- one per file ---------------------------------------------------------------------------------

const open = new Map<string, Session>();
/** sessions whose screen has closed, still finishing: how to stop letting go of each */
const releasing = new Map<string, () => void>();
let watching = false;

function watch() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.addEventListener("beforeunload", (e) => {
    if ([...open.values()].some((s) => s.unsaved)) e.preventDefault();
  });
  window.addEventListener("online", () => open.forEach((s) => void s.retry()));
}

export const pendingKey = (userId: string, fileId: string) => `wisp.pdf.pending.${userId}.${fileId}`;

/** The session for a file: the one already saving it, or a new one (which brings back anything kept). */
export function sessionFor(key: string, server: Server): Session {
  watch();
  // opened again before it was done: it stays
  releasing.get(key)?.();
  let s = open.get(key);
  if (!s) open.set(key, (s = new Session(key, server)));
  return s;
}

/** The screen is closed: finish saving, then let go. */
export function release(key: string) {
  const s = open.get(key);
  if (!s) return;
  releasing.get(key)?.();
  const done = () => {
    if (releasing.get(key) !== stop || s.unsaved || s.sending) return;
    s.dispose();
    open.delete(key);
    stop();
  };
  const off = s.subscribe(done);
  const stop = () => {
    off();
    releasing.delete(key);
  };
  releasing.set(key, stop);
  void s.send().then(done);
}
