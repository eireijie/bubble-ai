/**
 * Working now: the list of what agents are doing, kept current from the live connection, and what
 * can be done to a row. The views are in views/WorkingView.tsx; the rules are here.
 */
import { create } from "zustand";
import { applySessionEvent, type ClientEvent, type Session, type SessionEvent } from "@bubble-ai/core";
import { api, observeEvents } from "./api.ts";
import { go } from "./router.ts";
import { useStore } from "./store.ts";

export const isSessionEvent = (e: ClientEvent): e is SessionEvent & ClientEvent => e.type === "session_changed" || e.type === "session_progress" || e.type === "session_removed";

/** A run still going or waiting its turn: what Stop can reach. */
export const isActive = (s: Session) => s.finishedAt === null;

/**
 * The list as shown: a row someone just pressed Stop on already reads as stopped, without waiting
 * for the hub. Only that run: a newer one in the same chat is shown as it is.
 */
export function withStops(list: Session[], stopping: Record<string, string>, at = new Date().toISOString()): Session[] {
  return list.map((s) =>
    stopping[s.id] === s.runId && isActive(s)
      ? { ...s, state: "stopped" as const, finishedAt: at, note: null, step: null, retryable: false, subAgents: s.subAgents.map((a) => (a.state === "working" ? { ...a, state: "stopped" as const } : a)) }
      : s,
  );
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/**
 * The page's two lists. Rows at the top stay where they are while they work (oldest first, what
 * hasn't started last), so a Stop button never moves out from under a finger.
 */
export function splitSessions(list: Session[], today = new Date()): { now: Session[]; finished: Session[] } {
  const now = list
    .filter((s) => s.state === "working" || s.state === "waiting" || s.state === "paused" || s.state === "queued")
    .sort((a, b) => Number(a.state === "queued") - Number(b.state === "queued") || a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
  const finished = list
    .filter((s) => (s.state === "done" || s.state === "failed" || s.state === "stopped") && sameDay(new Date(s.finishedAt ?? s.lastActivityAt), today))
    .sort((a, b) => (b.finishedAt ?? b.lastActivityAt).localeCompare(a.finishedAt ?? a.lastActivityAt));
  return { now, finished };
}

/** Which chat, in a few words. */
export function chatWords(s: Session): string {
  if (s.background) return "On its own";
  const where = s.dm ? "Direct chat" : s.channelName;
  // in your own chat with an agent a thread is one of its sessions
  return s.threadId ? `${where} · ${s.dm ? "session" : "thread"}` : where;
}

/** "Paused. 2 messages waiting"; a device that's off and still owes the stop says so too. */
export function pausedLine(s: Session): string {
  const n = s.messagesWaiting ?? 0;
  const owed = s.note?.match(/\. (.+ was offline\..*)$/)?.[1];
  return ["Paused.", owed, n > 0 && `${n} ${n === 1 ? "message" : "messages"} waiting`].filter(Boolean).join(" ").replace(/^Paused\.$/, "Paused");
}

export interface RowNote {
  text: string;
  bad: boolean;
}

interface Working {
  /** null until the first load is in */
  sessions: Session[] | null;
  error: string | null;
  /** session id → the run Stop was pressed on */
  stopping: Record<string, string>;
  /** a line under one row: a Stop that failed, a device that is offline… */
  notes: Record<string, RowNote>;
  /** a line over the list: what Stop all came to */
  notice: RowNote | null;
  busy: Record<string, true>;
  reset(): void;
  load(): Promise<void>;
  apply(e: SessionEvent): void;
  /** agents whose whole list is wanted, so an old finished session isn't lost past the first 200 */
  watched: Record<string, true>;
  loadAgent(agentId: string): Promise<void>;
  /** you opened it: it isn't unread any more */
  markRead(id: string): void;
  stop(s: Session): Promise<void>;
  stopAll(): Promise<void>;
  /** hold it where it is; `resume` carries on */
  pause(s: Session): Promise<void>;
  resume(s: Session): Promise<void>;
  retry(s: Session): Promise<void>;
  fresh(s: Session): Promise<void>;
}

const route = (s: Session, what: string) => `/api/sessions/${encodeURIComponent(s.id)}/${what}`;
const ofAgent = (agentId: string) => api<{ sessions: Session[] }>("GET", `/api/sessions?agent=${encodeURIComponent(agentId)}&limit=100`);
/** `more` laid over `list`: the newer word on a session wins, the rest stays */
const merged = (list: Session[], more: Session[]) => [...list.filter((s) => !more.some((m) => m.id === s.id)), ...more];
const reading = new Set<string>();

const without = <T>(o: Record<string, T>, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k))) as Record<string, T>;

