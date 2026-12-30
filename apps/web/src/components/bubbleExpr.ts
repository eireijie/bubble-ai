/*
 * A bubble's faces (2026-12-20): the plain face and ten expressions, with the numbers of the reference app's face
 * table, written fresh. Pure: no DOM, no clock. The iPhone has the same numbers (BubbleExpr.swift).
 *
 * An eye is a stroked line (a straight capsule, a circular arc, a bent line) or an oval. Units are one plain eye
 * width (0.26) with y up and x outward for the right eye (the left eye is its mirror). bubbleEyes.ts lays the outline on
 * the body, scaling the units to the shape's own eye; this file only says what an eye looks like and how one face
 * turns into another:
 *   - a face change takes 0.28 s (FACE_MS) on the ease (0.4, 0.06, 0.18, 1);
 *   - a change "through a blink" closes the lids over the first 42%, swaps, and opens them again, 0.35 s in all;
 *   - a blink is 0.26 s; the eyes that can blink shorten to 0.42 of their width (a dash), and the ones that
 *     cannot (happy, sad, sleepy, squinted, confused) stay as they are.
 */

export type Face = "neutral" | "happy" | "surprised" | "sad" | "sleepy" | "squinted" | "calm" | "inspecting" | "confused" | "small" | "narrow";
export const FACES: readonly Face[] = ["neutral", "happy", "surprised", "sad", "sleepy", "squinted", "calm", "inspecting", "confused", "small", "narrow"];
export type Pt = [number, number];

/** the plain eye's width and height, and the half stroke of the arcs and bends (a full 0.26 stroke) */
export const EYE_W = 0.26;
export const EYE_H = 0.57;
export const HALF_STROKE = 0.1305;

export type EyeDef =
  /** a straight capsule: width, height, tilt (degrees from upright), and where its middle sits */
  | { kind: "capsule"; w: number; h: number; tilt: number; off: Pt }
  /** a circular arc through three points, stroked `stroke` wide */
  | { kind: "arc"; p: [Pt, Pt, Pt]; stroke: number; off: Pt }
  /** a bent line: a curve from the first point to the last, pulled toward the middle one */
  | { kind: "curve"; p: [Pt, Pt, Pt]; stroke: number; off: Pt }
  /** an oval, half its width and half its height */
  | { kind: "oval"; rx: number; ry: number; off: Pt };

const cap = (w: number, h: number, tilt: number, x: number, y: number): EyeDef => ({ kind: "capsule", w, h, tilt, off: [x, y] });
const pair = (e: EyeDef): [EyeDef, EyeDef] => [e, e];

/** the face table: both eyes of each face */
export const FACE_TABLE: Record<Face, [EyeDef, EyeDef]> = {
  neutral: pair(cap(EYE_W, EYE_H, 0, 0, 0)),
  happy: pair({ kind: "arc", p: [[0.16, -0.04], [0, 0.12], [-0.16, -0.04]], stroke: HALF_STROKE * 2, off: [0.03, 0.03] }),
  surprised: pair(cap(0.42, 0.86, 0, 0, 0.03)),
  inspecting: [cap(0.54, 0.54, 0, 0.04, 0), cap(0.36, 0.36, 0, 0.04, 0)],
  sad: pair(cap(EYE_W, 0.5, -28, -0.05, 0)),
  sleepy: pair({ kind: "curve", p: [[-0.11, 0.025], [0, -0.05], [0.11, 0.025]], stroke: EYE_W, off: [0.01, 0] }),
  squinted: pair(cap(EYE_W, 0.5, 90, 0.01, 0)),
  calm: pair({ kind: "oval", rx: 0.296, ry: 0.247, off: [0.05, 0] }),
  confused: pair({ kind: "curve", p: [[0.01, 0.16], [-0.17, 0], [0.01, -0.16]], stroke: HALF_STROKE * 2, off: [-0.1, 0] }),
  small: pair(cap(0.31, 0.31, 0, 0, 0)),
  narrow: pair(cap(0.24, 0.39, 90, 0.01, 0)),
};

/** the faces whose eyes shorten in a blink (the rest keep their shape) */
export const BLINKS: Record<Face, boolean> = { neutral: true, surprised: true, inspecting: true, calm: true, small: true, narrow: false, happy: false, sad: false, sleepy: false, squinted: false, confused: false };

/** how long a face change takes (s), a change through a blink (s) and a blink (s) */
export const FACE_MS = 0.28;
export const THROUGH_BLINK_MS = 0.35;
export const BLINK_S = 0.26;
export const FACE_EASE: [number, number, number, number] = [0.4, 0.06, 0.18, 1];
/** a blink shortens an eye to this much of its width */
export const DASH = 0.42;

