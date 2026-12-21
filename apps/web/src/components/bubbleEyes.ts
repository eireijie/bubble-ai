/*
 * The bubble's eyes, built the way the reference app's are (2026-12-20, read from its renderer, reimplemented here): two tall
 * capsules (a stadium, 0.26 wide and 0.57 tall at the base, flat near-black, no shine) that are not drawn on a flat face
 * but laid on the body's own surface, then turned with the body and projected, so they foreshorten and bend with it.
 * Each shape has its own seat: a ball (round, blob), a flat front face (squircle), a surface of revolution whose width
 * follows the outline (egg, drop) or a horizontal cylinder (capsule, which is the reference app's "tablet"). Each shape also has its
 * own eye width, height, gap and height on the body (the reference app's table, scaled by how wide our body is against theirs).
 * Pure: no DOM. The loop (bubbleLoop.ts) draws the outlines this makes; the iPhone (BubbleEyes.swift) has the same numbers.
 *
 * Coordinates: the bubble's box, in fractions of its size, with the origin at the middle and y up; an outline comes
 * back as points in the box (x right, y down, 0…1) ready to draw.
 */

import type { BubbleShape } from "@bubble-ai/core/src/appearance.ts";
import { EYE_W, eyeLocal, still, type Mix } from "./bubbleExpr.ts";
export { DASH } from "./bubbleExpr.ts";

const D2R = Math.PI / 180;

export type Pose = [yaw: number, pitch: number, roll: number];

type Seat =
  | { kind: "sphere"; R: number }
  | { kind: "front"; z: number }
  | { kind: "revolve"; radius: (y: number) => number; top: number; bottom: number }
  | { kind: "wrapX"; a: number; x0: number; x1: number };

export interface EyeSpec {
  /** one eye's width and height, the distance between the two eyes' middles, and the height of their middle (y up), as fractions of the bubble */
  w: number;
  h: number;
  gap: number;
  y: number;
  seat: Seat;
  /** the body turns further toward a pointer on every shape but the ball (the reference app: 26° and 19° against 18° and 14°) */
  ball: boolean;
}

/**
 * the reference app's numbers, as it stores them: width, height, gap and shiftY in units of its body's half-size, and how wide
 * its body is (half-width in those units). `half` is our own body's half-width in the bubble's box; one unit of theirs
 * is `half / theirs` of the bubble, so the eyes keep their size against the body they sit on.
 */
const THEIRS = {
  sphere: { w: 0.2392, h: 0.5244, gap: 0.52, shift: 0.12, body: 0.945 },
  squircle: { w: 0.2392, h: 0.5244, gap: 0.5632, shift: 0.12, body: 0.936 },
  egg: { w: 0.2392, h: 0.5244, gap: 0.433664, shift: 0.113, body: 0.858 },
  teardrop: { w: 0.207792, h: 0.455544, gap: 0.452608, shift: 0.18, body: 0.77 },
  tablet: { w: 0.2132, h: 0.4674, gap: 0.587776, shift: 0.02, body: 0.998 },
} as const;

const scaled = (t: (typeof THEIRS)[keyof typeof THEIRS], half: number, onEquator = false) => {
  const k = half / t.body;
  return { w: t.w * k, h: t.h * k, gap: t.gap * k, y: onEquator ? 0 : -Math.sin(t.shift) * k, k };
};

/** the width of our egg's body at height y (y up from the middle of the box): the top is a 0.44 x 0.58 ellipse, the bottom 0.44 x 0.42, both centred 0.08 below the middle */
const eggRadius = (y: number) => {
  const c = y + 0.08;
  const v = c >= 0 ? 0.58 : 0.42;
  return 0.44 * Math.sqrt(Math.max(0, 1 - (c / v) ** 2));
};
/** our drop: a circle of radius 0.41 centred 0.08 below the middle, and straight 45° sides up to the point at the top */
const dropRadius = (y: number) => (y > 0.21 ? Math.max(0, 0.5 - y) : Math.sqrt(Math.max(0, 0.41 ** 2 - (y + 0.08) ** 2)));

const ball = scaled(THEIRS.sphere, 0.5, true);
const sq = scaled(THEIRS.squircle, 0.5);
const eg = scaled(THEIRS.egg, 0.44);
const dr = scaled(THEIRS.teardrop, 0.41);
const tb = scaled(THEIRS.tablet, 0.5);

