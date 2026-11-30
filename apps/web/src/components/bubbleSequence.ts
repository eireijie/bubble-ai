import { FRONT, LEAN, REST, TAU, TUMBLE, lerpPose, ss, type Pose } from "./bubbleMath.ts";

/*
 * What an agent's bubble does around a message (2026-11-30, canvas "Agents that follow you and
 * react"). Pure: the caller says what is really going on (is it working, is it writing its reply,
 * has the reply landed) and the time; this says which step the bubble is on.
 *
 * You send: it turns to face you (0.1 s), rolls forward down-left (0.5 s), shrinks into three tiny
 * bubbles (0.2 s), and they float for as long as it really works. Then it pops back (0.25 s), leans in
 * while the reply is written ("Typing…"), and when the reply lands spins with happy eyes (0.9 s), hops
 * (0.62 s), sways happily (4.5 s), shows plain eyes and blinks (1.6 s), and goes back to rest (0.45 s).
 *
 * An agent messages you: its bubble turns to face you, hops with happy eyes, holds them about 3 s,
 * plain eyes, back to rest.
 */

export type Phase = "turn" | "tumble" | "shrink" | "dots" | "merge" | "typing" | "spin" | "hop" | "happy" | "neutral" | "back";
export type SeqKind = "work" | "incoming";

/** Seconds per step. `dots` and `typing` last as long as the work does; these are their shortest. */
export const PHASE_D: Record<SeqKind, Partial<Record<Phase, number>>> = {
  work: { turn: 0.1, tumble: 0.5, shrink: 0.2, dots: 0.6, merge: 0.25, typing: 0.35, spin: 0.9, hop: 0.62, happy: 4.5, neutral: 1.6, back: 0.45 },
  incoming: { turn: 0.12, hop: 0.62, happy: 3, neutral: 1.2, back: 0.45 },
};
/** the steps that wait on the work itself */
const HOLDS: ReadonlySet<Phase> = new Set(["dots", "typing"]);
/** the steps where the bubble is working (shown under your message, with "Typing…" while it writes) */
export const WORKING_PHASES: ReadonlySet<Phase> = new Set(["turn", "tumble", "shrink", "dots", "merge", "typing"]);
/** after you send, how long it waits for any sign of work before it gives up and rests (s) */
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
}

export interface Signals {
  /** a run of this agent here is going */
  working: boolean;
  /** that run has started writing its reply */
  streaming: boolean;
}

export const startWork = (now: number): Seq => ({ kind: "work", phase: "turn", at: now, startedAt: now, sawWork: false, workSeen: now, landed: false });
export const startIncoming = (now: number): Seq => ({ kind: "incoming", phase: "turn", at: now, startedAt: now, sawWork: false, workSeen: now, landed: true });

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
      return "tumble";
    case "tumble":
      return "shrink";
    case "shrink":
      return "dots";
    case "dots":
      return s.landed || sig.streaming || stopped(s, now, sig) ? "merge" : null;
    case "merge":
      return s.landed ? "spin" : stopped(s, now, sig) ? "back" : "typing";
    case "typing":
      return s.landed ? "spin" : stopped(s, now, sig) ? "back" : null;
    case "spin":
      return "hop";
    case "hop":
      return "happy";
    case "happy":
      return "neutral";
    case "neutral":
      return "back";
    case "back":
      return "end";
  }
}

/**
 * Move a sequence on to `now`. Timed steps pass on their own (several in one call if time jumped);
 * `dots` and `typing` wait on the work. Returns null when it's over and the bubble is back at rest.
 */
export function step(s: Seq, now: number, sig: Signals): Seq | null {
  let cur = s;
  if (sig.working) cur = { ...cur, sawWork: true, workSeen: now };
  for (let guard = 0; guard < 16; guard++) {
    const d = PHASE_D[cur.kind][cur.phase] ?? 0;
    const end = cur.at + d;
    if (now < end) return cur;
    const next = after(cur, now, sig);
    if (next === "end") return null;
    if (next === null) return cur; // holding: dots or typing
    // a hold that ends starts its next step now; a timed one at the moment it was due
    cur = { ...cur, phase: next, at: HOLDS.has(cur.phase) ? Math.max(end, now) : end };
  }
  return cur;
}

/** Where the work is for what's shown in the chat: still working (dots), writing ("Typing…"), or done. */
export function chatState(s: Seq | null): "working" | "typing" | null {
  if (!s || s.kind !== "work" || !WORKING_PHASES.has(s.phase)) return null;
  return s.phase === "typing" ? "typing" : "working";
}

export interface SeqLook {
  pose: Pose;
  /** 0 the bubble, 1 the three dots */
  morph?: number;
  /** seconds into the dots' float */
  wave?: number;
  /** a little pop as the dots merge back */
  pop?: number;
  eyes?: "happy";
  /** a full spin on top of the pose */
  yawAdd?: number;
  /** 0–1 through a hop */
  bounce?: number;
  /** happy little bobs (0–1) */
  bob?: number;
  /** blink this far into the step (s) */
  blinkAt?: number;
}

/** How the bubble looks `e` seconds into a step (`u` of the way through it). */
export function seqLook(phase: Phase, u: number, e: number): SeqLook {
  switch (phase) {
    case "turn":
      return { pose: lerpPose(REST, FRONT, ss(u)) };
    case "tumble":
      return { pose: lerpPose(FRONT, TUMBLE, ss(u)) };
    case "shrink":
      return { pose: TUMBLE, morph: ss(u) };
    case "dots":
      return { pose: TUMBLE, morph: 1, wave: e };
    case "merge":
      return { pose: FRONT, morph: 1 - ss(u), pop: Math.sin(Math.PI * Math.min(1, u)) };
    case "typing":
      return { pose: lerpPose(FRONT, LEAN, ss(Math.min(1, e / 0.45))) };
    case "spin":
      return { pose: [0, 4, 0, 1], eyes: "happy", yawAdd: (360 * (1 - Math.cos(Math.PI * Math.min(1, u)))) / 2 };
    case "hop":
      return { pose: [0, 6, 0, 1], eyes: "happy", bounce: Math.min(1, u) };
    case "happy":
      return { pose: [6 * Math.sin((TAU * e) / 1.6), 5, 9 * Math.sin((TAU * e) / 1.6), 1], eyes: "happy", bob: Math.max(0, Math.sin((TAU * e) / 0.8)) * (1 - Math.min(1, u)) };
    case "neutral":
      return { pose: FRONT, blinkAt: 0.9 };
    case "back":
      return { pose: lerpPose(FRONT, REST, ss(u)) };
  }
}

/** The step a sequence is on at `now`, as `seqLook` wants it. */
export function seqLookAt(s: Seq, now: number): SeqLook {
  const d = PHASE_D[s.kind][s.phase] ?? 0;
  const e = Math.max(0, now - s.at);
  // holds run past their shortest time: u stays at 1 once it's reached
  const u = d > 0 ? Math.min(1, e / d) : 1;
  return seqLook(s.phase, u, e);
}
