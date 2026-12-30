/*
 * How a bubble's face behaves (2026-12-20, after the reference app's avatar, read from its renderer and reimplemented).
 * A face is a pose of the body (yaw right, pitch up, roll clockwise, degrees) that bubbleEyes.ts lays the eyes
 * on. At rest it holds one pose, turned up and to the right (the reference app's rest rotation), still: nothing drifts and
 * nothing blinks. When it is *playing* (the pointer is over it, a big bubble, a tap) it bridges to the idle
 * clips in 0.35 s and plays them in turn (B, B, D, B, A; just B for a small one): small authored turns, each
 * with its blinks, and the gaze on top. The pointer over it leads: the body turns up to 42° and 31° toward it, all the
 * way by the bubble's own edge, the clip fades to a slight sway while it looks and starts no full turn. The box being typed in is a glance:
 * 18° and 14° (26° and 19° on shapes that are not a ball) over two bubble-widths. A blink is 0.26 s: the lids
 * close over 95 ms, hold two frames, open over 131 ms. It bridges again in 0.35 s back to rest, and between two
 * clips that don't meet in one pose; a full turn under way when it stops playing is finished first. A bubble may be
 * given another pose to rest in (the floating bubble's states): it turns there on the same bridge, then is still.
 * A calm big one (an empty chat's, a profile's) is playing only while somebody is there: left alone it plays out the
 * clip it's in and rests, with the quiet clip once in a while (bubbleLoop.ts).
 * Pure: no DOM, no clock (time is passed in, in ms).
 */

import type { BubbleShape } from "@bubble-ai/core/src/appearance.ts";
import { EYES, type Pose } from "./bubbleEyes.ts";
import { REST as REST_FULL, blinkS } from "./bubbleMath.ts";

/** at rest: the reference app's rest rotation, turned up and to the right with the face rolled anticlockwise */
export const REST_POSE: Pose = [REST_FULL[0], REST_FULL[1], REST_FULL[2]];
export const FRONT_POSE: Pose = [0, 0, 0];

/**
 * The soft rainbow rim of a round bubble, by the ball's radius in px: clear inside, fading in over `a`…`b` of the
 * radius, solid from `b` to the edge. Its widths scale with the size (a fade 12% of the radius and a solid 4% of it, so
 * a big bubble keeps the rim it always had: 84% and 96%) with a floor of 1.4px of fade and 1.2px of solid.
 */
export function softRim(R: number): { a: number; b: number } {
  const solid = Math.max(0.04 * R, 1.2);
  const fade = Math.max(0.12 * R, 1.4);
  return { a: 1 - (solid + fade) / R, b: 1 - solid / R };
}
/** bubbles up to this many px wide get the rim of a small bubble */
export const SMALL_AT = 80;

// ---- the idle clips: [time s, pitch down, yaw right, roll anticlockwise] in the order the reference app's rotations are written, and when it blinks ----

interface Clip {
  d: number;
  keys: [number, number, number, number][];
  blinks: number[];
}
export const CLIPS: Record<"A" | "B" | "D", Clip> = {
  B: { d: 4, keys: [[0.9, 0, 0, 0], [1.6, 0.1, -8.7, -2.5], [2.5, 1, 5.7, 1.7], [3.45, 0, 0, 0]], blinks: [1.48, 3.46] },
  D: { d: 6, keys: [[0, -15.9, 33.3, 25.4], [0.6, -34.3, 16.9, 15.1], [1.1, -34.3, 16.9, 15.1], [1.95, -6.2, 3.1, 14.3], [2.65, -6.2, 3.1, 14.3], [3.9, 7.6, 40.4, 25.5], [4.8, 7.6, 40.4, 25.5], [5.65, -15.9, 33.3, 25.4]], blinks: [0.59, 2.07, 2.37, 4.25] },
  A: { d: 6, keys: [[0.5, 0, 0, 0], [1.4, -16.1, -32.7, -11], [1.8, -13.5, -31.7, -11.6], [2.75, 10.4, 13.6, 10.7], [2.9, 22.8, 5.3, 5.2], [4.1, -24.9, 31.8, 15.1], [5.75, 0, 360, 0]], blinks: [1.16, 4.0, 5.64] },
};
/** what a bubble plays while it is playing: the reference app's idle order, and just the quiet one for a small bubble */
export const IDLE_SEQ: ("A" | "B" | "D")[] = ["B", "B", "D", "B", "A"];
export const IDLE_COMPACT: ("A" | "B" | "D")[] = ["B"];
/** bubbles under this many px play only the quiet clip */
export const COMPACT_BELOW = 48;

