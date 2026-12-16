import { FRONT, REST, TAU, lerpPose, ss, type Pose } from "./bubbleMath.ts";
import type { FxKind } from "./bubbleFx.ts";

/*
 * What an agent's bubble does around a message (2026-11-30, canvas "Agents that follow you and
 * react"; the working look changed 2026-12-15, board "Chat bubbles: smaller, and one avatar only
 * while working"). Pure: the caller says what is really going on (is it working, has the reply
 * landed) and the time; this says which step the bubble is on.
 *
 * You send: it turns to face you and pops in if it is the avatar under your message (0.9 s, or as
 * soon as it is clearly working), splits into three small glass bubbles that bob in a wave for as
 * long as it really works, and when the reply lands re-forms with happy closed-arc eyes and a
 * squash and stretch bounce (0.65 s), holds them (0.95 s), shows plain eyes with a blink and goes
 * back to rest (0.45 s). Work that stops with no reply just closes the dots up again (0.25 s).
 *
 * An agent messages you: its bubble turns to face you, hops with happy eyes, holds them about 3 s,
 * plain eyes, back to rest.
 */

export type Phase = "turn" | "dots" | "merge" | "form" | "hop" | "happy" | "neutral" | "back";
export type SeqKind = "work" | "incoming";

/** Seconds per step. `dots` lasts as long as the work does; this is its shortest. */
export const PHASE_D: Record<SeqKind, Partial<Record<Phase, number>>> = {
  work: { turn: 0.9, dots: 0.6, merge: 0.25, form: 0.65, happy: 0.95, neutral: 0.35, back: 0.45 },
  incoming: { turn: 0.12, hop: 0.62, happy: 3, neutral: 1.2, back: 0.45 },
};
/** the step that waits on the work itself */
const HOLDS: ReadonlySet<Phase> = new Set(["dots"]);
/** the steps where the bubble is working (the avatar shown under your message) */
export const WORKING_PHASES: ReadonlySet<Phase> = new Set(["turn", "dots"]);
/** once it is clearly working, how soon the avatar may split into the dots (s) */
export const TURN_MIN = 0.5;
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
      return "dots";
    case "dots":
      return s.landed ? "form" : stopped(s, now, sig) ? "merge" : null;
    case "merge":
      return "back";
    case "form":
      return "happy";
    case "happy":
      return "neutral";
    case "neutral":
      return "back";
    case "back":
      return "end";
    case "hop":
      return "happy";
  }
}

/**
 * Move a sequence on to `now`. Timed steps pass on their own (several in one call if time jumped);
 * `dots` waits on the work. Returns null when it's over and the bubble is back at rest.
 */
export function step(s: Seq, now: number, sig: Signals): Seq | null {
  let cur = s;
  if (sig.working) cur = { ...cur, sawWork: true, workSeen: now };
  for (let guard = 0; guard < 16; guard++) {
    // clearly working: no need to wait out the whole turn
    const d = cur.kind === "work" && cur.phase === "turn" && cur.sawWork ? TURN_MIN : (PHASE_D[cur.kind][cur.phase] ?? 0);
    const end = cur.at + d;
    if (now < end) return cur;
    const next = after(cur, now, sig);
    if (next === "end") return null;
    if (next === null) return cur; // holding: the dots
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
  pose: Pose;
  /** the working effect and how far (s) into it */
  fx?: { kind: FxKind; q: number };
  /** the avatar pops in rather than just turning (only its own bubble does) */
  appear?: boolean;
  eyes?: "happy";
  /** 0–1 through a hop */
  bounce?: number;
  /** happy little bobs (0–1) */
  bob?: number;
  /** blink this far into the step (s) */
  blinkAt?: number;
}

/** How the bubble looks `e` seconds into a step (`u` of the way through it). */
export function seqLook(phase: Phase, u: number, e: number, kind: SeqKind = "work"): SeqLook {
  switch (phase) {
    case "turn":
      // it faces you in the first tenth of a second; the pop is the avatar's own
      return kind === "work" ? { pose: lerpPose(REST, FRONT, ss(Math.min(1, e / 0.1))), appear: true, fx: { kind: "pop", q: e } } : { pose: lerpPose(REST, FRONT, ss(u)) };
    case "dots":
      return { pose: FRONT, fx: { kind: "split", q: e } };
    case "merge":
      return { pose: FRONT, fx: { kind: "merge", q: e } };
    case "form":
      return { pose: FRONT, eyes: "happy", fx: { kind: "form", q: e } };
    case "hop":
      return { pose: [0, 6, 0, 1], eyes: "happy", bounce: Math.min(1, u) };
    case "happy":
      // a work step holds still; an agent messaging you sways and bobs
      return kind === "work" ? { pose: FRONT, eyes: "happy" } : { pose: [6 * Math.sin((TAU * e) / 1.6), 5, 9 * Math.sin((TAU * e) / 1.6), 1], eyes: "happy", bob: Math.max(0, Math.sin((TAU * e) / 0.8)) * (1 - Math.min(1, u)) };
    case "neutral":
      return { pose: FRONT, blinkAt: kind === "work" ? 0 : 0.9 };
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
  return seqLook(s.phase, u, e, s.kind);
}