let loads = 0;
/** events that came while a load was on its way, to put on top of what it brings */
let arrived: SessionEvent[] | null = null;

export const useWorking = create<Working>((set, get) => {
  /** A one-off action on a row (try again, start fresh): one at a time, its answer or failure under the row. */
  const act = async (s: Session, what: "retry" | "fresh" | "resume" | "pause", failed: string) => {
    if (get().busy[s.id]) return;
    set((w) => ({ busy: { ...w.busy, [s.id]: true }, notes: without(w.notes, s.id) }));
    try {
      const res = await api<{ message?: string; offline?: string[] }>("POST", route(s, what));
      // a pause that simply worked says nothing: the row and the button already show it
      if (res.message && (what !== "pause" || res.offline?.length)) set((w) => ({ notes: { ...w.notes, [s.id]: { text: res.message!, bad: false } } }));
    } catch (e) {
      set((w) => ({ notes: { ...w.notes, [s.id]: { text: `${failed} ${(e as Error).message}`, bad: true } } }));
    } finally {
      set((w) => ({ busy: without(w.busy, s.id) }));
    }
  };

  return {
    sessions: null,
    error: null,
    stopping: {},
    notes: {},
    notice: null,
    busy: {},
    watched: {},

    reset() {
      loads++;
      arrived = null;
      set({ sessions: null, error: null, stopping: {}, notes: {}, notice: null, busy: {} });
    },

    async load() {
      const n = ++loads;
      arrived ??= [];
      try {
        const res = await api<{ sessions: Session[] }>("GET", "/api/sessions?limit=200");
        let list = res.sessions;
        for (const id of Object.keys(get().watched)) {
          const own = await ofAgent(id).catch(() => null);
          if (own) list = merged(list, own.sessions);
        }
        if (n !== loads) return;
        set({ sessions: (arrived ?? []).reduce(applySessionEvent, list), error: null });
        arrived = null;
      } catch (e) {
        if (n !== loads) return;
        arrived = null;
        set({ error: (e as Error).message });
      }
    },

    async loadAgent(agentId) {
      set((w) => ({ watched: { ...w.watched, [agentId]: true } }));
      const n = loads;
      try {
        const res = await ofAgent(agentId);
        if (n !== loads) return;
        set((w) => ({ sessions: merged(w.sessions ?? [], res.sessions), error: null }));
      } catch (e) {
        if (n === loads) set({ error: (e as Error).message });
      }
    },

    markRead(id) {
      set((w) => ({ sessions: w.sessions?.map((s) => (s.id === id && s.unread ? { ...s, unread: undefined } : s)) ?? w.sessions }));
      if (reading.has(id)) return;
      reading.add(id);
      void api("POST", `/api/sessions/${encodeURIComponent(id)}/read`, {})
        .catch(() => {})
        .finally(() => reading.delete(id));
    },

    apply(e) {
      arrived?.push(e);
      const had = get().sessions;
      if (had) set({ sessions: applySessionEvent(had, e) });
    },

    async stop(s) {
      if (get().stopping[s.id] === s.runId) return;
      set((w) => ({ stopping: { ...w.stopping, [s.id]: s.runId }, notes: without(w.notes, s.id), notice: null }));
      try {
        const res = await api<{ stopped: number; offline: string[]; message: string }>("POST", route(s, "stop"));
        if (!res.stopped) {
          set((w) => ({ stopping: without(w.stopping, s.id), notes: { ...w.notes, [s.id]: { text: "It had already finished.", bad: false } } }));
          await get().load();
        } else if (res.offline.length) set((w) => ({ notes: { ...w.notes, [s.id]: { text: res.message, bad: false } } }));
      } catch (e) {
        set((w) => ({ stopping: without(w.stopping, s.id), notes: { ...w.notes, [s.id]: { text: `Couldn't stop it. ${(e as Error).message}`, bad: true } } }));
      }
    },

    async stopAll() {
      const running = (get().sessions ?? []).filter(isActive);
      set((w) => ({ stopping: { ...w.stopping, ...Object.fromEntries(running.map((s) => [s.id, s.runId])) }, notes: {}, notice: null }));
      try {
        const res = await api<{ stopped: number; offline: string[]; message: string }>("POST", "/api/sessions/stop-all", { confirm: true });
        if (res.offline.length) set({ notice: { text: res.message, bad: false } });
      } catch (e) {
        set((w) => ({ stopping: without(w.stopping, ...running.map((s) => s.id)), notice: { text: `Couldn't stop them. ${(e as Error).message}`, bad: true } }));
      }
      // what was really stopped is what the hub says now
      await get().load();
    },

    pause: (s) => act(s, "pause", "Couldn't pause it."),
    resume: (s) => act(s, "resume", "Couldn't resume it."),
    retry: (s) => act(s, "retry", "Couldn't try again."),
    fresh: (s) => act(s, "fresh", "Couldn't start fresh."),
  };
});

