import { useEffect, useRef, useState } from "react";
import { MessageCircle, MessageSquarePlus, MoreHorizontal, Pause, Play, RotateCcw, Square } from "lucide-react";
import { defaultAppearance, type Agent, type Session, type SubAgent } from "@bubble-ai/core";
import { usePrefs, useStore } from "../store.ts";
import { go } from "../router.ts";
import { toBody } from "../overlays.ts";
import { Elapsed, ran } from "../components/Elapsed.tsx";
import { sessionTitle } from "../sessions.ts";
import { chatWords, isActive, openWaiting, pausedLine, splitSessions, useWorking, waitingThing, watchWorking, withStops, type RowNote } from "../working.ts";
import { AgentAvatar, Menu, clockTime, cx } from "../components/ui.tsx";
import { Label, PillButton, RoundButton } from "../components/kit.tsx";
import { PlaceTop } from "../components/Places.tsx";
import { Ghost } from "../components/Ghost.tsx";
import { helperColor } from "../components/Helpers.tsx";
import { ConfirmDialog } from "../components/InboxParts.tsx";
import "./working.css";

export { ran };

/** What the rows need from the app: the agents' faces, and what a waiting row says. */
export interface RowContext {
  agents: { id: string; name: string; handle: string }[];
  clock?: "auto" | "12h" | "24h";
  /** the second line of a waiting row */
  waitingLine: (s: Session) => string;
  notes: Record<string, RowNote>;
  busy: Record<string, true>;
  onStop: (s: Session) => void;
  onPause: (s: Session) => void;
  onResume: (s: Session) => void;
  onOpen: (s: Session) => void;
  onChat: (s: Session) => void;
  onRetry: (s: Session) => void;
  onFresh: (s: Session) => void;
}

function Face({ s, ctx, size }: { s: Session; ctx: RowContext; size: number }) {
  const agent = ctx.agents.find((a) => a.id === s.agentId) ?? { name: s.agentName, handle: s.agentHandle };
  // paused: its eyes are shut
  if (s.state === "paused") return <Ghost look={(agent as { settings?: Agent["settings"] }).settings?.appearance ?? defaultAppearance(agent.handle)} seed={agent.handle} size={size} mood="asleep" animate={false} label={agent.name} />;
  return <AgentAvatar agent={{ harness: s.app.harness, ...agent } as Parameters<typeof AgentAvatar>[0]["agent"]} size={size} interactive={false} />;
}

const HELPER: Record<SubAgent["state"], { word: string; color: string }> = {
  working: { word: "Working", color: "text-wisp-strong" },
  done: { word: "Done", color: "text-ok" },
  failed: { word: "Failed", color: "text-bad" },
  stopped: { word: "Stopped", color: "text-faint" },
};

const line = { size: 16, strokeWidth: 1.8, "aria-hidden": true } as const;

function Note({ note, className }: { note: RowNote | undefined; className?: string }) {
  if (!note) return null;
  return (
    <p role={note.bad ? "alert" : "status"} className={cx("text-[13px]", note.bad ? "text-bad" : "text-muted", className)}>
      {note.text}
    </p>
  );
}

/** What it was asked, without the "@fern" a team chat needs: the row already says whose it is. */
const askedOf = (s: Session) => (s.asked.startsWith(`@${s.agentHandle} `) ? s.asked.slice(s.agentHandle.length + 2) : s.asked);

