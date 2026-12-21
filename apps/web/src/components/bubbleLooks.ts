/*
 * The working looks of a bubble (2026-12-20): the body shrinks into a dot (a half turn, a springy morph) and a few small
 * parts show what it is doing. Five looks, with the reference app's numbers, written fresh. Pure: no DOM, no clock
 * (time is passed in, in seconds). The iPhone has the same numbers (BubbleLooks.swift).
 *
 *   thinking   the body is the middle of three dots; they pulse in a wave (1.4 s round)
 *   searching  rings go out from the body (1.3 s each, three at a time)
 *   waiting    five small dots circle it
 *   writing    a little pencil scribbles three strokes and takes them back (2.5 s a page)
 *   sending    a dot shoots off to the upper right (1.5 s round)
 *
 * Sizes and places are in the reference's own units, where the body's usual radius is `MARK` = 114.27; `toRadii` turns a
 * part into fractions of the body's radius. The body itself takes `core()`: how small it gets, where it sits.
 */

import { cubic } from "./bubbleExpr.ts";

export type Morph = "thinking" | "searching" | "waiting" | "writing" | "sending";
export const MORPHS: readonly Morph[] = ["thinking", "searching", "waiting", "writing", "sending"];

/** the body's usual radius in the units below */
export const MARK = 114.2705;

/** the radius the body shrinks to in each look, and how far the whole group zooms in (small bubbles only) */
export const DOT_R: Record<Morph, number> = { thinking: 22, searching: 19, waiting: 19, writing: 17, sending: 20 };
export const ZOOM: Record<Morph, number> = { thinking: 1.5, searching: 1.14, waiting: 1.14, writing: 1.18, sending: 1.12 };

/** spring rates (per s) of the three things that move in a morph: how far in, which look, the half turn; all critically damped */
export const OMEGA = { amount: 14, swap: 11, spin: 14 } as const;
/** the spring is stepped at 120 Hz, never more than 0.1 s at once */
export const SPRING_HZ = 120;
export const SPRING_MAX_DT = 0.1;
/** the face is shown while the morph is less than half in */
export const FACE_UNTIL = 0.5;
/** the body is a plain circle from this share of the morph on */
export const ROUND_AT = 0.62;
/** how long the sending look and the writing look go round (ms) */
export const SEND_MS = 1500;
export const WRITE_MS = 2500;
export const DOTS_MS = 1400;
export const RADAR_MS = 1300;

const cl = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const outCubic = (e: number) => 1 - (1 - e) ** 3;
const outBack = (e: number) => 1 + 2.70158 * (e - 1) ** 3 + 1.70158 * (e - 1) ** 2;
const inOut = (e: number) => (e < 0.5 ? 4 * e * e * e : 1 - (-2 * e + 2) ** 3 / 2);
const smooth = (e: number) => e * e * (3 - 2 * e);
const frac = (e: number) => ((e % 1) + 1) % 1;
const TAU = Math.PI * 2;

/** A critically damped spring: stepped, not solved, so a target can change in the middle of it. */
export class Spring {
  x: number;
  v = 0;
  t: number;
  constructor(public omega: number, x0 = 0) {
    this.x = this.t = x0;
  }
  step(dt: number) {
    const d = Math.min(dt, SPRING_MAX_DT);
    const n = Math.max(1, Math.ceil(d * SPRING_HZ));
    const h = d / n;
    for (let i = 0; i < n; i++) {
      this.v += (-2 * this.omega * this.v - this.omega * this.omega * (this.x - this.t)) * h;
      this.x += this.v * h;
    }
    if (!Number.isFinite(this.x) || !Number.isFinite(this.v)) {
      this.x = this.t;
      this.v = 0;
    }
  }
  snap() {
    this.x = this.t;
    this.v = 0;
  }
}

/** a part, in the units above and from the body's middle (y down) */
export type Part =
  | { type: "disc"; x: number; y: number; r: number; op: number }
  | { type: "ring"; r: number; w: number; op: number }
  | { type: "pencil"; x: number; y: number; rot: number; op: number }
  | { type: "ink"; pts: [number, number][]; w: number; op: number };

/** how far a part is from the body's middle, as fractions of the body's radius */
export const toRadii = (v: number) => v / MARK;

/** how the dots pulse: the three dots, one after another, in a wave of 1.4 s */
export function pulse(stateTime: number, idx: number, weight: number, still: boolean): { lift: number; pop: number; tone: number } {
  if (still) return { lift: 0, pop: 1, tone: 1 };
  const i = frac((stateTime * 1000) / DOTS_MS + 0.119);
  const a = Math.abs(i - idx / 3);
  const o = Math.min(a, 1 - a);
  const s = Math.exp(-(o * o) / 0.045);
  return { lift: s * 9 * weight, pop: 0.84 + 0.22 * s, tone: 1 - 0.5 * (1 - s) };
}

