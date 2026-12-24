/*
 * The small moves a working bubble makes, and each agent's own order of them (2026-12-22, owner: two agents at work must
 * never look the same, the eyes always show, it stays calm). A move is a few keys: rocking, looking around, tilting, leaning
 * in, small bounces, shrinking with small eyes, one 3D roll, and rests where it only blinks and glances. No move turns flat
 * in the plane. A plan is the order one agent goes through them for one kind of work, made from a seed (its handle and the
 * kind of work) and read against the clock, so two bubbles of the same agent show the same thing. Agents on screen never play
 * one move at once: each takes the next of its own order that no other agent is playing (claim, below).
 * Pure: no DOM, no clock.
 */

import type { Face } from "./bubbleExpr.ts";

/** a key: when (s), and how the body is then (degrees: yaw right, pitch up, roll clockwise; x, y in body radii, y up) */
export interface MoveKey {
  t: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
  x?: number;
  y?: number;
  sx?: number;
  sy?: number;
  zoom?: number;
}

export interface MoveDef {
  d: number;
  keys: MoveKey[];
  faces?: [number, Face][];
  blinks?: number[];
  /** squash about: 0 the middle, -1 the bottom edge */
  anchor?: number;
}

const k = (t: number, o: Omit<MoveKey, "t"> = {}): MoveKey => ({ t, ...o });
/** a small hop that starts at `t` */
const hop = (t: number, h: number, base: Omit<MoveKey, "t"> = {}): MoveKey[] => [
  k(t, { ...base, sx: 1.07, sy: 0.92 }),
  k(t + 0.18, { ...base, y: h, sx: 0.95, sy: 1.06 }),
  k(t + 0.4, { ...base, sx: 1.06, sy: 0.93 }),
  k(t + 0.55, base),
];
const move = (d: number, keys: MoveKey[], faces: [number, Face][] = [], blinks: number[] = [], anchor = 0): MoveDef => ({ d, keys, faces, blinks, anchor });

