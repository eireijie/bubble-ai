import { create } from "zustand";
import type { CallState } from "./call.ts";
import type { LiveNow, MacPlace } from "./macWork.ts";
import type { AgentSettings } from "@bubble-ai/core";
import type { VoiceEngine } from "./providers.ts";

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
  /** `began`: when they began to write it */
  type(text: string, began?: number): boolean;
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
  speak: VoiceEngine | null;
  /** the question on screen now: when it was asked, and since when it can be seen (null: not now). `plain`: a yes or no is a whole answer, and this call is what it's about */
  ask: { id: string; askedAt: number; plain: boolean; shownAt: number | null } | null;
  /** questions you said something else after: only their buttons answer them now */
  talkedPast: string[];
  /** the question it read out last: when it began to, once all of it was heard */
  read: { id: string; at: number | null } | null;
  /** it has said something else since, which is what a "yes" would be for */
  movedOn: boolean;
  /** when it came back from that to a question of its own */
  backAt: number;
  /** the question whose "yes" was too soft to be sure of */
  missed: string | null;
  /** messages this call sent: what's asked in a thread under one of them is this call's too */
  roots: string[];
  place: WorkPlace;
  mac: MacPlace;
  /** this Mac's screen shared with an agent, as the Mac app says (only the main window hears it) */
  sharing: LiveNow | null;
  /** its voice is off on this call: what it says shows as captions only */
  quiet: boolean;
  /** the last finished call, shown in its chat until it's hidden */
  record: (CallRecord & { channelId: string }) | null;
}
const NONE = { call: null, state: null, seconds: 0, lines: [], controls: null, speak: null, ask: null, talkedPast: [], read: null, movedOn: false, backAt: 0, missed: null, roots: [], place: "own" as const, quiet: false };
export const useLive = create<Live>(() => ({ ...NONE, mac: { state: "off" }, sharing: null, record: null }));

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

/** The question came on screen, or left it. `seen`: it's in a window that can be seen. */
export const showAsk = (id: string, askedAt: string, plain: boolean, seen = true) => useLive.setState({ ask: { id, askedAt: Date.parse(askedAt), plain, shownAt: seen ? Date.now() : null } });
export const hideAsk = (id: string) => useLive.setState((s) => (s.ask?.id === id ? { ask: null } : {}));

/** This call sent a message. */
export const sentOnCall = (messageId: string) => useLive.setState((s) => ({ roots: [...s.roots, messageId] }));
/** Is what's asked there about this call: in the chat itself, or in a thread under something this call sent? What another job of the agent's asks is never read out here. */
export const ofThisCall = (threadId: string | null | undefined, { roots }: Pick<Live, "roots">) => !threadId || roots.includes(threadId);

/**
 * The agent says this on the call now: a question that waits for a yes, by its id, or null for anything
 * else. A "yes" is for what was said last. `from`: all of the question was heard, and this is when it began.
 */
export function saidAloud(question: string | null, from: number | null = null) {
  if (!question) return useLive.setState({ movedOn: true });
  useLive.setState((s) => ({ movedOn: false, ...(s.movedOn ? { backAt: from ?? Date.now() } : {}), read: { id: question, at: from }, talkedPast: s.talkedPast.filter((id) => id !== question) }));
}

/** You said something else than an answer to these: only their buttons answer them now. */
export const talkPast = (ids: (string | undefined)[]) => useLive.setState((s) => ({ talkedPast: [...new Set([...s.talkedPast, ...ids.filter((id) => id !== undefined)])] }));

/** Since when they know of the question on screen, by seeing or hearing it, with nothing else said to them after. */
const knownSince = ({ ask, read, backAt }: Pick<Live, "ask" | "read" | "backAt">) => Math.max(backAt, Math.min(ask?.shownAt ?? Infinity, (read && read.id === ask?.id && read.at) || Infinity));

/**
 * Can this question, the one on screen, still be answered out loud? Only while it's listening, and only
 * one asked during this call with nothing else said since, by you or by the agent: a "yes" must never
 * reach a question you may have forgotten, or weren't the last to be asked. Its buttons always work.
 */
export function askIsSpoken(live: Pick<Live, "ask" | "state" | "talkedPast" | "read" | "movedOn" | "backAt">, id = live.ask?.id): boolean {
  const { ask, state, talkedPast, movedOn } = live;
  if (!ask?.plain || ask.id !== id || movedOn || !state?.ready || state.muted || state.startedAt === null || talkedPast.includes(ask.id) || knownSince(live) === Infinity) return false;
  // the hub's clock can be a little behind this one
  return ask.askedAt >= state.startedAt - 5000;
}

/**
 * You said something, from `began` on. The question's id when it was a yes or no to it, begun once you could
 * know of it; anything else you say leaves it to its buttons.
 */
export function askAnsweredBy(isAnswer: boolean, began = Date.now()): string | null {
  const live = useLive.getState();
  if (isAnswer && live.ask && askIsSpoken(live) && began - knownSince(live) >= READ_MS) return live.ask.id;
  if (!isAnswer || live.movedOn) { talkPast([live.ask?.id, live.read?.id]); useLive.setState({ movedOn: false }); }
  return null;
}
