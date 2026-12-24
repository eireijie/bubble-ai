import type { Message } from "@bubble-ai/core";
import { messageTaps, runTaps, useStore } from "../store.ts";
import { motionReduced } from "../theme.ts";
import { chatState, seqLookAt, doingAt, forgetDoing, land, note, sendAgain, step, type Seq, type Signals } from "./bubbleSequence.ts";
import { STUCK_AFTER, workState, type BubbleState } from "./bubbleWork.ts";

/*
 * Which step each agent's bubbles are on, per chat (2026-11-30). One sequence per agent in a chat
 * ("agentId|channelId"): every bubble of that agent in that chat (its sidebar row or pin, the chat
 * header, the small avatar under your message) shows the same step. Driven by what really happens:
 * you send (the composer says so, or your message arrives from another device), its run starts and
 * writes (the store's live runs and the agent's busy status), and its reply lands (a message from it).
 * bubbleLoop.ts calls `tick` every frame while any sequence is going; React reads `chatWork`.
 */

const seqs = new Map<string, Seq>();
const seenRuns = new Set<string>();
const listeners = new Set<() => void>();
let wake: () => void = () => {};
let hooked = false;
let version = 0;

export const seqKey = (agentId: string, channelId: string) => `${agentId}|${channelId}`;
const now = () => performance.now() / 1000;

function changed() {
  version++;
  for (const l of listeners) l();
}

/** The loop's way to be woken when a sequence starts. */
export function onSequence(fn: () => void) {
  wake = fn;
}

function put(key: string, next: Seq | null) {
  const before = seqs.get(key) ?? null;
  if (next) seqs.set(key, next);
  else seqs.delete(key);
  if (chatState(before) !== chatState(next) || !before !== !next) changed();
  if (next && !before) wake();
}

/** Hooks into the store once: messages landing and runs starting. */
export function hookDirector() {
  if (hooked || typeof window === "undefined") return;
  hooked = true;
  messageTaps.add(heard);
  runTaps.add((e) => {
    note(e.runId, e.event, now());
    if (seenRuns.has(e.runId)) return;
    seenRuns.add(e.runId);
    if (seenRuns.size > 500) seenRuns.delete(seenRuns.values().next().value!);
    if (motionReduced()) return startQuiet(seqKey(e.agentId, e.channelId));
    const key = seqKey(e.agentId, e.channelId);
    const s = seqs.get(key) ?? null;
    // a run starting is work, whoever asked for it: a team's lead, a hand-off, another device
    if (!s || s.kind !== "work" || chatState(s) === null) put(key, sendAgain(s, now()));
  });
}

/** Reduced motion: no sequence, but the chat still learns that it's working (the still three-dot mark). */
function startQuiet(key: string) {
  const s = seqs.get(key);
  if (s) return;
  put(key, { ...sendAgain(null, now()), phase: "work" });
}

function heard(m: Message) {
  const state = useStore.getState();
  const t = now();
  if (m.author.kind === "agent") {
    const key = seqKey(m.author.id, m.channelId);
    const s = seqs.get(key) ?? null;
    // a reply in the chat you're looking at needs no hop of its own; one elsewhere (or unseen) does
    const away = state.activeChannel !== m.channelId || (typeof document !== "undefined" && document.hidden);
    if (s || away) {
      const next = land(s, t);
      if (next.kind === "incoming" && motionReduced()) return put(key, null);
      if (next !== s) put(key, next);
    }
    return;
  }
  // your own message, sent from here or another device, in a chat with one agent
  if (m.author.kind !== "user" || m.author.id !== state.me?.user.id) return;
  const ch = state.channels.find((c) => c.id === m.channelId);
  if (ch?.kind !== "dm") return;
  const agentId = ch.name.split(":").pop()!;
  sent(agentId, m.channelId);
}

/** You sent `agentId` a message here: its bubbles turn to you and get to work. */
export function sent(agentId: string, channelId: string) {
  hookDirector();
  const agent = useStore.getState().agents.find((a) => a.id === agentId);
  // nobody's there to answer: no show
  if (agent?.status === "offline") return;
  const key = seqKey(agentId, channelId);
  if (motionReduced()) return startQuiet(key);
  const s = seqs.get(key) ?? null;
  const next = sendAgain(s, now());
  if (next !== s) put(key, next);
}

/**
 * What an agent (its id or handle) is doing at `t`, from its live runs and their events: one answer for every bubble of it,
 * in a chat or not. With several runs, the one heard from last. null: nothing to say (not working, or nobody we know).
 */