export const MOVES = {
  // rests: all but still, a blink and a glance
  restFront: move(3.4, [k(0), k(1.5), k(1.75, { yaw: 14, pitch: 3 }), k(2.6, { yaw: 14, pitch: 3 }), k(2.9)], [[0, "neutral"]], [0.9, 3.1]),
  restAside: move(4, [k(0, { yaw: 30, pitch: 13, roll: -14 }), k(2.2, { yaw: 30, pitch: 13, roll: -14 }), k(2.5, { yaw: 12, pitch: 6, roll: -10 }), k(4, { yaw: 12, pitch: 6, roll: -10 })], [[0, "neutral"]], [1.2, 3.3]),
  restLow: move(2.8, [k(0, { pitch: -12, roll: 5 }), k(1.4, { pitch: -12, roll: 5 }), k(1.65, { yaw: -13, pitch: -10, roll: 5 }), k(2.8, { yaw: -13, pitch: -10, roll: 5 })], [[0, "neutral"]], [0.7, 2.2]),

  // a ball rolling round: the eyes go over the edge and come back
  roll: move(1.9, [k(0), k(0.3, { yaw: -18, pitch: 4 }), k(1.6, { yaw: 372, pitch: -2 }), k(1.9, { yaw: 360 })], [[0, "neutral"]], [1.75]),

  // reading: the eyes run along a line and snap back
  readLines: move(3.8, [k(0, { yaw: -24, pitch: -13 }), k(1.25, { yaw: 24, pitch: -13 }), k(1.6, { yaw: -24, pitch: -18 }), k(2.85, { yaw: 24, pitch: -18 }), k(3.2, { yaw: -18, pitch: -22 }), k(3.8, { yaw: -6, pitch: -22 })], [[0, "neutral"]], [1.4, 3]),
  readClose: move(4.2, [k(0, { pitch: -10 }), k(0.6, { yaw: -13, pitch: -20, y: -0.05, zoom: 1.12 }), k(2, { yaw: 13, pitch: -20, y: -0.05, zoom: 1.12 }), k(2.3, { yaw: -13, pitch: -22, y: -0.07, zoom: 1.12 }), k(3.6, { yaw: 13, pitch: -22, y: -0.07, zoom: 1.12 }), k(4.2)], [[0, "neutral"]], [2.15]),
  readTilt: move(3.8, [k(0), k(0.6, { yaw: -20, pitch: -8, roll: 15 }), k(1.8, { yaw: 8, pitch: -12, roll: 15 }), k(2.3, { yaw: -18, pitch: -16, roll: 17 }), k(3.2, { yaw: 10, pitch: -16, roll: 17 }), k(3.8)], [[0, "neutral"]], [2.05]),

  // searching: looking all round for it
  lookAround: move(4.2, [k(0), k(0.5, { yaw: -34, pitch: 17, roll: -8 }), k(1.3, { yaw: -34, pitch: 17, roll: -8 }), k(1.8, { yaw: 34, pitch: 11, roll: 9 }), k(2.6, { yaw: 34, pitch: 11, roll: 9 }), k(3.1, { yaw: 6, pitch: -22 }), k(3.7, { yaw: 6, pitch: -22 }), k(4.2)], [[0, "neutral"], [1.9, "inspecting"], [2.6, "neutral"]], [1.55, 2.85]),
  peek: move(3.2, [k(0), k(0.5, { yaw: 40, roll: 14, x: 0.2, zoom: 1.08 }), k(1.5, { yaw: 40, pitch: 5, roll: 14, x: 0.2, zoom: 1.08 }), k(2.1, { yaw: -30, roll: -10, x: -0.14 }), k(2.8, { yaw: -30, roll: -10, x: -0.14 }), k(3.2)], [[0, "neutral"], [0.55, "surprised"], [1.5, "neutral"], [2.1, "inspecting"], [2.8, "neutral"]], [2]),
  dart: move(3.6, [k(0), k(0.35, { yaw: 26, pitch: 12 }), k(0.95, { yaw: 26, pitch: 12 }), k(1.3, { yaw: -20, pitch: -13 }), k(1.9, { yaw: -20, pitch: -13 }), k(2.2, { yaw: -28, pitch: 15 }), k(2.7, { yaw: -28, pitch: 15 }), k(3.05, { yaw: 17, pitch: -8 }), k(3.6)], [[0, "neutral"]], [1.1, 2.85]),

  // running a command: bouncing, and watching the output
  bounces: move(2.8, [...hop(0.1, 0.17, { pitch: -4 }), ...hop(0.75, 0.11, { pitch: -4 }), ...hop(1.75, 0.15, { yaw: 14 }), k(2.8)], [[0, "neutral"]], [1.5], -1),
  crouch: move(3.6, [k(0), k(0.5, { pitch: -9, y: -0.1, zoom: 0.72 }), k(1.3, { yaw: -15, pitch: -9, y: -0.1, zoom: 0.72 }), ...hop(1.7, 0.08, { yaw: -15, pitch: -9, zoom: 0.72 }), k(2.8, { yaw: 17, pitch: -9, y: -0.1, zoom: 0.72 }), k(3.6)], [[0, "neutral"], [0.35, "small"], [3.2, "neutral"]], [2.5]),
  // reading small output: narrowed, level eyes (no tilt, and hardly any pitch, which on a ball slants them: that reads as cross)
  watch: move(4, [k(0), k(0.6, { yaw: -15, pitch: -3 }), k(1.6, { yaw: 13, pitch: -3 }), k(2.6, { yaw: -13, pitch: -4 }), k(3.4, { yaw: 9, pitch: -3 }), k(4)], [[0, "narrow"], [1.9, "neutral"], [3, "narrow"]], [2.4]),

  // using a computer: leaning in, the eyes hopping about as a pointer would
  leanIn: move(4.2, [k(0), k(0.5, { yaw: 14, pitch: -7, y: -0.04, zoom: 1.14 }), k(1.3, { yaw: 14, pitch: -7, y: -0.04, zoom: 1.14 }), k(1.5, { yaw: -18, pitch: 4, y: -0.04, zoom: 1.14 }), k(2.3, { yaw: -18, pitch: 4, y: -0.04, zoom: 1.14 }), k(2.5, { yaw: -6, pitch: -17, y: -0.04, zoom: 1.14 }), k(3.5, { yaw: -6, pitch: -17, y: -0.04, zoom: 1.14 }), k(4.2)], [[0, "inspecting"]], [2.35]),
  clicks: move(3.6, [k(0), k(0.3, { yaw: -22, pitch: -12 }), k(0.8, { yaw: -22, pitch: -12, sx: 1.05, sy: 0.94 }), k(1, { yaw: -22, pitch: -12 }), k(1.3, { yaw: 24, pitch: -4 }), k(1.9, { yaw: 24, pitch: -4, sx: 1.05, sy: 0.94 }), k(2.1, { yaw: 24, pitch: -4 }), k(2.4, { yaw: 2, pitch: -20 }), k(2.9, { yaw: 2, pitch: -20, sx: 1.05, sy: 0.94 }), k(3.1, { yaw: 2, pitch: -20 }), k(3.6)], [[0, "neutral"]], [1.15, 2.25], -1),

  // waiting on something: rocking, small and patient, head on one side
  rock: move(4.8, [k(0), k(0.8, { roll: -17, x: -0.09, yaw: -5 }), k(2, { roll: 17, x: 0.09, yaw: 5 }), k(3.2, { roll: -17, x: -0.09, yaw: -5 }), k(4.2, { roll: 12, x: 0.06 }), k(4.8)], [[0, "neutral"]], [2.6]),
  shrink: move(4.2, [k(0), k(0.5, { yaw: -16, roll: -13, y: -0.12, zoom: 0.7 }), k(1.7, { yaw: -16, roll: -13, y: -0.12, zoom: 0.7 }), k(2.2, { yaw: 17, roll: 9, y: -0.12, zoom: 0.7 }), k(3.4, { yaw: 17, roll: 9, y: -0.12, zoom: 0.7 }), k(4.2)], [[0, "small"], [3.8, "neutral"]], [1.9]),
  headTilt: move(3.2, [k(0), k(0.45, { pitch: 8, roll: 22 }), k(2.6, { pitch: 8, roll: 22 }), k(3.2)], [[0, "neutral"]], [1.2, 1.6]),

  // talking to another agent: turned to the side, nodding
  talkRight: move(3.4, [k(0), k(0.4, { yaw: 38, roll: 5 }), k(0.8, { yaw: 38, pitch: -13, roll: 5 }), k(1.1, { yaw: 38, pitch: 5, roll: 5 }), k(1.4, { yaw: 38, pitch: -10, roll: 5 }), k(1.7, { yaw: 38, roll: 5 }), k(2.9, { yaw: 38, roll: -7 }), k(3.4)], [[0, "neutral"], [1.8, "happy"], [2.9, "neutral"]], [2.95]),
  talkLeft: move(3, [k(0), k(0.4, { yaw: -38, pitch: 4, roll: -8 }), k(1.5, { yaw: -38, pitch: 4, roll: -8 }), k(1.8, { yaw: -38, pitch: -12, roll: -8 }), k(2.1, { yaw: -38, pitch: 4, roll: -8 }), k(3)], [[0, "neutral"], [0.6, "surprised"], [1.5, "neutral"]], [2.4]),
  chatter: move(2.6, [k(0), ...hop(0.2, 0.09, { yaw: 20 }), ...hop(1.1, 0.09, { yaw: -20 }), k(2.6)], [[0, "happy"], [1.9, "neutral"]], [2.1], -1),

  // thinking it over, between the three dots: looking up
  ponder: move(4, [k(0), k(0.6, { yaw: 26, pitch: 21, roll: -12 }), k(2, { yaw: 26, pitch: 21, roll: -12 }), k(2.6, { yaw: 8, pitch: 23, roll: 6 }), k(3.4, { yaw: 8, pitch: 23, roll: 6 }), k(4)], [[0, "neutral"]], [2.3]),
  mull: move(3.6, [k(0), k(0.6, { yaw: -24, pitch: 18, roll: 14, y: -0.06, zoom: 0.8 }), k(2.6, { yaw: -12, pitch: 20, roll: -8, y: -0.06, zoom: 0.8 }), k(3.6)], [[0, "small"], [3.1, "neutral"]], [1.6]),

  // looking over the page it is editing
  proof: move(3.2, [k(0), k(0.4, { yaw: -18, pitch: -22, roll: -7 }), k(1.5, { yaw: 16, pitch: -22, roll: -7 }), k(1.8, { yaw: -12, pitch: -24, roll: 5 }), k(2.7, { yaw: 12, pitch: -24, roll: 5 }), k(3.2)], [[0, "neutral"]], [1.65]),
  pore: move(2.8, [k(0), k(0.5, { pitch: -6, y: -0.06, zoom: 1.1 }), k(2.2, { yaw: 9, pitch: -6, y: -0.06, zoom: 1.1 }), k(2.8)], [[0, "narrow"], [2.3, "neutral"]], []),
} satisfies Record<string, MoveDef>;

