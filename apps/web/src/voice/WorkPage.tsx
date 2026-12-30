import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Hand, Keyboard, Laptop, Loader2, Lock, Mic, MicOff, Monitor, MousePointer2, Square, Volume2, VolumeX } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useDevices } from "../devices.ts";
import { cameThroughHistory, goBack, href } from "../router.ts";
import { useStore, type ComputerInfo } from "../store.ts";
import { Ghost } from "../components/Ghost.tsx";
import { LiveScreen } from "../components/Screen.tsx";
import { AgentAvatar, Menu, cx } from "../components/ui.tsx";
import { startComputer } from "../views/ComputersParts.tsx";
import { useUnwatched } from "../seen.ts";
import { useControl } from "../computer/useControl.ts";
import { watchBlock } from "../views/computerState.ts";
import { AskPill } from "./ask.tsx";
import { barLook } from "./barLook.ts";
import { CallTrouble, CallTyping, useCallNow } from "./CallScreen.tsx";
import { endCall, startCall, useLive, type CallWith, type WorkPlace } from "./live.ts";
import { goToMac, leaveMac, liveBridge, macBridge, type BarLook, type LiveNow, type MacPlace } from "./macWork.ts";
import { startLive } from "./startLive.tsx";
import "./voice.css";

/** Its own computer, or (in the desktop app) the computer you're at. */
const OWN = (name: string): Place => ({ key: "own", label: `${name}’s computer`, icon: <Monitor size={15} aria-hidden /> });
const HERE = (): Place => ({ key: "mac", label: (window.wispDesktop?.platform ?? "darwin") === "darwin" ? "This Mac" : "This computer", icon: <Laptop size={15} aria-hidden /> });
export interface Place {
  key: WorkPlace;
  label: string;
  icon: ReactNode;
  /** why it can't be chosen here, in a few words */
  why?: string;
}
export const barPlaces = (name: string, mac: boolean, why?: string): Place[] => (mac ? [OWN(name), { ...HERE(), why }] : [OWN(name)]);

/**
 * The bar across the top while you work together: who, what was said, what it's doing, voice, typing
 * and Stop, and under them where it works. The Mac app draws the same bar over your screen
 * (apps/desktop/src/work-bar.html): change both together.
 */