function dots(e: number, t: number, still: boolean): Part[] {
  const out: Part[] = [];
  for (let a = 0; a < 2; a++) {
    const o = cl((e - a * 0.12) / (1 - a * 0.12));
    if (o <= 0.004) continue;
    const p = pulse(t, a === 0 ? 0 : 2, e, still);
    out.push({ type: "disc", x: (a === 0 ? -62 : 62) * outBack(o), y: -p.lift, r: 22 * outCubic(o) * p.pop * 1.02, op: outCubic(o) * p.tone });
  }
  return out;
}

function orbit(e: number, t: number, still: boolean): Part[] {
  const n = outCubic(e);
  const r = 52 * outBack(e);
  const i = (still ? 1.1 : t) * 1000 * 0.0017;
  return Array.from({ length: 5 }, (_, k) => {
    const a = i + (k * TAU) / 5;
    const o = Math.cos(a);
    const s = 0.5 + 0.5 * cl(o);
    return { type: "disc", x: r * Math.sin(a), y: -r * 0.42 * Math.cos(a), r: Math.max(12 * s * n, 0.3), op: cl((o + 0.4) / 0.6, 0.18, 1) * n } as Part;
  });
}

function radar(e: number, t: number, d: number, still: boolean): Part[] {
  const n = outCubic(e);
  return Array.from({ length: 3 }, (_, i) => {
    const a = frac(((still ? 1.5 : t) * 1000) / RADAR_MS + i / 3);
    return { type: "ring", r: d + (104 - d) * a, w: 3.4 * (1 - a * 0.55), op: n * (1 - a) * 0.9 } as Part;
  });
}

function send(e: number, t: number, still: boolean): Part[] {
  const n = outCubic(e);
  const r = frac(((still ? 0.8 : t) * 1000) / SEND_MS);
  const out: Part[] = [];
  const i = cl((r - 0.18) / 0.55);
  const a = i * i * (0.4 + 0.6 * i);
  const dx = 0.74;
  const dy = -0.62;
  if (i > 0 && i < 1) out.push({ type: "disc", x: dx * 108 * a, y: dy * 108 * a, r: 10 * (1 - a * 0.55) * n, op: n * (1 - a * a) });
  const l = cl((r - 0.26) / 0.55);
  const u = l * l * (0.4 + 0.6 * l);
  if (i > 0 && l > 0 && l < 1) out.push({ type: "disc", x: dx * 108 * u, y: dy * 108 * u, r: 5 * (1 - u * 0.6) * n, op: n * 0.3 * (1 - u) });
  const d = cl((r - 0.18) / 0.3);
  if (d > 0 && d < 1) out.push({ type: "ring", r: 20 + 34 * outCubic(d), w: 2.8 * (1 - d), op: n * (1 - d) * 0.8 });
  return out;
}

/** where the pencil is `ms` into its page: it writes a stroke left to right (68%), wiggling, and swings back */
export function pen(ms: number): { x: number; y: number; wig: number; rot: number } {
  const t = frac(ms / WRITE_MS);
  if (t < 0.68) {
    const n = t / 0.68;
    const r = smooth(n);
    const i = cl(n / 0.08) * cl((1 - n) / 0.08);
    return { x: -54 + 118 * r, y: 26, wig: Math.sin(n * 24) * 3.2 * i, rot: 17 + Math.sin(ms * 6e-4) };
  }
  const n = inOut((t - 0.68) / 0.32);
  return { x: 64 - 118 * n, y: 26 - 20 * Math.sin(n * Math.PI), wig: 0, rot: 17 - 2 * Math.sin(n * Math.PI) + Math.sin(ms * 6e-4) };
}
const tip = (ms: number): [number, number] => {
  const p = pen(ms);
  return [p.x, p.y + p.wig + 19];
};
/** every point the pen's tip passes while it writes (a point each 2.4 units), by the ms it got there */
let trail: { at: number; point: [number, number] }[] | null = null;
const trailPoints = () => {
  if (trail) return trail;
  trail = [];
  for (let k = 0; k < WRITE_MS * 0.68; k++) {
    const p = tip(k);
    const last = trail[trail.length - 1];
    if (!last || Math.hypot(p[0] - last.point[0], p[1] - last.point[1]) > 2.4) trail.push({ at: k, point: p });
  }
  return trail;
};
/** the ink: the pen's trail, up to 64 points; once the stroke is done it is taken back 120 points a second */
export function ink(ms: number): [number, number][] {
  const wrote = WRITE_MS * 0.68;
  const t = frac(ms / WRITE_MS) * WRITE_MS;
  const upTo = Math.min(t, wrote);
  const seen = trailPoints().filter((q) => q.at <= upTo);
  const head: [number, number][] = upTo > (seen.length ? seen[seen.length - 1].at : upTo) ? [tip(upTo)] : [];
  const all = [...seen.map((q) => q.point), ...head].slice(-64);
  return t < wrote ? all : all.slice(Math.floor(((t - wrote) / 1000) * 120));
}

