/*
 * The bubble's face (2026-12-15, owner-approved "board B"): two near-black pills on the bubble's own
 * sphere, turned up and to the right at rest, facing you while the pointer is over the bubble.
 * Pure: no DOM, no clock (time is passed in, in ms; randomness is passed in). The shared loop
 * (bubbleLoop.ts) moves it; the iPhone (BubbleMotion.swift) has the same numbers.
 *
 * A look is where the face points (lx, ly: −1…1 across and up, the rest follows from the unit
 * sphere) and a twist `tw` (degrees) of the face about its own axis. Each eye is a point on the
 * sphere 18.2° either side of the middle; the look turns the sphere, and the pill is drawn as the
 * little tangent patch it is: it narrows as it goes toward the rim.
 */

import type { BubbleShape } from "@bubble-ai/core/src/appearance.ts";

export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;

/** the eyes on the sphere: 18.2° either side of the middle (36.4° apart), just under the equator; pill size as a fraction of the glass's radius */
export const FACE = { lon: 18.2, lat: -0.5, w: 0.259, l: 0.564 };
/** at rest: turned up and to the right, the face rolled 29.5° */
export const REST_LOOK = { lx: 0.355, ly: 0.465, tw: 29.5 };
/**
 * How a resting face stays alive (the Grok Bot's: small saccades every 0.5-2 s, a blink that squashes the eyes to dashes
 * for about a frame every few seconds, at every size). A drift moves the look up to `x` across and `y` up either side
 * of rest, in about 45 ms; a blink is one square dip `ms` long, which is two frames at 60 fps, so it still shows at 30.
 */
export const DRIFT = { x: 0.06, y: 0.05, minMs: 500, maxMs: 2000, tau: 45 };
export const BLINK = { ms: 33, minMs: 3000, maxMs: 6000 };
/** the approved glass radius in the bubble's box (fraction of its size): the sphere the board's pills were measured on. Each shape's own, smaller radius is in FACE_FIT below. */
export const FACE_R = 0.49;

/**
 * Each shape's own face layout (2026-12-17, "adapt to the shape"): where the face sits on the body
 * (cx, cy, fractions of the bubble's box), how big the face is against the approved one (s: 1 is
 * the board's face, 0.9 the same face 10% smaller: the eyes, their spacing and the wear all scale
 * together), how far the face may lean (g: 1 turns as far as the board's face; 0.4 turns 40% as
 * far, so the rest pose sits nearer the middle and the pills have room), how much of the roll it
 * keeps (gr), and the gap in front of the rim's inner edge (as a fraction of the bubble) that the
 * fit was made with. Fitted per shape from its real outline at 24, 52 and 150px (FIT_AT) and
 * eased between them (faceFit). bubbleFit.test.ts holds the outlines and checks every pose.
 */
export interface FaceFit {
  cx: number;
  cy: number;
  s: number;
  g: number;
  gr: number;
  gap: number;
  /** the furthest an eye's middle may be from the face's middle (fraction of the bubble, before s), so a spin or a poke keeps the eyes on the body */
  reach: number;
}
/**
 * The soft rainbow rim of a round bubble (and of the balls of a small Double or Cluster), by the ball's
 * radius in px: clear inside, fading in over `a`…`b` of the radius, solid from `b` to the edge. Its widths
 * scale with the size (a fade 12% of the radius and a solid 4% of it, so a big bubble keeps the rim it
 * always had: 84% and 96%) with a floor of 1.4px of fade and 1.2px of solid, so a 24px bubble keeps a thin
 * rim that still shows as a rainbow, instead of a wide one that fills the bubble.
 */
