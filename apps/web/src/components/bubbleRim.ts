/*
 * Keeping the eyes off the rainbow rim (2026-12-20, owner: "Keep off the rim"). The rim's inner edge is known for
 * every shape and size (the thin rim from the earlier work), so:
 *  - eyeShift() slides the pair of eyes (rigidly: same size, same spacing, same shape) just far enough, and smoothly,
 *    that neither touches the rim's inner edge, with a small gap kept. A pose that never gets near the rim is not
 *    moved at all, so a shape that never touched it keeps exactly the the reference app turn; the push is found per shape and per
 *    size from the shape's real outline.
 *  - clipPolygon() is that edge as a CSS clip for the eyes at rest. In a full turn (a spin) the clip is the body's own
 *    outline instead (eyeClip) and the slide fades out, so an eye goes over the rim to the edge and is cut flush there,
 *    like a face painted on a ball going round.
 * Pure: no DOM. The iPhone has the same numbers (BubbleRim.swift).
 */

import type { BubbleShape } from "@bubble-ai/core/src/appearance.ts";
import { BUBBLE_DEFS, type Part } from "./bubbleDefs.ts";
import { EYES, eyeOutlines, type EyeMode, type Pose } from "./bubbleEyes.ts";
import type { Mix } from "./bubbleExpr.ts";
import { softRim } from "./bubbleFace.ts";

export type Pt = [number, number];

/** CSS border-radius text ("50% 0 50% 50%", "50% 50% 50% 50% / 58% 58% 42% 42%", "999px") → [rx, ry] per corner TL, TR, BR, BL */
function radii(css: string, w: number, h: number): { rx: number[]; ry: number[] } {
  const [hs, vs = hs] = css.split("/").map((s) => s.trim().split(/\s+/));
  const four = (v: string[]) => [v[0], v[1] ?? v[0], v[2] ?? v[0], v[3] ?? v[1] ?? v[0]];
  const len = (t: string, of: number) => (t.endsWith("%") ? (parseFloat(t) / 100) * of : parseFloat(t) * 1000);
  let rx = four(hs).map((t) => len(t, w));
  let ry = four(vs).map((t) => len(t, h));
  const f = Math.min(1, w / (rx[0] + rx[1]), w / (rx[3] + rx[2]), h / (ry[0] + ry[3]), h / (ry[1] + ry[2]));
  rx = rx.map((v) => v * f);
  ry = ry.map((v) => v * f);
  return { rx, ry };
}

/** a part's outline as a polygon in the bubble's box (0…1), clockwise on screen */
export function outline(p: Part, steps = 32): Pt[] {
  const l = p.l / 100, t = p.t / 100, w = p.w / 100, h = p.h / 100;
  const { rx, ry } = radii(p.r, w, h);
  const pts: Pt[] = [];
  const arc = (cx: number, cy: number, ax: number, ay: number, a0: number, a1: number) => {
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      pts.push([cx + ax * Math.cos(a), cy + ay * Math.sin(a)]);
    }
  };
  const PI = Math.PI;
  arc(l + rx[0], t + ry[0], rx[0], ry[0], PI, 1.5 * PI);
  arc(l + w - rx[1], t + ry[1], rx[1], ry[1], 1.5 * PI, 2 * PI);
  arc(l + w - rx[2], t + h - ry[2], rx[2], ry[2], 0, 0.5 * PI);
  arc(l + rx[3], t + h - ry[3], rx[3], ry[3], 0.5 * PI, PI);
  // an arc that ends where the next begins repeats a point: drop the repeats (they have no direction)
  const clean = pts.filter((q, i) => i === 0 || Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1]) > 1e-9);
  if (Math.hypot(clean[0][0] - clean[clean.length - 1][0], clean[0][1] - clean[clean.length - 1][1]) < 1e-9) clean.pop();
  if (!p.rot) return clean;
  const mx = l + w / 2, my = t + h / 2, a = (p.rot * PI) / 180;
  return clean.map(([x, y]) => [mx + (x - mx) * Math.cos(a) - (y - my) * Math.sin(a), my + (x - mx) * Math.sin(a) + (y - my) * Math.cos(a)] as Pt);
}