/** a calm bubble: how long after the last sign of somebody it still counts them as there (ms) */
export const THERE_MS = 10_000;
/** and left alone, how long it rests before each quiet turn: at least, at most (ms) */
export const QUIET_MS: [number, number] = [15_000, 25_000];

const smooth = (t: number) => {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
};

/**
 * A clip's turn at `t` seconds, as the body's pose and a spin on top of it. A key that goes more than half way round
 * (clip A ends in a full turn) is a spin: the pose goes the short way and the rest is `spin`, which is never limited
 * (an eye going round the edge is clipped at the rim instead, bubbleRim.ts).
 */
export function clipTurn(c: Clip, t: number): { pose: Pose; spin: number } {
  const k = c.keys;
  const one = (i: number): [number, number, number] => [k[i][2], -k[i][1], -k[i][3]];
  const wrapsAt = (i: number) => (Math.abs(k[i + 1][2] - k[i][2]) > 180 ? Math.round((k[i + 1][2] - k[i][2]) / 360) : 0);
  if (t <= k[0][0]) return { pose: one(0), spin: 0 };
  const last = k.length - 1;
  if (t >= k[last][0]) {
    let w = 0;
    for (let i = 0; i < last; i++) w += wrapsAt(i);
    const p = one(last);
    return { pose: [p[0] - 360 * w, p[1], p[2]], spin: 360 * w };
  }
  let i = 0;
  while (i < k.length - 2 && k[i + 1][0] <= t) i++;
  const e = smooth((t - k[i][0]) / (k[i + 1][0] - k[i][0]));
  const w = wrapsAt(i);
  const a = one(i), z = one(i + 1);
  let spin = 0;
  for (let j = 0; j < i; j++) spin += 360 * wrapsAt(j);
  const yawEnd = z[0] - 360 * w;
  return { pose: [a[0] + (yawEnd - a[0]) * e, a[1] + (z[1] - a[1]) * e, a[2] + (z[2] - a[2]) * e], spin: spin + 360 * w * e };
}
/** a clip's pose (without any spin) at `t` seconds */
export const clipPose = (c: Clip, t: number): Pose => clipTurn(c, t).pose;

/** the reference app's cubic-bezier (0.4, 0, 0.2, 1), the ease of every turn between rest and a clip */
function bezier(t: number): number {
  const x1 = 0.4, y1 = 0, x2 = 0.2, y2 = 1;
  const c = Math.min(1, Math.max(0, t));
  let u = c;
  for (let i = 0; i < 8; i++) {
    const m = 1 - u;
    const x = 3 * m * m * u * x1 + 3 * m * u * u * x2 + u * u * u - c;
    const dx = 3 * m * m * x1 + 6 * m * u * (x2 - x1) + 3 * u * u * (1 - x2);
    if (Math.abs(x) < 1e-6 || Math.abs(dx) < 1e-6) break;
    u = Math.min(1, Math.max(0, u - x / dx));
  }
  const m = 1 - u;
  return 3 * m * m * u * y1 + 3 * m * u * u * y2 + u * u * u;
}
/** how long a turn between rest and a clip takes (ms) */
export const BRIDGE_MS = 350;

/** the blink: 0.26 s in all (bubbleMath.ts blinkS): the lids close over 95 ms, hold two frames, open over 131 ms */
export const BLINK_MS = 260;
/** how shut the eyes are (0 open … 1 shut) `ms` after a blink started */
export const blinkAt = (ms: number) => blinkS(ms / 1000);

/**
 * how far the body turns, yaw and pitch (degrees): a glance at the box being typed in (by shape), and toward a pointer that
 * leads (over the bubble or its row, or anywhere on the page for the onboarding bubble). Further than the reference app's 26
 * and 19 (owner, 2026-12-26: "look even further"): the eyes come right up to the rim; past this the far one is a sliver
 */
export const GAZE = { ball: { yaw: 18, pitch: 14 }, other: { yaw: 26, pitch: 19 }, lead: { yaw: 42, pitch: 31 } };
/** how much of the idle clip is kept while the pointer leads: the clips turn up to 40°, more than any gaze */
export const LEAD_SWAY = 0.12;
/** how far from the middle a look is all the way, in bubble-widths: a pointer over it is there by the bubble's own edge */
export const REACH = { hover: 0.5, far: 2 };