export const EYES: Record<BubbleShape, EyeSpec> = {
  round: { ...ball, seat: { kind: "sphere", R: 0.5 }, ball: true },
  blob: { ...ball, seat: { kind: "sphere", R: 0.48 }, ball: true },
  squircle: { ...sq, seat: { kind: "front", z: 0.28 * sq.k }, ball: false },
  egg: { ...eg, seat: { kind: "revolve", radius: eggRadius, top: 0.5, bottom: -0.5 }, ball: false },
  drop: { ...dr, seat: { kind: "revolve", radius: dropRadius, top: 0.5, bottom: -0.49 }, ball: false },
  capsule: { ...tb, seat: { kind: "wrapX", a: 0.39, x0: -0.5 + 0.02, x1: 0.5 - 0.02 }, ball: false },
};

type V3 = [number, number, number];

/**
 * How far in from the body's outline the eyes ride, as a share of the body's own width at that height. the reference app's eyes sit on
 * a surface a little inside the silhouette (fitted to its rest pose: 0.8 of its body's 0.945), so the pair never reaches
 * the edge when it turns; the same here.
 */
export const SEAT_INSET = 0.85;
/** in a full turn the seat rides a hair past the outline (the clip at the outline cuts it flush), so an eye really reaches the edge on every shape */
export const SEAT_OUT = 1.04;

/** a point of an eye outline (x across, y up, in the box) laid on the shape's surface */
function seatPoint(s: EyeSpec, x: number, y: number, inset = SEAT_INSET): V3 {
  const seat = s.seat;
  switch (seat.kind) {
    case "front":
      // a flat face has no surface to ride out on: in a full turn it stands out to the body's edge instead (hypot(x, z) then passes the outline and the clip cuts it)
      return [x, y, seat.z + (0.5 - seat.z) * ((inset - SEAT_INSET) / (SEAT_OUT - SEAT_INSET))];
    case "sphere": {
      const yy = Math.max(-seat.R * 0.98, Math.min(seat.R * 0.98, y));
      const l = Math.sqrt(seat.R * seat.R - yy * yy) * inset;
      const u = Math.max(-2.6, Math.min(2.6, x / Math.max(0.06, l)));
      return [l * Math.sin(u), yy, l * Math.cos(u)];
    }
    case "revolve": {
      const yy = Math.max(seat.bottom + 0.01, Math.min(seat.top - 0.01, y));
      const l = Math.max(0.01, seat.radius(yy) * inset);
      const u = Math.max(-2.6, Math.min(2.6, x / Math.max(0.06, l)));
      return [l * Math.sin(u), yy, l * Math.cos(u)];
    }
    case "wrapX": {
      const xx = Math.max(seat.x0, Math.min(seat.x1, x));
      const o = 0.5 - seat.a;
      const t = Math.abs(xx) - o;
      const r = (t <= 0 ? seat.a : Math.sqrt(Math.max(0, seat.a * seat.a - t * t))) * inset;
      const d = Math.max(-2.6, Math.min(2.6, y / (seat.a * inset)));
      return [xx, r * Math.sin(d), r * Math.cos(d)];
    }
  }
}

/** the body turned: pitch first, then yaw, then roll (yaw right, pitch up, roll clockwise, degrees) */
function turn([x, y, z]: V3, [yaw, pitch, roll]: Pose): V3 {
  const rx = -pitch * D2R;
  const ry = yaw * D2R;
  const rz = -roll * D2R;
  const y1 = y * Math.cos(rx) - z * Math.sin(rx);
  let z1 = y * Math.sin(rx) + z * Math.cos(rx);
  const x2 = x * Math.cos(ry) + z1 * Math.sin(ry);
  const z2 = -x * Math.sin(ry) + z1 * Math.cos(ry);
  return [x2 * Math.cos(rz) - y1 * Math.sin(rz), x2 * Math.sin(rz) + y1 * Math.cos(rz), z2];
}

export type EyeMode = "open" | "happy" | "wink";