export function softRim(R: number): { a: number; b: number } {
  const solid = Math.max(0.04 * R, 1.2);
  const fade = Math.max(0.12 * R, 1.4);
  return { a: 1 - (solid + fade) / R, b: 1 - solid / R };
}
/** bubbles up to this many px wide get the rim of a small bubble */
export const SMALL_AT = 80;
/** the sizes each shape is fitted at; between them the layout eases, outside them it holds */
export const FIT_AT = [24, 52, 150] as const;
export const FACE_FIT: Record<BubbleShape, [FaceFit, FaceFit, FaceFit]> = {
  round: [{ cx: 0.5, cy: 0.52, s: 1, g: 0.4, gr: 1, gap: 0.08, reach: 0.284 }, { cx: 0.5, cy: 0.52, s: 1, g: 0.5, gr: 1, gap: 0.08, reach: 0.312 }, { cx: 0.5, cy: 0.52, s: 1, g: 0.5, gr: 1, gap: 0.08, reach: 0.312 }],
  squircle: [{ cx: 0.5, cy: 0.54, s: 1, g: 0.7, gr: 0, gap: 0.08, reach: 0.34 }, { cx: 0.5, cy: 0.54, s: 1, g: 0.85, gr: 0, gap: 0.08, reach: 0.375 }, { cx: 0.5, cy: 0.52, s: 1, g: 0.85, gr: 1, gap: 0.08, reach: 0.398 }],
  egg: [{ cx: 0.5, cy: 0.56, s: 1, g: 0.4, gr: 0.5, gap: 0.07, reach: 0.276 }, { cx: 0.5, cy: 0.56, s: 1, g: 0.4, gr: 1, gap: 0.08, reach: 0.284 }, { cx: 0.5, cy: 0.56, s: 1, g: 0.5, gr: 1, gap: 0.08, reach: 0.312 }],
  drop: [{ cx: 0.5, cy: 0.6, s: 1, g: 0.25, gr: 0.5, gap: 0.06, reach: 0.233 }, { cx: 0.5, cy: 0.6, s: 1, g: 0.4, gr: 1, gap: 0.04, reach: 0.284 }, { cx: 0.5, cy: 0.6, s: 1, g: 0.4, gr: 1, gap: 0.06, reach: 0.284 }],
  blob: [{ cx: 0.5, cy: 0.51, s: 1, g: 0.5, gr: 1, gap: 0.08, reach: 0.312 }, { cx: 0.5, cy: 0.53, s: 1, g: 0.6, gr: 0.5, gap: 0.08, reach: 0.329 }, { cx: 0.5, cy: 0.53, s: 1, g: 0.7, gr: 0.5, gap: 0.08, reach: 0.354 }],
  capsule: [{ cx: 0.48, cy: 0.5, s: 1, g: 0.4, gr: 0, gap: 0.04, reach: 0.263 }, { cx: 0.48, cy: 0.5, s: 1, g: 0.4, gr: 0, gap: 0.06, reach: 0.263 }, { cx: 0.48, cy: 0.5, s: 1, g: 0.4, gr: 0, gap: 0.07, reach: 0.263 }],
};
export function faceFit(shape: BubbleShape, size: number): FaceFit {
  const f = FACE_FIT[shape];
  if (size <= FIT_AT[0]) return f[0];
  if (size >= FIT_AT[2]) return f[2];
  const i = size < FIT_AT[1] ? 0 : 1;
  const t = (size - FIT_AT[i]) / (FIT_AT[i + 1] - FIT_AT[i]);
  const m = (k: keyof FaceFit) => f[i][k] + (f[i + 1][k] - f[i][k]) * t;
  return { cx: m("cx"), cy: m("cy"), s: m("s"), g: m("g"), gr: m("gr"), gap: m("gap"), reach: m("reach") };
}

/**
 * A shape's lean: the look's angle from straight ahead is scaled by `g` (and the twist by `gr`), eased back to
 * 1 as the angle goes from 52° to 90° so a spin still goes all the way round, with no jump where it passes the
 * side. g = gr = 1 is the board's face.
 */
