import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { harnessInfo, plainStep, type Agent, type Session } from "@bubble-ai/core";
import { defaultAppearance } from "@bubble-ai/core/src/appearance.ts";
import { useStore, type LiveRun } from "../store.ts";
import { isActive, useWorking } from "../working.ts";
import { helpersLine } from "./Helpers.tsx";
import { agentMood } from "../ghostMood.ts";
import { Ghost, type GhostMood } from "./Ghost.tsx";
import { cx } from "./ui.tsx";
import { agentReadiness, useDevices } from "../devices.ts";
import { seqKey } from "./bubbleDirector.ts";

const MOOD_TEXT: Partial<Record<GhostMood, string>> = { working: "working", thinking: "thinking", waiting: "needs you", error: "having trouble", asleep: "asleep", done: "done", awake: "online" };

/**
 * Where an agent lives in its DM: a pill at the top of the conversation with its pet ghost, which
 * watches your cursor, gets busy while it works, waves for your OK, cheers when it's done and
 * dozes while its device is off. A quiet word beside its name says how it is (working, needs you,
 * asleep). Poke the ghost to play; click the rest to open the agent's panel.
 */
export function AgentPill({ agent, open, onClick }: { agent: Agent; open?: boolean; onClick: () => void }) {
  const base = useStore((s) => agentMood(agent, s.approvals, s.computers));
  // a short cheer when it finishes something
  const [done, setDone] = useState(false);
  const was = useRef(agent.status);
  useEffect(() => {
    const finished = was.current === "busy" && agent.status === "online";
    was.current = agent.status;
    if (!finished) return;
    setDone(true);
    const t = setTimeout(() => setDone(false), 1800);
    return () => clearTimeout(t);
  }, [agent.status]);
  const mood: GhostMood = done && base === "awake" ? "done" : base;
  const look = agent.settings?.appearance ?? defaultAppearance(agent.handle);
  const note = MOOD_TEXT[mood];
  return (
    <button
      onClick={onClick}
      aria-expanded={open}
      className="agent-pill group inline-flex max-w-full flex-col items-center gap-1 rounded-[12px] px-2 pt-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={`${agent.name}${note ? `, ${note}` : ""}. About ${agent.name}`}
    >
      {/* poking the bubble plays with it instead of opening the panel */}
      <span onClick={(e) => e.stopPropagation()} className="grid place-items-center">
        <Ghost look={look} size={44} mood={mood} interactive label={agent.name} seed={agent.handle} />
      </span>
      {/* the name in a small pill under it, with a chevron: it opens the details */}
      <span className={cx("inline-flex h-[24px] max-w-full items-center gap-1 rounded-[6px] pl-2.5 pr-1.5 text-[13px] transition-colors duration-150", open ? "bg-side-active" : "bg-[var(--bubble-them)] group-hover:bg-hover")}>
        <span className="truncate font-semibold">{agent.name}</span>
        {note && mood !== "awake" && (
          <span key={mood} className={cx("m-fade-in shrink-0", mood === "waiting" ? "text-st-needs" : mood === "error" ? "text-st-problem" : mood === "working" || mood === "thinking" ? "shimmer-text text-wisp-strong" : "text-muted")} aria-hidden>
            · {note}
          </span>
        )}
        <ChevronRight size={13} strokeWidth={2.2} className={cx("shrink-0 text-muted transition-transform duration-200", open && "rotate-90")} aria-hidden />
      </span>
    </button>
  );
}

const STATUS_LINE: Partial<Record<GhostMood, string>> = { working: "Working", thinking: "Thinking", waiting: "Needs you", error: "Having trouble", asleep: "Asleep", done: "Done", awake: "Online", listening: "Listening" };

/**
 * The chat header's middle (boards "Main", "Status"): the agent's bubble above a small glass pill
 * with its name and a chevron, and a second line only when there's something to say. Clicking either
 * opens the agent's profile; poking the bubble plays with it. Teams pass their own avatar.
 */
