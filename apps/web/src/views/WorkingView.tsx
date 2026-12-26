import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, ChevronLeft, CircleSlash, Loader, MessageCircle, RotateCcw, Square, X } from "lucide-react";
import type { Session, SubAgent } from "@bubble-ai/core";
import { usePrefs, useStore } from "../store.ts";
import { go } from "../router.ts";
import { toBody } from "../overlays.ts";
import { chatWords, isActive, openWaiting, splitSessions, useWorking, waitingThing, watchWorking, withStops, type RowNote } from "../working.ts";
import { AgentAvatar, clockTime, cx } from "../components/ui.tsx";
import { ConfirmDialog } from "../components/InboxParts.tsx";
import { useInPopup } from "../components/SettingsDialog.tsx";

/** "4:12", "1:02:09". */
export function ran(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

// one clock for every counter; only the counters re-render as it ticks
const tickers = new Set<() => void>();
let ticking: ReturnType<typeof setInterval> | undefined;
const onTick = (on: () => void) => {
  tickers.add(on);
  ticking ??= setInterval(() => tickers.forEach((t) => t()), 1000);
  return () => {
    tickers.delete(on);
    if (!tickers.size) {
      clearInterval(ticking);
      ticking = undefined;
    }
  };
};
const nowSecond = () => Math.floor(Date.now() / 1000) * 1000;

function Elapsed({ since }: { since: string }) {
  const at = useSyncExternalStore(onTick, nowSecond, nowSecond);
  return <span className="shrink-0 text-[13px] text-faint tabular-nums">{ran(at - Date.parse(since))}</span>;
}

/** What the rows need from the app: the agents' faces, and what a waiting row says. */
export interface RowContext {
  agents: { id: string; name: string; handle: string }[];
  clock?: "auto" | "12h" | "24h";
  /** the second line of a waiting row */
  waitingLine: (s: Session) => string;
  notes: Record<string, RowNote>;
  busy: Record<string, true>;
  onStop: (s: Session) => void;
  onOpen: (s: Session) => void;
  onChat: (s: Session) => void;
  onRetry: (s: Session) => void;
  onFresh: (s: Session) => void;
}

function Face({ s, ctx, size }: { s: Session; ctx: RowContext; size: number }) {
  const agent = ctx.agents.find((a) => a.id === s.agentId) ?? { name: s.agentName, handle: s.agentHandle };
  return <AgentAvatar agent={{ harness: s.app.harness, ...agent } as Parameters<typeof AgentAvatar>[0]["agent"]} size={size} interactive={false} />;
}

const HELPER: Record<SubAgent["state"], { word: string; icon: ReactNode }> = {
  working: { word: "Working", icon: <Loader size={13} className="text-info" aria-hidden /> },
  done: { word: "Done", icon: <Check size={13} className="text-ok" aria-hidden /> },
  failed: { word: "Failed", icon: <X size={13} className="text-bad" aria-hidden /> },
  stopped: { word: "Stopped", icon: <CircleSlash size={13} className="text-muted" aria-hidden /> },
};

/** The small square buttons at the end of a row: 32px, 44 under a finger. */
const ICON = "ibtn max-md:size-11! pointer-coarse:size-11!";

function Note({ note, className }: { note: RowNote | undefined; className?: string }) {
  if (!note) return null;
  return (
    <p role={note.bad ? "alert" : "status"} className={cx("text-[13px]", note.bad ? "text-bad" : "text-muted", className)}>
      {note.text}
    </p>
  );
}

function NowRow({ s, ctx }: { s: Session; ctx: RowContext }) {
  const waiting = s.state === "waiting";
  const queued = s.state === "queued";
  const line = waiting ? ctx.waitingLine(s) : queued ? (s.note ?? "Waiting for its turn.") : (s.step ?? "Thinking");
  return (
    <li className="border-t border-line py-1.5 first:border-t-0">
      <div className="flex min-h-14 items-center gap-3.5 pl-4 pr-3 max-md:gap-2.5 max-md:pl-3 max-md:pr-1.5">
        <Face s={s} ctx={ctx} size={34} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <strong className="max-w-[70%] shrink-0 truncate font-semibold">{s.agentName}</strong>
            <span className="truncate text-[13px] text-faint">{chatWords(s)}</span>
          </div>
          <div className={cx("truncate text-[13px]", waiting ? "text-st-needs" : queued ? "text-muted" : "text-info")} title={line}>
            {line}
          </div>
        </div>
        {!queued && <Elapsed since={waiting && !isActive(s) ? (s.finishedAt ?? s.startedAt) : s.startedAt} />}
        {waiting ? (
          <button type="button" onClick={() => ctx.onOpen(s)} aria-label={`Open what ${s.agentName} is waiting on`} className="btn btn-secondary h-[30px]! max-md:h-11! pointer-coarse:h-11!">
            Open
          </button>
        ) : (
          <div className="flex shrink-0 items-center gap-1 max-md:gap-0">
            <button type="button" onClick={() => ctx.onChat(s)} aria-label={`Tell ${s.agentName} something`} title="Open chat" className={ICON}>
              <MessageCircle size={16} strokeWidth={1.8} aria-hidden />
            </button>
            <button type="button" onClick={() => ctx.onStop(s)} aria-label={`Stop ${s.agentName}`} title="Stop" className={cx(ICON, "text-ink!")}>
              {/* the frame stays 32 where the target grows to 44 */}
              <span className="grid size-8 place-items-center rounded-[8px] border border-line2">
                <Square size={14} strokeWidth={1.8} aria-hidden />
              </span>
            </button>
          </div>
        )}
      </div>
      <Note note={ctx.notes[s.id]} className="pb-1.5 pl-[62px] pr-4 max-md:pl-[56px]" />
      {s.subAgents.length > 0 && (
        <ul aria-label={`${s.agentName}'s helpers`}>
          {s.subAgents.map((a) => (
            <li key={a.id} className="flex h-[34px] items-center gap-2.5 pl-[62px] pr-4 text-[13px] max-md:pl-[56px] max-md:pr-3">
              <span className="shrink-0">{HELPER[a.state].icon}</span>
              <span className="max-w-[45%] shrink-0 truncate font-medium">{a.name}</span>
              <span className="sr-only">{HELPER[a.state].word}. </span>
              <span className="min-w-0 flex-1 truncate text-muted" title={a.step ?? a.task}>
                {a.step ?? a.task}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function FinishedRow({ s, ctx }: { s: Session; ctx: RowContext }) {
  const failed = s.state === "failed";
  // "@fern sort these" in a team chat: the row already says whose it is
  const asked = s.asked.startsWith(`@${s.agentHandle} `) ? s.asked.slice(s.agentHandle.length + 2) : s.asked;
  const what = failed ? (s.note ?? "Something went wrong.") : s.state === "stopped" ? (asked ? `Stopped · ${asked}` : "Stopped") : asked;
  const again = s.retryable ? { label: "Try again", run: ctx.onRetry } : !s.threadId ? { label: "Start fresh", run: ctx.onFresh } : null;
  return (
    <li className="border-t border-line first:border-t-0">
      <div className="flex min-h-[52px] items-center gap-3.5 py-1 pl-4 pr-3 max-md:gap-2.5 max-md:pl-3 max-md:pr-1.5">
        <Face s={s} ctx={ctx} size={28} />
        <div className="min-w-0 flex-1 md:flex md:items-baseline md:gap-3.5">
          <strong className="block max-w-full truncate font-semibold md:max-w-[40%] md:shrink-0">{s.agentName}</strong>
          <span className={cx("block min-w-0 flex-1 truncate text-[13px]", failed ? "text-bad" : "text-muted")} title={what}>
            {what}
          </span>
        </div>
        <span className="shrink-0 text-[13px] text-faint">{clockTime(s.finishedAt ?? s.lastActivityAt, ctx.clock)}</span>
        {again ? (
          <button type="button" onClick={() => again.run(s)} disabled={!!ctx.busy[s.id]} aria-label={`${again.label}: ${s.agentName}`} title={again.label} className={cx(ICON, "disabled:opacity-40")}>
            <RotateCcw size={16} strokeWidth={1.8} aria-hidden />
          </button>
        ) : (
          <span className="size-8 shrink-0 max-md:size-11 pointer-coarse:size-11" aria-hidden />
        )}
      </div>
      <Note note={ctx.notes[s.id]} className="pb-2 pl-[58px] pr-4" />
    </li>
  );
}

/** The two lists, or the line that says why there is nothing. */
export function WorkingList({ sessions, error, onReload, ctx }: { sessions: Session[] | null; error: string | null; onReload: () => void; ctx: RowContext }) {
  if (!sessions)
    return error ? (
      <div role="alert" className="flex flex-col items-start gap-3 pt-2">
        <p className="text-sm text-muted">Couldn't load what's working. {error}</p>
        <button type="button" onClick={onReload} className="btn btn-secondary max-md:h-11!">
          Try again
        </button>
      </div>
    ) : (
      // quiet while it loads: it takes a moment
      <p className="sr-only" role="status">
        Loading
      </p>
    );
  const { now, finished } = splitSessions(sessions);
  return (
    <>
      {now.length ? (
        <ul aria-label="Working" className="overflow-hidden rounded-[12px] bg-card">
          {now.map((s) => (
            <NowRow key={s.id} s={s} ctx={ctx} />
          ))}
        </ul>
      ) : (
        <p className="py-2 text-sm text-muted">Nobody's working right now.</p>
      )}
      {finished.length > 0 && (
        <>
          <h2 className="mb-2 mt-[22px] text-xs font-medium text-muted">Finished today</h2>
          <ul aria-label="Finished today" className="overflow-hidden rounded-[12px] bg-card">
            {finished.map((s) => (
              <FinishedRow key={s.id} s={s} ctx={ctx} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/** What every agent is doing right now, with Stop. A pop-up on desktops, a page on phones. */
export function WorkingView({ onBack }: { onBack?: () => void }) {
  const popup = !!useInPopup();
  const owner = useStore((s) => s.me?.role === "owner");
  const me = useStore((s) => s.me?.user.id);
  const members = useStore((s) => s.members);
  const agents = useStore((s) => s.agents);
  const approvals = useStore((s) => s.approvals);
  const computers = useStore((s) => s.computers);
  const connected = useStore((s) => s.connected);
  const { clock } = usePrefs();
  const { sessions, error, stopping, notes, notice, busy } = useWorking();
  const [asking, setAsking] = useState(false);
  const stopAllButton = useRef<HTMLButtonElement>(null);

  useEffect(watchWorking, []);

  const shown = sessions && withStops(sessions, stopping);
  const running = shown?.filter(isActive).length ?? 0;

  const ctx: RowContext = {
    agents,
    clock,
    notes,
    busy,
    waitingLine: (s) => {
      const { approval } = waitingThing(s, { approvals, computers });
      // a sign-in is answered only by whoever connected it
      if (approval?.login && approval.login.ownerId !== me) return `Waiting for ${members.find((m) => m.id === approval.login!.ownerId)?.name ?? "someone else"}: ${s.note ?? approval.summary}`;
      return s.note ? `Waiting for you: ${s.note}` : "Waiting for you";
    },
    onStop: (s) => void useWorking.getState().stop(s),
    onOpen: (s) => void openWaiting(s),
    onChat: (s) => go({ view: "chat", channelId: s.channelId, threadId: s.threadId }),
    onRetry: (s) => void useWorking.getState().retry(s),
    onFresh: (s) => void useWorking.getState().fresh(s),
  };
  const closeAsk = () => {
    setAsking(false);
    stopAllButton.current?.focus();
  };

  return (
    <div className={cx("flex min-h-0 flex-1 flex-col", popup && "md:min-h-[min(636px,calc(100vh-100px))]")}>
      <header className={cx("flex h-[62px] shrink-0 items-center gap-2 pl-6 pr-4 max-md:pl-3 max-md:h-auto max-md:pb-2 max-md:pt-[max(0.5rem,env(safe-area-inset-top))]", popup && "md:pr-[54px]")}>
        {onBack && (
          <button type="button" className="circle md:hidden!" onClick={onBack} aria-label="Back">
            <ChevronLeft size={22} aria-hidden />
          </button>
        )}
        <h1 className="t-title min-w-0 flex-1 truncate">Working now</h1>
        {owner && running > 0 && (
          <button ref={stopAllButton} type="button" onClick={() => setAsking(true)} className="btn btn-secondary h-[34px]! text-bad! max-md:h-11! pointer-coarse:h-11!">
            Stop all
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-1 max-md:px-3">
        {!connected && (
          <p role="status" className="pb-2 text-[13px] text-muted">
            Not connected. This may be out of date.
          </p>
        )}
        {error && sessions && (
          <p role="alert" className="pb-2 text-[13px] text-bad">
            Couldn't refresh. {error}
          </p>
        )}
        <Note note={notice ?? undefined} className="pb-2" />
        <WorkingList sessions={shown} error={error} onReload={() => void useWorking.getState().load()} ctx={ctx} />
      </div>
      {asking &&
        toBody(
          <ConfirmDialog
            title={running === 1 ? "Stop it?" : `Stop all ${running}?`}
            body="Everything running or waiting its turn stops."
            confirm="Stop all"
            keep="Cancel"
            danger
            onConfirm={() => {
              closeAsk();
              void useWorking.getState().stopAll();
            }}
            onClose={closeAsk}
          />,
        )}
    </div>
  );
}