export const insidePoly = (poly: Pt[], x: number, y: number) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
};
export const edgeDist = (poly: Pt[], x: number, y: number) => {
  let m = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
    const dx = x2 - x1, dy = y2 - y1;
    const k = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)));
    m = Math.min(m, Math.hypot(x - x1 - k * dx, y - y1 - k * dy));
  }
  return m;
};

/** how far in the rim's inner edge is, as a fraction of the bubble: round's soft rim at the middle of its fade, every other body its hard ring (1.2 to 2.4 px) */
export function rimInset(shape: BubbleShape, size: number): number {
  if (shape === "round") {
    const r = softRim(size / 2);
    return 0.5 * (1 - (r.a + r.b) / 2);
  }
  return Math.max(1.2, Math.min(2.4, size * 0.03)) / size;
}
/** the gap kept between an eye and the rim's inner edge: 2% of the bubble, at least 0.8 px */
export const eyeGap = (size: number) => Math.max(0.02, 0.8 / size);

const shapes = new Map<string, Pt[]>();
/** a shape's main outline (cached) */
export function bodyOutline(shape: BubbleShape): Pt[] {
  let o = shapes.get(shape);
  if (!o) shapes.set(shape, (o = outline(BUBBLE_DEFS[shape].parts[0])));
  return o;
}

/** a convex polygon moved inward by `d` (the sides' normals averaged at each corner, mitred) */
export function inset(poly: Pt[], d: number): Pt[] {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
    area += x1 * y2 - x2 * y1;
  }
  const s = area > 0 ? 1 : -1; // inward normal side
  const n = poly.length;
  return poly.map(([x, y], i) => {
    const [px, py] = poly[(i + n - 1) % n], [qx, qy] = poly[(i + 1) % n];
    const norm = (ax: number, ay: number, bx: number, by: number): Pt => {
      const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy) || 1;
      return [(-dy / l) * s, (dx / l) * s];
    };
    const a = norm(px, py, x, y), b = norm(x, y, qx, qy);
    let mx = a[0] + b[0], my = a[1] + b[1];
    const ml = Math.hypot(mx, my) || 1;
    mx /= ml;
    my /= ml;
    const c = Math.max(0.4, mx * a[0] + my * a[1]);
    return [x + (mx * d) / c, y + (my * d) / c] as Pt;
  });
}

const polys = new Map<string, Pt[]>();
/** the polygon an eye must stay inside: the outline inside the rim and `gap` */
export function keepIn(shape: BubbleShape, size: number, gap: number): Pt[] {
  const key = `${shape}|${Math.round(size * 4)}|${gap.toFixed(4)}`;
  let p = polys.get(key);
  if (!p) {
    if (polys.size > 400) polys.clear();
    polys.set(key, (p = inset(bodyOutline(shape), rimInset(shape, size) + gap)));
  }
  return p;
}

const css = (p: Pt[]) => {
  const step = Math.max(1, Math.floor(p.length / 96));
  const pts: string[] = [];
  for (let i = 0; i < p.length; i += step) pts.push(`${(p[i][0] * 100).toFixed(2)}% ${(p[i][1] * 100).toFixed(2)}%`);
  return `polygon(${pts.join(", ")})`;
};

const clips = new Map<string, string>();
/** the CSS clip for a shape's eyes at a size, resting and in small poses: the rim's inner edge (no gap), as percentages of the box (kept: every frame asks) */
export function clipPolygon(shape: BubbleShape, size: number): string {
  const key = `${shape}|${Math.round(size * 2)}`;
  let c = clips.get(key);
  if (!c) {
    if (clips.size > 400) clips.clear();
    clips.set(key, (c = css(keepIn(shape, Math.round(size * 2) / 2, 0))));
  }
  return c;
}