export type MoveName = keyof typeof MOVES;
export const RESTS: readonly MoveName[] = ["restFront", "restAside", "restLow"];

/** a text (an agent's handle, the kind of work) as a seed */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** a small seeded random */
export function seeded(seed: number) {
  let t = seed | 0;
  return () => {
    t = (t + 1831565813) | 0;
    let e = Math.imul(t ^ (t >>> 15), t | 1);
    e ^= e + Math.imul(e ^ (e >>> 7), e | 61);
    return ((e ^ (e >>> 14)) >>> 0) / 4294967296;
  };
}

/** no one thing is shown longer than this (s) */
export const SEG_MAX = 5;
/** a plan goes round after about this long (s) */
export const PLAN_S = 180;

export interface Segment<T extends string> {
  clip: T | MoveName;
  /** the body is in its look (the dots, the pencil) rather than making a face move */
  morph: boolean;
  at: number;
  dur: number;
  speed: number;
  /** how big the move is, and whether it is done the other way round */
  amp: number;
  mirror: boolean;
}

export interface Plan<T extends string> {
  segments: Segment<T>[];
  total: number;
  /** work with a look of its own: every piece of it opens on that look (the plan's first segment) */
  look: boolean;
}

/**
 * The order one seed goes through a kind of work's moves: each in turn from a shuffled bag (never the same twice running), a
 * rest every two or three, a 3D roll now and then, and, for work with a look of its own, that look first and every other time.
 */
