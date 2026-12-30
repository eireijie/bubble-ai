/** The call with an agent, from beside its computer: in the main window, which holds it, or another window of the app, which asks the main one. */
import { callWords, useCompanionSignal } from "../companion.ts";
import { endCall, useLive } from "../voice/live.ts";

export interface CallHere {
  on: boolean;
  /** what went wrong with it, in the call's own words */
  problem: string | null;
  muted: boolean;
  mute(): void;
  end(): void;
}

/** `apart`: this window isn't the main one. */
export function useCallWith(agentId: string | undefined, apart: boolean): CallHere {
  const signal = useCompanionSignal();
  const call = useLive((l) => l.call);
  const state = useLive((l) => l.state);
  if (apart) {
    const companion = window.wispDesktop?.companion;
    const there = agentId && signal?.call?.agentId === agentId ? signal.call : null;
    return { on: !!there, problem: there?.phase === "error" ? callWords(there) : null, muted: !!there?.muted, mute: () => companion?.command("mute"), end: () => companion?.command("end") };
  }
  const on = !!agentId && call?.agentId === agentId;
  return { on, problem: on && state?.phase === "error" ? state.error || "Call problem" : null, muted: on && !!state?.muted, mute: () => useLive.getState().controls?.mute(), end: endCall };
}
