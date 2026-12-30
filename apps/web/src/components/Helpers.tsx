import { useEffect, useMemo } from "react";
import { Pause, Play, Square } from "lucide-react";
import type { Message, Session, SubAgent, SubAgentState } from "@bubble-ai/core";
import { observeEvents } from "../api.ts";
import { useStore } from "../store.ts";
import { isActive, isSessionEvent, pausedLine, useWorking, withStops } from "../working.ts";
import { FAMILY_COLORS } from "../ghostFamily.ts";
import { Ghost } from "./Ghost.tsx";
import { PillButton } from "./kit.tsx";
import { cx } from "./ui.tsx";
import "./Helpers.css";

/**
 * What the chat needs from the session list (helpers, what an agent is on), kept current while a chat
 * is open. Working now keeps the same list; unlike its page this never empties it first.
 */
export function useChatSessions(channelId: string | undefined) {
  const guest = useStore((s) => s.me?.role === "guest");
  useEffect(() => {
    if (!channelId || guest) return;
    const load = () => void useWorking.getState().load();
    const offEvents = observeEvents((e) => {
      if (isSessionEvent(e)) useWorking.getState().apply(e);
    });
    // what happened while the connection was down sent no events
    const offStore = useStore.subscribe((s, before) => {
      if (s.connected && !before.connected) load();
    });
    load();
    return () => {
      offEvents();
      offStore();
    };
  }, [channelId, guest]);
}

const STATE: Record<SubAgentState, { word: string; color: string }> = {
  working: { word: "Working", color: "text-wisp-strong" },
  done: { word: "Done", color: "text-ok" },
  failed: { word: "Failed", color: "text-bad" },
  stopped: { word: "Stopped", color: "text-faint" },
};

/** Helpers' colours differ from each other, and a helper keeps its own: they're only ever added at the end. */
export const helperColor = (i: number) => FAMILY_COLORS[i % FAMILY_COLORS.length];

/** "3 helpers on it", while any of them still works; else null. */
export function helpersLine(s: Session | undefined): string | null {
  if (!s || !isActive(s) || !s.subAgents.some((a) => a.state === "working")) return null;
  const n = s.subAgents.length;
  return `${n} ${n === 1 ? "helper" : "helpers"} on it`;
}

/**
 * Which message each card goes under. A run still going has its card at the end of the chat (null);
 * a finished one stays under the last message written by the time it ended, while we have it. Work
 * that's paused has one even with no helpers, so it can be carried on from its own chat.
 */
export function helperSpots(sessions: Session[], messages: Pick<Message, "id" | "createdAt">[]): { session: Session; after: string | null }[] {
  return sessions.flatMap((session): { session: Session; after: string | null }[] => {
    if (!session.subAgents.length && session.state !== "paused") return [];
    if (isActive(session)) return [{ session, after: null }];
    // the reply is saved a moment after the run is marked over
    const end = new Date(session.finishedAt!).getTime() + 5000;
    const at = [...messages].reverse().find((m) => new Date(m.createdAt).getTime() <= end);
    const started = new Date(session.startedAt).getTime() - 60_000;
    return at && new Date(at.createdAt).getTime() >= started ? [{ session, after: at.id }] : [];
  });
}

/** The helper cards of one chat (or thread), placed among its messages. */
export function useHelperSpots(channelId: string, threadId: string | null, messages: Message[] | undefined) {
  const list = useWorking((w) => w.sessions);
  const stopping = useWorking((w) => w.stopping);
  return useMemo(() => {
    const here = withStops((list ?? []).filter((s) => s.channelId === channelId && s.threadId === threadId), stopping);
    return helperSpots(here, messages ?? []);
  }, [list, stopping, channelId, threadId, messages]);
}

/** One agent's helpers: who, what each is doing or found, how it went, and Pause and Stop under them. Paused, it says so and what waits. */
export function HelpersCard({ session: s }: { session: Session }) {
  const note = useWorking((w) => w.notes[s.id]);
  const busy = useWorking((w) => !!w.busy[s.id]);
  const paused = s.state === "paused";
  // background checks can't be paused (hub api-sessions.ts)
  const live = isActive(s);
  return (
    <section className="hp" aria-label={s.subAgents.length ? `${s.agentName}'s helpers` : `${s.agentName} is paused`}>
      {s.subAgents.length > 0 && (
        <ul>
          {s.subAgents.map((a, i) => (
            <HelperRow key={a.id} helper={a} color={helperColor(i)} />
          ))}
        </ul>
      )}
      {paused && <p className="hp-paused">{pausedLine(s)}</p>}
      {live && (
        <div className="hp-acts">
          {!s.background && (
            <PillButton disabled={busy} onClick={() => void useWorking.getState()[paused ? "resume" : "pause"](s)} icon={paused ? <Play size={15} strokeWidth={1.8} aria-hidden /> : <Pause size={15} strokeWidth={1.8} aria-hidden />}>
              {paused ? "Resume" : "Pause"}
            </PillButton>
          )}
          <PillButton onClick={() => void useWorking.getState().stop(s)} icon={<Square size={15} strokeWidth={1.8} aria-hidden />}>
            Stop
          </PillButton>
        </div>
      )}
      {note && <p className={cx("hp-note", note.bad && "text-bad!")} role="status">{note.text}</p>}
    </section>
  );
}

function HelperRow({ helper: a, color }: { helper: SubAgent; color: string }) {
  const state = STATE[a.state];
  const did = a.step ?? a.task;
  return (
    <li>
      <Ghost look={{ color }} seed={a.id} size={24} animate={false} label="" />
      <span className="hp-name" title={a.name}>{a.name}</span>
      <span className="hp-did" title={did}>{did}</span>
      <span className={cx("hp-state", state.color)}>{state.word}</span>
    </li>
  );
}
