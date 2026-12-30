import type { Agent } from "@bubble-ai/core";
import { defaultAppearance } from "@bubble-ai/core/src/appearance.ts";
import type { CallState } from "./call.ts";
import type { CallFacts } from "./facts.ts";
import type { BarLook } from "./macWork.ts";

export const lookOf = (agent: Agent) => agent.settings.appearance ?? defaultAppearance(agent.handle);
export const moodOf = (f: CallFacts) => (f.offline ? ("asleep" as const) : f.phase === "working" || f.phase === "thinking" ? ("working" as const) : ("awake" as const));
/** How loud whoever is talking is right now, 0 to 1. */
export const loudness = (s: CallState) => (s.muted || !s.ready ? 0 : Math.max(0, Math.min(1, s.speaking ? s.speechLevel : s.micLevel)));

/** The call as the strip shows it. Plain values, so the strip over your Mac can be sent them. */
export function barLook(now: { agent: Agent; state: CallState; facts: CallFacts; quiet?: boolean }): BarLook {
  const { agent, state, facts } = now;
  return {
    name: agent.name, handle: agent.handle, look: lookOf(agent), mood: moodOf(facts), talking: facts.phase === "speaking",
    said: state.userCaption, line: state.agentCaption || (facts.offline ? `${agent.name} is asleep` : state.muted ? "Voice is off" : facts.label),
    muted: state.muted, ready: state.ready, types: state.ready || state.needsMic, offline: facts.offline, level: Math.round(loudness(state) * 100) / 100,
    voice: true, quiet: !!now.quiet,
  };
}