/** CSS-style cubic bezier ease: progress in, progress out (Newton's steps, no tables) */
export function cubic(p: number, [x1, y1, x2, y2]: readonly number[]): number {
  const c = Math.min(1, Math.max(0, p));
  const at = (u: number, a: number, b: number) => {
    const m = 1 - u;
    return 3 * m * m * u * a + 3 * m * u * u * b + u * u * u;
  };
  let u = c;
  for (let i = 0; i < 8; i++) {
    const m = 1 - u;
    const x = at(u, x1, x2) - c;
    const dx = 3 * m * m * x1 + 6 * m * u * (x2 - x1) + 3 * u * u * (1 - x2);
    if (Math.abs(x) < 1e-6 || Math.abs(dx) < 1e-6) break;
    u = Math.min(1, Math.max(0, u - x / dx));
  }
  return at(u, y1, y2);
}

// ---- an eye as a spine (points along it) with a half stroke, or an oval ----

const N = 11;
const D2R = Math.PI / 180;

interface Spec {
  off: Pt;
  /** half the stroke */
  wid: number;
  /** points along the line */
  spine: Pt[];
  oval: Pt | null;
  blinks: boolean;
  /** a straight line (a capsule) */
  straight: boolean;
}

const along = (n: number, f: (t: number) => Pt): Pt[] => Array.from({ length: n }, (_, i) => f(i / (n - 1)));
const line = (a: Pt, b: Pt): Pt[] => along(N, (t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
const quad = (a: Pt, c: Pt, b: Pt): Pt[] =>
  along(N, (t) => {
    const s = 1 - t;
    return [s * s * a[0] + 2 * s * t * c[0] + t * t * b[0], s * s * a[1] + 2 * s * t * c[1] + t * t * b[1]];
  });
/** the circular arc that starts at p0, passes p1 and ends at p2 */
function arc([x1, y1]: Pt, [x2, y2]: Pt, [x3, y3]: Pt): Pt[] {
  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (Math.abs(d) < 1e-9) return line([x1, y1], [x3, y3]);
  const a = x1 * x1 + y1 * y1;
  const b = x2 * x2 + y2 * y2;
  const c = x3 * x3 + y3 * y3;
  const cx = (a * (y2 - y3) + b * (y3 - y1) + c * (y1 - y2)) / d;
  const cy = (a * (x3 - x2) + b * (x1 - x3) + c * (x2 - x1)) / d;
  const r = Math.hypot(x1 - cx, y1 - cy);
  const A0 = Math.atan2(y1 - cy, x1 - cx);
  const A1 = Math.atan2(y2 - cy, x2 - cx);
  const A2 = Math.atan2(y3 - cy, x3 - cx);
  const T = Math.PI * 2;
  let sweep = (A2 - A0 + T) % T;
  if ((A1 - A0 + T) % T > sweep) sweep -= T;
  return along(N, (t) => [cx + r * Math.cos(A0 + sweep * t), cy + r * Math.sin(A0 + sweep * t)]);
}

function specOf(e: EyeDef, face: Face): Spec {
  const blinks = BLINKS[face];
  switch (e.kind) {
    case "capsule": {
      const a = Math.max(0, (e.h - e.w) / 2);
      const s = Math.sin(e.tilt * D2R) * a;
      const c = Math.cos(e.tilt * D2R) * a;
      return { off: e.off, wid: e.w / 2, spine: line([-s, -c], [s, c]), oval: null, blinks, straight: true };
    }
    case "arc":
      return { off: e.off, wid: e.stroke / 2, spine: arc(...e.p), oval: null, blinks, straight: false };
    case "curve":
      return { off: e.off, wid: e.stroke / 2, spine: quad(...e.p), oval: null, blinks, straight: false };
    case "oval":
      return { off: e.off, wid: e.ry, spine: line([-e.rx, 0], [e.rx, 0]), oval: [e.rx, e.ry], blinks, straight: false };
  }
}
const SPECS = Object.fromEntries(FACES.map((f) => [f, FACE_TABLE[f].map((e) => specOf(e, f))])) as Record<Face, [Spec, Spec]>;

const ellipse = (rx: number, ry: number, n = 40): Pt[] => Array.from({ length: n }, (_, i) => [rx * Math.cos((i / n) * Math.PI * 2), ry * Math.sin((i / n) * Math.PI * 2)] as Pt);

/** the outline of a line stroked `w` (half stroke) wide: the offset sides and round caps */
function stroke(spine: Pt[], w: number): Pt[] {
  const last = spine.length - 1;
  if (Math.hypot(spine[last][0] - spine[0][0], spine[last][1] - spine[0][1]) < 1e-4) return ellipse(w, w, 28).map(([x, y]) => [x + spine[0][0], y + spine[0][1]] as Pt);
  const L: Pt[] = [];
  const R: Pt[] = [];
  for (let i = 0; i <= last; i++) {
    const a = spine[Math.max(0, i - 1)];
    const b = spine[Math.min(last, i + 1)];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const d = Math.hypot(dx, dy) || 1;
    L.push([spine[i][0] - (dy / d) * w, spine[i][1] + (dx / d) * w]);
    R.push([spine[i][0] + (dy / d) * w, spine[i][1] - (dx / d) * w]);
  }
  const capPts = (c: Pt, from: Pt): Pt[] => {
    const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
    return Array.from({ length: 9 }, (_, i) => [c[0] + w * Math.cos(a0 - (Math.PI * (i + 1)) / 10), c[1] + w * Math.sin(a0 - (Math.PI * (i + 1)) / 10)] as Pt);
  };
  return [...L, ...capPts(spine[last], L[last]), ...R.slice().reverse(), ...capPts(spine[0], R[0])];
}

/** how far the outline reaches from the middle along angle t (the farthest hit) */
function radial(poly: Pt[], t: number): number {
  const dx = Math.cos(t);
  const dy = Math.sin(t);
  let best = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const ex = x2 - x1;
    const ey = y2 - y1;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const r = (x1 * ey - y1 * ex) / den;
    const s = (x1 * dy - y1 * dx) / den;
    if (s >= 0 && s <= 1 && r > best) best = r;
  }
  return best;
}

/** a capsule `w` wide, `h` tall, its axis turned `ang` radians from upright (lying down when wider than tall) */
function capsuleAt(w: number, h: number, ang: number): Pt[] {
  const major = Math.max(w, h);
  const minor = Math.min(w, h);
  const half = (major - minor) / 2;
  const r = minor / 2;
  const pts: Pt[] = [];
  for (let i = 0; i <= 14; i++) pts.push([r * Math.cos((Math.PI * i) / 14), half + r * Math.sin((Math.PI * i) / 14)]);
  for (let i = 0; i <= 14; i++) pts.push([r * Math.cos(Math.PI + (Math.PI * i) / 14), -half + r * Math.sin(Math.PI + (Math.PI * i) / 14)]);
  const cs = Math.cos(ang);
  const sn = Math.sin(ang);
  const base = h < w ? pts.map(([x, y]) => [y, x] as Pt) : pts;
  return base.map(([x, y]) => [x * cs + y * sn, -x * sn + y * cs] as Pt);
}
const capParams = (s: Spec) => {
  const k = s.spine.length - 1;
  const dx = s.spine[k][0] - s.spine[0][0];
  const dy = s.spine[k][1] - s.spine[0][1];
  return { ang: Math.atan2(dx, dy), a: Math.hypot(dx, dy) / 2, w: s.wid };
};
/** the way round that turns an axis least: a capsule turned half a circle is the same capsule */
const shortest = (a: number, b: number) => {
  let d = b - a;
  while (d > Math.PI / 2) d -= Math.PI;
  while (d < -Math.PI / 2) d += Math.PI;
  return d;
};

const mirror = (s: Spec, side: number): Spec => (side < 0 ? { ...s, spine: s.spine.map(([x, y]) => [-x, y] as Pt), off: [-s.off[0], s.off[1]] } : s);

/** one eye drawn from a single spec, its lids lowered by `blink` (0 open … 1 shut) */
function drawOne(s: Spec, blink: number): Pt[] {
  const b = s.blinks ? blink : 0;
  if (s.oval) return ellipse(s.oval[0], s.oval[1] * (1 - (1 - DASH) * b));
  if (b > 0 && s.straight) {
    const p = capParams(s);
    const w = p.w * 2;
    const h = p.a * 2 + w;
    return capsuleAt(w, h + (w * DASH - h) * b, p.ang);
  }
  return stroke(s.spine, s.wid);
}

/** which face is shown now, or turning into which: `u` is how far (0…1, already eased) */
export interface Mix {
  from: Face;
  to: Face;
  u: number;
}
export const still = (f: Face): Mix => ({ from: f, to: f, u: 1 });

/**
 * One eye's outline in its own units (y up, the left eye mirrored): the face, or one turning into another, with the lids
 * lowered by `blink`. The eye's own offset is included.
 */
export function eyeLocal(i: number, mix: Mix, blink = 0): Pt[] {
  const side = i === 0 ? -1 : 1;
  const A = mirror(SPECS[mix.from][i], side);
  const B = mirror(SPECS[mix.to][i], side);
  const u = mix.u;
  const lids = Math.min(1, ((A.blinks ? 1 - u : 0) + (B.blinks ? u : 0)) * blink);
  const off: Pt = [A.off[0] + (B.off[0] - A.off[0]) * u, A.off[1] + (B.off[1] - A.off[1]) * u];
  let poly: Pt[];
  if (u <= 1e-4 || SPECS[mix.from][i] === SPECS[mix.to][i]) poly = drawOne(A, lids);
  else if (u >= 0.9999) poly = drawOne(B, lids);
  else if (A.straight && B.straight) {
    // two capsules: width, length and turn change together
    const p = capParams(A);
    const q = capParams(B);
    const ang = p.ang + shortest(p.ang, q.ang) * u;
    const a = p.a + (q.a - p.a) * u;
    const w = (p.w + (q.w - p.w) * u) * 2;
    const h = a * 2 + w;
    poly = capsuleAt(w, h + (w * DASH - h) * lids, ang);
  } else if (A.oval || B.oval) {
    // an oval with something else: the outlines blend along every angle
    const shape = (S: Spec) => (S.oval ? ellipse(S.oval[0], S.oval[1]) : drawOne(S, 0)).map(([x, y]) => [x + S.off[0] - off[0], y + S.off[1] - off[1]] as Pt);
    const ea = shape(A);
    const eb = shape(B);
    poly = Array.from({ length: 48 }, (_, k) => {
      const t = (k / 48) * Math.PI * 2;
      const r = radial(ea, t) * (1 - u) + radial(eb, t) * u;
      return [r * Math.cos(t), r * Math.sin(t) * (1 - (1 - DASH) * lids)] as Pt;
    });
  } else {
    // lines: the points along them blend, and so does the stroke
    const sp = A.spine.map(([x, y], k) => [x + (B.spine[k][0] - x) * u, y + (B.spine[k][1] - y) * u] as Pt);
    poly = stroke(sp, A.wid + (B.wid - A.wid) * u);
  }
  return poly.map(([x, y]) => [x + off[0], y + off[1]] as Pt);
}

// ---- which face, over time ----

/** What a face changer shows now: the face (or one turning into another), and the lids if it is changing through a blink. */
export interface FaceNow {
  mix: Mix;
  /** how shut the lids are because of a change through a blink (0…1) */
  lids: number;
}

/**
 * A face that changes by itself: `set` a new face (turns into it over 0.28 s, or through a blink over 0.35 s), `step` time on.
 * A change asked for while a blink is going waits for the blink's end (so the eye is never half of two things).
 */
export class FaceMotion {
  from: Face;
  to: Face;
  /** progress through the change (0…1), and its length (s) */
  p = 1;
  dur = FACE_MS;
  through = false;
  waiting: { face: Face; through: boolean } | null = null;
  constructor(face: Face = "neutral") {
    this.from = this.to = face;
  }
  /** the face it is on, or turning into */
  get face(): Face {
    return this.waiting ? this.waiting.face : this.to;
  }
  set(face: Face, through = false, blinking = false) {
    if (face === this.face) return;
    if (blinking) {
      this.waiting = { face, through };
      return;
    }
    this.waiting = null;
    // a change in the middle of another starts from what is on screen
    this.from = this.p < 1 && this.p <= 0.5 ? this.from : this.to;
    this.to = face;
    this.p = 0;
    // narrowed eyes are level and the plain ones upright: turning one into the other slants them, so that change hides in a blink too
    const hides = (f: Face) => BLINKS[f] || f === "narrow";
    this.through = through && hides(face) && hides(this.from);
    this.dur = this.through ? THROUGH_BLINK_MS : FACE_MS;
  }
  /** a blink is over: do the change that waited for it */
  release() {
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      this.set(w.face, w.through);
    }
  }
  step(dt: number) {
    if (this.p < 1) this.p = Math.min(1, this.p + dt / this.dur);
  }
  get moving() {
    return this.p < 1 || !!this.waiting;
  }
  now(): FaceNow {
    if (this.p >= 1) return { mix: still(this.to), lids: 0 };
    if (this.through) {
      // the lids close over the first 42%, the face swaps, they open over the rest
      const close = 0.42;
      const k = this.p < close ? this.p / close : 1 - (this.p - close) / (1 - close);
      return { mix: still(this.p < close ? this.from : this.to), lids: k * k * (3 - 2 * k) };
    }
    return { mix: { from: this.from, to: this.to, u: cubic(this.p, FACE_EASE) }, lids: 0 };
  }
}