export function ChatHead({ avatar, name, line, tone, open, onClick, label }: { avatar: React.ReactNode; name: string; line?: string | null; tone?: HeadTone; open?: boolean; onClick: () => void; label: string }) {
  return (
    <div className="chat-head flex min-w-0 flex-col items-center gap-[5px]">
      {/* the bubble opens the profile too; the pill is the button for keyboards and screen readers */}
      <span onClick={onClick} className="grid cursor-pointer place-items-center drop-shadow-[0_4px_10px_rgb(0_0_0/0.10)]">
        {avatar}
      </span>
      <button type="button" onClick={onClick} aria-expanded={open} aria-label={label} className={cx("lg-glass lg-press flex max-w-[min(18rem,60vw)] flex-col items-center justify-center rounded-[15px] px-[13px] py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11", open && "is-on")}>
        <span className="flex min-w-0 max-w-full items-center gap-[3px] text-[13.5px] font-semibold leading-[18px]">
          <span className="truncate">{name}</span>
          <ChevronRight size={13} strokeWidth={2.2} className={cx("shrink-0 text-muted", open && "rotate-90")} aria-hidden />
        </span>
        {line && <span className={cx("max-w-full truncate text-[12px] leading-[15px]", tone === "needs" ? "text-st-needs" : tone === "problem" ? "text-st-problem" : tone === "working" ? "text-wisp-strong" : "text-muted")}>{line}</span>}
      </button>
    </div>
  );
}

export type HeadTone = "needs" | "working" | "problem" | null;

/**
 * What goes under the name. Free says nothing. In order: it can't be reached, it waits on you,
 * it's in trouble, this chat is paused, what it's doing, what's left to set up.
 */
export function headLine(f: { mood: GhostMood; session?: Session; run?: Pick<LiveRun, "last" | "text">; problem?: string | null; setUp: boolean }): { line: string | null; tone: HeadTone } {
  const is = (line: string | null, tone: HeadTone = null) => ({ line, tone });
  if (!f.setUp) return is("Not set up");
  if (f.mood === "away" || /offline|paused/i.test(f.problem ?? "")) return is("Can't be reached");
  if (f.mood === "waiting" || f.session?.state === "waiting") return is("Needs you", "needs");
  if (f.mood === "error") return is("Having trouble", "problem");
  if (f.session?.state === "paused") return is("Paused");
  const helpers = helpersLine(f.session);
  if (helpers) return is(helpers, "working");
  if (f.mood === "working" || f.mood === "thinking") {
    const doing = f.run?.text ? "Writing a reply" : f.run?.last ? plainStep(f.run.last.name, f.run.last.input) : f.session?.state === "working" ? f.session.step : null;
    return is(doing ?? "Working", "working");
  }
  if (/signed in/i.test(f.problem ?? "")) return is("Needs sign-in", "needs");
  return is(f.problem ? "Setup needed" : null);
}

/** A DM's header middle: the agent's live bubble and how it is. */
export function AgentHead({ agent, channelId, threadId = null, title, open, onClick }: { agent: Agent; /** the chat it heads: its bubble plays its reactions there */ channelId?: string; /** the session shown, null for the main chat */ threadId?: string | null; /** a session's name goes under the agent's, in place of how it is */ title?: string; open?: boolean; onClick: () => void }) {
  const mood = useStore((s) => (s.computers.some((c) => c.help?.agentId === agent.id) && agent.status !== "offline" ? "waiting" : agentMood(agent, s.approvals, s.computers)));
  const look = agent.settings?.appearance ?? defaultAppearance(agent.handle);
  const devices = useDevices();
  const readiness = agentReadiness(agent, devices);
  // only what's being done here: one session's steps never show over another
  const session = useWorking((w) => w.sessions?.find((x) => x.agentId === agent.id && x.channelId === channelId && x.threadId === threadId));
  const run = useStore((s) => Object.values(s.live).find((r) => r.agentId === agent.id && r.channelId === channelId && (r.threadId ?? null) === threadId));
  const head = headLine({ mood, session, run, problem: readiness.problem, setUp: !!agent.nodeId || harnessInfo(agent.harness)?.protocol === "mcp" });
  // busy somewhere else isn't busy here
  const elsewhere = head.tone === "working" && !run && !(session && isActive(session));
  const { line, tone } = title ? { line: title, tone: session && isActive(session) ? ("working" as const) : null } : elsewhere ? { line: null, tone: null } : head;
  return (
    <ChatHead
      avatar={<Ghost look={look} size={46} mood={mood} interactive label={agent.name} seed={agent.handle} seq={channelId && !threadId ? seqKey(agent.id, channelId) : null} />}
      name={agent.name}
      line={line}
      tone={tone}
      open={open}
      onClick={onClick}
      label={`${agent.name}${line ? `, ${line.toLowerCase()}` : ""}. Open ${agent.name}'s profile`}
    />
  );
}