export function agentState(who: string, t: number): BubbleState | null {
  if (!who) return null;
  const s = useStore.getState();
  const agent = s.agents.find((a) => a.id === who || a.handle === who);
  if (!agent) return null;
  let run: (typeof s.live)[string] | null = null;
  let heardOf: ReturnType<typeof doingAt> = null;
  for (const r of Object.values(s.live)) {
    if (r.agentId !== agent.id) continue;
    const d = doingAt(r.runId, t);
    if (!run || (d?.at ?? -1) >= (heardOf?.at ?? -1)) [run, heardOf] = [r, d];
  }
  // busy with nothing heard yet: thinking
  if (!run) return agent.status === "busy" ? "thinking" : null;
  if (heardOf && t - heardOf.at >= STUCK_AFTER) return "drowsy";
  return workState(heardOf ? heardOf.tool : (run.last?.name ?? null), heardOf ? heardOf.writing : !!run.text);
}

/** The look a bubble is to show at `t`: its chat's sequence's, else (working) what its agent is doing, else what it was given. */
export function stateToShow(o: { seq: string | null; who?: string; working: boolean; work?: BubbleState }, t: number): BubbleState {
  const seq = seqFor(o.seq);
  if (seq) return seqLookAt(seq, t).state ?? "idle";
  return o.working ? (agentState(o.who ?? "", t) ?? o.work ?? "working") : "idle";
}

/** What's really going on for each sequence: a run going (or the agent busy), and writing its reply. */
function signals(t: number): Map<string, Signals> {
  const s = useStore.getState();
  const out = new Map<string, Signals>();
  for (const r of Object.values(s.live)) {
    const key = seqKey(r.agentId, r.channelId);
    const had = out.get(key);
    // a run going here, and a count of what it has done, to tell a run that sits still
    out.set(key, { working: true, streaming: !!had?.streaming || !!r.text, tool: r.last?.name ?? null, progress: `${r.tools.length}|${r.text.length > 0 ? 1 : 0}|${r.last?.name ?? ""}` });
  }
  // a run that hasn't said anything yet isn't in the store; the agent's status shows it's on it
  for (const key of seqs.keys()) {
    if (out.has(key)) continue;
    const agentId = key.slice(0, key.indexOf("|"));
    const busy = s.agents.find((a) => a.id === agentId)?.status === "busy";
    out.set(key, { working: busy, streaming: false, tool: null, progress: "busy" });
  }
  // what it is doing is the agent's, not the chat's
  for (const [key, sig] of out) sig.state = agentState(key.slice(0, key.indexOf("|")), t);
  return out;
}

/** Move every sequence on to now. Returns whether any is still going. */
export function tick(t = now()): boolean {
  if (!seqs.size) return false;
  const sig = signals(t);
  for (const [key, s] of [...seqs]) {
    const next = step(s, t, sig.get(key) ?? { working: false, streaming: false });
    if (next !== s) put(key, next);
  }
  return seqs.size > 0;
}

/** The sequence for an agent in a chat, if one is going. */
export const seqFor = (key: string | null): Seq | null => (key ? (seqs.get(key) ?? null) : null);
export const anySequence = () => seqs.size > 0;

/** Agents working in a chat right now, for the small avatars under your message. */
export interface ChatWork {
  agentId: string;
  state: "working";
}
let workCache: { version: number; channelId: string; list: ChatWork[] } | null = null;
const NONE: ChatWork[] = [];
export function chatWork(channelId: string): ChatWork[] {
  if (workCache && workCache.version === version && workCache.channelId === channelId) return workCache.list;
  const list: ChatWork[] = [];
  for (const [key, s] of seqs) {
    const at = key.indexOf("|");
    if (key.slice(at + 1) !== channelId) continue;
    const st = chatState(s);
    if (st) list.push({ agentId: key.slice(0, at), state: st });
  }
  const same = workCache?.channelId === channelId && workCache.list.length === list.length && workCache.list.every((w, i) => w.agentId === list[i].agentId && w.state === list[i].state);
  workCache = { version, channelId, list: same ? workCache!.list : list.length ? list : NONE };
  return workCache.list;
}
export function subscribeWork(fn: () => void) {
  hookDirector();
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** for tests */
export function resetDirector() {
  seqs.clear();
  seenRuns.clear();
  forgetDoing();
  workCache = null;
  changed();
}
