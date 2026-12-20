/*
 * The bubble's eyes, built the way the Grok Bot's are (2026-12-20, read from its renderer, reimplemented here): two tall
 * capsules (a stadium, 0.26 wide and 0.57 tall at the base, flat near-black, no shine) that are not drawn on a flat face
 * but laid on the body's own surface, then turned with the body and projected, so they foreshorten and bend with it.
 * Each shape has its own seat: a ball (round, blob), a flat front face (squircle), a surface of revolution whose width
 * follows the outline (egg, drop) or a horizontal cylinder (capsule, which is Grok's "tablet"). Each shape also has its
 * own eye width, height, gap and height on the body (Grok's table, scaled by how wide our body is against theirs).
 * Pure: no DOM. The loop (bubbleLoop.ts) draws the outlines this makes; the iPhone (BubbleEyes.swift) has the same numbers.
 *
 * Coordinates: the bubble's box, in fractions of its size, with the origin at the middle and y up; an outline comes
 * back as points in the box (x right, y down, 0…1) ready to draw.
 */

import type { BubbleShape } from "@bubble-ai/core/src/appearance.ts";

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
  /** the body turns further toward a pointer on every shape but the ball (Grok: 26° and 19° against 18° and 14°) */
  ball: boolean;
}

/**
 * Grok's numbers, as it stores them: width, height, gap and shiftY in units of its body's half-size, and how wide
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
 * How far in from the body's outline the eyes ride, as a share of the body's own width at that height. Grok's eyes sit on
 * a surface a little inside the silhouette (fitted to its rest pose: 0.8 of its body's 0.945), so the pair never reaches
 * the edge when it turns; the same here.
 */
export const SEAT_INSET = 0.85;

