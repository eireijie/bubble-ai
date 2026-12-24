import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Layers, Pause, Plus, Square, X } from "lucide-react";
import type { Agent, Session, SessionStep } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore, usePrefs } from "../store.ts";
import { go, href, goBack, type Route } from "../router.ts";
import { topOverlay } from "../overlays.ts";
import { pausedLine, useWorking } from "../working.ts";
import { sessionTitle, useAgentSessions, useSessionAt } from "../sessions.ts";
import { helpersLine } from "./Helpers.tsx";
import { shortTime } from "./ChatList.tsx";
import { Elapsed } from "./Elapsed.tsx";
import { escapeCloses } from "./SettingsDialog.tsx";
import { PillButton, RoundButton } from "./kit.tsx";
import { AgentAvatar, cx } from "./ui.tsx";
import "./Sessions.css";

type ChatRoute = Extract<Route, { view: "chat" }>;

/** Where a session is read: its thread, with the list kept beside it in your own chat with the agent. */
const at = (s: Session, dm: string, beside: boolean): ChatRoute => ({ view: "chat", channelId: s.channelId, threadId: s.threadId, ...(beside && s.channelId === dm ? { sessions: true } : {}) });
const isShown = (s: Session, route: ChatRoute) => !route.fresh && s.channelId === route.channelId && s.threadId === route.threadId;

/** What a session that's going on is doing, in one line. */
export function doingLine(s: Session): { text: string; tone: "working" | "needs" | "quiet" } {
  if (s.state === "waiting") return { text: "Needs you", tone: "needs" };
  if (s.state === "paused") return { text: pausedLine(s), tone: "needs" };
  if (s.state === "queued") return { text: "Waiting for its turn", tone: "quiet" };
  return { text: helpersLine(s) ?? s.step ?? "Working", tone: "working" };
}

/** A finished one's second line: how it ended, what it said last, or where it was. */
export function doneLine(s: Session): { text: string; bad: boolean } {
  if (s.state === "failed") return { text: s.note ?? "Didn't finish", bad: true };
  if (s.state === "stopped") return { text: "Stopped", bad: false };
  return { text: s.dm ? (s.last ?? s.asked) : `In ${s.channelName}`, bad: false };
}

const TONE = { working: "text-wisp-strong", needs: "text-st-needs", quiet: "text-muted" } as const;

function Line({ s, going }: { s: Session; going: boolean }) {
  const doing = going ? doingLine(s) : null;
  const done = going ? null : doneLine(s);
  return (
    <span className="min-w-0 flex-1">
      <span className={cx("ses-name", (going || s.unread) && "font-semibold")}>{sessionTitle(s)}</span>
      <span className={cx("ses-line", doing ? TONE[doing.tone] : done!.bad ? "text-bad" : "text-muted")}>{doing ? doing.text : done!.text}</span>
    </span>
  );
}

function Row({ s, going, agent, route, dm, beside, chevron }: { s: Session; going: boolean; agent: Agent; route: ChatRoute; dm: string; beside: boolean; chevron: boolean }) {
  const { clock } = usePrefs();
  const to = at(s, dm, beside);
  const open = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    go(to);
  };
  return (
    <li>
      <a href={href(to)} onClick={open} aria-current={isShown(s, route) ? "page" : undefined} className="ses-row">
        {going && <AgentAvatar agent={agent} size={chevron ? 40 : 34} interactive={false} badge={false} />}
        <Line s={s} going={going} />
        {s.unread && <span role="img" aria-label="Unread" className="ses-dot" />}
        {going && s.state !== "paused" && s.state !== "queued" ? <Elapsed since={s.startedAt} /> : !going && <span className="ses-when">{shortTime(Date.parse(s.lastActivityAt), clock)}</span>}
        {chevron && <ChevronRight size={15} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />}
      </a>
    </li>
  );
}

function Lists({ agent, route, dm, phone }: { agent: Agent; route: ChatRoute; dm: string; phone: boolean }) {
  const { going, done, loaded, error } = useAgentSessions(agent.id);
  if (!loaded)
    return error ? (
      <div role="alert" className="px-3 pt-3 text-[13px] text-muted">
        Couldn't load them. {error}
        <PillButton className="mt-3 flex!" onClick={() => void useWorking.getState().load()}>
          Try again
        </PillButton>
      </div>
    ) : (
      <p role="status" className="sr-only">
        Loading
      </p>
    );
  const group = (label: string, list: Session[], isGoing: boolean) =>
    !!list.length && (
      <section aria-label={label}>
        <h2 className="ses-label">{label}</h2>
        <ul className={cx("ses-list", phone && "kit-card")}>
          {list.map((s) => (
            <Row key={s.id} s={s} going={isGoing} agent={agent} route={route} dm={dm} beside={!phone} chevron={phone} />
          ))}
        </ul>
      </section>
    );
  return (
    <>
      {group("Working", going, true)}
      {group("Done", done, false)}
      {!going.length && !done.length && <p className="px-3 pt-4 text-[13px] text-muted">Nothing yet</p>}
    </>
  );
}

