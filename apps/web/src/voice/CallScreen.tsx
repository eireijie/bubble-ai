import { useEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { ArrowUp, AudioLines, Check, ChevronDown, Keyboard, LoaderCircle, Mic, MicOff, Minimize2, Monitor, PhoneOff, X } from "lucide-react";
import type { Agent } from "@bubble-ai/core";
import { heldBy } from "../agentPages.ts";
import { api, observeEvents } from "../api.ts";
import { useDevices } from "../devices.ts";
import { useStore } from "../store.ts";
import { cameThroughHistory, go, goBack, href } from "../router.ts";
import { Ghost } from "../components/Ghost.tsx";
import { cx } from "../components/ui.tsx";
import { VoiceCall, INITIAL_CALL, type CallState } from "./call.ts";
import { callFacts, type CallFacts } from "./facts.ts";
import { AskPill, answerAsk, askFrom, plainAsk } from "./ask.tsx";
import { leaveMac, macBridge } from "./macWork.ts";
import { barLook, loudness, lookOf, moodOf } from "./barLook.ts";
import { jobNote, jobText, type CallJob } from "./jobs.ts";
import { askAnsweredBy, askIsSpoken, endCall, startCall, useLive, type CallLine, type CallWith } from "./live.ts";
import { callPrefs, LANGUAGES, setCallPrefs, SPEEDS, speedLabel, useCallPrefs } from "./prefs.ts";
import { explainsItself, MIC_NEEDS_SECURE, NEEDS_KEY_BROWSER, NEEDS_KEY_DESKTOP, micAvailable } from "./engine.ts";
import { spokenAnswer } from "./text.ts";
import { VoiceRow } from "./VoiceRow.tsx";
import { createListener, createSpeaker, effectiveListen, inDesktopApp, listenPlan, type VoiceSettings, type VoiceSpeaker } from "./providers.ts";
import "./voice.css";

/** What to do about a blocked microphone, in the words of the place Bubble AI is running. */
export function micHelp(agentName: string, desktop = inDesktopApp()): string {
  const where = desktop
    ? "Allow it in System Settings → Privacy & Security → Microphone → Bubble AI, then try again."
    : "Allow it in your browser (the lock beside the address), then try again.";
  return `Bubble AI needs your microphone to hear you. ${where} ${agentName} will still answer in chat.`;
}

/** When no listening engine works, the card says what to set up instead of blaming the microphone. */
export const micCardText = (agentName: string, error: string) => (explainsItself(error) ? error : micHelp(agentName));

/** In the desktop app, ask the computer for the microphone, or open its Microphone settings when it was already refused. */
async function askForMicrophone() {
  const mic = window.wispDesktop?.microphone;
  if (!mic) return;
  try {
    const status = await mic.status();
    if (status === "not-determined") await mic.request();
    else if (status === "denied" || status === "restricted") await mic.openSettings();
  } catch { /* the call tries the microphone again either way */ }
}

/** Owns the call that is on: the microphone, the voice, and what they do. Shows nothing itself. */
export function CallHost() {
  const call = useLive((s) => s.call);
  const agent = useStore((s) => s.agents.find((a) => a.id === call?.agentId));
  // the agent was removed while you were talking to it
  useEffect(() => { if (call && !agent) endCall(); }, [call, agent]);
  return call && agent ? <><OneCall key={call.id} agent={agent} channelId={call.channelId} mention={call.mention} /><MacStrip key={`mac:${call.id}`} /></> : null;
}

/** While it works on this Mac: keeps the strip over the Mac's screen up to date, and does what's pressed there. */
function MacStrip() {
  const now = useCallNow();
  const on = useLive((l) => l.mac.state === "on");
  const spoken = useLive(askIsSpoken);
  const latest = useRef(now);
  latest.current = now;
  const ask = now?.ask;
  const show = now && on ? JSON.stringify({ bar: barLook(now), ask: ask ? { id: ask.id, summary: ask.summary, plain: plainAsk(ask), spoken } : null }) : "";
  useEffect(() => { if (show) macBridge()?.show(JSON.parse(show)); }, [show]);
  useEffect(() => macBridge()?.onCommand((c) => {
    const it = latest.current;
    if (!it) return;
    const chat = { view: "chat" as const, channelId: it.call.channelId, threadId: null };
    if (c.type === "mute") it.controls?.mute();
    else if (c.type === "say") it.controls?.type(String(c.text).slice(0, 4000));
    else if (c.type === "answer") {
      const a = it.ask;
      // only the question it was showing
      if (a?.id === c.id && plainAsk(a)) void answerAsk(a, c.yes === true).then(() => it.controls?.answered(), () => {});
    }
    else if (c.type === "own") { useLive.setState({ place: "own" }); go({ ...chat, call: true, screen: true }); }
    else if (c.type === "stop") { it.controls?.stopWork(); endCall(); go(chat); }
  }), []);
  // hanging up lets go of the Mac
  useEffect(() => leaveMac, []);
  return null;
}

function OneCall({ agent, channelId, mention }: { agent: Agent; channelId: string; mention: boolean }) {
  const [state, setState] = useState(INITIAL_CALL);
  const [attempt, setAttempt] = useState(0);
  const session = useRef<VoiceCall | null>(null);
  const voiceRef = useRef(agent.settings.voice);
  voiceRef.current = agent.settings.voice;
  const connected = useStore((s) => s.connected);
  const offline = agent.status === "offline";
  useEffect(() => {
    setState(INITIAL_CALL);
    // plain http (the phone apps on a home network) has no microphone at all: say so, even to an asleep agent
    if (offline) { if (!micAvailable()) setState({ ...INITIAL_CALL, error: MIC_NEEDS_SECURE, needsMic: true, phase: "error" }); return; }
    let disposed = false;
    const unsubscribe = observeEvents((e) => session.current?.event(e));
    void api<VoiceSettings>("GET", "/api/voice/settings").then(async (settings) => {
      if (disposed) return;
      useLive.setState({ speak: settings.speak });
      // what stops it hearing you, if anything: you can still type
      const deaf = micAvailable() ? listenPlan(settings).problem : MIC_NEEDS_SECURE;
      // the voice and speed are read at every reply, so changing them in the agent panel is heard right away
      let current: VoiceSpeaker | null = null;
      const speaker: VoiceSpeaker = {
        throughPage: settings.speak !== "device",
        speak(text, level) { current?.cancel(); current = createSpeaker(settings.speak, voiceRef.current, agent.handle, () => callPrefs().speed); return current.speak(text, level); },
        cancel() { current?.cancel(); },
        // fetched audio is shared across speakers, so a fresh one can warm it up
        prepare(text) { createSpeaker(settings.speak, voiceRef.current, agent.handle).prepare?.(text); },
      };
      const engine = effectiveListen(settings);
      const call = new VoiceCall({
        agentId: agent.id, channelId, cloudListening: engine === "openai",
        // a cloud voice plays through the page, so echo cancellation covers it and any sound over it is
        // the person; the computer's own voice doesn't, so there the call waits to hear the words
        cutOnVoice: engine === "native" && settings.speak !== "device",
        listener: (cb) => createListener(settings, cb, () => callPrefs().language),
        speaker,
        send: (body) => api("POST", `/api/channels/${channelId}/messages`, { body: mention ? `@${agent.handle} ${body}` : body, voice: true }),
        update: setState,
        messages: () => useStore.getState().messages[channelId] ?? [],
        thread: (rootId) => useStore.getState().threads[rootId] ?? [],
        refresh: async (threads) => {
          const { loadChannel, loadThread } = useStore.getState();
          await Promise.all([loadChannel(channelId), ...threads.map((root) => loadThread(channelId, root))]);
        },
        stopWork: (messageIds) => api("POST", "/api/voice/stop", { agentId: agent.id, channelId, messageIds: messageIds.slice(-50) }),
        answer: (text) => {
          const said = spokenAnswer(text);
          const id = askAnsweredBy(!!said);
          const ask = id ? useStore.getState().approvals[id] : undefined;
          if (!said || !ask || ask.status !== "pending" || !plainAsk(ask)) return false;
          // the question comes back if this didn't arrive, so it can be answered again
          void answerAsk(ask, said === "yes").catch((e) => setState((s) => ({ ...s, error: `Couldn't send your answer: ${(e as Error).message}` })));
          return true;
        },
      });
      session.current = call;
      if (deaf) call.cannotListen(deaf);
      else if (useStore.getState().connected) await call.start(); else call.disconnect();
    }).catch((e) => { if (!disposed) setState((s) => ({ ...s, error: e.message, phase: "error" })); });
    return () => { disposed = true; unsubscribe(); session.current?.stop(); session.current = null; };
  }, [agent.id, channelId, offline, attempt, mention]);
  useEffect(() => useLive.setState({ state }), [state]);
  useEffect(() => {
    const startedAt = state.startedAt;
    if (startedAt === null || offline) return;
    const tick = () => useLive.setState({ seconds: Math.floor((Date.now() - startedAt) / 1000) });
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [state.startedAt, offline]);
  useEffect(() => {
    if (!connected) session.current?.disconnect();
    else if (session.current && !session.current.state.ready) void session.current.start();
  }, [connected]);
  // the transcript: a new line each time the speaker changes, the newest line follows its caption
  const said = (who: CallLine["who"], text: string) => {
    if (!text.trim()) return;
    useLive.setState(({ lines }) => ({ lines: lines.at(-1)?.who === who ? [...lines.slice(0, -1), { who, text }] : [...lines, { who, text }] }));
  };
  useEffect(() => said("you", state.userCaption), [state.userCaption]);
  useEffect(() => said("agent", state.agentCaption), [state.agentCaption]);
  const needsMic = useRef(false);
  needsMic.current = state.needsMic;
  useEffect(() => {
    useLive.setState({ controls: {
      mute: () => void session.current?.mute(!session.current.state.muted),
      retry: () => void (async () => {
        if (needsMic.current) await askForMicrophone();
        if (session.current) await session.current.start(); else setAttempt((n) => n + 1);
      })(),
      type: (text) => session.current?.typed(text) ?? false,
      answered: () => session.current?.answered(),
      stopWork: () => session.current?.stopWorking(),
      voice: (next) => { voiceRef.current = next; session.current?.voiceChanged(); },
      sample: (text) => session.current?.sample(text) ?? (() => {}),
    } });
  }, []);
  return null;
}

/** The call that is on and how it looks now, for whatever shows it. */
export function useCallNow() {
  const live = useLive();
  const agent = useStore((s) => s.agents.find((a) => a.id === live.call?.agentId));
  const connected = useStore((s) => s.connected);
  const prefs = useCallPrefs();
  const ask = useStore((s) => (live.call ? askFrom(s.approvals, live.call.agentId, live.call.channelId, s.me?.role) : null));
  if (!live.call || !agent) return null;
  const state = live.state ?? INITIAL_CALL;
  return { call: live.call, agent, state, lines: live.lines, controls: live.controls, prefs, ask, facts: callFacts({ agent, state, connected, seconds: live.seconds, showActivity: prefs.showActivity }) };
}

/** Said beside the timer only when it isn't plain from the page: "Muted", "Calling…". */
const aside = (s: CallState, f: CallFacts) => (s.muted ? "Muted" : f.offline || f.phase === "connecting" || f.phase === "error" || f.paused || f.failed || f.micTrouble ? f.label : "");

function MuteIcon({ muted, size }: { muted: boolean; size: number }) {
  return muted ? <MicOff size={size} strokeWidth={1.7} /> : <Mic size={size} strokeWidth={1.7} />;
}

/** One round button of the call, with its word under it. */
export function CallButton({ icon, label, on, end, ...p }: { icon: ReactNode; label: string; on?: boolean; end?: boolean } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children">) {
  return (
    <button type="button" {...p} className="group flex w-[76px] flex-col items-center gap-2 text-[12px] font-medium text-muted outline-none disabled:opacity-40">
      <span className={cx("call-btn grid size-[60px] place-items-center rounded-full group-focus-visible:ring-2 group-focus-visible:ring-ink group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-app", end ? "bg-[#ff6b5e] text-[#230805] group-hover:bg-[#ff7d71]" : on ? "bg-ink text-app" : "call-well text-ink")}>{icon}</span>
      {label}
    </button>
  );
}

/** What went wrong with the microphone or the connection, and what to do. Null while all is well. */
export function CallTrouble({ agent, state, facts, onRetry }: { agent: Agent; state: CallState; facts: CallFacts; onRetry(): void }) {
  const { micTrouble, failed, paused } = facts;
  if (!micTrouble && !failed && !paused) return state.error ? <p role="alert" className="text-center text-[14px] leading-5 text-bad">{state.error}</p> : null;
  return (
    <div role="alert" className="flex max-w-[440px] flex-col items-center gap-3 text-center text-[14px] leading-5 text-muted">
      <p>{micTrouble ? micCardText(agent.name, state.error) : failed ? state.error || "Couldn't connect just yet." : "On hold. The reply will be in chat."}</p>
      <span className="flex gap-2">
        {state.error !== MIC_NEEDS_SECURE && <button type="button" onClick={onRetry} className="btn btn-primary">{paused ? "Resume" : "Try again"}</button>}
        {(failed || state.error === NEEDS_KEY_DESKTOP || state.error === NEEDS_KEY_BROWSER) && <a href="#/settings/voice" className="btn btn-secondary">Voice settings</a>}
      </span>
    </div>
  );
}

/** What it got done on this call, newest last. */
function Jobs({ jobs, className }: { jobs: CallJob[]; className?: string }) {
  const shown = jobs.slice(-3);
  if (!shown.length) return null;
  return (
    <ul aria-label="What it's doing" className={cx("w-full overflow-hidden rounded-[12px] bg-card text-[14px]", className)}>
      {shown.map((j) => (
        <li key={j.id} className="flex min-h-[46px] items-center gap-3 border-t border-line/70 px-4 first:border-t-0">
          {j.state === "now" ? <LoaderCircle size={17} className="shrink-0 animate-spin text-info motion-reduce:animate-none" aria-hidden /> : j.state === "done" ? <Check size={17} className="shrink-0 text-ok" aria-hidden /> : <X size={17} className="shrink-0 text-bad" aria-hidden />}
          <span className="min-w-0 shrink-0 max-w-[65%] truncate font-medium">{jobText(j)}</span>
          <span className="ml-auto min-w-0 truncate text-[13px] text-faint">{jobNote(j)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Words instead of your voice, into the same call. Stays open until you close it. */
export function CallTyping({ name, onSend, onClose }: { name: string; onSend(text: string): boolean; onClose(): void }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => box.current?.focus(), []);
  const send = (e: FormEvent) => { e.preventDefault(); if (onSend(text)) setText(""); };
  return (
    <form onSubmit={send} className="flex h-[46px] w-full max-w-[440px] items-center gap-2 rounded-full bg-card pl-4 pr-1.5">
      <input ref={box} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }} aria-label={`Message ${name}`} placeholder={`Message ${name}`} className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-faint" />
      <button type="submit" aria-label="Send" disabled={!text.trim()} className="grid size-[34px] shrink-0 place-items-center rounded-full bg-ink text-app disabled:opacity-30"><ArrowUp size={18} strokeWidth={2} /></button>
    </form>
  );
}

/** The bubble's size for this window: smaller on phones and in short windows. */
function useBubbleSize() {
  const pick = () => (window.innerHeight < 640 ? 112 : window.innerHeight < 760 || window.innerWidth < 768 ? 164 : 208);
  const [size, setSize] = useState(pick);
  useEffect(() => {
    const on = () => setSize(pick());
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return size;
}

/**
 * The call's page (#/c/<chat>/call): a phone call with an agent. Its bubble, what you both say as
 * it's said, and what it gets done meanwhile. Leaving the page keeps the call; End hangs up.
 */
export function CallPage({ who, name }: { who: CallWith; name: string }) {
  const now = useCallNow();
  const [open, setOpen] = useState<"type" | "voice" | null>(null);
  const speak = useLive((s) => s.speak);
  // whose voice it is to pick: the same people who can change the agent anywhere else
  const devices = useDevices(60_000);
  const guest = useStore((s) => s.me?.role === "guest");
  const mayPick = !!now && !guest && !heldBy(now.agent, devices?.find((d) => d.id === now.agent.nodeId));
  const size = useBubbleSize();
  const chat = { view: "chat" as const, channelId: who.channelId, threadId: null };
  const mine = now?.call.agentId === who.agentId && now.call.channelId === who.channelId;
  useEffect(() => {
    // Back or Forward onto a call that is over shows its chat; it never calls again by itself
    if (!useLive.getState().call && cameThroughHistory()) location.replace(href(chat));
    else startCall(who);
  }, [who.agentId, who.channelId]);
  const leave = () => goBack(chat);
  const end = () => { endCall(); leave(); };
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) goBack(chat); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [who.channelId]);
  if (!now || !mine) return <section aria-label={`Call with ${name}`} className="flex-1 bg-app" />;
  const { agent, state, facts, lines, controls, prefs, ask } = now;
  const trouble = facts.micTrouble || facts.failed || facts.paused || !!state.error;
  const small = [aside(state, facts), facts.timer].filter(Boolean).join(" · ");
  const quiet = facts.offline ? `${agent.name} is asleep` : trouble ? "" : facts.label;
  return (
    <section aria-label={`Call with ${agent.name}`} className="type-app flex min-w-0 flex-1 flex-col bg-app">
      <header className="grid shrink-0 grid-cols-[80px_1fr_80px] items-start px-4 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <button type="button" onClick={leave} aria-label="Go back and keep talking" className="call-well grid size-11 place-items-center rounded-full text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink md:invisible"><ChevronDown size={22} strokeWidth={1.75} aria-hidden /></button>
        <span className="flex min-w-0 flex-col items-center">
          <h1 className="max-w-full truncate text-[17px] font-semibold leading-6">{agent.name}</h1>
          <span className="h-5 text-[13px] leading-5 tabular-nums text-muted">{small}</span>
        </span>
        <span className="flex justify-end gap-1">
          <a href={href({ ...chat, call: true, screen: true })} aria-label={`Watch ${agent.name} work on a screen`} title={`Watch ${agent.name} work on a screen`} className="grid size-9 place-items-center rounded-full text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ink max-md:size-11"><Monitor size={18} strokeWidth={1.75} /></a>
          <button type="button" onClick={leave} aria-label="Go back and keep talking" title="Go back and keep talking" className="grid size-9 place-items-center rounded-full text-muted outline-none hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ink max-md:hidden"><Minimize2 size={18} strokeWidth={1.75} /></button>
        </span>
      </header>
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-6">
        <div className="my-auto flex w-full flex-col items-center gap-[26px] py-4">
          <div className="relative grid shrink-0 place-items-center" style={{ width: size * 1.56, height: size * 1.56, "--lvl": loudness(state).toFixed(2) } as CSSProperties}>
            <span aria-hidden className="call-ring absolute inset-0 rounded-full" />
            <span aria-hidden className="call-ring is-near absolute inset-[14%] rounded-full" />
            <span className="relative"><Ghost look={lookOf(agent)} size={size} mood={moodOf(facts)} talking={facts.phase === "speaking"} label="" seed={agent.handle} hero /></span>
          </div>
          {prefs.showTranscript && lines.length > 0 ? (
            <Transcript lines={lines} />
          ) : (
            <div aria-live="polite" className="flex w-full max-w-[640px] flex-col items-center gap-2.5 text-center">
              {state.userCaption && <p className="max-w-full text-balance text-[14px] leading-5 text-faint">“{state.userCaption}”</p>}
              {state.agentCaption ? <p className="line-clamp-4 text-balance text-[24px] font-semibold leading-[1.32] md:text-[28px]">{state.agentCaption}</p> : quiet && <p className="text-[20px] font-medium text-muted">{quiet}</p>}
            </div>
          )}
          <CallTrouble agent={agent} state={state} facts={facts} onRetry={() => controls?.retry()} />
          {prefs.showActivity && <Jobs jobs={state.jobs} className="max-w-[440px]" />}
        </div>
      </div>
      <footer className="flex shrink-0 flex-col items-center gap-5 px-4 pb-[max(2.25rem,calc(env(safe-area-inset-bottom)+1rem))] pt-3">
        {ask && <AskPill ask={ask} onAnswered={() => controls?.answered()} />}
        {open === "type" && <CallTyping name={agent.name} onSend={(t) => controls?.type(t) ?? false} onClose={() => setOpen(null)} />}
        {open === "voice" && speak && <VoiceRow agent={agent} engine={speak} onTry={(v) => controls?.voice(v)} onClose={() => setOpen(null)} />}
        <div role="group" aria-label="Call" className="flex justify-center gap-2 min-[380px]:gap-3 md:gap-5">
          <CallButton icon={<MuteIcon muted={state.muted} size={24} />} label={state.muted ? "Unmute" : "Mute"} on={state.muted} aria-pressed={state.muted} onClick={() => controls?.mute()} disabled={facts.offline || (!state.ready && !state.muted)} />
          <CallButton icon={<Keyboard size={24} strokeWidth={1.7} />} label="Type" on={open === "type"} aria-expanded={open === "type"} onClick={() => setOpen(open === "type" ? null : "type")} disabled={facts.offline || (!state.ready && !state.needsMic)} />
          {mayPick && <CallButton icon={<AudioLines size={24} strokeWidth={1.7} />} label="Voice" on={open === "voice"} aria-expanded={open === "voice"} onClick={() => setOpen(open === "voice" ? null : "voice")} disabled={facts.offline || !speak} />}
          <CallButton icon={<PhoneOff size={24} strokeWidth={1.8} />} label="End" end onClick={end} />
        </div>
      </footer>
    </section>
  );
}

/** Everything said so far ("Show transcript"), following the newest line. */
function Transcript({ lines }: { lines: CallLine[] }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = box.current; if (el) el.scrollTop = el.scrollHeight; }, [lines]);
  return (
    <div ref={box} aria-live="polite" className="flex max-h-[min(320px,40vh)] w-full max-w-[560px] flex-col gap-2 overflow-y-auto">
      {lines.map((l, i) => (
        <div key={i} className={cx("max-w-[80%] rounded-2xl px-[13px] py-[7px] text-[14px] leading-5", l.who === "you" ? "self-end bg-[var(--bubble-me)] text-[var(--bubble-me-ink)]" : "self-start bg-[var(--bubble-them)] text-ink")}>{l.text}</div>
      ))}
    </div>
  );
}

const BARS = [7, 13, 18, 11, 20, 14, 8];

/** The call while you're anywhere else in the app: who, how long, Mute and End. The rest of it goes back to the call. */
export function CallBar() {
  const now = useCallNow();
  if (!now) return null;
  const { call, agent, state, facts, controls } = now;
  const still = facts.offline || state.muted || !state.ready;
  const small = [aside(state, facts), facts.timer].filter(Boolean).join(" · ");
  return (
    <section aria-label={`On a call with ${agent.name}`} className="call-bar-in relative mx-auto flex h-14 w-full max-w-[440px] items-center gap-2.5 rounded-full border border-line2 bg-float pl-2 pr-1.5 shadow-float">
      <a href={href({ view: "chat", channelId: call.channelId, threadId: null, call: true })} aria-label={`Return to the call with ${agent.name}`} title="Return to the call" className="flex min-w-0 flex-1 items-center gap-2.5 rounded-full text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink">
        <Ghost look={lookOf(agent)} size={40} mood={moodOf(facts)} talking={facts.phase === "speaking"} label="" seed={agent.handle} />
        <span className="min-w-0 truncate text-[15px] font-semibold">{agent.name}</span>
        <span className="shrink-0 text-[14px] tabular-nums text-muted" role="status">{small}</span>
        <span className={cx("call-wave flex h-6 shrink-0 items-center gap-[3px]", still && "call-muted")} aria-hidden style={{ "--amp": (0.45 + loudness(state) * 0.55).toFixed(2) } as CSSProperties}>
          {BARS.map((h, i) => <span key={i} className="call-bar w-[3px] rounded-[2px]" style={{ height: h, animationDelay: `-${((i * 0.13) % 0.9).toFixed(2)}s` }} />)}
        </span>
      </a>
      <button type="button" onClick={() => controls?.mute()} aria-label={state.muted ? "Unmute" : "Mute"} aria-pressed={state.muted} title={state.muted ? "Unmute" : "Mute"} disabled={facts.offline || (!state.ready && !state.muted)} className={cx("call-btn grid size-11 shrink-0 place-items-center rounded-full disabled:opacity-40", state.muted ? "bg-ink text-app" : "call-well text-ink")}><MuteIcon muted={state.muted} size={19} /></button>
      <button type="button" onClick={endCall} aria-label="End call" title="End call" className="call-btn grid size-11 shrink-0 place-items-center rounded-full bg-[#ff6b5e] text-[#230805] hover:bg-[#ff7d71]"><PhoneOff size={19} strokeWidth={1.8} /></button>
    </section>
  );
}

/**
 * How calls sound and what they show, for this person on this device: speed, language, the
 * "what it's doing" line and the transcript. Lives in the agent panel › More (the voice itself is
 * picked under Look and voice); a change is heard on the very next reply of a call that is on.
 */
export function CallOptions() {
  const prefs = useCallPrefs();
  const speedPct = ((prefs.speed - SPEEDS[0]) / (SPEEDS[SPEEDS.length - 1] - SPEEDS[0])) * 100;
  const check = "size-4 accent-[var(--wisp)]";
  return (
    <div className="flex flex-col gap-3 text-[14px]" role="group" aria-label="Calls">
      <label className="flex items-center gap-3">
        <span className="w-[52px] shrink-0">Speed</span>
        <input type="range" min={0} max={SPEEDS.length - 1} step={1} value={Math.max(0, SPEEDS.indexOf(prefs.speed))} onChange={(e) => setCallPrefs({ speed: SPEEDS[Number(e.target.value)] })} aria-label="Speed" className="call-range min-w-0 flex-1" style={{ "--pct": `${speedPct}%` } as CSSProperties} />
        <span className="w-10 shrink-0 text-right text-[13px] tabular-nums text-muted">{speedLabel(prefs.speed)}</span>
      </label>
      <label className="flex items-center justify-between gap-3">
        <span>Language</span>
        <span className="relative">
          <select aria-label="Language" value={prefs.language} onChange={(e) => setCallPrefs({ language: e.target.value })} className="h-[30px] appearance-none rounded-[10px] border border-line2 bg-transparent pl-3 pr-7 text-[13px] text-ink">
            {LANGUAGES.map(([tag, name]) => <option key={tag} value={tag}>{name}</option>)}
          </select>
          <ChevronDown size={12} className="pointer-events-none absolute right-2.5 top-[9px] text-muted" aria-hidden />
        </span>
      </label>
      <label className="flex items-center justify-between gap-3">
        <span>Show what it's doing</span>
        <input type="checkbox" checked={prefs.showActivity} onChange={() => setCallPrefs({ showActivity: !prefs.showActivity })} className={check} />
      </label>
      <label className="flex items-center justify-between gap-3">
        <span>Show transcript</span>
        <input type="checkbox" checked={prefs.showTranscript} onChange={() => setCallPrefs({ showTranscript: !prefs.showTranscript })} className={check} />
      </label>
    </div>
  );
}
