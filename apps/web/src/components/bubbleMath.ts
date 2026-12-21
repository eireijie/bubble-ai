/*
 * The maths behind a bubble's face (2026-11-30, canvas "Agents that follow you and react", approved).
 * Pure: no DOM, no clock. The shared loop (bubbleLoop.ts) and the iPhone (BubbleMotion.swift) use the
 * same numbers.
 *
 * The eyes themselves are bubbleEyes.ts, and how a face behaves is bubbleFace.ts; this has the pose
 * conventions, the pokes, the dots and the glass's shine.
 */

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;
export const TAU = Math.PI * 2;

/** yaw, pitch, roll in degrees, and a scale (kept at 1; it rides along when poses are blended) */
export type Pose = [number, number, number, number];

/** at rest: face turned up and to the right, rolled (bubbleFace.ts REST_POSE) */
export const REST: Pose = [33.293, 15.896, -25.385, 1];
/** facing you */
export const FRONT: Pose = [0, 0, 0, 1];

/** at or above this size (px) a bubble is "big": it follows the pointer anywhere and idles */
export const BIG_AT = 96;
/** after typing stops, a big bubble keeps looking at the box this long (ms) */
export const TYPING_MS = 1200;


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

/** How shut the eyes are `s` seconds into a blink: 0 open, 1 shut (0.26 s in all). */
export function blinkS(s: number): number {
  if (s < 0 || s >= 0.26) return 0;
  if (s < 0.095) return ss(s / 0.095);
  if (s < 0.128) return 1;
  return 1 - ss((s - 0.128) / 0.13);
}
export interface FaceProjection {
  /** the glass's bright centre moves with the face (% of the box) and the rainbow rim turns with yaw (deg) */
  glassX: number;
  glassY: number;
  rimTurn: number;
}

/** Where the glass's shine and rim go for a pose: `yaw` (right +) and `pitch` (up +) in degrees. */
export function glassFor(yaw: number, pitch: number): FaceProjection {
  const ps = yaw * D2R;
  const th = pitch * D2R;
  // where the body's front now points: x across, y up
  const fx = Math.sin(ps) * Math.cos(th);
  const fy = Math.sin(th);
  return { glassX: 50 + fx * 16, glassY: 54 - fy * 14, rimTurn: yaw * 0.8 };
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