/**
 * Keep the list current while the page is open: the app's one live connection, and a fresh load
 * after it comes back, since what happened meanwhile sent no events. Returns the way to stop.
 */
export function watchWorking(): () => void {
  useWorking.getState().reset();
  const offEvents = observeEvents((e) => {
    if (isSessionEvent(e)) useWorking.getState().apply(e);
  });
  const offStore = useStore.subscribe((s, before) => {
    if (s.connected && !before.connected) void useWorking.getState().load();
  });
  void useWorking.getState().load();
  return () => {
    offEvents();
    offStore();
  };
}

let users = 0;
let release: (() => void) | undefined;

/**
 * The same list for everything outside the page (the chat list, a chat, the profile): one
 * subscription however many ask, and nothing is emptied first. Returns the way to let go.
 */
export function holdSessions(): () => void {
  if (users++ === 0) {
    const offEvents = observeEvents((e) => {
      if (isSessionEvent(e)) useWorking.getState().apply(e);
    });
    const offStore = useStore.subscribe((s, before) => {
      if (s.connected && !before.connected) void useWorking.getState().load();
    });
    release = () => {
      offEvents();
      offStore();
    };
    void useWorking.getState().load();
  }
  return () => {
    if (--users === 0) release?.();
  };
}

/** The pending card or request for help a waiting row is about, if the app has it. */
export function waitingThing(s: Session, state: Pick<ReturnType<typeof useStore.getState>, "approvals" | "computers">) {
  const here = (x: { agentId: string; channelId: string; threadId: string | null }) => x.agentId === s.agentId && x.channelId === s.channelId && x.threadId === s.threadId;
  const computer = state.computers.find((c) => c.help && here(c.help));
  if (computer) return { computer, approval: undefined };
  const approval = Object.values(state.approvals)
    .filter((a) => a.status === "pending" && here(a))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return { computer: undefined, approval };
}

/** Open: to the computer that asks for help, else to the card in its chat, else to the chat. */
export async function openWaiting(s: Session) {
  const { computer, approval } = waitingThing(s, useStore.getState());
  if (computer) return go({ view: "computers", computerId: computer.id });
  const find = () => {
    const { messages, threads } = useStore.getState();
    const list = s.threadId ? threads[s.threadId] : messages[s.channelId];
    return list?.find((m) => m.parts.some((p) => p.type === "approval" && p.approvalId === approval!.id))?.id;
  };
  let messageId: string | undefined;
  if (approval) {
    messageId = find();
    if (!messageId) {
      await (s.threadId ? useStore.getState().loadThread(s.channelId, s.threadId) : useStore.getState().loadChannel(s.channelId)).catch(() => {});
      messageId = find();
    }
  }
  go({ view: "chat", channelId: s.channelId, threadId: s.threadId, ...(messageId ? { messageId } : {}) });
}
