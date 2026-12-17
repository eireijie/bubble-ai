/*
 * The maths behind a bubble's face (2026-11-30, canvas "Agents that follow you and react", approved).
 * Pure: no DOM, no clock. The shared loop (bubbleLoop.ts) and the iPhone (BubbleMotion.swift) use the
 * same numbers.
 *
 * The face is two eyes on a sphere the size of the bubble: each eye sits 16° left or right of centre
 * and 4° up. Turning the face (yaw, pitch) slides the eyes across the bubble, squeezes them as they
 * reach the edge and fades them as they go round the back. Roll tips the face.
 */

import { REST_POSE } from "./bubbleFace.ts";

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;
export const TAU = Math.PI * 2;

/** yaw, pitch, roll in degrees, and a scale (kept at 1; it rides along when poses are blended) */
export type Pose = [number, number, number, number];

/** at rest: face turned up and to the right, rolled (bubbleFace.ts REST_LOOK) */
export const REST: Pose = [REST_POSE[0], REST_POSE[1], REST_POSE[2], 1];
/** facing you */
export const FRONT: Pose = [0, 0, 0, 1];
/** rolled forward and down-left, as it shrinks into the three dots */
export const TUMBLE: Pose = [-30, -26, -28, 1];
/** leaning in while it types */
export const LEAN: Pose = [9, 7, 3, 1];

/** how far a hovered small bubble turns toward the pointer, and a big one following it anywhere */
export const SMALL_FOLLOW = { yaw: 26, pitch: 19 };
export const BIG_FOLLOW = { yaw: 24, pitch: 18 };
/** at or above this size (px) a bubble is "big": it follows the pointer anywhere and idles */
export const BIG_AT = 96;
/** a big bubble holds where it looked this long after the pointer last moved (ms) */
export const HOLD_MS = 2500;
/** after typing stops, a big bubble keeps looking at the box this long (ms) */
export const TYPING_MS = 1200;

/** the eyes the wear is laid out for: where the pills are facing you (bubbleFace.ts FACE: 18.2° either side of centre, just under the equator), 11% wide and 17% tall of the bubble */
export const EYE_LON = 18.2;
export const EYE_LAT = -0.5;
export const EYE_W = 0.11;
export const EYE_H = 0.17;
/** how far out on the sphere the eyes sit (a hair inside the rim) */
const SURFACE = 0.98;

export const clamp1 = (n: number) => Math.max(-1, Math.min(1, n));
export const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
/** smoothstep */
export function ss(u: number): number {
  u = clamp01(u);
  return u * u * (3 - 2 * u);
}
export function lerpPose(a: Pose, b: Pose, u: number): Pose {
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u, a[3] + (b[3] - a[3]) * u];
}
/** Gaze and hold ease by this much per frame (60 fps), pose by `POSE_EASE`: `1 − k^(dt·60)` */
export const GAZE_EASE = 0.86;
export const POSE_EASE = 0.6;
export const easeK = (base: number, dt: number) => 1 - Math.pow(base, dt * 60);

/** A value from keyframes [time, value], smoothstepped between them. */
export function keyed(keys: readonly (readonly [number, number])[], t: number): number {
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const a = keys[i - 1];
      const b = keys[i];
      return a[1] + (b[1] - a[1]) * ss((t - a[0]) / (b[0] - a[0]));
    }
  }
  return keys[keys.length - 1][1];
}

/** How shut the eyes are `s` seconds into a blink: 0 open, 1 shut (0.26 s in all). */
export function blinkS(s: number): number {
  if (s < 0 || s >= 0.26) return 0;
  if (s < 0.095) return ss(s / 0.095);
  if (s < 0.128) return 1;
  return 1 - ss((s - 0.128) / 0.13);
}
export function blinkAt(list: readonly number[], t: number): number {
  let m = 0;
  for (const at of list) m = Math.max(m, blinkS(t - at));
  return m;
}
/** a big bubble's own blinks come every 2.8–6.5 s */
export const nextBlinkIn = (rand = Math.random()) => 2.8 + rand * 3.7;