function pencil(e: number, t: number, still: boolean): Part[] {
  const ms = (still ? 3.1 : t) * 1000;
  const p = pen(ms);
  const a = ((p.rot - 90) * Math.PI) / 180;
  const out: Part[] = [{ type: "pencil", x: (p.x + Math.cos(a) * 68) * e, y: (p.y + p.wig * 0.15 + Math.sin(a) * 68) * e, rot: p.rot * e, op: cl(e * 1.6 - 0.3) }];
  const pts = ink(ms);
  if (pts.length >= 2) out.push({ type: "ink", pts, w: 6, op: cl(e * 1.2) });
  return out;
}

/** the parts of one look at weight `e` (0…1), its clock `t` (s since it started), and the dot the body has become (`d`) */
export function parts(kind: Morph, e: number, t: number, d: number, still = false): Part[] {
  switch (kind) {
    case "thinking":
      return dots(e, t, still);
    case "waiting":
      return orbit(e, t, still);
    case "searching":
      return radar(e, t, d, still);
    case "sending":
      return send(e, t, still);
    case "writing":
      return pencil(e, t, still);
  }
}

export interface MorphIn {
  /** how far in (0…1), the look, the look it replaces and how far the swap is (0…1) */
  amount: number;
  kind: Morph | null;
  outgoing: Morph | null;
  swap: number;
  /** each look's own clock (s) */
  clock: number;
  outClock: number;
  still: boolean;
}

export interface Core {
  /** the body's scale, and where it sits (body radii, y down), turned `rot` degrees */
  scale: number;
  dx: number;
  dy: number;
  rot: number;
  opacity: number;
  /** how far the body is a plain circle (0…1) */
  round: number;
  /** the whole group zooms about the middle by this much (1 for big bubbles) */
  zoom: number;
  parts: Part[];
  /** the face shows */
  face: boolean;
}

/** what the body and the parts do `size` px across: the reference app's recipe for one frame of a morph */
export function core(m: MorphIn, size: number): Core {
  const i = cl(m.amount);
  const a = cl(m.swap);
  const out = a < 0.999 ? m.outgoing : null;
  const kind = m.kind;
  const w = (k: Morph) => (k === kind ? i * a : k === out ? i * (1 - a) : 0);
  const clock = (k: Morph) => (k === kind ? m.clock : m.outClock);
  const d = (kind ? DOT_R[kind] : 19) * a + (out ? DOT_R[out] : kind ? DOT_R[kind] : 19) * (1 - a);
  const f = w("thinking");
  const hasDots = kind === "thinking" || out === "thinking";
  const dot = hasDots ? pulse(clock("thinking"), 1, i, m.still) : { lift: 0, pop: 1, tone: 1 };
  let h = hasDots ? 1 + (dot.pop - 1) * (f / Math.max(i, 0.001)) : 1;
  const s = w("sending");
  if (s > 0.004) {
    const e = frac((clock("sending") * 1000) / SEND_MS);
    const rec = e < 0.18 ? -0.06 * Math.sin((e / 0.18) * Math.PI) : 0;
    const out2 = e >= 0.18 && e < 0.42 ? 0.05 * Math.sin(((e - 0.18) / 0.24) * Math.PI) : 0;
    h *= 1 + (rec + out2) * s;
  }
  let x = 0;
  let y = 0;
  let rot = 0;
  const p = w("writing");
  if (p > 0.004) {
    const q = pen(clock("writing") * 1000);
    x += q.x * p;
    y += (q.y + q.wig * 0.5) * p;
    rot += q.rot * p;
  }
  const scale = 1 - i + ((d / MARK) * h) * i;
  const big = 1 - smooth(cl((size - 44) / 90));
  const zk = (k: Morph | null) => (k ? ZOOM[k] : 1);
  const zoom = 1 + ((kind ? zk(kind) : 1) * a + (out ? zk(out) : zk(kind)) * (1 - a) - 1) * i * big;
  const list: Part[] = [];
  for (const k of [out, kind]) {
    if (!k) continue;
    const wk = w(k);
    if (wk > 0.004) list.push(...parts(k, wk, clock(k), d, m.still));
  }
  return {
    scale,
    dx: toRadii(x) * i,
    dy: toRadii(-dot.lift * f + y * i),
    rot: rot * i,
    opacity: 1 - (1 - dot.tone) * f,
    round: inOut(cl(i / ROUND_AT)),
    zoom,
    parts: list.filter((q) => q.op > 0),
    face: i < FACE_UNTIL,
  };
}

/** a ring or dot's own ease, for the tests: the reference's body ease for the morph in the face of a spring */
export const ease = cubic;