export function gainLook(g: number, gr: number, lx: number, ly: number, lz: number, tw: number): { lx: number; ly: number; lz: number; tw: number } {
  const th = Math.acos(Math.max(-1, Math.min(1, lz)));
  if (th < 1e-6) return { lx, ly, lz, tw: tw * gr };
  const t = Math.max(0, Math.min(1, (th - 0.9) / (Math.PI / 2 - 0.9)));
  const sm = t * t * (3 - 2 * t);
  const th2 = th * (g + (1 - g) * sm);
  const k = Math.sin(th2) / Math.sin(th);
  return { lx: lx * k, ly: ly * k, lz: Math.cos(th2), tw: tw * (gr + (1 - gr) * sm) };
}
/** An eye's middle (x, y from the sphere times its radius) held within `reach` of the face's middle. */
export function reachClamp(x: number, y: number, reach: number): [number, number] {
  const d = Math.hypot(x, y);
  return d <= reach ? [x, y] : [(x * reach) / d, (y * reach) / d];
}
/** the same on a pose (yaw, pitch, roll in degrees) */
export function gainPose(g: number, gr: number, yaw: number, pitch: number, roll: number): [number, number, number] {
  if (g === 1 && gr === 1) return [yaw, pitch, roll];
  const k = poseToLook(yaw, pitch, roll);
  const o = gainLook(g, gr, k.lx, k.ly, k.lz, k.tw);
  // at the side and round the back nothing is leaned: keep the pose as it is (only the roll's gain, which is 1 there)
  if (k.lz <= 0) return [yaw, pitch, -o.tw];
  return [Math.atan2(o.lx, Math.hypot(o.ly, o.lz)) * R2D, Math.atan2(o.ly, o.lz) * R2D, -o.tw];
}

type V3 = [number, number, number];
type M3 = [V3, V3, V3];

/**
 * The turn that takes straight ahead to the look (the shortest way), after twisting the face `twDeg`
 * about its own axis. `lz` is how far the look points at you (default: the rest of the unit vector;
 * negative once a spin has taken the face round the back).
 */
export function lookRot(lx: number, ly: number, twDeg: number, lz = Math.sqrt(Math.max(0, 1 - lx * lx - ly * ly))): M3 {
  let ax = -ly;
  let ay = lx;
  const s = Math.hypot(ax, ay);
  const c = lz;
  const t = twDeg * D2R;
  const ct = Math.cos(t);
  const st = Math.sin(t);
  const T: M3 = [[ct, -st, 0], [st, ct, 0], [0, 0, 1]];
  let A: M3;
  if (s < 1e-9) A = c < 0 ? [[-1, 0, 0], [0, 1, 0], [0, 0, -1]] : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  else {
    ax /= s;
    ay /= s;
    const k = 1 - c;
    A = [[c + ax * ax * k, ax * ay * k, ay * s], [ax * ay * k, c + ay * ay * k, -ax * s], [-ay * s, ax * s, c]];
  }
  const M: M3 = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let q = 0; q < 3; q++) M[i][j] += A[i][q] * T[q][j];
  return M;
}
const mv = (M: M3, v: V3): V3 => [M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2], M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2], M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]];

export interface PillEye {
  /** centre on the unit sphere, y down; z is how far it faces you */
  x: number;
  y: number;
  z: number;
  /** the pill's own axes as a CSS matrix(a, b, c, d): `c` and `d` carry the blink */
  a: number;
  b: number;
  c: number;
  d: number;
}

/** The two pills for a look. `open` (0…1) squashes them for a blink (1 = open). */
export function pillEyes(lx: number, ly: number, tw: number, open = 1, lz?: number): [PillEye, PillEye] {
  const M = lookRot(lx, ly, tw, lz);
  const ph = FACE.lat * D2R;
  return [-1, 1].map((sd) => {
    const la = sd * FACE.lon * D2R;
    const E = mv(M, [Math.cos(ph) * Math.sin(la), Math.sin(ph), Math.cos(ph) * Math.cos(la)]);
    const U = mv(M, [Math.cos(la), 0, -Math.sin(la)]);
    const V = mv(M, [-Math.sin(ph) * Math.sin(la), Math.cos(ph), -Math.sin(ph) * Math.cos(la)]);
    return { x: E[0], y: -E[1], z: E[2], a: U[0], b: -U[1], c: -V[0] * open, d: V[1] * open };
  }) as [PillEye, PillEye];
}

/** the pills fade as they go round the edge or the back */
export const pillOpacity = (z: number) => Math.max(0, Math.min(1, z / 0.12));