export interface Clip {
  d: number;
  yaw: readonly (readonly [number, number])[];
  pitch: readonly (readonly [number, number])[];
  roll: readonly (readonly [number, number])[];
  s: readonly (readonly [number, number])[];
  blinks: readonly number[];
}
/** What a big bubble does on its own: B looks about a little, D looks up-right, then across to the left */
export const CLIPS: Record<"B" | "D", Clip> = {
  B: { d: 4, yaw: [[0, 0], [1.6, -8.7], [2.5, 5.7], [3.46, 0], [4, 0]], pitch: [[0, 0], [1.6, 2.5], [2.9, -1.5], [4, 0]], roll: [[0, 0], [1.6, -2], [2.5, 1.5], [4, 0]], s: [[0, 1], [1.6, 1.05], [3.84, 1], [4, 1]], blinks: [1.48, 3.46] },
  D: { d: 6, yaw: [[0, 0], [0.7, 10], [2.2, 10], [2.6, 2], [3.6, 2], [4.1, -18], [5.3, -18], [6, 0]], pitch: [[0, 0], [0.7, 16], [2.2, 16], [2.6, 4], [3.6, 4], [4.1, -5], [5.3, -5], [6, 0]], roll: [[0, 0], [0.7, 6], [2.2, 6], [2.6, 5], [3.6, 5], [4.1, -7], [5.3, -7], [6, 0]], s: [[0, 1], [3, 1.03], [6, 1]], blinks: [0.59, 2.07, 2.37, 4.25] },
};
export const IDLE_LIST: readonly ("B" | "D")[] = ["B", "D", "B", "B"];
export const IDLE_TOTAL = IDLE_LIST.reduce((n, k) => n + CLIPS[k].d, 0);

/** Where a big bubble is in its idle loop `t` seconds in (any t; it loops): the clip, and how far into it. */
export function idleAt(t: number): { clip: Clip; t: number } {
  let u = ((t % IDLE_TOTAL) + IDLE_TOTAL) % IDLE_TOTAL;
  for (const k of IDLE_LIST) {
    if (u < CLIPS[k].d) return { clip: CLIPS[k], t: u };
    u -= CLIPS[k].d;
  }
  return { clip: CLIPS.B, t: 0 };
}

type V3 = [number, number, number];
function rot(v: V3, cy: number, sy: number, cp: number, sp: number): V3 {
  const x1 = v[0] * cy + v[2] * sy;
  const z1 = -v[0] * sy + v[2] * cy;
  return [x1, v[1] * cp + z1 * sp, -v[1] * sp + z1 * cp];
}

/** A point on the face, projected: where it lands in the bubble's box (fractions, 0–1, y down) and how far it faces you (z). */
function onSphere(lonDeg: number, latDeg: number, cy: number, sy: number, cp: number, sp: number): { x: number; y: number; z: number } {
  const lon = lonDeg * D2R;
  const lat = latDeg * D2R;
  const n = rot([Math.sin(lon) * Math.cos(lat), Math.sin(lat), Math.cos(lon) * Math.cos(lat)], cy, sy, cp, sp);
  return { x: 0.5 + n[0] * 0.5 * SURFACE, y: 0.5 - n[1] * 0.5 * SURFACE, z: n[2] };
}

export interface EyeProjection {
  /** the eye's centre in the bubble's box, as fractions of its size */
  x: number;
  y: number;
  /** foreshortening: how wide and tall it looks against its size facing you */
  sx: number;
  sy: number;
  /** its tilt in degrees */
  angle: number;
  /** fades as it goes round the edge */
  opacity: number;
}

export interface FaceProjection {
  eyes: [EyeProjection, EyeProjection];
  /** the glass's bright centre moves with the face (% of the box) and the rainbow rim turns with yaw (deg) */
  glassX: number;
  glassY: number;
  rimTurn: number;
  /** a 2D matrix [a, b, c, d, e, f] (fractions of the box) that carries the mouth and face wear along with the eyes */
  wear: [number, number, number, number, number, number];
  /** how much the middle of the face still faces you, for the mouth and glasses */
  wearOpacity: number;
}

/** the eyes' centres facing you: 34.7% and 65.3% across, 50.4% down (bubble.css .bub-e, BubbleParts EYE_L/EYE_R/EYE_Y) */
export const EYE_REST = (() => {
  const l = onSphere(-EYE_LON, EYE_LAT, 1, 0, 1, 0);
  const r = onSphere(EYE_LON, EYE_LAT, 1, 0, 1, 0);
  return [
    { x: l.x, y: l.y },
    { x: r.x, y: r.y },
  ] as const;
})();
/** where the mouth sits (BubbleParts MOUTH_Y = 62%), as a point on the sphere straight below the eyes */
const MOUTH_LAT = Math.asin((0.5 - 0.62) / (0.5 * SURFACE)) * R2D;

const fade = (z: number) => clamp01(z / 0.18);

/**
 * The face turned by `yaw` (right +), `pitch` (up +) and tipped by `roll` (clockwise +, degrees).
 * Roll here turns the face only; a round bubble turns its whole body instead (it looks the same) and passes 0.
 */
