import { TaskPlan, unknownInputs, type ClientEvent, type TaughtTaskView } from "@bubble-ai/core";
import { api, ApiError, observeEvents } from "../api.ts";
import { problemFrom, unfilled, type Problem } from "./problems.ts";

/**
 * One taught task as its page holds it: what the hub last said, and the person's own changes on their
 * way there. Changes are kept shortly after they're made, one request at a time, so nothing is lost by
 * leaving. A slow or older answer never puts back what they've typed since, and if the agent hands in a
 * new plan while they're editing, theirs stays.
 */
export interface KeeperState {
  view: TaughtTaskView | null;
  phase: "loading" | "ready" | "missing" | "failed";
  /** why it couldn't be loaded */
  error: string | null;
  /** their changes not on the hub yet: the page shows these */
  draft: TaskPlan | null;
  /** the hub wouldn't keep the draft, and why */
  refused: Problem | null;
  /** the last try to keep it didn't reach the hub: it's being tried again */
  unsent: boolean;
}

export interface KeeperDeps {
  api: <T = unknown>(method: string, path: string, body?: unknown) => Promise<T>;
  observe: (listener: (event: ClientEvent) => void) => () => void;
  /** how long after a change it's sent */
  delay: number;
}

const FIRST_RETRY = 2000;
const LAST_RETRY = 30_000;

export const offline = (e: unknown) => !(e instanceof ApiError) || e.status >= 500;
/** An error as a person reads it: the hub's sentence, else the connection. */
export const saidBy = (e: unknown): string => (e instanceof ApiError && e.status < 500 ? e.message : "Couldn't reach Bubble AI. Check your connection and try again.");

export function createKeeper(taskId: string, deps: KeeperDeps = { api, observe: observeEvents, delay: 700 }) {
  const path = `/api/taught/${taskId}`;
  let state: KeeperState = { view: null, phase: "loading", error: null, draft: null, refused: null, unsent: false };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<KeeperState>) => {
    state = { ...state, ...patch };
    listeners.forEach((l) => l());
  };
  // requests numbered as they're made: of two answers as new, the later asked wins
  let asked = 0;
  let taken = 0;
  let edits = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry = FIRST_RETRY;
  let sending: Promise<boolean> | null = null;
  let holders = 0;
  let off = () => {};
  let dead = false;

  const plan = () => state.draft ?? state.view?.plan ?? null;

  function apply(view: TaughtTaskView, order: number) {
    const now = state.view;
    if (now && (view.updatedAt < now.updatedAt || (view.updatedAt === now.updatedAt && order < taken))) return;
    taken = Math.max(taken, order);
    set({ view, phase: "ready", error: null });
  }

  async function load(): Promise<void> {
    if (dead) return;
    const order = ++asked;
    try {
      apply(await deps.api<TaughtTaskView>("GET", path), order);
    } catch (e) {
      if (order < taken) return;
      if (e instanceof ApiError && e.status === 404) set({ phase: "missing", view: null, draft: null, refused: null, unsent: false });
      else if (!state.view) set({ phase: "failed", error: saidBy(e) });
    }
  }

  const later = (ms = deps.delay) => {
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), ms);
  };

  /** Their change: shown at once, kept on the hub shortly after. */
  function edit(next: TaskPlan) {
    if (next === plan() || dead) return;
    edits++;
    set({ draft: next, refused: null });
    later();
  }

  async function send(): Promise<boolean> {
    const draft = state.draft!;
    const rev = edits;
    const blank = unknownInputs(draft);
    const shape = TaskPlan.safeParse(draft);
    if (blank.length || !shape.success) {
      set({ refused: blank.length ? unfilled(blank, draft) : problemFrom("Something in it is too long or empty.", draft) });
      return false;
    }
    const order = ++asked;
    try {
      const view = await deps.api<TaughtTaskView>("PUT", `${path}/plan`, { plan: draft });
      retry = FIRST_RETRY;
      apply(view, order);
      if (edits === rev) set({ draft: null, unsent: false, refused: null });
      else set({ unsent: false });
      return true;
    } catch (e) {
      if (!offline(e)) {
        // not asked again until they change it: the answer would be the same
        if (edits === rev) set({ refused: problemFrom((e as Error).message, draft), unsent: false });
        if ((e as ApiError).status === 404) void load();
        return false;
      }
      set({ unsent: true });
      later(retry);
      retry = Math.min(retry * 2, LAST_RETRY);
      return false;
    }
  }

  /** Keep their changes now; false when the hub didn't take them (they're still shown here). */
  async function flush(): Promise<boolean> {
    clearTimeout(timer);
    while (state.draft && !dead) {
      if (state.refused) return false;
      sending ??= send().finally(() => (sending = null));
      if (!(await sending)) return false;
    }
    return true;
  }

  return {
    snapshot: () => state,
    plan,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** A page showing it: it's read again whenever the hub says it changed. Returns the way out. */
    start() {
      if (holders++ === 0) off = deps.observe((e) => ((e.type === "taught_changed" && e.taskId === taskId) || e.type === "routines_changed") && void load());
      void load();
      return () => {
        if (--holders === 0) off();
        void flush();
      };
    },
    load,
    edit,
    flush,
    /** The connection is back. */
    reconnected() {
      retry = FIRST_RETRY;
      if (state.draft && !state.refused) void flush();
      void load();
    },
    /** A change the hub makes itself (save, write again, bring back, schedule): its answer is taken like any other. */
    async act(method: "POST" | "DELETE" | "PATCH", sub: string, body?: unknown): Promise<TaughtTaskView> {
      const order = ++asked;
      const view = await deps.api<TaughtTaskView>(method, `${path}${sub}`, body);
      apply(view, order);
      return view;
    },
    /** Their unsent changes are dropped: an older version is taking their place. */
    discard() {
      clearTimeout(timer);
      edits++;
      set({ draft: null, refused: null, unsent: false });
    },
    /** Delete it: nothing more is sent. */
    async remove(): Promise<void> {
      clearTimeout(timer);
      await deps.api("DELETE", path);
      dead = true;
      set({ draft: null, refused: null, unsent: false });
    },
    /** Would leaving for good lose something: a change the hub hasn't taken. */
    lost: () => !!state.draft && (!!state.refused || state.unsent),
  };
}

export type Keeper = ReturnType<typeof createKeeper>;

/** One per task for as long as the app is open, so coming back to a page finds its changes where they were. */
const keepers = new Map<string, Keeper>();
export function keeperFor(taskId: string): Keeper {
  let keeper = keepers.get(taskId);
  if (!keeper) keepers.set(taskId, (keeper = createKeeper(taskId)));
  return keeper;
}
export const forgetKeeper = (taskId: string) => void keepers.delete(taskId);
