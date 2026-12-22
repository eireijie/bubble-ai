import { create } from "zustand";
import type { CallState } from "./call.ts";

/** One line said on the call, for the transcript and the record left in the chat. */
export interface CallLine { who: "you" | "agent"; text: string }
/** What stays in the chat when a call ends. */
export interface CallRecord { agentId: string; seconds: number; lines: CallLine[]; endedAt: number }
/** Who the call is with, and in which chat what's said lands. `mention`: a team's chat, where the agent is addressed by its handle. */
export interface CallWith { agentId: string; channelId: string; mention: boolean }
export interface CallControls { mute(): void; retry(): void; type(text: string): boolean }

/**
 * The one call this window has. It belongs to the app, not to a page: CallHost owns the microphone
 * and the voice, the call's page and the small bar show it, and it goes on while you look around.
 */
interface Live {
  call: (CallWith & { id: number }) | null;
  /** null until its first news */
  state: CallState | null;
  seconds: number;
  lines: CallLine[];
  controls: CallControls | null;
  /** the last finished call, shown in its chat until it's hidden */
  record: (CallRecord & { channelId: string }) | null;
}
export const useLive = create<Live>(() => ({ call: null, state: null, seconds: 0, lines: [], controls: null, record: null }));

const NONE = { call: null, state: null, seconds: 0, lines: [], controls: null };
let lastId = 0;

/** Start a call. One at a time: a call with someone else ends first and leaves its record. */
export function startCall(who: CallWith) {
  const on = useLive.getState().call;
  if (on && on.agentId === who.agentId && on.channelId === who.channelId) return;
  if (on) endCall();
  useLive.setState({ ...NONE, call: { ...who, id: ++lastId }, record: null });
}

/** Hang up. What was said stays in the chat as a record; a call that never began leaves nothing. */
export function endCall() {
  const { call, state, seconds, lines } = useLive.getState();
  if (!call) return;
  const happened = !!state?.startedAt || lines.length > 0;
  useLive.setState({ ...NONE, ...(happened ? { record: { agentId: call.agentId, channelId: call.channelId, seconds, lines, endedAt: Date.now() } } : {}) });
}