export function projectFace(yaw: number, pitch: number, roll = 0): FaceProjection {
  const ps = yaw * D2R;
  const th = pitch * D2R;
  const cy = Math.cos(ps);
  const sy = Math.sin(ps);
  const cp = Math.cos(th);
  const sp = Math.sin(th);
  const cr = Math.cos(roll * D2R);
  const sr = Math.sin(roll * D2R);
  // tip about the middle of the box
  const tip = (x: number, y: number) => [0.5 + (x - 0.5) * cr - (y - 0.5) * sr, 0.5 + (x - 0.5) * sr + (y - 0.5) * cr] as const;
  const lat = EYE_LAT * D2R;
  const eyes = [-1, 1].map((side) => {
    const lon = side * EYE_LON * D2R;
    const c = onSphere(side * EYE_LON, EYE_LAT, cy, sy, cp, sp);
    const tH = rot([Math.cos(lon), 0, -Math.sin(lon)], cy, sy, cp, sp);
    const tV = rot([-Math.sin(lon) * Math.sin(lat), Math.cos(lat), -Math.cos(lon) * Math.sin(lat)], cy, sy, cp, sp);
    const [x, y] = tip(c.x, c.y);
    return { x, y, sx: Math.hypot(tH[0], tH[1]), sy: Math.hypot(tV[0], tV[1]), angle: Math.atan2(-tH[1], tH[0]) * R2D + roll, opacity: fade(c.z) };
  }) as [EyeProjection, EyeProjection];
  const front = rot([0, 0, 1], cy, sy, cp, sp);
  // the wear follows the eyes and the mouth: the matrix that takes them from facing you to where they are now
  const m = onSphere(0, MOUTH_LAT, cy, sy, cp, sp);
  const [mx, my] = tip(m.x, m.y);
  const a0 = EYE_REST[0];
  const b0 = EYE_REST[1];
  const c0 = { x: 0.5, y: 0.62 };
  const ux = b0.x - a0.x; // the eyes' line is level facing you, so the source basis is triangular
  const vx = c0.x - a0.x;
  const vy = c0.y - a0.y;
  const du = [eyes[1].x - eyes[0].x, eyes[1].y - eyes[0].y];
  const dv = [mx - eyes[0].x, my - eyes[0].y];
  // [du dv] · inverse([[ux, vx], [0, vy]])
  const a = du[0] / ux;
  const b = du[1] / ux;
  const c = (dv[0] - a * vx) / vy;
  const d = (dv[1] - b * vx) / vy;
  const e = eyes[0].x - (a * a0.x + c * a0.y);
  const f = eyes[0].y - (b * a0.x + d * a0.y);
  return {
    eyes,
    glassX: 50 + front[0] * 16,
    glassY: 54 - front[1] * 14,
    rimTurn: yaw * 0.8,
    wear: [a, b, c, d, e, f],
    wearOpacity: fade(onSphere(0, EYE_LAT, cy, sy, cp, sp).z),
  };
}

/** A squashy hop `u` (0–1) of the way through: how high (fraction of the radius) and the squash. */
export function bounce(u: number): { lift: number; sx: number; sy: number } {
  const air = Math.sin(Math.PI * u);
  const ground = Math.max(0, 1 - u / 0.15) + Math.max(0, (u - 0.85) / 0.15);
  return { lift: 0.3 * air, sx: 1 + 0.08 * ground - 0.04 * air, sy: 1 - 0.1 * ground + 0.06 * air };
}

/** A poke (a click or press on a bubble): spin, then a bounce, then a nod, in turn. Seconds each. */
export const POKES = ["spin", "bounce", "nod"] as const;
export type Poke = (typeof POKES)[number];
export const POKE_D: Record<Poke, number> = { spin: 0.9, bounce: 0.62, nod: 0.5 };
/** A full turn eased in and out, `u` of the way through (degrees) */
export const spinYaw = (u: number) => (360 * (1 - Math.cos(Math.PI * clamp01(u)))) / 2;
export const nodPitch = (u: number) => -16 * Math.pow(Math.sin(Math.PI * clamp01(u)), 2);

/**
 * The three tiny bubbles while an agent works, `t` seconds in: each rises and sinks on its own beat
 * (1.2 s, 0.12 of the size), stretches a little going up and squashes at the bottom, and drifts a touch
 * sideways. `spread` (0–1) is how far apart they still are from where the bubble was (1 at the start of
 * the shrink). Fractions of the bubble's size.
 */
export function dotAt(i: number, t: number | null, spread: number): { x: number; y: number; sx: number; sy: number } {
  const off = (1 - i) * 0.29 * spread;
  if (t == null) return { x: off, y: 0, sx: 1, sy: 1 };
  const ph = (TAU * t) / 1.2 - i * 0.95;
  const v = Math.cos(ph);
  return { x: off + Math.sin(ph * 0.5 + i) * 0.015, y: -Math.sin(ph) * 0.12, sx: 1 - 0.07 * v, sy: 1 + 0.07 * v };
}