/** the CSS clip for a full turn: the body's own outline, so an eye goes over the rim and is cut flush at the edge */
export function outerClipPolygon(shape: BubbleShape): string {
  let c = clips.get(shape);
  if (!c) clips.set(shape, (c = css(bodyOutline(shape))));
  return c;
}

/** how far a spin (degrees) is from a whole number of turns, 0 (not turning) to 1 (well into it), smooth */
export function turnAmount(spin: number): number {
  const r = Math.abs(spin) % 360;
  const t = Math.min(1, Math.min(r, 360 - r) / 30);
  return t * t * (3 - 2 * t);
}

/** the clip for the eyes with `spin` degrees of full turn on: the outline while turning, the rim's inner edge otherwise */
export function eyeClip(shape: BubbleShape, size: number, spin: number): string {
  const r = Math.abs(spin) % 360;
  return Math.min(r, 360 - r) < 0.5 ? clipPolygon(shape, size) : outerClipPolygon(shape);
}

/** the least room any point of either eye has inside the rim's inner edge, as a fraction of the bubble (negative: in the rim); `placed`: after eyeShift, as drawn */
export function eyeRoom(shape: BubbleShape, size: number, pose: Pose, mode: EyeMode = "open", blink = 0, placed = true, expr?: Mix, lean = 0): number {
  const main = bodyOutline(shape);
  const rim = rimInset(shape, size);
  let worst = Infinity;
  for (const o of placed ? placedEyes(shape, size, pose, 0, blink, mode, expr, lean) : eyeOutlines(shape, pose, blink, mode, false, expr)) {
    if (!o) continue;
    for (const [x, y] of o) {
      const d = edgeDist(main, x, y);
      worst = Math.min(worst, (insidePoly(main, x, y) ? d : -d) - rim);
    }
  }
  return worst;
}

/** the soft floor under an eye's room d (fraction of the bubble) with gap g and knee k: d when well clear, easing to g as it nears, never below g */
const floorAt = (d: number, g: number, k: number) => (d >= g + k ? d : d <= g - k ? g : g + (d - g + k) ** 2 / (4 * k));

/** A polygon ready to be asked about many points a frame: its sides, and a circle that lies wholly inside it. */
interface Sides {
  poly: Pt[];
  x: Float64Array;
  y: Float64Array;
  dx: Float64Array;
  dy: Float64Array;
  /** one over each side's length squared */
  per: Float64Array;
  cx: number;
  cy: number;
  r: number;
}
const sided = new WeakMap<Pt[], Sides>();
function sides(poly: Pt[]): Sides {
  let s = sided.get(poly);
  if (s) return s;
  const n = poly.length;
  s = { poly, x: new Float64Array(n), y: new Float64Array(n), dx: new Float64Array(n), dy: new Float64Array(n), per: new Float64Array(n), cx: 0, cy: 0, r: 0 };
  for (let i = 0; i < n; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % n];
    s.x[i] = x1;
    s.y[i] = y1;
    s.dx[i] = x2 - x1;
    s.dy[i] = y2 - y1;
    s.per[i] = 1 / (s.dx[i] * s.dx[i] + s.dy[i] * s.dy[i] || 1);
    s.cx += x1 / n;
    s.cy += y1 / n;
  }
  s.r = insidePoly(poly, s.cx, s.cy) ? edgeDist(poly, s.cx, s.cy) : 0;
  sided.set(poly, s);
  return s;
}

/** how far inside the polygon edge a point is (negative: outside), and the way in (unit) */
function depth(s: Sides, x: number, y: number): { d: number; nx: number; ny: number } {
  let best = Infinity, ex = 0, ey = 0;
  for (let i = 0; i < s.x.length; i++) {
    const ax = x - s.x[i], ay = y - s.y[i], dx = s.dx[i], dy = s.dy[i];
    const k = Math.max(0, Math.min(1, (ax * dx + ay * dy) * s.per[i]));
    const px = ax - k * dx, py = ay - k * dy;
    // squares compare the same, and a root for every side is most of what this costs
    const q = px * px + py * py;
    if (q < best) {
      best = q;
      ex = px;
      ey = py;
    }
  }
  const dist = Math.sqrt(best), l = dist || 1;
  const sgn = insidePoly(s.poly, x, y) ? 1 : -1;
  // inward: from the point toward the nearest edge point when it is inside the outline's edge... the way in is from the edge to the point
  return { d: sgn * dist, nx: sgn * (ex / l), ny: sgn * (ey / l) };
}

