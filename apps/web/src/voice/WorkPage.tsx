import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, Hand, Keyboard, Loader2, Lock, Mic, MicOff, Monitor, MousePointer2, Square } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useDevices } from "../devices.ts";
import { cameThroughHistory, goBack, href } from "../router.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { Ghost } from "../components/Ghost.tsx";
import { LiveScreen } from "../components/Screen.tsx";
import { AgentAvatar, Menu, cx } from "../components/ui.tsx";
import { startComputer } from "../views/ComputersParts.tsx";
import { watchBlock } from "../views/computerState.ts";
import { AskPill } from "./ask.tsx";
import { CallTrouble, CallTyping, loudness, lookOf, moodOf, useCallNow } from "./CallScreen.tsx";
import { endCall, startCall, useLive, type CallWith } from "./live.ts";
import "./voice.css";

const BARS = [10, 18, 28, 20, 34, 24, 14, 26, 18, 10];

/** Where it works: a computer of its own, or (in the Mac app) the Mac you're at. */
export type WorkPlace = "own" | "mac";

/**
 * The strip across the top while you work together: who, what was said, where it's working, and
 * voice, typing and Stop. The same on its own computer and over your Mac's screen.
 */
export function WorkBar({ now, place, places, onPlace, typing, onTyping, onStop, className }: {
  now: NonNullable<ReturnType<typeof useCallNow>>;
  place: WorkPlace;
  places: { key: WorkPlace; label: string; icon: ReactNode }[];
  onPlace(p: WorkPlace): void;
  typing: boolean;
  onTyping(on: boolean): void;
  onStop(): void;
  className?: string;
}) {
  const { agent, state, facts, controls } = now;
  const here = places.find((p) => p.key === place);
  const still = facts.offline || state.muted || !state.ready;
  const line = state.agentCaption || (facts.offline ? `${agent.name} is asleep` : state.muted ? "Voice is off" : facts.label);
  const round = "call-btn call-well grid size-9 shrink-0 place-items-center rounded-full text-ink disabled:opacity-40 max-md:size-11";
  return (
    <section aria-label={`Working with ${agent.name}`} className={cx("flex min-h-[78px] w-full max-w-[850px] items-center gap-3.5 rounded-[39px] border border-line2 bg-float py-2 pl-2.5 pr-3.5 text-ink shadow-float max-md:gap-2.5", className)}>
      <Ghost look={lookOf(agent)} size={58} mood={moodOf(facts)} talking={facts.phase === "speaking"} label="" seed={agent.handle} />
      <div className="min-w-0 flex-1" aria-live="polite">
        {state.userCaption && <p className="truncate text-[12px] leading-[18px] text-faint">“{state.userCaption}”</p>}
        <p className="line-clamp-2 text-[15px] font-medium leading-[21px]">{line}</p>
      </div>
      {here && places.length > 1 ? (
        <Menu
          align="right"
          items={places.map((p) => ({ label: p.label, icon: p.icon, checked: p.key === place, onSelect: () => onPlace(p.key) }))}
          trigger={(open, toggle) => (
            <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={`Working on ${here.label}. Change`} className={cx("flex h-8 shrink-0 items-center gap-[7px] whitespace-nowrap rounded-full border border-line2 pl-3 pr-2.5 text-[13px] font-medium max-md:hidden", open ? "bg-side-active text-ink" : "text-muted hover:text-ink")}>
              {here.icon}<span className="max-w-[180px] truncate">{here.label}</span><ChevronDown size={14} aria-hidden />
            </button>
          )}
        />
      ) : null}
      <span className={cx("call-wave flex h-10 shrink-0 items-center gap-[3px] max-md:hidden", still && "call-muted")} aria-hidden style={{ "--amp": (0.35 + loudness(state) * 0.65).toFixed(2) } as CSSProperties}>
        {BARS.map((h, i) => <span key={i} className="call-bar w-[3px] rounded-[2px]" style={{ height: h, animationDelay: `-${((i * 0.13) % 0.9).toFixed(2)}s` }} />)}
      </span>
      <span className="flex shrink-0 items-center gap-2.5 max-md:gap-1.5">
        <button type="button" onClick={() => controls?.mute()} disabled={facts.offline || (!state.ready && !state.muted)} aria-pressed={!state.muted} aria-label={state.muted ? "Voice is off. Turn it on" : "Voice is on. Turn it off"} title={state.muted ? "Turn voice on" : "Turn voice off"} className={cx(round, state.muted && "text-faint!")}>{state.muted ? <MicOff size={17} strokeWidth={1.75} /> : <Mic size={17} strokeWidth={1.75} />}</button>
        <button type="button" onClick={() => onTyping(!typing)} disabled={facts.offline || !state.ready} aria-expanded={typing} aria-label="Type instead" title="Type instead" className={cx(round, typing && "bg-ink! text-app!")}><Keyboard size={17} strokeWidth={1.75} /></button>
        <button type="button" onClick={onStop} aria-label={`Stop ${agent.name} and hang up`} title="Stop" className="call-btn grid size-9 shrink-0 place-items-center rounded-full bg-[#ff6b5e] text-[#230805] hover:bg-[#ff7d71] max-md:size-11"><Square size={14} strokeWidth={2} /></button>
      </span>
    </section>
  );
}