const fresh = (route: ChatRoute, dm: string, beside: boolean) => go({ view: "chat", channelId: dm, threadId: null, fresh: true, ...(beside ? { sessions: true } : {}) });

/** Desktops: the agent's sessions beside the chat, where its profile sits (board Sessions). */
export function SessionsPanel({ agent, route, dm }: { agent: Agent; route: ChatRoute; dm: string }) {
  const panel = useRef<HTMLElement>(null);
  const close = () => go({ ...route, sessions: undefined, messageId: undefined });
  const shut = useRef(close);
  shut.current = close;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (topOverlay() && topOverlay() !== "help") return;
      if (document.querySelector('[role="menu"], [role="listbox"], [aria-modal="true"]')) return;
      const t = e.target as Node | null;
      // Escape in the chat's message box is the chat's own
      if (t && t !== document.body && !panel.current?.contains(t)) return;
      if (!escapeCloses(e, false)) return;
      e.preventDefault();
      shut.current();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <aside ref={panel} aria-label={`${agent.name}'s sessions`} className="ses-panel">
      <header className="ses-top">
        <h1>Sessions</h1>
        <PillButton icon={<Plus size={15} strokeWidth={2} aria-hidden />} onClick={() => fresh(route, dm, true)}>
          New
        </PillButton>
        <RoundButton size={32} icon={<X size={17} strokeWidth={1.8} aria-hidden />} label="Close" title="Close (Esc)" onClick={close} />
      </header>
      <div className="ses-scroll">
        <Lists agent={agent} route={route} dm={dm} phone={false} />
      </div>
    </aside>
  );
}

/** Phones: the same list on a page of its own (board PhoneSessions). */
export function SessionsPage({ agent, route, dm }: { agent: Agent; route: ChatRoute; dm: string }) {
  return (
    <div className="ses-page">
      <header className="ses-bar">
        <RoundButton icon={<ChevronLeft size={20} aria-hidden />} label="Back" onClick={() => goBack({ view: "chat", channelId: dm, threadId: null })} />
        <h1>{agent.name}'s sessions</h1>
        <RoundButton icon={<Plus size={20} strokeWidth={2} aria-hidden />} label="New session" onClick={() => fresh(route, dm, false)} />
      </header>
      <div className="ses-scroll">
        <Lists agent={agent} route={route} dm={dm} phone />
      </div>
    </div>
  );
}

/**
 * The round button at the top right of a chat with an agent, with how many are going on. It opens
 * the panel; on phones a short menu of them first (board PhoneSessionMenu).
 */
