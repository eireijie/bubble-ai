import { FRONT, REST, TAU, lerpPose, ss, type Pose } from "./bubbleMath.ts";
import { STUCK_AFTER, workState, type BubbleState } from "./bubbleWork.ts";

/*
 * What an agent's bubble does around a message (2026-11-30, canvas "Agents that follow you and
 * react"; the working looks changed 2026-12-20: they follow the reference app's, bubbleWork.ts). Pure: the caller says
 * what is really going on (is it working, with which tool, has the reply landed) and the time; this says which step the
 * bubble is on.
 *
 * You send: the bubble is the avatar under your message (it pops in, 0.18 s) and goes into the look for what the agent does
 * (thinking, searching, busy, writing the reply … bubbleWork.ts), changing look as the work does, for as long as it really
 * works. When the reply lands it celebrates (the two "done" clips, 5.5 s, with a happy face), and then rests. Work that stops
 * with no reply, or a run that fails, slumps with a sad face (3 s). A run that sits on one thing for two minutes dozes off.
 *
 * An agent messages you: its bubble turns to face you, hops with happy eyes, holds them about 3 s,
 * plain eyes, back to rest.
 */

export type Phase = "turn" | "work" | "done" | "failed" | "hop" | "happy" | "neutral" | "back";
export type SeqKind = "work" | "incoming";

/** Seconds per step. `work` lasts as long as the work does; this is its shortest. */
export const PHASE_D: Record<SeqKind, Partial<Record<Phase, number>>> = {
  work: { turn: 0.18, work: 0.2, done: 5.5, failed: 3 },
  incoming: { turn: 0.12, hop: 0.62, happy: 3, neutral: 1.2, back: 0.45 },
};
/** the step that waits on the work itself */
const HOLDS: ReadonlySet<Phase> = new Set(["work"]);
/** the steps where the bubble is working (the avatar shown under your message) */
export const WORKING_PHASES: ReadonlySet<Phase> = new Set(["turn", "work"]);
/** once it is clearly working, how soon the avatar may go into its look (s) */
export const TURN_MIN = 0.18;
/** after you send, how long it waits for any sign of work before it gives up (s) */
export const START_GRACE = 15;
/** how long work must be gone before it counts as stopped (s): runs hand over to each other */
export const STOP_GRACE = 1.2;

export interface Seq {
  kind: SeqKind;
  phase: Phase;
  /** when this step started, seconds */
  at: number;
  startedAt: number;
  /** it has been seen working since it started */
  sawWork: boolean;
  /** when work was last seen going on (or the start) */
  workSeen: number;
  /** its reply (any message from it here) has landed */
  landed: boolean;
  /** what it is doing now (the look), and how long it has been on the same thing (the progress key, when it last changed) */
  look: BubbleState;
  progress: string;
  progressAt: number;
}

export interface Signals {
  /** a run of this agent here is going */
  working: boolean;
  /** that run has started writing its reply */
  streaming: boolean;
  /** the tool it is on (null: none yet) */
  tool?: string | null;
  /** a count of what it has done so far (tool calls and text), so a run that sits still can be told from one that goes on */
  progress?: string;
  /** the run failed */
  failed?: boolean;
  /** what the agent is doing, the same for every bubble of it (bubbleDirector.ts agentState); left out, it is read from the above */
  state?: BubbleState | null;
}

const fresh = (kind: SeqKind, now: number, landed: boolean): Seq => ({ kind, phase: "turn", at: now, startedAt: now, sawWork: false, workSeen: now, landed, look: "thinking", progress: "", progressAt: now });
export const startWork = (now: number): Seq => fresh("work", now, false);
export const startIncoming = (now: number): Seq => fresh("incoming", now, true);

/** You sent again: a bubble already working keeps working; one that is finishing up starts over. */
export function sendAgain(s: Seq | null, now: number): Seq {
  if (s && s.kind === "work" && WORKING_PHASES.has(s.phase)) return { ...s, landed: false };
  return startWork(now);
}

/** Its reply landed. A bubble that isn't in the middle of working gets the incoming hop instead. */
export function land(s: Seq | null, now: number): Seq {
  if (s && s.kind === "work" && WORKING_PHASES.has(s.phase)) return { ...s, landed: true };
  if (s && s.kind === "incoming" && s.phase !== "back") return s;
  if (s && s.kind === "work") return s; // already celebrating
  return startIncoming(now);
}

/** The work stopped without a reply: no sign of it for a while (or never, long after you sent). */
function stopped(s: Seq, now: number, sig: Signals): boolean {
  if (sig.failed) return true;
  if (sig.working) return false;
  return s.sawWork ? now - s.workSeen >= STOP_GRACE : now - s.startedAt >= START_GRACE;
}

/** What comes after a step, given what's going on; null to stay (a hold) or for the end. */
function after(s: Seq, now: number, sig: Signals): Phase | null | "end" {
  if (s.kind === "incoming") {
    const order: Phase[] = ["turn", "hop", "happy", "neutral", "back"];
    const i = order.indexOf(s.phase);
    return i < 0 || i === order.length - 1 ? "end" : order[i + 1];
  }
  switch (s.phase) {
    case "turn":
      return "work";
    case "work":
      return s.landed ? "done" : stopped(s, now, sig) ? "failed" : null;
    default:
      return "end";
  }
}