export function makePlan<T extends string>(seed: number, moves: readonly T[], look: boolean, lengthOf: (clip: T | MoveName) => number): Plan<T> {
  const rnd = seeded(seed);
  const between = (a: number, b: number) => a + rnd() * (b - a);
  const segments: Segment<T>[] = [];
  let total = 0;
  let last: T | MoveName | null = null;
  const add = (clip: T | MoveName, morph = false, dur?: number) => {
    const speed = between(0.85, 1.18);
    const d = dur ?? Math.min(lengthOf(clip) / speed, SEG_MAX);
    segments.push({ clip, morph, at: total, dur: d, speed: dur ? 1 : speed, amp: between(0.82, 1.12), mirror: rnd() < 0.5 });
    total += d;
    last = clip;
  };
  let bag: T[] = [];
  const draw = () => {
    if (!bag.length) {
      bag = [...moves];
      for (let i = bag.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
    }
    const i = bag.findIndex((c) => c !== last);
    return bag.splice(Math.max(0, i), 1)[0];
  };
  let untilRest = 1 + Math.floor(rnd() * 3);
  let rollAt = between(8, 45);
  let inLook = look;
  while (total < PLAN_S) {
    if (inLook) add("B" as T, true, between(3, SEG_MAX));
    else if (total >= rollAt) {
      add("roll");
      rollAt = total + between(28, 55);
    } else if (untilRest <= 0) {
      const rests = RESTS.filter((r) => r !== last);
      add(rests[Math.floor(rnd() * rests.length)]);
      untilRest = 2 + Math.floor(rnd() * 2);
    } else {
      add(draw());
      untilRest--;
    }
    if (look) inLook = !inLook;
  }
  return { segments, total, look };
}

/** no roll starts this soon into a piece of work (s) */
export const NO_ROLL_S = 8;
/** how long a kind of work has to be unseen for the next time to be a new piece of it (s) */
export const PIECE_GAP = 1.5;

const pieces = new Map<string, { since: number; seen: number }>();
/**
 * When the piece of work `key` (one agent on one kind of work) began, on the clock: every bubble of that agent asks with the
 * same key while it shows it, so they all count from the same moment.
 */
export function pieceSince(key: string, now: number): number {
  const p = pieces.get(key);
  if (p && Math.abs(now - p.seen) < PIECE_GAP) {
    p.seen = now;
    return p.since;
  }
  if (pieces.size > 500) pieces.clear();
  pieces.set(key, { since: now, seen: now });
  return now;
}

/** the last segment that has started `u` s into the plan */
function indexAt<T extends string>(p: Plan<T>, u: number): number {
  let lo = 0;
  let hi = p.segments.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (p.segments[mid].at <= u) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The segment `elapsed` s into a piece of work, how far into it, and a key that changes with it. Work with a look opens on it;
 * then (and for other work, at once) the plan is taken up at a place `pick` chooses, so no two pieces go the same way. A roll
 * that would come in the first NO_ROLL_S is a rest instead.
 */
export function pieceAt<T extends string>(p: Plan<T>, elapsed: number, pick: number): { seg: Segment<T>; local: number; key: string; index: number; opening: boolean } {
  const opening = p.look ? p.segments[0].dur : 0;
  if (elapsed < opening) return { seg: p.segments[0], local: elapsed, key: "open", index: 0, opening: true };
  // with a look, it is taken up at a face move (the look has just been shown)
  const from = p.look ? p.segments.filter((g) => !g.morph) : p.segments;
  const all = from[(pick >>> 0) % from.length].at + (elapsed - opening);
  const u = all % p.total;
  const i = indexAt(p, u);
  let seg = p.segments[i];
  const local = u - seg.at;
  if (seg.clip === "roll" && elapsed - local < NO_ROLL_S) {
    const near = [p.segments[(i + p.segments.length - 1) % p.segments.length].clip, p.segments[(i + 1) % p.segments.length].clip];
    seg = { ...seg, clip: RESTS.find((r) => !near.includes(r))!, speed: 1 };
  }
  return { seg, local, key: `${Math.floor(all / p.total)}:${i}`, index: i, opening: false };
}

/*
 * Who is playing what (2026-12-22, owner: two agents working side by side must not look the same). One entry per agent on a
 * kind of work, not per drawing: every bubble of the agent reads it, so copies match, and it lapses as soon as none of them is
 * being stepped (off screen, gone). Choosing happens once per segment; after that a frame is one look-up.
 */

/** what an agent plays for a segment of its plan */
export interface Choice<T extends string = string> {
  clip: T | MoveName;
  mirror: boolean;
  morph: boolean;
  speed: number;
  /** what two agents must not share: the move, or the look (dots, pencil) of its kind of work */
  move: string;
}
interface Claim extends Choice {
  /** the segment it was chosen for, when that ends, and when a bubble of this agent was last stepped */
  id: string;
  until: number;
  seen: number;
}
const playing = new Map<string, Claim>();
/** an agent not stepped for this long (s) is not on screen, and its move is free */
const STALE_S = 0.25;
/** clips that are drawn with the same keys: one move */
const SAME: Record<string, string> = { busyF: "busyA" };

export const moveOf = (clip: string, morph: boolean, state: string) => (morph ? `look:${state}` : (SAME[clip] ?? clip));

export interface Want<T extends string> {
  /** the agent on this kind of work, and the segment (both the same for every bubble of it) */
  agent: string;
  id: string;
  /** the clock, and how much of the segment is left (s) */
  now: number;
  left: number;
  /** the planned segment, where it is in the plan, and whether it opens the piece */
  seg: Segment<T>;
  index: number;
  plan: Plan<T>;
  opening?: boolean;
  state: string;
  lengthOf: (clip: T | MoveName) => number;
}

/**
 * The planned segment if no other agent is playing that move; else the next of the agent's own order that is free, then a
 * rest; with every move of its kind taken, one done the other way round. The opening dots and pencil are always had.
 */
export function claim<T extends string>(w: Want<T>): Choice<T> {
  const had = playing.get(w.agent);
  if (had && had.id === w.id && Math.abs(w.now - had.seen) < STALE_S) {
    had.seen = w.now;
    return had as Choice<T>;
  }
  // the agent itself on another kind of work does not count against it
  const self = w.agent.slice(0, w.agent.indexOf(":") + 1);
  const moves = new Set<string>();
  const sides = new Set<string>();
  for (const [who, c] of playing) {
    if (Math.abs(w.now - c.seen) >= STALE_S) playing.delete(who);
    else if (!who.startsWith(self) && c.until > w.now + 1e-6) {
      moves.add(c.move);
      sides.add(`${c.move}|${c.mirror}`);
    }
  }
  const planned: Choice<T> = { clip: w.seg.clip, mirror: w.seg.mirror, morph: w.seg.morph, speed: w.seg.speed, move: moveOf(w.seg.clip, w.seg.morph, w.state) };
  let choice = planned;
  if (!w.opening && (moves.has(planned.move) || had?.move === planned.move)) {
    const as = (clip: T | MoveName, mirror: boolean): Choice<T> => ({ clip, mirror, morph: false, speed: Math.min(1.25, Math.max(0.75, w.lengthOf(clip) / w.seg.dur)), move: moveOf(clip, false, w.state) });
    // the agent's own order from here on: each of its moves once, then the rests
    const n = w.plan.segments.length;
    const next = new Map<T | MoveName, boolean>();
    for (let k = 1; k < n; k++) {
      const g = w.plan.segments[(w.index + k) % n];
      if (!g.morph && g.clip !== "roll" && !(RESTS as readonly string[]).includes(g.clip) && !next.has(g.clip)) next.set(g.clip, g.mirror);
    }
    const own = [...next].map(([clip, mirror]) => as(clip, mirror));
    const rests = RESTS.map((clip) => as(clip, w.seg.mirror));
    // a planned rest is replaced by another rest before a move, to stay as calm as planned
    const all = (RESTS as readonly string[]).includes(w.seg.clip) ? [...rests, ...own] : [...own, ...rests];
    const other = [planned, ...all].flatMap((c) => (c.morph ? [] : [c, { ...c, mirror: !c.mirror }]));
    choice = all.find((c) => !moves.has(c.move) && c.move !== had?.move) ?? other.find((c) => !sides.has(`${c.move}|${c.mirror}`) && c.move !== had?.move) ?? planned;
  }
  playing.set(w.agent, { ...choice, id: w.id, until: w.now + w.left, seen: w.now });
  return choice;
}

/** forget every piece of work and who plays what (tests) */
export function resetPieces() {
  pieces.clear();
  playing.clear();
}
