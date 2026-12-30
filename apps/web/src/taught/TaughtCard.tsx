import { useEffect, useSyncExternalStore } from "react";
import { Video } from "lucide-react";
import type { TaughtTaskView } from "@bubble-ai/core";
import { api, ApiError, observeEvents } from "../api.ts";
import { ChatCard } from "../components/AgentCards.tsx";
import { cx } from "../components/ui.tsx";
import { href } from "../router.ts";
import { usePrefs, useStore } from "../store.ts";
import { scheduleWords } from "./scheduleChoice.ts";
import { headStatus } from "./status.ts";

export interface Standing {
  text: string;
  tone?: "ok" | "bad";
}

/** How a task stands, in the one quiet line under its name: what it's waiting for, or how the last go went. */
export function standing(view: TaughtTaskView, clock: "auto" | "12h" | "24h", now = new Date()): Standing {
  if (view.writing) return { text: "Writing it up" };
  if (!view.plan) return view.stopped ? { text: "Couldn't write it up", tone: "bad" } : { text: "Writing it up" };
  if (view.trying) return { text: view.trying.status === "waiting" ? "Waiting for you to start it" : "Trying it now" };
  const head = headStatus(view, null, now, clock)!;
  if (head.tone === "bad") {
    // what the last try said, else the step it blamed
    const why = (view.lastTry?.status === "failed" && view.lastTry.note) || view.tried?.steps.find((s) => !s.ok && s.why)?.why;
    return { text: why ? `Didn't work: ${why}` : "Didn't work", tone: "bad" };
  }
  if (view.schedule?.enabled) return { text: scheduleWords(view.schedule.schedule, clock) };
  if (view.tried || view.lastTry) return head;
  return { text: view.status === "saved" ? "Not tried yet" : "Ready to read" };
}

/**
 * What the cards in the chats know of their tasks, shared so that many cards of one task ask the hub
 * once: asked when a card first shows, again when the hub says it changed, and after a reconnect.
 */
interface Known {
  view?: TaughtTaskView;
  /** not theirs to see (or it's gone): the card is only its name */
  hidden?: boolean;
  failed?: boolean;
  /** the connection's count when it was last asked for */
  seen: number;
}
const known = new Map<string, Known>();
const asking = new Map<string, { seen: number; again: boolean }>();
const listeners = new Set<() => void>();
const subscribe = (on: () => void) => {
  listeners.add(on);
  return () => void listeners.delete(on);
};
let watching = false;

function set(id: string, next: Known) {
  known.set(id, next);
  listeners.forEach((on) => on());
}

function load(id: string, seen: number) {
  asking.set(id, { seen, again: false });
  api<TaughtTaskView>("GET", `/api/taught/${id}`)
    .then(
      (view) => set(id, { view, seen: asking.get(id)!.seen }),
      (e: unknown) => set(id, e instanceof ApiError && (e.status === 404 || e.status === 403) ? { hidden: true, seen: asking.get(id)!.seen } : { ...known.get(id), failed: true, seen: asking.get(id)!.seen }),
    )
    .finally(() => {
      const a = asking.get(id)!;
      asking.delete(id);
      if (a.again) load(id, a.seen);
    });
}

function want(id: string, seen: number) {
  if (!watching) {
    watching = true;
    observeEvents((e) => {
      if (e.type !== "taught_changed") return;
      const now = asking.get(e.taskId);
      if (now) now.again = true;
      else if (known.has(e.taskId)) load(e.taskId, known.get(e.taskId)!.seen);
    });
  }
  const last = known.get(id);
  if (last && !last.failed && last.seen === seen) return;
  const now = asking.get(id);
  if (!now) load(id, seen);
  else if (now.seen !== seen) Object.assign(now, { seen, again: true });
}

/** A message that shows an agent what was taught: the task's name and how it stands, opening its page. */
export function TaughtCard({ taskId, name }: { taskId: string; name: string }) {
  const version = useStore((s) => s.routinesVersion);
  const { clock } = usePrefs();
  const got = useSyncExternalStore(subscribe, () => known.get(taskId));
  useEffect(() => want(taskId, version), [taskId, version]);
  const view = got?.view;
  const title = view?.plan?.name || view?.recording.name || name;
  const stands = view ? standing(view, clock) : null;
  const opens = !got?.hidden && !!(view || got?.failed);
  const card = (
    <ChatCard icon={<Video size={13} aria-hidden />} label="Taught task" className={cx(opens && "hover:bg-hover")}>
      <div className="mt-2 truncate text-body font-medium" title={title}>
        {title}
      </div>
      {stands && <div className={cx("mt-1 line-clamp-2 text-[13px]", stands.tone === "bad" ? "text-bad" : stands.tone === "ok" ? "text-ok" : "text-muted")}>{stands.text}</div>}
    </ChatCard>
  );
  return opens ? (
    <a href={href({ view: "taught", taskId })} className="block w-full max-w-[420px] rounded-[18px]">
      {card}
    </a>
  ) : (
    card
  );
}