/** Where to look for a point (dx, dy px from the bubble's middle, y down), `width` px wide: each way −1…1 over `reach` widths. */
export function gaze(dx: number, dy: number, width: number, reach = REACH.far): [number, number] {
  const r = Math.max(width, 1) * reach;
  const c = (v: number) => Math.max(-1, Math.min(1, v));
  return [c(dx / r), c(-dy / r)];
}

/** Is the pointer over a bubble (its box plus 4 px)? Box: left, top, size. */
export function over(px: number, py: number, left: number, top: number, size: number): boolean {
  return px >= left - 4 && px <= left + size + 4 && py >= top - 4 && py <= top + size + 4;
}

export interface Face {
  mode: "rest" | "in" | "clip" | "out";
  /** the pose a bridge started from, and when the current phase began (ms) */
  from: Pose;
  t0: number;
  /** which clip of the sequence it is in, and when that clip began (ms) */
  seq: number;
  clipT0: number;
  /** blinks of this clip already started, and when the last one did (ms) */
  fired: number;
  blinkT0: number;
  /** a tap plays it until then (ms) */
  playUntil: number;
  /** the gaze, eased, and how far it holds it (0…1) */
  gx: number;
  gy: number;
  hold: number;
  /** how far that gaze turns it (degrees), and how much the pointer leads (0…1: the clip fades) */
  yaw: number;
  pitch: number;
  led: number;
  last: number;
  /** the pose it is in now (before the gaze) and with it */
  pose: Pose;
  out: Pose;
  /** the clip's own spin (degrees), added after the limit */
  spin: number;
  /** the full turn under way (or next to come) is left out: the pointer led when it began */
  noTurn: boolean;
  /** the pose it rests in: REST_POSE, or one it was given to hold */
  home: Pose;
}

/** A face at rest. Each starts the sequence at its own clip so a row of bubbles never moves together. */
export function freshFace(now: number, rand: () => number = Math.random, home: Pose = REST_POSE): Face {
  return { mode: "rest", from: [...home], t0: now, seq: Math.floor(rand() * IDLE_SEQ.length) % IDLE_SEQ.length, clipT0: now, fired: 0, blinkT0: -1e9, playUntil: 0, gx: 0, gy: 0, hold: 0, yaw: 0, pitch: 0, led: 0, last: now, pose: [...home], out: [...home], spin: 0, noTurn: false, home: [...home] };
}

/** Turn back to where it rests from `from` (by default from where it is), on the bridge that ends every clip. */
export function goHome(f: Face, now: number, from: Pose = f.pose) {
  f.mode = "out";
  f.from = [...from];
  f.pose = [...from];
  f.t0 = now;
}

/** Rest somewhere else: it turns there now, or when it stops playing. */
export function setHome(f: Face, home: Pose, now: number) {
  if (home.every((v, i) => v === f.home[i])) return;
  f.home = [...home];
  if (f.mode === "rest" || f.mode === "out") goHome(f, now);
}

const lerpPose = (a: Pose, b: Pose, e: number): Pose => [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e];
/** more than half a degree: far enough that going straight across it would show */
const shows = (deg: number) => Math.abs(deg) > 0.5;
const sequenceOf = (compact: boolean) => (compact ? IDLE_COMPACT : IDLE_SEQ);
const clipOf = (f: Face, compact: boolean) => CLIPS[sequenceOf(compact)[f.seq % sequenceOf(compact).length]];

/** Is it part way through a clip, or on its way into one? A calm bubble left alone plays that out before it rests. */
export function midClip(f: Face, now: number, compact: boolean): boolean {
  return f.mode === "in" || (f.mode === "clip" && now - f.clipT0 < clipOf(f, compact).d * 1000);
}

/** Makes the quiet clip the one a resting face plays next: a calm bubble's one slow turn with nobody there. */
export function quietNext(f: Face) {
  f.seq = IDLE_SEQ.indexOf("B");
}

/** A tap (no pointer): it plays for 1.6 s, facing the screen and blinking. */
export function tapFace(f: Face, now: number) {
  f.playUntil = now + 1600;
}

/**
 * One step. `playing`: the pointer is over it, or it is big, or tapped. `look`: where to look (gaze()), or null.
 * `shape`: which shape (a ball glances less far than the rest). `compact`: a small bubble. `lead`: the pointer leads:
 * the clip fades to a slight sway while it looks, and starts no full turn (one already under way goes on round).
 */