/** `of`: which of the agent's sessions, said in its buttons when it has more than one row. */
function NowRow({ s, ctx, of }: { s: Session; ctx: RowContext; of?: string }) {
  const { state } = s;
  const asked = askedOf(s);
  // what it was asked, then what it's on right now; one that waits or is paused says that instead
  const text = state === "waiting" ? ctx.waitingLine(s) : state === "paused" ? pausedLine(s) : state === "queued" ? (s.note ?? "Waiting for its turn.") : asked || (s.step ?? "Thinking");
  const doing = state === "working" && asked ? s.step : null;
  const named = of ? `${s.agentName}: ${of}` : s.agentName;
  return (
    <li className="kit-card wk-card">
      <div className="wk-row">
        <Face s={s} ctx={ctx} size={40} />
        <div className="min-w-0 flex-1">
          <strong className="wk-name" title={chatWords(s)}>{s.agentName}</strong>
          <span className={cx("wk-line", state === "waiting" || state === "paused" ? "text-st-needs" : "text-muted")} title={doing ? `${text}. ${doing}` : text}>
            {text}
            {doing && <span className="text-faint"> · {doing}</span>}
          </span>
        </div>
        {(state === "working" || state === "waiting") && <Elapsed since={state === "waiting" && !isActive(s) ? (s.finishedAt ?? s.startedAt) : s.startedAt} />}
        <div className="flex shrink-0 items-center gap-[7px]">
          {state === "waiting" ? (
            <PillButton main onClick={() => ctx.onOpen(s)} aria-label={`Open what ${named} is waiting on`}>
              Open
            </PillButton>
          ) : state === "paused" ? (
            <PillButton main className="wk-resume" disabled={!!ctx.busy[s.id]} onClick={() => ctx.onResume(s)} aria-label={`Resume ${named}`} icon={<Play size={15} strokeWidth={1.8} aria-hidden />}>
              Resume
            </PillButton>
          ) : (
            <RoundButton icon={<MessageCircle {...line} />} label={`Tell ${named} something`} title="Open the chat" onClick={() => ctx.onChat(s)} />
          )}
          {state === "working" && !s.background && <RoundButton icon={<Pause {...line} />} label={`Pause ${named}`} title="Pause" disabled={!!ctx.busy[s.id]} onClick={() => ctx.onPause(s)} />}
          {state !== "waiting" && <RoundButton icon={<Square size={15} strokeWidth={1.8} aria-hidden />} label={`Stop ${named}`} title="Stop" onClick={() => ctx.onStop(s)} />}
        </div>
      </div>
      <Note note={ctx.notes[s.id]} className="pb-3 pl-[70px] pr-4" />
      {s.subAgents.length > 0 && (
        <ul aria-label={`${s.agentName}'s helpers`} className="wk-helpers">
          {s.subAgents.map((a, i) => (
            <li key={a.id}>
              <Ghost look={{ color: helperColor(i) }} seed={a.id} size={24} animate={false} label="" />
              <span className="wk-helper-name" title={a.name}>{a.name}</span>
              <span className="wk-helper-did" title={a.step ?? a.task}>{a.step ?? a.task}</span>
              <span className={cx("shrink-0 text-[13px]", HELPER[a.state].color)}>{HELPER[a.state].word}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function FinishedRow({ s, ctx, of }: { s: Session; ctx: RowContext; of?: string }) {
  const failed = s.state === "failed";
  const asked = askedOf(s);
  const what = failed ? (s.note ?? "Something went wrong.") : s.state === "stopped" ? (asked ? `Stopped · ${asked}` : "Stopped") : asked;
  return (
    <li className="kit-card wk-card">
      <div className="wk-row">
        <Face s={s} ctx={ctx} size={40} />
        <div className="min-w-0 flex-1">
          <strong className="wk-name" title={chatWords(s)}>{s.agentName}</strong>
          <span className={cx("wk-line", failed ? "text-bad" : "text-muted")} title={what}>
            {what}
          </span>
        </div>
        <span className="shrink-0 text-[13px] text-faint">{clockTime(s.finishedAt ?? s.lastActivityAt, ctx.clock)}</span>
        <div className="flex shrink-0 items-center gap-[7px]">
          {s.retryable && <RoundButton icon={<RotateCcw {...line} />} label={`Try again: ${of ? `${s.agentName}, ${of}` : s.agentName}`} title="Try again" disabled={!!ctx.busy[s.id]} onClick={() => ctx.onRetry(s)} />}
          <RoundButton icon={<MessageCircle {...line} />} label={of ? `Open ${s.agentName}: ${of}` : `Open ${s.agentName}'s chat`} title="Open the chat" onClick={() => ctx.onChat(s)} />
          {!s.retryable && !s.threadId && (
            <Menu
              align="right"
              items={[{ label: "Start fresh", icon: <MessageSquarePlus size={16} strokeWidth={1.8} />, onSelect: () => ctx.onFresh(s) }]}
              trigger={(open, toggle) => <RoundButton icon={<MoreHorizontal {...line} />} label={`More for ${of ? `${s.agentName}: ${of}` : s.agentName}`} aria-haspopup="menu" aria-expanded={open} disabled={!!ctx.busy[s.id]} onClick={toggle} />}
            />
          )}
        </div>
      </div>
      <Note note={ctx.notes[s.id]} className="pb-3 pl-[70px] pr-4" />
    </li>
  );
}

/** Which of an agent's sessions a row is, said only when it has more than one. */
const whichOf = (rows: Session[]) => (s: Session) => (rows.some((x) => x !== s && x.agentId === s.agentId) ? sessionTitle(s) : undefined);

/** Who is working or waiting now. */
export function NowList({ now, ctx, of = whichOf(now) }: { now: Session[]; ctx: RowContext; of?: (s: Session) => string | undefined }) {
  return (
    <ul aria-label="Working" className="wk-list">
      {now.map((s) => (
        <NowRow key={s.id} s={s} ctx={ctx} of={of(s)} />
      ))}
    </ul>
  );
}

/** The two lists, or the line that says why there is nothing. */
export function WorkingList({ sessions, error, onReload, ctx }: { sessions: Session[] | null; error: string | null; onReload: () => void; ctx: RowContext }) {
  if (!sessions)
    return error ? (
      <div role="alert" className="flex flex-col items-start gap-3 pt-2">
        <p className="text-sm text-muted">Couldn't load what's working. {error}</p>
        <PillButton onClick={onReload}>Try again</PillButton>
      </div>
    ) : (
      // quiet while it loads: it takes a moment
      <p className="sr-only" role="status">
        Loading
      </p>
    );
  const { now, finished } = splitSessions(sessions);
  const of = whichOf([...now, ...finished]);
  return (
    <>
      {now.length ? (
        <NowList now={now} ctx={ctx} of={of} />
      ) : (
        <p className="py-2 text-sm text-muted">Nobody's working right now.</p>
      )}
      {finished.length > 0 && (
        <>
          <Label className="pb-[11px] pt-6">Finished today</Label>
          <ul aria-label="Finished today" className="wk-list">
            {finished.map((s) => (
              <FinishedRow key={s.id} s={s} ctx={ctx} of={of(s)} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/** What every agent is doing, and what its rows need to show it and act on it. */
export function useSessionRows() {
  const me = useStore((s) => s.me?.user.id);
  const members = useStore((s) => s.members);
  const agents = useStore((s) => s.agents);
  const approvals = useStore((s) => s.approvals);
  const computers = useStore((s) => s.computers);
  const { clock } = usePrefs();
  const { sessions, error, stopping, notes, notice, busy } = useWorking();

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
    onPause: (s) => void useWorking.getState().pause(s),
    onResume: (s) => void useWorking.getState().resume(s),
    onOpen: (s) => void openWaiting(s),
    onChat: (s) => go({ view: "chat", channelId: s.channelId, threadId: s.threadId }),
    onRetry: (s) => void useWorking.getState().retry(s),
    onFresh: (s) => void useWorking.getState().fresh(s),
  };
  return { ctx, sessions, error, stopping, notice };
}

/** What every agent is doing right now, with Stop: a tab of Activity. */
export function WorkingView({ onBack }: { onBack?: () => void }) {
  const owner = useStore((s) => s.me?.role === "owner");
  const connected = useStore((s) => s.connected);
  const { ctx, sessions, error, stopping, notice } = useSessionRows();
  const [asking, setAsking] = useState(false);
  const stopAllButton = useRef<HTMLButtonElement>(null);

  useEffect(watchWorking, []);

  const shown = sessions && withStops(sessions, stopping);
  const running = shown?.filter(isActive).length ?? 0;
  const closeAsk = () => {
    setAsking(false);
    stopAllButton.current?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PlaceTop place="activity" on="working" onBack={onBack}>
        {owner && running > 0 && (
          <PillButton ref={stopAllButton} onClick={() => setAsking(true)}>
            Stop all
          </PillButton>
        )}
      </PlaceTop>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-1.5 max-md:px-3 max-md:pb-[max(1.25rem,env(safe-area-inset-bottom))]">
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