export function SessionsButton({ agent, route, dm, phone }: { agent: Agent; route: ChatRoute; dm: string; phone: boolean }) {
  const { going } = useAgentSessions(agent.id);
  const [menu, setMenu] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    box.current?.querySelector<HTMLElement>('[aria-checked="true"], [role^="menuitem"]')?.focus({ preventScroll: true });
  }, [menu]);
  const guest = useStore((s) => s.me?.role === "guest");
  if (guest) return null;
  const count = going.length;
  const pick = (to: Route) => {
    setMenu(false);
    go(to);
  };
  return (
    <div className="relative">
      <RoundButton
        className="ses-btn"
        size={36}
        icon={<Layers size={18} strokeWidth={1.8} aria-hidden />}
        label={count ? `Sessions, ${count} going on` : "Sessions"}
        on={!phone && !!route.sessions}
        aria-pressed={phone ? undefined : !!route.sessions}
        aria-haspopup={phone ? "menu" : undefined}
        aria-expanded={phone ? menu : undefined}
        onClick={() => (phone ? setMenu((o) => !o) : go({ ...route, sessions: route.sessions ? undefined : true, messageId: undefined }))}
      />
      {count > 0 && (
        <span className="ses-count" aria-hidden>
          {count}
        </span>
      )}
      {menu && (
        <>
          <div className="ses-back" onClick={() => setMenu(false)} aria-hidden />
          <div
            ref={box}
            role="menu"
            aria-label="Sessions"
            className="ses-menu"
            onKeyDown={(e) => {
              const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
              const i = items.indexOf(document.activeElement as HTMLElement);
              if (e.key === "Escape") return (e.preventDefault(), e.stopPropagation(), setMenu(false));
              if (e.key === "ArrowDown" || e.key === "ArrowUp") return (e.preventDefault(), items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus());
            }}
          >
            {going.map((s) => {
              const on = isShown(s, route);
              const doing = doingLine(s);
              return (
                <button key={s.id} type="button" role="menuitemradio" aria-checked={on} className="ses-item is-session" onClick={() => pick(at(s, dm, false))}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{sessionTitle(s)}</span>
                    <span className={cx("block truncate text-[14px] leading-[18px]", TONE[doing.tone])}>{doing.text}</span>
                  </span>
                  {on && <Check size={18} strokeWidth={2} aria-hidden />}
                </button>
              );
            })}
            {going.length > 0 && <div role="separator" className="mx-3 my-[5px] h-px bg-line" />}
            <button type="button" role="menuitem" className="ses-item" onClick={() => (setMenu(false), fresh(route, dm, false))}>
              <Plus size={18} strokeWidth={1.8} aria-hidden />
              New session
            </button>
            <button type="button" role="menuitem" className="ses-item" onClick={() => pick({ ...route, sessions: true, messageId: undefined })}>
              <Layers size={18} strokeWidth={1.8} aria-hidden />
              All sessions
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Opening a session reads it, and so does a new word arriving while it's open. */
export function SessionRead({ agentId, channelId, threadId }: { agentId: string; channelId: string; threadId: string | null }) {
  const s = useSessionAt(agentId, channelId, threadId);
  useEffect(() => {
    if (!s?.unread) return;
    const read = () => !document.hidden && useWorking.getState().markRead(s.id);
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  }, [s?.id, s?.unread]);
  return null;
}

/** An empty new session: what it keeps, and that the others aren't stopped. */
export function NewSessionIntro({ agent }: { agent: Agent }) {
  const n = useAgentSessions(agent.id).going.length;
  return (
    <div className="ses-new">
      <h2>What else should {agent.name} do?</h2>
      <p>
        Same memory, skills and apps.
        {n > 0 && (
          <>
            <br />
            {n === 1 ? "The other one keeps going." : `The other ${n === 2 ? "two" : n} keep going.`}
          </>
        )}
      </p>
    </div>
  );
}

/** What the hub calls an agent's step while its words come in (hub sessions.ts). */
const REPLYING = "Writing a reply";
/** How many steps the card holds: the last few say enough. */
const STEPS = 5;

/** What the session is doing: what's done with a tick, what it's on with a dot, then Pause and Stop. Helpers have their own card. */
export function StepsCard({ session: s }: { session: Session }) {
  const [steps, setSteps] = useState<SessionStep[]>([]);
  const note = useWorking((w) => w.notes[s.id]);
  const busy = useWorking((w) => !!w.busy[s.id]);
  useEffect(() => {
    let on = true;
    api<{ steps: SessionStep[] }>("GET", `/api/sessions/${encodeURIComponent(s.id)}`).then(
      (r) => on && setSteps(r.steps ?? []),
      () => {},
    );
    return () => {
      on = false;
    };
  }, [s.id, s.runId, s.step]);
  // answering isn't a step someone ticks off: it shows only while it's what's going on
  const said = steps.filter((x) => !x.subAgentId && x.text !== REPLYING).map((x) => x.text).filter((t, i, all) => t !== all[i - 1]);
  if (s.step && said.at(-1) !== s.step) said.push(s.step);
  // nothing reported yet: it says so, and no earlier work is shown as done
  const rows = s.state === "queued" ? [s.note ?? "Waiting for its turn"] : said.length ? said.slice(-STEPS) : ["Working"];
  return (
    <section className="ses-steps" aria-label="What it's doing">
      <ul>
        {rows.map((text, i) => {
          const now = i === rows.length - 1;
          return (
            <li key={`${i}:${text}`} className={now ? undefined : "text-muted"}>
              {now ? <span className="ses-on" role="img" aria-label="Now" /> : <Check size={15} strokeWidth={2.2} className="text-ok" role="img" aria-label="Done" />}
              <span className="min-w-0 truncate" title={text}>
                {text}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="ses-acts">
        {!s.background && (
          <PillButton disabled={busy} onClick={() => void useWorking.getState().pause(s)} icon={<Pause size={15} strokeWidth={1.8} aria-hidden />}>
            Pause
          </PillButton>
        )}
        <PillButton onClick={() => void useWorking.getState().stop(s)} icon={<Square size={15} strokeWidth={1.8} aria-hidden />}>
          Stop
        </PillButton>
      </div>
      {note && (
        <p role="status" className={cx("mt-2 text-[13px]", note.bad ? "text-bad" : "text-muted")}>
          {note.text}
        </p>
      )}
    </section>
  );
}