/** a distance of two outlines' nearest points, and the box test that says they are nowhere near */
const gapBetween = (A: [number, number][], B: [number, number][]) => {
  let m = Infinity;
  const seg = (P: [number, number][], q: [number, number]) => {
    let best = Infinity;
    for (let i = 0; i < P.length; i++) {
      const [x1, y1] = P[i];
      const [x2, y2] = P[(i + 1) % P.length];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const k = Math.max(0, Math.min(1, ((q[0] - x1) * dx + (q[1] - y1) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(q[0] - x1 - k * dx, q[1] - y1 - k * dy));
    }
    return best;
  };
  for (const p of A) m = Math.min(m, seg(B, p));
  for (const p of B) m = Math.min(m, seg(A, p));
  return m;
};
const inside = (P: [number, number][], x: number, y: number) => {
  let c = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) if (P[i][1] > y !== P[j][1] > y && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) c = !c;
  return c;
};
const spread = (P: [number, number][]) => {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of P) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x0, x1, y0, y1 };
};

/** How far apart two eyes are kept on the egg and the drop, whose eyes sit closest (a fraction of the bubble). */
export const EYE_APART = 0.012;

/**
 * On the egg and the drop, the two eyes shrink together (each about its own middle, down to 0.5) when a face would put them
 * against each other. Any other shape, and any pose where they stay clear, is left alone.
 */
function apart(shape: BubbleShape, out: ([number, number][] | null)[]): ([number, number][] | null)[] {
  const [L, R] = out;
  if ((shape !== "egg" && shape !== "drop") || !L || !R) return out;
  const a = spread(L);
  const b = spread(R);
  if (a.x1 + EYE_APART < b.x0 || b.x1 + EYE_APART < a.x0 || a.y1 + EYE_APART < b.y0 || b.y1 + EYE_APART < a.y0) return out;
  const near = (A: [number, number][], B: [number, number][]) => A.some(([x, y]) => inside(B, x, y)) || gapBetween(A, B) < EYE_APART;
  if (!near(L, R)) return out;
  const mid = (P: [number, number][]) => [P.reduce((s, p) => s + p[0], 0) / P.length, P.reduce((s, p) => s + p[1], 0) / P.length];
  const ml = mid(L);
  const mr = mid(R);
  const shrunk = (P: [number, number][], m: number[], f: number) => P.map(([x, y]) => [m[0] + (x - m[0]) * f, m[1] + (y - m[1]) * f] as [number, number]);
  let f = 1;
  let A = L;
  let B = R;
  while (f > 0.5 && near(A, B)) {
    f -= 0.02;
    A = shrunk(L, ml, f);
    B = shrunk(R, mr, f);
  }
  return [A, B];
}

/**
 * The two eyes' outlines for a pose: points in the bubble's box (x right, y down, 0…1), or null for an eye that has
 * turned behind the body (`all`: every point wherever it is, for the rim limit; `reach`: 0…1, how far the seat rides out from its surface inside the body to the outline, for a full turn). `blink` (0…1) lowers the lids. Order: left eye, right eye.
 * The faces come from bubbleExpr.ts: `expr` is the face (or one turning into another); without it `mode` says plain, happy or a wink.
 */
export function eyeOutlines(shape: BubbleShape, pose: Pose, blink = 0, mode: EyeMode = "open", all = false, expr?: Mix, reach = 0): ([number, number][] | null)[] {
  const s = EYES[shape];
  // in a full turn (reach 0…1) the eyes ride out to the body's own outline instead of the surface a little inside it
  const inset = SEAT_INSET + (SEAT_OUT - SEAT_INSET) * reach;
  const k = s.w / EYE_W;
  const front = turn([0, 0, 1], pose)[2] > 0.03;
  const minZ = 0.012;
  const out = [-1, 1].map((side, i) => {
    const mix: Mix = expr ?? (mode === "happy" || (mode === "wink" && i === 1) ? still("happy") : still("neutral"));
    const local = eyeLocal(i, mix, blink);
    const cx = (side * s.gap) / 2;
    const pts: [number, number][] = [];
    for (const [px, py] of local) {
      const p = seatPoint(s, cx + px * k, s.y + py * k, inset);
      const q = turn(p, pose);
      if (all || (s.seat.kind === "front" ? front : q[2] >= minZ)) pts.push([0.5 + q[0], 0.5 - q[1]]);
    }
    return pts.length > 2 ? pts : null;
  });
  return apart(shape, out);
}

/** an outline as an SVG path in a 0…100 box */
export function eyePath(pts: [number, number][] | null): string {
  if (!pts) return "";
  let d = "";
  for (let i = 0; i < pts.length; i++) d += `${i ? "L" : "M"}${(pts[i][0] * 100).toFixed(2)} ${(pts[i][1] * 100).toFixed(2)}`;
  return d + "Z";
}