export function faceStep(f: Face, now: number, playing: boolean, look: [number, number] | null, shape: BubbleShape, compact: boolean, lead = false) {
  const dt = Math.min(100, Math.max(0, now - f.last));
  f.last = now;
  const k = 1 - 0.86 ** (dt / (1000 / 60));
  const want = playing || now < f.playUntil;
  // half way round a full turn it goes all the way round before it leaves: dropped there, the eyes would jump
  const turning = f.mode === "clip" && midClip(f, now, compact) && shows(f.spin - 360 * Math.round(f.spin / 360));
  if (want && (f.mode === "rest" || f.mode === "out")) {
    f.mode = "in";
    f.from = [...f.pose];
    f.t0 = now;
  } else if (!want && (f.mode === "in" || f.mode === "clip") && !turning) {
    f.mode = "out";
    f.from = [...f.pose];
    f.t0 = now;
  }
  // a clip that is over hands on to the next. One that starts in another pose than this one ended in is turned into
  // on the bridge in, from that end pose and from the moment it ended
  while (f.mode === "clip" && !midClip(f, now, compact)) {
    const ended = clipOf(f, compact);
    const end = clipPose(ended, ended.d);
    f.clipT0 += ended.d * 1000;
    f.seq = (f.seq + 1) % sequenceOf(compact).length;
    f.fired = 0;
    if (clipPose(clipOf(f, compact), 0).some((v, i) => shows(v - end[i]))) {
      f.mode = "in";
      f.from = end;
      f.t0 = f.clipT0;
    }
  }
  if (f.mode !== "clip") f.spin = 0;
  if (f.mode === "in") {
    const e = bezier((now - f.t0) / BRIDGE_MS);
    f.pose = lerpPose(f.from, clipPose(clipOf(f, compact), 0), e);
    if (now - f.t0 >= BRIDGE_MS) {
      f.mode = "clip";
      f.clipT0 = now;
      f.fired = 0;
    }
  } else if (f.mode === "clip") {
    const c = clipOf(f, compact);
    const t = (now - f.clipT0) / 1000;
    const turn = clipTurn(c, t);
    f.pose = turn.pose;
    f.spin = turn.spin;
    while (f.fired < c.blinks.length && t >= c.blinks[f.fired]) {
      f.blinkT0 = now;
      f.fired++;
    }
  } else if (f.mode === "out") {
    const e = bezier((now - f.t0) / BRIDGE_MS);
    f.pose = lerpPose(f.from, f.home, e);
    if (now - f.t0 >= BRIDGE_MS) {
      f.mode = "rest";
      f.pose = [...f.home];
    }
  } else f.pose = [...f.home];
  // the gaze: eased toward the point while there is one, and held while it is playing. From rest it starts on the point
  // (the hold alone eases it in); after the point is gone it lets go of the look it had, so nothing jumps
  if (look && want) {
    const g = lead ? GAZE.lead : EYES[shape].ball ? GAZE.ball : GAZE.other;
    const e = f.hold === 0 ? 1 : k;
    f.gx += (look[0] - f.gx) * e;
    f.gy += (look[1] - f.gy) * e;
    f.yaw += (g.yaw - f.yaw) * e;
    f.pitch += (g.pitch - f.pitch) * e;
    f.led += ((lead ? 1 : 0) - f.led) * e;
  }
  f.hold += ((look && want ? 1 : 0) - f.hold) * k;
  if (f.hold < 0.002 && !(look && want)) f.hold = 0;
  const led = f.led * f.hold;
  const sway = 1 - (1 - LEAD_SWAY) * led;
  // a full turn is taken whole or not at all, decided before it starts: held back half way, an eye would jump
  if (!shows(f.spin - 360 * Math.round(f.spin / 360))) f.noTurn = led > 0.5;
  if (f.noTurn) f.spin = 0;
  f.out = [f.pose[0] * sway + f.yaw * f.gx * f.hold, f.pose[1] * sway + f.pitch * f.gy * f.hold, f.pose[2] * sway];
}

/** how shut the eyes are now */
export const blinkClosed = (f: Face, now: number) => blinkAt(now - f.blinkT0);

/** Is it still turning, gazing or blinking? (A resting face sleeps until something wakes it.) */
export function faceMoving(f: Face, now: number): boolean {
  return f.mode !== "rest" || f.hold > 0 || now - f.blinkT0 < BLINK_MS + 20;
}

export type { BubbleShape };