export function WorkBar({ bar, place, places, onPlace, onMute, onQuiet, typing, onTyping, onStop, className }: {
  bar: BarLook;
  place: WorkPlace;
  places: Place[];
  onPlace(p: WorkPlace): void;
  onMute(): void;
  onQuiet(): void;
  typing: boolean;
  onTyping(on: boolean): void;
  onStop(): void;
  className?: string;
}) {
  const here = places.find((p) => p.key === place);
  const open = places.filter((p) => !p.why);
  const round = "call-btn call-well grid size-8 shrink-0 place-items-center rounded-full text-ink disabled:opacity-40 max-md:size-11";
  const pill = "flex h-8 shrink-0 items-center gap-[7px] whitespace-nowrap rounded-full border border-line2 px-3 text-[13px] font-medium";
  return (
    <section aria-label={`Working with ${bar.name}`} className={cx("flex w-full max-w-[580px] flex-col gap-2 rounded-[24px] border border-line2 bg-float px-3 py-2.5 text-ink shadow-float", className)}>
      <div className="flex min-h-11 items-center gap-1.5">
        <span className="mr-2 grid h-11 w-[52px] shrink-0 place-items-center"><Ghost look={bar.look} size={40} mood={bar.mood} talking={bar.talking} label="" seed={bar.handle} /></span>
        <div className="flex min-w-0 flex-1 flex-col justify-center" aria-live="polite">
          {bar.said && <p className="truncate text-[12px] leading-[17px] text-faint">“{bar.said}”</p>}
          <p className="truncate text-[15px] font-medium leading-[21px]">{bar.line}</p>
        </div>
        <button type="button" onClick={onMute} disabled={bar.offline || (!bar.ready && !bar.muted)} aria-pressed={bar.muted} aria-label={bar.muted ? "Unmute microphone" : "Mute microphone"} title={bar.muted ? "Unmute microphone" : "Mute microphone"} className={cx(round, bar.muted && "text-faint!")}>{bar.muted ? <MicOff size={16} strokeWidth={1.8} /> : <Mic size={16} strokeWidth={1.8} />}</button>
        <button type="button" onClick={onQuiet} disabled={bar.offline} aria-pressed={bar.quiet} aria-label={bar.quiet ? "Turn voice on" : "Turn voice off"} title={bar.quiet ? "Turn voice on" : "Turn voice off"} className={cx(round, bar.quiet && "text-faint!")}>{bar.quiet ? <VolumeX size={16} strokeWidth={1.8} /> : <Volume2 size={16} strokeWidth={1.8} />}</button>
        <button type="button" onClick={() => onTyping(!typing)} disabled={bar.offline || !bar.types} aria-expanded={typing} aria-label="Type instead" title="Type instead" className={cx(round, typing && "bg-ink! text-app!")}><Keyboard size={16} strokeWidth={1.8} /></button>
        <button type="button" onClick={onStop} aria-label={`Stop ${bar.name} and hang up`} title="Stop" className="call-btn ml-1 grid size-8 shrink-0 place-items-center rounded-full bg-[#d93a2e] text-white dark:bg-[#ff6b5e] dark:text-[#230805] max-md:size-11"><Square size={12} strokeWidth={2} fill="currentColor" /></button>
      </div>
      <div className={cx("flex min-h-[34px] flex-wrap items-center gap-2", places.length < 2 && "max-md:hidden")}>
        {here && open.length > 1 ? (
          <Menu
            items={open.map((p) => ({ label: p.label, icon: p.icon, checked: p.key === place, onSelect: () => onPlace(p.key) }))}
            trigger={(shown, toggle) => (
              <button type="button" onClick={toggle} aria-haspopup="menu" aria-expanded={shown} aria-label={`Working on ${here.label}. Change`} className={cx(pill, "pr-2.5", shown ? "bg-side-active text-ink" : "text-muted hover:text-ink")}>
                {here.icon}<span className="max-w-[180px] truncate">{here.label}</span><ChevronDown size={14} aria-hidden />
              </button>
            )}
          />
        ) : here ? <span className={cx(pill, "text-muted")}>{here.icon}<span className="max-w-[180px] truncate">{here.label}</span></span> : null}
        {places.filter((p) => p.why).map((p) => (
          <span key={p.key} className="flex min-w-0 items-center gap-2">
            <button type="button" aria-disabled="true" className={cx(pill, "cursor-default text-muted opacity-45")}>{p.icon}{p.label}</button>
            <span className="truncate text-[12.5px] leading-[17px] text-faint">{p.why}</span>
          </span>
        ))}
      </div>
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

/** Its computer, as a window: what it sees, live, and Take control. */
function OwnWindow({ agent, computer: c }: { agent: Agent; computer: ComputerInfo }) {
  const me = useStore((s) => s.me)!;
  const [frame, setFrame] = useState<{ width: number; height: number; page?: { url: string } } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // this agent's own screen on the shared computer: control of another one isn't control of this. The rules
  // for handing back are every view's (computer/control.ts)
  const control = useControl(c, agent.id);
  const { mine } = control;
  // nobody can see this window: nothing is streamed to it, so its computer can turn itself off
  const unseen = useUnwatched(mine);
  const onScreen = c.screens ? { agent: agent.id } : {};
  const block = watchBlock(c, undefined);
  const up = c.online && !c.paused && !block;
  const run = async (what: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await what(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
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
          <button type="button" disabled={control.busy || (!mine && !control.can)} onClick={() => void (mine ? control.handBack() : control.take())} className={cx("btn h-[30px]! shrink-0 max-md:ml-auto max-md:h-9!", mine ? "btn-primary" : "btn-secondary")}><Hand size={16} aria-hidden />{mine ? "Hand back" : "Take control"}</button>
        )}
      </header>
      <div className={cx("relative w-full bg-black", mine && "ring-2 ring-inset ring-ink")} style={{ aspectRatio: `${frame?.width ?? 1280} / ${frame?.height ?? 800}`, maxHeight: "min(700px, calc(100dvh - 300px))" }}>
        {block || !c.online || c.paused ? (
          <div className="absolute inset-0 grid place-items-center p-6 text-center text-[14px] text-white/75">
            <div className="flex max-w-sm flex-col items-center gap-3">
              {block?.starting && <Loader2 size={20} className="animate-spin" aria-hidden />}
              <p>{!c.online ? `${c.name} is offline.` : c.paused ? `${c.name} is off for agents.` : block!.text}</p>
              {block?.start && me.role !== "guest" && <button type="button" disabled={busy} onClick={() => void run(() => startComputer(c.id))} className="btn btn-secondary">Start</button>}
            </div>
          </div>
        ) : unseen ? null : (
          <LiveScreen computer={c} control={mine} noRing compact onActivity={control.used} onFrame={(f) => setFrame((was) => (was && was.width === f.width && was.height === f.height && was.page?.url === f.page?.url ? was : f))} agentId={onScreen.agent} />
        )}
        {point && up && !mine && c.transport === "frames" && <Pointer name={agent.name} at={point} />}
      </div>
      {(error || control.error) && <p role="alert" className="px-4 py-2 text-[13px] text-bad">{error || control.error}</p>}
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

/** While this Mac is shared with it: what it can do here, and Stop. */
function SharedPanel({ name, now, onStop }: { name: string; now: LiveNow; onStop(): void }) {
  const { mode, surface, paused } = now;
  const line = paused ? "Sharing is paused" : mode === "together" ? `${name} is working on this Mac`
    : surface.kind === "none" ? `${name} is with you on this Mac` : `${name} can see ${surface.kind === "display" ? "your screen" : surface.app}`;
  return (
    <section className="flex w-full max-w-[460px] flex-col items-center gap-4 rounded-[12px] border border-line2 bg-panel px-8 py-10 text-center" role="status">
      <p className="text-[17px] font-semibold">{line}</p>
      <button type="button" onClick={onStop} className="btn btn-secondary">Stop</button>
    </section>
  );
}

/** While it works on this Mac, or before it can: what's needed, or that it's under way. */
function MacPanel({ agent, mac, onGo, onStop }: { agent: Agent; mac: MacPlace; onGo(): void; onStop(): void }) {
  const [asked, setAsked] = useState(false);
  // System Settings is another app: once the switch there is on, this offers Start. The Mac app only
  // starts on a click made here, so it never begins by itself while you're still over there
  useEffect(() => {
    if (mac.state !== "access") return;
    const timer = setInterval(() => void macBridge()?.status().then((s) => { if (s?.accessibility) useLive.setState((l) => (l.mac.state === "access" ? { mac: { state: "ready" } } : {})); }, () => {}), 1500);
    return () => clearInterval(timer);
  }, [mac.state]);
  return (
    <section className="flex w-full max-w-[460px] flex-col items-center gap-4 rounded-[12px] border border-line2 bg-panel px-8 py-10 text-center" role="status">
      {mac.state === "access" ? (
        <>
          <p className="text-[17px] font-semibold">Let Bubble AI work in your apps</p>
          <p className="text-[14px] leading-5 text-muted">Turn on Bubble AI under Accessibility. You’ll still be asked about each app.</p>
          <button type="button" onClick={() => { setAsked(true); void macBridge()?.requestAccess(); }} className="btn btn-primary">{asked ? "Ask again" : "Open System Settings"}</button>
        </>
      ) : mac.state === "ready" ? (
        <>
          <p className="text-[17px] font-semibold">{agent.name} can work on this Mac now</p>
          <button type="button" onClick={onGo} className="btn btn-primary">Start</button>
        </>
      ) : mac.state === "problem" ? (
        <>
          <p className="text-[15px] leading-6">{mac.text}</p>
          <button type="button" onClick={onGo} className="btn btn-primary">Try again</button>
        </>
      ) : mac.state === "on" ? (
        <>
          <p className="text-[17px] font-semibold">{agent.name} is working on this Mac</p>
          <button type="button" onClick={onStop} className="btn btn-secondary">Stop</button>
        </>
      ) : (
        <p className="text-[15px] text-muted">Starting…</p>
      )}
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
  const place = useLive((l) => l.place);
  const mac = useLive((l) => l.mac);
  const sharing = useLive((l) => l.sharing);
  const live = liveBridge();
  /** why this computer can't share its screen, in the Mac app's words */
  const [why, setWhy] = useState<string>();
  // (null from a window the Mac app doesn't answer)
  useEffect(() => { void live?.status().then((s) => setWhy(s?.ok === false ? s.why : undefined), () => {}); }, []);
  const canMac = useStore((s) => s.me?.role !== "guest") && (!!live || !!macBridge());
  if (!agent || !now || !mine) return <section aria-label={`Working with ${name}`} className="work-desk flex-1" />;
  // what's shared with this agent here, unless it went off to its own computer
  const shared = sharing && sharing.agentId === who.agentId && sharing.channelId === who.channelId && sharing.mode !== "own" ? sharing : null;
  const at: WorkPlace = live ? (shared ? "mac" : "own") : place;
  const stop = () => { now.controls?.stopWork(); if (shared) void live?.stop(); endCall(); goBack(chat); };
  const goMac = () => void goToMac({ agentId: agent.id, agentName: agent.name, channelId: who.channelId });
  const pick = (p: WorkPlace) => {
    if (p === at) return;
    if (live) {
      // the Mac app's own picker comes up, and only what's chosen there is shared
      if (p === "mac") void startLive({ agent, channelId: who.channelId, mention: who.mention, voice: true });
      else void live.stop();
      return;
    }
    useLive.setState({ place: p });
    if (p === "mac") goMac(); else leaveMac();
  };
  return (
    <section aria-label={`Working with ${agent.name}`} className="type-app work-desk flex min-w-0 flex-1 flex-col items-center gap-5 overflow-y-auto px-3 pb-[max(1.125rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))] md:px-6">
      <WorkBar bar={barLook(now)} place={at} places={barPlaces(agent.name, canMac, why)} onPlace={pick} onMute={() => now.controls?.mute()} onQuiet={() => useLive.setState((l) => ({ quiet: !l.quiet }))} typing={typing} onTyping={setTyping} onStop={stop} className="shrink-0" />
      {(now.facts.micTrouble || now.facts.failed || now.facts.paused || now.state.error) && <CallTrouble agent={agent} state={now.state} facts={now.facts} onRetry={() => now.controls?.retry()} />}
      <div data-screen={at === "own" || undefined} className="my-auto flex w-full justify-center">
        {shared ? <SharedPanel name={agent.name} now={shared} onStop={stop} /> : at === "mac" ? <MacPanel agent={agent} mac={mac} onGo={goMac} onStop={stop} /> : computer && computer.kind !== "device" ? <OwnWindow key={computer.id} agent={agent} computer={computer} /> : <NoComputer agent={agent} />}
      </div>
      {typing && <CallTyping name={agent.name} onSend={(t, began) => now.controls?.type(t, began) ?? false} onClose={() => setTyping(false)} />}
      {now.ask && <AskPill ask={now.ask} onAnswered={() => now.controls?.answered()} className="shrink-0" />}
    </section>
  );
}
