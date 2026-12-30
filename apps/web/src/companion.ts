/*
 * The page's side of what's going on: the main window says how the call stands, so the floating bubble and the small
 * chats can show it and mute or end it, and they hear what's going on on this computer.
 */
import { useEffect, useState } from "react";
import type { CompanionCall, CompanionSignal } from "./desktop.ts";
import type { CallPhase, CallState } from "./voice/call.ts";
import { endCall, useLive } from "./voice/live.ts";
import { href, parseRoute } from "./router.ts";

/** how often the call is said at most (ms) */
export const REPORT_EVERY = 100;

/** what it's saying or doing, or what's wrong, in one line */
const lineOf = (s: CallState) => (s.error || (s.phase === "speaking" ? s.agentCaption : s.phase === "working" ? s.activity : "")).replace(/\s+/g, " ").trim().slice(0, 200);

/** The call as the app is told it, or null when there's none. Levels step by 0.05, so a steady voice says nothing new. */
export function callReport({ call, state }: Pick<ReturnType<typeof useLive.getState>, "call" | "state">): CompanionCall | null {
  if (!call) return null;
  const level = !state || state.muted || !state.ready ? 0 : Math.min(1, Math.max(0, state.micLevel, state.speechLevel));
  return {
    agentId: call.agentId,
    channelId: call.channelId,
    phase: state?.phase ?? "connecting",
    level: Math.round(level * 20) / 20,
    line: state ? lineOf(state) : "",
    muted: state?.muted ?? false,
    startedAt: state?.startedAt ?? null,
  };
}

const PHASE_WORDS: Record<CallPhase, string> = { connecting: "Connecting", muted: "Muted", listening: "Listening", hearing: "Listening", thinking: "Thinking", working: "Working", speaking: "Speaking", error: "Call problem" };
/** The small chat's line about a call: what it's saying or doing now, else what the call is doing. */
export const callWords = (call: Pick<CompanionCall, "line" | "phase">) => call.line || PHASE_WORDS[call.phase];

/** What's going on that only the app knows: asked once, then heard as it changes. Null outside the desktop app. */
export function useCompanionSignal(): CompanionSignal | null {
  const [signal, setSignal] = useState<CompanionSignal | null>(null);
  useEffect(() => {
    const companion = window.wispDesktop?.companion;
    if (!companion) return;
    let live = true;
    let heard = false;
    const off = companion.onSignal((next) => {
      heard = true;
      if (live) setSignal(next);
    });
    // a change that came while the first answer was on its way is the newer one
    companion.state().then((first) => live && !heard && setSignal(first), () => {});
    return () => {
      live = false;
      off();
    };
  }, []);
  return signal;
}

/**
 * In the main window's page, which holds the call: says how it stands (at most every 100 ms, only when something
 * changed, null when it ends) and does the mute and end the bubble and the small chats ask for.
 */
export function useCompanionCall(on: boolean) {
  useEffect(() => {
    const companion = typeof window !== "undefined" ? window.wispDesktop?.companion : undefined;
    if (!on || !companion) return;
    let said: string | undefined;
    let saidAt = -Infinity;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const say = () => {
      waiting = undefined;
      const call = callReport(useLive.getState());
      const key = JSON.stringify(call);
      if (key === said) return;
      said = key;
      saidAt = Date.now();
      companion.call(call);
    };
    const changed = () => {
      if (waiting !== undefined) return;
      const wait = saidAt + REPORT_EVERY - Date.now();
      if (wait <= 0) say();
      else waiting = setTimeout(say, wait);
    };
    const off = useLive.subscribe(changed);
    // what the app last heard may be from before a reload
    say();
    const offCommand = companion.onCommand((type) => {
      const { call, controls } = useLive.getState();
      if (!call) return;
      if (type === "mute") return void controls?.mute();
      endCall();
      // the call's own page has nothing to show once it's over: back to its chat
      const at = parseRoute(location.hash);
      if (at.view === "chat" && at.call && at.channelId === call.channelId) location.replace(href({ view: "chat", channelId: call.channelId, threadId: null }));
    });
    return () => {
      off();
      offCommand();
      clearTimeout(waiting);
      if (said !== "null") companion.call(null);
    };
  }, [on]);
}