/** a point of an eye outline (x across, y up, in the box) laid on the shape's surface */
function seatPoint(s: EyeSpec, x: number, y: number): V3 {
  const seat = s.seat;
  switch (seat.kind) {
    case "front":
      return [x, y, seat.z];
    case "sphere": {
      const yy = Math.max(-seat.R * 0.98, Math.min(seat.R * 0.98, y));
      const l = Math.sqrt(seat.R * seat.R - yy * yy) * SEAT_INSET;
      const u = Math.max(-2.6, Math.min(2.6, x / Math.max(0.06, l)));
      return [l * Math.sin(u), yy, l * Math.cos(u)];
    }
    case "revolve": {
      const yy = Math.max(seat.bottom + 0.01, Math.min(seat.top - 0.01, y));
      const l = Math.max(0.01, seat.radius(yy) * SEAT_INSET);
      const u = Math.max(-2.6, Math.min(2.6, x / Math.max(0.06, l)));
      return [l * Math.sin(u), yy, l * Math.cos(u)];
    }
    case "wrapX": {
      const xx = Math.max(seat.x0, Math.min(seat.x1, x));
      const o = 0.5 - seat.a;
      const t = Math.abs(xx) - o;
      const r = (t <= 0 ? seat.a : Math.sqrt(Math.max(0, seat.a * seat.a - t * t))) * SEAT_INSET;
      const d = Math.max(-2.6, Math.min(2.6, y / (seat.a * SEAT_INSET)));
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

/** a capsule: a stroked line `len` long (centre at 0,0, straight up) with round caps, `wid` wide; or the same lying down when it is wider than tall */
function stadium(wid: number, hei: number, n = 14): [number, number][] {
  const horizontal = hei < wid;
  const major = Math.max(wid, hei);
  const minor = Math.min(wid, hei);
  const r = minor / 2;
  const half = (major - minor) / 2;
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const a = (Math.PI * i) / n;
    pts.push([r * Math.cos(a), half + r * Math.sin(a)]);
  }
  for (let i = 0; i <= n; i++) {
    const a = Math.PI + (Math.PI * i) / n;
    pts.push([r * Math.cos(a), -half + r * Math.sin(a)]);
  }
  return horizontal ? pts.map(([x, y]) => [y, x]) : pts;
}

/** Grok's lids: how shut an eye is (0…1) takes its height toward 0.42 of its width, the width kept: a short dash */
export const DASH = 0.42;

/** the arch of a happy eye (Grok's: a thick arc, 0.32 across, 0.26 thick): the outline of the stroked arc */
function archOutline(wid: number, scale: number, n = 12): [number, number][] {
  const span = 0.16 * scale;
  const rise = 0.16 * scale;
  const half = wid / 2;
  const centre: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = (i / n) * 2 - 1;
    centre.push([span * t, -0.04 * scale + rise * (1 - t * t) * 0.78]);
  }
  const outer: [number, number][] = [];
  const inner: [number, number][] = [];
  for (let i = 0; i < centre.length; i++) {
    const a = centre[Math.max(0, i - 1)];
    const b = centre[Math.min(centre.length - 1, i + 1)];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const d = Math.hypot(dx, dy) || 1;
    const nx = -dy / d;
    const ny = dx / d;
    outer.push([centre[i][0] + nx * half, centre[i][1] + ny * half]);
    inner.push([centre[i][0] - nx * half, centre[i][1] - ny * half]);
  }
  const cap = (c: [number, number], from: [number, number]) => {
    const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
    return Array.from({ length: 7 }, (_, i) => [c[0] + half * Math.cos(a0 + (Math.PI * (i + 1)) / 8), c[1] + half * Math.sin(a0 + (Math.PI * (i + 1)) / 8)] as [number, number]);
  };
  const last = centre.length - 1;
  return [...outer, ...cap(centre[last], outer[last]), ...inner.reverse(), ...cap(centre[0], inner[inner.length - 1] ?? centre[0])];
}

/**
 * Each shape's outline, a little inside (3%), as a CSS polygon in the bubble's box: the eyes are clipped to it, so
 * however far the body turns (a spin on a drop, say) nothing of an eye is ever drawn outside the bubble.
 * Made from BUBBLE_DEFS (bubbleFit.test.ts checks them against it).
 */
export const BODY_CLIP: Record<BubbleShape, string> = {
  round: "polygon(1.5% 50.0%, 1.9% 43.7%, 3.6% 35.9%, 6.5% 28.5%, 10.6% 21.7%, 15.7% 15.7%, 21.7% 10.6%, 28.5% 6.5%, 35.9% 3.6%, 43.7% 1.9%, 50.0% 1.5%, 56.3% 1.9%, 64.1% 3.6%, 71.5% 6.5%, 78.3% 10.6%, 84.3% 15.7%, 89.4% 21.7%, 93.5% 28.5%, 96.4% 35.9%, 98.1% 43.7%, 98.5% 50.0%, 98.1% 56.3%, 96.4% 64.1%, 93.5% 71.5%, 89.4% 78.3%, 84.3% 84.3%, 78.3% 89.4%, 71.5% 93.5%, 64.1% 96.4%, 56.3% 98.1%, 50.0% 98.5%, 43.7% 98.1%, 35.9% 96.4%, 28.5% 93.5%, 21.7% 89.4%, 15.7% 84.3%, 10.6% 78.3%, 6.5% 71.5%, 3.6% 64.1%, 1.9% 56.3%)",
  squircle: "polygon(1.5% 40.3%, 1.8% 35.2%, 3.2% 29.0%, 5.5% 23.1%, 8.8% 17.7%, 12.9% 12.9%, 17.7% 8.8%, 23.1% 5.5%, 29.0% 3.2%, 35.2% 1.8%, 59.7% 1.5%, 64.8% 1.8%, 71.0% 3.2%, 76.9% 5.5%, 82.3% 8.8%, 87.1% 12.9%, 91.2% 17.7%, 94.5% 23.1%, 96.8% 29.0%, 98.2% 35.2%, 98.5% 59.7%, 98.2% 64.8%, 96.8% 71.0%, 94.5% 76.9%, 91.2% 82.3%, 87.1% 87.1%, 82.3% 91.2%, 76.9% 94.5%, 71.0% 96.8%, 64.8% 98.2%, 40.3% 98.5%, 35.2% 98.2%, 29.0% 96.8%, 23.1% 94.5%, 17.7% 91.2%, 12.9% 87.1%, 8.8% 82.3%, 5.5% 76.9%, 3.2% 71.0%, 1.8% 64.8%)",
  egg: "polygon(7.3% 57.8%, 7.7% 50.4%, 9.2% 41.4%, 11.7% 32.9%, 15.3% 25.0%, 19.8% 18.0%, 25.1% 12.0%, 31.1% 7.3%, 37.6% 3.9%, 44.4% 2.0%, 50.0% 1.5%, 55.6% 2.0%, 62.4% 3.9%, 68.9% 7.3%, 74.9% 12.0%, 80.2% 18.0%, 84.7% 25.0%, 88.3% 32.9%, 90.8% 41.4%, 92.3% 50.4%, 92.7% 57.8%, 92.3% 63.1%, 90.8% 69.6%, 88.3% 75.8%, 84.7% 81.5%, 80.2% 86.6%, 74.9% 90.9%, 68.9% 94.3%, 62.4% 96.7%, 55.6% 98.2%, 50.0% 98.5%, 44.4% 98.2%, 37.6% 96.7%, 31.1% 94.3%, 25.1% 90.9%, 19.8% 86.6%, 15.3% 81.5%, 11.7% 75.8%, 9.2% 69.6%, 7.7% 63.1%)",
  drop: "polygon(21.9% 85.9%, 18.4% 82.0%, 14.9% 76.5%, 12.3% 70.5%, 10.8% 64.2%, 10.2% 57.8%, 10.8% 51.3%, 12.3% 45.0%, 14.9% 39.0%, 18.4% 33.5%, 50.0% 1.5%, 50.0% 1.5%, 50.0% 1.5%, 50.0% 1.5%, 50.0% 1.5%, 50.0% 1.5%, 50.0% 1.5%, 50.0% 1.5%, 50.0% 1.5%, 50.0% 1.5%, 78.1% 29.6%, 81.6% 33.5%, 85.1% 39.0%, 87.7% 45.0%, 89.2% 51.3%, 89.8% 57.8%, 89.2% 64.2%, 87.7% 70.5%, 85.1% 76.5%, 81.6% 82.0%, 78.1% 85.9%, 74.2% 89.3%, 68.7% 92.8%, 62.8% 95.4%, 56.5% 97.0%, 50.0% 97.5%, 43.5% 97.0%, 37.2% 95.4%, 31.3% 92.8%, 25.8% 89.3%)",
  blob: "polygon(1.5% 46.3%, 2.0% 40.7%, 3.9% 33.8%, 7.3% 27.3%, 12.0% 21.3%, 18.0% 16.0%, 25.0% 11.5%, 32.9% 7.9%, 41.4% 5.3%, 50.4% 3.8%, 57.8% 3.4%, 63.1% 3.9%, 69.6% 5.8%, 75.8% 9.0%, 81.5% 13.5%, 86.6% 19.3%, 90.9% 26.0%, 94.3% 33.6%, 96.7% 41.8%, 98.2% 50.4%, 98.5% 57.4%, 98.1% 62.6%, 96.2% 68.8%, 93.1% 74.7%, 88.7% 80.2%, 83.2% 85.1%, 76.6% 89.2%, 69.3% 92.5%, 61.3% 94.9%, 53.0% 96.2%, 46.1% 96.6%, 40.3% 96.1%, 33.2% 94.4%, 26.4% 91.4%, 20.1% 87.1%, 14.6% 81.8%, 9.9% 75.6%, 6.1% 68.5%, 3.4% 60.9%, 1.9% 52.8%)",
  capsule: "polygon(1.5% 50.0%, 1.8% 45.1%, 3.1% 39.0%, 5.4% 33.3%, 8.6% 28.0%, 12.6% 23.3%, 17.3% 19.3%, 22.6% 16.1%, 28.3% 13.8%, 34.4% 12.5%, 60.7% 12.2%, 65.6% 12.5%, 71.7% 13.8%, 77.4% 16.1%, 82.7% 19.3%, 87.4% 23.3%, 91.4% 28.0%, 94.6% 33.3%, 96.9% 39.0%, 98.2% 45.1%, 98.5% 50.0%, 98.2% 54.9%, 96.9% 61.0%, 94.6% 66.7%, 91.4% 72.0%, 87.4% 76.7%, 82.7% 80.7%, 77.4% 83.9%, 71.7% 86.2%, 65.6% 87.5%, 39.3% 87.8%, 34.4% 87.5%, 28.3% 86.2%, 22.6% 83.9%, 17.3% 80.7%, 12.6% 76.7%, 8.6% 72.0%, 5.4% 66.7%, 3.1% 61.0%, 1.8% 54.9%)",
};

export type EyeMode = "open" | "happy" | "wink";

/**
 * The two eyes' outlines for a pose: points in the bubble's box (x right, y down, 0…1), or null for an eye that has
 * turned behind the body. `blink` (0…1) lowers the lids. Order: left eye, right eye.
 */
export function eyeOutlines(shape: BubbleShape, pose: Pose, blink = 0, mode: EyeMode = "open"): ([number, number][] | null)[] {
  const s = EYES[shape];
  const front = turn([0, 0, 1], pose)[2] > 0.03;
  const minZ = 0.012;
  return [-1, 1].map((side, i) => {
    const arch = mode === "happy" || (mode === "wink" && i === 1);
    const hh = s.h + (s.w * DASH - s.h) * Math.min(1, Math.max(0, blink));
    const local = arch ? archOutline(s.w * 1.0, s.w / 0.26) : stadium(s.w, hh);
    const cx = (side * s.gap) / 2;
    const out: [number, number][] = [];
    for (const [px, py] of local) {
      const p = seatPoint(s, cx + px, s.y + py);
      const q = turn(p, pose);
      if (s.seat.kind === "front" ? front : q[2] >= minZ) out.push([0.5 + q[0], 0.5 - q[1]]);
    }
    return out.length > 2 ? out : null;
  });
}

/** an outline as an SVG path in a 0…100 box */
export function eyePath(pts: [number, number][] | null): string {
  if (!pts) return "";
  let d = "";
  for (let i = 0; i < pts.length; i++) d += `${i ? "L" : "M"}${(pts[i][0] * 100).toFixed(2)} ${(pts[i][1] * 100).toFixed(2)}`;
  return d + "Z";
}