/** The look for what the agent is doing, and a run that has sat on one thing too long dozes off. */
function lookFor(s: Seq, now: number, sig: Signals): Seq {
  const progress = sig.progress ?? "";
  const progressAt = progress !== s.progress ? now : s.progressAt;
  const idle = sig.working && now - progressAt >= STUCK_AFTER;
  const look = sig.state ? sig.state : !sig.working && !sig.streaming ? s.look : idle ? "drowsy" : workState(sig.tool ?? null, sig.streaming);
  return look === s.look && progressAt === s.progressAt && progress === s.progress ? s : { ...s, look, progress, progressAt };
}

/**
 * Move a sequence on to `now`. Timed steps pass on their own (several in one call if time jumped);
 * `work` waits on the work. Returns null when it's over and the bubble is back at rest.
 */
export function step(s: Seq, now: number, sig: Signals): Seq | null {
  let cur = s;
  if (sig.working) cur = { ...lookFor({ ...cur, sawWork: true, workSeen: now }, now, sig) };
  else if (WORKING_PHASES.has(cur.phase) && cur.kind === "work") cur = lookFor(cur, now, sig);
  for (let guard = 0; guard < 16; guard++) {
    // clearly working: no need to wait out the whole turn
    const d = cur.kind === "work" && cur.phase === "turn" && cur.sawWork ? TURN_MIN : (PHASE_D[cur.kind][cur.phase] ?? 0);
    const end = cur.at + d;
    if (now < end) return cur;
    const next = after(cur, now, sig);
    if (next === "end") return null;
    if (next === null) return cur; // holding: the work
    // a hold that ends starts its next step now; a timed one at the moment it was due
    cur = { ...cur, phase: next, at: HOLDS.has(cur.phase) ? Math.max(end, now) : end };
  }
  return cur;
}

/** Whether the avatar shows under your message: the agent is working and its reply hasn't landed. */
export function chatState(s: Seq | null): "working" | null {
  if (!s || s.kind !== "work" || s.landed || !WORKING_PHASES.has(s.phase)) return null;
  return "working";
}

export interface SeqLook {
  /** an agent working: the state its bubble is in (bubbleWork.ts); the rig does the rest */
  state?: BubbleState;
  /** the active avatar pops in rather than just appearing (only its own bubble does), this far (s) into the step */
  appear?: number;
  pose: Pose;
  eyes?: "happy";
  /** 0–1 through a hop */
  bounce?: number;
  /** happy little bobs (0–1) */
  bob?: number;
  /** blink this far into the step (s) */
  blinkAt?: number;
}

/** How the bubble looks `e` seconds into a step (`u` of the way through it). */
export function seqLook(phase: Phase, u: number, e: number, kind: SeqKind = "work", look: BubbleState = "thinking"): SeqLook {
  if (kind === "work") {
    switch (phase) {
      case "turn":
        return { state: look, pose: FRONT, appear: e };
      case "work":
        return { state: look, pose: FRONT };
      case "done":
        return { state: "finished", pose: FRONT };
      default:
        return { state: "failed", pose: FRONT };
    }
  }
  switch (phase) {
    case "turn":
      return { pose: lerpPose(REST, FRONT, ss(u)) };
    case "hop":
      return { pose: [0, 6, 0, 1], eyes: "happy", bounce: Math.min(1, u) };
    case "happy":
      // an agent messaging you sways and bobs
      return { pose: [6 * Math.sin((TAU * e) / 1.6), 5, 9 * Math.sin((TAU * e) / 1.6), 1], eyes: "happy", bob: Math.max(0, Math.sin((TAU * e) / 0.8)) * (1 - Math.min(1, u)) };
    case "neutral":
      return { pose: FRONT, blinkAt: 0.9 };
    case "back":
      return { pose: lerpPose(FRONT, REST, ss(u)) };
    default:
      return { pose: FRONT };
  }
}

/** The step a sequence is on at `now`, as `seqLook` wants it. */
export function seqLookAt(s: Seq, now: number): SeqLook {
  const d = PHASE_D[s.kind][s.phase] ?? 0;
  const e = Math.max(0, now - s.at);
  // holds run past their shortest time: u stays at 1 once it's reached
  const u = d > 0 ? Math.min(1, e / d) : 1;
  return seqLook(s.phase, u, e, s.kind, s.look);
}

/** what each run is doing right now: the tool it is on (`until`: when its result came), or writing its reply */
interface Doing {
  tool: string | null;
  writing: boolean;
  until: number;
  /** when the run was last heard from */
  at: number;
}
const doing = new Map<string, Doing>();
/** how long a tool's look stays after its result (s), so quick tools one after another do not flicker to thinking */
export const TOOL_LINGER = 2.5;

/** A run's event, for what it is doing: a tool it calls, its result, or words of the reply. */
export function note(runId: string, ev: { type: string; name?: string }, t: number) {
  const d = doing.get(runId);
  if (ev.type === "tool_call") doing.set(runId, { tool: ev.name ?? null, writing: false, until: Infinity, at: t });
  else if (ev.type === "text") doing.set(runId, { tool: null, writing: true, until: Infinity, at: t });
  else if (d) {
    d.at = t;
    if (ev.type === "tool_result" && d.tool) d.until = t + TOOL_LINGER;
  }
  if (doing.size > 500) doing.delete(doing.keys().next().value!);
}

/** The tool a run is on at `t`, whether it is writing, and when it was last heard from; null when nothing was heard. */
export function doingAt(runId: string, t: number): { tool: string | null; writing: boolean; at: number } | null {
  const d = doing.get(runId);
  return d ? { tool: t < d.until ? d.tool : null, writing: d.writing, at: d.at } : null;
}

export const forgetDoing = () => doing.clear();
