import { create } from "zustand";
import type { CallState } from "./call.ts";
import type { MacPlace } from "./macWork.ts";
import type { AgentSettings } from "@bubble-ai/core";
import type { VoiceSettings } from "./providers.ts";

/** One line said on the call, for the transcript and the record left in the chat. */
export interface CallLine { who: "you" | "agent"; text: string }
/** What stays in the chat when a call ends. */
export interface CallRecord { agentId: string; seconds: number; lines: CallLine[]; endedAt: number }
/** Where it works while you watch: a computer of its own, or (in the Mac app) the Mac you're at. */
export type WorkPlace = "own" | "mac";

/** Who the call is with, and in which chat what's said lands. `mention`: a team's chat, where the agent is addressed by its handle. */
export interface CallWith { agentId: string; channelId: string; mention: boolean }
export interface CallControls {
  mute(): void;
  retry(): void;
  type(text: string): boolean;
  /** you answered its question with a button */
  answered(): void;
  /** stop what it's doing; the call goes on */
  stopWork(): void;
  /** it talks in this voice from now on, and lets you hear it */
  voice(next: AgentSettings["voice"]): void;
  /** a voice sample is playing in the app, so the call doesn't take it for you; call what it returns when it ends */
  sample(text: string): () => void;
}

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
  /** what makes its voice on this call; null until that's known */
  speak: VoiceSettings["speak"] | null;
  /** the question on screen now: when it was asked, and since when it's been showing. `plain`: a yes or no is a whole answer */
  ask: { id: string; askedAt: number; plain: boolean; shownAt: number } | null;
  /** questions you said something else after: only their buttons answer them now */
  talkedPast: string[];
  place: WorkPlace;
  mac: MacPlace;
  /** the last finished call, shown in its chat until it's hidden */
  record: (CallRecord & { channelId: string }) | null;
}
export const useLive = create<Live>(() => ({ call: null, state: null, seconds: 0, lines: [], controls: null, speak: null, ask: null, talkedPast: [], place: "own", mac: { state: "off" }, record: null }));

const NONE = { call: null, state: null, seconds: 0, lines: [], controls: null, speak: null, ask: null, talkedPast: [], place: "own" as const };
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

/** A question has to have been on screen this long before a "yes" can be meant for it. */
const READ_MS = 1200;

/** The question came on screen, or left it. */
export const showAsk = (id: string, askedAt: string, plain: boolean) => useLive.setState((s) => ({ ask: { id, askedAt: Date.parse(askedAt), plain, shownAt: Date.now() }, talkedPast: s.talkedPast }));
export const hideAsk = (id: string) => useLive.setState((s) => (s.ask?.id === id ? { ask: null } : {}));

/**
 * Can the question on screen still be answered out loud? Only while it's listening, and only one
 * asked during this call with nothing else said since: a "yes" must never reach a question you may
 * have forgotten. Its buttons always work.
 */
export function askIsSpoken({ ask, state, talkedPast }: Pick<Live, "ask" | "state" | "talkedPast">): boolean {
  if (!ask?.plain || !state?.ready || state.muted || state.startedAt === null || talkedPast.includes(ask.id)) return false;
  // the hub's clock can be a little behind this one
  return ask.askedAt >= state.startedAt - 5000;
}

/** You said something. The question's id when it was a yes or no to it; anything else you say leaves it to its buttons. */
export function askAnsweredBy(isAnswer: boolean): string | null {
  const live = useLive.getState();
  if (!live.ask) return null;
  if (!isAnswer) {
    if (!live.talkedPast.includes(live.ask.id)) useLive.setState({ talkedPast: [...live.talkedPast, live.ask.id] });
    return null;
  }
  return askIsSpoken(live) && Date.now() - live.ask.shownAt >= READ_MS ? live.ask.id : null;
}