/** The look the loop's pose (yaw and pitch in degrees, roll clockwise +) means, and back. Spins keep a look at your back (lz < 0). */
export function poseToLook(yaw: number, pitch: number, roll: number): { lx: number; ly: number; lz: number; tw: number } {
  const y = yaw * D2R;
  const p = pitch * D2R;
  return { lx: Math.sin(y), ly: Math.cos(y) * Math.sin(p), lz: Math.cos(y) * Math.cos(p), tw: -roll };
}
export function lookToPose(lx: number, ly: number, tw: number): [number, number, number] {
  const lz = Math.sqrt(Math.max(0, 1 - lx * lx - ly * ly));
  return [Math.atan2(lx, Math.hypot(ly, lz)) * R2D, Math.atan2(ly, lz) * R2D, -tw];
}
export const REST_POSE = lookToPose(REST_LOOK.lx, REST_LOOK.ly, REST_LOOK.tw);

// ---- turns: each of the three numbers has its own curve (the measured ones) ----

/** a quadratic ease-out over `dur` ms after `delay` */
export interface Quad {
  k: "q";
  from: number;
  to: number;
  t0: number;
  dur: number;
  delay: number;
}
/** an exponential approach with time constant `tau` ms */
export interface Expo {
  k: "e";
  from: number;
  to: number;
  t0: number;
  tau: number;
}
export type Curve = Quad | Expo;
export const tq = (from: number, to: number, t0: number, dur: number, delay = 0): Curve => ({ k: "q", from, to, t0, dur, delay });
export const te = (from: number, to: number, t0: number, tau: number): Curve => ({ k: "e", from, to, t0, tau });

export function tv(c: Curve, now: number): number {
  if (c.k === "q") {
    const p = Math.max(0, Math.min(1, (now - c.t0 - c.delay) / c.dur));
    return c.from + (c.to - c.from) * (1 - (1 - p) * (1 - p));
  }
  return c.to + (c.from - c.to) * Math.exp(-Math.max(0, now - c.t0) / c.tau);
}
/** has this curve arrived (close enough that nothing visible is left)? */
export function arrived(c: Curve, now: number): boolean {
  if (c.k === "q") return now - c.t0 - c.delay >= c.dur;
  return Math.abs(c.from - c.to) * Math.exp(-Math.max(0, now - c.t0) / c.tau) < 0.0015;
}

export interface Face {
  lx: Curve;
  ly: Curve;
  tw: Curve;
  /** "rest", "follow" (the pointer is over it) or "script" (a tap) */
  mode: "rest" | "follow" | "script";
  /** a tap holds it facing you until then (ms) */
  busy: number;
  /** the next drift (a small jump of where it looks), the next blink, and when the current blink started (ms) */
  nextGl: number;
  nextBl: number;
  blT: number;
}

export const faceCur = (b: Face, now: number): [number, number, number] => [tv(b.lx, now), tv(b.ly, now), tv(b.tw, now)];

/** face you: sideways in 290 ms, up and the twist settle fast */
export function turnTo(b: Face, now: number, tx: number, ty: number) {
  const c = faceCur(b, now);
  b.lx = tq(c[0], tx, now, 290);
  b.ly = te(c[1], ty, now, 78);
  b.tw = te(c[2], 0, now, 72);
}
/** keep looking at a moving point */
export function follow(b: Face, now: number, tx: number, ty: number) {
  const c = faceCur(b, now);
  b.lx = te(c[0], tx, now, 80);
  b.ly = te(c[1], ty, now, 80);
  b.tw = te(c[2], 0, now, 72);
}
/** back to rest in 370 ms: sideways first, then up, the roll last */
export function toRest(b: Face, now: number) {
  const c = faceCur(b, now);
  b.lx = tq(c[0], REST_LOOK.lx, now, 200);
  b.ly = tq(c[1], REST_LOOK.ly, now, 370);
  b.tw = tq(c[2], REST_LOOK.tw, now, 270, 33);
}

/** A face at rest. The first drift and blink come at their own random times so a row of bubbles never moves together. */
export function freshFace(now: number, rand: () => number = Math.random): Face {
  const still = (v: number) => te(v, v, 0, 1);
  return {
    lx: still(REST_LOOK.lx),
    ly: still(REST_LOOK.ly),
    tw: still(REST_LOOK.tw),
    mode: "rest",
    busy: 0,
    nextGl: now + DRIFT.minMs + rand() * (DRIFT.maxMs - DRIFT.minMs),
    nextBl: now + 1000 + rand() * (BLINK.maxMs - 1000),
    blT: -1e9,
  };
}