/**
 * A flat face (the squircle) has little depth to turn on: 42° slides its eyes 0.2 of the half-width, where a ball's go 0.5.
 * While the pointer leads (`lean` 0…1) its face stands out this far toward the body's edge, so it looks as far as the others.
 */
const FLAT_LEAN = 0.58;
const leanOf = (shape: BubbleShape, lean: number) => (EYES[shape].seat.kind === "front" ? FLAT_LEAN * lean : 0);

const KNEE_ROOM = 0.012;
type Outlines = ([number, number][] | null)[];
/**
 * How far to slide the pair of eyes (both together, fractions of the bubble) so that neither touches the rim: each point of
 * either eye must keep `eyeGap` from the rim's inner edge, and one that gets within a knee of it is eased in, smoothly
 * (no stop, no jump). The eyes keep their size, their spacing and their shape; only where the pair sits moves, and only
 * when a turn would have put it on the rim.
 */
export function eyeShift(shape: BubbleShape, size: number, pose: Pose, mode: EyeMode = "open", expr?: Mix, lean = 0): Pt {
  return shiftOf(shape, size, eyeOutlines(shape, pose, 0, mode, false, expr, leanOf(shape, lean)));
}
/** The same for eyes already laid out (open, and not in a spin). */
function shiftOf(shape: BubbleShape, size: number, eyes: Outlines): Pt {
  const main = sides(keepIn(shape, size, 0));
  const g = eyeGap(size);
  // a point this near the middle has more room than the knee reaches, so nothing pushes it: no need to measure
  const free = main.r - (g + KNEE_ROOM), clear = free > 0 ? free * free : -1;
  let sx = 0, sy = 0;
  for (let it = 0; it < 24; it++) {
    let best = 0, bx = 0, by = 0;
    for (const o of eyes) {
      if (!o) continue;
      for (const [x, y] of o) {
        const mx = x + sx - main.cx, my = y + sy - main.cy;
        if (mx * mx + my * my <= clear) continue;
        const { d, nx, ny } = depth(main, x + sx, y + sy);
        const push = floorAt(d, g, KNEE_ROOM) - d;
        if (push > best) {
          best = push;
          bx = nx;
          by = ny;
        }
      }
    }
    if (best < 1e-5) break;
    sx += bx * best;
    sy += by * best;
  }
  return [sx, sy];
}

/** the two eyes' outlines for a pose (a spin on top of it, which only a clip at the rim holds in), slid off the rim as eyeShift says; `lean`: how much the pointer leads (0…1) */
export function placedEyes(shape: BubbleShape, size: number, pose: Pose, spin = 0, blink = 0, mode: EyeMode = "open", expr?: Mix, lean = 0): ([number, number][] | null)[] {
  // in a full turn the eyes travel to the body's outline: the slide fades out so it can't hold them back from the edge
  const turning = turnAmount(spin), k = 1 - turning;
  // how far the eyes ride out toward the body's edge: a full turn, or a flat face the pointer leads
  const lead = leanOf(shape, lean);
  const open = k > 0 ? eyeOutlines(shape, pose, 0, mode, false, expr, lead) : null;
  const [ax, ay] = open ? shiftOf(shape, size, open) : [0, 0];
  const sx = ax * k, sy = ay * k;
  // open and not turning, they are drawn just as they were measured
  const eyes = open && blink === 0 && spin === 0 ? open : eyeOutlines(shape, [pose[0] + spin, pose[1], pose[2]], blink, mode, false, expr, Math.max(turning, lead));
  return eyes.map((o) => (o ? o.map(([x, y]) => [x + sx, y + sy] as Pt) : null));
}