/** Its pointer on the picture, with its name. Only where the picture doesn't draw one itself. */
function Pointer({ name, at }: { name: string; at: { x: number; y: number } }) {
  return (
    <span aria-hidden className="pointer-events-none absolute z-10 flex items-start text-[var(--call-tint)]" style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }}>
      <MousePointer2 size={22} strokeWidth={1.75} stroke="#fff" fill="currentColor" className="-ml-0.5 -mt-0.5 shrink-0 drop-shadow" />
      <span className={cx("mt-4 max-w-[140px] truncate rounded-full bg-[var(--call-tint)] px-2.5 py-0.5 text-[12px] font-semibold text-[#0c2333] shadow", at.x > 0.85 ? "-ml-6 -translate-x-full" : "-ml-0.5")}>{name}</span>
    </span>
  );
}

const host = (url: string | undefined) => {
  try { const u = new URL(url ?? ""); return /^https?:$/.test(u.protocol) ? `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}` : ""; } catch { return ""; }
};

/** Its computer, as a window: what it sees, live, and Take over. */
function OwnWindow({ agent, computer: c }: { agent: Agent; computer: ComputerInfo }) {
  const me = useStore((s) => s.me)!;
  const [frame, setFrame] = useState<{ width: number; height: number; page?: { url: string } } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mine = c.controller?.id === me.user.id;
  const block = watchBlock(c, undefined);
  const up = c.online && !c.paused && !block;
  const run = async (what: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await what(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const control = (take: boolean) => run(() => api("POST", `/api/computers/${c.id}/control`, { take }));
  // leaving gives it back, so the agent isn't stuck waiting on a page that's gone
  useEffect(() => () => {
    if (useStore.getState().computers.find((x) => x.id === c.id)?.controller?.id === me.user.id) void api("POST", `/api/computers/${c.id}/control`, { take: false }).catch(() => {});
  }, [c.id, me.user.id]);
  const point = c.activity?.agentId === agent.id ? c.activity.point : undefined;
  const page = host(frame?.page?.url);
  return (
    <section aria-label={`${agent.name}'s window`} className="flex w-full max-w-[1080px] flex-col overflow-hidden rounded-[12px] border border-line2 bg-panel shadow-[0_30px_90px_rgb(0_0_0/0.35)]">
      <header className="flex h-[46px] shrink-0 items-center gap-3.5 border-b border-line pl-4 pr-3">
        <span className="flex gap-2 max-md:hidden" aria-hidden>{["#ff5f57", "#febc2e", "#28c840"].map((color) => <span key={color} className="size-3 rounded-full" style={{ background: color }} />)}</span>
        <span className="flex min-w-0 items-center gap-2 text-[14px] font-semibold"><AgentAvatar agent={agent} size={20} /><span className="truncate">{agent.name}'s window</span></span>
        <span className="flex min-w-0 flex-1 justify-center max-md:hidden">
          {page && <span className="flex h-7 min-w-0 max-w-[420px] items-center gap-2 rounded-full bg-card px-3.5 text-[13px] text-muted"><Lock size={12} className="shrink-0" aria-hidden /><span className="truncate">{page}</span></span>}
        </span>
        {me.role !== "guest" && up && (
          <button type="button" disabled={busy || (!!c.controller && !mine)} onClick={() => void control(!mine)} className={cx("btn h-[30px]! shrink-0 max-md:ml-auto max-md:h-9!", mine ? "btn-primary" : "btn-secondary")}><Hand size={16} aria-hidden />{mine ? "Hand back" : "Take over"}</button>
        )}
      </header>
      <div className={cx("relative w-full bg-black", mine && "ring-[3px] ring-inset ring-info")} style={{ aspectRatio: `${frame?.width ?? 1280} / ${frame?.height ?? 800}`, maxHeight: "min(700px, calc(100dvh - 300px))" }}>
        {block || !c.online || c.paused ? (
          <div className="absolute inset-0 grid place-items-center p-6 text-center text-[14px] text-white/75">
            <div className="flex max-w-sm flex-col items-center gap-3">
              {block?.starting && <Loader2 size={20} className="animate-spin" aria-hidden />}
              <p>{!c.online ? `${c.name} is offline.` : c.paused ? `${c.name} is paused at its device.` : block!.text}</p>
              {block?.start && me.role !== "guest" && <button type="button" disabled={busy} onClick={() => void run(() => startComputer(c.id))} className="btn btn-secondary">Start</button>}
            </div>
          </div>
        ) : (
          <LiveScreen computer={c} control={mine} noRing compact onFrame={(f) => setFrame((was) => (was && was.width === f.width && was.height === f.height && was.page?.url === f.page?.url ? was : f))} agentId={c.screens ? agent.id : undefined} />
        )}
        {point && up && !mine && c.transport === "frames" && <Pointer name={agent.name} at={point} />}
      </div>
      {error && <p role="alert" className="px-4 py-2 text-[13px] text-bad">{error}</p>}
    </section>
  );
}

/** It has no computer yet: one press gives it a window of its own, on a device that can. */
function NoComputer({ agent }: { agent: Agent }) {
  const devices = useDevices();
  const owner = useStore((s) => s.me?.role === "owner");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const able = (devices ?? []).filter((d) => d.online && d.capabilities?.window?.ok && (d.mine || d.shared));
  // the device its AI is on, when that one can
  const device = able.find((d) => d.id === agent.nodeId) ?? able[0];
  const give = async () => {
    setBusy(true); setError("");
    try {
      const c = await api<ComputerInfo>("POST", "/api/computers", { kind: "window", nodeId: device!.id, name: `${agent.name}'s window` });
      await api("PATCH", `/api/agents/${agent.id}`, { computerId: c.id });
      await Promise.all([useStore.getState().refreshAgents(), useStore.getState().refreshComputers()]);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  if (devices === null) return <div className="min-h-[200px]" />;
  return (
    <section className="flex w-full max-w-[440px] flex-col items-center gap-4 rounded-[12px] border border-line2 bg-panel px-8 py-10 text-center">
      <p className="text-[17px] font-semibold">{agent.name} has no window yet</p>
      {owner && device ? (
        <button type="button" disabled={busy} onClick={() => void give()} className="btn btn-primary">{busy ? "Making it…" : `Give it one on ${device.name}`}</button>
      ) : (
        <p className="text-[14px] text-muted">{owner ? "It needs a computer that's on, with Chrome or Edge." : "Ask an owner to give it one."}</p>
      )}
      {error && <p role="alert" className="text-[13px] text-bad">{error}</p>}
    </section>
  );
}

/**
 * Working together (#/c/<chat>/screen): you watch the agent work on a screen and steer it as it
 * goes. It's the same call as the call's page, so voice is on from the start and can be turned off.
 */
export function WorkPage({ who, name }: { who: CallWith; name: string }) {
  const now = useCallNow();
  const agent = useStore((s) => s.agents.find((a) => a.id === who.agentId));
  const computer = useStore((s) => s.computers.find((c) => c.id === agent?.computerId));
  const [typing, setTyping] = useState(false);
  const chat = { view: "chat" as const, channelId: who.channelId, threadId: null };
  useEffect(() => {
    if (!useLive.getState().call && cameThroughHistory()) location.replace(href(chat));
    else startCall(who);
  }, [who.agentId, who.channelId]);
  useEffect(() => {
    // Escape belongs to its computer while you're in control of it
    const on = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !(e.target as HTMLElement | null)?.closest?.("[data-screen]")) goBack(chat); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [who.channelId]);
  const mine = now?.call.agentId === who.agentId && now.call.channelId === who.channelId;
  if (!agent || !now || !mine) return <section aria-label={`Working with ${name}`} className="work-desk flex-1" />;
  const stop = () => { now.controls?.stopWork(); endCall(); goBack(chat); };
  const own = { key: "own" as const, label: `${agent.name}’s computer`, icon: <Monitor size={15} aria-hidden /> };
  return (
    <section aria-label={`Working with ${agent.name}`} className="type-app work-desk flex min-w-0 flex-1 flex-col items-center gap-5 overflow-y-auto px-3 pb-[max(1.125rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))] md:px-6">
      <WorkBar now={now} place="own" places={[own]} onPlace={() => {}} typing={typing} onTyping={setTyping} onStop={stop} className="shrink-0" />
      {(now.facts.micTrouble || now.facts.failed || now.facts.paused || now.state.error) && <CallTrouble agent={agent} state={now.state} facts={now.facts} onRetry={() => now.controls?.retry()} />}
      <div data-screen className="my-auto flex w-full justify-center">{computer && computer.kind !== "device" ? <OwnWindow key={computer.id} agent={agent} computer={computer} /> : <NoComputer agent={agent} />}</div>
      {typing && <CallTyping name={agent.name} onSend={(t) => now.controls?.type(t) ?? false} onClose={() => setTyping(false)} />}
      {now.ask && <AskPill ask={now.ask} onAnswered={() => now.controls?.answered()} className="shrink-0" />}
    </section>
  );
}