/** Start a face from where it is now (a pose from a sequence): it eases back to rest from there. */
export function faceFrom(b: Face, now: number, lx: number, ly: number, tw: number) {
  b.lx = te(lx, lx, now, 1);
  b.ly = te(ly, ly, now, 1);
  b.tw = te(tw, tw, now, 1);
  b.mode = "script";
  b.busy = 0;
}

/**
 * Where to look for a pointer (dx, dy) px from the bubble's centre, `size` px wide: leans toward it
 * (30% of the way close by, up to 50% far off).
 */
export function aim(dx: number, dy: number, size: number): [number, number] {
  const d = Math.hypot(dx, dy) || 1e-6;
  const m = d < size / 2 + 12 ? 0.3 * Math.min(1, d / (0.6 * size)) : Math.min(0.5, 0.22 + 0.28 * Math.min(1, d / 400));
  return [(m * dx) / d, (-m * dy) / d];
}

/** Is the pointer over a bubble (its box plus 4 px)? Box: left, top, size. */
export function over(px: number, py: number, left: number, top: number, size: number): boolean {
  return px >= left - 4 && px <= left + size + 4 && py >= top - 4 && py <= top + size + 4;
}

/**
 * One step of a bubble's own behaviour. `look` is where it should look right now (the pointer is
 * over it), or null: then it rests, drifting a little every 0.5–2 s. Blinks come every 3–6 s.
 */
export function faceStep(b: Face, now: number, look: [number, number] | null, rand: () => number = Math.random) {
  if (now >= b.busy) {
    if (look) {
      if (b.mode !== "follow") {
        turnTo(b, now, look[0], look[1]);
        b.mode = "follow";
      } else if (Math.abs(look[0] - b.lx.to) > 0.01 || Math.abs(look[1] - b.ly.to) > 0.01) follow(b, now, look[0], look[1]);
    } else {
      if (b.mode !== "rest") {
        toRest(b, now);
        b.mode = "rest";
        b.nextGl = now + DRIFT.minMs;
      }
      // drift: every 0.5-2 s a small jump of where it looks, to somewhere near rest; it stays there until the next
      if (now > b.nextGl) {
        b.nextGl = now + DRIFT.minMs + rand() * (DRIFT.maxMs - DRIFT.minMs);
        const q = faceCur(b, now);
        b.lx = te(q[0], REST_LOOK.lx + (rand() * 2 - 1) * DRIFT.x, now, DRIFT.tau);
        b.ly = te(q[1], REST_LOOK.ly + (rand() * 2 - 1) * DRIFT.y, now, DRIFT.tau);
      }
    }
  }
  if (now > b.nextBl) {
    b.blT = now;
    b.nextBl = now + BLINK.minMs + rand() * (BLINK.maxMs - BLINK.minMs);
  }
}

/** A tap (no pointer): face the screen, blink, then go back (1.6 s). */
export function tapFace(b: Face, now: number) {
  b.busy = now + 1600;
  b.mode = "script";
  turnTo(b, now, 0, -0.02);
  b.blT = now + 160;
  b.nextBl = now + 5000;
}

/** How shut the eyes are (0 open, 1 shut): a blink is one square dip to dashes, `BLINK.ms` long */
export function blinkClosed(b: Face, now: number): number {
  const p = (now - b.blT) / BLINK.ms;
  return p < 0 || p >= 1 ? 0 : 1;
}
/** the pills' height factor for a blink: they squash to 12%, two dashes */
export const openFactor = (closed: number) => 1 - 0.88 * closed;

/** Is it still turning or blinking? (Otherwise the loop can sleep until `nextEventAt`.) */
export function faceMoving(b: Face, now: number): boolean {
  if (!arrived(b.lx, now) || !arrived(b.ly, now) || !arrived(b.tw, now)) return true;
  return now - b.blT < BLINK.ms + 20 && now >= b.blT - 1;
}

/** The next moment a resting face does something on its own (a drift, a blink, the end of a tap). */
export function nextEventAt(b: Face, now: number): number {
  // held by a tap: only its blink and the end of the hold matter
  if (b.busy > now) return Math.min(b.busy, b.nextBl);
  if (b.mode === "script") return now;
  return Math.min(b.nextBl, b.nextGl);
}
